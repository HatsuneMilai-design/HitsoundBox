import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { securityDbFixture } from './securityDbFixture';
import { createSession, getSessionUser } from '../../cloud/src/db';
import { safeNextPath } from '../../cloud/src/auth';
import { apiDesktopStart, apiDesktopRequest, apiDesktopConfirm, apiDesktopExchange, desktopChallenge, ensureDesktopAuth, cleanupDesktopAuth } from '../../cloud/src/desktopAuth';
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
import worker from '../../cloud/src/worker';

let f: ReturnType<typeof securityDbFixture>;
let token: string;
const verifier = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~';
const origin = 'https://example.test';
function request(path: string, data?: unknown, authenticated = false, headers: Record<string, string> = {}) {
  return new Request(origin + path, { method: data === undefined ? 'GET' : 'POST',
    headers: { ...(data === undefined ? {} : { 'Content-Type': 'application/json' }), ...(authenticated ? { Cookie: 'osl_session=' + token } : {}), ...headers },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
}
async function start() {
  const response = await apiDesktopStart(request('/api/auth/desktop/start', { method: 'S256', challenge: await desktopChallenge(verifier) }), f.env);
  expect(response.status).toBe(201); return response.json() as Promise<{ requestId: string; authorizationUrl: string; interval: number; expiresIn: number }>;
}
const confirmPath = '/api/auth/desktop/confirm';
async function confirm(id: string, approve = true, userId = 1) {
  return apiDesktopConfirm(request(confirmPath, { requestId: id, approve, userId }, true, { Origin: origin }), f.env);
}
async function exchange(id: string, proof = verifier) { return apiDesktopExchange(request('/api/auth/desktop/exchange', { requestId: id, verifier: proof }), f.env); }
beforeEach(async () => {
  f = securityDbFixture(); f.env.RATE_LIMITS = 'off';
  f.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(1,100,'first','user','normal'),(2,200,'second','user','normal')");
  token = await createSession(f.db, 1);
});
afterEach(() => { vi.useRealTimers(); f.sqlite.close(); });
describe('desktop proof-bound authorization', () => {
  it('creates an expiring S256 request, canonical URL and polling interval', async () => {
    const info = await start(); expect(info.expiresIn).toBe(600); expect(info.interval).toBe(5);
    expect(info.authorizationUrl).toBe(origin + '/desktop-login?request=' + info.requestId);
    expect(f.sqlite.prepare('SELECT state,expires_at-created_at ttl FROM desktop_auth_requests').get()).toMatchObject({ state: 'pending', ttl: 600000 });
  });
  it('rejects plain challenges, malformed JSON and excessive bodies', async () => {
    expect((await apiDesktopStart(request('/api/auth/desktop/start', { method: 'plain', challenge: verifier }), f.env)).status).toBe(400);
    expect((await apiDesktopStart(new Request(origin, { method: 'POST', body: '{' }), f.env)).status).toBe(400);
    expect((await apiDesktopStart(request('/api/auth/desktop/start', { extra: 'a'.repeat(3000) }), f.env)).status).toBe(413);
  });
  it('requires browser authentication and prevents approval under a changed account', async () => {
    const info = await start();
    expect((await apiDesktopRequest(request('/api/auth/desktop/request?request=' + info.requestId), f.env)).status).toBe(401);
    expect((await confirm(info.requestId, true, 2)).status).toBe(409);
    const view = await apiDesktopRequest(request('/api/auth/desktop/request?request=' + info.requestId, undefined, true), f.env);
    expect(await view.json()).toMatchObject({ state: 'pending', user: { id: 1, username: 'first' } });
  });
  it('polling waits five seconds, and a wrong proof cannot redeem or slow the valid request', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); const now = Date.now(); const info = await start();
    expect((await exchange(info.requestId, 'a'.repeat(43))).status).toBe(400);
    expect((await exchange(info.requestId)).status).toBe(202);
    expect((await exchange(info.requestId)).status).toBe(429);
    vi.setSystemTime(now + 5000); expect((await exchange(info.requestId)).status).toBe(202);
  });
  it('issues an independent session only once and stores only its digest', async () => {
    const info = await start(); expect((await confirm(info.requestId)).status).toBe(200);
    const result = await exchange(info.requestId); expect(result.status).toBe(200);
    const cookie = result.headers.get('Set-Cookie')!; expect(cookie).toContain('HttpOnly'); expect(cookie).toContain('Secure'); expect(cookie).toContain('SameSite=Lax');
    const desktopToken = /^osl_session=([^;]+)/.exec(cookie)![1]; expect(desktopToken).not.toBe(token);
    expect(await getSessionUser(f.db, desktopToken)).toMatchObject({ id: 1 });
    expect(f.sqlite.prepare('SELECT token FROM sessions WHERE token=?').get(desktopToken)).toBeUndefined();
    expect((await exchange(info.requestId)).status).toBe(409);
    expect(f.sqlite.prepare('SELECT COUNT(*) n FROM sessions').get()).toEqual({ n: 2 });
  });
  it('concurrent exchanges mint one session', async () => {
    const info = await start(); await confirm(info.requestId);
    const results = await Promise.all([exchange(info.requestId), exchange(info.requestId)]);
    expect(results.filter(r => r.status === 200)).toHaveLength(1);
    expect(f.sqlite.prepare('SELECT COUNT(*) n FROM sessions').get()).toEqual({ n: 2 });
  });
  it('concurrent confirmations bind the request to exactly one authenticated account', async () => {
    const info = await start();
    const secondToken = await createSession(f.db, 2);
    const results = await Promise.all([
      confirm(info.requestId),
      apiDesktopConfirm(request(confirmPath, { requestId: info.requestId, approve: true, userId: 2 }, false,
        { Cookie: 'osl_session=' + secondToken, Origin: origin }), f.env),
    ]);
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    const winner = results.findIndex(result => result.status === 200) + 1;
    const result = await exchange(info.requestId);
    expect(result.status).toBe(200);
    const desktopToken = /^osl_session=([^;]+)/.exec(result.headers.get('Set-Cookie')!)![1];
    expect(await getSessionUser(f.db, desktopToken)).toMatchObject({ id: winner });
  });
  it('denial is final and creates no session', async () => {
    const info = await start(); await confirm(info.requestId, false);
    expect((await exchange(info.requestId)).status).toBe(403); expect((await confirm(info.requestId)).status).toBe(409);
    expect(f.sqlite.prepare('SELECT COUNT(*) n FROM sessions').get()).toEqual({ n: 1 });
  });
  it('expires pending and approved requests after ten minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); const now = Date.now();
    const pending = await start(), approved = await start(); await confirm(approved.requestId);
    vi.setSystemTime(now + 600001);
    expect((await exchange(pending.requestId)).status).toBe(410); expect((await exchange(approved.requestId)).status).toBe(410);
    expect((await confirm(pending.requestId)).status).toBe(409);
  });
  it('rechecks bans when exchanging an already approved request', async () => {
    const info = await start(); await confirm(info.requestId); f.sqlite.exec("UPDATE users SET status='banned' WHERE id=1");
    expect((await exchange(info.requestId)).status).toBe(409); expect(f.sqlite.prepare('SELECT COUNT(*) n FROM sessions').get()).toEqual({ n: 1 });
  });
  it('worker accepts confirmation only from the exact browser origin', async () => {
    const info = await start();
    const approve = { requestId: info.requestId, approve: true, userId: 1 };
    const fetchConfirm = (headers: Record<string, string>) => worker.fetch(
      request(confirmPath, approve, true, { Host: 'example.test', ...headers }),
      { ...f.env, EDGE_CACHE: 'off' }, { waitUntil() {} } as unknown as ExecutionContext);
    for (const headers of [{ Origin: 'https://foreign.test' }, { Origin: 'http://example.test' }, { Origin: 'null' }, {}]) {
      expect((await fetchConfirm(headers)).status).toBe(403);
      expect(f.sqlite.prepare('SELECT state FROM desktop_auth_requests').get()).toEqual({ state: 'pending' });
    }
    expect((await fetchConfirm({ Origin: origin })).status).toBe(200);
  });
  it('migration is idempotent and cleanup preserves live requests', async () => {
    await ensureDesktopAuth(f.db); await ensureDesktopAuth(f.db); const live = await start(), old = await start();
    f.sqlite.prepare('UPDATE desktop_auth_requests SET expires_at=? WHERE id=?').run(Date.now() - 25 * 3600000, old.requestId);
    await cleanupDesktopAuth(f.env); expect(f.sqlite.prepare('SELECT id FROM desktop_auth_requests').all()).toEqual([{ id: live.requestId }]);
  });
  it('limits request creation independently of ordinary writes', async () => {
    f.env.RATE_LIMITS = 'on'; f.env.RATE_LIMIT_DISCUSSION_INIT = '1';
    await start(); expect((await apiDesktopStart(request('/api/auth/desktop/start', { method: 'S256', challenge: await desktopChallenge(verifier) }), f.env)).status).toBe(429);
  });
  it('redirect allowlist keeps exactly one valid desktop request identifier', () => {
    const id = '12345678-1234-1234-1234-123456789abc';
    expect(safeNextPath('/desktop-login?request=' + id + '&evil=1')).toBe('/desktop-login?request=' + id);
    expect(safeNextPath('/desktop-login?request=' + id + '&request=' + id)).toBe('/');
    expect(safeNextPath('//foreign.test/desktop-login?request=' + id)).toBe('/');
  });
});
