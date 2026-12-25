/**
 * auth.ts — server/auth.mjs 的 Worker 移植（osu! OAuth 授权码流程 + 会话 cookie）。
 *
 * 路由：
 *   GET  /api/auth/osu           → 302 到 osu! authorize（未配置 → 503 JSON）
 *   GET  /api/auth/osu/callback  → 校验 state、code 换 token、upsert 用户、写会话、302 回 /
 *   GET  /api/auth/mock          → 仅本地构建、HTTP loopback 且 OSU_MOCK_AUTH=1 时存在
 *   GET  /api/me                 → { user } | { user: null }（封禁账号单独信号）
 *   PATCH /api/me                → 更新 bio
 *   POST /api/auth/logout        → 删会话 + 清 cookie
 *
 * Cookie 的 Secure 决策：请求为 https（workers.dev / 自定义域名）时加 Secure；
 * wrangler dev 走 http://localhost，不加 —— 否则浏览器拒存 cookie，本地无法调试。
 */
import {
  upsertUser,
  createSession,
  SessionSubjectUnavailable,
  deleteSession,
  updateUserBio,
  promoteSuperAdminIfConfigured,
  setUserRole,
  queryOne,
  runSql,
  USER_ROLES,
} from './db';
import { getOsuOAuthConfig, parseIdList, type Env } from './env';
import { errorResponse, json, parseCookies, privateJson, sessionSubjectForStatus, statusGuard, SESSION_COOKIE } from './guards';
import { readBoundedBody } from './bodyLimit';
import { normalizeLibraryQuery } from '../../src/lib/libraryUrl';
import { revokeSiteEventsForUser } from './siteEvents';
import { buildChangelogUrl, parseChangelogEntryFromSearch } from '../../src/lib/changelog';

import type { User } from '../../src/types';

type OsuProfile = Pick<User, 'osu_id' | 'username'> &
  Partial<Pick<User, 'avatar' | 'profile_url' | 'country' | 'pp' | 'accuracy' | 'rank'>>;

interface OsuMe {
  id: number;
  username?: string;
  avatar_url?: string;
  country?: { code?: string };
  statistics?: { pp?: number; accuracy?: number; global_rank?: number };
}

const STATE_COOKIE = 'osu_oauth_state';
/** 登录后要回到的页面（2026-10-08，与 state cookie 同寿命，回调用后即清）。 */
const NEXT_COOKIE = 'osu_oauth_next';
/**
 * 能回的页面 = 前端 src/lib/route.ts 的页面地址（含后台分页 /admin/<分页>，仪表盘就是 /admin）；
 * 首页允许带 library/user/category/q/filter 浏览状态，其他参数一律丢弃；
 * 其他地址一律回首页，杜绝开放跳转。
 */
const NEXT_PATH_RE =
  /^\/(?:editor|me|changelog|workshop|download|licenses|newcomer-event|events(?:\/[a-z0-9_-]{4,64})?|mod-queue(?:\/[1-9]\d{0,11})?|l\/[a-z0-9]{4,12}|admin(?:\/(?:users|libraries|files|review|event-reviewers|reports|comments|settings|storage|operations|backup|changelog|logs))?|user\/[1-9]\d{0,11})$/;

