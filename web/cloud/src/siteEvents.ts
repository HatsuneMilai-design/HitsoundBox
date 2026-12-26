/**
 * siteEvents.ts — 全站实时失效广播（Cloudflare SQLite Durable Object + WebSocket Hibernation）。
 *
 * 设计目标：
 * - 零私有载荷：仅广播轻量级作用域失效信号（libraries / library_files / recommendations / comments / mod_queues / changelog / ...），
 *   客户端收到后按当前激活视图静默拉取最新接口数据。
 * - 权限隔离：adminOnly 信号仅下发给管理员连接；loggedInOnly 信号仅下发给已登录连接。
 * - 免费版兼容：单例 DO（idFromName('global')），使用 acceptWebSocket + setWebSocketAutoResponse('ping', 'pong')。
 */

import type { Env } from './env';
import { isAdmin, json, parseCookies, SESSION_COOKIE, sessionSubjectForStatus, statusGuard } from './guards';
import { getLibrary, hashSessionToken } from './db';
import { isPublicLibrary } from './publicLibraryPolicy';

export type SiteEventScope =
  | 'libraries'
  | 'library_files'
  | 'official_sounds'
  | 'recommendations'
  | 'comments'
  | 'event_posts'
  | 'mod_queues'
  | 'changelog'
  | 'notifications'
  | 'follows'
  | 'favorites'
  | 'boards'
  | 'transfers'
  | 'workshop'
  | 'settings'
  | 'admin';

export interface SiteEventItem {
  scope: SiteEventScope;
  libraryId?: string;
  adminOnly?: boolean;
  loggedInOnly?: boolean;
  selfOnly?: boolean;
  targetUserId?: number;
  allowAdmin?: boolean;
  stripLibraryIdForOthers?: boolean;
}

export interface SiteEventWireItem {
  scope: SiteEventScope;
  libraryId?: string;
}

export interface SiteEventServerMessage {
  type: 'connected' | 'invalidate';
  ts: number;
  authenticated?: boolean;
  events?: SiteEventWireItem[];
}

interface PendingEventTicket {
  userId: number | null;
  sessionHash?: string;
  isAdmin: boolean;
  ipHash: string | null;
  expiresAt: number;
}

interface EventSocketAttachment {
  userId: number | null;
  sessionHash?: string;
  isAdmin: boolean;
  ipHash?: string | null;
  connectedAt: number;
}

const KEY_TICKETS = 'tickets';
const TICKET_TTL_MS = 90_000;
const MAX_AUTH_TICKETS = 512;
const MAX_ANON_TICKETS = 256;
const MAX_ANON_TICKETS_PER_IP = 8;
const MAX_SOCKETS_PER_IP = 8;
const MAX_TOTAL_SOCKETS = 2000;

async function hashEventIp(rawIp: string | null): Promise<string | null> {
  const ip = rawIp?.trim() ?? '';
  if (!ip) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`site-events-ip:${ip}`));
  return Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

function isAllowedEventsOrigin(originHeader: string | null, requestUrl: URL): boolean {
  if (!originHeader) return true;
  if (originHeader === 'null') return false;
  if (originHeader === requestUrl.origin) return true;
  // 桌面端 WebView2 运行于本地回环 HTTP 源，直连 wss://hitsoundbox.com/api/events/ws 时 Origin 为 127.0.0.1 / localhost。
  return /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i.test(originHeader);
}

function wsOriginOf(url: URL): string {
  return `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}`;
}

function generateTicketToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function siteEventsStub(env: Env): DurableObjectStub | null {
  if (!env.SITE_EVENTS) return null;
  return env.SITE_EVENTS.get(env.SITE_EVENTS.idFromName('global'));
}

/**
 * 将成功的写接口请求映射为需要广播的失效作用域。
 * 返回空数组表示该写请求无需触发全站刷新（例如登录/登出/播放计数/分片上传中间态）。
 */
