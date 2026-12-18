/** 扫描暂存绑定账号；所有真实写入先预留，R2 确认回收后才释放。 */
import type { Env } from './env';
import { ensureSchemaOnce } from './schemaOnce';
import { isAdmin } from './guards';
import { maxStorageBytesPerUser } from './settings';
import { invalidateUserStorage, storageAdmissionSnapshot } from './quota';
import { ensureMultipartSchema } from './multipartUploadSessions';

export const SCAN_TTL_MS = 60 * 60 * 1000;
const LEASE_MS = 30 * 60 * 1000;
const MAX_TASKS = 3;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
export const SCAN_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS scan_upload_sessions (
    upload_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, raw_key TEXT NOT NULL DEFAULT '',
    raw_bytes INTEGER NOT NULL DEFAULT 0 CHECK(raw_bytes>=0), multipart_key TEXT NOT NULL DEFAULT '',
    reserved_bytes INTEGER NOT NULL DEFAULT 0 CHECK(reserved_bytes>=0),
    promotion_bytes INTEGER NOT NULL DEFAULT 0 CHECK(promotion_bytes>=0),
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL,
    lock_token TEXT NOT NULL, lease_until INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_scan_user ON scan_upload_sessions(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_scan_multipart ON scan_upload_sessions(multipart_key)',
  'CREATE INDEX IF NOT EXISTS idx_scan_raw_key ON scan_upload_sessions(raw_key)',
  'CREATE INDEX IF NOT EXISTS idx_scan_state_expiry ON scan_upload_sessions(state, expires_at)',
  'CREATE INDEX IF NOT EXISTS idx_scan_state_lease ON scan_upload_sessions(state, lease_until)',
  `CREATE TABLE IF NOT EXISTS storage_write_reservations (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, bytes INTEGER NOT NULL CHECK(bytes>=0),
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_storage_write_user ON storage_write_reservations(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_storage_write_expiry ON storage_write_reservations(expires_at)',
] as const;
export const ensureScanSchema = (env: Env) => ensureSchemaOnce(env.DB, 'scan_uploads', 1, SCAN_SCHEMA);
export interface ScanLease { uploadId: string; userId: number; token: string; rawKey?: string; reservedBytes?: number; cleaned?: boolean }
interface ScanRow {
  upload_id: string; user_id: number; raw_key: string; raw_bytes: number; multipart_key: string;
  reserved_bytes: number; promotion_bytes: number; expires_at: number; state: string;
  lock_token: string; lease_until: number;
}
export interface WriteReservation { token: string; userId: number }
const leaseOf = (row: ScanRow): ScanLease => ({ uploadId: row.upload_id, userId: row.user_id, token: row.lock_token,rawKey:row.raw_key,reservedBytes:row.reserved_bytes });
export const STORAGE_RESERVED_SQL = `(SELECT COALESCE(SUM(reserved_bytes),0) FROM scan_upload_sessions WHERE user_id=?)
  + (SELECT COALESCE(SUM(bytes),0) FROM storage_write_reservations WHERE user_id=?)
  + (SELECT COALESCE(SUM(declared_size),0) FROM multipart_upload_sessions WHERE user_id=?)`;
const generationSql = '(SELECT generation FROM user_storage_generation WHERE user_id=?)=?';

/** 过期／清理失败仍计预算，不依据期限直接减去物理对象。 */
export async function reservedScanBytes(env: Env, userId: number): Promise<number> {
  await ensureScanSchema(env);
  const row = await env.DB.prepare(`SELECT
    (SELECT COALESCE(SUM(reserved_bytes),0) FROM scan_upload_sessions WHERE user_id=?)
    + (SELECT COALESCE(SUM(bytes),0) FROM storage_write_reservations WHERE user_id=?) AS bytes`)
    .bind(userId, userId).first<{ bytes: number }>();
  return Number(row?.bytes ?? 0);
}

async function admission(env: Env, user: { id: number; role?: string }) {
  await ensureScanSchema(env); await ensureMultipartSchema(env);
  // 管理员保留原来的容量豁免，但仍有账本、账号隔离和任务数限制。
  const cap = isAdmin(env, user) ? null : await maxStorageBytesPerUser(env.DB);
  const snapshot = await storageAdmissionSnapshot(env, user.id);
  return { cap, ...snapshot };
}
async function retryAdmission<T>(env: Env, user: { id: number; role?: string }, write: (a: Awaited<ReturnType<typeof admission>>) => Promise<T | null>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const a = await admission(env, user);
    const result = await write(a);
    if (result) return result;
    const current = await env.DB.prepare('SELECT generation FROM user_storage_generation WHERE user_id=?').bind(user.id).first<{ generation: number }>();
    if (current?.generation === a.generation) throw fail(413, '存储空间不足（含历史版本、扫描暂存及进行中的上传）');
  }
  throw fail(503, '存储用量正在更新，请稍后重试');
}

export async function createScanSession(env: Env, user: { id: number; role?: string }, rawKey: string, rawSize: number, options: { multipartKey?: string } = {}): Promise<ScanLease> {
  if (!Number.isSafeInteger(rawSize) || rawSize < 0) throw fail(422, '上传字节数不合法');
  await ensureScanSchema(env); await ensureMultipartSchema(env);
  const id = crypto.randomUUID(); const token = crypto.randomUUID(); const now = Date.now();
  const bytes = options.multipartKey ? 0 : rawSize;
  const row = await retryAdmission(env, user, async a => {
    const count = await env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM scan_upload_sessions WHERE user_id=?)
      + (SELECT COUNT(*) FROM multipart_upload_sessions m WHERE user_id=? AND key<>?
        AND NOT EXISTS(SELECT 1 FROM scan_upload_sessions s WHERE s.multipart_key=m.key)) AS n`)
      .bind(user.id, user.id, options.multipartKey ?? '').first<{ n: number }>();
    if ((count?.n ?? 0) >= MAX_TASKS) throw fail(429, '同时上传的任务过多，请先完成或取消已有任务');
    return env.DB.prepare(`INSERT INTO scan_upload_sessions
      (upload_id,user_id,raw_key,raw_bytes,multipart_key,reserved_bytes,created_at,expires_at,state,lock_token,lease_until)
      SELECT ?,?,?,?,?,?,?,?,'scanning',?,?
      WHERE ${generationSql}
      AND (SELECT COUNT(*) FROM scan_upload_sessions WHERE user_id=?)
        + (SELECT COUNT(*) FROM multipart_upload_sessions m WHERE user_id=? AND key<>?
          AND NOT EXISTS(SELECT 1 FROM scan_upload_sessions s WHERE s.multipart_key=m.key)) < ?
      AND (? IS NULL OR ? + ? + ${STORAGE_RESERVED_SQL} <= ?) RETURNING *`)
      .bind(id,user.id,options.multipartKey ? '' : rawKey,bytes,options.multipartKey ?? '',bytes,now,now+SCAN_TTL_MS,token,now+LEASE_MS,
        user.id,a.generation,user.id,user.id,options.multipartKey ?? '',MAX_TASKS,a.cap,a.bytes,bytes,user.id,user.id,user.id,a.cap).first<ScanRow>();
  });
  return leaseOf(row);
}

