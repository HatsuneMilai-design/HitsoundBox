/**
 * admin.ts — server/admin.mjs 的 Worker 移植（Phase I1 管理后台：安全日志、
 * dashboard、用户角色/状态管理）。
 *
 *   GET  /api/admin/logs?limit=200        admin+
 *   GET  /api/admin/dashboard             admin+  { totals, trends }
 *   GET  /api/admin/users?q=&status=&page admin+  50/页
 *   POST /api/admin/users/:id/role        superadmin  { role }
 *   POST /api/admin/users/:id/status      admin+      { status, reason }
 */
import {
  getUserById,
  setUserRole,
  setUserStatus,
  listAdminActions,
  queryAll,
  queryOne,
  USER_ROLES,
  USER_STATUSES,
} from './db';
import { json, privateJson, requireRole, isSuperAdmin } from './guards';
import { logAdminAction } from './libraries';
import { readBoundedBody } from './bodyLimit';
import { revokeSiteEventsForUser } from './siteEvents';
import { parseIdList, type Env } from './env';

function isProtectedSuperAdmin(env: Env, target: any): boolean {
  if (isSuperAdmin(target)) return true;
  const osuId = Number(target?.osu_id);
  return Number.isSafeInteger(osuId) && osuId > 0 && parseIdList(env.OSU_SUPER_ADMINS).includes(osuId);
}

async function bodyJson(request: Request): Promise<any> {
  try {
    return JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 64 * 1024)));
  } catch {
    return {};
  }
}

// ── I1-2: logs ───────────────────────────────────────────────────────────────

export async function apiAdminLogs(request: Request, env: Env, url: URL) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const raw = Number(url.searchParams.get('limit') ?? 200);
  const limit = Number.isFinite(raw) ? raw : 200;
  return privateJson({ logs: await listAdminActions(env.DB, limit) });
}

// ── I1-3: dashboard ──────────────────────────────────────────────────────────

/** 14 天趋势补零（rows: [{day:'YYYY-MM-DD', count}]，最旧→今天）。 */
export function zeroFill14(rows: any[], today = new Date()) {
  const map = new Map(rows.map((r) => [r.day, r.count]));
  const out = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i));
    const key = d.toISOString().slice(0, 10);
    out.push({ day: key, count: map.get(key) ?? 0 });
  }
  return out;
}

async function trend14(db: D1Database, table: string) {
  return zeroFill14(
    await queryAll(
      db,
      `SELECT date(created_at) AS day, COUNT(*) AS count FROM ${table}
       WHERE created_at >= datetime('now', '-13 days') GROUP BY date(created_at)`,
    ),
  );
}

export async function apiAdminDashboard(request: Request, env: Env) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const one = async (sql: string, args: any[] = []) => (await queryOne(env.DB, sql, args)) as any;
  const totals = {
    users: (await one('SELECT COUNT(*) AS c FROM users')).c,
    newUsers7d: (
      await one(`SELECT COUNT(*) AS c FROM users WHERE created_at >= datetime('now', '-7 days')`)
    ).c,
    libraries: (await one('SELECT COUNT(*) AS c FROM libraries WHERE is_system = 0')).c,
    files: (await one('SELECT COUNT(*) AS c FROM library_files')).c,
    plays: (await one('SELECT COALESCE(SUM(plays), 0) AS c FROM file_stats')).c,
    downloads:
      (await one('SELECT COALESCE(SUM(downloads), 0) AS c FROM file_stats')).c +
      (await one('SELECT COALESCE(SUM(downloads), 0) AS c FROM library_stats')).c,
    favorites: (await one('SELECT COUNT(*) AS c FROM favorites')).c,
    ratings: (await one('SELECT COUNT(*) AS c FROM ratings')).c,
    comments: (await one('SELECT COUNT(*) AS c FROM comments')).c,
    reports: (await one(`SELECT COUNT(*) AS c FROM reports WHERE status = 'open'`)).c,
  };
  return privateJson({
    totals,
    trends: {
      users: await trend14(env.DB, 'users'),
      libraries: await trend14(env.DB, 'libraries'),
      comments: await trend14(env.DB, 'comments'),
    },
  });
}

// ── I1-4: user management ────────────────────────────────────────────────────

const PAGE_SIZE = 50;