export function classifyMutationEvents(method: string, path: string): SiteEventItem[] {
  const m = method.toUpperCase();
  if (m !== 'POST' && m !== 'PUT' && m !== 'PATCH' && m !== 'DELETE') return [];

  if (/^\/api\/events\/(?:posts|newcomer)(?:\/|$)/.test(path)) {
    const scopes: SiteEventItem[] = [{ scope: 'event_posts' }];
    if (path.includes('/review/') || path.startsWith('/api/events/newcomer')) scopes.push({ scope: 'mod_queues' });
    if ((m === 'POST' && (path === '/api/events/posts' || path.endsWith('/comments'))) ||
        (m === 'PATCH' && path.includes('/submissions/'))) scopes.push({ scope: 'notifications', loggedInOnly: true });
    return scopes;
  }

  let match: RegExpExecArray | null;

  if (m === 'POST') {
    if (path === '/api/libraries') {
      return [{ scope: 'libraries' }, { scope: 'admin', adminOnly: true }];
    }
    if (path === '/api/favorites/toggle') {
      return [{ scope: 'favorites', selfOnly: true }, { scope: 'libraries' }];
    }
    if (path === '/api/follows/toggle') {
      return [{ scope: 'follows' }, { scope: 'notifications', loggedInOnly: true }];
    }
    if (path === '/api/notifications/read') {
      return [{ scope: 'notifications', selfOnly: true }];
    }
    if (path === '/api/live/rooms') {
      return [{ scope: 'notifications', loggedInOnly: true }];
    }
    if (path === '/api/boards') {
      return [{ scope: 'boards', selfOnly: true }];
    }
    if (path === '/api/files/tag') {
      return [{ scope: 'library_files' }, { scope: 'official_sounds' }];
    }
    if (path === '/api/recommendations') {
      return [{ scope: 'recommendations' }];
    }
    if (/^\/api\/mod-queues\/by-user\/[^/]+\/submissions$/.test(path)) {
      return [{ scope: 'mod_queues' }, { scope: 'notifications', loggedInOnly: true }];
    }
    if (path === '/api/reports') {
      return [{ scope: 'admin', adminOnly: true }];
    }
    if (path === '/api/workshop/projects' || path === '/api/editor/saves' || path === '/api/editor/skins') {
      return [{ scope: 'workshop', selfOnly: true }];
    }
    if (
      path === '/api/editor/transfers' ||
      /^\/api\/editor\/transfers\/[^/]+\/(accept|complete|reject)$/.test(path)
    ) {
      return [{ scope: 'transfers', loggedInOnly: true }, { scope: 'notifications', loggedInOnly: true }];
    }
    if ((match = /^\/api\/libraries\/([^/]+)\/(rating|cover)$/.exec(path))) {
      return [{ scope: 'libraries', libraryId: match[1] }];
    }
    if ((match = /^\/api\/libraries\/([^/]+)\/comments$/.exec(path))) {
      return [{ scope: 'comments', libraryId: match[1] }, { scope: 'notifications', loggedInOnly: true }];
    }
    if ((match = /^\/api\/libraries\/([^/]+)\/file\/(replace|rename|add)$/.exec(path)) ||
        (match = /^\/api\/libraries\/([^/]+)\/files\/organize$/.exec(path))) {
      return [
        { scope: 'libraries', libraryId: match[1] },
        { scope: 'library_files', libraryId: match[1] },
      ];
    }
    if (
      (match = /^\/api\/libraries\/([^/]+)\/versions(?:\/[^/]+\/restore)?$/.exec(path))
    ) {
      return [
        { scope: 'libraries', libraryId: match[1] },
        { scope: 'library_files', libraryId: match[1] },
      ];
    }
    if (path === '/api/uploads/multipart/complete') {
      return [{ scope: 'libraries' }, { scope: 'library_files' }, { scope: 'admin', adminOnly: true }];
    }

    // 管理后台写端点
    if ((match = /^\/api\/admin\/review\/[^/]+$/.exec(path))) {
      return [
        { scope: 'admin', adminOnly: true },
        { scope: 'libraries' },
        { scope: 'notifications', loggedInOnly: true },
      ];
    }
    if ((match = /^\/api\/admin\/libraries\/([^/]+)\/status$/.exec(path))) {
      return [
        { scope: 'admin', adminOnly: true },
        { scope: 'libraries', libraryId: match[1] },
        { scope: 'library_files', libraryId: match[1] },
        { scope: 'recommendations' },
      ];
    }
    if (/^\/api\/admin\/reports\/[^/]+$/.test(path)) {
      return [
        { scope: 'admin', adminOnly: true },
        { scope: 'libraries' },
        { scope: 'comments' },
      ];
    }
    if (/^\/api\/admin\/comments\/[^/]+\/status$/.test(path)) {
      return [{ scope: 'admin', adminOnly: true }, { scope: 'comments' }];
    }
    if (path === '/api/admin/files/replace' || path === '/api/admin/files/regen') {
      return [
        { scope: 'admin', adminOnly: true },
        { scope: 'libraries' },
        { scope: 'library_files' },
      ];
    }
    if (path === '/api/admin/official/files' || path === '/api/admin/reindex') {
      return [
        { scope: 'admin', adminOnly: true },
        { scope: 'official_sounds' },
        { scope: 'libraries' },
      ];
    }
    if (path === '/api/admin/changelog' || /^\/api\/admin\/changelog\/[^/]+\/restore$/.test(path)) {
      return [{ scope: 'changelog' }, { scope: 'admin', adminOnly: true }];
    }
    if (
      /^\/api\/admin\/users\/[^/]+\/(role|status)$/.test(path) ||
      path === '/api/admin/sound-contents/maintenance' ||
      path === '/api/admin/backup/restore' ||
      path === '/api/admin/storage/clean-tmp'
    ) {
      return [{ scope: 'admin', adminOnly: true }];
    }
    return [];
  }

  if (m === 'PUT') {
    if (path === '/api/notifications/preferences') {
      return [{ scope: 'notifications', selfOnly: true }];
    }
    if (path === '/api/mod-queues/me') {
      return [{ scope: 'mod_queues' }];
    }
    if (path === '/api/admin/settings') {
      return [{ scope: 'settings' }, { scope: 'admin', adminOnly: true }];
    }
    if (/^\/api\/admin\/changelog\/[^/]+$/.test(path)) {
      return [{ scope: 'changelog' }, { scope: 'admin', adminOnly: true }];
    }
    return [];
  }

  if (m === 'PATCH') {
    if (path === '/api/me') {
      return [{ scope: 'follows' }, { scope: 'libraries' }];
    }
    if (/^\/api\/mod-queues\/submissions\/[^/]+$/.test(path)) {
      return [{ scope: 'mod_queues' }, { scope: 'notifications', loggedInOnly: true }];
    }
    if ((match = /^\/api\/libraries\/([^/]+)$/.exec(path))) {
      return [
        { scope: 'libraries', libraryId: match[1] },
        { scope: 'library_files', libraryId: match[1] },
        { scope: 'admin', adminOnly: true },
      ];
    }
    if (/^\/api\/recommendations\/[^/]+$/.test(path)) {
      return [{ scope: 'recommendations' }];
    }
    return [];
  }

  if (m === 'DELETE') {
    if (/^\/api\/comments\/[^/]+$/.test(path)) {
      return [{ scope: 'comments' }];
    }
    if (/^\/api\/boards\/[^/]+$/.test(path)) {
      return [{ scope: 'boards', selfOnly: true }];
    }
    if (path === '/api/files/tag') {
      return [{ scope: 'library_files' }, { scope: 'official_sounds' }];
    }
    if ((match = /^\/api\/libraries\/([^/]+)\/file$/.exec(path))) {
      return [
        { scope: 'libraries', libraryId: match[1] },
        { scope: 'library_files', libraryId: match[1] },
      ];
    }
    if (/^\/api\/recommendations\/[^/]+$/.test(path)) {
      return [{ scope: 'recommendations' }];
    }
    if (/^\/api\/mod-queues\/submissions\/[^/]+$/.test(path)) {
      return [{ scope: 'mod_queues' }, { scope: 'notifications', loggedInOnly: true }];
    }
    if ((match = /^\/api\/libraries\/([^/]+)$/.exec(path))) {
      return [
        { scope: 'libraries', libraryId: match[1] },
        { scope: 'recommendations' },
        { scope: 'admin', adminOnly: true },
      ];
    }
    if (
      /^\/api\/editor\/(?:saves|files)\/[^/]+$/.test(path) ||
      /^\/api\/workshop\/projects\/[^/]+$/.test(path) ||
      /^\/api\/editor\/skins\/[^/]+$/.test(path)
    ) {
      return [{ scope: 'workshop', selfOnly: true }];
    }
    if (path === '/api/admin/files') {
      return [
        { scope: 'admin', adminOnly: true },
        { scope: 'libraries' },
        { scope: 'library_files' },
      ];
    }
    if (/^\/api\/admin\/comments\/[^/]+$/.test(path)) {
      return [{ scope: 'admin', adminOnly: true }, { scope: 'comments' }];
    }
    if (path === '/api/admin/official/files') {
      return [
        { scope: 'admin', adminOnly: true },
        { scope: 'official_sounds' },
        { scope: 'libraries' },
      ];
    }
    if (/^\/api\/admin\/changelog\/[^/]+$/.test(path)) {
      return [{ scope: 'changelog' }, { scope: 'admin', adminOnly: true }];
    }
  }

  return [];
}

