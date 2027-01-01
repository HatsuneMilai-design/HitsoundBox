/**
 * liveApi.ts — 协同直播房间的 HTTP 入口、短码索引、R2 临时资源池与 Cron 自动清理。
 *
 * 路由：
 * - POST   /api/live/rooms                     主播建房（需登录），返回短链 /l/<code> 与 wsUrl
 * - POST   /api/live/rooms/:code/ticket        进房凭证（免登可看；已登用 osu! 用户名，未登游客名）
 * - GET    /api/live/rooms/:code/ws            升级 WebSocket 并转发至 LiveRoomDO
 * - DELETE /api/live/rooms/:code               主播关房
 * - POST   /api/live/rooms/:code/blobs/check   按 SHA-256 查重待上传的音频/背景/采样（主播复用历史/云端已有资源）
 * - POST   /api/live/rooms/:code/blobs/batch   小文件二进制打包批量上传至 R2（降 RTT 与 D1 往返）
 * - PUT    /api/live/rooms/:code/blobs/:sha    上传临时直播资产到 R2（live/<code>/<sha>）
 * - GET    /api/live/rooms/:code/blobs/:sha    拉取临时直播资产（支持 Range 音频流）
 */

import type { Env } from './env';
import { notifyUsers } from './db';
import { LIVE_BLOB_SCHEMA, storeLiveBlob, liveBlobInventory, reapLiveBlobWrites, LiveBlobError } from './liveBlobs';
import { liveSessionHash, type LiveWriter } from './liveAuthorization';
import { json, parseCookies, SESSION_COOKIE, requireAuth, sessionSubjectForStatus, statusGuard } from './guards';
import { ensureNotificationPrefsSchema } from './notificationPrefs';
import { ensureSchemaOnce } from './schemaOnce';
import { readBoundedBody } from './bodyLimit';
import { deleteKeys, listAllKeys } from './r2';
import {
  isValidLiveRoomCode,
  LIVE_BATCH_ITEM_MAX_BYTES,
  LIVE_BATCH_MAX_BYTES,
  LIVE_BATCH_MAX_ITEMS,
  LIVE_CLOSED_RETAIN_MS,
  LIVE_MAX_BLOB_BYTES,
  LIVE_MAX_PARTICIPANTS,
  LIVE_MAX_ROOM_BLOBS,
  LIVE_MAX_ROOM_BYTES,
  LIVE_ROOM_ALPHABET,
  LIVE_ROOM_CODE_LEN,
  LIVE_SHA256_RE,
  sanitizeLiveGuestId,
  type LiveCreateRoomResponse,
  type LiveJoinTicketResponse,
  type LiveParticipant,
  type LiveTransportMode,
} from '@shared/editor/live/protocol';

const MAX_ACTIVE_ROOMS_PER_HOST = 2;
const EXTERNAL_LEASE_REFRESH_LEAD_MS = 30 * 60_000;
const EXTERNAL_UNREACHABLE_GRACE_MS = 15 * 60_000;
const LIVE_NOTIFY_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_SERVER_REUSE_COPIES = 12;
const BATCH_HEADER_MAX_BYTES = 32 * 1024;
const LIVE_COOLDOWN_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS live_notification_cooldowns (
    host_user_id INTEGER PRIMARY KEY,
    last_notified_at INTEGER NOT NULL
  )`,
] as const;
const LIVE_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS live_rooms (
    code TEXT PRIMARY KEY,
    host_user_id INTEGER NOT NULL,
    host_osu_id INTEGER NOT NULL,
    host_username TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_live_rooms_host ON live_rooms(host_user_id, status, expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_live_rooms_expires ON live_rooms(status, expires_at)`,
  `CREATE TABLE IF NOT EXISTS live_room_backends (
    code TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    backend TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS live_room_blobs (
    room_code TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (room_code, sha256)
  )`,
];

export async function ensureLiveSchema(db: D1Database): Promise<void> {
  await ensureSchemaOnce(db, 'live_rooms', 3, [...LIVE_SCHEMA_STATEMENTS, ...LIVE_BLOB_SCHEMA]);
}

async function ensureLiveCooldownSchema(db: D1Database): Promise<void> {
  await ensureSchemaOnce(db, 'live_notification_cooldowns', 1, LIVE_COOLDOWN_SCHEMA_STATEMENTS);
}

interface LiveRoomRow {
  code: string;
  host_user_id: number;
  host_osu_id: number;
  host_username: string;
  title: string;
  status: string;
  created_at: number;
  expires_at: number;
}

type LiveRoomBackend = 'do' | 'external';
type RoutedLiveRoom = LiveRoomRow & { room_backend: string | null };

const LIVE_ROOM_WITH_BACKEND = `FROM live_rooms r
  LEFT JOIN live_room_backends b ON b.code = r.code AND b.created_at = r.created_at`;
const SELECT_LIVE_ROOM = `SELECT r.*, b.backend AS room_backend ${LIVE_ROOM_WITH_BACKEND}`;

function normalizeRoomBackend(backend: string | null): LiveRoomBackend {
  return backend === 'external' ? 'external' : 'do';
}

function generateRoomCode(): string {
  const bytes = new Uint8Array(LIVE_ROOM_CODE_LEN);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < LIVE_ROOM_CODE_LEN; i++) {
    code += LIVE_ROOM_ALPHABET[bytes[i] % LIVE_ROOM_ALPHABET.length];
  }
  return code;
}

function wsOriginOf(url: URL): string {
  return `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}`;
}

function getExternalLiveServer(env: Env): { origin: string; secret: string } | null {
  const origin = typeof env.LIVE_SERVER_ORIGIN === 'string' ? env.LIVE_SERVER_ORIGIN.trim().replace(/\/+$/, '') : '';
  const secret = typeof env.LIVE_SERVER_SECRET === 'string' ? env.LIVE_SERVER_SECRET.trim() : '';
  if (!origin || !secret || !/^https?:\/\//i.test(origin)) return null;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === 'https:') return { origin: parsed.origin, secret };
    if (parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) {
      return { origin: parsed.origin, secret };
    }
    return null;
  } catch {
    return null;
  }
}

function requireExternalLiveServer(env: Env) {
  const ext = getExternalLiveServer(env);
  if (!ext) throw Object.assign(new Error('独立直播节点未配置'), { status: 503 });
  return ext;
}

function liveRoomStub(env: Env, code: string): DurableObjectStub {
  if (!env.LIVE_ROOMS) {
    throw Object.assign(new Error('直播服务未配置（缺少 LIVE_ROOMS Durable Object 绑定）'), { status: 503 });
  }
  return env.LIVE_ROOMS.get(env.LIVE_ROOMS.idFromName(code));
}

