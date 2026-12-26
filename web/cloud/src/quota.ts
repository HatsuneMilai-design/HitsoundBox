/**
 * quota.ts — 每人配额（2026-10-08 安全自检跟进：原先只有单包上限，没有「每人总共能占多少」，
 * 任何 osu! 账号都能持续往 R2 灌数据）。
 *
 * - 库数：maxLibrariesPerUser（默认 20），建库时检查。
 * - 存储：maxStorageMBPerUser（默认 50，见 settings.ts），按 R2 实际占用计——live 文件 + 全部版本快照
 *   （community/<id>/ 前缀，旧 Lasse 库另计 sounds/），加上未清理分片任务的声明预留。
 *   扫描 / 分片开始 / 建库 / 发版本时检查；userStorageBytes 保持持久库实际用量语义。
 * - 管理员（admin / superadmin）不受限。两项都可在后台「系统」页调整（settings 表）。
 */
import { queryAll, queryOne } from './db';
import type { Env } from './env';
import { isAdmin, json } from './guards';
import { duPrefix } from './r2';
import { libraryFileKey, LEGACY_EXTRA_PREFIX, type LibraryStorage } from './libraryStorage';
import { ensureSchemaOnce } from './schemaOnce';
import { maxLibrariesPerUser, maxStorageBytesPerUser } from './settings';
import { reservedMultipartBytes } from './multipartUploadSessions';
import { reservedScanBytes } from './scanUploadSessions';
import { MaintenanceState } from './maintenanceCache';

/** 用量缓存有效期（2026-10-09 省额度）：列举 R2 前缀既慢又计 Class A 操作，10 分钟内复用上次结果。 */
export const STORAGE_CACHE_TTL_MS = 10 * 60 * 1000;
const STORAGE_CACHE_SCHEMA = [
  'CREATE TABLE IF NOT EXISTS user_storage_cache (user_id INTEGER PRIMARY KEY, bytes INTEGER NOT NULL, computed_at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS user_storage_cache_v2 (user_id INTEGER PRIMARY KEY, bytes INTEGER NOT NULL, computed_at INTEGER NOT NULL, generation INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS user_storage_generation (user_id INTEGER PRIMARY KEY, generation INTEGER NOT NULL DEFAULT 0)',
  'DELETE FROM user_storage_cache',
];
const ensureStorageCache = (env: Env) => ensureSchemaOnce(env.DB, 'user_storage', 2, STORAGE_CACHE_SCHEMA);
interface StorageReadState { revision: number; dirty: boolean }
const storageReads = new MaintenanceState(() => ({
  users: new Map<number, StorageReadState>(),
  allRevision: 0,
  dirtyAll: false,
}));
function storageReadState(env: Env, userId: number) {
  const reads = storageReads.get(env).users;
  let state = reads.get(userId);
  if (!state) reads.set(userId, state = { revision: 0, dirty: false });
  return state;
}
type StorageRow = { generation: number; cache_generation: number | null; bytes: number | null; computed_at: number | null };
async function storageRow(env: Env, userId: number): Promise<StorageRow> {
  const sql = `SELECT g.generation, c.generation AS cache_generation, c.bytes, c.computed_at
    FROM user_storage_generation g LEFT JOIN user_storage_cache_v2 c ON c.user_id = g.user_id WHERE g.user_id = ?`;
  let row = await queryOne<StorageRow>(env.DB, sql, [userId]);
  if (!row) {
    await env.DB.prepare('INSERT OR IGNORE INTO user_storage_generation(user_id, generation) VALUES (?, 0)').bind(userId).run();
    row = await queryOne<StorageRow>(env.DB, sql, [userId]);
  }
  if (!row) throw new Error('无法读取存储用量代次');
  return row;
}