/** 签发全站事件 WebSocket 短期一次性凭证（匿名与已登录均需 ticket 鉴权，封禁/暂停账号拒绝签发）。 */
export async function apiSiteEventsTicket(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const user = await sessionSubjectForStatus(request, env);
  if (user) {
    const deny = statusGuard(user);
    if (deny) return deny;
  }
  const admin = user ? isAdmin(env, user) : false;

  const stub = siteEventsStub(env);
  if (!stub) {
    return json({ error: '实时事件服务未配置' }, 503);
  }

  const token = generateTicketToken();
  const ipHash = await hashEventIp(request.headers.get('CF-Connecting-IP'));
  const sessionHash = user ? await hashSessionToken(parseCookies(request.headers.get('Cookie'))[SESSION_COOKIE]) : undefined;
  const ticketRes = await stub.fetch('https://site-events/ticket', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token,
      userId: user ? Number(user.id) : null,
      sessionHash,
      isAdmin: admin,
      ipHash,
    }),
  });
  if (!ticketRes.ok) {
    return json({ error: '实时事件凭证签发失败' }, 502);
  }

  return json(
    {
      wsUrl: `${wsOriginOf(url)}/api/events/ws?token=${encodeURIComponent(token)}`,
      authenticated: Boolean(user),
      isAdmin: admin,
    },
    200,
    { 'Cache-Control': 'private, no-store' },
  );
}