async function liveRoomBackendFetch(
  env: Env,
  code: string,
  backend: LiveRoomBackend,
  internalPathWithQuery: string,
  init?: RequestInit,
): Promise<Response> {
  if (backend === 'external') {
    const ext = requireExternalLiveServer(env);
    const suffix = internalPathWithQuery.replace(/^\/internal\//, '');
    const targetUrl = `${ext.origin}/internal/rooms/${encodeURIComponent(code)}/${suffix}`;
    const headers = new Headers(init?.headers);
    headers.set('Authorization', `Bearer ${ext.secret}`);
    return fetch(targetUrl, { ...init, headers });
  }
  return liveRoomStub(env, code).fetch(`https://live.internal${internalPathWithQuery}`, init);
}

function buildLiveEndpointFields(
  env: Env,
  fallbackUrl: URL,
  code: string,
  ticket: string,
  backend: LiveRoomBackend,
): { wsUrl: string; blobBaseUrl?: string; transportMode?: LiveTransportMode } {
  if (backend === 'external') {
    const ext = requireExternalLiveServer(env);
    const extUrl = new URL(ext.origin);
    return {
      wsUrl: `${wsOriginOf(extUrl)}/api/live/rooms/${code}/ws?ticket=${encodeURIComponent(ticket)}`,
      blobBaseUrl: ext.origin,
      transportMode: 'server-only',
    };
  }
  return {
    wsUrl: `${wsOriginOf(fallbackUrl)}/api/live/rooms/${code}/ws?ticket=${encodeURIComponent(ticket)}`,
  };
}

async function getActiveRoom(db: D1Database, code: string): Promise<RoutedLiveRoom | null> {
  if (!isValidLiveRoomCode(code)) return null;
  await ensureLiveSchema(db);
  const row = await db
    .prepare(`${SELECT_LIVE_ROOM} WHERE r.code = ? AND r.status = 'active'`)
    .bind(code)
    .first<RoutedLiveRoom>();
  return row ?? null;
}

function externalBackendConflictResponse(): Response {
  return json({
    error: '该直播间运行在独立节点，请刷新页面或更新桌面客户端后重试',
    code: 'LIVE_EXTERNAL_BACKEND_REQUIRED',
  }, 409, { 'Cache-Control': 'no-store' });
}

function checkWorkerRoom<T extends RoutedLiveRoom>(room: T | null): T | Response {
  if (room && normalizeRoomBackend(room.room_backend) === 'external') return externalBackendConflictResponse();
  if (!room || room.expires_at <= Date.now()) return json({ error: '直播间不存在或已结束' }, 404);
  return room;
}

async function getWorkerRoom(db: D1Database, code: string): Promise<LiveRoomRow | Response> {
  return checkWorkerRoom(await getActiveRoom(db, code));
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const ALLOWED_LIVE_CONTENT_TYPES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/ogg',
  'audio/flac',
  'audio/webm',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/bmp',
  'image/gif',
  'application/json',
  'application/octet-stream',
]);

function sanitizeLiveContentType(raw: unknown): string {
  const base =
    typeof raw === 'string'
      ? raw.split(';')[0]?.trim().toLowerCase() || 'application/octet-stream'
      : 'application/octet-stream';
  return ALLOWED_LIVE_CONTENT_TYPES.has(base) ? base : 'application/octet-stream';
}

async function runBounded<T>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0) return;
  let idx = 0;
  const count = Math.min(concurrency, items.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (idx < items.length) {
        const current = items[idx++];
        await worker(current);
      }
    }),
  );
}

async function authorizeLiveUpload(request: Request, env: Env, room: LiveRoomRow): Promise<{ allowed: boolean; isHost: boolean; writer: LiveWriter }> {
  const user = await sessionSubjectForStatus(request, env);
  if ((!user && parseCookies(request.headers.get('Cookie'))[SESSION_COOKIE]) || (user && statusGuard(user))) return { allowed: false, isHost: false, writer: null };
  if (user && user.id === room.host_user_id) return { allowed: true, isHost: true, writer: { userId: user.id, sessionHash: await liveSessionHash(request) } };
  const token = request.headers.get('X-Live-Token')?.trim();
  if (!token) return { allowed: false, isHost: false, writer: null };
  const stub = liveRoomStub(env, room.code);
  const res = await stub.fetch('https://live.internal/internal/verify-edit-token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  if (!res.ok) return { allowed: false, isHost: false, writer: null };
  const data = await res.json() as { ok: boolean; writer?: LiveWriter };
  if (!data.ok || data.writer === undefined ||
      (data.writer !== null && (!Number.isInteger(data.writer.userId) || !/^[0-9a-f]{64}$/.test(data.writer.sessionHash)))) {
    return { allowed: false, isHost: false, writer: null };
  }
  return { allowed: true, isHost: false, writer: data.writer };
}

export async function apiLiveRoomCreate(request: Request, env: Env): Promise<Response> {
  const auth = await requireAuth(request, env);
  if ('res' in auth) return auth.res;
  const guard = statusGuard(auth.user);
  if (guard) return guard;
  const backend: LiveRoomBackend = getExternalLiveServer(env) ? 'external' : 'do';
  if (backend === 'do' && !env.LIVE_ROOMS) return json({ error: '当前环境未启用直播服务' }, 503);

  await ensureLiveSchema(env.DB);
  let title = '';
  try {
    const rawBody = await readBoundedBody(request, 64 * 1024);
    if (rawBody.byteLength > 0) {
      const body = JSON.parse(new TextDecoder().decode(rawBody)) as { title?: unknown };
      if (typeof body?.title === 'string') title = body.title.trim().slice(0, 140);
    }
  } catch (err: unknown) {
    if (Number((err as { status?: number })?.status) === 413) {
      return json({ error: '请求体过大' }, 413);
    }
    // empty/non-json body allowed
  }

  const now = Date.now();
  // Reserve an unpublished code; an unsuccessful init must never evict a working room.
  let code = '';
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = generateRoomCode();
    const [reserved] = await env.DB.batch([
      env.DB.prepare(`INSERT OR IGNORE INTO live_rooms
        (code,host_user_id,host_osu_id,host_username,title,status,created_at,expires_at)
        VALUES(?,?,?,?,?,'creating',?,?)`)
        .bind(candidate, auth.user.id, auth.user.osu_id, auth.user.username, title, now, now + 60_000),
      env.DB.prepare(`INSERT INTO live_room_backends (code, created_at, backend)
        SELECT code, created_at, ? FROM live_rooms
        WHERE code = ? AND created_at = ? AND status = 'creating' AND changes() = 1
        ON CONFLICT(code) DO UPDATE SET created_at = excluded.created_at, backend = excluded.backend`)
        .bind(backend, candidate, now),
    ]);
    if (reserved.meta.changes) { code = candidate; break; }
  }
  if (!code) return json({error:'分配直播短码失败，请重试'},503);
  let initData: {ticket:string;editToken:string;participant:LiveParticipant;expiresAt:number};
  try {
    const result=await liveRoomBackendFetch(env,code,backend,'/internal/init',{
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({code,generation:now,sessionHash:await liveSessionHash(request),hostUserId:auth.user.id,hostOsuId:auth.user.osu_id,
        hostUsername:auth.user.username,hostAvatar:auth.user.avatar||null,title})
    });
    if(!result.ok) throw new Error('init failed');
    initData=await result.json() as typeof initData;
    const at=Date.now();
    const [activated,evicted]=await env.DB.batch([
      env.DB.prepare("UPDATE live_rooms SET status='active',expires_at=? WHERE code=? AND created_at=? AND status='creating' AND expires_at>?")
        .bind(initData.expiresAt,code,now,at),
      env.DB.prepare(`UPDATE live_rooms SET status='closing',expires_at=? WHERE code IN
        (SELECT code FROM live_rooms WHERE host_user_id=? AND status='active' AND expires_at>?
          ORDER BY (code=?) DESC,created_at DESC,rowid DESC LIMIT -1 OFFSET ?)
        AND EXISTS(SELECT 1 FROM live_rooms WHERE code=? AND created_at=? AND status='active') RETURNING code,created_at`)
        .bind(at+LIVE_CLOSED_RETAIN_MS,auth.user.id,at,code,MAX_ACTIVE_ROOMS_PER_HOST,code,now),
    ]);
    if(!activated.meta.changes) throw new Error('reservation expired');
    await Promise.all((evicted.results as {code:string;created_at:number}[]).map(row=>deliverRoomClose(env,row)));
  } catch {
    await env.DB.prepare("UPDATE live_rooms SET status='closing',expires_at=? WHERE code=? AND created_at=? AND status='creating'")
      .bind(Date.now(), code, now).run();
    return json({error:'初始化直播房间失败'},502);
  }

  try {
    await notifyFollowedLiveStart(env.DB, {
      hostUserId: auth.user.id,
      hostOsuId: auth.user.osu_id,
      hostUsername: auth.user.username,
      hostAvatar: auth.user.avatar || null,
      roomCode: code,
      title,
      now,
    });
  } catch (err) {
    console.warn('[live] follower notification failed', err);
  }

  const url = new URL(request.url);
  const endpoints = buildLiveEndpointFields(env, url, code, initData.ticket, backend);
  const payload: LiveCreateRoomResponse = {
    code,
    shareUrl: `${url.origin}/l/${code}`,
    ...endpoints,
    editToken: initData.editToken,
    expiresAt: initData.expiresAt,
    self: initData.participant,
  };
  return json(payload, 201, { 'Cache-Control': 'private, no-store' });
}

