/**
 * db.ts — server/db.mjs 的 Cloudflare D1 异步移植。
 *
 * 移植约定：
 *   - 导出函数同名、同语义，首个参数为 `db: D1Database`，全部返回 Promise。
 *   - node:sqlite 的 `.get()` → `db.prepare(sql).bind(...).first()`（空结果 → null）；
 *     `.all()` → `.all()` 后取 `.results`；`.run()` 的 `lastInsertRowid` → `meta.last_row_id`。
 *   - 原同步事务（BEGIN/COMMIT 包裹的循环写入）改为 `db.batch([...])`（D1 的原子批量）。
 *   - D1 绑定参数不允许 undefined —— 与原代码一致，一律用 `?? ''` / `?? null` 兜底。
 *
 * 故意不移植（理由见 cloud/DESIGN.md「不保留功能」一节）：
 *   - applyStagedRestore（本机文件换库恢复）、checkpointWal（WAL 概念不存在）、
 *     _closeForTests（vitest 专用）。
 *   - syncOfficialLibrary 改为接收「已解析的 audio.json + 扫描令牌」，
 *     由调用方从 R2 读取（原实现直接 fs 读 data/audio.json）。
 */

import { fileCountSql } from './fileCounts';
import { ensureSchemaOnce } from './schemaOnce';
import { SQL_SESSION_LOOKUP } from './hotQueries';
import { publicLibrarySql } from './publicLibraryPolicy';
import { normalizeBoardMapping } from './boardMapping';
import { STABLE_INDEX_PREFIX } from '../../src/lib/officialStable';
import { ensureFavoriteBeatmaps, favoriteBeatmapSnapshotStatement, favoriteBeatmapSourceStatement, type FavoriteBeatmapSource } from './favoriteBeatmaps';

// ── 底层小帮手：统一 prepare/bind/first/all/run 写法 ─────────────────────────

type SqlArg = string | number | null;

async function one<T = any>(db: D1Database, sql: string, args: SqlArg[] = []): Promise<T | null> {
  const stmt = db.prepare(sql);
  const row = await (args.length ? stmt.bind(...args) : stmt).first();
  return (row ?? null) as T | null;
}

async function all<T = any>(db: D1Database, sql: string, args: SqlArg[] = []): Promise<T[]> {
  const stmt = db.prepare(sql);
  const r = await (args.length ? stmt.bind(...args) : stmt).all();
  return (r.results ?? []) as T[];
}

async function run(db: D1Database, sql: string, args: SqlArg[] = []) {
  const stmt = db.prepare(sql);
  return args.length ? stmt.bind(...args).run() : stmt.run();
}

/** 供兄弟模块（search.ts 等）使用的原始查询逃生口，对应 db.mjs 的 queryAll/queryOne/runSql。 */
export const queryAll = all;
export const queryOne = one;
export const runSql = run;

const fail = (what: string) => (err: any) => {
  throw new Error(`${what}: ${err?.message ?? err}`);
};

// ── 常量（与 db.mjs 相同） ──────────────────────────────────────────────────

export const LASSE_OSU_ID = 896613;
export const USER_ROLES = ['user', 'admin', 'superadmin'];
export const USER_STATUSES = ['normal', 'warning', 'suspended', 'banned'];
const SESSION_TTL_DAYS = 30;

// ── users ────────────────────────────────────────────────────────────────────

export async function getUserByOsuId(db: D1Database, osuId: number) {
  try {
    return await one(db, 'SELECT * FROM users WHERE osu_id = ?', [osuId]);
  } catch (err) {
    fail('查询用户失败')(err);
  }
}

export async function getUserById(db: D1Database, id: number) {
  try {
    return await one(db, 'SELECT * FROM users WHERE id = ?', [id]);
  } catch (err) {
    fail('查询用户失败')(err);
  }
}

/** Insert or update (by osu_id) a user; returns the row. */
export async function upsertUser(db: D1Database, u: any) {
  try {
    await run(
      db,
      `INSERT INTO users (osu_id, username, avatar, profile_url, country, pp, accuracy, rank)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(osu_id) DO UPDATE SET
         username = excluded.username,
         avatar = excluded.avatar,
         profile_url = excluded.profile_url,
         country = excluded.country,
         pp = excluded.pp,
         accuracy = excluded.accuracy,
         rank = excluded.rank`,
      [
        u.osu_id,
        u.username ?? '',
        u.avatar ?? '',
        u.profile_url ?? '',
        u.country ?? '',
        u.pp ?? null,
        u.accuracy ?? null,
        u.rank ?? null,
      ],
    );
    return await getUserByOsuId(db, u.osu_id);
  } catch (err) {
    fail('写入用户失败')(err);
  }
}

export async function updateUserBio(db: D1Database, userId: number, bio: any) {
  try {
    await run(db, 'UPDATE users SET bio = ? WHERE id = ?', [String(bio ?? ''), userId]);
    return await getUserById(db, userId);
  } catch (err) {
    fail('更新个人介绍失败')(err);
  }
}

// ── sessions ─────────────────────────────────────────────────────────────────
// 2026-10-08 安全自检 M6：sessions.token 只存令牌的 SHA-256 摘要（cookie 里是原文）。
// cookie 原文只查对应摘要，旧版明文行不再作为登录凭据。

/** 会话令牌摘要（hex）。 */
export async function hashSessionToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class SessionSubjectUnavailable extends Error {}
export async function createSession(db: D1Database, userId: number): Promise<string> {
  try {
    const token = crypto.randomUUID();
    const result = await run(
      db,
      `INSERT INTO sessions (token, user_id, expires_at)
       SELECT ?, id, datetime('now', '+${SESSION_TTL_DAYS} days') FROM users WHERE id=? AND COALESCE(status,'normal')<>'banned'`,
      [await hashSessionToken(token), userId],
    );
    if (!result.meta.changes) throw new SessionSubjectUnavailable('账号无法登录');
    return token;
  } catch (err) {
    if (err instanceof SessionSubjectUnavailable) throw err;
    fail('创建会话失败')(err);
    throw err;
  }
}

/** Session + joined user; null when missing/expired. 过期会话顺手删除（保持原语义）。 */
export async function getSessionSubjectForStatus(db: D1Database, token: string | null | undefined) {
  if (!token) return null;
  try {
    const hashed = await hashSessionToken(token);
    const row = await one(db, SQL_SESSION_LOOKUP, [hashed]);
    if (!row) return null;
    const exp = (row as any).expires_at;
    if (exp && new Date(exp + 'Z').getTime() < Date.now()) {
      await run(db, 'DELETE FROM sessions WHERE token = ?', [hashed]);
      return null;
    }
    return row;
  } catch (err) {
    fail('查询会话失败')(err);
  }
}

