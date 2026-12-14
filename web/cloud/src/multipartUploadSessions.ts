/** 分片任务绑定账号；D1 原子预留、同任务互斥、R2 清理确认后才释放。 */
import type { Env } from './env';
import { ensureSchemaOnce } from './schemaOnce';
import { ensureScanSchema } from './scanUploadSessions';

export const MULTIPART_PART_BYTES = 10 * 1024 * 1024;
export const MULTIPART_TTL_MS = 60 * 60 * 1000;
export const MULTIPART_ACTIVE_MAX = 3;
// 慢速分片或归档扫描无需高频 D1 心跳；任务总寿命仍为 1 小时。
const LEASE_MS = 30 * 60 * 1000;

export const MULTIPART_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS multipart_upload_sessions (
    key TEXT PRIMARY KEY, upload_id TEXT NOT NULL, user_id INTEGER NOT NULL,
    declared_size INTEGER NOT NULL CHECK(declared_size >= 0), created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'active',
    lock_token TEXT NOT NULL DEFAULT '', lease_until INTEGER NOT NULL DEFAULT 0
  )`,
  'CREATE INDEX IF NOT EXISTS idx_multipart_user ON multipart_upload_sessions(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_multipart_state_expiry ON multipart_upload_sessions(state, expires_at)',
  'CREATE INDEX IF NOT EXISTS idx_multipart_state_lease ON multipart_upload_sessions(state, lease_until)',
  `CREATE TABLE IF NOT EXISTS multipart_upload_parts (
    key TEXT NOT NULL REFERENCES multipart_upload_sessions(key) ON DELETE CASCADE,
    part_number INTEGER NOT NULL, size INTEGER NOT NULL, etag TEXT NOT NULL,
    PRIMARY KEY(key, part_number)
  )`,
] as const;

interface Session {
  key: string; upload_id: string; user_id: number; declared_size: number;
  expires_at: number; state: string; lock_token: string; lease_until: number;
}
interface Part { partNumber: number; etag: string }
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const ensure = (env: Env) => ensureSchemaOnce(env.DB, 'multipart', 2, MULTIPART_SCHEMA);
export const ensureMultipartSchema = ensure;
const missing = () => fail(404, '上传任务不存在或已结束');
const noSuchUpload = (err: unknown) => {
  const e = err as { code?: unknown; message?: string };
  return Number(e?.code) === 10024 || /NoSuchUpload|10024|multipart upload (?:does not exist|not found)|specified upload does not exist/i.test(e?.message ?? '');
};

/** 过期或清理失败的记录也保留预算，只有 R2 清理确认后删行才释放。 */
export async function reservedMultipartBytes(env: Env, userId: number): Promise<number> {
  await ensure(env);
  const row = await env.DB.prepare('SELECT COALESCE(SUM(declared_size), 0) AS bytes FROM multipart_upload_sessions WHERE user_id = ?')
    .bind(userId).first<{ bytes: number }>();
  return Number(row?.bytes ?? 0);
}

async function owned(env: Env, userId: number, key: string, uploadId: string): Promise<Session> {
  await ensure(env);
  const row = await env.DB.prepare('SELECT * FROM multipart_upload_sessions WHERE key = ? AND user_id = ? AND upload_id = ?')
    .bind(key, userId, uploadId).first<Session>();
  if (!row) throw missing();
  return row;
}

/** 同一个 key 的 part / complete / abort 必须经过这把 D1 CAS 锁。 */
async function lock(env: Env, userId: number, key: string, uploadId: string): Promise<Session> {
  const current = await owned(env, userId, key, uploadId);
  if (current.expires_at <= Date.now()) throw fail(410, '上传任务已过期，请重新上传');
  const token = crypto.randomUUID();
  const row = await env.DB.prepare(`UPDATE multipart_upload_sessions SET state = 'busy', lock_token = ?, lease_until = ?
    WHERE key = ? AND user_id = ? AND upload_id = ? AND state = 'active' AND expires_at > ? RETURNING *`)
    .bind(token, Math.min(Date.now() + LEASE_MS, current.expires_at), key, userId, uploadId, Date.now()).first<Session>();
  if (!row) throw fail(409, '上传任务正在处理或等待清理，请稍后重试');
  return row;
}

/** token 栅栏：过期任务已被清理接管时，旧请求不能恢复 active 或继续落片。 */
async function assertLock(env: Env, s: Session): Promise<void> {
  const row = await env.DB.prepare("SELECT 1 FROM multipart_upload_sessions WHERE key = ? AND state = 'busy' AND lock_token = ? AND lease_until > ?")
    .bind(s.key, s.lock_token, Date.now()).first();
  if (!row) throw fail(409, '上传任务已被清理，请重新上传');
}

async function releaseLock(env: Env, s: Session): Promise<void> {
  const row = await env.DB.prepare("UPDATE multipart_upload_sessions SET state = 'active', lock_token = '', lease_until = 0 WHERE key = ? AND state = 'busy' AND lock_token = ? RETURNING key")
    .bind(s.key, s.lock_token).first();
  if (!row) throw fail(409, '上传任务已被清理，请重新上传');
}

async function cleanLocked(env: Env, s: Session): Promise<void> {
  const row = await env.DB.prepare("UPDATE multipart_upload_sessions SET state = 'cleanup' WHERE key = ? AND lock_token = ? AND state IN ('busy', 'cleanup') RETURNING key")
    .bind(s.key, s.lock_token).first();
  if (!row) throw fail(409, '上传任务已由其他请求清理');
  try {
    try { await env.SOUNDS.resumeMultipartUpload(s.key, s.upload_id).abort(); }
    catch (err) { if (!noSuchUpload(err)) throw err; }
    // complete 已生成的对象也必须删除；delete 失败仍保留记录与预算。
    await env.SOUNDS.delete(s.key);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM multipart_upload_parts WHERE key = ? AND EXISTS (SELECT 1 FROM multipart_upload_sessions WHERE key = ? AND lock_token = ?)').bind(s.key, s.key, s.lock_token),
      env.DB.prepare("DELETE FROM multipart_upload_sessions WHERE key = ? AND lock_token = ? AND state = 'cleanup'").bind(s.key, s.lock_token),
    ]);
  } catch (err) {
    console.error('[multipart] cleanup failed; reservation retained', err);
    await env.DB.prepare("UPDATE multipart_upload_sessions SET lease_until = 0 WHERE key = ? AND lock_token = ? AND state = 'cleanup'")
      .bind(s.key, s.lock_token).run().catch(() => {});
    throw fail(503, '上传清理暂时失败，请稍后重试');
  }
}

async function claimCleanup(env: Env, key: string, now: number): Promise<Session | null> {
  return env.DB.prepare(`UPDATE multipart_upload_sessions SET state = 'cleanup', lock_token = ?, lease_until = ?
    WHERE key = ? AND ((state = 'active' AND expires_at <= ?) OR (state IN ('busy', 'cleanup') AND lease_until <= ?)) RETURNING *`)
    .bind(crypto.randomUUID(), now + LEASE_MS, key, now, now).first<Session>();
}

export async function cleanupExpiredMultipartSessions(env: Env, now = Date.now()): Promise<void> {
  await ensure(env);
  const rows = await env.DB.prepare(`SELECT * FROM multipart_upload_sessions
    WHERE (state = 'active' AND expires_at <= ?) OR (state IN ('busy', 'cleanup') AND lease_until <= ?)
    ORDER BY expires_at LIMIT 20`).bind(now, now).all<Session>();
  for (const s of rows.results) {
    const claimed = await claimCleanup(env, s.key, now);
    if (claimed) await cleanLocked(env, claimed).catch(() => {});
  }
}

export async function createMultipartSession(env: Env, userId: number, size: number, usedBytes: number, capBytes: number | null, now = Date.now(), generation?: number) {
  if (!Number.isSafeInteger(size) || size <= 0) throw fail(422, 'size 需为正整数（压缩包字节数）');
  await cleanupExpiredMultipartSessions(env);
  await ensureScanSchema(env);
  const key = `tmp-mp/${crypto.randomUUID()}.zip`;
  // 此时是空的 R2 upload；只有 D1 预留成功并返回账号绑定记录以后，part 才能接收字节。
  const upload = await env.SOUNDS.createMultipartUpload(key);
  let reserved = false;
  try {
    const row = await env.DB.prepare(`INSERT INTO multipart_upload_sessions
      (key, upload_id, user_id, declared_size, created_at, expires_at)
      SELECT ?, ?, ?, ?, ?, ?
      WHERE (SELECT COUNT(*) FROM multipart_upload_sessions m WHERE user_id=?
        AND NOT EXISTS(SELECT 1 FROM scan_upload_sessions s WHERE s.multipart_key=m.key))
        + (SELECT COUNT(*) FROM scan_upload_sessions WHERE user_id=?) < ?
      ${generation === undefined ? '' : 'AND (SELECT generation FROM user_storage_generation WHERE user_id=?)=?'}
      AND (? IS NULL OR ? + ? + (SELECT COALESCE(SUM(declared_size), 0) FROM multipart_upload_sessions WHERE user_id = ?)
        + (SELECT COALESCE(SUM(reserved_bytes),0) FROM scan_upload_sessions WHERE user_id=?)
        + (SELECT COALESCE(SUM(bytes),0) FROM storage_write_reservations WHERE user_id=?) <= ?)
      RETURNING key`).bind(key, upload.uploadId, userId, size, now, now + MULTIPART_TTL_MS,
      userId, userId, MULTIPART_ACTIVE_MAX, ...(generation === undefined ? [] : [userId,generation]), capBytes, usedBytes, size, userId,userId,userId,capBytes).first();
    if (!row) {
      const count = await env.DB.prepare(`SELECT (SELECT COUNT(*) FROM multipart_upload_sessions m WHERE user_id=?
        AND NOT EXISTS(SELECT 1 FROM scan_upload_sessions s WHERE s.multipart_key=m.key))
        + (SELECT COUNT(*) FROM scan_upload_sessions WHERE user_id=?) AS n`).bind(userId,userId).first<{ n: number }>();
      if ((count?.n ?? 0) >= MULTIPART_ACTIVE_MAX) throw fail(429, '同时上传的任务过多，请先完成或取消已有任务');
      if (generation !== undefined && (await env.DB.prepare('SELECT generation FROM user_storage_generation WHERE user_id=?').bind(userId).first<{ generation: number }>())?.generation !== generation) throw fail(503,'存储用量正在更新，请稍后重试');
      throw fail(413, '存储空间不足（含历史版本及进行中的上传），请删除不用的音效库或取消已有上传任务');
    }
    reserved = true;
    return { key, uploadId: upload.uploadId, partSize: MULTIPART_PART_BYTES };
  } catch (err) {
    if (!reserved) {
      try { await env.SOUNDS.resumeMultipartUpload(key, upload.uploadId).abort(); }
      catch (cleanupErr) {
        if (!noSuchUpload(cleanupErr)) {
          // 空任务未接收字节；仍留记录以便重试中止，不丢失已创建的 R2 uploadId。
          await env.DB.prepare(`INSERT OR IGNORE INTO multipart_upload_sessions
            (key, upload_id, user_id, declared_size, created_at, expires_at, state)
            VALUES (?, ?, ?, 0, ?, ?, 'cleanup')`).bind(key, upload.uploadId, userId, now, now).run();
          throw fail(503, '上传任务创建失败，等待清理后请重试');
        }
      }
    }
    throw err;
  }
}

async function readExactBody(request: Request, expected: number): Promise<Uint8Array> {
  if (!request.body) throw fail(422, '分片内容为空');
  const reader = request.body.getReader();
  const buf = new Uint8Array(expected);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > expected) throw fail(413, '分片内容超过声明大小');
      buf.set(value, size); size += value.byteLength;
    }
    if (size !== expected) throw fail(422, '分片长度与声明大小不符');
    return buf;
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  } finally { reader.releaseLock(); }
}

export async function storeMultipartPart(env: Env, userId: number, key: string, uploadId: string, n: number, request: Request): Promise<Part> {
  const s = await lock(env, userId, key, uploadId);
  try {
    const count = Math.ceil(s.declared_size / MULTIPART_PART_BYTES);
    if (!Number.isInteger(n) || n < 1 || n > count) throw fail(422, 'partNumber 超出声明大小对应的范围');
    const existing = await env.DB.prepare('SELECT etag FROM multipart_upload_parts WHERE key = ? AND part_number = ?')
      .bind(key, n).first<{ etag: string }>();
    if (existing) {
      await request.body?.cancel().catch(() => {});
      await releaseLock(env, s);
      return { partNumber: n, etag: existing.etag };
    }
    const expected = Math.min(MULTIPART_PART_BYTES, s.declared_size - (n - 1) * MULTIPART_PART_BYTES);
    const bytes = await readExactBody(request, expected);
    await assertLock(env, s);
    const p = await env.SOUNDS.resumeMultipartUpload(key, uploadId).uploadPart(n, bytes);
    await assertLock(env, s);
    await env.DB.prepare(`INSERT INTO multipart_upload_parts (key, part_number, size, etag) VALUES (?, ?, ?, ?)
      ON CONFLICT(key, part_number) DO UPDATE SET size = excluded.size, etag = excluded.etag`)
      .bind(key, n, expected, p.etag).run();
    await releaseLock(env, s);
    return { partNumber: n, etag: p.etag };
  } catch (err) {
    await cleanLocked(env, s);
    throw err;
  }
}

export async function completeMultipartSession<T>(env: Env, userId: number, key: string, uploadId: string, rawParts: unknown, process: (checkLease: () => Promise<void>) => Promise<T>): Promise<T> {
  const s = await lock(env, userId, key, uploadId);
  let cleaning = false;
  try {
    const rows = await env.DB.prepare('SELECT part_number, size, etag FROM multipart_upload_parts WHERE key = ? ORDER BY part_number')
      .bind(key).all<{ part_number: number; size: number; etag: string }>();
    const count = Math.ceil(s.declared_size / MULTIPART_PART_BYTES);
    const parts = Array.isArray(rawParts) ? rawParts as Part[] : [];
    if (parts.length !== count || rows.results.length !== count) throw fail(422, '分片缺失，请重新上传');
    const supplied = new Map(parts.map(p => [p?.partNumber, p?.etag]));
    if (supplied.size !== count || rows.results.some((p, i) => p.part_number !== i + 1 || supplied.get(p.part_number) !== p.etag)
      || rows.results.reduce((n, p) => n + p.size, 0) !== s.declared_size) throw fail(422, '分片清单与已上传内容不一致');
    await assertLock(env, s);
    await env.SOUNDS.resumeMultipartUpload(key, uploadId).complete(rows.results.map(p => ({ partNumber: p.part_number, etag: p.etag })));
    const head = await env.SOUNDS.head(key);
    if (!head || head.size !== s.declared_size) throw fail(422, '合并后的实际大小与声明不符');
    await assertLock(env, s);
    const result = await process(() => assertLock(env, s));
    await assertLock(env, s);
    cleaning = true;
    await cleanLocked(env, s);
    return result;
  } catch (err) {
    // 清理本身失败时保留 cleanup 状态，不再尝试释放或覆盖错误。
    if (cleaning) throw err;
    await cleanLocked(env, s);
    throw err;
  }
}

export async function abortMultipartSession(env: Env, userId: number, key: string, uploadId: string): Promise<void> {
  const current = await owned(env, userId, key, uploadId);
  const now = Date.now();
  if ((current.state === 'active' && current.expires_at <= now)
    || (['busy', 'cleanup'].includes(current.state) && current.lease_until <= now)) {
    // 主动取消直接回收这条任务，不受全局 janitor 的每批 20 条限制。
    const claimed = await claimCleanup(env, key, now);
    if (claimed) await cleanLocked(env, claimed);
    else if (await env.DB.prepare('SELECT 1 FROM multipart_upload_sessions WHERE key = ?').bind(key).first()) throw fail(409, '上传任务正在清理，请稍后重试');
    return;
  }
  const s = await lock(env, userId, key, uploadId);
  await cleanLocked(env, s);
}
