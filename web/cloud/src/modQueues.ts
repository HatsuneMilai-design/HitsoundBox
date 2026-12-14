/**
 * modQueues.ts — Mod Queue 队列与投稿后端（D1 + R2）。
 *
 * 规则：
 * - 每个已登录用户可创建/配置自己的 Mod Queue（名称、简介、开关、是否显示在大厅、投稿列表可见性、待阅上限）。
 * - 未上架大厅（is_listed=0）时仅从大厅列表隐藏，直达链接 / 个人主页仍可访问。
 * - 投稿需登录；支持 osu! 谱面链接与 .osz 压缩包（≤50MB，不支持单独 .osu 文件）。
 * - 防刷：同一玩家在单个队列同时最多 3 张待阅，单队列待阅总数受 max_pending（1..50）限制。
 * - .osz 文件存 R2（不占个人音效库配额），移入已阅后保留 14 天、未阅最长保留 30 天，到期定时清理。
 * - 权限：.osz 原文件仅队列主、投稿人本人与管理员可下载/在编辑器打开。
 */
import { detailPage, DETAIL_PAGE_SIZE, readDetailCursor } from './pageCursor';
import { notifyUsers, queryAll, queryOne } from './db';
import { getOsuOAuthConfig, type Env } from './env';
import { errorResponse, isAdmin, json, requireAuth, requireWriter, sessionUser, statusGuard } from './guards';
import { fetchBeatmapInfo, parseBeatmapUrl } from './beatmapInfo';
import { readBoundedBody } from './bodyLimit';
import { withEventMediaReferences } from './eventMediaLifecycle';
import { hit, rateLimitsEnabled } from './rateLimit';
import { ensureSchemaOnce } from './schemaOnce';
import { extractZipEntry, readZipEntries } from './zipReader';

export const MOD_QUEUE_OSZ_MAX_BYTES = 50 * 1024 * 1024; // 50 MB
export const MOD_QUEUE_MAX_PENDING_CAP = 50;
export const MOD_QUEUE_PER_SUBMITTER_PENDING_CAP = 3;
export const MOD_QUEUE_SUBMITTER_ACTIVE_OSZ_MAX_COUNT = 5;
export const MOD_QUEUE_SUBMITTER_ACTIVE_OSZ_MAX_BYTES = 150 * 1024 * 1024; // 150 MB
export const MOD_QUEUE_GLOBAL_ACTIVE_OSZ_MAX_COUNT = 200;
export const MOD_QUEUE_GLOBAL_ACTIVE_OSZ_MAX_BYTES = 4 * 1024 * 1024 * 1024; // 4 GB
export const MOD_QUEUE_OSZ_UNREAD_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const MOD_QUEUE_OSZ_READ_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const MAX_NAME_LEN = 80;
const MAX_DESC_LEN = 1000;
const MAX_NOTE_LEN = 500;
const MAX_OWNER_NOTE_LEN = 5000;
const MAX_OSU_PARSE_BYTES = 2 * 1024 * 1024;
const OSZ_UPLOAD_LEASE_MS = 24 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const privateJson = (body: unknown, status = 200) => json(body, status, { 'Cache-Control': 'private, no-store' });

export async function ensureModQueueSchema(db: D1Database): Promise<void> {
  await ensureSchemaOnce(db, 'mod_queues', 2, [
    `CREATE TABLE IF NOT EXISTS mod_queues (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      is_open INTEGER NOT NULL DEFAULT 0,
      is_listed INTEGER NOT NULL DEFAULT 0,
      submissions_public INTEGER NOT NULL DEFAULT 1,
      max_pending INTEGER NOT NULL DEFAULT 50,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_mod_queues_listed ON mod_queues(is_listed, is_open, updated_at DESC)`,
    `CREATE TABLE IF NOT EXISTS mod_queue_submissions (
      id TEXT PRIMARY KEY,
      queue_user_id INTEGER NOT NULL REFERENCES mod_queues(user_id) ON DELETE CASCADE,
      submitter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source_type TEXT NOT NULL,
      osu_url TEXT,
      beatmapset_id INTEGER,
      beatmap_id INTEGER,
      title TEXT,
      artist TEXT,
      mapper TEXT,
      difficulty TEXT,
      difficulty_count INTEGER NOT NULL DEFAULT 1,
      stars REAL,
      bpm REAL,
      background TEXT,
      preview_url TEXT,
      osz_r2_key TEXT,
      osz_filename TEXT,
      osz_size INTEGER,
      osz_expires_at INTEGER,
      osz_expired INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      owner_note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'unread',
      created_at INTEGER NOT NULL,
      read_at INTEGER,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_mq_sub_queue_status ON mod_queue_submissions(queue_user_id, status, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_mq_sub_submitter ON mod_queue_submissions(submitter_id, queue_user_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_mq_sub_osz_exp ON mod_queue_submissions(osz_expires_at) WHERE osz_r2_key IS NOT NULL`,
    `CREATE TABLE IF NOT EXISTS mod_queue_osz_deletions (
      object_key TEXT PRIMARY KEY,
      attempted_at INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TRIGGER IF NOT EXISTS trg_mq_osz_after_delete AFTER DELETE ON mod_queue_submissions
    WHEN OLD.osz_r2_key IS NOT NULL
    BEGIN
      INSERT OR IGNORE INTO mod_queue_osz_deletions(object_key) VALUES(OLD.osz_r2_key);
    END`,
    `CREATE TRIGGER IF NOT EXISTS trg_mq_osz_after_detach AFTER UPDATE OF osz_r2_key ON mod_queue_submissions
    WHEN OLD.osz_r2_key IS NOT NULL AND NEW.osz_r2_key IS NULL
    BEGIN
      INSERT OR IGNORE INTO mod_queue_osz_deletions(object_key) VALUES(OLD.osz_r2_key);
    END`,
    `CREATE INDEX IF NOT EXISTS idx_mq_osz_delete_retry ON mod_queue_osz_deletions(attempted_at, object_key)`,
  ]);
  await ensureSchemaOnce(db, 'mod_queues_pagination', 1, [
    `CREATE INDEX IF NOT EXISTS idx_queue_page ON mod_queue_submissions(queue_user_id,created_at DESC,id DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_queue_mine_page ON mod_queue_submissions(queue_user_id,submitter_id,created_at DESC,id DESC)`,
  ]);
  await ensureSchemaOnce(db, 'mod_queue_osz_uploads', 1, [
    'CREATE TABLE IF NOT EXISTS mod_queue_osz_uploads(object_key TEXT PRIMARY KEY,submitter_id INTEGER NOT NULL,size INTEGER NOT NULL,created_at INTEGER NOT NULL)',
    'CREATE INDEX IF NOT EXISTS idx_mq_upload_age ON mod_queue_osz_uploads(created_at,object_key)',
    'CREATE INDEX IF NOT EXISTS idx_mq_committed_osz ON mod_queue_submissions(osz_r2_key) WHERE osz_r2_key IS NOT NULL',
    'CREATE TABLE IF NOT EXISTS mod_queue_osz_sweep(id INTEGER PRIMARY KEY CHECK(id=1),cursor TEXT NOT NULL)',
    `CREATE TRIGGER IF NOT EXISTS trg_mq_upload_committed AFTER INSERT ON mod_queue_submissions
      WHEN NEW.osz_r2_key IS NOT NULL BEGIN DELETE FROM mod_queue_osz_uploads WHERE object_key=NEW.osz_r2_key; END`,
    `CREATE TRIGGER IF NOT EXISTS trg_mq_upload_reclaimed AFTER DELETE ON mod_queue_osz_uploads
      WHEN NOT EXISTS (SELECT 1 FROM mod_queue_submissions WHERE osz_r2_key=OLD.object_key)
      BEGIN INSERT OR IGNORE INTO mod_queue_osz_deletions(object_key) VALUES(OLD.object_key); END`,
  ]);
}

