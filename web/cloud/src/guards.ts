/**
 * guards.ts — server/auth.mjs 的会话部分 + server/lib/guards.mjs 的 Worker 移植。
 *
 * 与 Express 中间件的对应关系：
 *   requireAuth(req,res,next)   → await requireAuth(req, env)  返回 { user } 或 { res }
 *   statusGuard                 → statusGuard(user)            返回 null 或 403 Response
 *   requireRole('admin')        → await requireRole(req, env, 'admin')
 * 路由处理器的写法：`const a = await requireAuth(request, env); if ('res' in a) return a.res;`
 */
import { getSessionSubjectForStatus } from './db';
import { parseIdList, type Env } from './env';
import { isPublicLibrary } from './publicLibraryPolicy';

export const SESSION_COOKIE = 'osl_session';

export function json(data: any, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}

export function privateJson(data: any, status = 200, headers: Record<string, string> = {}) {
  return json(data, status, { 'Cache-Control': 'private, no-store', ...headers });
}

/**
 * 内部错误出口（2026-10-08 安全自检 M5）：细节只进 Worker 日志，客户端只拿通用文案——
 * 原先 D1 原始报错（含表名、SQL 偏移）会原样回给前端。
 */
export function internalError(err: unknown, where = ''): Response {
  console.error('[worker] internal error', where, err);
  return json({ error: '服务器内部错误' }, 500);
}

/**
 * 处理器 catch 的统一出口：带 status 的是我们自己抛的业务错误（fail(422, '…') 等，文案为人写），
 * 照常回给用户；没有 status 的（D1 / 运行时异常）一律按内部错误处理。
 */
export function errorResponse(err: any, where = ''): Response {
  const status = Number(err?.status);
  if (Number.isInteger(status) && status >= 400 && status <= 599) {
    return json({ error: String(err?.message ?? '请求失败') }, status);
  }
  return internalError(err, where);
}

/** 与 auth.mjs parseCookies 一致：分号分隔、值 decodeURIComponent（失败回退原文）。 */
export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[k] = part.slice(i + 1).trim();
    }
  }
  return out;
}

const sessionUserByRequest = new WeakMap<Request, { db: D1Database; user: any }>();

/** Includes a banned subject only so callers can return its denial or /me status. Never grant access with this result. */
export async function sessionSubjectForStatus(request: Request, env: Env) {
  const cached = sessionUserByRequest.get(request);
  if (cached && cached.db === env.DB) return cached.user;
  const token = parseCookies(request.headers.get('Cookie'))[SESSION_COOKIE];
  const user = await getSessionSubjectForStatus(env.DB, token);
  sessionUserByRequest.set(request, { db: env.DB, user });
  return user;
}

export async function sessionUser(request: Request, env: Env) {
  const user = await sessionSubjectForStatus(request, env);
  return user?.status === 'banned' ? null : user;
}

/** 与 config.mjs isAdmin 一致：role admin|superadmin，或 osu_id 命中管理员列表别名。 */
export function isAdmin(env: Env, user: any): boolean {
  if (!user) return false;
  if (user.role === 'admin' || user.role === 'superadmin') return true;
  return parseIdList(env.ADMIN_OSU_IDS).includes(user.osu_id);
}

/** SuperAdmin is role-exclusive (no config alias). */
export function isSuperAdmin(user: any): boolean {
  return !!user && user.role === 'superadmin';
}

/** 官方库的上下架权限不受普通管理员或配置别名放宽。 */
export function canChangeLibraryStatus(lib: { is_system?: unknown }, user: { role?: unknown } | null): boolean {
  return !lib.is_system || isSuperAdmin(user);
}

/** Phase G: can this viewer see a pending/rejected library? (owner or admin) */
export function canViewUnreviewed(env: Env, lib: any, user: any): boolean {
  return !!user && (user.id === lib.owner_id || isAdmin(env, user));
}

/** social.mjs 的 canSeeLibrary：hidden + private + 未过审三重门禁。 */
export function canSeeLibrary(env: Env, lib: any, viewer: any): boolean {
  if (!lib) return false;
  if (isPublicLibrary(lib)) return true;
  // Phase I2: admin-hidden libraries are owner/admin-only
  if (lib.status === 'hidden' && viewer?.id !== lib.owner_id && !isAdmin(env, viewer)) return false;
  if (lib.visibility !== 'public' && viewer?.id !== lib.owner_id) return false;
  if (
    !lib.is_system &&
    !['verified', 'approved'].includes(lib.verification_status) &&
    !canViewUnreviewed(env, lib, viewer)
  ) {
    return false;
  }
  return true;
}

export type AuthResult = { user: any } | { res: Response };

/** requireAuth：未登录 → { res: 401 {error:'请先登录'} } */
export async function requireAuth(request: Request, env: Env): Promise<AuthResult> {
  const user = await sessionSubjectForStatus(request, env);
  if (user?.status === 'banned') return { res: statusGuard(user)! };
  if (!user) return { res: privateJson({ error: '请先登录' }, 401) };
  return { user };
}

/**
 * statusGuard（接在 requireAuth 之后）：suspended / banned 账号禁止写操作；
 * warning 放行（前端显示黄色横幅）。
 */
export function statusGuard(user: any): Response | null {
  const status = user?.status ?? 'normal';
  if (status === 'suspended' || status === 'banned') {
    return privateJson(
      {
        error: status === 'banned' ? '账号已被封禁' : '账号处于 Suspended 状态',
        status,
        reason: user.status_reason ?? '',
      },
      403,
    );
  }
  return null;
}

/** 写操作鉴权：requireAuth + statusGuard（2026-10-08 安全自检 H3：所有写端点统一走这里）。 */
export async function requireWriter(request: Request, env: Env): Promise<AuthResult> {
  const a = await requireAuth(request, env);
  if ('res' in a) return a;
  const deny = statusGuard(a.user);
  if (deny) return { res: deny };
  return a;
}

/**
 * requireRole：'admin' 接受 admin+superadmin（+ ADMIN_OSU_IDS 别名）；
 * 'superadmin' 只接受 role==='superadmin'。两者都再过 statusGuard（2026-10-08）。
 */
export async function requireRole(
  request: Request,
  env: Env,
  role: 'admin' | 'superadmin',
): Promise<AuthResult> {
  const auth = await requireAuth(request, env);
  if ('res' in auth) return auth;
  const user = auth.user;
  const ok = role === 'superadmin' ? isSuperAdmin(user) : isAdmin(env, user);
  if (!ok) {
    return {
      res: privateJson({ error: role === 'superadmin' ? '需要超级管理员权限' : '需要管理员权限' }, 403),
    };
  }
  // 2026-10-08 安全自检 L6：被暂停 / 封禁的管理员同样不能操作后台
  const deny = statusGuard(user);
  if (deny) return { res: deny };
  return { user };
}