export async function assertScanLease(env: Env, s: ScanLease): Promise<void> {
  const row = await env.DB.prepare(`SELECT 1 FROM scan_upload_sessions WHERE upload_id=? AND user_id=? AND lock_token=?
    AND state IN ('scanning','consuming') AND lease_until>?`).bind(s.uploadId,s.userId,s.token,Date.now()).first();
  if (!row) throw fail(409, '上传任务已被取消或清理，请重新上传');
}

export async function reserveScanBytes(env: Env, s: ScanLease, bytes: number, user: { id: number; role?: string } = { id: s.userId }): Promise<void> {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || user.id !== s.userId) throw fail(422, '上传字节数不合法');
  await assertScanLease(env, s);
  await retryAdmission(env, user, a => env.DB.prepare(`UPDATE scan_upload_sessions SET reserved_bytes=reserved_bytes+?
    WHERE upload_id=? AND user_id=? AND lock_token=? AND state='scanning' AND lease_until>?
    AND ${generationSql} AND (? IS NULL OR ? + ? + ${STORAGE_RESERVED_SQL} <= ?) RETURNING upload_id`)
    .bind(bytes,s.uploadId,s.userId,s.token,Date.now(),s.userId,a.generation,a.cap,a.bytes,bytes,s.userId,s.userId,s.userId,a.cap).first());
  s.reservedBytes=(s.reservedBytes??0)+bytes;
}