interface QueueRow {
  user_id: number;
  name: string;
  description: string;
  is_open: number;
  is_listed: number;
  submissions_public: number;
  max_pending: number;
  created_at: number;
  updated_at: number;
  owner_osu_id: number;
  owner_username: string;
  owner_avatar: string | null;
  pending_count?: number;
  read_count?: number;
}

interface SubmissionRow {
  id: string;
  queue_user_id: number;
  submitter_id: number;
  source_type: 'link' | 'osz';
  osu_url: string | null;
  beatmapset_id: number | null;
  beatmap_id: number | null;
  title: string | null;
  artist: string | null;
  mapper: string | null;
  difficulty: string | null;
  difficulty_count: number;
  stars: number | null;
  bpm: number | null;
  background: string | null;
  preview_url: string | null;
  osz_r2_key: string | null;
  osz_filename: string | null;
  osz_size: number | null;
  osz_expires_at: number | null;
  osz_expired: number;
  note: string;
  owner_note: string;
  status: 'unread' | 'read';
  created_at: number;
  read_at: number | null;
  updated_at: number;
  submitter_osu_id: number;
  submitter_username: string;
  submitter_avatar: string | null;
}

function serializeQueue(r: QueueRow) {
  return {
    userId: r.user_id,
    owner: {
      osuId: r.owner_osu_id,
      username: r.owner_username || `Player #${r.owner_osu_id}`,
      avatar: r.owner_avatar ?? '',
    },
    name: r.name || `${r.owner_username || '玩家'} 的 Mod Queue`,
    description: r.description ?? '',
    isOpen: Boolean(r.is_open),
    isListed: Boolean(r.is_listed),
    submissionsPublic: Boolean(r.submissions_public),
    maxPending: Number(r.max_pending) || MOD_QUEUE_MAX_PENDING_CAP,
    pendingCount: Number(r.pending_count ?? 0),
    readCount: Number(r.read_count ?? 0),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function serializeSubmission(
  r: SubmissionRow,
  viewerId: number | null,
  viewerIsOwner: boolean,
  viewerIsAdmin: boolean,
  now: number,
) {
  const isSubmitter = viewerId !== null && viewerId === r.submitter_id;
  const expired = Boolean(
    r.source_type === 'osz' &&
      (r.osz_expired || !r.osz_r2_key || (r.osz_expires_at !== null && r.osz_expires_at <= now)),
  );
  const canAccessOsz = r.source_type === 'osz' && !expired && (viewerIsOwner || isSubmitter || viewerIsAdmin);
  return {
    id: r.id,
    queueUserId: r.queue_user_id,
    sourceType: r.source_type,
    osuUrl: r.osu_url,
    beatmapsetId: r.beatmapset_id,
    beatmapId: r.beatmap_id,
    title: r.title,
    artist: r.artist,
    mapper: r.mapper,
    difficulty: r.difficulty,
    difficultyCount: Number(r.difficulty_count ?? 1),
    stars: r.stars,
    bpm: r.bpm,
    background: r.background,
    previewUrl: r.preview_url,
    oszFilename: r.osz_filename,
    oszSize: r.osz_size,
    oszExpiresAt: expired ? null : r.osz_expires_at,
    oszExpired: expired,
    canAccessOsz,
    note: r.note ?? '',
    ownerNote: r.owner_note ?? '',
    status: r.status,
    createdAt: r.created_at,
    readAt: r.read_at,
    updatedAt: r.updated_at,
    submitter: {
      osuId: r.submitter_osu_id,
      username: r.submitter_username || `Player #${r.submitter_osu_id}`,
      avatar: r.submitter_avatar ?? '',
    },
    isMine: isSubmitter,
    canWithdraw: isSubmitter && r.status === 'unread',
    canManage: viewerIsOwner,
  };
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, maxLen);
}

export function parseOsuTextMetadata(text: string): {
  title: string | null;
  artist: string | null;
  mapper: string | null;
  difficulty: string | null;
  beatmapsetId: number | null;
  beatmapId: number | null;
  bpm: number | null;
} {
  let section = '';
  let title = '';
  let titleUnicode = '';
  let artist = '';
  let artistUnicode = '';
  let mapper = '';
  let difficulty = '';
  let beatmapsetId: number | null = null;
  let beatmapId: number | null = null;
  let bpm: number | null = null;

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      section = line.slice(1, -1).trim();
      continue;
    }
    if (section === 'Metadata') {
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      const key = line.slice(0, colon).trim();
      const val = line.slice(colon + 1).trim();
      if (key === 'Title') title = val;
      else if (key === 'TitleUnicode') titleUnicode = val;
      else if (key === 'Artist') artist = val;
      else if (key === 'ArtistUnicode') artistUnicode = val;
      else if (key === 'Creator') mapper = val;
      else if (key === 'Version') difficulty = val;
      else if (key === 'BeatmapSetID') {
        const n = Number(val);
        if (Number.isSafeInteger(n) && n > 0) beatmapsetId = n;
      } else if (key === 'BeatmapID') {
        const n = Number(val);
        if (Number.isSafeInteger(n) && n > 0) beatmapId = n;
      }
    } else if (section === 'TimingPoints' && bpm === null) {
      const parts = line.split(',');
      if (parts.length >= 2) {
        const beatLength = Number(parts[1]);
        const uninherited = parts.length >= 7 ? Number(parts[6]) !== 0 : beatLength > 0;
        if (uninherited && Number.isFinite(beatLength) && beatLength > 0) {
          bpm = Math.round((60000 / beatLength) * 10) / 10;
        }
      }
    }
  }
  return {
    title: (titleUnicode || title) || null,
    artist: (artistUnicode || artist) || null,
    mapper: mapper || null,
    difficulty: difficulty || null,
    beatmapsetId,
    beatmapId,
    bpm,
  };
}

export function sanitizeFilename(name: string): string {
  // eslint-disable-next-line no-control-regex
  const base = name.replace(/^.*[/\\]/, '').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_').trim();
  const safe = base.slice(0, 160) || 'beatmap.osz';
  return safe.toLowerCase().endsWith('.osz') ? safe : `${safe}.osz`;
}

