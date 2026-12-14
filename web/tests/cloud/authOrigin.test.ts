import { describe, expect, it } from 'vitest';
import { apiAuthOsu, apiAuthOsuCallback, withLoginError } from '../../cloud/src/auth';
import type { Env } from '../../cloud/src/env';

const currentOrigin = 'https://hitsoundbox.com';
const oldOrigin = 'https://osu-sound-library.ppysb.workers.dev';
const callbackPath = '/api/auth/osu/callback';
const authEnv = (origin = currentOrigin) => ({
  OSU_CLIENT_ID: 'test-client',
  OSU_CLIENT_SECRET: 'test-secret',
  OSU_REDIRECT_URI: origin + callbackPath,
}) as Env;

describe('OAuth 换域：先在回调域名发起登录', () => {
  it.each([oldOrigin, 'https://www.hitsoundbox.com', 'http://hitsoundbox.com'])('%s 只跳转到配置域名，不设置旧域 Cookie', async (origin) => {
    const result = await apiAuthOsu(new Request(origin + '/api/auth/osu'), authEnv());
    expect(result.status).toBe(302);
    expect(result.headers.get('Location')).toBe(currentOrigin + '/api/auth/osu');
    expect(result.headers.has('Set-Cookie')).toBe(false);
  });

  it.each(['/editor', '/me', '/admin/reports', '/user/3045895', '/changelog'])('转发白名单返回页面 %s，并且第二跳正常创建新域 state', async (next) => {
    const first = await apiAuthOsu(new Request(oldOrigin + '/api/auth/osu?next=' + encodeURIComponent(next)), authEnv());
    const location = new URL(first.headers.get('Location')!);
    expect(location.origin).toBe(currentOrigin);
    expect(location.pathname).toBe('/api/auth/osu');
    expect(location.searchParams.get('next')).toBe(next);
    expect(first.headers.has('Set-Cookie')).toBe(false);

    const second = await apiAuthOsu(new Request(location), authEnv());
    const authorize = new URL(second.headers.get('Location')!);
    expect(second.status).toBe(302);
    expect(authorize.origin).toBe('https://osu.ppy.sh');
    expect(authorize.pathname).toBe('/oauth/authorize');
    expect(authorize.searchParams.get('redirect_uri')).toBe(currentOrigin + callbackPath);
    const state = authorize.searchParams.get('state');
    expect(state).toMatch(/^[0-9a-f]{32}$/);
    expect(second.headers.get('Set-Cookie')).toContain(`osu_oauth_state=${state}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600; Secure`);
    expect(second.headers.get('Set-Cookie')).toContain(`osu_oauth_next=${next}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600; Secure`);
  });

  it.each(['', '/', '//evil.example', 'https://evil.example', '/\\evil.example', '/editor?next=https://evil.example', '/editor#x', '/api/me', '/community', '/editor\n'])('非法或首页 next=%j 只转到新域默认登录入口', async (next) => {
    const result = await apiAuthOsu(new Request(oldOrigin + '/api/auth/osu?next=' + encodeURIComponent(next) + '&redirect_uri=https://evil.example&state=attacker'), authEnv());
    expect(result.headers.get('Location')).toBe(currentOrigin + '/api/auth/osu');
    expect(result.headers.has('Set-Cookie')).toBe(false);
  });

  it('登录失败回跳保留 next 已有 query（如首页筛选或直播短链），不产生重复问号', async () => {
    const next = '/?library=3';
    expect(withLoginError(next, 'oauth_failed')).toBe(`${next}&login_error=oauth_failed`);
    expect(withLoginError(next, 'rate_limited', 120)).toBe(`${next}&login_error=rate_limited&retry_after=120`);
    const request = new Request(currentOrigin + callbackPath, {
      headers: { Cookie: `osu_oauth_next=${encodeURIComponent(next)}` },
    });
    const result = await apiAuthOsuCallback(request, authEnv(), new URL(request.url));
    expect(result.status).toBe(302);
    const location = new URL(result.headers.get('Location')!, currentOrigin);
    expect(location.pathname).toBe('/');
    expect(location.searchParams.get('library')).toBe('3');
    expect(location.searchParams.get('login_error')).toBe('missing_code');
    expect(location.search.match(/\?/g)).toHaveLength(1);
  });

  it('日志返回地址只允许确切站内路径，不放行附带跳转参数', async () => {
    const { safeNextPath } = await import('../../cloud/src/auth');
    expect(safeNextPath('/changelog')).toBe('/changelog');
    for (const path of ['/changelog?next=https://evil.example','//evil.example/changelog','/changelog/other']) expect(safeNextPath(path)).toBe('/');
  });

  it('忽略客户端 Host 和转发头，跳转目的地只取已配置回调 origin', async () => {
    const request = new Request(oldOrigin + '/api/auth/osu?next=%2Feditor', {
      headers: { Host: 'hitsoundbox.com', 'X-Forwarded-Host': 'evil.example', 'X-Forwarded-Proto': 'http' },
    });
    const result = await apiAuthOsu(request, authEnv());
    expect(result.headers.get('Location')).toBe(currentOrigin + '/api/auth/osu?next=%2Feditor');
    expect(result.headers.has('Set-Cookie')).toBe(false);
  });

  it('同源首页仍直接发起 osu! OAuth，并清理旧 next Cookie', async () => {
    const result = await apiAuthOsu(new Request(currentOrigin + '/api/auth/osu'), authEnv());
    expect(new URL(result.headers.get('Location')!).origin).toBe('https://osu.ppy.sh');
    expect(result.headers.get('Set-Cookie')).toMatch(/osu_oauth_state=[0-9a-f]{32};/);
    expect(result.headers.get('Set-Cookie')).toContain('osu_oauth_next=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure');
  });

  it('本机 Vite 入口最多跳一次到配置的 Worker 端口，同源后不循环', async () => {
    const localOrigin = 'http://127.0.0.1:8787';
    const env = authEnv(localOrigin);
    const first = await apiAuthOsu(new Request('http://localhost:3000/api/auth/osu?next=%2Feditor'), env);
    expect(first.headers.get('Location')).toBe(localOrigin + '/api/auth/osu?next=%2Feditor');
    expect(first.headers.has('Set-Cookie')).toBe(false);
    const second = await apiAuthOsu(new Request(first.headers.get('Location')!), env);
    expect(new URL(second.headers.get('Location')!).origin).toBe('https://osu.ppy.sh');
    expect(second.headers.get('Set-Cookie')).toMatch(/osu_oauth_state=[0-9a-f]{32};/);
    expect(second.headers.get('Set-Cookie')).not.toContain('Secure');
  });

  it('未配置真实 OAuth 的本地环境保持 503，不转往新域', async () => {
    const result = await apiAuthOsu(new Request('http://localhost:3000/api/auth/osu'), {
      OSU_MOCK_AUTH: '1', OSU_REDIRECT_URI: 'http://127.0.0.1:8787' + callbackPath,
    } as Env);
    expect(result.status).toBe(503);
    expect(result.headers.has('Location')).toBe(false);
    expect(result.headers.has('Set-Cookie')).toBe(false);
  });
});
