/** Bounded live-library migration. Historical snapshots keep their existing read paths. */
import { OFFICIAL_STABLE_SOUNDS, STABLE_BASE_URL, STABLE_INDEX_PREFIX } from '../../src/lib/officialStable';
import { libraryFileKey, registeredLibraryLiveEntries } from './libraryStorage';
import { ensureSchemaOnce } from './schemaOnce';
import { migrateSharedSoundObject, readSharedSoundRefMetadata, sha256 } from './sharedSoundStorage';
import type { Env } from './env';

const BATCH_SIZE = 8;
const LEASE_MS = 120_000;
const MAX_STATIC_BYTES = 1024 * 1024;
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sound_content_backfill_job (
    job_key TEXT PRIMARY KEY, cursor_id INTEGER NOT NULL DEFAULT 0,
    lease_token TEXT NOT NULL DEFAULT '', lease_until INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS sound_content_backfill_files (
    file_id INTEGER PRIMARY KEY, object_key TEXT NOT NULL, sha256 TEXT,
    next_attempt_at INTEGER NOT NULL DEFAULT 0, failure_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT, updated_at INTEGER NOT NULL DEFAULT 0, raw_etag TEXT)`,
] as const;

export interface IndexedSoundContent {
  fileId: number; libraryId: number; path: string; key: string; size: number; sha256: string; legacy?:boolean;
}
interface RegisteredFile {
  file_id: number; library_id: number; path: string; size: number;
  sound_storage: string | null; active_prefix: string | null; is_system: number;
}
export interface SoundContentBackfillBatchResult {
  attempted: number; succeeded: number; migrated: number; failed: number; changed: number; unchanged: number; skipped: boolean;
}
export interface SoundContentBackfillResult extends SoundContentBackfillBatchResult {
  registered: number; indexed: number; pending: number; complete: boolean;
}
export interface SoundContentBackfillLightResult extends SoundContentBackfillBatchResult {
  cursor: number; leaseUntil: number;
  /** The keyset traversal observed an empty page and reset its cursor, not a global completion claim. */
  passComplete: boolean;
}
export interface SoundContentBackfillOptions {
  /** Must register only this verified content; never infer a source from a filename alone. */
  onIndexed?: (file: IndexedSoundContent) => Promise<void>;
  /** False skips the full registered/indexed aggregate; background callers need only batch progress. */
  includeStatus?: boolean;
}

const schemaReady = new WeakSet<D1Database>();
export async function ensureSoundContentBackfillSchema(db: D1Database): Promise<void> {
  if (schemaReady.has(db)) return;
  await ensureSchemaOnce(db, 'sound-content-backfill', 2, SCHEMA);
  const columns = await db.prepare('PRAGMA table_info(sound_content_backfill_files)').all<{ name: string }>();
  if (!columns.results.some(column => column.name === 'raw_etag')) {
    try { await db.prepare('ALTER TABLE sound_content_backfill_files ADD COLUMN raw_etag TEXT').run(); }
    catch (error) {
      const after = await db.prepare('PRAGMA table_info(sound_content_backfill_files)').all<{ name: string }>();
      if (!after.results.some(column => column.name === 'raw_etag')) throw error;
    }
  }
  schemaReady.add(db);
}

/** Counts describe indexed current registrations, not unpublished historical snapshots. */
export async function soundContentBackfillStatus(db: D1Database): Promise<{ registered: number; indexed: number; pending: number; complete: boolean }> {
  await ensureSoundContentBackfillSchema(db);
  const row = await db.prepare(`SELECT COUNT(*) AS registered,COALESCE(SUM(CASE WHEN s.sha256 IS NOT NULL AND s.object_key=
      CASE WHEN l.is_system=1 AND f.path GLOB '__stable__/*' THEN 'asset:${STABLE_BASE_URL}/'||substr(f.path,12)
      WHEN (l.sound_storage='sounds' AND l.active_prefix IS NULL OR l.is_system=1) AND f.path GLOB '__extra__/*' THEN 'extra/'||substr(f.path,11)
      WHEN l.active_prefix GLOB 'community/'||l.id||'/revisions/*/' THEN l.active_prefix||f.path
      WHEN l.sound_storage='sounds' THEN 'sounds/'||f.path ELSE 'community/'||l.id||'/'||f.path END
      THEN 1 ELSE 0 END),0) AS indexed
    FROM library_files f JOIN libraries l ON l.id=f.library_id
    LEFT JOIN sound_content_backfill_files s ON s.file_id=f.id WHERE l.initializing=0`)
    .first<{ registered: number; indexed: number }>();
  const registered = Number(row?.registered ?? 0), indexed = Number(row?.indexed ?? 0);
  return { registered, indexed, pending: registered - indexed, complete: registered === indexed };
}

const selection = `SELECT f.id AS file_id,f.library_id,f.path,f.size,
  l.sound_storage,l.active_prefix,l.is_system FROM library_files f
  JOIN libraries l ON l.id=f.library_id WHERE l.initializing=0`;
const storageOf = (row: RegisteredFile) => ({ id: row.library_id, sound_storage: row.sound_storage, active_prefix: row.active_prefix, is_system: row.is_system });

function objectKey(row: RegisteredFile): string | null {
  if (row.is_system && row.path.startsWith(STABLE_INDEX_PREFIX)) {
    const path = row.path.slice(STABLE_INDEX_PREFIX.length);
    return OFFICIAL_STABLE_SOUNDS.some(sound => sound.path === path)
      ? `asset:${STABLE_BASE_URL}/${path}` : null;
  }
  const entries = registeredLibraryLiveEntries(storageOf(row), [row.path]);
  return entries.length === 1 ? libraryFileKey(storageOf(row), row.path) : null;
}

async function staticBytes(env: Env, row: RegisteredFile): Promise<Uint8Array> {
  const path = row.path.slice(STABLE_INDEX_PREFIX.length);
  const declared = OFFICIAL_STABLE_SOUNDS.find(sound => sound.path === path);
  if (!declared || declared.size > MAX_STATIC_BYTES) throw new Error('unsupported static sound');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const url = `https://sound-content-backfill.invalid${STABLE_BASE_URL}/${path.split('/').map(encodeURIComponent).join('/')}`;
    const response = await env.ASSETS.fetch(new Request(url, { signal: controller.signal }));
    if (!response.ok || !response.body) throw new Error('static sound unavailable');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > declared.size || size > MAX_STATIC_BYTES) throw new Error('static sound size mismatch');
        chunks.push(part.value);
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (size !== declared.size) throw new Error('static sound size mismatch');
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes;
  } finally {
    clearTimeout(timer);
  }
}