/** GET /api/mod-queues?q=&status=all|open&limit=&offset= */
export async function apiModQueuesList(request: Request, env: Env): Promise<Response> {
  try {
    await ensureModQueueSchema(env.DB);
    const params = new URL(request.url).searchParams;
    const q = (params.get('q') ?? '').trim();
    const status = params.get('status') === 'open' ? 'open' : 'all';
    const integer = (name: string, fallback: number) => {
      const raw = params.get(name)?.trim();
      return raw && Number.isSafeInteger(Number(raw)) ? Number(raw) : fallback;
    };
    const limit = Math.min(60, Math.max(1, integer('limit', 40)));
    const offset = Math.max(0, integer('offset', 0));

    const where: string[] = [
      'q.is_listed = 1',
      'COALESCE(u.is_system_user, 0) = 0',
      "COALESCE(u.status, 'normal') NOT IN ('suspended', 'banned')",
    ];
    const args: (string | number | null)[] = [];

    if (status === 'open') where.push('q.is_open = 1');
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
      if (/^\d+$/.test(q)) {
        where.push("(u.osu_id = ? OR q.name LIKE ? ESCAPE '\\' COLLATE NOCASE OR u.username LIKE ? ESCAPE '\\' COLLATE NOCASE)");
        args.push(Number(q), like, like);
      } else {
        where.push("(q.name LIKE ? ESCAPE '\\' COLLATE NOCASE OR q.description LIKE ? ESCAPE '\\' COLLATE NOCASE OR u.username LIKE ? ESCAPE '\\' COLLATE NOCASE)");
        args.push(like, like, like);
      }
    }

    const rows = await queryAll<QueueRow>(
      env.DB,
      `SELECT q.*, u.osu_id AS owner_osu_id, u.username AS owner_username, u.avatar AS owner_avatar,
              (SELECT COUNT(*) FROM mod_queue_submissions s WHERE s.queue_user_id = q.user_id AND s.status = 'unread') AS pending_count,
              (SELECT COUNT(*) FROM mod_queue_submissions s WHERE s.queue_user_id = q.user_id AND s.status = 'read') AS read_count
         FROM mod_queues q
         JOIN users u ON u.id = q.user_id
        WHERE ${where.join(' AND ')}
        ORDER BY q.is_open DESC, q.updated_at DESC, q.user_id ASC
        LIMIT ? OFFSET ?`,
      [...args, limit, offset],
    );

    const totalRow = await queryOne<{ cnt: number }>(
      env.DB,
      `SELECT COUNT(*) AS cnt
         FROM mod_queues q
         JOIN users u ON u.id = q.user_id
        WHERE ${where.join(' AND ')}`,
      args,
    );

    return json(
      {
        queues: rows.map(serializeQueue),
        total: Number(totalRow?.cnt ?? 0),
        limit,
        offset,
      },
      200,
      { 'Cache-Control': 'no-store' },
    );
  } catch (err) {
    return errorResponse(err, 'modQueues.list');
  }
}

/** GET /api/mod-queues/me */
export async function apiModQueueMeGet(request: Request, env: Env): Promise<Response> {
  const a = await requireAuth(request, env);
  if ('res' in a) return a.res;
  try {
    await ensureModQueueSchema(env.DB);
    const row = await queryOne<QueueRow>(
      env.DB,
      `SELECT q.*, u.osu_id AS owner_osu_id, u.username AS owner_username, u.avatar AS owner_avatar,
              (SELECT COUNT(*) FROM mod_queue_submissions s WHERE s.queue_user_id = q.user_id AND s.status = 'unread') AS pending_count,
              (SELECT COUNT(*) FROM mod_queue_submissions s WHERE s.queue_user_id = q.user_id AND s.status = 'read') AS read_count
         FROM mod_queues q
         JOIN users u ON u.id = q.user_id
        WHERE q.user_id = ?`,
      [a.user.id],
    );
    return privateJson({ queue: row ? serializeQueue(row) : null });
  } catch (err) {
    return errorResponse(err, 'modQueues.me.get');
  }
}