/** Only known local pages; discards unrelated query parameters. */
export function safeNextPath(raw: string | null | undefined): string {
  if (typeof raw === 'string' && raw.length <= 2048 && raw.startsWith('/desktop-login?')) {
    const values = new URLSearchParams(raw.slice('/desktop-login?'.length)).getAll('request');
    return values.length === 1 && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(values[0])
      ? '/desktop-login?request=' + values[0] : '/';
  }
  // 首页浏览状态：只保留 library/user/category/q/filter，重建规范 query。
  if (typeof raw === 'string' && raw.length <= 2048 && /^\/\?[^#\r\n]*$/.test(raw)) {
    const query = normalizeLibraryQuery(raw.slice(2));
    return query ? `/?${query}` : '/';
  }
  // 更新日志深链：只保留合法的 entry 参数。
  if (typeof raw === 'string' && raw.length <= 2048 && /^\/changelog\?[^#\r\n]*$/.test(raw)) {
    const search = raw.slice('/changelog'.length);
    if (!new URLSearchParams(search).has('entry')) return '/';
    const entry = parseChangelogEntryFromSearch(search);
    return buildChangelogUrl(entry);
  }
  return typeof raw === 'string' && NEXT_PATH_RE.test(raw) ? raw : '/';
}

/** 保留 next 已有 query（如 /editor?discussion=…），用 & 追加不透明 login_error 错误码。 */
export function withLoginError(next: string, code: string, retryAfterSeconds?: number | null): string {
  const sep = next.includes('?') ? '&' : '?';
  const base = `${next}${sep}login_error=${encodeURIComponent(code)}`;
  if (
    typeof retryAfterSeconds === 'number' &&
    Number.isSafeInteger(retryAfterSeconds) &&
    retryAfterSeconds > 0
  ) {
    return `${base}&retry_after=${Math.min(retryAfterSeconds, 86_400)}`;
  }
  return base;
}

const SESSION_MAX_AGE = 30 * 24 * 3600; // 30d, seconds

/** https 请求追加 Secure（本地 http 调试不加）。 */
const secureSuffix = (request: Request) =>
  new URL(request.url).protocol === 'https:' ? '; Secure' : '';

export function buildAuthorizeUrl(config: { clientId: string; redirectUri: string }, state: string) {
  const p = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: 'public identify',
    state,
  });
  return `https://osu.ppy.sh/oauth/authorize?${p.toString()}`;
}

async function fetchOAuthJson<T>(url: string, opts: RequestInit, fetchImpl: typeof fetch, readError = false) {
  const max = 256 * 1024;
  const ac = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('OAuth 请求超时'));
      ac.abort();
      void reader?.cancel().catch(() => {});
    }, 10_000);
  });
  try {
    return await Promise.race([deadline, (async () => {
      const res = await fetchImpl(url, { ...opts, signal: ac.signal });
      if (ac.signal.aborted || (!res.ok && !readError)) {
        void res.body?.cancel().catch(() => {});
        return { res, data: null };
      }
      reader = res.body?.getReader();
      if (!reader) return { res, data: null };
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        size += next.value.byteLength;
        if (size > max) {
          ac.abort();
          void reader.cancel().catch(() => {});
          throw new Error('OAuth 响应过大');
        }
        chunks.push(next.value);
      }
      const bytes = new Uint8Array(size); let pos = 0;
      for (const chunk of chunks) { bytes.set(chunk, pos); pos += chunk.byteLength; }
      let data: T | null = null;
      try { data = JSON.parse(new TextDecoder().decode(bytes)) as T; } catch { /* handled by caller */ }
      return { res, data };
    })()]);
  } finally {
    clearTimeout(timer!);
    reader?.releaseLock();
  }
}

/**
 * Exchange an authorization code for the osu! user profile.
 * `fetchImpl` injectable for tests. Throws with a Chinese message on failure.
 *
 * 两条路径：
 *  - 直连（默认）：Worker 直接 POST osu! token 端点。
 *  - 中继（config.exchangeRelay 非空）：Cloudflare Workers 出口 IP 段会被 osu!
 *    前面的 Cloudflare 按 IP 限流（429 / error 1015，共享额度被同机房租户耗尽后
 *    长期不解），此时把 code 发给部署在非 Cloudflare 网络的中继，由中继完成
 *    code→token→/me 并返回归一化 profile。relay 只认 X-Relay-Key 头。
 */
const OSU_UA = 'HitsoundBox/1.0 (+https://hitsoundbox.com)';