async function notifyFollowedLiveStart(
  db: D1Database,
  params: {
    hostUserId: number;
    hostOsuId: number;
    hostUsername: string;
    hostAvatar: string | null;
    roomCode: string;
    title: string;
    now: number;
  },
): Promise<void> {
  await ensureLiveCooldownSchema(db);
  await ensureNotificationPrefsSchema(db);
  const cooldown = await db
    .prepare('SELECT last_notified_at FROM live_notification_cooldowns WHERE host_user_id = ?')
    .bind(params.hostUserId)
    .first<{ last_notified_at: number }>();
  if (cooldown && params.now - Number(cooldown.last_notified_at) < LIVE_NOTIFY_COOLDOWN_MS) {
    return;
  }

  const followers = await db
    .prepare(
      `SELECT f.follower_id
       FROM follows f
       INNER JOIN user_notification_prefs p ON p.user_id = f.follower_id AND p.notify_followed_live = 1
       WHERE f.followee_id = ? AND f.follower_id != ?`,
    )
    .bind(params.hostUserId, params.hostUserId)
    .all<{ follower_id: number }>();
  const followerIds = (followers.results ?? []).map((r) => Number(r.follower_id)).filter((id) => Number.isInteger(id));
  if (followerIds.length === 0) return;

  await notifyUsers(db, followerIds, 'live_started', {
    from: {
      username: params.hostUsername,
      osu_id: params.hostOsuId,
      avatar: params.hostAvatar ?? (params.hostOsuId > 0 ? `https://a.ppy.sh/${params.hostOsuId}` : ''),
    },
    roomCode: params.roomCode,
    title: params.title,
  });

  await db
    .prepare(
      `INSERT INTO live_notification_cooldowns (host_user_id, last_notified_at)
       VALUES (?, ?)
       ON CONFLICT(host_user_id) DO UPDATE SET last_notified_at = excluded.last_notified_at`,
    )
    .bind(params.hostUserId, params.now)
    .run();
}

interface LiveBackendStatus {
  closed?: boolean;
  hostConnected?: boolean;
  host?: { osuId: number; username: string; avatar: string | null };
  title?: string;
  beatmap?: { artist: string; title: string; version: string; creator: string } | null;
  participantCount?: number;
  maxParticipants?: number;
  participants?: Array<{
    clientId: string;
    username: string;
    osuId: number | null;
    avatar: string | null;
    isHost: boolean;
    isGuest: boolean;
    canEdit: boolean;
  }>;
  roomSettings?: { allowAllEdit: boolean; allowViewerDraw: boolean; allowViewerChat: boolean } | null;
  createdAt?: number;
  expiresAt?: number;
}

type ExternalLease =
  | { alive: 'unknown' }
  | { alive: false; maxExpiresAt?: number }
  | { alive: true; expiresAt: number; status: LiveBackendStatus };

async function syncExternalRoomLease(env: Env, row: LiveRoomRow, now: number): Promise<ExternalLease> {
  if (!getExternalLiveServer(env)) return { alive: 'unknown' };
  try {
    const res = await liveRoomBackendFetch(env, row.code, 'external', '/internal/status');
    if (res.status === 404) return { alive: false };
    if (!res.ok) return { alive: 'unknown' };
    const status = await res.json() as LiveBackendStatus;
    if (status.closed === true) return { alive: false };
    const expiresAt = status.expiresAt === undefined ? row.expires_at : status.expiresAt;
    if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= now) {
      return { alive: false, maxExpiresAt: Math.max(now, row.expires_at) };
    }
    if (expiresAt > row.expires_at) {
      const update = await env.DB.prepare(`UPDATE live_rooms SET expires_at = MAX(expires_at, ?)
        WHERE code = ? AND created_at = ? AND status = 'active'`)
        .bind(expiresAt, row.code, row.created_at).run();
      if (!update.meta.changes) return { alive: 'unknown' };
    }
    return { alive: true, expiresAt, status };
  } catch {
    return { alive: 'unknown' };
  }
}

