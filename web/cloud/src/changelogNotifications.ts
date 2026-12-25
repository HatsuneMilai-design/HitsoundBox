/**
 * changelogNotifications.ts — 网站更新日志全员自动推送、公开读取与后台管理覆盖。
 *
 * 设计要点：
 * 1. 内置源数据来自编译进 Worker 的 src/data/changelog.ts，叠加 D1 `changelog_overrides` 表实现在线增删改。
 * 2. 首次在空白库初始化时，将当时已存在的全部历史条目记为基线（seeded=1），不向用户补发历史刷屏。
 * 3. 此后每次网站推送新的更新日志并部署上线，自动检测新增条目（不在 changelog_broadcasts 中），
 *    按从旧到新顺序在单个 D1 事务内向全部非系统用户写入 type='changelog' 通知并登记 entry_id。
 * 4. 事务内双重 NOT EXISTS 保证多 Worker 实例并发冷启动绝对幂等、不重复推送，也支持中途失败重试。
 * 5. 后台增删改查走 D1 `changelog_overrides`（软删内置条目、修改内置条目、增删自定义条目）并记录管理员日志。
 */
import { CHANGELOG } from '../../src/data/changelog';
import {
  ADMIN_CHANGELOG_AREA_RE,
  isAdminOnlyChangelogEntry,
  isValidChangelogEntry,
  normalizeChangelogEntryId,
  type ChangelogEntry,
  type ChangelogKind,
  type ChangelogVisibility,
} from '../../src/lib/changelog';
import { readBoundedBody } from './bodyLimit';
import { parseIdList, type Env } from './env';
import { isAdmin, json, privateJson, requireRole, sessionUser, statusGuard } from './guards';
import { logAdminAction } from './libraries';
import { ensureNotificationPrefsSchema } from './notificationPrefs';
import { ensureSchemaOnce, readSchemaVersion } from './schemaOnce';

const SCHEMA_KEY = 'changelog_broadcasts';
const SCHEMA_VERSION = 1;
const SEEDED_META_KEY = 'changelog_broadcasts_seeded';
/** D1 单条 statement 最多 100 个绑定参数；每条记录 4 个参数，每批 20 条 = 80 参数留足余量。 */
const SEED_CHUNK_SIZE = 20;

const OVERRIDES_SCHEMA_KEY = 'changelog_overrides';
const OVERRIDES_SCHEMA_VERSION = 1;

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS changelog_broadcasts (
    entry_id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT '',
    entry_date TEXT,
    seeded INTEGER NOT NULL DEFAULT 0,
    broadcasted_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
] as const;

const OVERRIDES_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS changelog_overrides (
    entry_id TEXT PRIMARY KEY,
    deleted INTEGER NOT NULL DEFAULT 0,
    entry_json TEXT,
    updated_by INTEGER,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
] as const;

export interface SyncChangelogResult {
  seeded: number;
  broadcasted: number;
  recipients: number;
  cached: boolean;
}

export type ChangelogEntrySource = 'builtin' | 'edited' | 'custom';

export interface ChangelogOverrideMeta {
  source: ChangelogEntrySource;
  updatedAt: string | null;
}

export interface ResolvedChangelog {
  entries: ChangelogEntry[];
  deletedIds: string[];
  deletedBuiltins: ChangelogEntry[];
  metaById: Record<string, ChangelogOverrideMeta>;
}

interface OverrideRow {
  entry_id: string;
  deleted: number;
  entry_json: string | null;
  updated_at: string | null;
}

const syncedFingerprintByDb = new WeakMap<D1Database, string>();

function fingerprintOf(entries: readonly ChangelogEntry[]): string {
  return `${entries.length}:${entries.map((e) => e.id).join(',')}`;
}

export async function ensureChangelogBroadcastSchema(db: D1Database): Promise<void> {
  await ensureSchemaOnce(db, SCHEMA_KEY, SCHEMA_VERSION, SCHEMA_STATEMENTS);
}

export async function ensureChangelogOverridesSchema(db: D1Database): Promise<void> {
  await ensureSchemaOnce(db, OVERRIDES_SCHEMA_KEY, OVERRIDES_SCHEMA_VERSION, OVERRIDES_SCHEMA_STATEMENTS);
}