export async function exchangeCodeForUser(
  code: string,
  fetchImpl: typeof fetch = fetch,
  config: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    exchangeRelay?: string;
    relayKey?: string;
  },
) {
  if (config.exchangeRelay) {
    const { res: relayRes, data } = await fetchOAuthJson<{ ok?: boolean; status?: number; profile?: OsuProfile }>(
      `${config.exchangeRelay}/exchange`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Relay-Key': config.relayKey ?? '',
          // localtunnel 类隧道的浏览器拦截页旁路（对普通中继无影响）
          'bypass-tunnel-reminder': '1',
        },
        body: JSON.stringify({ code }),
      },
      fetchImpl, true,
    );
    if (!relayRes.ok || !data?.ok) {
      const status = Number(data?.status ?? relayRes.status) || 502;
      throw new Error(`osu! token 交换失败 (HTTP ${status})`);
    }
    if (!data.profile || !Number.isSafeInteger(data.profile.osu_id) || data.profile.osu_id <= 0) {
      throw new Error('osu! 用户信息缺少 id');
    }
    return data.profile;
  }

  const { res: tokenRes, data: token } = await fetchOAuthJson<{ access_token?: unknown }>(
    'https://osu.ppy.sh/oauth/token',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': OSU_UA,
      },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: config.redirectUri,
      }).toString(),
    },
    fetchImpl,
  );
  if (!tokenRes.ok) {
    // 429 限流时 osu! 可能带 Retry-After（秒数或 HTTP 日期），原样透出便于诊断与提示。
    const ra = tokenRes.status === 429 ? tokenRes.headers.get('retry-after') : null;
    throw new Error(
      `osu! token 交换失败 (HTTP ${tokenRes.status}${ra ? `, Retry-After: ${ra}` : ''})`,
    );
  }
  if (typeof token?.access_token !== 'string' || !token.access_token) throw new Error('osu! token 响应缺少 access_token');

  const { res: meRes, data: me } = await fetchOAuthJson<OsuMe>(
    'https://osu.ppy.sh/api/v2/me',
    {
      headers: {
        Authorization: `Bearer ${token.access_token}`,
        Accept: 'application/json',
        'User-Agent': OSU_UA,
      },
    },
    fetchImpl,
  );
  if (!meRes.ok) throw new Error(`osu! 用户信息获取失败 (HTTP ${meRes.status})`);
  if (!me || !Number.isSafeInteger(me.id) || me.id <= 0) throw new Error('osu! 用户信息缺少 id');

  return {
    osu_id: me.id,
    username: me.username ?? '',
    avatar: me.avatar_url ?? '',
    profile_url: `https://osu.ppy.sh/users/${me.id}`,
    country: me.country?.code ?? '',
    pp: me.statistics?.pp ?? null,
    accuracy: me.statistics?.accuracy ?? null,
    rank: me.statistics?.global_rank ?? null,
  };
}

function escapeHtml(s: unknown) {
  return String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}