async function markRoomClosed(db: D1Database, row: LiveRoomRow, now: number, maxExpiresAt?: number): Promise<boolean> {
  const params = [now + LIVE_CLOSED_RETAIN_MS, row.code, row.created_at];
  if (maxExpiresAt !== undefined) params.push(maxExpiresAt);
  const result = await db.prepare(`UPDATE live_rooms SET status = 'closed', expires_at = MIN(expires_at, ?)
    WHERE code = ? AND created_at = ? AND status = 'active'${maxExpiresAt === undefined ? '' : ' AND expires_at <= ?'}`)
    .bind(...params).run();
  if (result.meta.changes > 0) return true;
  const current = await db.prepare('SELECT status, expires_at FROM live_rooms WHERE code = ? AND created_at = ?')
    .bind(row.code, row.created_at).first<Pick<LiveRoomRow, 'status' | 'expires_at'>>();
  return !(current?.status === 'active' && current.expires_at > now);
}

export async function apiLiveRoomStatus(_request: Request, env: Env, rawCode: string): Promise<Response> {
  const code = rawCode.toLowerCase();
  if (!isValidLiveRoomCode(code)) {
    return json({ error: '房间号无效' }, 400, { 'Cache-Control': 'no-store' });
  }
  const unavailable = () => json({ error: '直播状态暂时不可用，请稍后重试' }, 503, { 'Cache-Control': 'no-store', 'Retry-After': '3' });
  let row: RoutedLiveRoom | null;
  try {
    await ensureLiveSchema(env.DB);
    row = await env.DB.prepare(`${SELECT_LIVE_ROOM} WHERE r.code = ?`).bind(code).first<RoutedLiveRoom>();
  } catch { return unavailable(); }
  if (!row) {
    return json({ error: '直播间不存在' }, 404, { 'Cache-Control': 'no-store' });
  }
  const userRow = await env.DB.prepare('SELECT avatar FROM users WHERE id = ?')
    .bind(row.host_user_id)
    .first<{ avatar: string | null }>()
    .catch(() => null);
  const fallbackAvatar =
    userRow?.avatar || (row.host_osu_id > 0 ? `https://a.ppy.sh/${row.host_osu_id}` : null);
  const now = Date.now();
  const endedResponse = (title = row.title, createdAt = row.created_at, expiresAt = row.expires_at) =>
    json(
      {
        code,
        status: 'ended' as const,
        host: {
          osuId: row.host_osu_id,
          username: row.host_username,
          avatar: fallbackAvatar,
        },
        title,
        beatmap: null,
        participantCount: 0,
        maxParticipants: LIVE_MAX_PARTICIPANTS,
        participants: [],
        roomSettings: null,
        createdAt,
        expiresAt,
      },
      200,
      { 'Cache-Control': 'no-store' },
    );

  if (row.status === 'creating' && row.expires_at > now) return unavailable();
  if (row.status !== 'active') return endedResponse();

  try {
    const backend = normalizeRoomBackend(row.room_backend);
    let doStatus: LiveBackendStatus;
    if (backend === 'external') {
      const lease = await syncExternalRoomLease(env, row, now);
      if (lease.alive === 'unknown') return unavailable();
      if (!lease.alive) {
        if (!await markRoomClosed(env.DB, row, now, lease.maxExpiresAt)) return unavailable();
        return endedResponse();
      }
      doStatus = lease.status;
    } else {
      if (row.expires_at <= now) return endedResponse();
      const statusRes = await liveRoomBackendFetch(env, code, backend, '/internal/status');
      if (statusRes.status === 404) {
        await markRoomClosed(env.DB, row, now).catch(() => {});
        return endedResponse();
      }
      if (!statusRes.ok) return unavailable();
      doStatus = await statusRes.json() as LiveBackendStatus;
    }
    if (typeof doStatus?.closed !== 'boolean' || typeof doStatus.hostConnected !== 'boolean') return unavailable();
    if (doStatus.closed) {
      return endedResponse(doStatus.title ?? row.title, doStatus.createdAt ?? row.created_at, doStatus.expiresAt ?? row.expires_at);
    }
    return json(
      {
        code,
        status: doStatus.hostConnected ? ('live' as const) : ('host_reconnecting' as const),
        host: {
          osuId: doStatus.host?.osuId ?? row.host_osu_id,
          username: doStatus.host?.username ?? row.host_username,
          avatar: doStatus.host?.avatar ?? fallbackAvatar,
        },
        title: doStatus.title ?? row.title,
        beatmap: doStatus.beatmap ?? null,
        participantCount: doStatus.participantCount ?? 0,
        maxParticipants: doStatus.maxParticipants ?? LIVE_MAX_PARTICIPANTS,
        participants: doStatus.participants ?? [],
        roomSettings: doStatus.roomSettings ?? null,
        createdAt: doStatus.createdAt ?? row.created_at,
        expiresAt: doStatus.expiresAt ?? row.expires_at,
      },
      200,
      { 'Cache-Control': 'no-store' },
    );
  } catch {
    return unavailable();
  }
}

