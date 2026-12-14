import { readBoundedBody } from './bodyLimit';
import type { Env } from './env';
import { errorResponse, json, requireAuth, statusGuard } from './guards';
import { ensureSchemaOnce } from './schemaOnce';

const SCHEMA_KEY = 'user_notification_prefs';
const SCHEMA_VERSION = 1;
const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS user_notification_prefs (
    user_id INTEGER PRIMARY KEY,
    notify_updates INTEGER NOT NULL DEFAULT 0,
    notify_followed_live INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
] as const;

export interface NotificationPreferences {
  notifyUpdates: boolean;
  notifyFollowedLive: boolean;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  notifyUpdates: false,
  notifyFollowedLive: false,
};

export async function ensureNotificationPrefsSchema(db: D1Database): Promise<void> {
  await ensureSchemaOnce(db, SCHEMA_KEY, SCHEMA_VERSION, SCHEMA_STATEMENTS);
}

export async function getUserNotificationPrefs(
  db: D1Database,
  userId: number,
): Promise<NotificationPreferences> {
  await ensureNotificationPrefsSchema(db);
  const row = await db
    .prepare('SELECT notify_updates, notify_followed_live FROM user_notification_prefs WHERE user_id = ?')
    .bind(userId)
    .first<{ notify_updates: number; notify_followed_live: number }>();
  if (!row) return { ...DEFAULT_NOTIFICATION_PREFERENCES };
  return {
    notifyUpdates: Number(row.notify_updates) === 1,
    notifyFollowedLive: Number(row.notify_followed_live) === 1,
  };
}

export async function saveUserNotificationPrefs(
  db: D1Database,
  userId: number,
  patch: Partial<NotificationPreferences>,
): Promise<NotificationPreferences> {
  await ensureNotificationPrefsSchema(db);
  const updates = patch.notifyUpdates === undefined ? null : Number(patch.notifyUpdates);
  const live = patch.notifyFollowedLive === undefined ? null : Number(patch.notifyFollowedLive);
  const saved = await db
    .prepare(
      `INSERT INTO user_notification_prefs (user_id, notify_updates, notify_followed_live, updated_at)
       VALUES (?, COALESCE(?,0), COALESCE(?,0), datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET
         notify_updates = COALESCE(?,notify_updates),
         notify_followed_live = COALESCE(?,notify_followed_live),
         updated_at = datetime('now') RETURNING notify_updates,notify_followed_live`,
    )
    .bind(userId, updates, live, updates, live)
    .first<{notify_updates:number; notify_followed_live:number}>();
  if (!saved) throw new Error('通知偏好未保存');
  return { notifyUpdates: !!saved.notify_updates, notifyFollowedLive: !!saved.notify_followed_live };
}

/** GET /api/notifications/preferences */
export async function apiNotificationPrefsGet(request: Request, env: Env): Promise<Response> {
  const auth = await requireAuth(request, env);
  if ('res' in auth) return auth.res;
  const prefs = await getUserNotificationPrefs(env.DB, auth.user.id);
  return json(prefs, 200, { 'Cache-Control': 'private, no-store' });
}

/** PUT /api/notifications/preferences */
export async function apiNotificationPrefsPut(request: Request, env: Env): Promise<Response> {
  const auth = await requireAuth(request, env);
  if ('res' in auth) return auth.res;
  const deny = statusGuard(auth.user);
  if (deny) return deny;

  let bytes: Uint8Array;
  try {
    bytes = await readBoundedBody(request, 8 * 1024, '请求内容过大');
  } catch (err) {
    return errorResponse(err, 'notifications.preferences');
  }

  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json({ error: '请求格式无效' }, 400);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return json({ error: '请求参数不合法' }, 400);
  }

  const record = raw as Record<string, unknown>;
  const patch: Partial<NotificationPreferences> = {};
  if ('notifyUpdates' in record) {
    if (typeof record.notifyUpdates !== 'boolean') {
      return json({ error: 'notifyUpdates 必须为布尔值' }, 400);
    }
    patch.notifyUpdates = record.notifyUpdates;
  }
  if ('notifyFollowedLive' in record) {
    if (typeof record.notifyFollowedLive !== 'boolean') {
      return json({ error: 'notifyFollowedLive 必须为布尔值' }, 400);
    }
    patch.notifyFollowedLive = record.notifyFollowedLive;
  }

  const saved = await saveUserNotificationPrefs(env.DB, auth.user.id, patch);
  return json(saved, 200, { 'Cache-Control': 'private, no-store' });
}