/** Phase I1: shared post-login steps — role seeding + ban gate. 返回 token 或 403 页面。 */
async function finishLogin(
  request: Request,
  env: Env,
  user: User,
): Promise<{ token: string } | { res: Response }> {
  if (user.status !== 'banned') {
    try { return { token: await createSession(env.DB, user.id) }; }
    catch (error) { if (!(error instanceof SessionSubjectUnavailable)) throw error; }
  }
  // Banned users never receive a session (spec §70).
  return {
    res: new Response(
        `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<title>账号已被封禁</title>
<style>body{background:#0f0f14;color:#e4e4e7;font-family:system-ui;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}
.card{max-width:420px;padding:32px;border:1px solid #262632;border-radius:12px;background:#17171f;text-align:center}
h1{color:#FF66AB;font-size:20px;margin:0 0 12px}p{color:#a1a1aa;font-size:13px;line-height:1.7}a{color:#FF66AB}</style></head>
<body><div class="card"><h1>账号已被封禁</h1>
<p>你的账号（${escapeHtml(user.username)}）已被封禁，无法登录。</p>
${user.status_reason ? `<p>原因：${escapeHtml(user.status_reason)}</p>` : ''}
<p><a href="/">返回首页</a></p></div></body></html>`,
      { status: 403, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    ),
  };
}

const sessionCookie = (request: Request, token: string) =>
  `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE}${secureSuffix(request)}`;

/**
 * 「登录过」标记（2026-10-09 省额度）：会话 cookie 是 HttpOnly，前端看不见；这个标记非 HttpOnly、不含任何敏感内容、
 * 与会话同寿命，前端据此决定要不要调 /api/me（匿名访客不再每页问一次）。任何鉴权都不看它。
 */
const SIGNED_IN_COOKIE = 'osl_signed_in';
const signedInCookie = (request: Request) => `${SIGNED_IN_COOKIE}=1; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE}${secureSuffix(request)}`;
const clearSignedInCookie = (request: Request) => `${SIGNED_IN_COOKIE}=; SameSite=Lax; Path=/; Max-Age=0${secureSuffix(request)}`;

// ── OAuth start ──────────────────────────────────────────────────────────────

export async function apiAuthOsu(request: Request, env: Env): Promise<Response> {
  const config = getOsuOAuthConfig(env);
  if (!config.configured) {
    return json(
      {
        error: 'oauth_not_configured',
        howTo:
          '在 Cloudflare 配置 OSU_CLIENT_ID / OSU_REDIRECT_URI（wrangler.toml [vars]）与 ' +
          'OSU_CLIENT_SECRET（wrangler secret put OSU_CLIENT_SECRET）。' +
          (typeof __OSL_DEV_AUTH__ !== 'undefined' && __OSL_DEV_AUTH__ ? '本地调试可用 npm run dev 后访问 /api/auth/mock?username=你的名字。' : ''),
      },
      503,
    );
  }
  const url = new URL(request.url);
  // 登录后回到发起登录的页面（前端带 ?next=当前页面）；不合法 / 首页 → 清掉上次残留，回调时回首页
  const next = safeNextPath(url.searchParams.get('next'));
  const callbackOrigin = new URL(config.redirectUri).origin;
  if (url.origin !== callbackOrigin) {
    // state Cookie 只属于发起登录的主机：旧域名先到回调域名，第二跳才创建 Cookie。
    const start = new URL('/api/auth/osu', callbackOrigin);
    if (next !== '/') start.searchParams.set('next', next);
    return new Response(null, { status: 302, headers: { Location: start.toString() } });
  }
  // crypto.randomBytes 的 Workers 等价物
  const state = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const headers = new Headers({ Location: buildAuthorizeUrl(config, state) });
  headers.append('Set-Cookie', `${STATE_COOKIE}=${state}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${secureSuffix(request)}`);
  const sigSecret = config.clientSecret || config.relayKey;
  if (sigSecret) {
    const stateSig = await signOAuthState(sigSecret, state);
    headers.append('Set-Cookie', `${STATE_SIG_COOKIE}=${stateSig}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${secureSuffix(request)}`);
  }
  headers.append(
    'Set-Cookie',
    next === '/' ? clearNextCookie(request) : `${NEXT_COOKIE}=${next.replace(/%/g, '%25')}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${secureSuffix(request)}`,
  );
  return new Response(null, { status: 302, headers });
}

// ── OAuth callback ───────────────────────────────────────────────────────────

/**
 * 登录失败统一 302 回登录前的页面（无则首页；错误经 ?login_error= 带给前端 toast）。
 * 不能在回调地址上直接渲染 JSON：授权码是一次性的，用户每刷新一次错误页
 * 就会拿同一个 code 再换一次 token —— 必败且会触发 / 加重 osu! 的 429 限流。
 */
/** 回调用过的 state cookie 立即作废（2026-10-08 安全自检 L3；原先留到 10 分钟过期）。 */
const STATE_SIG_COOKIE = 'osu_oauth_state_sig';
const STATE_TTL_MS = 10 * 60 * 1000;
const STATE_CLOCK_SKEW_MS = 60 * 1000;
const STATE_SIG_ENCODER = new TextEncoder();

async function importOAuthStateKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    STATE_SIG_ENCODER.encode(`osl-oauth-state-key-v1:${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

async function signOAuthState(secret: string, state: string, issuedAt = Date.now()): Promise<string> {
  const key = await importOAuthStateKey(secret);
  const mac = await crypto.subtle.sign('HMAC', key, STATE_SIG_ENCODER.encode(`v1:${state}:${issuedAt}`));
  const hex = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join('');
  return `${issuedAt}.${hex}`;
}

async function verifyOAuthStateSignature(
  secret: string,
  state: string,
  cookieSig: string | undefined,
  now = Date.now(),
): Promise<boolean> {
  if (!secret || !state || !cookieSig) return false;
  const match = /^(\d{10,16})\.([0-9a-f]{64})$/i.exec(cookieSig);
  if (!match) return false;
  const issuedAt = Number(match[1]);
  if (!Number.isSafeInteger(issuedAt)) return false;
  if (now - issuedAt > STATE_TTL_MS || issuedAt - now > STATE_CLOCK_SKEW_MS) return false;
  const sigHex = match[2];
  const sigBytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) sigBytes[i] = parseInt(sigHex.slice(i * 2, i * 2 + 2), 16);
  const key = await importOAuthStateKey(secret);
  return crypto.subtle.verify('HMAC', key, sigBytes, STATE_SIG_ENCODER.encode(`v1:${state}:${issuedAt}`));
}

const clearStateCookie = (request: Request) =>
  `${STATE_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureSuffix(request)}`;

const clearStateSigCookie = (request: Request) =>
  `${STATE_SIG_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureSuffix(request)}`;

const clearNextCookie = (request: Request) =>
  `${NEXT_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureSuffix(request)}`;

/** 回调里取登录前的页面（cookie 可被篡改，重新过白名单）。 */
const nextOf = (request: Request) => safeNextPath(parseCookies(request.headers.get('Cookie'))[NEXT_COOKIE]);

function loginFail(request: Request, code: string, retryAfterSeconds?: number | null): Response {
  const headers = new Headers({ Location: withLoginError(nextOf(request), code, retryAfterSeconds) });
  headers.append('Set-Cookie', clearStateCookie(request));
  headers.append('Set-Cookie', clearStateSigCookie(request));
  headers.append('Set-Cookie', clearNextCookie(request));
  return new Response(null, { status: 302, headers });
}

export async function apiAuthOsuCallback(request: Request, env: Env, url: URL): Promise<Response> {
  const config = getOsuOAuthConfig(env);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const cookies = parseCookies(request.headers.get('Cookie'));
  const cookieState = cookies[STATE_COOKIE];
  const cookieStateSig = cookies[STATE_SIG_COOKIE];
  if (!config.configured) return json({ error: 'oauth_not_configured' }, 503);
  if (typeof code !== 'string' || !code) return loginFail(request, 'missing_code');
  if (!cookieState || !state || cookieState !== state) {
    return loginFail(request, 'state_mismatch');
  }
  const sigSecret = config.clientSecret || config.relayKey;
  if (sigSecret && !(await verifyOAuthStateSignature(sigSecret, state, cookieStateSig))) {
    return loginFail(request, 'state_mismatch');
  }
  try {
    const profile = await exchangeCodeForUser(code, fetch, config);
    // I1: config-seeded superadmin upgrade (never downgrades)
    const user = await promoteSuperAdminIfConfigured(
      env.DB,
      await upsertUser(env.DB, profile),
      parseIdList(env.OSU_SUPER_ADMINS),
    );
    const done = await finishLogin(request, env, user);
    if ('res' in done) {
      const deniedHeaders = new Headers(done.res.headers);
      deniedHeaders.append('Set-Cookie', clearStateCookie(request));
      deniedHeaders.append('Set-Cookie', clearStateSigCookie(request));
      deniedHeaders.append('Set-Cookie', clearNextCookie(request));
      return new Response(done.res.body, { status: done.res.status, statusText: done.res.statusText, headers: deniedHeaders });
    } // banned → 403 page
    const headers = new Headers({ Location: nextOf(request) });
    headers.append('Set-Cookie', sessionCookie(request, done.token));
    headers.append('Set-Cookie', signedInCookie(request));
    headers.append('Set-Cookie', clearStateCookie(request));
    headers.append('Set-Cookie', clearStateSigCookie(request));
    headers.append('Set-Cookie', clearNextCookie(request));
    return new Response(null, { status: 302, headers });
  } catch (err) {
    // 仅记录详细异常；重定向仅传固定错误码，避免 URL 注入任意提示文本
    const message = err && typeof err === 'object' && 'message' in err ? err.message : undefined;
    const authored = typeof message === 'string' && message.startsWith('osu!');
    if (!authored) console.error('[auth] callback failed', err);
    const raw = authored ? message : '';
    const m = /HTTP 429(?:, Retry-After: ([^)]+))?/.exec(raw);
    if (m) {
      const ra = m[1]?.trim();
      const secs = ra && /^\d+$/.test(ra) ? Number(ra) : null;
      return loginFail(request, 'rate_limited', secs);
    }
    return loginFail(request, 'oauth_failed');
  }
}

// ── dev-only mock login（公网不存在：默认 404）──────────────────────────────

export async function apiAuthMock(request: Request, env: Env, url: URL): Promise<Response> {
  if (typeof __OSL_DEV_AUTH__ === 'undefined' || !__OSL_DEV_AUTH__ || env.OSU_MOCK_AUTH !== '1' || url.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return json({ error: 'not found' }, 404);
  const username =
    typeof url.searchParams.get('username') === 'string' && url.searchParams.get('username')!.trim()
      ? url.searchParams.get('username')!.trim().slice(0, 40)
      : 'dev-user';
  const rawOsuId = url.searchParams.get('osu_id')?.trim() ?? '';
  const parsedOsuId = rawOsuId ? Number(rawOsuId) : Number.NaN;
  const osuId = Number.isSafeInteger(parsedOsuId) && parsedOsuId > 0
    ? parsedOsuId
    : 100000 + Math.floor(Math.random() * 899999);
  let user = await upsertUser(env.DB, {
    osu_id: osuId,
    username,
    avatar: `https://a.ppy.sh/${osuId}`,
    profile_url: `https://osu.ppy.sh/users/${osuId}`,
    country: 'CN',
    pp: null,
    accuracy: null,
    rank: null,
  });
  // I1: optional role override for testing (dev-only route)
  const role = url.searchParams.get('role') ?? '';
  if (USER_ROLES.includes(role) && role !== user!.role) {
    user = await setUserRole(env.DB, user!.id, role);
  }
  user = await promoteSuperAdminIfConfigured(env.DB, user, parseIdList(env.OSU_SUPER_ADMINS));
  const done = await finishLogin(request, env, user);
  if ('res' in done) return done.res; // banned → 403 page
  const headers = new Headers({ Location: '/' });
  headers.append('Set-Cookie', sessionCookie(request, done.token));
  headers.append('Set-Cookie', signedInCookie(request));
  return new Response(null, { status: 302, headers });
}