function sortChangelogEntries(entries: readonly ChangelogEntry[]): ChangelogEntry[] {
  const dated: { entry: ChangelogEntry; index: number }[] = [];
  const undated: ChangelogEntry[] = [];
  entries.forEach((entry, index) => {
    if (entry.date) dated.push({ entry, index });
    else undated.push(entry);
  });
  dated.sort((a, b) => {
    const ka = `${a.entry.date} ${a.entry.time ?? '00:00:00'}`;
    const kb = `${b.entry.date} ${b.entry.time ?? '00:00:00'}`;
    if (ka !== kb) return kb.localeCompare(ka);
    return a.index - b.index;
  });
  return [...dated.map((d) => d.entry), ...undated];
}

export const ADMIN_BUILTIN_CHANGELOG: readonly ChangelogEntry[] = [
  {
    id: 'maintenance-restore-account-check',
    date: '2026-10-16',
    time: '17:26:18',
    timeSource: 'record',
    kind: 'fix',
    areas: ['网站管理', '云端保存'],
    title: '恢复维护备份前先核对账号身份',
    items: [
      '管理员恢复维护备份前，会先核对备份中的账号与当前账号。',
      '备份缺少现有账号，或账号身份对应不一致时，会拒绝恢复，保护现有资料和私人制作。',
    ],
    visibility: 'admin',
  },
  {
    id: 'admin-page-addresses',
    date: '2026-10-08',
    time: '22:48:02',
    timeSource: 'record',
    kind: 'improvement',
    areas: ['网站'],
    title: '管理后台的每个分区也能直接打开',
    items: ['用户管理、审核、设置等分区各有独立地址，刷新不会总回到仪表盘。'],
    visibility: 'admin',
  },
];

export const ALL_BUILTIN_CHANGELOG: readonly ChangelogEntry[] = sortChangelogEntries([
  ...CHANGELOG,
  ...ADMIN_BUILTIN_CHANGELOG,
]);

export async function resolveEffectiveChangelog(
  db: D1Database,
  baseEntries: readonly ChangelogEntry[] = ALL_BUILTIN_CHANGELOG,
): Promise<ResolvedChangelog> {
  await ensureChangelogOverridesSchema(db);
  const res = await db
    .prepare('SELECT entry_id, deleted, entry_json, updated_at FROM changelog_overrides')
    .all<OverrideRow>();
  const rows = res.results ?? [];
  const overrideMap = new Map<string, OverrideRow>();
  for (const row of rows) {
    overrideMap.set(row.entry_id, row);
  }

  const builtinIds = new Set(baseEntries.map((e) => e.id));
  const entries: ChangelogEntry[] = [];
  const deletedIds: string[] = [];
  const deletedBuiltins: ChangelogEntry[] = [];
  const metaById: Record<string, ChangelogOverrideMeta> = {};

  for (const base of baseEntries) {
    const ov = overrideMap.get(base.id);
    if (ov && Number(ov.deleted) === 1) {
      deletedIds.push(base.id);
      deletedBuiltins.push(base);
      continue;
    }
    if (ov && ov.entry_json) {
      try {
        const parsed = JSON.parse(ov.entry_json) as unknown;
        if (isValidChangelogEntry(parsed) && parsed.id === base.id) {
          entries.push(parsed);
          metaById[base.id] = { source: 'edited', updatedAt: ov.updated_at ?? null };
          continue;
        }
      } catch {
        // 忽略损坏覆盖，回退内置条目
      }
    }
    entries.push(base);
    metaById[base.id] = { source: 'builtin', updatedAt: null };
  }

  for (const row of rows) {
    if (builtinIds.has(row.entry_id) || Number(row.deleted) === 1 || !row.entry_json) continue;
    try {
      const parsed = JSON.parse(row.entry_json) as unknown;
      if (isValidChangelogEntry(parsed) && parsed.id === row.entry_id) {
        entries.push(parsed);
        metaById[parsed.id] = { source: 'custom', updatedAt: row.updated_at ?? null };
      }
    } catch {
      // 忽略无效 JSON
    }
  }

  return {
    entries: sortChangelogEntries(entries),
    deletedIds,
    deletedBuiltins,
    metaById,
  };
}