export async function finishScan(env: Env, s: ScanLease): Promise<void> {
  await assertScanLease(env, s);
  const row = await env.DB.prepare('SELECT raw_key,raw_bytes FROM scan_upload_sessions WHERE upload_id=? AND lock_token=?').bind(s.uploadId,s.token).first<{ raw_key: string; raw_bytes: number }>();
  if (row?.raw_key) await env.SOUNDS.delete(row.raw_key);
  const updated = await env.DB.prepare(`UPDATE scan_upload_sessions SET reserved_bytes=reserved_bytes-raw_bytes,raw_bytes=0,raw_key='',state='ready',lock_token='',lease_until=0
    WHERE upload_id=? AND user_id=? AND lock_token=? AND state='scanning' AND lease_until>? RETURNING upload_id`)
    .bind(s.uploadId,s.userId,s.token,Date.now()).first();
  if (!updated) throw fail(409, '上传任务已被清理，请重新上传');
  s.rawKey='';s.reservedBytes=Math.max(0,(s.reservedBytes??0)-(row?.raw_bytes??0));
}

/** 无主旧清单和别人的UUID一律不可使用；预读不锁定、不改变状态。 */
export async function readOwnedScan(env: Env, userId: number, uploadId: string): Promise<{ uploadId: string } | null> {
  await ensureScanSchema(env);
  const row = await env.DB.prepare("SELECT upload_id FROM scan_upload_sessions WHERE upload_id=? AND user_id=? AND state='ready' AND expires_at>?")
    .bind(uploadId,userId,Date.now()).first();
  return row ? { uploadId } : null;
}

export async function claimScanForUse(env: Env, user: { id: number; role?: string }, uploadId: string, additionalPersistentBytes: number): Promise<ScanLease> {
  if (!Number.isSafeInteger(additionalPersistentBytes) || additionalPersistentBytes < 0) throw fail(422, '存储字节数不合法');
  await ensureScanSchema(env);
  const existing = await env.DB.prepare('SELECT state,expires_at FROM scan_upload_sessions WHERE upload_id=? AND user_id=?').bind(uploadId,user.id).first<ScanRow>();
  if (!existing || existing.expires_at <= Date.now()) throw fail(422, '上传已过期或不存在，请重新上传');
  if (existing.state !== 'ready') throw fail(409, '上传任务正在处理，请稍后重试');
  const token = crypto.randomUUID(); const now = Date.now();
  const row = await retryAdmission(env, user, a => env.DB.prepare(`UPDATE scan_upload_sessions
    SET state='consuming',lock_token=?,lease_until=?,promotion_bytes=?,reserved_bytes=reserved_bytes+?
    WHERE upload_id=? AND user_id=? AND state='ready' AND expires_at>?
    AND ${generationSql} AND (? IS NULL OR ? + ? + ${STORAGE_RESERVED_SQL} <= ?) RETURNING *`)
    .bind(token,now+LEASE_MS,additionalPersistentBytes,additionalPersistentBytes,uploadId,user.id,now,user.id,a.generation,
      a.cap,a.bytes,additionalPersistentBytes,user.id,user.id,user.id,a.cap).first<ScanRow>());
  return leaseOf(row);
}

export async function rollbackScanUse(env: Env, s: ScanLease): Promise<void> {
  await invalidateUserStorage(env, s.userId);
  const row = await env.DB.prepare(`UPDATE scan_upload_sessions SET reserved_bytes=reserved_bytes-promotion_bytes,promotion_bytes=0,state='ready',lock_token='',lease_until=0
    WHERE upload_id=? AND user_id=? AND lock_token=? AND state='consuming' RETURNING upload_id`).bind(s.uploadId,s.userId,s.token).first();
  if (!row) throw fail(409, '上传任务已被清理');
}