/** 原子预留必须拿到与持久generation一致的一对用量；缓存无法落盘时拒绝写入。 */
export async function storageAdmissionSnapshot(env: Env, userId: number): Promise<{ bytes: number; generation: number }> {
  await ensureStorageCache(env);
  for (let attempt = 0; attempt < 3; attempt++) {
    await userStorageBytes(env, userId);
    const row = await storageRow(env, userId);
    if (row.cache_generation === row.generation && row.bytes !== null) return { bytes: row.bytes, generation: row.generation };
  }
  throw Object.assign(new Error('无法确认存储用量，请稍后重试'), { status: 503 });
}

/** 从 R2 现算：用户全部社区库的实际占用（字节，含版本快照）。 */
async function computeUserStorageBytes(env: Env, userId: number): Promise<number> {
  // SELECT *：旧测试/旧 schema 没有 active_prefix 时也不会让整个配额计算失败。
  const libs = (await queryAll(env.DB, 'SELECT * FROM libraries WHERE owner_id = ? AND is_system = 0', [
    userId,
  ])) as LibraryStorage[];
  let total = 0;
  for (const l of libs) {
    const communityPrefix = `community/${l.id}/`;
    total += (await duPrefix(env.SOUNDS, communityPrefix)).bytes;
    if (l.sound_storage === 'sounds') {
      // 旧库可能仍有 sounds/ 原树；新 active revision/封面在 community/<id>/，只各计一次。
      total += (await duPrefix(env.SOUNDS, 'sounds/')).bytes;
      const extras = await queryAll(env.DB, 'SELECT path FROM library_files WHERE library_id = ? AND path GLOB ?', [l.id, `${LEGACY_EXTRA_PREFIX}*`]);
      for (const row of extras) {
        const key = libraryFileKey(l, row.path);
        // 未切换指针的 __extra__ 指向独立 extra/；切换后已包含在 community 前缀内。
        if (!key.startsWith(communityPrefix) && !key.startsWith('sounds/')) {
          total += (await env.SOUNDS.head(key))?.size ?? 0;
        }
      }
    }
  }
  return total;
}

/**
 * 用户全部社区库在 R2 的实际占用（字节，含版本快照）。2026-10-09：D1 缓存 10 分钟（1 行读）；
 * 改变占用的写路径（发版本 / 建库 / 删库 / 管理员删改文件）调 invalidateUserStorage 让下次现算，
 * 配额判定不会因为缓存而放过已经超限的人。缓存表不可用时退回现算。
 */
export async function userStorageBytes(env: Env, userId: number, options: { force?: boolean } = {}): Promise<number> {
  if (options.force) await invalidateUserStorage(env, userId);
  const state = storageReadState(env, userId);
  for (let attempt = 0; attempt < 3; attempt++) {
    const revision = state.revision;
    const total = await readUserStorage(env, userId, state, revision);
    if (total !== null) return total;
  }
  throw Object.assign(new Error('存储用量正在更新，请稍后重试'), { status: 503 });
}

async function readUserStorage(env: Env, userId: number, state: StorageReadState, revision: number): Promise<number | null> {
  const environment = storageReads.get(env);
  if (environment.dirtyAll) { await invalidateAllUserStorage(env); return null; }
  if (state.dirty) {
    // 上次失效写入尚未确认落盘或失败：在本请求内直接补做失效，不跨请求 await 其他请求的 Promise。
    await invalidateUserStorage(env, userId);
    return null;
  }
  const cacheOk = await ensureStorageCache(env).then(() => true).catch(() => false);
  const row = cacheOk ? await storageRow(env, userId) : null;
  if (state.revision !== revision) return null;
  if (row && row.cache_generation === row.generation && row.bytes !== null && row.computed_at !== null
    && Date.now() - row.computed_at < STORAGE_CACHE_TTL_MS) return row.bytes;
  const total = await computeUserStorageBytes(env, userId);
  if (state.revision !== revision) return null;
  if (row) {
    // 条件写入与跨 isolate 的 invalidate 串行；旧扫描不能复活已失效的缓存。
    await env.DB.prepare(`INSERT INTO user_storage_cache_v2(user_id, bytes, computed_at, generation)
      SELECT ?, ?, ?, ? FROM user_storage_generation WHERE user_id = ? AND generation = ?
      ON CONFLICT(user_id) DO UPDATE SET bytes = excluded.bytes, computed_at = excluded.computed_at, generation = excluded.generation`)
      .bind(userId, total, Date.now(), row.generation, userId, row.generation).run().catch(() => {});
    if ((await storageRow(env, userId)).generation !== row.generation) return null;
  }
  return state.revision === revision ? total : null;
}