/** PUT /api/mod-queues/me */
export async function apiModQueueMePut(request: Request, env: Env): Promise<Response> {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  try {
    await ensureModQueueSchema(env.DB);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 32 * 1024)));
    } catch {
      return json({ error: '请求格式不正确' }, 400);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return json({ error: '请求格式不正确' }, 400);
    }

    const defaultName = `${a.user.username || '玩家'} 的 Mod Queue`;
    const name = cleanText(body.name, MAX_NAME_LEN) || defaultName;
    const description = cleanText(body.description, MAX_DESC_LEN);
    const isOpen = body.isOpen ? 1 : 0;
    const isListed = body.isListed ? 1 : 0;
    const submissionsPublic = body.submissionsPublic === false ? 0 : 1;
    const rawCap = Number(body.maxPending);
    const maxPending =
      Number.isInteger(rawCap) && rawCap >= 1 && rawCap <= MOD_QUEUE_MAX_PENDING_CAP
        ? rawCap
        : MOD_QUEUE_MAX_PENDING_CAP;

    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO mod_queues (user_id, name, description, is_open, is_listed, submissions_public, max_pending, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         is_open = excluded.is_open,
         is_listed = excluded.is_listed,
         submissions_public = excluded.submissions_public,
         max_pending = excluded.max_pending,
         updated_at = excluded.updated_at`,
    )
      .bind(a.user.id, name, description, isOpen, isListed, submissionsPublic, maxPending, now, now)
      .run();

    const row = await queryOne<QueueRow>(
      env.DB,
      `SELECT q.*, u.osu_id AS owner_osu_id, u.username AS owner_username, u.avatar AS owner_avatar,
              (SELECT COUNT(*) FROM mod_queue_submissions s WHERE s.queue_user_id = q.user_id AND s.status = 'unread') AS pending_count,
              (SELECT COUNT(*) FROM mod_queue_submissions s WHERE s.queue_user_id = q.user_id AND s.status = 'read') AS read_count
         FROM mod_queues q
         JOIN users u ON u.id = q.user_id
        WHERE q.user_id = ?`,
      [a.user.id],
    );
    return privateJson({ queue: serializeQueue(row!) });
  } catch (err) {
    return errorResponse(err, 'modQueues.me.put');
  }
}

/** GET /api/mod-queues/by-user/:osuId */
export async function apiModQueueByUser(request: Request, env: Env, osuIdSeg: string): Promise<Response> {
  try {
    const osuId = Number(osuIdSeg);
    if (!/^[1-9]\d*$/.test(osuIdSeg) || !Number.isSafeInteger(osuId)) {
      return json({ error: '队列不存在' }, 404);
    }
    await ensureModQueueSchema(env.DB);
    const viewer = await sessionUser(request, env);
    const viewerId = viewer?.id ?? null;
    const viewerIsAdmin = isAdmin(env, viewer);

    const row = await queryOne<QueueRow>(
      env.DB,
      `SELECT q.*, u.osu_id AS owner_osu_id, u.username AS owner_username, u.avatar AS owner_avatar,
              (SELECT COUNT(*) FROM mod_queue_submissions s WHERE s.queue_user_id = q.user_id AND s.status = 'unread') AS pending_count,
              (SELECT COUNT(*) FROM mod_queue_submissions s WHERE s.queue_user_id = q.user_id AND s.status = 'read') AS read_count
         FROM mod_queues q
         JOIN users u ON u.id = q.user_id
        WHERE u.osu_id = ? AND COALESCE(u.is_system_user, 0) = 0
          AND COALESCE(u.status, 'normal') NOT IN ('suspended', 'banned')`,
      [osuId],
    );
    if (!row) return json({ error: '该玩家尚未开通 Mod Queue' }, 404);

    const viewerIsOwner = viewerId !== null && viewerId === row.user_id;
    const canSeeAll = viewerIsOwner || viewerIsAdmin || Boolean(row.submissions_public);

    const cursor = readDetailCursor(request, 'cursor');
    const subRows = (canSeeAll || viewerId !== null) ? await queryAll<SubmissionRow>(env.DB,
      `SELECT s.*, u.osu_id AS submitter_osu_id, u.username AS submitter_username, u.avatar AS submitter_avatar
         FROM mod_queue_submissions s JOIN users u ON u.id=s.submitter_id WHERE s.queue_user_id=?` +
      (canSeeAll ? '' : ' AND s.submitter_id=?') +
      (cursor ? ' AND (s.created_at,s.id)<(?,?)' : '') +
      ' ORDER BY s.created_at DESC,s.id DESC LIMIT ?',
      [row.user_id, ...(canSeeAll ? [] : [viewerId]), ...(cursor ?? []), DETAIL_PAGE_SIZE+1]) : [];
    const page = detailPage(subRows, s => [s.created_at,s.id]);

    let myPendingCount = 0;
    if (viewerId !== null) {
      const cnt = await queryOne<{ cnt: number }>(
        env.DB,
        `SELECT COUNT(*) AS cnt FROM mod_queue_submissions
          WHERE queue_user_id = ? AND submitter_id = ? AND status = 'unread'`,
        [row.user_id, viewerId],
      );
      myPendingCount = Number(cnt?.cnt ?? 0);
    }

    const now = Date.now();
    return privateJson({
      queue: serializeQueue(row),
      nextCursor: page.nextCursor,
      submissions: page.items.map((s) => serializeSubmission(s, viewerId, viewerIsOwner, viewerIsAdmin, now)),
      viewerRole: viewerIsOwner ? 'owner' : viewerId !== null ? 'user' : 'guest',
      listHidden: !canSeeAll,
      myPendingCount,
      perSubmitterCap: MOD_QUEUE_PER_SUBMITTER_PENDING_CAP,
    });
  } catch (err) {
    return errorResponse(err, 'modQueues.byUser');
  }
}

/** POST /api/mod-queues/by-user/:osuId/submissions */
export async function apiModQueueSubmit(
  request: Request,
  env: Env,
  osuIdSeg: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  let uploadedKey: string | null = null;
  try {
    const osuId = Number(osuIdSeg);
    if (!/^[1-9]\d*$/.test(osuIdSeg) || !Number.isSafeInteger(osuId)) {
      return json({ error: '队列不存在' }, 404);
    }
    await ensureModQueueSchema(env.DB);

    const queue = await queryOne<QueueRow>(
      env.DB,
      `SELECT q.*, u.osu_id AS owner_osu_id, u.username AS owner_username, u.avatar AS owner_avatar,
              (SELECT COUNT(*) FROM mod_queue_submissions s WHERE s.queue_user_id = q.user_id AND s.status = 'unread') AS pending_count
         FROM mod_queues q
         JOIN users u ON u.id = q.user_id
        WHERE u.osu_id = ? AND COALESCE(u.is_system_user, 0) = 0
          AND COALESCE(u.status, 'normal') NOT IN ('suspended', 'banned')`,
      [osuId],
    );
    if (!queue) return json({ error: '该玩家尚未开通 Mod Queue' }, 404);
    if (Number(queue.user_id) === Number(a.user.id)) {
      return json({ error: '不能向自己的 Mod Queue 投稿' }, 400);
    }
    if (!queue.is_open) return json({ error: '该队列当前已暂停接收投稿' }, 409);

    const maxPending = Number(queue.max_pending) || MOD_QUEUE_MAX_PENDING_CAP;
    if (Number(queue.pending_count ?? 0) >= maxPending) {
      return json({ error: `该队列待阅已满（上限 ${maxPending} 张），请稍后再试` }, 409);
    }

    const myPending = await queryOne<{ cnt: number }>(
      env.DB,
      `SELECT COUNT(*) AS cnt FROM mod_queue_submissions
        WHERE queue_user_id = ? AND submitter_id = ? AND status = 'unread'`,
      [queue.user_id, a.user.id],
    );
    if (Number(myPending?.cnt ?? 0) >= MOD_QUEUE_PER_SUBMITTER_PENDING_CAP) {
      return json(
        { error: `你在该队列同时最多只能有 ${MOD_QUEUE_PER_SUBMITTER_PENDING_CAP} 张待阅投稿` },
        409,
      );
    }

    const ct = (request.headers.get('content-type') ?? '').toLowerCase();
    const id = crypto.randomUUID();
    const now = Date.now();

    let sourceType: 'link' | 'osz';
    let osuUrl: string | null = null;
    let beatmapsetId: number | null = null;
    let beatmapId: number | null = null;
    let title: string | null = null;
    let artist: string | null = null;
    let mapper: string | null = null;
    let difficulty: string | null = null;
    let difficultyCount = 1;
    let stars: number | null = null;
    let bpm: number | null = null;
    let background: string | null = null;
    let previewUrl: string | null = null;
    let oszR2Key: string | null = null;
    let oszFilename: string | null = null;
    let oszSize: number | null = null;
    let oszExpiresAt: number | null = null;
    let note = '';

    if (ct.includes('multipart/form-data')) {
      sourceType = 'osz';
      const maxFormBytes = MOD_QUEUE_OSZ_MAX_BYTES + 1024 * 1024;
      const contentLen = Number(request.headers.get('content-length') ?? 0);
      if (Number.isFinite(contentLen) && contentLen > maxFormBytes) {
        await request.body?.cancel().catch(() => {});
        return json({ error: '上传的 .osz 文件不能超过 50 MB' }, 413);
      }

      // 提前校验投稿人与全站活跃 .osz 总量（含未阅与未过期已阅），防止通过反复已阅绕过存储上限。
      const [subQuota, globalQuota] = await Promise.all([
        queryOne<{ cnt: number; bytes: number }>(
          env.DB,
          `SELECT COUNT(*) AS cnt, COALESCE(SUM(osz_size), 0) AS bytes
             FROM mod_queue_submissions
            WHERE submitter_id = ? AND osz_r2_key IS NOT NULL AND COALESCE(osz_expired, 0) = 0
              AND (osz_expires_at IS NULL OR osz_expires_at > ?)`,
          [a.user.id, now],
        ),
        queryOne<{ cnt: number; bytes: number }>(
          env.DB,
          `SELECT COUNT(*) AS cnt, COALESCE(SUM(osz_size), 0) AS bytes
             FROM mod_queue_submissions
            WHERE osz_r2_key IS NOT NULL AND COALESCE(osz_expired, 0) = 0
              AND (osz_expires_at IS NULL OR osz_expires_at > ?)`,
          [now],
        ),
      ]);
      if (
        Number(subQuota?.cnt ?? 0) >= MOD_QUEUE_SUBMITTER_ACTIVE_OSZ_MAX_COUNT ||
        Number(subQuota?.bytes ?? 0) >= MOD_QUEUE_SUBMITTER_ACTIVE_OSZ_MAX_BYTES
      ) {
        await request.body?.cancel().catch(() => {});
        return json(
          { error: '你的暂存 .osz 附件数量或总体积已达上限（最多 5 个 / 150 MB），请先撤回旧投稿或改用官网链接' },
          409,
        );
      }
      if (
        Number(globalQuota?.cnt ?? 0) >= MOD_QUEUE_GLOBAL_ACTIVE_OSZ_MAX_COUNT ||
        Number(globalQuota?.bytes ?? 0) >= MOD_QUEUE_GLOBAL_ACTIVE_OSZ_MAX_BYTES
      ) {
        await request.body?.cancel().catch(() => {});
        return json({ error: '全站 Mod Queue 临时附件存储已满，请改用官网谱面链接投稿' }, 507);
      }

      let form: FormData;
      try {
        if (request.body) {
          let totalBytes = 0;
          const bounded = request.body.pipeThrough(
            new TransformStream<Uint8Array, Uint8Array>({
              transform(chunk, controller) {
                totalBytes += chunk.byteLength;
                if (totalBytes > maxFormBytes) {
                  controller.error(fail(413, '上传的 .osz 文件不能超过 50 MB'));
                  return;
                }
                controller.enqueue(chunk);
              },
            }),
          );
          form = await new Response(bounded, {
            headers: { 'Content-Type': request.headers.get('content-type') ?? '' },
          }).formData();
        } else {
          form = await request.formData();
        }
      } catch (err) {
        if ((err as { status?: number })?.status === 413) {
          return json({ error: '上传的 .osz 文件不能超过 50 MB' }, 413);
        }
        return json({ error: '上传表单解析失败' }, 400);
      }
      const file = form.get('file');
      note = cleanText(form.get('note'), MAX_NOTE_LEN);
      // Release FormData reference before reading the file buffer.
      (form as unknown) = null;
      if (!(file instanceof File)) {
        return json({ error: '请选择要上传的 .osz 文件' }, 422);
      }
      const lowerName = file.name.toLowerCase();
      if (lowerName.endsWith('.osu')) {
        return json(
          { error: '不支持单独上传 .osu 文件，请上传完整的 .osz 压缩包或粘贴 osu! 谱面链接' },
          422,
        );
      }
      if (!lowerName.endsWith('.osz')) {
        return json({ error: '仅支持上传 .osz 格式的谱面压缩包' }, 422);
      }
      if (file.size <= 0) {
        return json({ error: '上传的 .osz 文件不能为空' }, 422);
      }
      if (file.size > MOD_QUEUE_OSZ_MAX_BYTES) {
        return json({ error: '上传的 .osz 文件不能超过 50 MB' }, 413);
      }
      if (Number(subQuota?.bytes ?? 0) + file.size > MOD_QUEUE_SUBMITTER_ACTIVE_OSZ_MAX_BYTES) {
        return json(
          { error: '你的暂存 .osz 附件总体积将超过 150 MB 上限，请先清理旧投稿或改用官网链接' },
          409,
        );
      }
      if (Number(globalQuota?.bytes ?? 0) + file.size > MOD_QUEUE_GLOBAL_ACTIVE_OSZ_MAX_BYTES) {
        return json({ error: '全站 Mod Queue 临时附件存储空间不足，请改用官网谱面链接投稿' }, 507);
      }

      oszFilename = sanitizeFilename(file.name);
      oszSize = file.size;
      oszR2Key = `mod-queue/osz/${id}.osz`;
      oszExpiresAt = now + MOD_QUEUE_OSZ_UNREAD_TTL_MS;

      // Count unfinished uploads as well as published attachments. A crash leaves the
      // reservation in D1 until the scheduled job reclaims it.
      const active = `FROM (SELECT submitter_id,osz_size AS size FROM mod_queue_submissions
        WHERE osz_r2_key IS NOT NULL AND osz_expired=0 AND (osz_expires_at IS NULL OR osz_expires_at>?)
        UNION ALL SELECT submitter_id,size FROM mod_queue_osz_uploads)`;
      const personal = `(SELECT COUNT(*)<? AND COALESCE(SUM(size),0)+?<=? ${active} WHERE submitter_id=?)`;
      const global = `(SELECT COUNT(*)<? AND COALESCE(SUM(size),0)+?<=? ${active})`;
      const mine = [MOD_QUEUE_SUBMITTER_ACTIVE_OSZ_MAX_COUNT,file.size,MOD_QUEUE_SUBMITTER_ACTIVE_OSZ_MAX_BYTES,now,a.user.id];
      const reserved = await env.DB.prepare(`INSERT INTO mod_queue_osz_uploads(object_key,submitter_id,size,created_at)
        SELECT ?,?,?,? WHERE ${personal} AND ${global}`).bind(oszR2Key,a.user.id,file.size,Date.now(),...mine,
          MOD_QUEUE_GLOBAL_ACTIVE_OSZ_MAX_COUNT,file.size,MOD_QUEUE_GLOBAL_ACTIVE_OSZ_MAX_BYTES,now).run();
      if (!reserved.meta.changes) {
        const room = await queryOne(env.DB,'SELECT ' + personal + ' AS ok',mine);
        return room?.ok ? json({error:'全站 Mod Queue 临时附件存储空间不足'},507) : json({error:'你的暂存 .osz 附件数量或总体积已达上限'},409);
      }

      // 在 Cloudflare Workers 运行时通过 FixedLengthStream 直接流式写入 R2，避免 50MB arrayBuffer 二次拷贝引发 OOM。
      const FixedLenCtor = (globalThis as unknown as {
        FixedLengthStream?: new (expectedLength: number) => {
          readable: ReadableStream<Uint8Array>;
          writable: WritableStream<Uint8Array>;
        };
      }).FixedLengthStream;
      if (typeof FixedLenCtor === 'function' && typeof file.stream === 'function') {
        const fixed = new FixedLenCtor(file.size);
        let streamedBytes = 0;
        const limiter = new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            streamedBytes += chunk.byteLength;
            if (streamedBytes > MOD_QUEUE_OSZ_MAX_BYTES) {
              controller.error(fail(413, '上传的 .osz 文件不能超过 50 MB'));
              return;
            }
            controller.enqueue(chunk);
          },
        });
        const pipeTask = file.stream().pipeThrough(limiter).pipeTo(fixed.writable);
        await Promise.all([
          pipeTask,
          env.SOUNDS.put(oszR2Key, fixed.readable, {
            httpMetadata: { contentType: 'application/x-osu-beatmap-archive' },
          }),
        ]);
      } else {
        const bytes = await file.arrayBuffer();
        if (bytes.byteLength > MOD_QUEUE_OSZ_MAX_BYTES) {
          return json({ error: '上传的 .osz 文件不能超过 50 MB' }, 413);
        }
        await env.SOUNDS.put(oszR2Key, bytes, {
          httpMetadata: { contentType: 'application/x-osu-beatmap-archive' },
        });
      }

      // A rejected PUT can have an unknown outcome. In that case leave the lease
      // for the scheduled job rather than racing a potentially unfinished write.
      uploadedKey = oszR2Key;
      {
        const entries = await readZipEntries(env.SOUNDS, oszR2Key);
        const osuEntries = entries.filter((e) => !e.dir && e.name.toLowerCase().endsWith('.osu'));
        if (osuEntries.length === 0) {
          throw fail(422, '压缩包内未找到 .osu 谱面文件，请确认上传的是有效的 .osz');
        }
        difficultyCount = osuEntries.length;
        const firstOsu = osuEntries[0];
        if (firstOsu.size > 0 && firstOsu.size <= MAX_OSU_PARSE_BYTES) {
          const osuBytes = await extractZipEntry(env.SOUNDS, oszR2Key, firstOsu);
          const parsed = parseOsuTextMetadata(new TextDecoder('utf-8').decode(osuBytes));
          title = parsed.title;
          artist = parsed.artist;
          mapper = parsed.mapper;
          difficulty = parsed.difficulty;
          beatmapsetId = parsed.beatmapsetId;
          beatmapId = parsed.beatmapId;
          bpm = parsed.bpm;
          if (beatmapsetId) {
            background = `https://assets.ppy.sh/beatmaps/${beatmapsetId}/covers/card.jpg`;
            previewUrl = `https://b.ppy.sh/preview/${beatmapsetId}.mp3`;
            osuUrl = `https://osu.ppy.sh/beatmapsets/${beatmapsetId}`;
          }
        }
        if (!title) {
          title = oszFilename.replace(/\.osz$/i, '');
        }
      }
    } else {
      sourceType = 'link';
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 32 * 1024)));
      } catch {
        return json({ error: '请求格式不正确' }, 400);
      }
      const rawUrl = typeof body?.url === 'string' ? body.url.trim() : '';
      note = cleanText(body?.note, MAX_NOTE_LEN);
      if (!rawUrl) return json({ error: '请输入 osu! 谱面链接' }, 422);

      const parsed = parseBeatmapUrl(rawUrl);
      let info: Awaited<ReturnType<typeof fetchBeatmapInfo>> | null = null;
      try {
        info = await fetchBeatmapInfo(parsed, fetchImpl, getOsuOAuthConfig(env));
      } catch (e: unknown) {
        if ((e as { status?: number })?.status === 422) throw e;
        if (parsed.beatmapsetId == null) throw e;
      }
      beatmapsetId = info?.beatmapsetId ?? parsed.beatmapsetId;
      beatmapId = info?.beatmapId ?? parsed.beatmapId;
      osuUrl = beatmapsetId ? `https://osu.ppy.sh/beatmapsets/${beatmapsetId}` : rawUrl;
      title = info?.title ?? (beatmapsetId ? `Beatmapset #${beatmapsetId}` : '未命名谱面');
      artist = info?.artist ?? null;
      mapper = info?.mapper ?? null;
      difficulty = info?.difficulty ?? null;
      stars = info?.stars ?? null;
      bpm = info?.bpm ?? null;
      background = info?.background ?? (beatmapsetId ? `https://assets.ppy.sh/beatmaps/${beatmapsetId}/covers/card.jpg` : null);
      previewUrl = info?.preview_url ?? (beatmapsetId ? `https://b.ppy.sh/preview/${beatmapsetId}.mp3` : null);
    }

    {
      const insert = env.DB.prepare(
        `INSERT INTO mod_queue_submissions (
          id, queue_user_id, submitter_id, source_type, osu_url, beatmapset_id, beatmap_id,
          title, artist, mapper, difficulty, difficulty_count, stars, bpm, background, preview_url,
          osz_r2_key, osz_filename, osz_size, osz_expires_at, osz_expired,
          note, owner_note, status, created_at, read_at, updated_at
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, '', 'unread', ?, NULL, ?
         FROM mod_queues q JOIN users owner ON owner.id=q.user_id JOIN users writer ON writer.id=?
         WHERE q.user_id=? AND q.is_open=1 AND COALESCE(owner.is_system_user,0)=0
           AND COALESCE(owner.status,'normal') NOT IN ('suspended','banned')
           AND COALESCE(writer.status,'normal') NOT IN ('suspended','banned')
           AND (? IS NULL OR EXISTS(SELECT 1 FROM mod_queue_osz_uploads WHERE object_key=?))
           AND (SELECT COUNT(*) FROM mod_queue_submissions WHERE queue_user_id=q.user_id AND status='unread') < q.max_pending
           AND (SELECT COUNT(*) FROM mod_queue_submissions WHERE queue_user_id = ? AND submitter_id = ? AND status = 'unread') < ?
           AND (? IS NULL OR (
             (SELECT COUNT(*) FROM mod_queue_submissions WHERE submitter_id = ? AND osz_r2_key IS NOT NULL AND COALESCE(osz_expired, 0) = 0 AND (osz_expires_at IS NULL OR osz_expires_at > ?)) < ?
             AND (SELECT COALESCE(SUM(osz_size), 0) FROM mod_queue_submissions WHERE submitter_id = ? AND osz_r2_key IS NOT NULL AND COALESCE(osz_expired, 0) = 0 AND (osz_expires_at IS NULL OR osz_expires_at > ?)) + ? <= ?
             AND (SELECT COUNT(*) FROM mod_queue_submissions WHERE osz_r2_key IS NOT NULL AND COALESCE(osz_expired, 0) = 0 AND (osz_expires_at IS NULL OR osz_expires_at > ?)) < ?
             AND (SELECT COALESCE(SUM(osz_size), 0) FROM mod_queue_submissions WHERE osz_r2_key IS NOT NULL AND COALESCE(osz_expired, 0) = 0 AND (osz_expires_at IS NULL OR osz_expires_at > ?)) + ? <= ?
           ))`,
      )
        .bind(
          id,
          queue.user_id,
          a.user.id,
          sourceType,
          osuUrl,
          beatmapsetId,
          beatmapId,
          title,
          artist,
          mapper,
          difficulty,
          difficultyCount,
          stars,
          bpm,
          background,
          previewUrl,
          oszR2Key,
          oszFilename,
          oszSize,
          oszExpiresAt,
          note,
          now,
          now,
          a.user.id,
          queue.user_id,
          oszR2Key,
          oszR2Key,
          queue.user_id,
          a.user.id,
          MOD_QUEUE_PER_SUBMITTER_PENDING_CAP,
          oszR2Key,
          a.user.id,
          now,
          MOD_QUEUE_SUBMITTER_ACTIVE_OSZ_MAX_COUNT,
          a.user.id,
          now,
          oszSize ?? 0,
          MOD_QUEUE_SUBMITTER_ACTIVE_OSZ_MAX_BYTES,
          now,
          MOD_QUEUE_GLOBAL_ACTIVE_OSZ_MAX_COUNT,
          now,
          oszSize ?? 0,
          MOD_QUEUE_GLOBAL_ACTIVE_OSZ_MAX_BYTES,
        );
      const committed = await insert.run().then(r => Number(r.meta.changes)>0, async error => {
        // D1 may have committed the unique submission before its response was lost.
        if (await queryOne(env.DB,'SELECT 1 FROM mod_queue_submissions WHERE id=?',[id])) return true;
        throw error;
      });
      if (!committed) {
        const deny = statusGuard(await queryOne(env.DB,'SELECT status,status_reason FROM users WHERE id=?',[a.user.id]));
        throw fail(deny ? 403 : 409, deny ? '账号已无投稿权限' : '队列已满、已关闭或你的待阅投稿已达上限，请刷新后重试');
      }
      uploadedKey = null;
    }

    if (queue.user_id !== a.user.id) {
      await notifyUsers(env.DB, [queue.user_id], 'mod_queue_submission', {
        queueOsuId: queue.owner_osu_id,
        queueName: queue.name || `${queue.owner_username} 的 Mod Queue`,
        submissionId: id,
        title: title ?? oszFilename ?? '新谱面',
        artist: artist ?? '',
        sourceType,
        from: {
          id: a.user.id,
          osu_id: a.user.osu_id,
          username: a.user.username,
          avatar: a.user.avatar ?? '',
        },
      }).catch(() => {});
    }

    const inserted = await queryOne<SubmissionRow>(
      env.DB,
      `SELECT s.*, u.osu_id AS submitter_osu_id, u.username AS submitter_username, u.avatar AS submitter_avatar
         FROM mod_queue_submissions s
         JOIN users u ON u.id = s.submitter_id
        WHERE s.id = ?`,
      [id],
    );

    return privateJson(
      {
        submission: serializeSubmission(
          inserted!,
          a.user.id,
          a.user.id === queue.user_id,
          isAdmin(env, a.user),
          now,
        ),
      },
      201,
    );
  } catch (err) {
    if (uploadedKey) {
      const key = uploadedKey;
      // Only the transaction that releases an uncommitted reservation owns cleanup.
      // A committed insert has already consumed its reservation in the same transaction.
      await env.DB.prepare('DELETE FROM mod_queue_osz_uploads WHERE object_key=?').bind(key).run()
        .then(r => r.meta.changes ? drainDeletedOsz(env,key,Date.now()) : false).catch(() => {});
    }
    return errorResponse(err, 'modQueues.submit');
  }
}