async function cleanLocked(env: Env, s: ScanLease): Promise<boolean> {
  try {
    for (let page = 0; page < 3; page++) {
      const current = await env.DB.prepare("SELECT raw_key FROM scan_upload_sessions WHERE upload_id=? AND user_id=? AND lock_token=? AND state='cleanup'")
        .bind(s.uploadId,s.userId,s.token).first<{ raw_key: string }>();
      if (!current) throw fail(409, '上传任务已由其他请求清理');
      const files = await env.SOUNDS.list({ prefix: `tmp/${s.uploadId}/`, limit: 100 });
      if (files.objects.length) await env.SOUNDS.delete(files.objects.map(o => o.key));
      if (files.truncated) continue;
      if (current.raw_key) await env.SOUNDS.delete(current.raw_key);
      await env.SOUNDS.delete(`tmp-meta/${s.uploadId}.json`);
      await env.DB.prepare("DELETE FROM scan_upload_sessions WHERE upload_id=? AND user_id=? AND lock_token=? AND state='cleanup'").bind(s.uploadId,s.userId,s.token).run();
      return true;
    }
    await env.DB.prepare("UPDATE scan_upload_sessions SET lease_until=0 WHERE upload_id=? AND lock_token=? AND state='cleanup'").bind(s.uploadId,s.token).run();
    return false;
  } catch (err) {
    await env.DB.prepare("UPDATE scan_upload_sessions SET lease_until=0 WHERE upload_id=? AND lock_token=? AND state='cleanup'").bind(s.uploadId,s.token).run().catch(() => {});
    console.error('[scan] cleanup failed; reservation retained', err);
    throw fail(503, '上传清理暂时失败，请稍后重试');
  }
}

export async function finishScanUse(env: Env, s: ScanLease): Promise<void> {
  await invalidateUserStorage(env, s.userId);
  const row = await env.DB.prepare(`UPDATE scan_upload_sessions SET state='cleanup',reserved_bytes=reserved_bytes-promotion_bytes,promotion_bytes=0
    WHERE upload_id=? AND user_id=? AND lock_token=? AND state IN ('consuming','cleanup') RETURNING upload_id`).bind(s.uploadId,s.userId,s.token).first();
  if (!row) throw fail(409, '上传任务已被清理');
  await cleanLocked(env, s);
}

export async function cancelScanSession(env: Env, userId: number, uploadId: string): Promise<void> {
  await ensureScanSchema(env);
  const token = crypto.randomUUID(); const now = Date.now();
  const row = await env.DB.prepare(`UPDATE scan_upload_sessions SET state='cleanup',lock_token=?,lease_until=?
    WHERE upload_id=? AND user_id=? AND (state='ready' OR (state IN ('scanning','consuming','cleanup') AND lease_until<=?)) RETURNING *`)
    .bind(token,now+LEASE_MS,uploadId,userId,now).first<ScanRow>();
  if (!row) {
    const exists = await env.DB.prepare('SELECT 1 FROM scan_upload_sessions WHERE upload_id=? AND user_id=?').bind(uploadId,userId).first();
    throw fail(exists ? 409 : 404, exists ? '上传任务正在处理，请稍后重试' : '上传任务不存在');
  }
  if(row.promotion_bytes>0)await invalidateUserStorage(env,userId);
  await cleanLocked(env, leaseOf(row));
}

/** 扫描失败请求仍持有自己的token，可直接进入清理，不等租约。 */
export async function abortScanLease(env: Env, s: ScanLease): Promise<void> {
  if(s.cleaned)return;
  let row = await env.DB.prepare("UPDATE scan_upload_sessions SET state='cleanup' WHERE upload_id=? AND user_id=? AND lock_token=? AND state IN ('scanning','cleanup') RETURNING upload_id")
    .bind(s.uploadId,s.userId,s.token).first();
  if(!row){
    // R2写入可能迟于过期回收。UUID不复用；复建自己的清理账本，防止迟到文件无主。
    const now=Date.now();
    row=await env.DB.prepare(`INSERT OR IGNORE INTO scan_upload_sessions
      (upload_id,user_id,raw_key,raw_bytes,reserved_bytes,created_at,expires_at,state,lock_token,lease_until)
      VALUES(?,?,?,0,?,?,?,'cleanup',?,?) RETURNING upload_id`)
      .bind(s.uploadId,s.userId,s.rawKey??'',s.reservedBytes??0,now,now,s.token,now+LEASE_MS).first();
  }
  if (row) s.cleaned=await cleanLocked(env, s);
}