export async function apiLiveRoomTicket(request: Request, env: Env, rawCode: string): Promise<Response> {
  const code = rawCode.toLowerCase();
  const room = await getActiveRoom(env.DB, code);
  const ended = () => json({ error: '直播间不存在或已结束' }, 404, { 'Cache-Control': 'no-store' });
  const unavailable = () => json({ error: '直播服务暂时不可用' }, 503, { 'Cache-Control': 'no-store' });
  if (!room) return ended();
  const backend = normalizeRoomBackend(room.room_backend);
  const now = Date.now();
  if (backend === 'external' && !getExternalLiveServer(env)) return unavailable();
  if (room.expires_at <= now) {
    if (backend === 'do') return ended();
    const lease = await syncExternalRoomLease(env, room, now);
    if (lease.alive === 'unknown') return unavailable();
    if (!lease.alive) {
      if (!await markRoomClosed(env.DB, room, now, lease.maxExpiresAt)) return unavailable();
      return ended();
    }
  }

  const user = await sessionSubjectForStatus(request, env);
  if (!user && parseCookies(request.headers.get('Cookie'))[SESSION_COOKIE]) {
    return json({ error: '登录会话已失效，请重新登录或登出后以游客身份加入' }, 401, { 'Cache-Control': 'private, no-store' });
  }
  if (user?.status === 'suspended' && user.id === room.host_user_id) return statusGuard(user)!;
  if (user && user.status === 'banned') {
    return json({ error: '账号已被封禁，无法进入直播间' }, 403, { 'Cache-Control': 'private, no-store' });
  }
  let guestName: string | undefined;
  let guestId: string | null = null;
  try {
    const rawBody = await readBoundedBody(request, 64 * 1024);
    if (rawBody.byteLength > 0) {
      const body = JSON.parse(new TextDecoder().decode(rawBody)) as { guestName?: unknown; guestId?: unknown };
      if (typeof body?.guestName === 'string') guestName = body.guestName;
      guestId = sanitizeLiveGuestId(body?.guestId);
    }
  } catch (err: unknown) {
    if (Number((err as { status?: number })?.status) === 413) {
      return json({ error: '请求体过大' }, 413);
    }
    // ignore
  }

  let guestIpHash: string | null = null;
  if (!user) {
    const rawIp = request.headers.get('CF-Connecting-IP')?.trim() || '';
    if (rawIp) {
      guestIpHash = (await sha256Hex(new TextEncoder().encode(`live-ip:${code}:${rawIp}`))).slice(0, 32);
    }
  }

  const ticketRes = await liveRoomBackendFetch(env, code, backend, '/internal/ticket', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      userId: user ? user.id : null,
      sessionHash: user ? await liveSessionHash(request) : null,
      osuId: user ? user.osu_id : null,
      username: user ? user.username : undefined,
      avatar: user ? (user.avatar || null) : null,
      guestName,
      guestId,
      guestIpHash,
      readOnly: user?.status === 'suspended',
    }),
  });
  if (!ticketRes.ok) {
    const err = (await ticketRes.json().catch(() => ({ error: '无法加入直播间' }))) as { error?: string };
    if (ticketRes.status === 404) {
      await markRoomClosed(env.DB, room, Date.now());
    }
    return json({ error: err.error ?? '无法加入直播间' }, ticketRes.status, { 'Cache-Control': 'no-store' });
  }
  const data = (await ticketRes.json()) as {
    ticket: string;
    participant: LiveParticipant;
    roomTitle: string;
    hostUsername: string;
  };
  const url = new URL(request.url);
  const endpoints = buildLiveEndpointFields(env, url, code, data.ticket, backend);
  const payload: LiveJoinTicketResponse = {
    code,
    shareUrl: `${url.origin}/l/${code}`,
    ...endpoints,
    roomTitle: data.roomTitle || room.title,
    hostUsername: data.hostUsername || room.host_username,
    self: data.participant,
  };
  return json(payload, 200, { 'Cache-Control': 'private, no-store' });
}

export async function apiLiveRoomWs(request: Request, env: Env, rawCode: string): Promise<Response> {
  const code = rawCode.toLowerCase();
  const room = await getWorkerRoom(env.DB, code);
  if (room instanceof Response) return room;
  const url = new URL(request.url);
  const stub = liveRoomStub(env, code);
  const forwarded = new Request(`https://live.internal/ws${url.search}`, request);
  return stub.fetch(forwarded);
}

// A closing row denies new traffic immediately and serves as the persistent delivery queue.
// The generation prevents a delayed retry from closing a new room reusing the same short code.
async function deliverRoomClose(env: Env, row: {code:string;created_at:number}): Promise<boolean> {
  try {
    const closing = await env.DB.prepare(`SELECT b.backend AS room_backend ${LIVE_ROOM_WITH_BACKEND}
      WHERE r.code = ? AND r.created_at = ? AND r.status = 'closing'`)
      .bind(row.code, row.created_at).first<{ room_backend: string | null }>();
    if (!closing) return true;
    const backend = normalizeRoomBackend(closing.room_backend);
    const result = await liveRoomBackendFetch(
      env,
      row.code,
      backend,
      '/internal/close?generation='+row.created_at,
      {method:'POST'},
    );
    if (!result.ok && !(backend === 'external' && result.status === 404)) throw new Error('close delivery not acknowledged');
    await env.DB.prepare("UPDATE live_rooms SET status='closed' WHERE code=? AND created_at=? AND status='closing'")
      .bind(row.code,row.created_at).run();
    return true;
  } catch {
    // Keep failed deliveries at the back of the next bounded scan, including after eviction.
    await env.DB.prepare("UPDATE live_rooms SET expires_at=MAX(expires_at,?) WHERE code=? AND created_at=? AND status='closing'")
      .bind(Date.now()+LIVE_CLOSED_RETAIN_MS,row.code,row.created_at).run().catch(()=>{});
    return false;
  }
}

export async function apiLiveRoomClose(request: Request, env: Env, rawCode: string): Promise<Response> {
  const auth = await requireAuth(request, env);
  if ('res' in auth) return auth.res;
  const denied = statusGuard(auth.user);
  if (denied) return denied;
  const code = rawCode.toLowerCase();
  if (!isValidLiveRoomCode(code)) return json({ error: '房间号无效' }, 400);
  await ensureLiveSchema(env.DB);
  const room = await env.DB.prepare('SELECT * FROM live_rooms WHERE code = ?').bind(code).first<LiveRoomRow>();
  if (!room) return json({ error: '直播间不存在' }, 404);
  if (room.host_user_id !== auth.user.id) return json({ error: '只有主播可以结束直播' }, 403);

  if (room.status === 'closed' || room.status === 'deleting') return json({ok:true});
  await env.DB.prepare("UPDATE live_rooms SET status='closing',expires_at=MIN(expires_at,?) WHERE code=? AND created_at=? AND status IN ('active','creating')")
    .bind(Date.now()+LIVE_CLOSED_RETAIN_MS,code,room.created_at).run();
  const delivered = await deliverRoomClose(env, room);
  return json({ ok: true, pending: !delivered }, delivered ? 200 : 202);
}

interface ReuseCandidate {
  sha256: string;
  size: number;
  contentType: string;
  sourceKey: string;
}

/**
 * 仅针对已验证主播本人：在 R2 服务端直接流式复用其最近直播间或云存档中已存在的同 SHA-256 资源，
 * 让大体积音频/背景免去跨网重复上传；严禁跨账号查询或复用。
 */