/** PATCH /api/mod-queues/submissions/:id — 队列主更新状态或备注 */
export async function apiModQueueSubmissionPatch(
  request: Request,
  env: Env,
  id: string,
): Promise<Response> {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  try {
    if (!UUID_RE.test(id)) return json({ error: '投稿不存在' }, 404);
    await ensureModQueueSchema(env.DB);

    const existing = await queryOne<SubmissionRow>(
      env.DB,
      `SELECT s.*, u.osu_id AS submitter_osu_id, u.username AS submitter_username, u.avatar AS submitter_avatar
         FROM mod_queue_submissions s
         JOIN users u ON u.id = s.submitter_id
        WHERE s.id = ?`,
      [id],
    );
    if (!existing) return json({ error: '投稿不存在' }, 404);
    if (existing.queue_user_id !== a.user.id) {
      return json({ error: '只有队列主可以管理该投稿' }, 403);
    }

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 16 * 1024)));
    } catch {
      return json({ error: '请求格式不正确' }, 400);
    }

    const now = Date.now();
    const nextStatus =
      body.status === 'read' || body.status === 'unread' ? body.status : existing.status;
    const hasOwnerNote = Object.prototype.hasOwnProperty.call(body, 'ownerNote');
    let nextOwnerNote = existing.owner_note;
    if (hasOwnerNote) {
      if (typeof body.ownerNote !== 'string') return json({ error: '备注必须是文本' }, 422);
      nextOwnerNote = Array.from(body.ownerNote.replace(/\r\n?/g, '\n')).filter(ch =>
        ch === '\n' || ch === '\t' || (ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127)).join('').trim();
      if (nextOwnerNote.length > MAX_OWNER_NOTE_LEN) return json({ error: '备注不能超过 5000 字' }, 422);
    }
    const viaEditor = Boolean(body.viaEditor);

    const hasStatus = body.status === 'read' || body.status === 'unread';
    // Update only fields in this PATCH. If another edit changed one of those fields since the
    // read, do not overwrite it or send a second status-change notification.
    const update = env.DB.prepare(
      `UPDATE mod_queue_submissions SET
         owner_note = CASE WHEN ? THEN ? ELSE owner_note END,
         read_at = CASE WHEN ? AND status <> ? THEN CASE WHEN ? = 'read' THEN ? ELSE NULL END ELSE read_at END,
         osz_expires_at = CASE WHEN ? AND status <> ? AND osz_r2_key IS NOT NULL AND osz_expired = 0 THEN
           CASE WHEN ? = 'read' THEN MIN(COALESCE(osz_expires_at, ?), ?) ELSE created_at + ? END ELSE osz_expires_at END,
         status = CASE WHEN ? THEN ? ELSE status END, updated_at = ?
       WHERE id = ? AND (NOT ? OR status = ?) AND (NOT ? OR owner_note = ?)
       RETURNING owner_note`,
    ).bind(Number(hasOwnerNote), nextOwnerNote,
      Number(hasStatus), nextStatus, nextStatus, now,
      Number(hasStatus), nextStatus, nextStatus, now + MOD_QUEUE_OSZ_READ_TTL_MS, now + MOD_QUEUE_OSZ_READ_TTL_MS,
      MOD_QUEUE_OSZ_UNREAD_TTL_MS, Number(hasStatus), nextStatus, now, id,
      Number(hasStatus), existing.status, Number(hasOwnerNote), existing.owner_note);
    const write = hasOwnerNote && /\/api\/events\/media\//i.test(nextOwnerNote)
      ? (await withEventMediaReferences(env.DB, [update], nextOwnerNote))[0].results[0] as { owner_note: string } | undefined
      : await update.first<{ owner_note: string }>();
    if (!write) return json({ error: '投稿已发生更改，请刷新后重试' }, 409);
    nextOwnerNote = write.owner_note;

    const queue = await queryOne<{ name: string }>(
      env.DB,
      'SELECT name FROM mod_queues WHERE user_id = ?',
      [existing.queue_user_id],
    );
    const queueName = queue?.name || `${a.user.username} 的 Mod Queue`;

    if (existing.submitter_id !== a.user.id) {
      const becameRead = existing.status === 'unread' && nextStatus === 'read';
      const noteChanged = hasOwnerNote && nextOwnerNote !== existing.owner_note && nextOwnerNote.length > 0;
      if (becameRead) {
        await notifyUsers(env.DB, [existing.submitter_id], 'mod_queue_read', {
          queueOsuId: a.user.osu_id,
          queueName,
          submissionId: id,
          title: existing.title ?? existing.osz_filename ?? '你的投稿',
          ownerNote: nextOwnerNote,
          viaEditor,
          from: {
            id: a.user.id,
            osu_id: a.user.osu_id,
            username: a.user.username,
            avatar: a.user.avatar ?? '',
          },
        }).catch(() => {});
      } else if (noteChanged) {
        await notifyUsers(env.DB, [existing.submitter_id], 'mod_queue_note', {
          queueOsuId: a.user.osu_id,
          queueName,
          submissionId: id,
          title: existing.title ?? existing.osz_filename ?? '你的投稿',
          ownerNote: nextOwnerNote,
          from: {
            id: a.user.id,
            osu_id: a.user.osu_id,
            username: a.user.username,
            avatar: a.user.avatar ?? '',
          },
        }).catch(() => {});
      }
    }

    const updated = await queryOne<SubmissionRow>(
      env.DB,
      `SELECT s.*, u.osu_id AS submitter_osu_id, u.username AS submitter_username, u.avatar AS submitter_avatar
         FROM mod_queue_submissions s
         JOIN users u ON u.id = s.submitter_id
        WHERE s.id = ?`,
      [id],
    );
    if (!updated) return json({ error: '投稿不存在' }, 404);
    return privateJson({
      submission: serializeSubmission(updated, a.user.id, true, isAdmin(env, a.user), now),
    });
  } catch (err) {
    return errorResponse(err, 'modQueues.submission.patch');
  }
}