export async function getSessionUser(db: D1Database, token: string | null | undefined) {
  const subject = await getSessionSubjectForStatus(db, token);
  return subject?.status === 'banned' ? null : subject;
}

export async function deleteSession(db: D1Database, token: string) {
  try {
    const sessionHash = await hashSessionToken(token);
    const row = await one<{ user_id: number }>(db, 'DELETE FROM sessions WHERE token = ? RETURNING user_id', [sessionHash]);
    return row ? { userId: row.user_id, sessionHash } : null;
  } catch (err) {
    fail('删除会话失败')(err);
  }
}

// ── Phase I1: roles / status / admin audit ───────────────────────────────────

/**
 * Login-time role seeding: osu_id ∈ superAdminOsuIds → role='superadmin'.
 * Upgrade-only — a config removal NEVER downgrades an existing superadmin.
 * （原实现从 config 读列表；云端由调用方传入，见 worker.ts 的 env.ADMIN_OSU_IDS）
 */
export async function promoteSuperAdminIfConfigured(
  db: D1Database,
  user: any,
  superAdminOsuIds: number[],
) {
  try {
    if (!user || user.role === 'superadmin') return user;
    if (!superAdminOsuIds.includes(user.osu_id)) return user;
    await run(db, `UPDATE users SET role = 'superadmin' WHERE id = ?`, [user.id]);
    return await getUserById(db, user.id);
  } catch (err) {
    fail('同步管理员角色失败')(err);
  }
}

/** Set a user's role (validation of actor rules lives in admin 路由). */
export async function setUserRole(db: D1Database, userId: number, role: string) {
  try {
    await run(db, 'UPDATE users SET role = ? WHERE id = ?', [role, userId]);
    return await getUserById(db, userId);
  } catch (err) {
    fail('修改用户角色失败')(err);
  }
}

/** Set a user's status + reason/operator/time. */
export async function setUserStatus(
  db: D1Database,
  userId: number,
  status: string,
  reason: any,
  byId: number | null,
) {
  try {
    const update = db.prepare(`UPDATE users SET status = ?, status_reason = ?, status_by = ?, status_at = datetime('now')
       WHERE id = ?`).bind(status, String(reason ?? ''), byId ?? null, userId);
    if (status === 'banned') await db.batch([update, db.prepare('DELETE FROM sessions WHERE user_id=?').bind(userId)]);
    else await update.run();
    return await getUserById(db, userId);
  } catch (err) {
    fail('修改用户状态失败')(err);
  }
}

/** Invalidate every session of a user (used when banning). */
export async function deleteUserSessions(db: D1Database, userId: number) {
  try {
    await run(db, 'DELETE FROM sessions WHERE user_id = ?', [userId]);
  } catch (err) {
    fail('清理用户会话失败')(err);
  }
}

/** Append-only security audit row (spec §83). */
export async function insertAdminAction(
  db: D1Database,
  { actor_id, actor_name, action, target = '', detail = '' }: any,
) {
  try {
    await run(
      db,
      `INSERT INTO admin_actions (actor_id, actor_name, action, target, detail)
       VALUES (?, ?, ?, ?, ?)`,
      [actor_id ?? null, String(actor_name ?? ''), action, String(target), String(detail)],
    );
  } catch (err) {
    fail('写入管理日志失败')(err);
  }
}

/** Newest first. */
export async function listAdminActions(db: D1Database, limit = 200) {
  try {
    return await all(db, 'SELECT * FROM admin_actions ORDER BY id DESC LIMIT ?', [
      Math.min(Math.max(1, limit), 1000),
    ]);
  } catch (err) {
    fail('查询管理日志失败')(err);
  }
}

// ── libraries ────────────────────────────────────────────────────────────────

// A community ID also names durable favorites and R2 keys. Keep the allocation
// high-water mark outside metadata backups, even when the last library is removed.
export const LIBRARY_ID_SCHEMA = [
    'CREATE TABLE IF NOT EXISTS library_id_counter(singleton INTEGER PRIMARY KEY CHECK(singleton=1), highest INTEGER NOT NULL)',
    `INSERT OR IGNORE INTO library_id_counter(singleton,highest)
     SELECT 1,MAX(0,COALESCE((SELECT MAX(id) FROM libraries),0),
       COALESCE((SELECT MAX(library_id) FROM library_stats),0),
       COALESCE((SELECT MAX(library_id) FROM file_stats),0),
       COALESCE((SELECT MAX(CAST(target_id AS INTEGER)) FROM favorites
                 WHERE target_type IN ('library','file') AND CAST(target_id AS INTEGER) BETWEEN 1 AND 9007199254740990),0))
     WHERE NOT EXISTS (SELECT 1 FROM library_id_counter WHERE singleton=1)`,
    `CREATE TRIGGER IF NOT EXISTS track_library_id AFTER INSERT ON libraries BEGIN
       UPDATE library_id_counter SET highest=NEW.id WHERE singleton=1 AND highest<NEW.id;
     END`,
    `CREATE TABLE IF NOT EXISTS library_creation_receipts(
       upload_id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL, library_id INTEGER NOT NULL UNIQUE, request_hash TEXT NOT NULL)`,
] as const;
export function ensureLibraryIds(db: D1Database) {
  return ensureSchemaOnce(db, 'library-identities', 1, LIBRARY_ID_SCHEMA);
}

export async function insertLibrary(
  db: D1Database,
  {
    owner_id,
    library_name,
    visibility = 'public',
    tags = '',
    source_type = 'original',
    original_creator = '',
    original_creator_id = null,
    source_url = '',
    license_info = '',
    verification_status = 'verified',
    version = '1.0',
    initializing = 0,
    maxLibraries,
  }: any,
): Promise<number> {
  try {
    const params = [
      owner_id,
      library_name,
      visibility,
      tags,
      source_type,
      original_creator,
      original_creator_id,
      source_url,
      license_info,
      verification_status,
      version,
      initializing,
    ];
    await ensureLibraryIds(db);
    const r = await one<{id:number}>(
      db,
      `INSERT INTO libraries (id, owner_id, library_name, visibility, tags,
         source_type, original_creator, original_creator_id, source_url,
         license_info, verification_status, version, initializing)
       SELECT highest+1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       FROM library_id_counter WHERE singleton=1 AND highest<9007199254740991
       ${maxLibraries == null ? '' : 'AND (SELECT COUNT(*) FROM libraries WHERE owner_id = ? AND is_system = 0) < ?'}
       RETURNING id`,
      maxLibraries == null ? params : [...params, owner_id, maxLibraries],
    );
    // D1 changes 可包含触发器更新，条件插入未命中时 last_row_id 仍可能是旧值。
    if (!r) {
      throw Object.assign(new Error('音效库数量已达上限，请删除不用的音效库后再新建'), { status: 422 });
    }
    // Phase H1: keep the library_tags table in sync with the tags text
    await syncLibraryTags(db, r.id, tags);
    return r.id;
  } catch (err) {
    // 配额冲突自带 422，保留给路由层；其它 SQL 失败仍包成创建失败。
    if ((err as { status?: number })?.status) throw err;
    fail('创建音效库失败')(err);
    throw err;
  }
}