export async function apiAdminUsers(request: Request, env: Env, url: URL) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
  const status = url.searchParams.get('status') ?? '';
  const pageRaw = Number(url.searchParams.get('page'));
  const page = Math.max(1, Number.isFinite(pageRaw) ? Math.floor(pageRaw) : 1);

  const where: string[] = [];
  const args: any[] = [];
  if (q) {
    if (/^\d+$/.test(q) && Number.isSafeInteger(Number(q))) {
      where.push(`(instr(lower(u.username), lower(?)) > 0 OR u.osu_id = ?)`);
      args.push(q, Number(q));
    } else {
      where.push(`instr(lower(u.username), lower(?)) > 0`);
      args.push(q);
    }
  }
  if (USER_STATUSES.includes(status)) {
    where.push('u.status = ?');
    args.push(status);
  }
  const cond = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const total = ((await queryOne(env.DB, `SELECT COUNT(*) AS c FROM users u${cond}`, args)) as any).c;
  const users = await queryAll(
    env.DB,
    `SELECT u.id, u.osu_id, u.username, u.avatar, u.role, u.status,
            u.status_reason, u.status_by, u.status_at, u.created_at,
            (SELECT COUNT(*) FROM libraries l WHERE l.owner_id = u.id AND l.is_system = 0) AS library_count
     FROM users u${cond}
     ORDER BY u.id ASC LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
    args,
  );
  return privateJson({ users, total, page, pageSize: PAGE_SIZE });
}

/** 改角色：仅 superadmin；不能改自己；不能动其他 superadmin。 */
export async function apiAdminUserRole(request: Request, env: Env, seg: string) {
  const a = await requireRole(request, env, 'superadmin');
  if ('res' in a) return a.res;
  const id = Number(seg);
  const target = Number.isInteger(id) ? await getUserById(env.DB, id) : null;
  if (!target) return json({ error: '用户不存在' }, 404);
  const role = String((await bodyJson(request))?.role ?? '');
  if (!USER_ROLES.includes(role)) return json({ error: '非法角色' }, 422);
  if ((target as any).id === a.user.id) return json({ error: '不能修改自己的角色' }, 403);
  if (isProtectedSuperAdmin(env, target)) {
    return json({ error: '不能修改其他超级管理员' }, 403);
  }
  const before = (target as any).role ?? 'user';
  const updated = await setUserRole(env.DB, (target as any).id, role);
  if (role === 'user') {
    await revokeSiteEventsForUser(env, Number((target as any).id), 'demote');
  }
  await logAdminAction(
    env,
    a.user,
    'user.role',
    `user:${(target as any).id}`,
    `${(target as any).username}: ${before} → ${role}`,
  );
  return json({ user: updated });
}

/** 改状态：admin+；superadmin 目标只能被 superadmin 操作；封禁/暂停必须给原因；封禁杀会话。 */
export async function apiAdminUserStatus(request: Request, env: Env, seg: string) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const id = Number(seg);
  const target = Number.isInteger(id) ? await getUserById(env.DB, id) : null;
  if (!target) return json({ error: '用户不存在' }, 404);
  const body = await bodyJson(request);
  const status = String(body?.status ?? '');
  if (!USER_STATUSES.includes(status)) return json({ error: '非法状态' }, 422);
  const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
  if ((target as any).id === a.user.id) return json({ error: '不能修改自己的状态' }, 403);
  if (isProtectedSuperAdmin(env, target) && !isSuperAdmin(a.user)) {
    return json({ error: '只有超级管理员可以操作超级管理员' }, 403);
  }
  if ((status === 'banned' || status === 'suspended') && !reason) {
    return json({ error: '封禁 / 暂停必须填写原因' }, 422);
  }
  const before = (target as any).status ?? 'normal';
  const updated = await setUserStatus(env.DB, (target as any).id, status, reason, a.user.id);
  if (status === 'banned' || status === 'suspended') {
    await revokeSiteEventsForUser(env, Number((target as any).id), 'close');
  }
  await logAdminAction(
    env,
    a.user,
    'user.status',
    `user:${(target as any).id}`,
    `${(target as any).username}: ${before} → ${status}${reason ? `（${reason}）` : ''}`,
  );
  return json({ user: updated });
}