/** 升级全站事件 WebSocket 并转发至单例 SiteEventsDO。 */
export async function apiSiteEventsWs(request: Request, env: Env): Promise<Response> {
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return json({ error: '需要 WebSocket 升级请求' }, 426);
  }
  const url = new URL(request.url);
  if (!isAllowedEventsOrigin(request.headers.get('Origin'), url)) {
    return json({ error: '不允许的 WebSocket 来源' }, 403);
  }
  const stub = siteEventsStub(env);
  if (!stub) {
    return json({ error: '实时事件服务未配置' }, 503);
  }
  return stub.fetch(request);
}

/** 管理员降权或封禁/暂停账号后，同步吊销或降级对应用户的活跃全站事件连接。 */
export async function revokeSiteEventsForUser(
  env: Env,
  userId: number,
  mode: 'close' | 'demote',
  sessionHash?: string,
): Promise<void> {
  const stub = siteEventsStub(env);
  if (!stub || !Number.isSafeInteger(userId) || userId <= 0) return;
  try {
    await stub.fetch('https://site-events/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, mode, sessionHash }),
    });
  } catch (err) {
    console.warn('[siteEvents] revoke failed', err);
  }
}

/** 异步向 SiteEventsDO 广播写操作失效事件，不阻塞原 HTTP 响应。 */
export function dispatchMutationSiteEvents(
  ctx: ExecutionContext | undefined,
  env: Env,
  request: Request,
  res: Response,
): void {
  if (!res.ok || !env.SITE_EVENTS) return;
  const path = new URL(request.url).pathname;
  let events = classifyMutationEvents(request.method, path);
  if (events.length === 0) return;

  const stub = siteEventsStub(env);
  if (!stub) return;

  const work = (async () => {
    let actorLoaded = false;
    let actorId: number | null = null;
    const loadActorId = async (): Promise<number | null> => {
      if (actorLoaded) return actorId;
      actorLoaded = true;
      const actor = await sessionSubjectForStatus(request, env).catch((err) => {
        console.warn('[siteEvents] actor lookup failed', err);
        return null;
      });
      const id = Number(actor?.id);
      actorId = Number.isSafeInteger(id) && id > 0 ? id : null;
      return actorId;
    };

    if (events.some((ev) => ev.selfOnly)) {
      const targetUserId = await loadActorId();
      events = targetUserId
        ? events.map((ev) => (ev.selfOnly ? { ...ev, targetUserId } : ev))
        : events.filter((ev) => !ev.selfOnly);
      if (!events.length) return;
    }

    const libraryIds = [...new Set(events.map((ev) => ev.libraryId).filter((id): id is string => Boolean(id)))];
    if (libraryIds.length > 0 && env.DB) {
      const libById = new Map<string, Awaited<ReturnType<typeof getLibrary>>>();
      for (const rawId of libraryIds) {
        const numId = Number(rawId);
        const lib =
          Number.isSafeInteger(numId) && numId > 0
            ? await getLibrary(env.DB, numId).catch((err) => {
                console.warn('[siteEvents] library visibility lookup failed', err);
                return null;
              })
            : null;
        libById.set(rawId, lib ?? null);
      }
      const isAdminStatusHide = /^\/api\/admin\/libraries\/[^/]+\/status$/.test(path);
      const isLibraryPatch = request.method.toUpperCase() === 'PATCH' && /^\/api\/libraries\/[^/]+$/.test(path);
      const isLibraryDelete = request.method.toUpperCase() === 'DELETE' && /^\/api\/libraries\/[^/]+$/.test(path);
      const isVisibilityOrStatusMutation = isAdminStatusHide || isLibraryPatch || isLibraryDelete;
      const nextEvents: SiteEventItem[] = [];
      for (const ev of events) {
        if (!ev.libraryId) {
          nextEvents.push(ev);
          continue;
        }
        const lib = libById.get(ev.libraryId);
        if (lib && isPublicLibrary(lib)) {
          nextEvents.push(ev);
          continue;
        }
        if (lib) {
          const ownerId = Number(lib.owner_id);
          const validOwner = Number.isSafeInteger(ownerId) && ownerId > 0 ? ownerId : undefined;
          const stripForOthers = isAdminStatusHide || (isVisibilityOrStatusMutation && ev.scope === 'libraries');
          if (lib.visibility !== 'public') {
            if (validOwner !== undefined) {
              nextEvents.push({
                ...ev,
                selfOnly: true,
                targetUserId: validOwner,
                ...(stripForOthers ? { stripLibraryIdForOthers: true } : {}),
              });
            } else if (stripForOthers) {
              nextEvents.push({ scope: ev.scope });
            }
          } else {
            nextEvents.push({
              ...ev,
              ...(validOwner !== undefined ? { targetUserId: validOwner } : {}),
              allowAdmin: true,
              ...(stripForOthers ? { stripLibraryIdForOthers: true } : {}),
            });
          }
          continue;
        }
        // Library row no longer exists (e.g., DELETE /api/libraries/:id) or lookup unavailable:
        // keep libraryId only for actor/admin and strip it for unauthorized/anonymous sockets.
        const uid = await loadActorId();
        nextEvents.push({
          ...ev,
          ...(uid !== null ? { targetUserId: uid } : {}),
          allowAdmin: true,
          stripLibraryIdForOthers: true,
        });
      }
      events = nextEvents;
      if (!events.length) return;
    }

    await stub.fetch('https://site-events/emit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events, ts: Date.now() }),
    });
  })().catch((err) => {
    console.warn('[siteEvents] emit failed', err);
  });

  if (ctx?.waitUntil) {
    ctx.waitUntil(work);
  }
}