/** Phase G4: owner/admin edit of name / tags / visibility. Returns the row. */
export async function updateLibraryMeta(db: D1Database, id: number, { name, tags, visibility }: any) {
  try {
    const lib = await getLibrary(db, id);
    if (!lib) return null;
    const mergedTags = tags ?? (lib as any).tags;
    await run(db, 'UPDATE libraries SET library_name = ?, tags = ?, visibility = ? WHERE id = ?', [
      name ?? (lib as any).library_name,
      mergedTags,
      visibility ?? (lib as any).visibility,
      id,
    ]);
    // Phase H1: re-sync the tags table whenever the text was (re)set
    if (tags !== undefined && tags !== null) await syncLibraryTags(db, id, mergedTags);
    return await getLibrary(db, id);
  } catch (err) {
    fail('更新音效库失败')(err);
  }
}

/** Phase G: set the current version string of a library. */
export async function setLibraryVersion(db: D1Database, id: number, version: string) {
  try {
    await run(db, 'UPDATE libraries SET version = ? WHERE id = ?', [version, id]);
  } catch (err) {
    fail('更新音效库版本失败')(err);
  }
}

// ── Phase G: library_versions ────────────────────────────────────────────────

export async function insertVersion(
  db: D1Database,
  { library_id, version, notes = '', file_changes = '[]' }: any,
): Promise<number> {
  try {
    const r = await run(
      db,
      `INSERT INTO library_versions (library_id, version, notes, file_changes)
       VALUES (?, ?, ?, ?)`,
      [
        library_id,
        version,
        notes,
        typeof file_changes === 'string' ? file_changes : JSON.stringify(file_changes),
      ],
    );
    return Number(r.meta.last_row_id);
  } catch (err) {
    fail('写入版本记录失败')(err);
    throw err;
  }
}

/**
 * Versions of a library, newest first. `file_count` derived from the stored
 * payload: full-listing snapshots (array) → length; diff summaries → `total`.
 */
export async function listVersions(db: D1Database, libraryId: number) {
  try {
    const rows = await all(
      db,
      `SELECT * FROM library_versions WHERE library_id = ?
       ORDER BY created_at DESC, id DESC LIMIT 100`,
      [libraryId],
    );
    return rows.map((r: any) => {
      let parsed: any = null;
      try {
        parsed = JSON.parse(r.file_changes ?? '[]');
      } catch {
        /* keep null */
      }
      const fileCount = Array.isArray(parsed)
        ? parsed.length
        : parsed && Number.isFinite(parsed.total)
          ? parsed.total
          : null;
      return { ...r, file_changes: parsed, file_count: fileCount };
    });
  } catch (err) {
    fail('查询版本记录失败')(err);
  }
}

export async function getLibraryVersion(db: D1Database, libraryId: number, version: string) {
  try {
    return await one(
      db,
      'SELECT * FROM library_versions WHERE library_id = ? AND version = ?',
      [libraryId, version],
    );
  } catch (err) {
    fail('查询版本记录失败')(err);
  }
}

export async function getLibrary(db: D1Database, id: number) {
  try {
    return await one(db, 'SELECT * FROM libraries WHERE id = ?', [id]);
  } catch (err) {
    fail('查询音效库失败')(err);
  }
}

// Phase H1: favorite_count / avg_rating / rating_count / downloads serialized
// onto every library row (favorites target library rows by CAST(id AS TEXT)).
/** 库列表 SELECT（文件数表达式随缓存表就绪与否切换，见 fileCounts.fileCountSql）。 */
export const libSelect = () => `
  SELECT l.*, u.username AS owner_username, u.avatar AS owner_avatar, u.osu_id AS owner_osu_id,
         ${fileCountSql()} AS file_count,
         (SELECT COUNT(*) FROM favorites fv
           WHERE fv.target_type = 'library' AND fv.target_id = CAST(l.id AS TEXT)) AS favorite_count,
         (SELECT AVG(rt.score) FROM ratings rt WHERE rt.library_id = l.id) AS avg_rating,
         (SELECT COUNT(*) FROM ratings rt2 WHERE rt2.library_id = l.id) AS rating_count,
         COALESCE((SELECT ls.downloads FROM library_stats ls WHERE ls.library_id = l.id), 0) AS downloads
  FROM libraries l JOIN users u ON u.id = l.owner_id`;

/**
 * listLibraries({ query, ownerId, publicOnly, viewerId })
 * query matches library_name OR owner username OR tags (LIKE, case-insens).
 *
 * Phase G visibility (§45–49): a public listing shows only
 *   visibility='public' AND (is_system=1 OR verification_status IN ('verified','approved'))
 * — pending/rejected reuploads are hidden from others; owners still see their
 * own via publicOnly=false (mine). The official (is_system) library is always
 * visible.
 */
interface LibraryFilters {
  query?: string;
  ownerId?: number | null;
  publicOnly?: boolean;
  viewerId?: number | null;
}

function libraryFilter({ query = '', ownerId, publicOnly = true, viewerId }: LibraryFilters) {
  const where: string[] = [];
  const args: SqlArg[] = [];
  if (publicOnly) {
    where.push(`l.visibility = 'public'`);
    where.push(`(l.is_system = 1 OR l.verification_status IN ('verified','approved'))`);
    // Phase I2: admin-hidden libraries are excluded publicly; the owner
    // still sees their own (admins use the admin endpoints, not this one)
    where.push(`(l.status IS NULL OR l.status != 'hidden' OR l.owner_id = ?)`);
    args.push(viewerId ?? -1);
  }
  if (ownerId != null) {
    where.push('l.owner_id = ?');
    args.push(ownerId);
  }
  const q = query.trim().toLowerCase();
  if (q) {
    where.push(
      `(instr(lower(l.library_name), ?) > 0 OR instr(lower(u.username), ?) > 0 OR instr(lower(l.tags), ?) > 0)`,
    );
    args.push(q, q, q);
  }
  return { clause: where.length ? ' WHERE ' + where.join(' AND ') : '', args };
}

export async function countLibraries(db: D1Database, opts: LibraryFilters = {}): Promise<number> {
  const { clause, args } = libraryFilter(opts);
  const row = await one(db, 'SELECT COUNT(*) AS total FROM libraries l JOIN users u ON u.id = l.owner_id' + clause, args);
  return row!.total;
}

