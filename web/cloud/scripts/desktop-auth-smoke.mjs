import { createHash, randomBytes } from 'node:crypto';

/** All identities, cookies, D1 rows and requests belong to the in-memory workerd fixture. */
export async function runDesktopAuthSmoke({ check, fetchJson, jsonPost, d1, origin, AUTH, OTHER, BANNED, testerId, otherId, eq, ok }) {
  async function start() {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const result = await fetchJson('/api/auth/desktop/start', jsonPost({ method: 'S256', challenge }));
    eq(result.status, 201); eq(result.body.expiresIn, 600); eq(result.body.interval, 5);
    ok(result.headers.get('cache-control').includes('no-store'));
    return { verifier, requestId: result.body.requestId, userCode: result.body.userCode };
  }
  const exchange = ({ requestId, verifier }) => fetchJson('/api/auth/desktop/exchange', jsonPost({ requestId, verifier }));
  const confirm = (grant, approve = true, auth = AUTH, userId = testerId) =>
    fetchJson('/api/auth/desktop/confirm', jsonPost({ requestId: grant.requestId, approve, userId }, { headers: { ...auth.headers, Origin: origin } }));

  await check('桌面授权：实际 workerd S256、浏览器确认、独立会话与单次兑换', async () => {
    const grant = await start();
    const page = await fetchJson('/api/auth/desktop/request?request=' + grant.requestId, AUTH);
    eq(page.status, 200); eq(page.body.userCode, grant.userCode); eq(page.body.user.id, testerId);
    eq((await confirm(grant)).status, 200);
    const result = await exchange(grant); eq(result.status, 200);
    const cookie = result.headers.get('set-cookie').split(';')[0];
    ok(cookie.startsWith('osl_session=')); ok(cookie !== AUTH.headers.Cookie);
    const me = await fetchJson('/api/me', { headers: { Cookie: cookie } });
    eq(me.status, 200); eq(me.body.user.id, testerId);
    eq((await exchange(grant)).status, 409);
    const hash = createHash('sha256').update(cookie.slice('osl_session='.length)).digest('hex');
    eq((await d1.prepare('SELECT user_id FROM sessions WHERE token=?').bind(hash).first()).user_id, testerId);
  });

  await check('桌面授权：等待、5秒轮询间隔、验证原文错误不颁发会话', async () => {
    const grant = await start();
    eq((await exchange({ ...grant, verifier: 'x'.repeat(43) })).status, 400);
    eq((await exchange(grant)).status, 202);
    eq((await exchange(grant)).status, 429);
    eq((await confirm(grant)).status, 200);
    eq((await exchange(grant)).status, 429);
    await d1.prepare('UPDATE desktop_auth_requests SET next_poll_at=0 WHERE id=?').bind(grant.requestId).run();
    eq((await exchange(grant)).status, 200);
  });

  await check('桌面授权：拒绝和过期不会颁发会话，过期不可再次批准', async () => {
    const denied = await start(); eq((await confirm(denied, false)).status, 200);
    eq((await exchange(denied)).status, 403); eq((await confirm(denied)).status, 409);
    const expired = await start();
    await d1.prepare('UPDATE desktop_auth_requests SET expires_at=? WHERE id=?').bind(Date.now() - 1, expired.requestId).run();
    eq((await exchange(expired)).status, 410); eq((await confirm(expired)).status, 409);
    eq((await d1.prepare('SELECT state FROM desktop_auth_requests WHERE id=?').bind(expired.requestId).first()).state, 'expired');
  });

  await check('桌面授权：确认身份变化、匿名及跨站请求拒绝', async () => {
    const grant = await start();
    eq((await fetchJson('/api/auth/desktop/request?request=' + grant.requestId)).status, 401);
    eq((await confirm(grant, true, OTHER, testerId)).status, 409);
    eq((await confirm(grant, true, BANNED, testerId)).status, 403);
    const crossSite = await fetchJson('/api/auth/desktop/confirm', jsonPost({ requestId: grant.requestId, approve: true, userId: testerId }, { headers: { ...AUTH.headers, Origin: 'https://other.invalid' } }));
    eq(crossSite.status, 403);
    const wrongScheme = new URL(origin);
    wrongScheme.protocol = wrongScheme.protocol === 'https:' ? 'http:' : 'https:';
    const crossScheme = await fetchJson('/api/auth/desktop/confirm', jsonPost({ requestId: grant.requestId, approve: true, userId: testerId }, { headers: { ...AUTH.headers, Origin: wrongScheme.origin } }));
    eq(crossScheme.status, 403);
    const missingOrigin = await fetchJson('/api/auth/desktop/confirm', jsonPost({ requestId: grant.requestId, approve: true, userId: testerId }, AUTH));
    eq(missingOrigin.status, 403);
    eq((await confirm(grant, true, OTHER, otherId)).status, 200);
    const result = await exchange(grant); eq(result.status, 200);
    const cookie = result.headers.get('set-cookie').split(';')[0];
    eq((await fetchJson('/api/me', { headers: { Cookie: cookie } })).body.user.id, otherId);
  });

  await check('桌面授权：并发兑换只创建一个独立会话', async () => {
    const grant = await start(); eq((await confirm(grant)).status, 200);
    const results = await Promise.all([exchange(grant), exchange(grant)]);
    eq(results.filter(r => r.status === 200).length, 1);
    ok(results.every(r => [200, 409, 429].includes(r.status)));
    const row = await d1.prepare('SELECT state,session_hash FROM desktop_auth_requests WHERE id=?').bind(grant.requestId).first();
    eq(row.state, 'exchanged');
    eq((await d1.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token=?').bind(row.session_hash).first()).n, 1);
  });

  await check('桌面授权：会话写入失败时兑换原子回滚，原请求仍可重试', async () => {
    const grant = await start(); eq((await confirm(grant)).status, 200);
    const sessions = (await d1.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id=?').bind(testerId).first()).n;
    const requestState = () => d1.prepare('SELECT state,session_hash FROM desktop_auth_requests WHERE id=?').bind(grant.requestId).first();
    await d1.prepare("CREATE TRIGGER desktop_auth_smoke_insert_failure BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'desktop auth smoke session write failure'); END").run();
    try {
      const failure = await exchange(grant);
      eq(failure.status, 500);
      eq(failure.headers.get('Set-Cookie'), null);
      const row = await requestState();
      eq(row.state, 'approved');
      eq(row.session_hash, null);
      eq((await d1.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id=?').bind(testerId).first()).n, sessions);
    } finally {
      await d1.prepare('DROP TRIGGER desktop_auth_smoke_insert_failure').run();
    }
    await d1.prepare('UPDATE desktop_auth_requests SET next_poll_at=0 WHERE id=?').bind(grant.requestId).run();
    eq((await exchange(grant)).status, 200);
    eq((await requestState()).state, 'exchanged');
    eq((await d1.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id=?').bind(testerId).first()).n, sessions + 1);
    eq((await exchange(grant)).status, 409);
  });
}