/** Pass the original R2 binding: migrating through the wrapper would hide the pointer ETag. */
export function runSoundContentBackfill(env: Env, options: SoundContentBackfillOptions & { includeStatus: false }): Promise<SoundContentBackfillLightResult>;
export function runSoundContentBackfill(env: Env, options?: SoundContentBackfillOptions & { includeStatus?: true }): Promise<SoundContentBackfillResult>;
export function runSoundContentBackfill(env: Env, options: SoundContentBackfillOptions): Promise<SoundContentBackfillResult | SoundContentBackfillLightResult>;
export async function runSoundContentBackfill(env: Env, options: SoundContentBackfillOptions = {}): Promise<SoundContentBackfillResult | SoundContentBackfillLightResult> {
  const db = env.DB;
  const result: SoundContentBackfillBatchResult = { attempted: 0, succeeded: 0, migrated: 0, failed: 0, changed: 0, unchanged: 0, skipped: false };
  let passComplete = false;
  const finish = async (): Promise<SoundContentBackfillResult | SoundContentBackfillLightResult> => {
    if (options.includeStatus !== false) return { ...result, ...await soundContentBackfillStatus(db) };
    // The job primary key bounds this read to one row, including skipped runs.
    const cursor = await db.prepare("SELECT cursor_id,lease_until FROM sound_content_backfill_job WHERE job_key='live'")
      .first<{ cursor_id: number; lease_until: number }>();
    return { ...result, cursor: Number(cursor?.cursor_id ?? 0), leaseUntil: Number(cursor?.lease_until ?? 0), passComplete };
  };
  await ensureSoundContentBackfillSchema(db);
  const token = crypto.randomUUID();
  const now = Date.now();
  await db.prepare(`INSERT INTO sound_content_backfill_job(job_key,lease_token,lease_until) VALUES('live',?,?)
    ON CONFLICT(job_key) DO UPDATE SET lease_token=excluded.lease_token,lease_until=excluded.lease_until
    WHERE sound_content_backfill_job.lease_until<=?`).bind(token, now + LEASE_MS, now).run();
  const job = await db.prepare("SELECT cursor_id,lease_token FROM sound_content_backfill_job WHERE job_key='live'")
    .first<{ cursor_id: number; lease_token: string }>();
  if (job?.lease_token !== token) { result.skipped = true; return finish(); }
  const renew = async () => {
    const update = await db.prepare("UPDATE sound_content_backfill_job SET lease_until=? WHERE job_key='live' AND lease_token=? AND lease_until>?")
      .bind(Date.now() + LEASE_MS, token, Date.now()).run();
    return Number(update.meta.changes) === 1;
  };
  try {
    // Keyset traversal avoids repeatedly selecting the first files. One empty pass
    // wraps the cursor; subsequent runs detect later replacements and new pointers.
    const rows = await db.prepare(`${selection} AND f.id>? ORDER BY f.id LIMIT ?`)
      .bind(job.cursor_id, BATCH_SIZE).all<RegisteredFile>();
    if (!rows.results.length) {
      const reset = await db.prepare("UPDATE sound_content_backfill_job SET cursor_id=0 WHERE job_key='live' AND lease_token=?").bind(token).run();
      passComplete = Number(reset.meta.changes) === 1;
    }
    for (const row of rows.results) {
      if (!await renew()) break;
      const key = objectKey(row);
      const prior = await db.prepare('SELECT object_key,next_attempt_at,failure_count,raw_etag,sha256 FROM sound_content_backfill_files WHERE file_id=?')
        .bind(row.file_id).first<{ object_key: string; next_attempt_at: number; failure_count: number; raw_etag: string | null; sha256: string | null }>();
      if (prior?.object_key === key && prior.next_attempt_at > Date.now()) {
        await db.prepare("UPDATE sound_content_backfill_job SET cursor_id=? WHERE job_key='live' AND lease_token=?").bind(row.file_id, token).run();
        continue;
      }
      result.attempted++;
      try {
        if (!key) throw new Error('invalid registered sound path');
        const head = key.startsWith('asset:') ? null : await env.SOUNDS.head(key);
        if (!key.startsWith('asset:') && prior?.object_key === key && prior.raw_etag && prior.raw_etag === head?.etag && prior.sha256) {
          result.unchanged++;
          continue;
        }
        let content;
        if(key.startsWith('asset:')) {
          // Bundled originals already exist in ASSETS. Index their identity without
          // creating an extra R2 copy solely for the migration.
          const bytes=await staticBytes(env,row);
          content={sha256:await sha256(bytes),size:bytes.byteLength,migrated:false};
        } else content=await migrateSharedSoundObject(env.SOUNDS,key);
        if (!content) { result.changed++; continue; }
        if (!await renew()) break;
        const current = await db.prepare(`${selection} AND f.id=?`).bind(row.file_id).first<RegisteredFile>();
        if (!current || objectKey(current) !== key || current.path !== row.path || current.size !== row.size) {
          result.changed++;
          continue;
        }
        const after = key.startsWith('asset:') ? null : await env.SOUNDS.head(key);
        if (!key.startsWith('asset:') && (!after || readSharedSoundRefMetadata(after.customMetadata)?.sha256 !== content.sha256)) {
          result.changed++;
          continue;
        }
        await options.onIndexed?.({ fileId: row.file_id, libraryId: row.library_id, path: row.path, key, size: content.size, sha256: content.sha256,
          legacy:content.migrated || key.startsWith('asset:') });
        if (!await renew()) break;
        await db.prepare(`INSERT INTO sound_content_backfill_files(file_id,object_key,sha256,next_attempt_at,failure_count,last_error,updated_at,raw_etag)
          VALUES(?,?,?,0,0,NULL,?,?) ON CONFLICT(file_id) DO UPDATE SET object_key=excluded.object_key,sha256=excluded.sha256,
          next_attempt_at=0,failure_count=0,last_error=NULL,updated_at=excluded.updated_at,raw_etag=excluded.raw_etag`)
          .bind(row.file_id, key, content.sha256, Date.now(), after?.etag ?? null).run();
        result.succeeded++;
        if (content.migrated) result.migrated++;
      } catch {
        result.failed++;
        const failures = prior?.object_key === key ? prior.failure_count : 0;
        const delay = Math.min(60_000 * 2 ** Math.min(failures, 10), 24 * 60 * 60_000);
        await db.prepare(`INSERT INTO sound_content_backfill_files(file_id,object_key,next_attempt_at,failure_count,last_error,updated_at)
          VALUES(?,?,?,1,'sound content unavailable',?) ON CONFLICT(file_id) DO UPDATE SET object_key=excluded.object_key,
          sha256=NULL,next_attempt_at=excluded.next_attempt_at,failure_count=?,last_error=excluded.last_error,updated_at=excluded.updated_at`)
          .bind(row.file_id, key ?? '', Date.now() + delay, Date.now(), failures + 1).run();
      } finally {
        await db.prepare("UPDATE sound_content_backfill_job SET cursor_id=? WHERE job_key='live' AND lease_token=?").bind(row.file_id, token).run();
      }
    }
  } finally {
    await db.prepare("UPDATE sound_content_backfill_job SET lease_token='',lease_until=0 WHERE job_key='live' AND lease_token=?").bind(token).run();
  }
  return finish();
}