export async function listLibraries(db: D1Database, opts: LibraryFilters = {}) {
  try {
    const { clause, args } = libraryFilter(opts);
    const sql = `${libSelect()}${clause} ORDER BY l.is_system DESC, l.created_at DESC, l.id DESC LIMIT 1000`;
    return await all(db, sql, args);
  } catch (err) {
    fail('列出音效库失败')(err);
  }
}

export async function filesOfLibrary(db: D1Database, libraryId: number) {
  try {
    return await all(db, 'SELECT * FROM library_files WHERE library_id = ? ORDER BY path', [
      libraryId,
    ]);
  } catch (err) {
    fail('查询音效库文件失败')(err);
  }
}

/** Delete all file rows of a library (used by version bump/restore re-sync). */
export async function deleteFilesOfLibrary(db: D1Database, libraryId: number) {
  try {
    await run(db, 'DELETE FROM library_files WHERE library_id = ?', [libraryId]);
  } catch (err) {
    fail('清空文件清单失败')(err);
  }
}

/** Phase H1: set one file's duration (post-upload metadata backfill). */
export async function updateFileDuration(
  db: D1Database,
  libraryId: number,
  filePath: string,
  duration: number | null,
) {
  try {
    await run(db, 'UPDATE library_files SET duration = ? WHERE library_id = ? AND path = ?', [
      duration,
      libraryId,
      filePath,
    ]);
  } catch (err) {
    fail('更新音频时长失败')(err);
  }
}

export function insertFileStatement(db: D1Database, libraryId: number, row: {
  filename: string; path: string; category?: string; format?: string; size?: number; duration?: number | null;
}) {
  return db.prepare(
    `INSERT INTO library_files (library_id, filename, path, category, format, size, duration)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    libraryId, row.filename, row.path, row.category ?? '', row.format ?? '', row.size ?? 0,
    Number.isFinite(row.duration) ? row.duration : null,
  );
}

/**
 * Bulk insert files in a single batch（原实现为 BEGIN/COMMIT 事务；D1 用 batch 保证原子）。
 * rows: {filename, path, category, format, size, duration?}
 */
export async function insertFiles(db: D1Database, libraryId: number, rows: any[]) {
  try {
    const stmts = rows.map((r) => insertFileStatement(db, libraryId, r));
    if (stmts.length) await db.batch(stmts);
  } catch (err) {
    fail('写入文件清单失败')(err);
  }
}

/**
 * Delete a library row + 全部声明了 ON DELETE CASCADE 的子表行。
 *
 * 原实现依赖 `PRAGMA foreign_keys = ON` 的级联；D1 不支持该 PRAGMA，
 * 且不同环境的 FK 强制行为不一致，这里改为显式批量删除，效果与原库一致：
 * 级联集合 = library_files / library_versions / ratings / comments /
 * library_tags / file_tags（schema 中声明 REFERENCES libraries(id) 的表）。
 * file_stats / library_stats 原本就无外键不级联（原实现的既有行为，保留）。
 */
export async function deleteLibrary(db: D1Database, id: number, cleanupToken: string) {
  try {
    await ensureLibraryIds(db);
    const guard=' AND EXISTS(SELECT 1 FROM library_cleanup_leases j JOIN libraries l ON l.id=j.library_id WHERE j.library_id=? AND token=? AND expires_at>? AND l.initializing=2)';
    const bindings=[id,id,cleanupToken,Date.now()];
    const sql=['DELETE FROM library_revision_files WHERE revision_id IN (SELECT id FROM library_revisions WHERE library_id=?)',
      ...['library_revisions','library_files','library_versions','ratings','comments','library_tags','file_tags','library_creation_receipts'].map(t=>'DELETE FROM '+t+' WHERE library_id=?'),
      'DELETE FROM libraries WHERE id=?'];
    const results=await db.batch(sql.map(q=>db.prepare(q+guard).bind(...bindings)));
    if(!results[results.length-1].meta.changes) throw new Error('音效库清理所有权已变化');
  } catch (err) {
    fail('删除音效库失败')(err);
  }
}

// ── beatmap recommendations (Phase D) ────────────────────────────────────────

/** 推荐语最长字数（按字符计，2026-10-12）。 */
export const REC_COMMENT_MAX = 200;

const recCommentReady = new WeakSet<D1Database>();
/**
 * 推荐语列（2026-10-12）：运行时幂等补列（本机令牌没有远端迁移权限；迁移目录不写 ALTER，
 * 免得运行时已补列后重复执行失败）。并发实例同时 ALTER 时，以列是否已存在为准。同一实例只查一次。
 */
export async function ensureRecommendationComment(db: D1Database): Promise<void> {
  if (recCommentReady.has(db)) return;
  const has = async () =>
    (await db.prepare('PRAGMA table_info(beatmap_recommendations)').all<{ name: string }>()).results.some((c) => c.name === 'comment');
  if (!(await has())) {
    try {
      await db.prepare('ALTER TABLE beatmap_recommendations ADD COLUMN comment TEXT').run();
    } catch (err) {
      if (!(await has())) throw err;
    }
  }
  recCommentReady.add(db);
}

/** 推荐语规范化：去首尾空白、统一换行；空 → null；超长 / 非字符串 → 抛 422。 */
export function normalizeRecommendationComment(raw: unknown): string | null {
  if (raw == null) return null;
  if (typeof raw !== 'string') throw Object.assign(new Error('推荐语格式不正确'), { status: 422 });
  const v = raw.replace(/\r\n?/g, '\n').trim();
  if (!v) return null;
  if ([...v].length > REC_COMMENT_MAX) {
    throw Object.assign(new Error(`推荐语最多 ${REC_COMMENT_MAX} 字`), { status: 422 });
  }
  return v;
}

export async function updateRecommendationComment(db: D1Database, id: number, comment: string | null) {
  try {
    await run(db, 'UPDATE beatmap_recommendations SET comment = ? WHERE id = ?', [comment, id]);
  } catch (err) {
    fail('更新推荐语失败')(err);
  }
}

/** Same user + same beatmapset → existing row (dedupe). */
export async function findRecommendation(db: D1Database, userId: number, beatmapsetId: number) {
  try {
    return await one(
      db,
      'SELECT * FROM beatmap_recommendations WHERE user_id = ? AND beatmapset_id = ?',
      [userId, beatmapsetId],
    );
  } catch (err) {
    fail('查询推荐失败')(err);
  }
}

export async function insertRecommendation(db: D1Database, r: any): Promise<number> {
  try {
    const res = await run(
      db,
      `INSERT INTO beatmap_recommendations
       (user_id, beatmapset_id, beatmap_id, title, artist, mapper, difficulty,
        background, preview_url, bpm, stars, osu_url, comment)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        r.user_id,
        r.beatmapset_id,
        r.beatmap_id ?? null,
        r.title ?? null,
        r.artist ?? null,
        r.mapper ?? null,
        r.difficulty ?? null,
        r.background ?? null,
        r.preview_url ?? null,
        r.bpm ?? null,
        r.stars ?? null,
        r.osu_url,
        r.comment ?? null,
      ],
    );
    return Number(res.meta.last_row_id);
  } catch (err) {
    fail('写入推荐失败')(err);
    throw err;
  }
}