/** 占用变了（发版本 / 建库 / 删库 / 管理员删改文件）：清掉该用户的用量缓存，下次配额检查现算。 */
export async function invalidateUserStorage(env: Env, userId: number | null | undefined): Promise<void> {
  if (!Number.isInteger(userId)) return;
  const state = storageReadState(env, userId!);
  const revision = ++state.revision;
  state.dirty = true;
  await ensureStorageCache(env);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO user_storage_generation(user_id, generation) VALUES (?, 1)
      ON CONFLICT(user_id) DO UPDATE SET generation = generation + 1`).bind(userId),
    env.DB.prepare('DELETE FROM user_storage_cache_v2 WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM user_storage_cache WHERE user_id = ?').bind(userId),
  ]);
  if (state.revision === revision) state.dirty = false;
}

/** 写前阻止旧扫描回填；写入或回滚收束后再清掉中途读到的容量。 */
export async function withUserStorageInvalidation<T>(env: Env, userId: number | null | undefined, write: () => Promise<T>): Promise<T> {
  await invalidateUserStorage(env, userId);
  try { return await write(); }
  finally { await invalidateUserStorage(env, userId); }
}

/** 整库恢复：推进全部持久代次，包含另一实例已启动的扫描；失败也不能沿用旧缓存。 */
export async function invalidateAllUserStorage(env: Env): Promise<void> {
  const environment = storageReads.get(env);
  for (const state of environment.users.values()) { state.revision++; }
  const allRevision = ++environment.allRevision;
  environment.dirtyAll = true;
  await ensureStorageCache(env);
  await env.DB.batch([
    env.DB.prepare('UPDATE user_storage_generation SET generation = generation + 1'),
    env.DB.prepare('DELETE FROM user_storage_cache_v2'),
    env.DB.prepare('DELETE FROM user_storage_cache'),
  ]);
  if (environment.allRevision === allRevision) environment.dirtyAll = false;
}

const mb = (bytes: number) => Math.round(bytes / 1024 / 1024);
type QuotaUser = { id: number; role?: string; osu_id?: number | null };

/** 存储配额：已用 + 即将写入（incomingBytes）超限 → 413 Response；未超 / 管理员 → null。 */
export async function storageQuotaExceeded(
  env: Env,
  user: QuotaUser,
  incomingBytes = 0,
  extraFields: (msg: string) => Record<string, unknown> = (msg) => ({ error: msg }),
): Promise<Response | null> {
  if (isAdmin(env, user)) return null;
  const cap = await maxStorageBytesPerUser(env.DB);
  const used = (await userStorageBytes(env, user.id)) + (await reservedMultipartBytes(env, user.id)) + (await reservedScanBytes(env, user.id));
  if (used + incomingBytes <= cap && used < cap) return null;
  const msg = `存储空间已达上限（已用 ${mb(used)}MB / 上限 ${mb(cap)}MB，含历史版本及进行中的上传）。请删除不用的音效库或取消已有上传任务后再上传`;
  return json(extraFields(msg), 413);
}

/** 库数配额：已达上限 → 422 Response；未达 / 管理员 → null。 */
export async function libraryCountExceeded(env: Env, user: QuotaUser): Promise<Response | null> {
  if (isAdmin(env, user)) return null;
  const cap = await maxLibrariesPerUser(env.DB);
  const row = await queryOne<{ c: number }>(env.DB, 'SELECT COUNT(*) AS c FROM libraries WHERE owner_id = ? AND is_system = 0', [
    user.id,
  ]);
  const count = Number(row?.c ?? 0);
  if (count < cap) return null;
  return json({ error: `音效库数量已达上限（${count} / ${cap}）。请删除不用的音效库后再新建` }, 422);
}
