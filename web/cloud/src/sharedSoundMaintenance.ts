/** Explicit, resumable physical deduplication of all known library R2 namespaces.
 * Run with the RAW binding. Replacing an old audio body with a CAS-written small
 * reference releases that physical copy without changing any logical URL.
 * Canonical objects are never deleted: online writers are not globally fenced.
 */
import type { Env } from './env';
import { ensureSchemaOnce } from './schemaOnce';
import { AUDIO_RE } from './zipGuard';
import { SHARED_SOUND_PREFIX, migrateSharedSoundObject, readSharedSoundRefMetadata } from './sharedSoundStorage';

const JOB = 'all-known-libraries';
const LEASE_MS = 120_000;
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS shared_sound_maintenance_job (
    job_key TEXT PRIMARY KEY,pass_id TEXT NOT NULL DEFAULT '',phase TEXT NOT NULL DEFAULT 'new',
    position INTEGER NOT NULL DEFAULT 0,object_cursor TEXT NOT NULL DEFAULT '',
    lease_token TEXT NOT NULL DEFAULT '',lease_until INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL DEFAULT 0,completed_at INTEGER,
    before_bytes INTEGER NOT NULL DEFAULT 0,after_bytes INTEGER NOT NULL DEFAULT 0,
    before_objects INTEGER NOT NULL DEFAULT 0,after_objects INTEGER NOT NULL DEFAULT 0,
    before_canonical_bytes INTEGER NOT NULL DEFAULT 0,after_canonical_bytes INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS shared_sound_maintenance_prefixes (
    pass_id TEXT NOT NULL,ordinal INTEGER NOT NULL,prefix TEXT NOT NULL,
    PRIMARY KEY(pass_id,ordinal),UNIQUE(pass_id,prefix))`,
  `CREATE TABLE IF NOT EXISTS shared_sound_maintenance_files (
    pass_id TEXT NOT NULL,object_key TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',
    prior_physical_bytes INTEGER NOT NULL,prior_etag TEXT NOT NULL,was_raw INTEGER NOT NULL,
    after_pointer_bytes INTEGER,sha256 TEXT,size INTEGER,migrated INTEGER NOT NULL DEFAULT 0,
    failure_count INTEGER NOT NULL DEFAULT 0,next_attempt_at INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,updated_at INTEGER NOT NULL,
    PRIMARY KEY(pass_id,object_key))`,
  `CREATE INDEX IF NOT EXISTS idx_shared_sound_maintenance_retry
    ON shared_sound_maintenance_files(pass_id,state,next_attempt_at)`,
  `CREATE TABLE IF NOT EXISTS shared_sound_maintenance_references (
    pass_id TEXT NOT NULL,sha256 TEXT NOT NULL,PRIMARY KEY(pass_id,sha256))`,
  `CREATE TABLE IF NOT EXISTS shared_sound_maintenance_canonical (
    pass_id TEXT NOT NULL,sha256 TEXT NOT NULL,size INTEGER NOT NULL,PRIMARY KEY(pass_id,sha256))`,
] as const;
type Phase = 'new' | 'before' | 'migrate' | 'retry' | 'after' | 'complete';
interface JobRow {
  pass_id: string; phase: Phase; position: number; object_cursor: string;
  lease_token: string; lease_until: number; started_at: number; completed_at: number | null;
  before_bytes: number; after_bytes: number; before_objects: number; after_objects: number;
  before_canonical_bytes: number; after_canonical_bytes: number;
}
interface PrefixRow { ordinal: number; prefix: string }
interface ItemRow { object_key: string; was_raw: number; failure_count: number }
export interface SharedSoundMaintenanceStatus {
  jobId: string | null; phase: Phase | 'idle'; complete: boolean; startedAt: number | null; completedAt: number | null;
  prefixCount: number; prefixPosition: number; objectCursor: string;
  totals: { recorded: number; migrated: number; alreadyShared: number; missing: number; pending: number; failed: number; nextAttemptAt: number | null };
  physical: {
    beforeBytes: number; afterBytes: number | null; netBytesFreed: number | null;
    beforeObjects: number; afterObjects: number | null; canonicalBeforeBytes: number; canonicalAfterBytes: number | null;
    replacedOriginalBytes: number; pointerBytesWritten: number;
    consistency: 'observed-not-atomic';
  };
  gc: { mode: 'retain-unverified'; auditComplete: boolean; candidateCount: number; candidateBytes: number; deletedCanonical: 0 };
}
export interface SharedSoundMaintenanceOptions {
  limit?: number; maxMs?: number;
  /** Omit ledger-wide totals and GC summaries from bounded per-batch responses. */
  summaries?: boolean;
  /** Caller may register attribution only when this key is still a current live file. */
  onIndexed?: (file: { key: string; sha256: string; size: number; migrated: boolean }) => Promise<void>;
}
interface SharedSoundMaintenanceWork {
  attempted: number; migrated: number; failed: number; scanned: number; skipped: boolean;
}
export interface SharedSoundMaintenanceRun extends SharedSoundMaintenanceStatus, SharedSoundMaintenanceWork {}
/** Only persisted job state; no full-pass counts or savings are implied. */
export interface SharedSoundMaintenanceProgress {
  summaries: false;
  jobId: string | null; phase: Phase | 'idle'; complete: boolean; startedAt: number | null; completedAt: number | null;
  prefixPosition: number; objectCursor: string; leaseUntil: number;
}
export interface SharedSoundMaintenanceLightRun extends SharedSoundMaintenanceProgress, SharedSoundMaintenanceWork {}
const leaseLost = () => Object.assign(new Error('shared sound maintenance lease lost'), { leaseLost: true });
const ensureSchema = (db: D1Database) => ensureSchemaOnce(db, 'shared-sound-maintenance', 1, SCHEMA);
const readJob = (db: D1Database) => db.prepare('SELECT * FROM shared_sound_maintenance_job WHERE job_key=?').bind(JOB).first<JobRow>();

/** Safe for frequent guards/recovery: one primary-key job lookup, no inventories. */
export async function sharedSoundMaintenanceProgress(db: D1Database): Promise<SharedSoundMaintenanceProgress> {
  await ensureSchema(db);
  const job = await readJob(db);
  return {
    summaries: false, jobId: job?.pass_id || null, phase: job?.phase ?? 'idle', complete: job?.phase === 'complete',
    startedAt: job?.started_at || null, completedAt: job?.completed_at ?? null,
    prefixPosition: job?.position ?? 0, objectCursor: job?.object_cursor ?? '', leaseUntil: job?.lease_until ?? 0,
  };
}

export async function sharedSoundMaintenanceStatus(db: D1Database): Promise<SharedSoundMaintenanceStatus> {
  await ensureSchema(db);
  const job = await readJob(db);
  const pass = job?.pass_id ?? '';
  const counts = await db.prepare(`SELECT COUNT(*) AS recorded,
    COALESCE(SUM(CASE WHEN state='complete' AND migrated=1 THEN 1 ELSE 0 END),0) AS migrated,
    COALESCE(SUM(CASE WHEN state='complete' AND migrated=0 THEN 1 ELSE 0 END),0) AS already_shared,
    COALESCE(SUM(CASE WHEN state IN ('missing','excluded') THEN 1 ELSE 0 END),0) AS missing,
    COALESCE(SUM(CASE WHEN state IN ('pending','retry') THEN 1 ELSE 0 END),0) AS pending,
    COALESCE(SUM(CASE WHEN state='retry' THEN 1 ELSE 0 END),0) AS failed,
    MIN(CASE WHEN state IN ('pending','retry') THEN next_attempt_at END) AS next_attempt,
    COALESCE(SUM(CASE WHEN state='complete' AND migrated=1 THEN prior_physical_bytes ELSE 0 END),0) AS replaced,
    COALESCE(SUM(CASE WHEN state='complete' AND migrated=1 THEN after_pointer_bytes ELSE 0 END),0) AS pointers
    FROM shared_sound_maintenance_files WHERE pass_id=?`).bind(pass)
    .first<{ recorded: number; migrated: number; already_shared: number; missing: number; pending: number; failed: number; next_attempt: number | null; replaced: number; pointers: number }>();
  const prefixes = await db.prepare('SELECT COUNT(*) AS n FROM shared_sound_maintenance_prefixes WHERE pass_id=?').bind(pass).first<{ n: number }>();
  const orphan = await db.prepare(`SELECT COUNT(*) AS n,COALESCE(SUM(c.size),0) AS bytes FROM shared_sound_maintenance_canonical c
    WHERE c.pass_id=? AND NOT EXISTS(SELECT 1 FROM shared_sound_maintenance_references r WHERE r.pass_id=c.pass_id AND r.sha256=c.sha256)`)
    .bind(pass).first<{ n: number; bytes: number }>();
  const complete = job?.phase === 'complete';
  return {
    jobId: pass || null, phase: job?.phase ?? 'idle', complete,
    startedAt: job?.started_at || null, completedAt: job?.completed_at ?? null,
    prefixCount: prefixes?.n ?? 0, prefixPosition: job?.position ?? 0, objectCursor: job?.object_cursor ?? '',
    totals: { recorded: counts?.recorded ?? 0, migrated: counts?.migrated ?? 0, alreadyShared: counts?.already_shared ?? 0,
      missing: counts?.missing ?? 0, pending: counts?.pending ?? 0, failed: counts?.failed ?? 0, nextAttemptAt: counts?.next_attempt ?? null },
    physical: { beforeBytes: job?.before_bytes ?? 0, afterBytes: complete ? job!.after_bytes : null,
      netBytesFreed: complete ? job!.before_bytes - job!.after_bytes : null,
      beforeObjects: job?.before_objects ?? 0, afterObjects: complete ? job!.after_objects : null,
      canonicalBeforeBytes: job?.before_canonical_bytes ?? 0, canonicalAfterBytes: complete ? job!.after_canonical_bytes : null,
      replacedOriginalBytes: counts?.replaced ?? 0, pointerBytesWritten: counts?.pointers ?? 0,
      consistency: 'observed-not-atomic' },
    gc: { mode: 'retain-unverified', auditComplete: complete, candidateCount: orphan?.n ?? 0, candidateBytes: orphan?.bytes ?? 0, deletedCanonical: 0 },
  };
}

/** Explicit start creates a fresh pass only after the prior pass completed. */
export async function startSharedSoundMaintenance(env: Env): Promise<SharedSoundMaintenanceStatus> {
  await startSharedSoundMaintenanceJob(env);
  return sharedSoundMaintenanceStatus(env.DB);
}

/** The same guarded start, without forcing a full status read for a lite step. */
async function startSharedSoundMaintenanceJob(env: Env): Promise<void> {
  const db = env.DB;
  await ensureSchema(db);
  await db.prepare('INSERT OR IGNORE INTO shared_sound_maintenance_job(job_key) VALUES(?)').bind(JOB).run();
  const token = crypto.randomUUID(), now = Date.now();
  const claim = await db.prepare(`UPDATE shared_sound_maintenance_job SET lease_token=?,lease_until=?
    WHERE job_key=? AND phase IN ('new','complete') AND lease_until<=?`).bind(token, now + LEASE_MS, JOB, now).run();
  if (Number(claim.meta.changes) !== 1) return;
  try {
    const libraries = (await db.prepare('SELECT id,is_system,sound_storage FROM libraries ORDER BY id')
      .all<{ id: number; is_system: number; sound_storage: string | null }>()).results;
    const names = new Set<string>([SHARED_SOUND_PREFIX]);
    for (const lib of libraries) {
      if (!Number.isSafeInteger(lib.id) || lib.id < 1) continue;
      names.add(`community/${lib.id}/`);
      if (lib.sound_storage === 'sounds') names.add('sounds/');
      if (lib.is_system) names.add('extra/');
    }
    const pass = crypto.randomUUID(), prefixes = [...names].sort();
    for (let i = 0; i < prefixes.length; i += 50) {
      await db.batch(prefixes.slice(i, i + 50).map((prefix, n) => db.prepare(
        'INSERT INTO shared_sound_maintenance_prefixes(pass_id,ordinal,prefix) VALUES(?,?,?)').bind(pass, i + n, prefix)));
    }
    const commit = await db.prepare(`UPDATE shared_sound_maintenance_job SET pass_id=?,phase='before',position=0,object_cursor='',
      started_at=?,completed_at=NULL,before_bytes=0,after_bytes=0,before_objects=0,after_objects=0,
      before_canonical_bytes=0,after_canonical_bytes=0 WHERE job_key=? AND lease_token=? AND lease_until>?`)
      .bind(pass, now, JOB, token, Date.now()).run();
    if (Number(commit.meta.changes) !== 1) throw leaseLost();
  } finally {
    await db.prepare("UPDATE shared_sound_maintenance_job SET lease_token='',lease_until=0 WHERE job_key=? AND lease_token=?").bind(JOB, token).run();
  }
}

function validAudioKey(key: string, prefix: string): boolean {
  return key.startsWith(prefix) && AUDIO_RE.test(key) && !key.includes('\\') && ![...key].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
    && key.split('/').every(part => part && part !== '.' && part !== '..')
    && !key.slice(prefix.length).startsWith('_index/');
}
const canonicalSha = (key: string): string | null => key.startsWith(SHARED_SOUND_PREFIX)
  && /^[a-f0-9]{64}$/.test(key.slice(SHARED_SOUND_PREFIX.length)) ? key.slice(SHARED_SOUND_PREFIX.length) : null;

async function prefixStillKnown(db: D1Database, prefix: string): Promise<boolean> {
  if (prefix === SHARED_SOUND_PREFIX) return true;
  if (prefix === 'sounds/') return !!await db.prepare("SELECT 1 FROM libraries WHERE sound_storage='sounds' LIMIT 1").first();
  if (prefix === 'extra/') return !!await db.prepare('SELECT 1 FROM libraries WHERE is_system=1 LIMIT 1').first();
  const id = /^community\/([1-9]\d*)\/$/.exec(prefix)?.[1];
  return !!id && !!await db.prepare('SELECT 1 FROM libraries WHERE id=?').bind(Number(id)).first();
}

/** Each invocation is bounded; the persisted lexical R2 cursor resumes at the
 * last fully processed object, including when a time budget ends mid-page.
 * Prefix snapshots deliberately exclude deleted-library residue and other apps.
 */
export function runSharedSoundMaintenance(env: Env, options: SharedSoundMaintenanceOptions & { summaries: false }): Promise<SharedSoundMaintenanceLightRun>;
export function runSharedSoundMaintenance(env: Env, options?: SharedSoundMaintenanceOptions & { summaries?: true }): Promise<SharedSoundMaintenanceRun>;
export function runSharedSoundMaintenance(env: Env, options: SharedSoundMaintenanceOptions): Promise<SharedSoundMaintenanceRun | SharedSoundMaintenanceLightRun>;
export async function runSharedSoundMaintenance(env: Env, options: SharedSoundMaintenanceOptions = {}): Promise<SharedSoundMaintenanceRun | SharedSoundMaintenanceLightRun> {
  const db = env.DB;
  await ensureSchema(db);
  const initial = await readJob(db);
  if (!initial || initial.phase === 'new') await startSharedSoundMaintenanceJob(env);
  const work = { attempted: 0, migrated: 0, failed: 0, scanned: 0, skipped: false };
  const result = async () => options.summaries === false
    ? { ...await sharedSoundMaintenanceProgress(db), ...work }
    : { ...await sharedSoundMaintenanceStatus(db), ...work };
  const limit = Math.max(1, Math.min(200, Math.trunc(Number.isFinite(options.limit) ? options.limit! : 16)));
  const maxMs = Math.max(1, Math.min(25_000, Math.trunc(Number.isFinite(options.maxMs) ? options.maxMs! : 20_000)));
  const started = Date.now(), token = crypto.randomUUID();
  const claim = await db.prepare(`UPDATE shared_sound_maintenance_job SET lease_token=?,lease_until=?
    WHERE job_key=? AND phase NOT IN ('new','complete') AND lease_until<=?`).bind(token, started + LEASE_MS, JOB, started).run();
  if (Number(claim.meta.changes) !== 1) { work.skipped = true; return result(); }
  const renew = async () => {
    const result = await db.prepare('UPDATE shared_sound_maintenance_job SET lease_until=? WHERE job_key=? AND lease_token=? AND lease_until>?')
      .bind(Date.now() + LEASE_MS, JOB, token, Date.now()).run();
    if (Number(result.meta.changes) !== 1) throw leaseLost();
  };
  const guard = `EXISTS(SELECT 1 FROM shared_sound_maintenance_job WHERE job_key=? AND pass_id=? AND lease_token=? AND lease_until>?)`;
  const advance = async (job: JobRow, cursor: string, position = job.position) => {
    const result = await db.prepare(`UPDATE shared_sound_maintenance_job SET object_cursor=?,position=?
      WHERE job_key=? AND pass_id=? AND lease_token=? AND lease_until>?`)
      .bind(cursor, position, JOB, job.pass_id, token, Date.now()).run();
    if (Number(result.meta.changes) !== 1) throw leaseLost();
  };
  const changePhase = async (job: JobRow, phase: Phase) => {
    const result = await db.prepare(`UPDATE shared_sound_maintenance_job SET phase=?,position=0,object_cursor='',
      completed_at=CASE WHEN ?='complete' THEN ? ELSE NULL END WHERE job_key=? AND pass_id=? AND lease_token=? AND lease_until>?`)
      .bind(phase, phase, Date.now(), JOB, job.pass_id, token, Date.now()).run();
    if (Number(result.meta.changes) !== 1) throw leaseLost();
  };
  const processKey = async (job: JobRow, key: string) => {
    await renew();
    work.attempted++;
    const prefix = key.startsWith('community/') ? /^community\/[1-9]\d*\//.exec(key)?.[0] : key.startsWith('sounds/') ? 'sounds/' : 'extra/';
    if (!prefix || !validAudioKey(key, prefix)) throw new Error('Invalid maintenance object path');
    const previous = await db.prepare('SELECT object_key,was_raw,failure_count FROM shared_sound_maintenance_files WHERE pass_id=? AND object_key=?')
      .bind(job.pass_id, key).first<ItemRow>();
    await db.prepare(`INSERT OR IGNORE INTO shared_sound_maintenance_files
      (pass_id,object_key,prior_physical_bytes,prior_etag,was_raw,updated_at) SELECT ?,?,0,'',0,? WHERE ${guard}`)
      .bind(job.pass_id, key, Date.now(), JOB, job.pass_id, token, Date.now()).run();
    try {
      const before = await env.SOUNDS.head(key);
      if (!before || !await prefixStillKnown(db, prefix)) {
        await db.prepare(`UPDATE shared_sound_maintenance_files SET state=?,last_error=NULL,next_attempt_at=0,updated_at=?
          WHERE pass_id=? AND object_key=? AND ${guard}`)
          .bind(before ? 'excluded' : 'missing', Date.now(), job.pass_id, key, JOB, job.pass_id, token, Date.now()).run();
        return;
      }
      await db.prepare(`UPDATE shared_sound_maintenance_files SET prior_physical_bytes=?,prior_etag=?,was_raw=?,updated_at=?
        WHERE pass_id=? AND object_key=? AND prior_etag='' AND ${guard}`)
        .bind(before.size, before.etag, readSharedSoundRefMetadata(before.customMetadata) ? 0 : 1, Date.now(), job.pass_id, key, JOB, job.pass_id, token, Date.now()).run();
      await renew();
      const content = await migrateSharedSoundObject(env.SOUNDS, key);
      if (!content) throw new Error('Object changed during conditional migration');
      await renew();
      const after = await env.SOUNDS.head(key), ref = readSharedSoundRefMetadata(after?.customMetadata);
      if (!after || !ref || ref.sha256 !== content.sha256 || ref.size !== content.size) throw new Error('Object changed after migration');
      await options.onIndexed?.({ key, ...content });
      await renew();
      const result = await db.prepare(`UPDATE shared_sound_maintenance_files SET state='complete',sha256=?,size=?,after_pointer_bytes=?,
        migrated=CASE WHEN was_raw=1 OR ?=1 THEN 1 ELSE migrated END,failure_count=0,next_attempt_at=0,last_error=NULL,updated_at=?
        WHERE pass_id=? AND object_key=? AND ${guard}`)
        .bind(content.sha256, content.size, after.size, content.migrated ? 1 : 0, Date.now(), job.pass_id, key, JOB, job.pass_id, token, Date.now()).run();
      if (Number(result.meta.changes) !== 1) throw leaseLost();
      if (content.migrated) work.migrated++;
    } catch (error) {
      if ((error as { leaseLost?: boolean }).leaseLost) throw error;
      await renew();
      const failures = (previous?.failure_count ?? 0) + 1;
      const retry = Date.now() + Math.min(30_000 * 2 ** Math.min(failures - 1, 7), 3_600_000);
      // Only controlled summaries enter the durable audit, never upstream bodies.
      const result = await db.prepare(`UPDATE shared_sound_maintenance_files SET state='retry',failure_count=?,next_attempt_at=?,
        last_error='sound migration unavailable',updated_at=? WHERE pass_id=? AND object_key=? AND ${guard}`)
        .bind(failures, retry, Date.now(), job.pass_id, key, JOB, job.pass_id, token, Date.now()).run();
      if (Number(result.meta.changes) !== 1) throw error;
      work.failed++;
    }
  };
  try {
    while (work.scanned < limit && Date.now() - started < maxMs) {
      await renew();
      const job = (await readJob(db))!;
      if (job.lease_token !== token) throw leaseLost();
      if (job.phase === 'complete') break;
      if (job.phase === 'retry') {
        const rows = (await db.prepare(`SELECT object_key FROM shared_sound_maintenance_files WHERE pass_id=? AND state IN ('pending','retry')
          AND next_attempt_at<=? ORDER BY next_attempt_at,object_key LIMIT ?`)
          .bind(job.pass_id, Date.now(), limit - work.scanned).all<{ object_key: string }>()).results;
        if (!rows.length) {
          const waiting = await db.prepare("SELECT 1 FROM shared_sound_maintenance_files WHERE pass_id=? AND state IN ('pending','retry') LIMIT 1").bind(job.pass_id).first();
          if (!waiting) await changePhase(job, 'after');
          break;
        }
        for (const row of rows) {
          if (Date.now() - started >= maxMs) break;
          await processKey(job, row.object_key); work.scanned++;
        }
        continue;
      }
      const entry = await db.prepare('SELECT ordinal,prefix FROM shared_sound_maintenance_prefixes WHERE pass_id=? AND ordinal=?')
        .bind(job.pass_id, job.position).first<PrefixRow>();
      if (!entry) {
        await changePhase(job, job.phase === 'before' ? 'migrate' : job.phase === 'migrate' ? 'retry' : 'complete');
        break;
      }
      if (!await prefixStillKnown(db, entry.prefix) || (job.phase === 'migrate' && entry.prefix === SHARED_SOUND_PREFIX)) {
        await advance(job, '', job.position + 1); continue;
      }
      const page = await env.SOUNDS.list({ prefix: entry.prefix, ...(job.object_cursor ? { startAfter: job.object_cursor } : {}),
        limit: limit - work.scanned, include: ['customMetadata'] });
      if (!page.objects.length && page.truncated) throw new Error('R2 returned an empty truncated maintenance page');
      if (job.phase === 'migrate') {
        let processed = 0;
        for (const object of page.objects) {
          if (Date.now() - started >= maxMs) break;
          if (validAudioKey(object.key, entry.prefix)) await processKey(job, object.key);
          await advance(job, object.key); work.scanned++; processed++;
        }
        if (processed === page.objects.length && !page.truncated) await advance(job, '', job.position + 1);
      } else {
        let bytes = 0, count = 0, canonicalBytes = 0;
        const records: D1PreparedStatement[] = [];
        for (const object of page.objects) {
          const sha = entry.prefix === SHARED_SOUND_PREFIX ? canonicalSha(object.key) : null;
          if (entry.prefix === SHARED_SOUND_PREFIX ? !sha : !validAudioKey(object.key, entry.prefix)) continue;
          bytes += object.size; count++;
          if (sha) canonicalBytes += object.size;
          if (job.phase === 'after') {
            if (sha) records.push(db.prepare('INSERT OR REPLACE INTO shared_sound_maintenance_canonical(pass_id,sha256,size) VALUES(?,?,?)').bind(job.pass_id, sha, object.size));
            else {
              const ref = readSharedSoundRefMetadata(object.customMetadata);
              if (ref) records.push(db.prepare('INSERT OR IGNORE INTO shared_sound_maintenance_references(pass_id,sha256) VALUES(?,?)').bind(job.pass_id, ref.sha256));
            }
          }
        }
        for (let i = 0; i < records.length; i += 50) await db.batch(records.slice(i, i + 50));
        const field = job.phase === 'before' ? 'before' : 'after';
        const result = await db.prepare(`UPDATE shared_sound_maintenance_job SET ${field}_bytes=${field}_bytes+?,${field}_objects=${field}_objects+?,
          ${field}_canonical_bytes=${field}_canonical_bytes+?,position=?,object_cursor=?
          WHERE job_key=? AND pass_id=? AND lease_token=? AND lease_until>?`)
          .bind(bytes, count, canonicalBytes, page.truncated ? job.position : job.position + 1,
            page.truncated ? page.objects.at(-1)!.key : '', JOB, job.pass_id, token, Date.now()).run();
        if (Number(result.meta.changes) !== 1) throw leaseLost();
        work.scanned += page.objects.length;
      }
    }
  } catch (error) {
    if (!(error as { leaseLost?: boolean }).leaseLost) throw error;
    work.skipped = true;
  } finally {
    await db.prepare("UPDATE shared_sound_maintenance_job SET lease_token='',lease_until=0 WHERE job_key=? AND lease_token=?").bind(JOB, token).run();
  }
  return result();
}