// ── session introspection ────────────────────────────────────────────────────

function publicUser(row: User): User {
  return {
    id: row.id,
    osu_id: row.osu_id,
    username: row.username,
    avatar: row.avatar,
    profile_url: row.profile_url,
    country: row.country,
    pp: row.pp,
    accuracy: row.accuracy,
    rank: row.rank,
    bio: row.bio ?? '',
    // Phase I1: role + status drive the admin entry / banners / guards
    role: row.role ?? 'user',
    status: row.status ?? 'normal',
    status_reason: row.status_reason ?? '',
    created_at: row.created_at,
  };
}

const lastSeenReady = new WeakSet<D1Database>();

async function ensureUserLastSeenColumn(db: D1Database): Promise<void> {
  if (lastSeenReady.has(db)) return;
  try {
    await runSql(db, 'ALTER TABLE users ADD COLUMN last_seen_at TEXT');
  } catch (err: unknown) {
    const msg = String((err as { message?: unknown })?.message ?? err ?? '').toLowerCase();
    if (!msg.includes('duplicate column')) throw err;
  }
  lastSeenReady.add(db);
}

function parseUtcTimestampMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const normalized = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

/** 记录用户本次活跃时间，并返回此前保存的上次活跃时间（5 分钟内重复刷新不覆盖间隔）。 */
export async function touchUserLastSeen(
  db: D1Database,
  userId: number,
  nowMs = Date.now(),
): Promise<string | null> {
  await ensureUserLastSeenColumn(db);
  const row = await queryOne<{ last_seen_at?: string | null }>(
    db,
    'SELECT last_seen_at FROM users WHERE id = ?',
    [userId],
  );
  const previous = typeof row?.last_seen_at === 'string' && row.last_seen_at ? row.last_seen_at : null;
  const prevMs = parseUtcTimestampMs(previous);
  if (previous === null || prevMs === null || nowMs - prevMs >= 5 * 60_000) {
    await runSql(db, "UPDATE users SET last_seen_at = datetime('now') WHERE id = ?", [userId]);
  }
  return previous;
}