async function tryReuseHostBlobs(
  env: Env,
  room: LiveRoomRow,
  writer: LiveWriter,
  missingHashes: readonly string[],
  existing: Set<string>,
  currentCount: number,
  currentBytes: number,
): Promise<number> {
  if (missingHashes.length === 0 || currentCount >= LIVE_MAX_ROOM_BLOBS || currentBytes >= LIVE_MAX_ROOM_BYTES) {
    return 0;
  }
  const now = Date.now();
  const hashJson = JSON.stringify(missingHashes);
  const candidatesBySha = new Map<string, ReuseCandidate>();

  // 1. 优先复用主播本人其他未过期直播间中的临时资源（保留精确 Content-Type）
  try {
    const prevLive = await env.DB.prepare(
      `SELECT b.room_code, b.sha256, b.size, b.content_type, b.object_key
       FROM live_blob_inventory b
       JOIN live_rooms r ON r.code = b.room_code
       WHERE r.host_user_id = ? AND r.expires_at > ? AND b.room_code != ? AND b.state IN ('ready','legacy')
         AND b.sha256 IN (SELECT value FROM json_each(?))
       ORDER BY b.size DESC
       LIMIT 24`,
    )
      .bind(room.host_user_id, now, room.code, hashJson)
      .all<{ object_key: string; room_code: string; sha256: string; size: number; content_type: string }>();
    for (const row of prevLive.results) {
      if (candidatesBySha.has(row.sha256)) continue;
      if (!Number.isSafeInteger(row.size) || row.size < 0 || row.size > LIVE_MAX_BLOB_BYTES) continue;
      candidatesBySha.set(row.sha256, {
        sha256: row.sha256,
        size: row.size,
        contentType: sanitizeLiveContentType(row.content_type),
        sourceKey: row.object_key,
      });
    }
  } catch {
    // best effort
  }

  // 2. 补充复用主播本人编辑器云存档中已校验入库的资源（排除待回收对象）
  const remaining = missingHashes.filter((h) => !candidatesBySha.has(h));
  if (remaining.length > 0) {
    try {
      const editorRows = await env.DB.prepare(
        `SELECT b.sha256, b.size,
                COALESCE(o.object_key, 'editor/' || b.user_id || '/' || b.sha256) AS object_key
         FROM editor_blobs b
         LEFT JOIN editor_blob_objects o ON o.user_id = b.user_id AND o.sha256 = b.sha256
         LEFT JOIN editor_blob_deletions d ON d.user_id = b.user_id AND d.sha256 = b.sha256
         WHERE b.user_id = ? AND d.sha256 IS NULL
           AND b.sha256 IN (SELECT value FROM json_each(?))
         ORDER BY b.size DESC
         LIMIT 24`,
      )
        .bind(room.host_user_id, JSON.stringify(remaining))
        .all<{ sha256: string; size: number; object_key: string }>();
      for (const row of editorRows.results) {
        if (candidatesBySha.has(row.sha256)) continue;
        if (!Number.isSafeInteger(row.size) || row.size < 0 || row.size > LIVE_MAX_BLOB_BYTES) continue;
        candidatesBySha.set(row.sha256, {
          sha256: row.sha256,
          size: row.size,
          contentType: 'application/octet-stream',
          sourceKey: row.object_key,
        });
      }
    } catch {
      // editor_blobs / editor_blob_objects 表尚未初始化时安全忽略
    }
  }

  if (candidatesBySha.size === 0) return 0;

  // 优先复用体积最大的文件（歌曲主音频/背景），严格遵守单房配额与 Worker 子请求上限。
  const sorted = [...candidatesBySha.values()].sort((a, b) => b.size - a.size);
  const selected: ReuseCandidate[] = [];
  let projectedCount = currentCount;
  let projectedBytes = currentBytes;
  for (const cand of sorted) {
    if (selected.length >= MAX_SERVER_REUSE_COPIES) break;
    if (projectedCount + 1 > LIVE_MAX_ROOM_BLOBS) break;
    if (projectedBytes + cand.size > LIVE_MAX_ROOM_BYTES) continue;
    selected.push(cand);
    projectedCount++;
    projectedBytes += cand.size;
  }
  if (selected.length === 0) return 0;

  let count = 0;
  await runBounded(selected, 4, async cand => {
    try {
      await storeLiveBlob(env, room.code, cand, writer, async key => {
        const src = await env.SOUNDS.get(cand.sourceKey);
        if (!src || src.size !== cand.size) {
          await src?.body.cancel().catch(() => {});
          throw new Error('复用来源已失效');
        }
        await env.SOUNDS.put(key, src.body, {httpMetadata:{contentType:cand.contentType}});
      });
      existing.add(cand.sha256);
      count++;
    } catch { /* 预留冲突或来源已清理：客户端重试。 */ }
  });
  return count;
}

export async function apiLiveBlobsCheck(request: Request, env: Env, rawCode: string): Promise<Response> {
  const code = rawCode.toLowerCase();
  const room = await getWorkerRoom(env.DB, code);
  if (room instanceof Response) return room;
  const auth = await authorizeLiveUpload(request, env, room);
  if (!auth.allowed) return json({ error: '无权上传直播资源' }, 403);

  let body: { hashes?: unknown } | null = null;
  try {
    const rawBody = await readBoundedBody(request, 256 * 1024);
    body = JSON.parse(new TextDecoder().decode(rawBody)) as { hashes?: unknown };
  } catch (err: unknown) {
    if (Number((err as { status?: number })?.status) === 413) {
      return json({ error: '请求体过大' }, 413);
    }
    body = null;
  }
  if (!body || !Array.isArray(body.hashes) || body.hashes.length > 300) {
    return json({ error: '参数不合法' }, 400);
  }
  const hashes = [...new Set(body.hashes.filter((h): h is string => typeof h === 'string' && LIVE_SHA256_RE.test(h)))];
  if (hashes.length === 0) return json({ existing: [], missing: [] });

  const inventory = await liveBlobInventory(env, code, hashes);
  const {currentCount,currentBytes}=inventory;
  const existing = new Set(inventory.existing.keys());

  const stillMissing = hashes.filter((h) => !existing.has(h));
  if (auth.isHost && stillMissing.length > 0) {
    await tryReuseHostBlobs(env, room, auth.writer, stillMissing, existing, currentCount, currentBytes);
  }

  return json({
    existing: hashes.filter((h) => existing.has(h)),
    missing: hashes.filter((h) => !existing.has(h)),
  });
}

export async function apiLiveBlobPut(request: Request, env: Env, rawCode: string, sha256: string): Promise<Response> {
  const code = rawCode.toLowerCase();
  const room = await getWorkerRoom(env.DB, code);
  if (room instanceof Response) return room;
  if (!LIVE_SHA256_RE.test(sha256)) return json({ error: '无效的文件哈希' }, 400);
  const auth = await authorizeLiveUpload(request, env, room);
  if (!auth.allowed) return json({ error: '无权上传直播资源' }, 403);

  const declared = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > LIVE_MAX_BLOB_BYTES) {
    return json({ error: `单个直播资源不能超过 ${Math.round(LIVE_MAX_BLOB_BYTES / 1048576)} MB` }, 413);
  }

  const inventory = await liveBlobInventory(env, code, [sha256]);
  if (inventory.existing.has(sha256)) {
    await request.body?.cancel().catch(() => {});
    return json({sha256, size: inventory.existing.get(sha256), deduplicated:true});
  }

  let bytes: Uint8Array;
  try {
    bytes = await readBoundedBody(request, LIVE_MAX_BLOB_BYTES);
  } catch (err: unknown) {
    const status = Number((err as { status?: number })?.status) || 413;
    return json({ error: `单个直播资源不能超过 ${Math.round(LIVE_MAX_BLOB_BYTES / 1048576)} MB` }, status);
  }
  const actual = await sha256Hex(bytes);
  if (actual !== sha256) return json({ error: '文件校验和不匹配' }, 400);

  const contentType = sanitizeLiveContentType(request.headers.get('Content-Type'));
  try {
    const result = await storeLiveBlob(env, code, {sha256,size:bytes.byteLength,contentType}, auth.writer, async key => {
      await env.SOUNDS.put(key, bytes, {httpMetadata:{contentType}});
    });
    return json({sha256,size:bytes.byteLength,deduplicated:result==='existing'}, result==='existing' ? 200 : 201);
  } catch (e) {
    if (e instanceof LiveBlobError) return json({error:e.message},e.status);
    throw e;
  }
}