export const REC_SELECT = `SELECT r.*, u.username AS owner_username, u.avatar AS owner_avatar, u.osu_id AS owner_osu_id,
  m.tags,m.genre,m.genre_id,m.language,m.language_id,m.updated_at AS metadata_updated_at,m.official_metadata_complete
  FROM beatmap_recommendations r JOIN users u ON u.id = r.user_id
  LEFT JOIN osu_beatmap_metadata m ON m.beatmapset_id=r.beatmapset_id`;
const REC_SELECT_WITHOUT_METADATA = `SELECT r.*, u.username AS owner_username, u.avatar AS owner_avatar, u.osu_id AS owner_osu_id
  FROM beatmap_recommendations r JOIN users u ON u.id = r.user_id`;

// Optional metadata is initialized by search, official writes and cron. Public
// recommendation reads must remain independent of schema initialization.
/** Newest first; optional user filter. */
export async function countRecommendations(db: D1Database, userId?: number | null): Promise<number> {
  const sql = 'SELECT COUNT(*) AS total FROM beatmap_recommendations';
  const row = userId == null ? await one(db, sql) : await one(db, sql + ' WHERE user_id = ?', [userId]);
  return row!.total;
}

export async function listRecommendations(
  db: D1Database,
  { userId = null }: { userId?: number | null } = {},
) {
  try {
    const suffix = (userId != null ? ' WHERE r.user_id = ?' : '') +
      ' ORDER BY r.created_at DESC, r.id DESC LIMIT 500';
    const args = userId != null ? [userId] : [];
    try { return await all(db, REC_SELECT + suffix, args); }
    catch { return await all(db, REC_SELECT_WITHOUT_METADATA + suffix, args); }
  } catch (err) {
    fail('列出推荐失败')(err);
  }
}

export async function getRecommendation(db: D1Database, id: number) {
  try {
    try { return await one(db, REC_SELECT + ' WHERE r.id = ?', [id]); }
    catch { return await one(db, REC_SELECT_WITHOUT_METADATA + ' WHERE r.id = ?', [id]); }
  } catch (err) {
    fail('查询推荐失败')(err);
  }
}

export async function deleteRecommendation(db: D1Database, id: number) {
  try {
    await ensureFavoriteBeatmaps(db);
    // 包含升级前已有但尚未打开收藏页的收藏；快照与删除原推荐在同一事务。
    await db.batch([
      favoriteBeatmapSnapshotStatement(db, '1 = 1', [], id),
      db.prepare('DELETE FROM beatmap_recommendations WHERE id = ?').bind(id),
    ]);
  } catch (err) {
    fail('删除推荐失败')(err);
  }
}

// ── Phase H1: favorites ──────────────────────────────────────────────────────

/** File favorites address rows as `<libraryId>:<path>`. */
export function fileFavoriteId(libraryId: number, filePath: string) {
  return `${libraryId}:${filePath}`;
}

/** Toggle a favorite; returns { favorited, count } (count = total for target). */
export async function toggleFavorite(
  db: D1Database,
  userId: number,
  targetType: string,
  targetId: string,
  recommendationId?: number,
  equivalentFileTargetId?: string,
  sourceRecommendation?: FavoriteBeatmapSource,
) {
  try {
    if (targetType === 'beatmap') await ensureFavoriteBeatmaps(db);
    const existing = await one(
      db,
      'SELECT id FROM favorites WHERE user_id = ? AND target_type = ? AND target_id IN (?, ?)',
      [userId, targetType, targetId, equivalentFileTargetId ?? targetId],
    );
    let favorited: boolean;
    if (existing) {
      const remove = db.prepare('DELETE FROM favorites WHERE id = ?').bind((existing as any).id);
      if (targetType === 'beatmap') {
        await db.batch([
          db.prepare('DELETE FROM favorite_beatmap_snapshots WHERE favorite_id = ?').bind((existing as any).id),
          remove,
        ]);
      } else if (targetType === 'file' && equivalentFileTargetId) {
        // 同一个官方音效的旧裸路径与新路径只能保留一份；取消一次原子删除两种身份。
        await run(db, 'DELETE FROM favorites WHERE user_id = ? AND target_type = ? AND target_id IN (?, ?)', [userId, targetType, targetId, equivalentFileTargetId]);
      } else await remove.run();
      favorited = false;
    } else {
      const add = db.prepare('INSERT INTO favorites (user_id, target_type, target_id) VALUES (?, ?, ?)')
        .bind(userId, targetType, targetId);
      if (targetType === 'beatmap') {
        await db.batch([add, sourceRecommendation
          ? favoriteBeatmapSourceStatement(db, userId, targetId, sourceRecommendation)
          : favoriteBeatmapSnapshotStatement(db, 'f.user_id = ? AND f.target_id = ?', [userId, targetId], recommendationId)]);
      } else await add.run();
      favorited = true;
    }
    const count = targetType === 'file' && equivalentFileTargetId
      ? (await one<{ c: number }>(db, 'SELECT COUNT(DISTINCT user_id) AS c FROM favorites WHERE target_type = ? AND target_id IN (?, ?)', [targetType, targetId, equivalentFileTargetId]))!.c
      : await favoriteCount(db, targetType, targetId);
    return { favorited, count };
  } catch (err) {
    fail('切换收藏失败')(err);
  }
}

export async function favoriteCount(db: D1Database, targetType: string, targetId: string) {
  try {
    const r = await one<{ c: number }>(
      db,
      'SELECT COUNT(*) AS c FROM favorites WHERE target_type = ? AND target_id = ?',
      [targetType, targetId],
    );
    return r!.c;
  } catch (err) {
    fail('统计收藏数失败')(err);
  }
}

// Keys, counts and pages must fold the same official aliases and preserve textual library IDs.
export const favoriteTargetSql = `CASE
  WHEN target_type = 'file' AND sep > 1 AND sep < length(target_id)
    AND substr(target_id, sep + 1, length(?)) <> ?
    AND substr(target_id, sep + 1, length(?)) <> ?
    AND EXISTS (
      SELECT 1 FROM libraries l
      WHERE substr(target_id, 1, sep - 1) NOT GLOB '*[^0-9]*'
        AND l.id = CAST(substr(target_id, 1, sep - 1) AS INTEGER) AND l.is_system = 1
    )
  THEN substr(target_id, 1, sep) || ? || substr(target_id, sep + 1)
  ELSE target_id END`;