export async function apiMe(request: Request, env: Env): Promise<Response> {
  const user: User | null = await sessionSubjectForStatus(request, env);
  if (!user) return privateJson({ user: null });
  // Banned session (e.g. banned before session sweep) → explicit signal.
  if (user.status === 'banned') {
    return privateJson({ user: null, banned: true, reason: user.status_reason ?? '' });
  }
  const previousSeenAt = await touchUserLastSeen(env.DB, user.id).catch(() => null);
  return privateJson({ user: { ...publicUser(user), previous_seen_at: previousSeenAt } });
}

export async function apiPatchMe(request: Request, env: Env): Promise<Response> {
  const user: User | null = await sessionSubjectForStatus(request, env);
  if (!user) return json({ error: '请先登录' }, 401);
  // 2026-10-08 安全自检 H3：被暂停 / 封禁账号不能改公开简介
  const deny = statusGuard(user);
  if (deny) return deny;
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 16 * 1024)));
  } catch (error) {
    if ((error as { status?: number }).status === 413) return json({ error: '请求内容过大' }, 413);
    return json({ error: '请求内容不是有效的 JSON' }, 400);
  }
  if (!body || typeof body !== 'object' || !('bio' in body) || typeof body.bio !== 'string') {
    return json({ error: '请提供字符串类型的个人简介' }, 400);
  }
  const bio = body.bio.slice(0, 2000);
  return json({ user: publicUser(await updateUserBio(env.DB, user.id, bio)) });
}

export async function apiAuthLogout(request: Request, env: Env): Promise<Response> {
  const token = parseCookies(request.headers.get('Cookie'))[SESSION_COOKIE];
  let res: Response;
  try {
    if (token) {
      const session = await deleteSession(env.DB, token);
      if (session) await revokeSiteEventsForUser(env, session.userId, 'close', session.sessionHash);
    }
    res = json({ ok: true });
  } catch (error) {
    // Expire the browser credentials even if the server could not revoke the session.
    res = errorResponse(error, 'auth.logout');
  }
  res.headers.append('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureSuffix(request)}`);
  res.headers.append('Set-Cookie', clearSignedInCookie(request));
  return res;
}