export async function cleanupExpiredScanSessions(env: Env, now = Date.now()): Promise<void> {
  await ensureScanSchema(env);
  const rows = await env.DB.prepare(`SELECT upload_id FROM scan_upload_sessions WHERE (state='ready' AND expires_at<=?)
    OR (state IN ('scanning','consuming','cleanup') AND lease_until<=?) ORDER BY expires_at LIMIT 20`).bind(now,now).all<{ upload_id: string }>();
  for (const s of rows.results) {
    const row = await env.DB.prepare(`UPDATE scan_upload_sessions SET state='cleanup',lock_token=?,lease_until=? WHERE upload_id=?
      AND ((state='ready' AND expires_at<=?) OR (state IN ('scanning','consuming','cleanup') AND lease_until<=?)) RETURNING *`)
      .bind(crypto.randomUUID(),now+LEASE_MS,s.upload_id,now,now).first<ScanRow>();
    if (row) {
      // 原包／解压文件的回收没有改变持久库，不能因此反复失效昂贵的R2用量扫描。
      if(row.promotion_bytes>0)await invalidateUserStorage(env,row.user_id);
      await cleanLocked(env,leaseOf(row)).catch(() => {});
    }
  }
}

export async function reservePersistentWrite(env: Env, user: { id: number; role?: string }, bytes: number): Promise<WriteReservation> {
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw fail(422, '存储字节数不合法');
  const token = crypto.randomUUID(); const now = Date.now();
  await retryAdmission(env,user,a => env.DB.prepare(`INSERT INTO storage_write_reservations(token,user_id,bytes,created_at,expires_at)
    SELECT ?,?,?,?,? WHERE ${generationSql} AND (? IS NULL OR ? + ? + ${STORAGE_RESERVED_SQL} <= ?) RETURNING token`)
    .bind(token,user.id,bytes,now,now+SCAN_TTL_MS,user.id,a.generation,a.cap,a.bytes,bytes,user.id,user.id,user.id,a.cap).first());
  return { token, userId: user.id };
}
export async function assertPersistentWrite(env: Env, s: WriteReservation): Promise<void> {
  const row = await env.DB.prepare('SELECT 1 FROM storage_write_reservations WHERE token=? AND user_id=? AND expires_at>?').bind(s.token,s.userId,Date.now()).first();
  if (!row) throw fail(409,'存储写入任务已过期，请重试');
}
export async function finishPersistentWrite(env: Env, s: WriteReservation): Promise<void> {
  await invalidateUserStorage(env,s.userId);
  // 先重算并落入新generation缓存，再释放，避免持久写入尚未进入容量账本。
  await storageAdmissionSnapshot(env,s.userId);
  await env.DB.prepare('DELETE FROM storage_write_reservations WHERE token=? AND user_id=?').bind(s.token,s.userId).run();
}
export const rollbackPersistentWrite = finishPersistentWrite;

export async function cleanupExpiredPersistentWrites(env: Env, now = Date.now()): Promise<void> {
  await ensureScanSchema(env);
  const rows = await env.DB.prepare('SELECT token,user_id FROM storage_write_reservations WHERE expires_at<=? ORDER BY expires_at LIMIT 20').bind(now).all<{ token: string; user_id: number }>();
  const users=new Map<number,string[]>();
  for(const row of rows.results){const list=users.get(row.user_id)??[];list.push(row.token);users.set(row.user_id,list);}
  for(const[userId,tokens]of users){
    await invalidateUserStorage(env,userId);await storageAdmissionSnapshot(env,userId);
    await env.DB.prepare(`DELETE FROM storage_write_reservations WHERE user_id=? AND expires_at<=?
      AND token IN (${tokens.map(()=>'?').join(',')})`).bind(userId,now,...tokens).run();
  }
}