/** DELETE /api/mod-queues/submissions/:id — 队列主删除或投稿人撤回未阅投稿 */
export async function apiModQueueSubmissionDelete(
  request: Request,
  env: Env,
  id: string,
): Promise<Response> {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  try {
    if (!UUID_RE.test(id)) return json({ error: '投稿不存在' }, 404);
    await ensureModQueueSchema(env.DB);
    const existing = await queryOne<{
      id: string;
      queue_user_id: number;
      submitter_id: number;
      status: string;
      osz_r2_key: string | null;
    }>(
      env.DB,
      'SELECT id, queue_user_id, submitter_id, status, osz_r2_key FROM mod_queue_submissions WHERE id = ?',
      [id],
    );
    if (!existing) return json({ error: '投稿不存在' }, 404);

    const isOwner = existing.queue_user_id === a.user.id;
    const isSubmitter = existing.submitter_id === a.user.id;
    if (!isOwner && !(isSubmitter && existing.status === 'unread')) {
      return json(
        { error: isSubmitter ? '已被队列主阅览的投稿无法撤回' : '无权删除该投稿' },
        403,
      );
    }

    if (isOwner) {
      await env.DB.prepare('DELETE FROM mod_queue_submissions WHERE id = ?').bind(id).run();
    } else {
      const del = await env.DB.prepare(
        "DELETE FROM mod_queue_submissions WHERE id = ? AND submitter_id = ? AND status = 'unread'",
      )
        .bind(id, a.user.id)
        .run();
      if ((del.meta?.changes ?? 0) === 0) {
        return json({ error: '已被队列主阅览的投稿无法撤回' }, 409);
      }
    }
    if (existing.osz_r2_key) {
      await drainDeletedOsz(env, existing.osz_r2_key, Date.now());
    }
    return privateJson({ deleted: true, id });
  } catch (err) {
    return errorResponse(err, 'modQueues.submission.delete');
  }
}