/**
 * POST /api/live/rooms/:code/blobs/batch
 * 二进制打包批量上传小文件（4B BE headerLen + UTF-8 JSON { items: [{ sha256, size, contentType? }] } + 原始字节拼接）。
 */
export async function apiLiveBlobsBatchPut(request: Request, env: Env, rawCode: string): Promise<Response> {
  const code = rawCode.toLowerCase();
  const room = await getWorkerRoom(env.DB, code);
  if (room instanceof Response) return room;
  const auth = await authorizeLiveUpload(request, env, room);
  if (!auth.allowed) return json({ error: '无权上传直播资源' }, 403);

  const maxBodyBytes = LIVE_BATCH_MAX_BYTES + BATCH_HEADER_MAX_BYTES + 4;
  const declared = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > maxBodyBytes) {
    return json({ error: `批量上传单次不能超过 ${Math.round(LIVE_BATCH_MAX_BYTES / 1048576)} MB` }, 413);
  }

  let body: Uint8Array;
  try {
    body = await readBoundedBody(request, maxBodyBytes);
  } catch (err: unknown) {
    const status = Number((err as { status?: number })?.status) || 413;
    return json({ error: `批量上传单次不能超过 ${Math.round(LIVE_BATCH_MAX_BYTES / 1048576)} MB` }, status);
  }

  if (body.byteLength < 6) return json({ error: '批量上传载荷格式错误' }, 400);
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const headerLen = view.getUint32(0, false);
  if (headerLen < 2 || headerLen > BATCH_HEADER_MAX_BYTES || 4 + headerLen > body.byteLength) {
    return json({ error: '批量上传头部长度不合法' }, 400);
  }

  let header: { items?: unknown } | null = null;
  try {
    header = JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + headerLen))) as { items?: unknown };
  } catch {
    return json({ error: '批量上传头部解析失败' }, 400);
  }
  if (!header || !Array.isArray(header.items) || header.items.length === 0 || header.items.length > LIVE_BATCH_MAX_ITEMS) {
    return json({ error: `单次批量上传最多支持 ${LIVE_BATCH_MAX_ITEMS} 个文件` }, 400);
  }

  interface ParsedBatchItem {
    sha256: string;
    size: number;
    contentType: string;
    bytes: Uint8Array;
  }

  const parsed: ParsedBatchItem[] = [];
  let offset = 4 + headerLen;
  let totalPayloadBytes = 0;
  for (const rawItem of header.items) {
    if (!rawItem || typeof rawItem !== 'object') return json({ error: '批量上传条目格式错误' }, 400);
    const it = rawItem as { sha256?: unknown; size?: unknown; contentType?: unknown };
    if (typeof it.sha256 !== 'string' || !LIVE_SHA256_RE.test(it.sha256)) {
      return json({ error: '无效的文件哈希' }, 400);
    }
    const size = typeof it.size === 'number' ? it.size : NaN;
    if (!Number.isInteger(size) || size < 0 || size > LIVE_BATCH_ITEM_MAX_BYTES) {
      return json({ error: '批量上传单文件体积超出限制' }, 400);
    }
    if (offset + size > body.byteLength) return json({ error: '批量上传载荷截断' }, 400);
    totalPayloadBytes += size;
    if (totalPayloadBytes > LIVE_BATCH_MAX_BYTES) {
      return json({ error: `批量上传单次不能超过 ${Math.round(LIVE_BATCH_MAX_BYTES / 1048576)} MB` }, 413);
    }
    parsed.push({
      sha256: it.sha256,
      size,
      contentType: sanitizeLiveContentType(it.contentType),
      bytes: body.subarray(offset, offset + size),
    });
    offset += size;
  }
  if (offset !== body.byteLength) return json({ error: '批量上传存在多余尾随字节' }, 400);

  const {existing, currentCount, currentBytes} = await liveBlobInventory(env, code, parsed.map(i=>i.sha256));
  const deduplicated: string[] = [];
  const toInsert: ParsedBatchItem[] = [];
  const seenInBatch = new Set<string>();
  let newBytes = 0;
  for (const item of parsed) {
    if (existing.has(item.sha256)) {
      if (!deduplicated.includes(item.sha256)) deduplicated.push(item.sha256);
      continue;
    }
    // A second copy in this request is not proof that the first one reached R2.
    if (seenInBatch.has(item.sha256)) continue;
    seenInBatch.add(item.sha256);
    toInsert.push(item);
    newBytes += item.size;
  }

  if (toInsert.length === 0) {
    return json({ uploaded: [], deduplicated }, 200);
  }
  if (currentCount + toInsert.length > LIVE_MAX_ROOM_BLOBS) {
    return json({ error: `单场直播临时文件数量已达上限（${LIVE_MAX_ROOM_BLOBS} 个）` }, 413);
  }
  if (currentBytes + newBytes > LIVE_MAX_ROOM_BYTES) {
    return json({ error: `单场直播临时资源总量不能超过 ${Math.round(LIVE_MAX_ROOM_BYTES / 1048576)} MB` }, 413);
  }

  const digests = await Promise.all(toInsert.map((item) => sha256Hex(item.bytes)));
  for (let i = 0; i < toInsert.length; i++) {
    if (digests[i] !== toInsert[i].sha256) {
      return json({ error: '文件校验和不匹配' }, 400);
    }
  }

  const uploaded: string[] = [];
  let failure: LiveBlobError | null = null;
  await runBounded(toInsert, 8, async item => {
    try {
      const result = await storeLiveBlob(env, code, item, auth.writer, async key => {
        await env.SOUNDS.put(key,item.bytes,{httpMetadata:{contentType:item.contentType}});
      });
      (result==='existing' ? deduplicated : uploaded).push(item.sha256);
    } catch(e) {
      failure = e instanceof LiveBlobError ? e : new LiveBlobError(502,'上传直播资源失败，请重试');
    }
  });
  if (failure) {
    const e = failure as LiveBlobError;
    return json({error:e.message,uploaded,deduplicated},e.status);
  }
  return json({uploaded,deduplicated},uploaded.length ? 201 : 200);
}