export class SiteEventsDO {
  private ctx: DurableObjectState;

  constructor(ctx: DurableObjectState, private readonly env: Env) {
    this.ctx = ctx;
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private async loadTickets(): Promise<Record<string, PendingEventTicket>> {
    const raw = await this.ctx.storage.get<Record<string, PendingEventTicket>>(KEY_TICKETS);
    const now = Date.now();
    const clean: Record<string, PendingEventTicket> = {};
    if (raw) {
      for (const [k, v] of Object.entries(raw)) {
        if (v && v.expiresAt > now) clean[k] = v;
      }
    }
    return clean;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'POST' && url.pathname === '/ticket') {
      const body = (await request.json().catch(() => null)) as {
        token?: unknown;
        userId?: unknown;
        sessionHash?: unknown;
        isAdmin?: unknown;
        ipHash?: unknown;
      } | null;
      const token = typeof body?.token === 'string' ? body.token.trim() : '';
      const rawUid = body?.userId;
      const userId =
        rawUid === null || rawUid === undefined
          ? null
          : typeof rawUid === 'number' && Number.isSafeInteger(rawUid) && rawUid > 0
            ? rawUid
            : undefined;
      if (!token || token.length > 128 || userId === undefined) {
        return json({ error: '无效的票据参数' }, 400);
      }
      const ipHash =
        typeof body?.ipHash === 'string' && /^[0-9a-f]{16,64}$/i.test(body.ipHash) ? body.ipHash.toLowerCase() : null;

      const tickets = await this.loadTickets();
      const entries = Object.entries(tickets);
      if (userId === null) {
        if (ipHash) {
          const sameIpAnon = entries
            .filter(([, v]) => v.userId === null && v.ipHash === ipHash)
            .sort((a, b) => a[1].expiresAt - b[1].expiresAt);
          if (sameIpAnon.length >= MAX_ANON_TICKETS_PER_IP) {
            for (const [oldKey] of sameIpAnon.slice(0, sameIpAnon.length - MAX_ANON_TICKETS_PER_IP + 1)) {
              delete tickets[oldKey];
            }
          }
        }
        const anonEntries = Object.entries(tickets).filter(([, v]) => v.userId === null);
        if (anonEntries.length >= MAX_ANON_TICKETS) {
          anonEntries.sort((a, b) => a[1].expiresAt - b[1].expiresAt);
          for (const [oldKey] of anonEntries.slice(0, anonEntries.length - MAX_ANON_TICKETS + 1)) {
            delete tickets[oldKey];
          }
        }
      } else {
        const authEntries = entries.filter(([, v]) => v.userId !== null);
        if (authEntries.length >= MAX_AUTH_TICKETS) {
          authEntries.sort((a, b) => a[1].expiresAt - b[1].expiresAt);
          for (const [oldKey] of authEntries.slice(0, authEntries.length - MAX_AUTH_TICKETS + 1)) {
            delete tickets[oldKey];
          }
        }
      }
      tickets[token] = {
        userId,
        sessionHash: userId && typeof body?.sessionHash === 'string' && /^[0-9a-f]{64}$/.test(body.sessionHash)
          ? body.sessionHash : undefined,
        isAdmin: userId !== null && Boolean(body?.isAdmin),
        ipHash,
        expiresAt: Date.now() + TICKET_TTL_MS,
      };
      await this.ctx.storage.put(KEY_TICKETS, tickets);
      return new Response(null, { status: 204 });
    }

    if (request.method === 'POST' && url.pathname === '/revoke') {
      const body = (await request.json().catch(() => null)) as { userId?: unknown; mode?: unknown; sessionHash?: string } | null;
      const targetUserId = typeof body?.userId === 'number' && Number.isSafeInteger(body.userId) ? body.userId : null;
      const mode = body?.mode === 'demote' ? 'demote' : body?.mode === 'close' ? 'close' : null;
      if (targetUserId === null || !mode) {
        return json({ error: '无效的吊销参数' }, 400);
      }
      // Legacy sockets have no session binding. Close those conservatively on logout.
      const matches = (entry: PendingEventTicket | EventSocketAttachment) =>
        entry.userId === targetUserId && (!body?.sessionHash || !entry.sessionHash || entry.sessionHash === body.sessionHash);
      const tickets = await this.loadTickets();
      for (const [key, ticket] of Object.entries(tickets)) {
        if (matches(ticket)) delete tickets[key];
      }
      await this.ctx.storage.put(KEY_TICKETS, tickets);
      for (const ws of this.ctx.getWebSockets()) {
        let att: EventSocketAttachment | null = null;
        try {
          att = ws.deserializeAttachment() as EventSocketAttachment | null;
        } catch {
          att = null;
        }
        if (!att || !matches(att)) continue;
        if (mode === 'close') {
          try {
            ws.close(4003, 'session_revoked');
          } catch {
            // ignore
          }
        } else if (att.isAdmin) {
          att.isAdmin = false;
          try {
            ws.serializeAttachment(att);
          } catch {
            // ignore
          }
        }
      }
      return new Response(null, { status: 204 });
    }

    if (request.method === 'POST' && url.pathname === '/emit') {
      const body = (await request.json().catch(() => null)) as {
        events?: SiteEventItem[];
        ts?: number;
      } | null;
      const events = Array.isArray(body?.events) ? body.events : [];
      if (events.length === 0) return new Response(null, { status: 204 });

      const ts = typeof body?.ts === 'number' ? body.ts : Date.now();
      const sockets = this.ctx.getWebSockets();
      for (const ws of sockets) {
        let att: EventSocketAttachment | null = null;
        try {
          att = ws.deserializeAttachment() as EventSocketAttachment | null;
        } catch {
          att = null;
        }
        const userId = att?.userId ?? null;
        const admin = Boolean(att?.isAdmin);

        const visible: SiteEventWireItem[] = [];
        for (const ev of events) {
          if (!ev || !ev.scope) continue;
          if (ev.adminOnly && !admin) continue;
          if (ev.loggedInOnly && userId === null) continue;
          if (ev.selfOnly || ev.targetUserId !== undefined || ev.allowAdmin || ev.stripLibraryIdForOthers) {
            const matchesTarget = Number.isSafeInteger(ev.targetUserId) && userId === ev.targetUserId;
            const matchesAdmin = Boolean(ev.allowAdmin && admin);
            if (!matchesTarget && !matchesAdmin) {
              if (ev.stripLibraryIdForOthers) visible.push({ scope: ev.scope });
              continue;
            }
          }
          visible.push(ev.libraryId ? { scope: ev.scope, libraryId: ev.libraryId } : { scope: ev.scope });
        }
        if (visible.length === 0) continue;

        const msg: SiteEventServerMessage = {
          type: 'invalidate',
          ts,
          events: visible,
        };
        try {
          ws.send(JSON.stringify(msg));
        } catch {
          try {
            ws.close(1011, 'send_failed');
          } catch {
            // ignore
          }
        }
      }
      return new Response(null, { status: 204 });
    }

    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const token = url.searchParams.get('token')?.trim() ?? '';
      if (!token) {
        return json({ error: '缺少实时事件连接凭证' }, 401);
      }
      let tickets = await this.loadTickets();
      let ticket = Object.hasOwn(tickets, token) ? tickets[token] : undefined;
      let currentAdmin = false;
      if (ticket && ticket.userId !== null) {
        const user = await this.env.DB.prepare(`SELECT u.id,u.osu_id,u.role,u.status FROM users u
          JOIN sessions s ON s.user_id=u.id WHERE u.id=? AND s.token=? AND s.expires_at>datetime('now')`)
          .bind(ticket.userId, ticket.sessionHash ?? null).first();
        // A revocation can arrive while the external D1 read is pending.
        tickets = await this.loadTickets();
        ticket = Object.hasOwn(tickets, token) ? tickets[token] : undefined;
        if (!user || statusGuard(user)) {
          delete tickets[token];
          await this.ctx.storage.put(KEY_TICKETS, tickets);
          return json({ error: '实时事件凭证已撤销' }, 403);
        }
        currentAdmin = isAdmin(this.env, user);
      }
      if (!ticket || typeof ticket !== 'object') {
        return json({ error: '实时事件凭证无效或已过期' }, 401);
      }
      delete tickets[token];
      await this.ctx.storage.put(KEY_TICKETS, tickets);

      const sockets = this.ctx.getWebSockets();
      if (sockets.length >= MAX_TOTAL_SOCKETS) {
        return json({ error: '实时事件服务连接繁忙，请稍后再试' }, 429);
      }
      if (ticket.ipHash) {
        let sameIpCount = 0;
        for (const existing of sockets) {
          try {
            const att = existing.deserializeAttachment() as EventSocketAttachment | null;
            if (att?.ipHash === ticket.ipHash) sameIpCount++;
          } catch {
            // ignore
          }
        }
        if (sameIpCount >= MAX_SOCKETS_PER_IP) {
          return json({ error: '当前网络事件连接数已达上限' }, 429);
        }
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      const attachment: EventSocketAttachment = {
        userId: ticket.userId,
        sessionHash: ticket.sessionHash,
        isAdmin: ticket.isAdmin && currentAdmin,
        ...(ticket.ipHash ? { ipHash: ticket.ipHash } : {}),
        connectedAt: Date.now(),
      };
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment(attachment);

      const hello: SiteEventServerMessage = {
        type: 'connected',
        ts: Date.now(),
        authenticated: ticket.userId !== null,
      };
      server.send(JSON.stringify(hello));
      return new Response(null, { status: 101, webSocket: client });
    }

    return json({ error: 'not found' }, 404);
  }

  async webSocketMessage(_ws: WebSocket, _message: string | ArrayBuffer): Promise<void> {
    // 'ping' -> 'pong' 由 setWebSocketAutoResponse 自动处理；其余消息忽略。
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string, _wasClean: boolean): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // ignore
    }
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    try {
      ws.close(1011, 'ws_error');
    } catch {
      // ignore
    }
  }
}