/** GET /api/mod-queues/submissions/:id/osz — 仅队列主、投稿人本人与管理员可下载 */
export async function apiModQueueSubmissionOszGet(
  request: Request,
  env: Env,
  id: string,
): Promise<Response> {
  const a = await requireAuth(request, env);
  if ('res' in a) return a.res;
  try {
    if (!UUID_RE.test(id)) return json({ error: '投稿不存在' }, 404);
    if (rateLimitsEnabled(env) && !(await hit(env, 'download', `u:${a.user.id}`))) {
      return json({ error: '下载太频繁，请稍后再试' }, 429, { 'Retry-After': '60' });
    }
    await ensureModQueueSchema(env.DB);
    const row = await queryOne<{
      id: string;
      queue_user_id: number;
      submitter_id: number;
      source_type: string;
      osz_r2_key: string | null;
      osz_filename: string | null;
      osz_expires_at: number | null;
      osz_expired: number;
    }>(
      env.DB,
      `SELECT id, queue_user_id, submitter_id, source_type, osz_r2_key, osz_filename, osz_expires_at, osz_expired
         FROM mod_queue_submissions WHERE id = ?`,
      [id],
    );
    if (!row || row.source_type !== 'osz') return json({ error: '该投稿没有 .osz 文件' }, 404);
    if (row.queue_user_id !== a.user.id && row.submitter_id !== a.user.id && !isAdmin(env, a.user)) {
      return json({ error: '无权访问该 .osz 文件（仅队列主与投稿人可见）' }, 403);
    }
    const now = Date.now();
    if (row.osz_expired || !row.osz_r2_key || (row.osz_expires_at !== null && row.osz_expires_at <= now)) {
      return json({ error: '该 .osz 文件已过期清理' }, 410);
    }
    const filename = sanitizeFilename(row.osz_filename || `${id}.osz`);
    const asciiFallback = filename.replace(/[^\x20-\x7e]|["\\]/g, '_').trim() || `${id}.osz`;
    const makeHeaders = (size: number) => ({
      'Content-Type': 'application/x-osu-beatmap-archive',
      'Content-Length': String(size),
      'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': 'private, no-store',
    });
    if (request.method === 'HEAD') {
      const head = await env.SOUNDS.head(row.osz_r2_key);
      if (!head) {
        await env.DB.prepare(
          'UPDATE mod_queue_submissions SET osz_r2_key = NULL, osz_expires_at = NULL, osz_expired = 1 WHERE id = ?',
        )
          .bind(id)
          .run()
          .catch(() => {});
        return json({ error: '该 .osz 文件已过期清理' }, 410);
      }
      return new Response(null, { status: 200, headers: makeHeaders(head.size) });
    }
    const obj = await env.SOUNDS.get(row.osz_r2_key);
    if (!obj) {
      await env.DB.prepare(
        'UPDATE mod_queue_submissions SET osz_r2_key = NULL, osz_expires_at = NULL, osz_expired = 1 WHERE id = ?',
      )
        .bind(id)
        .run()
        .catch(() => {});
      return json({ error: '该 .osz 文件已过期清理' }, 410);
    }
    return new Response(obj.body, {
      status: 200,
      headers: makeHeaders(obj.size),
    });
  } catch (err) {
    return errorResponse(err, 'modQueues.submission.osz');
  }
}

// The delete trigger retained this immutable key in the same transaction that removed the submission.
async function drainDeletedOsz(env: Env, key: string, now: number): Promise<boolean> {
  try {
    await env.SOUNDS.delete(key);
    await env.DB.prepare('DELETE FROM mod_queue_osz_deletions WHERE object_key = ?').bind(key).run();
    return true;
  } catch (err) {
    await env.DB.prepare('UPDATE mod_queue_osz_deletions SET attempted_at = ? WHERE object_key = ?').bind(now, key).run();
    console.error('[modQueues] deferred osz deletion', key, err);
    return false;
  }
}

/** 定时清理到期的 .osz 文件（移入已阅 14 天 / 未阅 30 天），保留投稿元数据记录。 */
export async function cleanupExpiredModQueueOsz(env: Env, now = Date.now()): Promise<number> {
  await ensureModQueueSchema(env.DB);
  await env.DB.prepare(`DELETE FROM mod_queue_osz_uploads WHERE object_key IN
    (SELECT object_key FROM mod_queue_osz_uploads WHERE created_at<=? ORDER BY created_at,object_key LIMIT 100)`)
    .bind(now-OSZ_UPLOAD_LEASE_MS).run();
  const rows = await queryAll<{ id: string; osz_r2_key: string }>(
    env.DB,
    `SELECT id, osz_r2_key FROM mod_queue_submissions
      WHERE osz_r2_key IS NOT NULL AND osz_expires_at IS NOT NULL AND osz_expires_at <= ?
      ORDER BY osz_expires_at ASC
      LIMIT 100`,
    [now],
  );
  // Claim current expirations in D1 before touching R2. A simultaneous unread transition
  // may have extended the TTL since the scan. The trigger queues only successfully detached keys.
  if (rows.length) {
    await env.DB.batch(rows.map(r => env.DB.prepare(
      'UPDATE mod_queue_submissions SET osz_r2_key=NULL, osz_expires_at=NULL, osz_expired=1, updated_at=? WHERE id=? AND osz_r2_key=? AND osz_expires_at<=?',
    ).bind(now, r.id, r.osz_r2_key, now)));
  }
  await queueUnreferencedOsz(env,now).catch(error => console.warn('[modQueues] archive inventory deferred',error));
  let cleaned = 0;
  const queued = await queryAll<{object_key: string}>(env.DB,
    'SELECT object_key FROM mod_queue_osz_deletions ORDER BY attempted_at, object_key LIMIT 100', []);
  for (const { object_key } of queued) if (await drainDeletedOsz(env, object_key, now)) cleaned++;
  return cleaned;
}

async function queueUnreferencedOsz(env: Env, now: number): Promise<void> {
  // An R2 PUT can finish after both the Worker and its expired reservation are gone.
  // Sweep one page of immutable UUID keys, including abandoned uploads from old Workers.
  const checkpoint = await env.DB.prepare('SELECT cursor FROM mod_queue_osz_sweep WHERE id=1').first<{cursor:string}>();
  const page = await env.SOUNDS.list({prefix:'mod-queue/osz/',limit:100,cursor:checkpoint?.cursor});
  const keys = page.objects.filter(o => o.uploaded.getTime() <= now-OSZ_UPLOAD_LEASE_MS
    && o.key.endsWith('.osz') && UUID_RE.test(o.key.slice('mod-queue/osz/'.length,-4))).map(o=>o.key);
  if (keys.length) await env.DB.prepare(`INSERT OR IGNORE INTO mod_queue_osz_deletions(object_key)
    SELECT value FROM json_each(?) k WHERE NOT EXISTS(SELECT 1 FROM mod_queue_osz_uploads WHERE object_key=k.value)
      AND NOT EXISTS(SELECT 1 FROM mod_queue_submissions WHERE osz_r2_key=k.value)`).bind(JSON.stringify(keys)).run();
  if (page.truncated) await env.DB.prepare('INSERT OR REPLACE INTO mod_queue_osz_sweep(id,cursor) VALUES(1,?)').bind(page.cursor).run();
  else if (checkpoint) await env.DB.prepare('DELETE FROM mod_queue_osz_sweep WHERE id=1').run();
}