export const favoriteTargetArgs = [STABLE_INDEX_PREFIX, STABLE_INDEX_PREFIX, '__extra__/', '__extra__/', STABLE_INDEX_PREFIX] as const;

/** Rows newest first; optional target_type filter. */
export async function listFavorites(db: D1Database, userId: number, type: string | null = null, limit = 500, offset = 0) {
  try {
    if (type === 'file') {
      // Keep the newest original row so exact legacy storage paths still resolve.
      return await all(db, `
        SELECT id, user_id, target_type, target_id, created_at FROM (
          SELECT *, ROW_NUMBER() OVER (
            PARTITION BY ${favoriteTargetSql} ORDER BY created_at DESC, id DESC
          ) AS rn
          FROM (
            SELECT *, instr(target_id, ':') AS sep FROM favorites
            WHERE user_id = ? AND target_type = 'file'
          )
        ) WHERE rn = 1 ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
        [...favoriteTargetArgs, userId, limit, offset]);
    }
    const sql =
      'SELECT * FROM favorites WHERE user_id = ?' +
      (type ? ' AND target_type = ?' : '') +
      ' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?';
    return type ? await all(db, sql, [userId, type, limit, offset]) : await all(db, sql, [userId, limit, offset]);
  } catch (err) {
    fail('列出收藏失败')(err);
  }
}

/** user_ids who favorited a library (for version-bump notifications). */
export async function libraryFavoriterIds(db: D1Database, libraryId: number) {
  try {
    const rows = await all(
      db,
      `SELECT user_id FROM favorites WHERE target_type = 'library' AND target_id = ?`,
      [String(libraryId)],
    );
    return rows.map((r: any) => r.user_id);
  } catch (err) {
    fail('查询收藏者失败')(err);
  }
}

// ── Phase H1: ratings ────────────────────────────────────────────────────────

/** Insert or update a 1–5 rating; returns the library's fresh { avg, count }. */
export async function upsertRating(
  db: D1Database,
  userId: number,
  libraryId: number,
  score: number,
) {
  try {
    await run(
      db,
      `INSERT INTO ratings (user_id, library_id, score) VALUES (?, ?, ?)
       ON CONFLICT(user_id, library_id) DO UPDATE SET score = excluded.score`,
      [userId, libraryId, score],
    );
    return await libraryRating(db, libraryId);
  } catch (err) {
    fail('写入评分失败')(err);
  }
}

export async function libraryRating(db: D1Database, libraryId: number) {
  try {
    const r = (await one(
      db,
      'SELECT AVG(score) AS avg, COUNT(*) AS count FROM ratings WHERE library_id = ?',
      [libraryId],
    )) as any;
    return { avg: r.avg ?? null, count: r.count };
  } catch (err) {
    fail('查询评分失败')(err);
  }
}

// ── Phase H1: comments ───────────────────────────────────────────────────────

export async function insertComment(
  db: D1Database,
  { user_id, library_id, parent_id = null, content }: any,
) {
  try {
    const r = await run(
      db,
      `INSERT INTO comments (user_id, library_id, parent_id, content)
       VALUES (?, ?, ?, ?)`,
      [user_id, library_id, parent_id, content],
    );
    return await getComment(db, Number(r.meta.last_row_id));
  } catch (err) {
    fail('发表评论失败')(err);
  }
}

export async function getComment(db: D1Database, id: number) {
  try {
    return await one(db, 'SELECT * FROM comments WHERE id = ?', [id]);
  } catch (err) {
    fail('查询评论失败')(err);
  }
}

/** Visible comments of a library, oldest first, joined with author info. */
export async function listComments(db: D1Database, libraryId: number) {
  try {
    return await all(
      db,
      `SELECT * FROM (
         SELECT c.*, u.username, u.avatar, u.osu_id
         FROM comments c JOIN users u ON u.id = c.user_id
         WHERE c.library_id = ? AND c.status = 'visible'
         ORDER BY c.created_at DESC, c.id DESC LIMIT 1000
       ) ORDER BY created_at ASC, id ASC`,
      [libraryId],
    );
  } catch (err) {
    fail('列出评论失败')(err);
  }
}

/** Hard delete (replies keep the dangling parent_id — rendered top-level). */
export async function deleteComment(db: D1Database, id: number) {
  try {
    await run(db, 'DELETE FROM comments WHERE id = ?', [id]);
  } catch (err) {
    fail('删除评论失败')(err);
  }
}

// ── Phase H1: follows ────────────────────────────────────────────────────────

/** Toggle follow; returns { following, followerCount } of the followee. */
export async function toggleFollow(db: D1Database, followerId: number, followeeId: number) {
  try {
    const existing = await one(
      db,
      'SELECT id FROM follows WHERE follower_id = ? AND followee_id = ?',
      [followerId, followeeId],
    );
    let following: boolean;
    if (existing) {
      await run(db, 'DELETE FROM follows WHERE id = ?', [(existing as any).id]);
      following = false;
    } else {
      await run(db, 'INSERT INTO follows (follower_id, followee_id) VALUES (?, ?)', [
        followerId,
        followeeId,
      ]);
      following = true;
    }
    return { following, followerCount: await followerCount(db, followeeId) };
  } catch (err) {
    fail('切换关注失败')(err);
  }
}

export async function followerCount(db: D1Database, userId: number) {
  try {
    const r = await one<{ c: number }>(
      db,
      'SELECT COUNT(*) AS c FROM follows WHERE followee_id = ?',
      [userId],
    );
    return r!.c;
  } catch (err) {
    fail('统计粉丝数失败')(err);
  }
}

export async function followingCount(db: D1Database, userId: number) {
  try {
    const r = await one<{ c: number }>(
      db,
      'SELECT COUNT(*) AS c FROM follows WHERE follower_id = ?',
      [userId],
    );
    return r!.c;
  } catch (err) {
    fail('统计关注数失败')(err);
  }
}

export async function isFollowing(db: D1Database, followerId: number, followeeId: number) {
  try {
    return (
      (await one(db, 'SELECT 1 AS x FROM follows WHERE follower_id = ? AND followee_id = ?', [
        followerId,
        followeeId,
      ])) != null
    );
  } catch (err) {
    fail('查询关注状态失败')(err);
  }
}

/** follower user_ids (for library_published / library_version notifications). */
export async function followerIdsOf(db: D1Database, userId: number) {
  try {
    const rows = await all(db, 'SELECT follower_id FROM follows WHERE followee_id = ?', [userId]);
    return rows.map((r: any) => r.follower_id);
  } catch (err) {
    fail('查询粉丝列表失败')(err);
  }
}

/** Followees with public library counts (pending/rejected not leaked). */
export async function listFollowees(db: D1Database, userId: number) {
  try {
    return await all(
      db,
      `SELECT u.id, u.osu_id, u.username, u.avatar, f.created_at AS followed_at,
              (SELECT COUNT(*) FROM libraries l WHERE l.owner_id = u.id
                 AND ${publicLibrarySql('l')}
              ) AS library_count
       FROM follows f JOIN users u ON u.id = f.followee_id
       WHERE f.follower_id = ?
       ORDER BY f.created_at DESC, f.id DESC`,
      [userId],
    );
  } catch (err) {
    fail('列出关注失败')(err);
  }
}

// ── Phase H1: notifications ──────────────────────────────────────────────────

/** Fan out a notification; payload is JSON-stringified. Dedupes recipients.（循环写入 → batch） */
export async function notifyUsers(db: D1Database, userIds: number[], type: string, payload: any = {}) {
  try {
    const uniq = [...new Set(userIds.filter((id) => Number.isInteger(id)))];
    const json = JSON.stringify(payload);
    const stmts = uniq.map((uid) =>
      db.prepare('INSERT INTO notifications (user_id, type, payload) VALUES (?, ?, ?)').bind(uid, type, json),
    );
    if (stmts.length) await db.batch(stmts);
    return uniq.length;
  } catch (err) {
    fail('写入通知失败')(err);
  }
}

/** Latest notifications (payload parsed) + unread count. */
export async function listNotifications(db: D1Database, userId: number, limit = 50) {
  try {
    const rows = await all(
      db,
      'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
      [userId, limit],
    );
    const unread = (
      await one<{ c: number }>(
        db,
        'SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL',
        [userId],
      )
    )!.c;
    const items = rows.map((r: any) => {
      let payload = {};
      try {
        payload = JSON.parse(r.payload ?? '{}');
      } catch {
        /* keep {} */
      }
      return { ...r, payload };
    });
    return { items, unreadCount: unread };
  } catch (err) {
    fail('列出通知失败')(err);
  }
}

/** Mark read: ids array, or null/undefined → all of the user's. */
export async function markNotificationsRead(
  db: D1Database,
  userId: number,
  ids: number[] | null = null,
) {
  try {
    if (Array.isArray(ids) && ids.length > 0) {
      const stmts = ids.map((id) =>
        db
          .prepare(
            "UPDATE notifications SET read_at = datetime('now') WHERE user_id = ? AND id = ? AND read_at IS NULL",
          )
          .bind(userId, id),
      );
      await db.batch(stmts);
    } else if (ids === null) {
      await run(
        db,
        "UPDATE notifications SET read_at = datetime('now') WHERE user_id = ? AND read_at IS NULL",
        [userId],
      );
    }
    return (await listNotifications(db, userId))!.unreadCount;
  } catch (err) {
    fail('标记已读失败')(err);
  }
}

// ── Phase H1: tags ───────────────────────────────────────────────────────────

/** Parse the comma-separated libraries.tags text into the library_tags table.（DELETE+循环 INSERT → batch） */
export async function syncLibraryTags(db: D1Database, libraryId: number, tagStr: any) {
  try {
    const tags = [
      ...new Set(
        String(tagStr ?? '')
          .split(/[,，]/)
          .map((t) => t.trim().toLowerCase())
          .filter((t) => t.length > 0 && t.length <= 24),
      ),
    ].slice(0, 50);
    const stmts = [
      db.prepare('DELETE FROM library_tags WHERE library_id = ?').bind(libraryId),
      ...tags.map((t) =>
        db.prepare('INSERT OR IGNORE INTO library_tags (library_id, tag) VALUES (?, ?)').bind(libraryId, t),
      ),
    ];
    await db.batch(stmts);
    return tags;
  } catch (err) {
    fail('同步库标签失败')(err);
  }
}

export async function libraryTagsOf(db: D1Database, libraryId: number) {
  try {
    const rows = await all(db, 'SELECT tag FROM library_tags WHERE library_id = ? ORDER BY tag', [
      libraryId,
    ]);
    return rows.map((r: any) => r.tag);
  } catch (err) {
    fail('查询库标签失败')(err);
  }
}

export async function fileTagCount(db: D1Database, libraryId: number, filePath: string) {
  try {
    const r = await one<{ c: number }>(
      db,
      'SELECT COUNT(*) AS c FROM file_tags WHERE library_id = ? AND path = ?',
      [libraryId, filePath],
    );
    return r!.c;
  } catch (err) {
    fail('统计文件标签失败')(err);
  }
}

export const FILE_TAG_MAX = 20;
export async function addFileTag(db: D1Database, libraryId: number, filePath: string, tag: string) {
  try {
    return !!await db.prepare(`INSERT INTO file_tags(library_id,path,tag) SELECT ?,?,?
      WHERE EXISTS(SELECT 1 FROM file_tags WHERE library_id=? AND path=? AND tag=?)
        OR (SELECT COUNT(*) FROM file_tags WHERE library_id=? AND path=?)<?
      ON CONFLICT(library_id,path,tag) DO UPDATE SET tag=excluded.tag RETURNING tag`)
      .bind(libraryId,filePath,tag,libraryId,filePath,tag,libraryId,filePath,FILE_TAG_MAX).first();
  } catch (err) {
    fail('添加文件标签失败')(err);
  }
}

export async function removeFileTag(
  db: D1Database,
  libraryId: number,
  filePath: string,
  tag: string,
) {
  try {
    await run(db, 'DELETE FROM file_tags WHERE library_id = ? AND path = ? AND tag = ?', [
      libraryId,
      filePath,
      tag,
    ]);
    return await fileTagCount(db, libraryId, filePath);
  } catch (err) {
    fail('移除文件标签失败')(err);
  }
}

/** { path: [tag, ...] } for a library. */
export async function fileTagsMap(db: D1Database, libraryId: number) {
  try {
    const rows = await all(
      db,
      'SELECT path, tag FROM file_tags WHERE library_id = ? ORDER BY tag',
      [libraryId],
    );
    const map: Record<string, string[]> = {};
    for (const r of rows as any[]) (map[r.path] ??= []).push(r.tag);
    return map;
  } catch (err) {
    fail('查询文件标签失败')(err);
  }
}

// ── Phase H1: stats ──────────────────────────────────────────────────────────

/** Upsert-increment a file_stats counter ('plays' | 'downloads'). */
export async function incrFileStat(
  db: D1Database,
  libraryId: number,
  filePath: string,
  field: 'plays' | 'downloads',
  n = 1,
) {
  const col = field === 'plays' ? 'plays' : 'downloads';
  try {
    await run(
      db,
      `INSERT INTO file_stats (library_id, path, ${col}) VALUES (?, ?, ?)
       ON CONFLICT(library_id, path) DO UPDATE SET ${col} = ${col} + ?`,
      [libraryId, filePath, n, n],
    );
  } catch (err) {
    fail('更新文件统计失败')(err);
  }
}

export async function incrLibraryDownloads(db: D1Database, libraryId: number) {
  try {
    await run(
      db,
      `INSERT INTO library_stats (library_id, downloads) VALUES (?, 1)
       ON CONFLICT(library_id) DO UPDATE SET downloads = downloads + 1`,
      [libraryId],
    );
  } catch (err) {
    fail('更新库下载数失败')(err);
  }
}

/** { path: {plays, downloads} } for a library. */
export async function fileStatsMap(db: D1Database, libraryId: number) {
  try {
    const rows = await all(
      db,
      'SELECT path, plays, downloads FROM file_stats WHERE library_id = ?',
      [libraryId],
    );
    const map: Record<string, { plays: number; downloads: number }> = {};
    for (const r of rows as any[]) map[r.path] = { plays: r.plays, downloads: r.downloads };
    return map;
  } catch (err) {
    fail('查询文件统计失败')(err);
  }
}

/** favorite_count / avg_rating / rating_count / downloads for one library. */
export async function librarySocialStats(db: D1Database, libraryId: number) {
  try {
    const r = await libraryRating(db, libraryId);
    const dl = await one<{ downloads: number }>(
      db,
      'SELECT downloads FROM library_stats WHERE library_id = ?',
      [libraryId],
    );
    return {
      favorite_count: await favoriteCount(db, 'library', String(libraryId)),
      avg_rating: r!.avg,
      rating_count: r!.count,
      downloads: dl?.downloads ?? 0,
    };
  } catch (err) {
    fail('查询库统计失败')(err);
  }
}

// ── Phase H1: sound boards ───────────────────────────────────────────────────

export const BOARDS_PER_USER_MAX = 100;
export async function insertBoard(db: D1Database, userId: number, name: string, mapping: any) {
  const normalized = normalizeBoardMapping(mapping ?? {});
  if (normalized.error) throw Object.assign(new Error(normalized.error), { status: 422 });
  try {
    const r = await run(db, 'INSERT INTO sound_boards (user_id,name,mapping) SELECT ?,?,? WHERE (SELECT COUNT(*) FROM sound_boards WHERE user_id=?)<?', [
      userId,
      name,
      JSON.stringify(normalized.mapping), userId, BOARDS_PER_USER_MAX,
    ]);
    if (!r.meta.changes) return null;
    return await getBoard(db, Number(r.meta.last_row_id));
  } catch (err) {
    fail('保存试听板失败')(err);
  }
}

export async function getBoard(db: D1Database, id: number) {
  try {
    const r = await one(db, 'SELECT * FROM sound_boards WHERE id = ?', [id]);
    if (!r) return null;
    let mapping = {};
    try {
      mapping = JSON.parse((r as any).mapping ?? '{}');
    } catch {
      /* keep {} */
    }
    return { ...(r as any), mapping };
  } catch (err) {
    fail('查询试听板失败')(err);
  }
}

export async function listBoards(db: D1Database, userId: number) {
  try {
    const rows = await all(
      db,
      'SELECT * FROM sound_boards WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 200',
      [userId],
    );
    return rows.map((r: any) => {
      let mapping = {};
      try {
        mapping = JSON.parse(r.mapping ?? '{}');
      } catch {
        /* keep {} */
      }
      return { ...r, mapping };
    });
  } catch (err) {
    fail('列出试听板失败')(err);
  }
}

export async function deleteBoard(db: D1Database, id: number) {
  try {
    await run(db, 'DELETE FROM sound_boards WHERE id = ?', [id]);
  } catch (err) {
    fail('删除试听板失败')(err);
  }
}

/** The one official (is_system=1) library row, or null. */
export async function getSystemLibrary(db: D1Database) {
  return queryOne(db, 'SELECT * FROM libraries WHERE is_system = 1 ORDER BY id LIMIT 1');
}

/** 旧 /sounds 索引与音频的实际库主，独立于官方身份。 */
export async function getLegacySoundLibrary(db: D1Database) {
  return queryOne(db, "SELECT * FROM libraries WHERE sound_storage = 'sounds' ORDER BY id LIMIT 1");
}

/**
 * 同步旧 sounds/ 存储库的文件清单（现为 Lasse 普通库；函数名保留给既有重建索引脚本）。
 * 原实现 fs 读 <DATA_DIR>/audio.json 并按文件 mtime 决定是否重同步；
 * 云端由调用方从 R2 读 `data/audio.json` 后传入：
 *   audioJson  —— 已解析的 JSON（{sounds: [...]}）
 *   scanToken  —— 变化检测令牌（建议用 R2 对象的 etag 或 Last-Modified 毫秒串）
 * 行为与原版一致：令牌未变直接返回；删除非 `__extra__/%` 旧行后批量插入，再更新 scan_mtime。
 */
export async function syncOfficialLibrary(
  db: D1Database,
  audioJson: any,
  scanToken: string,
  expectedPrefix: string | null = null,
) {
  const lib = await one<any>(
    db,
    "SELECT * FROM libraries WHERE sound_storage = 'sounds' ORDER BY id LIMIT 1",
  );
  if (!lib) return null;
  if ((lib.active_prefix ?? null) !== expectedPrefix) return lib;
  const token = String(scanToken ?? '');
  if (lib.scan_mtime === token) return lib;
  const rows = (audioJson?.sounds ?? []).map((s: any) => ({
    filename: s.path.split('/').pop() ?? s.name ?? '',
    path: s.path,
    category: s.category ?? '',
    format: s.format ?? '',
    size: s.size ?? 0,
    // Phase H1: audio.json carries per-file duration (seconds) — copy it
    duration: Number.isFinite(s.duration) ? s.duration : null,
  }));
  // 原实现为 BEGIN/COMMIT 事务；D1 用 batch 保证原子性
  const stmts = [
    db.prepare(`DELETE FROM library_files WHERE library_id = ? AND path NOT GLOB '__extra__/*'
      AND EXISTS(SELECT 1 FROM libraries WHERE id=? AND active_prefix IS ?)`).bind(lib.id,lib.id,expectedPrefix),
    ...rows.map((r: any) =>
      db
        .prepare(
          `INSERT INTO library_files (library_id, filename, path, category, format, size, duration)
           SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS(SELECT 1 FROM libraries WHERE id=? AND active_prefix IS ?)`,
        )
        .bind(lib.id, r.filename, r.path, r.category, r.format, r.size, r.duration,lib.id,expectedPrefix),
    ),
    db.prepare('UPDATE libraries SET scan_mtime = ? WHERE id = ? AND active_prefix IS ?').bind(token, lib.id,expectedPrefix),
  ];
  try {
    await db.batch(stmts);
  } catch (err: any) {
    throw new Error(`同步官方音效库失败: ${err?.message ?? err}`);
  }
  return await one(db, 'SELECT * FROM libraries WHERE id = ?', [lib.id]);
}
