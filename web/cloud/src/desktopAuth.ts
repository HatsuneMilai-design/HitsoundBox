import type { Env } from './env';
import { ensureSchemaOnce } from './schemaOnce';
import { json, requireAuth, SESSION_COOKIE, errorResponse } from './guards';
import { hashSessionToken } from './db';
import { readBoundedBody } from './bodyLimit';
import { hit } from './rateLimit';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const TTL = 600_000, INTERVAL = 5_000;
const HEADERS = { 'Cache-Control': 'private, no-store', Pragma: 'no-cache' };
export const DESKTOP_AUTH_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS desktop_auth_requests (id TEXT PRIMARY KEY,challenge TEXT NOT NULL,user_code TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','approved','denied','expired','exchanged')),user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,next_poll_at INTEGER NOT NULL DEFAULT 0,session_hash TEXT)",
  'CREATE INDEX IF NOT EXISTS desktop_auth_expiry ON desktop_auth_requests(expires_at)',
] as const;
export const ensureDesktopAuth = (db: D1Database) => ensureSchemaOnce(db, 'desktop_auth', 1, DESKTOP_AUTH_SCHEMA);
type Row = { id: string; challenge: string; user_code: string; state: string; user_id: number | null; created_at: number; expires_at: number; next_poll_at: number };
function response(body: unknown, status = 200, extra: Record<string, string> = {}) { return json(body, status, { ...HEADERS, ...extra }); }
function noStore(result: Response): Response {
  for (const [name, value] of Object.entries(HEADERS)) result.headers.set(name, value);
  return result;
}
async function body(request: Request): Promise<Record<string, unknown>> {
  const bytes = await readBoundedBody(request, 2048, '桌面授权请求过大');
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch { throw Object.assign(new Error('桌面授权请求格式无效'), { status: 400 }); }
}
export async function desktopChallenge(verifier: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function lookup(db: D1Database, id: string, now: number): Promise<Row | null> {
  await db.prepare("UPDATE desktop_auth_requests SET state='expired' WHERE id=? AND expires_at<=? AND state IN ('pending','approved')").bind(id, now).run();
  return db.prepare('SELECT id,challenge,user_code,state,user_id,created_at,expires_at,next_poll_at FROM desktop_auth_requests WHERE id=?').bind(id).first<Row>();
}
export async function apiDesktopStart(request: Request, env: Env): Promise<Response> {
  try {
    const input = await body(request);
    if (input.method !== 'S256' || typeof input.challenge !== 'string' || !CHALLENGE.test(input.challenge)) return response({ error: 'invalid_challenge' }, 400);
    const who = 'desktop-start:' + (request.headers.get('CF-Connecting-IP') ?? 'unknown');
    if (!await hit(env, 'discussionInit', who)) return response({ error: 'slow_down' }, 429, { 'Retry-After': '60' });
    await ensureDesktopAuth(env.DB);
    const id = crypto.randomUUID(), now = Date.now();
    const code = crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase();
    await env.DB.prepare("INSERT INTO desktop_auth_requests(id,challenge,user_code,state,created_at,expires_at) VALUES(?,?,?,'pending',?,?)").bind(id, input.challenge, code, now, now + TTL).run();
    const url = new URL('/desktop-login', request.url); url.searchParams.set('request', id);
    return response({ requestId: id, authorizationUrl: url.toString(), userCode: code, expiresIn: 600, interval: 5 }, 201);
  } catch (error) { return noStore(errorResponse(error, 'desktop.start')); }
}
export async function apiDesktopRequest(request: Request, env: Env): Promise<Response> {
  const auth = await requireAuth(request, env); if ('res' in auth) return noStore(auth.res);
  if (auth.user.status === 'banned') return response({ error: '账号已被封禁' }, 403);
  const id = new URL(request.url).searchParams.get('request') ?? '';
  if (!UUID.test(id)) return response({ error: 'invalid_request' }, 400);
  await ensureDesktopAuth(env.DB); const row = await lookup(env.DB, id, Date.now());
  if (!row) return response({ error: 'invalid_request' }, 404);
  return response({ requestId: id, state: row.state, userCode: row.user_code, expiresAt: row.expires_at, user: { id: auth.user.id, username: auth.user.username } });
}
export async function apiDesktopConfirm(request: Request, env: Env): Promise<Response> {
  try {
    if (request.headers.get('Origin') !== new URL(request.url).origin) return response({ error: '跨站请求已拒绝' }, 403);
    const auth = await requireAuth(request, env); if ('res' in auth) return noStore(auth.res);
    if (auth.user.status === 'banned') return response({ error: '账号已被封禁' }, 403);
    const input = await body(request);
    if (typeof input.requestId !== 'string' || !UUID.test(input.requestId) || typeof input.approve !== 'boolean' || !Number.isSafeInteger(input.userId)) return response({ error: 'invalid_request' }, 400);
    if (input.userId !== auth.user.id) return response({ error: '账号已变化，请刷新并重新确认' }, 409);
    await ensureDesktopAuth(env.DB); const now = Date.now();
    const changed = await env.DB.prepare("UPDATE desktop_auth_requests SET state=?,user_id=? WHERE id=? AND state='pending' AND expires_at>? RETURNING id")
      .bind(input.approve ? 'approved' : 'denied', auth.user.id, input.requestId, now).first();
    if (!changed) return response({ error: '授权已处理或过期，请在客户端重新发起' }, 409);
    return response({ ok: true, state: input.approve ? 'approved' : 'denied' });
  } catch (error) { return noStore(errorResponse(error, 'desktop.confirm')); }
}
export async function apiDesktopExchange(request: Request, env: Env): Promise<Response> {
  try {
    const input = await body(request);
    if (typeof input.requestId !== 'string' || !UUID.test(input.requestId) || typeof input.verifier !== 'string' || !VERIFIER.test(input.verifier)) return response({ error: 'invalid_request' }, 400);
    const who = 'desktop-exchange:' + (request.headers.get('CF-Connecting-IP') ?? 'unknown');
    if (!await hit(env, 'discussionRead', who)) return response({ error: 'slow_down' }, 429, { 'Retry-After': '60' });
    await ensureDesktopAuth(env.DB); const now = Date.now();
    const row = await lookup(env.DB, input.requestId, now), challenge = await desktopChallenge(input.verifier);
    if (!row || row.challenge !== challenge) return response({ error: 'invalid_grant' }, 400);
    if (row.state === 'expired' || row.expires_at <= now) return response({ error: 'expired_token' }, 410);
    if (row.state === 'denied') return response({ error: 'access_denied' }, 403);
    if (row.state === 'exchanged') return response({ error: 'already_exchanged' }, 409);
    const polled = await env.DB.prepare("UPDATE desktop_auth_requests SET next_poll_at=? WHERE id=? AND next_poll_at<=? AND state IN ('pending','approved') RETURNING state")
      .bind(now + INTERVAL, row.id, now).first<{ state: string }>();
    if (!polled) return response({ error: 'slow_down' }, 429, { 'Retry-After': '5' });
    if (polled.state === 'pending') return response({ error: 'authorization_pending', interval: 5 }, 202);
    const token = crypto.randomUUID(), hash = await hashSessionToken(token);
    // The batch is atomic. Only the unique hash from this successful state
    // transition can create a session, including under concurrent exchanges.
    const result = await env.DB.batch([
      env.DB.prepare("UPDATE desktop_auth_requests SET state='exchanged',session_hash=? WHERE id=? AND challenge=? AND state='approved' AND expires_at>? AND EXISTS(SELECT 1 FROM users WHERE id=desktop_auth_requests.user_id AND COALESCE(status,'normal')!='banned')")
        .bind(hash, row.id, challenge, now),
      env.DB.prepare("INSERT INTO sessions(token,user_id,expires_at) SELECT ?,user_id,datetime('now','+30 days') FROM desktop_auth_requests WHERE id=? AND state='exchanged' AND session_hash=?").bind(hash, row.id, hash),
    ]);
    if (result[0].meta.changes !== 1 || result[1].meta.changes !== 1) return response({ error: 'invalid_grant' }, 409);
    const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
    return response({ ok: true }, 200, { 'Set-Cookie': SESSION_COOKIE + '=' + token + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000' + secure });
  } catch (error) { return noStore(errorResponse(error, 'desktop.exchange')); }
}
export async function cleanupDesktopAuth(env: Env): Promise<void> {
  await ensureDesktopAuth(env.DB);
  await env.DB.prepare('DELETE FROM desktop_auth_requests WHERE id IN (SELECT id FROM desktop_auth_requests WHERE expires_at<? ORDER BY expires_at LIMIT 1000)').bind(Date.now() - 24 * 3600_000).run();
}