export async function apiLiveBlobGet(request: Request, env: Env, rawCode: string, sha256: string): Promise<Response> {
  const code = rawCode.toLowerCase();
  if (!isValidLiveRoomCode(code)) return json({ error: '直播间不存在或已结束' }, 404);
  await ensureLiveSchema(env.DB);
  const validHash = LIVE_SHA256_RE.test(sha256);
  const row = checkWorkerRoom(await env.DB.prepare(
    `SELECT r.*, b.backend AS room_backend, i.size, i.content_type, i.object_key, i.state
     ${LIVE_ROOM_WITH_BACKEND}
     LEFT JOIN live_blob_inventory i ON i.room_code = r.code AND i.sha256 = ? AND i.state IN ('ready','legacy')
     WHERE r.code = ? AND r.status = 'active'`,
  ).bind(validHash ? sha256 : null, code)
    .first<RoutedLiveRoom & { object_key: string | null; size: number; content_type: string; state: string }>());
  if (row instanceof Response) return row;
  if (!validHash) return json({ error: '无效的文件哈希' }, 400);
  if (!row.object_key) return json({ error: '直播资源不存在或直播间已结束' }, 404);

  const key = row.object_key;
  if (row.state==='legacy' && (await env.SOUNDS.head(key))?.size!==row.size) {
    return json({error:'旧直播资源尚未就绪或已失效'},404);
  }
  const rangeHeader = request.headers.get('Range');
  const commonHeaders: Record<string, string> = {
    'Content-Type': sanitizeLiveContentType(row.content_type),
    'Content-Disposition': 'attachment',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600, immutable',
  };

  if (request.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: { ...commonHeaders, 'Content-Length': String(row.size) },
    });
  }

  if (rangeHeader) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (m && (m[1] || m[2])) {
      const total = row.size;
      const start = m[1] ? Number(m[1]) : Math.max(0, total - Number(m[2]));
      let end = m[2] ? (m[1] ? Number(m[2]) : total - 1) : total - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
      }
      end = Math.min(end, total - 1);
      const length = end - start + 1;
      const obj = await env.SOUNDS.get(key, { range: { offset: start, length } });
      if (!obj) return json({ error: '直播资源不存在' }, 404);
      return new Response(obj.body, {
        status: 206,
        headers: {
          ...commonHeaders,
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Content-Length': String(length),
        },
      });
    }
  }

  const obj = await env.SOUNDS.get(key);
  if (!obj) return json({ error: '直播资源不存在' }, 404);
  return new Response(obj.body, {
    status: 200,
    headers: { ...commonHeaders, 'Content-Length': String(obj.size) },
  });
}

/** Cron 定期清理已关闭或过期的直播间及其 R2 临时资源。 */
export async function cleanupExpiredLiveRooms(env: Env): Promise<number> {
  await ensureLiveSchema(env.DB);
  const now = Date.now();
  await reapLiveBlobWrites(env, now);
  const due = await env.DB.prepare(`SELECT r.* FROM live_rooms r
    JOIN live_room_backends b ON b.code = r.code AND b.created_at = r.created_at
    WHERE r.status = 'active' AND r.expires_at <= ? AND b.backend = 'external'
    ORDER BY r.expires_at, r.code LIMIT 50`).bind(now + EXTERNAL_LEASE_REFRESH_LEAD_MS).all<LiveRoomRow>();
  const externalClosures: [string, number][] = [];
  await runBounded(due.results, 4, async row => {
    const lease = await syncExternalRoomLease(env, row, now);
    if (lease.alive === true) return;
    if (lease.alive === 'unknown' && now < row.expires_at + EXTERNAL_UNREACHABLE_GRACE_MS) return;
    if (lease.alive === false) {
      await env.DB.prepare(`UPDATE live_rooms SET expires_at = MIN(expires_at, ?)
        WHERE code = ? AND created_at = ? AND status = 'active' AND expires_at = ?`)
        .bind(now, row.code, row.created_at, row.expires_at).run();
    }
    externalClosures.push([row.code, row.created_at]);
  });
  await env.DB.prepare(`UPDATE live_rooms SET status='closing' WHERE code IN
    (SELECT r.code FROM live_rooms r
     LEFT JOIN live_room_backends b ON b.code = r.code AND b.created_at = r.created_at AND b.backend = 'external'
     WHERE r.status IN ('creating','active') AND r.expires_at <= ?
       AND (r.status = 'creating' OR b.code IS NULL OR (r.code, r.created_at) IN
         (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)))
     ORDER BY r.expires_at LIMIT 50)`).bind(now, JSON.stringify(externalClosures)).run();
  const closing = await env.DB.prepare("SELECT code,created_at FROM live_rooms WHERE status='closing' ORDER BY expires_at,code LIMIT 50")
    .all<{code:string;created_at:number}>();
  await runBounded(closing.results,4,row=>deliverRoomClose(env,row).then(()=>{}));
  const stale = await env.DB.prepare("SELECT code, created_at FROM live_rooms WHERE status IN ('closed','deleting') AND expires_at<=? LIMIT 50")
    .bind(now).all<{code:string;created_at:number}>();
  if (stale.results.length === 0) return 0;

  let cleaned = 0;
  const deleting = "SELECT 1 FROM live_rooms WHERE code = ? AND created_at = ? AND status = 'deleting'";
  for (const { code, created_at } of stale.results) {
    try {
      const claim = await env.DB.prepare(`UPDATE live_rooms SET status='deleting'
        WHERE code=? AND created_at=? AND status IN ('closed','deleting') AND expires_at<=?`)
        .bind(code, created_at, now).run();
      if (!claim.meta.changes) continue;
      const keys = await listAllKeys(env.SOUNDS, `live/${code}/`);
      if (keys.length > 0) {
        if (!await env.DB.prepare(deleting).bind(code, created_at).first()) continue;
        await deleteKeys(env.SOUNDS, keys);
      }
      const [, , , removed] = await env.DB.batch([
        env.DB.prepare(`DELETE FROM live_room_blobs WHERE room_code = ? AND EXISTS (${deleting})`).bind(code, code, created_at),
        env.DB.prepare(`UPDATE live_blob_writes SET state='cleanup' WHERE room_code=? AND EXISTS (${deleting})`).bind(code, code, created_at),
        env.DB.prepare('DELETE FROM live_room_backends WHERE code = ? AND created_at = ?').bind(code, created_at),
        env.DB.prepare("DELETE FROM live_rooms WHERE code = ? AND created_at = ? AND status='deleting'").bind(code, created_at),
      ]);
      cleaned += removed.meta.changes;
    } catch (err) {
      console.error('[live] cleanup failed for room', code, err);
    }
  }
  return cleaned;
}