/**
 * 将一批历史条目登记为基线（seeded=1），并写入 schema_meta 标记。
 * 全程放在同一个 D1 batch 事务中，保证并发冷启动幂等且原子。
 */
async function seedBaselineEntries(db: D1Database, entries: readonly ChangelogEntry[]): Promise<number> {
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < entries.length; i += SEED_CHUNK_SIZE) {
    const chunk = entries.slice(i, i + SEED_CHUNK_SIZE);
    const placeholders = chunk.map(() => '(?, ?, ?, ?, 1)').join(', ');
    const params: (string | null)[] = [];
    for (const entry of chunk) {
      params.push(entry.id, entry.title, entry.kind, entry.date ?? null);
    }
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO changelog_broadcasts (entry_id, title, kind, entry_date, seeded) VALUES ${placeholders}`,
        )
        .bind(...params),
    );
  }
  stmts.push(
    db
      .prepare(
        'INSERT INTO schema_meta (key, v) VALUES (?, 1) ON CONFLICT(key) DO UPDATE SET v = MAX(schema_meta.v, 1)',
      )
      .bind(SEEDED_META_KEY),
  );
  await db.batch(stmts);
  return entries.length;
}

async function broadcastEntryNotifications(db: D1Database, entry: ChangelogEntry, env?: Env): Promise<number> {
  await ensureChangelogBroadcastSchema(db);
  await ensureNotificationPrefsSchema(db);
  const adminOnly = isAdminOnlyChangelogEntry(entry);
  const adminOsuIds = adminOnly && env ? parseIdList(env.ADMIN_OSU_IDS).filter((id) => Number.isInteger(id)) : [];
  const recipientFilter = adminOnly
    ? adminOsuIds.length > 0
      ? `AND (u.role IN ('admin', 'superadmin') OR u.osu_id IN (${adminOsuIds.join(', ')}))`
      : "AND u.role IN ('admin', 'superadmin')"
    : '';
  const payload = JSON.stringify({
    changelogId: entry.id,
    title: entry.title,
    kind: entry.kind,
    date: entry.date,
    ...(adminOnly ? { visibility: 'admin' as const } : {}),
  });
  const results = await db.batch([
    db
      .prepare(
        `INSERT INTO notifications (user_id, type, payload)
         SELECT u.id, 'changelog', ?
         FROM users u
         INNER JOIN user_notification_prefs p ON p.user_id = u.id AND p.notify_updates = 1
         WHERE COALESCE(u.is_system_user, 0) = 0
           ${recipientFilter}
           AND NOT EXISTS (
             SELECT 1 FROM changelog_broadcasts b WHERE b.entry_id = ?
           )
           AND NOT EXISTS (
             SELECT 1 FROM notifications n
             WHERE n.user_id = u.id
               AND n.type = 'changelog'
               AND json_extract(n.payload, '$.changelogId') = ?
           )`,
      )
      .bind(payload, entry.id, entry.id),
    db
      .prepare(
        'INSERT OR IGNORE INTO changelog_broadcasts (entry_id, title, kind, entry_date, seeded) VALUES (?, ?, ?, ?, 0)',
      )
      .bind(entry.id, entry.title, entry.kind, entry.date ?? null),
  ]);
  return Number((results[0] as { meta?: { changes?: number } } | undefined)?.meta?.changes ?? 0);
}

async function runSync(db: D1Database, entries: readonly ChangelogEntry[], env?: Env): Promise<SyncChangelogResult> {
  await ensureChangelogBroadcastSchema(db);
  if (entries.length === 0) {
    return { seeded: 0, broadcasted: 0, recipients: 0, cached: false };
  }

  const knownRows = await db.prepare('SELECT entry_id FROM changelog_broadcasts').all<{ entry_id: string }>();
  const knownIds = new Set((knownRows.results ?? []).map((row) => row.entry_id));
  const seededVersion = await readSchemaVersion(db, SEEDED_META_KEY);

  // 首次初始化：表为空且从未完成过基线初始化 → 仅记录历史基线，避免老更新日志刷屏。
  if (knownIds.size === 0 && (seededVersion === null || seededVersion < 1)) {
    const seeded = await seedBaselineEntries(db, entries);
    return { seeded, broadcasted: 0, recipients: 0, cached: false };
  }

  // 若表已有记录但缺少 seeded 标记（例如由外部 SQL 迁移预先插入），补写标记即可。
  if (seededVersion === null || seededVersion < 1) {
    await db
      .prepare(
        'INSERT INTO schema_meta (key, v) VALUES (?, 1) ON CONFLICT(key) DO UPDATE SET v = MAX(schema_meta.v, 1)',
      )
      .bind(SEEDED_META_KEY)
      .run();
  }

  const newEntries = entries.filter((entry) => !knownIds.has(entry.id));
  if (newEntries.length === 0) {
    return { seeded: 0, broadcasted: 0, recipients: 0, cached: false };
  }

  // CHANGELOG 按最新在前排序；按从旧到新顺序逐条推送，使最新的条目 id 最大、排在通知最顶部。
  const ordered = [...newEntries].reverse();
  let broadcasted = 0;
  let recipients = 0;

  for (const entry of ordered) {
    const insertedNotifs = await broadcastEntryNotifications(db, entry, env);
    broadcasted += 1;
    recipients += insertedNotifs;
  }

  return { seeded: 0, broadcasted, recipients, cached: false };
}

/**
 * 同步当前 Worker 中的更新日志到全员通知。
 * 同一实例完成同步后，相同条目直接命中缓存。
 */
export async function syncChangelogNotifications(
  db: D1Database,
  entries: readonly ChangelogEntry[] = ALL_BUILTIN_CHANGELOG,
  env?: Env,
): Promise<SyncChangelogResult> {
  const fp = fingerprintOf(entries);
  if (syncedFingerprintByDb.get(db) === fp) {
    return { seeded: 0, broadcasted: 0, recipients: 0, cached: true };
  }

  const result = await runSync(db, entries, env);
  syncedFingerprintByDb.set(db, fp);
  return result;
}

/** GET /api/changelog — 返回当前网站最新更新日志列表（含 D1 覆盖与删除标记；仅管理员可见条目对非管理员隐藏）。 */
export async function apiChangelog(request: Request, env: Env): Promise<Response> {
  const [viewer, resolved] = await Promise.all([
    sessionUser(request, env),
    resolveEffectiveChangelog(env.DB),
  ]);
  const admin = isAdmin(env, viewer);
  const headers = {
    'Cache-Control': 'private, max-age=15, must-revalidate',
    Vary: 'Cookie',
  };
  if (admin) {
    return json(
      { changelog: resolved.entries, deletedIds: resolved.deletedIds },
      200,
      headers,
    );
  }
  const publicBuiltinIds = new Set(CHANGELOG.map((e) => e.id));
  const publicEntries = resolved.entries.filter((entry) => !isAdminOnlyChangelogEntry(entry));
  const deletedIds = resolved.deletedIds.filter((id) => publicBuiltinIds.has(id));
  return json(
    { changelog: publicEntries, deletedIds },
    200,
    headers,
  );
}

// ── 管理员后台更新日志 CRUD ────────────────────────────────────────────────────

function currentBeijingDateTime(): { date: string; time: string } {
  const now = new Date();
  const date = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(now);
  return { date, time };
}

function generateEntryId(date: string | null): string {
  const prefix = date ? date.replace(/-/g, '') : 'early';
  const bytes = new Uint8Array(3);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `cl-${prefix}-${hex}`;
}

async function readAdminJson(request: Request): Promise<Record<string, unknown>> {
  const bytes = await readBoundedBody(request, 64 * 1024, '请求内容过大');
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('请求格式无效');
  }
  return parsed as Record<string, unknown>;
}

function validateChangelogPayload(
  raw: Record<string, unknown>,
  fixedId: string,
): { entry: ChangelogEntry } | { error: string } {
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (title.length < 2 || title.length > 200) {
    return { error: '标题长度需在 2 至 200 个字符之间' };
  }

  const kind = raw.kind;
  if (kind !== 'feature' && kind !== 'improvement' && kind !== 'fix') {
    return { error: '更新类型必须为 feature / improvement / fix' };
  }

  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items = rawItems
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean);
  if (items.length === 0 || items.length > 30) {
    return { error: '至少需要 1 条更新内容，且最多 30 条' };
  }
  if (items.some((item) => item.length > 500)) {
    return { error: '单条更新内容不能超过 500 个字符' };
  }

  const rawAreas = Array.isArray(raw.areas) ? raw.areas : [];
  const areas = [...new Set(rawAreas.map((a) => (typeof a === 'string' ? a.trim() : '')).filter(Boolean))];
  if (areas.length === 0 || areas.length > 8) {
    return { error: '至少需要 1 个模块标签，且最多 8 个' };
  }
  if (areas.some((a) => a.length > 24)) {
    return { error: '单个模块标签不能超过 24 个字符' };
  }

  const nowBj = currentBeijingDateTime();
  let date: string | null;
  if (raw.date === null) {
    date = null;
  } else if (typeof raw.date === 'string' && raw.date.trim()) {
    date = raw.date.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return { error: '日期格式需为 YYYY-MM-DD' };
    }
  } else {
    date = nowBj.date;
  }

  let time: string | null;
  if (date === null || raw.time === null) {
    time = null;
  } else if (typeof raw.time === 'string' && raw.time.trim()) {
    time = raw.time.trim();
    if (!/^\d{2}:\d{2}(?::\d{2})?$/.test(time)) {
      return { error: '时间格式需为 HH:MM:SS' };
    }
    if (time.length === 5) time = `${time}:00`;
  } else {
    time = nowBj.time;
  }

  let timeSource: ChangelogEntry['timeSource'];
  if (date === null || time === null) {
    timeSource = 'unknown';
  } else if (raw.timeSource === 'release' || raw.timeSource === 'record' || raw.timeSource === 'unknown') {
    timeSource = raw.timeSource;
  } else {
    timeSource = 'record';
  }

  let visibility: ChangelogVisibility;
  if (raw.visibility !== undefined && raw.visibility !== 'public' && raw.visibility !== 'admin') {
    return { error: '可见范围必须为 public 或 admin' };
  }
  if (raw.visibility === 'admin' || areas.some((a) => ADMIN_CHANGELOG_AREA_RE.test(a))) {
    visibility = 'admin';
  } else {
    visibility = 'public';
  }

  const entry: ChangelogEntry = {
    id: fixedId,
    title,
    items,
    date,
    time,
    timeSource,
    kind: kind as ChangelogKind,
    areas,
    ...(visibility === 'admin' ? { visibility: 'admin' as const } : {}),
  };
  if (!isValidChangelogEntry(entry)) {
    return { error: '更新日志数据结构不合法' };
  }
  return { entry };
}

async function requireAdminActor(request: Request, env: Env) {
  const auth = await requireRole(request, env, 'admin');
  if ('res' in auth) return auth.res;
  const stErr = statusGuard(auth.user);
  if (stErr) return stErr;
  return auth.user;
}

export async function apiAdminChangelogList(request: Request, env: Env): Promise<Response> {
  const actor = await requireAdminActor(request, env);
  if (actor instanceof Response) return actor;
  const resolved = await resolveEffectiveChangelog(env.DB);
  return privateJson({
    entries: resolved.entries.map((entry) => ({
      ...entry,
      ...(resolved.metaById[entry.id] ?? { source: 'builtin' as const, updatedAt: null }),
    })),
    deletedBuiltins: resolved.deletedBuiltins,
  });
}

export async function apiAdminChangelogCreate(request: Request, env: Env): Promise<Response> {
  const actor = await requireAdminActor(request, env);
  if (actor instanceof Response) return actor;

  let body: Record<string, unknown>;
  try {
    body = await readAdminJson(request);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : '请求格式无效' }, 400);
  }

  const previewDate =
    body.date === null
      ? null
      : typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date.trim())
        ? body.date.trim()
        : currentBeijingDateTime().date;

  let entryId: string;
  if (typeof body.id === 'string' && body.id.trim()) {
    const normalized = normalizeChangelogEntryId(body.id);
    if (!normalized) return json({ error: '条目 ID 只能包含字母、数字与连字符' }, 422);
    entryId = normalized;
  } else {
    entryId = generateEntryId(previewDate);
  }

  await ensureChangelogOverridesSchema(env.DB);
  const isBuiltin = ALL_BUILTIN_CHANGELOG.some((e) => e.id === entryId);
  const existing = await env.DB
    .prepare('SELECT entry_id FROM changelog_overrides WHERE entry_id = ?')
    .bind(entryId)
    .first<{ entry_id: string }>();
  if (isBuiltin || existing) {
    return json({ error: '该条目 ID 已存在，请更换 ID 或直接编辑原条目' }, 409);
  }

  const validated = validateChangelogPayload(body, entryId);
  if ('error' in validated) return json({ error: validated.error }, 422);
  const { entry } = validated;

  await env.DB
    .prepare(
      `INSERT INTO changelog_overrides (entry_id, deleted, entry_json, updated_by, updated_at)
       VALUES (?, 0, ?, ?, datetime('now'))`,
    )
    .bind(entry.id, JSON.stringify(entry), actor.id)
    .run();

  if (body.notify === true) {
    await broadcastEntryNotifications(env.DB, entry, env);
  } else {
    await ensureChangelogBroadcastSchema(env.DB);
    await env.DB
      .prepare(
        'INSERT OR IGNORE INTO changelog_broadcasts (entry_id, title, kind, entry_date, seeded) VALUES (?, ?, ?, ?, 1)',
      )
      .bind(entry.id, entry.title, entry.kind, entry.date ?? null)
      .run();
  }

  await logAdminAction(env, actor, 'changelog_create', entry.id, entry.title);
  const row = await env.DB
    .prepare('SELECT updated_at FROM changelog_overrides WHERE entry_id = ?')
    .bind(entry.id)
    .first<{ updated_at: string | null }>();

  return json(
    { entry: { ...entry, source: 'custom' as const, updatedAt: row?.updated_at ?? null } },
    201,
  );
}

export async function apiAdminChangelogUpdate(
  request: Request,
  env: Env,
  rawId: string,
): Promise<Response> {
  const actor = await requireAdminActor(request, env);
  if (actor instanceof Response) return actor;

  const entryId = normalizeChangelogEntryId(rawId);
  if (!entryId) return json({ error: '无效的更新日志 ID' }, 422);

  await ensureChangelogOverridesSchema(env.DB);
  const isBuiltin = ALL_BUILTIN_CHANGELOG.some((e) => e.id === entryId);
  const existing = await env.DB
    .prepare('SELECT entry_id, deleted FROM changelog_overrides WHERE entry_id = ?')
    .bind(entryId)
    .first<{ entry_id: string; deleted: number }>();

  if (!isBuiltin && (!existing || Number(existing.deleted) === 1)) {
    return json({ error: '更新日志条目不存在' }, 404);
  }

  let body: Record<string, unknown>;
  try {
    body = await readAdminJson(request);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : '请求格式无效' }, 400);
  }

  const validated = validateChangelogPayload(body, entryId);
  if ('error' in validated) return json({ error: validated.error }, 422);
  const { entry } = validated;

  await env.DB
    .prepare(
      `INSERT INTO changelog_overrides (entry_id, deleted, entry_json, updated_by, updated_at)
       VALUES (?, 0, ?, ?, datetime('now'))
       ON CONFLICT(entry_id) DO UPDATE SET
         deleted = 0,
         entry_json = excluded.entry_json,
         updated_by = excluded.updated_by,
         updated_at = datetime('now')`,
    )
    .bind(entry.id, JSON.stringify(entry), actor.id)
    .run();

  await ensureChangelogBroadcastSchema(env.DB);
  await env.DB
    .prepare('UPDATE changelog_broadcasts SET title = ?, kind = ?, entry_date = ? WHERE entry_id = ?')
    .bind(entry.title, entry.kind, entry.date ?? null, entry.id)
    .run();

  if (isAdminOnlyChangelogEntry(entry)) {
    const adminOsuIds = parseIdList(env.ADMIN_OSU_IDS).filter((id) => Number.isInteger(id));
    const keepFilter =
      adminOsuIds.length > 0
        ? `COALESCE(role, 'user') NOT IN ('admin', 'superadmin') AND osu_id NOT IN (${adminOsuIds.join(', ')})`
        : "COALESCE(role, 'user') NOT IN ('admin', 'superadmin')";
    await env.DB
      .prepare(
        `DELETE FROM notifications
         WHERE type = 'changelog'
           AND json_extract(payload, '$.changelogId') = ?
           AND user_id IN (SELECT id FROM users WHERE ${keepFilter})`,
      )
      .bind(entry.id)
      .run();
  }

  await logAdminAction(env, actor, 'changelog_update', entry.id, entry.title);
  const row = await env.DB
    .prepare('SELECT updated_at FROM changelog_overrides WHERE entry_id = ?')
    .bind(entry.id)
    .first<{ updated_at: string | null }>();

  return json({
    entry: {
      ...entry,
      source: (isBuiltin ? 'edited' : 'custom') as ChangelogEntrySource,
      updatedAt: row?.updated_at ?? null,
    },
  });
}

export async function apiAdminChangelogDelete(
  request: Request,
  env: Env,
  rawId: string,
): Promise<Response> {
  const actor = await requireAdminActor(request, env);
  if (actor instanceof Response) return actor;

  const entryId = normalizeChangelogEntryId(rawId);
  if (!entryId) return json({ error: '无效的更新日志 ID' }, 422);

  await ensureChangelogOverridesSchema(env.DB);
  const builtin = ALL_BUILTIN_CHANGELOG.find((e) => e.id === entryId);
  const existing = await env.DB
    .prepare('SELECT entry_id, deleted, entry_json FROM changelog_overrides WHERE entry_id = ?')
    .bind(entryId)
    .first<{ entry_id: string; deleted: number; entry_json: string | null }>();

  if (!builtin && (!existing || Number(existing.deleted) === 1)) {
    return json({ error: '更新日志条目不存在' }, 404);
  }

  let targetTitle = builtin?.title ?? entryId;
  if (!builtin && existing?.entry_json) {
    try {
      const parsed = JSON.parse(existing.entry_json) as { title?: unknown };
      if (typeof parsed.title === 'string' && parsed.title.trim()) targetTitle = parsed.title.trim();
    } catch {
      // ignore
    }
  }

  const deleteNotifications = env.DB
    .prepare("DELETE FROM notifications WHERE type = 'changelog' AND json_extract(payload, '$.changelogId') = ?")
    .bind(entryId);
  if (builtin) {
    const hideBuiltin = env.DB
      .prepare(
        `INSERT INTO changelog_overrides (entry_id, deleted, entry_json, updated_by, updated_at)
         VALUES (?, 1, NULL, ?, datetime('now'))
         ON CONFLICT(entry_id) DO UPDATE SET
           deleted = 1,
           entry_json = NULL,
           updated_by = excluded.updated_by,
           updated_at = datetime('now')`,
      )
      .bind(entryId, actor.id);
    await env.DB.batch([hideBuiltin, deleteNotifications]);
  } else {
    await ensureChangelogBroadcastSchema(env.DB);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM changelog_overrides WHERE entry_id = ?').bind(entryId),
      env.DB.prepare('DELETE FROM changelog_broadcasts WHERE entry_id = ?').bind(entryId),
      deleteNotifications,
    ]);
  }

  await logAdminAction(env, actor, 'changelog_delete', entryId, targetTitle);
  return json({ ok: true, id: entryId, isBuiltin: Boolean(builtin) });
}

export async function apiAdminChangelogRestore(
  request: Request,
  env: Env,
  rawId: string,
): Promise<Response> {
  const actor = await requireAdminActor(request, env);
  if (actor instanceof Response) return actor;

  const entryId = normalizeChangelogEntryId(rawId);
  if (!entryId) return json({ error: '无效的更新日志 ID' }, 422);

  const builtin = ALL_BUILTIN_CHANGELOG.find((e) => e.id === entryId);
  if (!builtin) return json({ error: '仅内置更新日志支持恢复默认' }, 404);

  await ensureChangelogOverridesSchema(env.DB);
  await env.DB
    .prepare('DELETE FROM changelog_overrides WHERE entry_id = ?')
    .bind(entryId)
    .run();

  await logAdminAction(env, actor, 'changelog_restore', entryId, builtin.title);
  return json({
    entry: { ...builtin, source: 'builtin' as const, updatedAt: null },
  });
}
