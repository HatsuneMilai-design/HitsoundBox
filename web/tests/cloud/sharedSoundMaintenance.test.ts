import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { securityDbFixture } from './securityDbFixture';
import { runSharedSoundMaintenance, sharedSoundMaintenanceProgress, sharedSoundMaintenanceStatus, startSharedSoundMaintenance } from '../../cloud/src/sharedSoundMaintenance';
import { createSharedSoundBucket, readSharedSoundRefMetadata, sha256, soundContentKey } from '../../cloud/src/sharedSoundStorage';
import type { Env } from '../../cloud/src/env';

interface Entry { bytes: Uint8Array; metadata: Record<string, string>; etag: string; version: string; uploaded: Date; sha256?: string }
const opened: ReturnType<typeof securityDbFixture>[] = [];
const audio = new Uint8Array(2048).map((_, index) => index % 251);
function fixture() {
  const sql = securityDbFixture(); opened.push(sql);
  sql.sqlite.exec(`ALTER TABLE libraries ADD COLUMN sound_storage TEXT;
    CREATE INDEX IF NOT EXISTS idx_library_files_lib_path ON library_files(library_id,path);
    INSERT INTO users(id,username) VALUES(1,'owner');
    INSERT INTO libraries(id,owner_id,library_name,sound_storage) VALUES(1,1,'Lasse','sounds');
    INSERT INTO libraries(id,owner_id,library_name,is_system) VALUES(2,1,'official',1);
    INSERT INTO libraries(id,owner_id,library_name) VALUES(3,1,'community');`);
  const objects = new Map<string, Entry>();
  let sequence = 0;
  let beforePut: ((key: string, options?: R2PutOptions) => void) | undefined;
  let beforeHead: ((key: string) => Promise<void> | void) | undefined;
  function seed(key: string, bytes: Uint8Array, options?: R2PutOptions) {
    const item: Entry = { bytes, etag: createHash('md5').update(bytes).digest('hex'), version: String(++sequence),
      uploaded: new Date(1_700_000_000_000 + sequence), metadata: { ...options?.customMetadata },
      ...(typeof options?.sha256 === 'string' ? { sha256: options.sha256 } : {}) };
    objects.set(key, item); return item;
  }
  function metadata(key: string, item: Entry): R2Object {
    const sha = item.sha256 ? Uint8Array.from(Buffer.from(item.sha256, 'hex')).buffer : undefined;
    return { key, size: item.bytes.length, version: item.version, etag: item.etag, httpEtag: `"${item.etag}"`, uploaded: item.uploaded,
      httpMetadata: { contentType: 'audio/wav' }, customMetadata: { ...item.metadata }, storageClass: 'Standard',
      checksums: { ...(sha ? { sha256: sha } : {}), toJSON: () => item.sha256 ? { sha256: item.sha256 } : {} },
      writeHttpMetadata(headers: Headers) { headers.set('content-type', 'audio/wav'); },
    };
  }
  const bucket = {
    head: vi.fn(async (key: string) => { await beforeHead?.(key); const item = objects.get(key); return item ? metadata(key, item) : null; }),
    get: vi.fn(async (key: string) => {
      const item = objects.get(key); if (!item) return null;
      const response = new Response(item.bytes);
      return Object.defineProperty({ ...metadata(key, item), body: response.body!, arrayBuffer: () => response.arrayBuffer(),
        bytes: async () => new Uint8Array(await response.arrayBuffer()), text: () => response.text(), json: <T>() => response.json() as Promise<T>, blob: () => response.blob(),
      }, 'bodyUsed', { get: () => response.bodyUsed }) as R2ObjectBody;
    }),
    put: vi.fn(async (key: string, value: BodyInit | null, options?: R2PutOptions) => {
      beforePut?.(key, options);
      const previous = objects.get(key), conditional = options?.onlyIf as R2Conditional | undefined;
      if (conditional?.etagMatches && conditional.etagMatches !== previous?.etag) return null;
      if (conditional?.etagDoesNotMatch === '*' && previous) return null;
      const bytes = new Uint8Array(await new Response(value).arrayBuffer());
      if (options?.sha256 && options.sha256 !== createHash('sha256').update(bytes).digest('hex')) throw new Error('checksum mismatch');
      return metadata(key, seed(key, bytes, options));
    }),
    list: vi.fn(async (options?: R2ListOptions) => {
      const keys = [...objects.keys()].sort().filter(key => key.startsWith(options?.prefix ?? '') && (!options?.startAfter || key > options.startAfter));
      const selected = keys.slice(0, options?.limit ?? 1000), truncated = selected.length < keys.length;
      return { objects: selected.map(key => metadata(key, objects.get(key)!)), truncated,
        ...(truncated ? { cursor: selected.at(-1) } : {}), delimitedPrefixes: [] } as R2Objects;
    }),
    delete: vi.fn(async (keys: string | string[]) => { for (const key of typeof keys === 'string' ? [keys] : keys) objects.delete(key); }),
  };
  const env = { ...sql.env, SOUNDS: bucket as unknown as R2Bucket };
  return { ...sql, env, objects, bucket, seed,
    setBeforePut(callback: typeof beforePut) { beforePut = callback; },
    setBeforeHead(callback: typeof beforeHead) { beforeHead = callback; },
  };
}
afterEach(() => { for (const f of opened.splice(0)) f.sqlite.close(); vi.useRealTimers(); });
async function finish(env: Env, limit = 3) {
  for (let i = 0; i < 300; i++) {
    const result = await runSharedSoundMaintenance(env, { limit });
    if (result.complete) return result;
    if (result.phase === 'retry' && result.totals.pending) throw new Error('fixture has deferred failures');
  }
  throw new Error('maintenance did not finish');
}
async function reachMigration(env: Env) {
  await startSharedSoundMaintenance(env);
  for (let i = 0; i < 100; i++) {
    const current = await sharedSoundMaintenanceStatus(env.DB);
    if (current.phase === 'migrate') return;
    await runSharedSoundMaintenance(env, { limit: 1 });
  }
  throw new Error('migration phase not reached');
}

describe('all-known-library physical sound maintenance', () => {
  it('bounds lite step SQL with thousands of ledger and registered rows, returning only durable progress and this batch work', async () => {
    const f = fixture();
    f.seed('community/3/live-0.wav', audio); f.seed('community/3/live-1.wav', audio);
    await reachMigration(f.env);
    const pass = (await sharedSoundMaintenanceProgress(f.env.DB)).jobId!;
    const ledger = f.sqlite.prepare(`INSERT INTO shared_sound_maintenance_files
      (pass_id,object_key,state,prior_physical_bytes,prior_etag,was_raw,updated_at) VALUES(?,?,'complete',2048,'old',1,0)`);
    const registered = f.sqlite.prepare('INSERT INTO library_files(library_id,filename,path,size) VALUES(3,?,?,2048)');
    const canonical = f.sqlite.prepare('INSERT INTO shared_sound_maintenance_canonical(pass_id,sha256,size) VALUES(?,?,2048)');
    for (let index = 0; index < 2000; index++) {
      ledger.run(pass, `community/3/history/${index}.wav`);
      registered.run(`${index}.wav`, `history/${index}.wav`);
      canonical.run(pass, index.toString(16).padStart(64, '0'));
    }
    const prepared = vi.spyOn(f.env.DB, 'prepare');
    const result = await runSharedSoundMaintenance(f.env, { limit: 1, summaries: false });
    expect(result).toMatchObject({ summaries: false, jobId: pass, phase: 'migrate', complete: false,
      objectCursor: 'community/3/live-0.wav', leaseUntil: 0, attempted: 1, migrated: 1, failed: 0, scanned: 1, skipped: false });
    for (const field of ['totals', 'physical', 'gc', 'prefixCount']) expect(result).not.toHaveProperty(field);
    const selects = prepared.mock.calls.map(([sql]) => sql).filter(sql => /^SELECT\b/i.test(sql));
    expect(selects.some(sql => /\b(?:COUNT|SUM|MIN|MAX)\s*\(/i.test(sql))).toBe(false);
    expect(selects.some(sql => /shared_sound_maintenance_(?:canonical|references)|library_files/i.test(sql))).toBe(false);
    expect(selects.filter(sql => /FROM shared_sound_maintenance_files\b/i.test(sql))
      .every(sql => /WHERE pass_id=\? AND object_key=\?/i.test(sql))).toBe(true);
    expect(selects.length).toBeLessThan(20);
    prepared.mockRestore();
    // A deliberate full read still returns real totals, including the seeded history.
    expect((await sharedSoundMaintenanceStatus(f.env.DB)).totals.recorded).toBe(2001);
  });

  it('uses lite responses throughout first start, retry backoff, completion and a completed-pass skip without inventing totals', async () => {
    vi.useFakeTimers();
    const f = fixture(); f.seed('community/3/a.wav', audio);
    const prepared = vi.spyOn(f.env.DB, 'prepare');
    let result = await runSharedSoundMaintenance(f.env, { limit: 1, summaries: false });
    expect(result).toMatchObject({ summaries: false, phase: 'before', complete: false, leaseUntil: 0 });
    for (let index = 0; result.phase !== 'migrate' && index < 30; index++) result = await runSharedSoundMaintenance(f.env, { limit: 1, summaries: false });
    result = await runSharedSoundMaintenance(f.env, { limit: 1, summaries: false, onIndexed: async () => { throw new Error('unavailable'); } });
    expect(result).toMatchObject({ failed: 1, complete: false });
    const retry = f.sqlite.prepare('SELECT state,failure_count,next_attempt_at FROM shared_sound_maintenance_files').get();
    expect(retry).toMatchObject({ state: 'retry', failure_count: 1, next_attempt_at: Date.now() + 30_000 });
    for (let index = 0; result.phase !== 'retry' && index < 30; index++) result = await runSharedSoundMaintenance(f.env, { limit: 1, summaries: false });
    expect(await runSharedSoundMaintenance(f.env, { limit: 1, summaries: false })).toMatchObject({ phase: 'retry', complete: false, attempted: 0 });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await runSharedSoundMaintenance(f.env, { limit: 1, summaries: false })).toMatchObject({ attempted: 1, failed: 0 });
    expect(f.sqlite.prepare('SELECT state,failure_count FROM shared_sound_maintenance_files').get()).toMatchObject({ state: 'complete', failure_count: 0 });
    for (let index = 0; !result.complete && index < 60; index++) result = await runSharedSoundMaintenance(f.env, { limit: 1, summaries: false });
    expect(result).toMatchObject({ phase: 'complete', complete: true, leaseUntil: 0 });
    expect(result.completedAt).not.toBeNull();
    expect(await runSharedSoundMaintenance(f.env, { summaries: false })).toMatchObject({ phase: 'complete', complete: true, skipped: true, attempted: 0 });
    expect(prepared.mock.calls.some(([sql]) => /^SELECT\b[\s\S]*\b(?:COUNT|SUM|MIN|MAX)\s*\(/i.test(sql))).toBe(false);
    expect(result).not.toHaveProperty('totals');
  });

  it('reports the persisted competing lease in lite mode and never clears it after losing ownership', async () => {
    const f = fixture(); f.seed('community/3/a.wav', audio); await reachMigration(f.env);
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
    let once = true;
    f.setBeforeHead(async () => { if (once) { once = false; entered(); await held; } });
    const prepared = vi.spyOn(f.env.DB, 'prepare');
    const first = runSharedSoundMaintenance(f.env, { limit: 1, summaries: false }); await ready;
    const competing = await runSharedSoundMaintenance(f.env, { summaries: false });
    expect(competing).toMatchObject({ skipped: true, attempted: 0, complete: false });
    expect(competing.leaseUntil).toBeGreaterThan(Date.now());
    f.sqlite.exec("UPDATE shared_sound_maintenance_job SET lease_token='new-owner',lease_until=9999999999999");
    release();
    expect(await first).toMatchObject({ skipped: true, leaseUntil: 9999999999999, complete: false });
    expect(f.sqlite.prepare('SELECT lease_token FROM shared_sound_maintenance_job').get()).toEqual({ lease_token: 'new-owner' });
    expect(prepared.mock.calls.some(([sql]) => /\b(?:COUNT|SUM)\s*\(/i.test(sql))).toBe(false);
    expect(readSharedSoundRefMetadata(f.objects.get('community/3/a.wav')?.metadata)).toBeNull();
  });

  it('migrates live, old revisions and version snapshots while keeping logical keys; reports exact raw payload savings including pointer overhead', async () => {
    const f = fixture();
    const keys = ['sounds/a.wav', 'extra/add.wav', 'community/3/a.wav',
      'community/3/revisions/11111111-1111-4111-8111-111111111111/a.wav', 'community/3/versions/1.0/a.wav'];
    for (const key of keys) f.seed(key, audio);
    const indexed = vi.fn(async () => {});
    await startSharedSoundMaintenance(f.env);
    let result = await runSharedSoundMaintenance(f.env, { limit: 2, onIndexed: indexed });
    expect(result.complete).toBe(false);
    expect(result.scanned).toBeLessThanOrEqual(2);
    for (let i = 0; !result.complete && i < 100; i++) result = await runSharedSoundMaintenance(f.env, { limit: 2, onIndexed: indexed });
    expect(result.complete).toBe(true);
    expect(result.totals).toMatchObject({ migrated: keys.length, pending: 0, failed: 0 });
    const hash = await sha256(audio), contentKey = soundContentKey(hash);
    expect(f.objects.get(contentKey)?.bytes).toEqual(audio);
    for (const key of keys) expect(readSharedSoundRefMetadata(f.objects.get(key)?.metadata)).toEqual({ sha256: hash, size: audio.length });
    const physicalAfter = [...f.objects.values()].reduce((total, item) => total + item.bytes.length, 0);
    expect(result.physical).toMatchObject({ beforeBytes: keys.length * audio.length, afterBytes: physicalAfter,
      netBytesFreed: keys.length * audio.length - physicalAfter, canonicalBeforeBytes: 0, canonicalAfterBytes: audio.length,
      replacedOriginalBytes: keys.length * audio.length, pointerBytesWritten: physicalAfter - audio.length });
    expect(result.physical.netBytesFreed).toBeGreaterThan(0);
    expect(indexed).toHaveBeenCalledTimes(keys.length);
    const ledger = f.sqlite.prepare('SELECT object_key,sha256,size,migrated,prior_physical_bytes,after_pointer_bytes FROM shared_sound_maintenance_files').all();
    expect(ledger).toHaveLength(keys.length);
    expect(ledger.every(row => row.sha256 === hash && row.size === audio.length && row.migrated === 1 && row.prior_physical_bytes === audio.length && Number(row.after_pointer_bytes) < audio.length)).toBe(true);
    const readable = createSharedSoundBucket({ SOUNDS: f.env.SOUNDS });
    for (const key of keys) expect(await (await readable.get(key))!.bytes()).toEqual(audio);
    expect(f.bucket.delete).not.toHaveBeenCalled();
  });

  it('never touches canceled uploads, editor/workshop blobs, deleted-library residue, images, unsafe keys or index assets', async () => {
    const f = fixture();
    const excluded = ['tmp/scan/a.wav', 'editor/1/a.wav', 'workshop/blobs/a.wav', 'community/999/a.wav',
      'community/3/cover.png', 'community/3/_index/odd.wav', 'community/3/../escape.wav'];
    for (const key of excluded) f.seed(key, audio);
    f.seed('community/3/registered-or-old.wav', audio);
    const result = await finish(f.env);
    expect(result.totals.migrated).toBe(1);
    for (const key of excluded) {
      expect(f.objects.get(key)?.bytes).toEqual(audio);
      expect(readSharedSoundRefMetadata(f.objects.get(key)?.metadata)).toBeNull();
    }
    expect(f.bucket.list.mock.calls.some(([options]) => options?.prefix?.startsWith('tmp/'))).toBe(false);
    expect(f.bucket.delete).not.toHaveBeenCalled();
  });

  it('persists page cursors across independent invocations and repeats a completed pass without another full audio write', async () => {
    const f = fixture();
    for (let i = 0; i < 7; i++) f.seed(`community/3/${i}.wav`, audio);
    await reachMigration(f.env);
    const first = await runSharedSoundMaintenance(f.env, { limit: 2 });
    expect(first.attempted).toBe(2);
    expect(first.objectCursor).toBe('community/3/1.wav');
    const second = await runSharedSoundMaintenance({ ...f.env }, { limit: 2 });
    expect(second.attempted).toBe(2);
    expect(second.objectCursor).toBe('community/3/3.wav');
    const complete = await finish(f.env);
    expect(complete.totals.migrated).toBe(7);
    expect(await runSharedSoundMaintenance(f.env)).toMatchObject({ complete: true, skipped: true, attempted: 0 });
    const oldJob = complete.jobId;
    expect((await startSharedSoundMaintenance(f.env)).jobId).not.toBe(oldJob);
    const again = await finish(f.env);
    expect(again.totals).toMatchObject({ migrated: 0, alreadyShared: 7 });
    expect(again.physical.netBytesFreed).toBe(0);
    expect(f.bucket.put.mock.calls.filter(([key]) => key.startsWith('shared-sounds/'))).toHaveLength(1);
  });

  it('shares one global lease and resumes after an expired worker lease without clearing another owner token', async () => {
    const f = fixture(); f.seed('community/3/a.wav', audio);
    await reachMigration(f.env);
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    let once = true;
    f.setBeforeHead(async key => { if (key === 'community/3/a.wav' && once) { once = false; entered(); await held; } });
    const first = runSharedSoundMaintenance(f.env, { limit: 1 });
    await ready;
    expect(await runSharedSoundMaintenance(f.env, { limit: 1 })).toMatchObject({ skipped: true, attempted: 0 });
    f.sqlite.exec("UPDATE shared_sound_maintenance_job SET lease_token='new-owner',lease_until=9999999999999");
    release();
    expect(await first).toMatchObject({ skipped: true });
    expect(f.sqlite.prepare('SELECT lease_token FROM shared_sound_maintenance_job').get()).toEqual({ lease_token: 'new-owner' });
    expect(readSharedSoundRefMetadata(f.objects.get('community/3/a.wav')?.metadata)).toBeNull();
    f.sqlite.exec('UPDATE shared_sound_maintenance_job SET lease_until=0');
    expect((await finish(f.env)).totals.migrated).toBe(1);
  });

  it('journals failures with backoff, advances the prefix scan, and retries source registration after a successful physical migration', async () => {
    vi.useFakeTimers();
    const f = fixture(); f.seed('community/3/a.wav', audio);
    await reachMigration(f.env);
    const brokenIndex = vi.fn(async () => { throw new Error('private upstream credential'); });
    expect(await runSharedSoundMaintenance(f.env, { limit: 1, onIndexed: brokenIndex })).toMatchObject({ failed: 1 });
    const failure = f.sqlite.prepare('SELECT state,last_error,failure_count,prior_physical_bytes FROM shared_sound_maintenance_files').get();
    expect(failure).toMatchObject({ state: 'retry', last_error: 'sound migration unavailable', failure_count: 1, prior_physical_bytes: audio.length });
    expect(readSharedSoundRefMetadata(f.objects.get('community/3/a.wav')?.metadata)).not.toBeNull();
    for (let i = 0; i < 20 && (await sharedSoundMaintenanceStatus(f.env.DB)).phase !== 'retry'; i++) await runSharedSoundMaintenance(f.env, { limit: 1 });
    expect(await runSharedSoundMaintenance(f.env, { limit: 1 })).toMatchObject({ attempted: 0, phase: 'retry' });
    await vi.advanceTimersByTimeAsync(30_000);
    const indexed = vi.fn(async () => {});
    const retried = await runSharedSoundMaintenance(f.env, { limit: 1, onIndexed: indexed });
    expect(retried.totals).toMatchObject({ migrated: 1, pending: 0, failed: 0 });
    expect(indexed).toHaveBeenCalledOnce();
    expect(f.bucket.put.mock.calls.filter(([key]) => key.startsWith('shared-sounds/'))).toHaveLength(1);
    expect((await finish(f.env)).complete).toBe(true);
  });

  it('loses a same-key CAS race safely, leaves concurrent audio intact, then migrates the new bytes on retry', async () => {
    vi.useFakeTimers();
    const f = fixture(), key = 'community/3/a.wav'; f.seed(key, audio);
    await reachMigration(f.env);
    const changed = new Uint8Array(3000).fill(8);
    let once = true;
    f.setBeforePut((path, options) => { if (path === key && options?.onlyIf && once) { once = false; f.seed(key, changed); } });
    const result = await runSharedSoundMaintenance(f.env, { limit: 1 });
    expect(result.failed).toBe(1);
    expect(f.objects.get(key)?.bytes).toEqual(changed);
    for (let i = 0; i < 30 && (await sharedSoundMaintenanceStatus(f.env.DB)).phase !== 'retry'; i++) await runSharedSoundMaintenance(f.env, { limit: 1 });
    await vi.advanceTimersByTimeAsync(30_000);
    const done = await finish(f.env);
    expect(done.totals.pending).toBe(0);
    expect(readSharedSoundRefMetadata(f.objects.get(key)?.metadata)?.sha256).toBe(await sha256(changed));
    // The first canonical blob is only a candidate, never deleted without a writer fence.
    expect(done.gc).toMatchObject({ mode: 'retain-unverified', auditComplete: true, candidateCount: 1, deletedCanonical: 0 });
    expect(f.objects.has(soundContentKey(await sha256(audio)))).toBe(true);
    expect(f.bucket.delete).not.toHaveBeenCalled();
  });

  it('recovers a crash after the R2 write but before the completion ledger without double counting original physical bytes', async () => {
    const f = fixture(), key = 'community/3/a.wav'; f.seed(key, audio);
    await reachMigration(f.env);
    const interrupted = vi.fn(async () => {
      f.sqlite.exec("UPDATE shared_sound_maintenance_job SET lease_token='interrupted',lease_until=0");
    });
    expect(await runSharedSoundMaintenance(f.env, { limit: 1, onIndexed: interrupted })).toMatchObject({ skipped: true });
    expect(readSharedSoundRefMetadata(f.objects.get(key)?.metadata)).not.toBeNull();
    expect(f.sqlite.prepare('SELECT state,prior_physical_bytes FROM shared_sound_maintenance_files').get()).toMatchObject({ state: 'pending', prior_physical_bytes: audio.length });
    const done = await finish(f.env);
    expect(done.totals).toMatchObject({ recorded: 1, migrated: 1 });
    expect(done.physical.replacedOriginalBytes).toBe(audio.length);
  });

  it('retains every canonical orphan candidate, including possible static/external references, and counts its bytes', async () => {
    const f = fixture(); f.seed('community/3/a.wav', audio);
    const orphan = new Uint8Array([9, 9, 9]);
    const orphanKey = soundContentKey(await sha256(orphan)); f.seed(orphanKey, orphan);
    const done = await finish(f.env);
    expect(done.gc).toMatchObject({ candidateCount: 1, candidateBytes: orphan.length, deletedCanonical: 0 });
    expect(f.objects.get(orphanKey)?.bytes).toEqual(orphan);
    expect(done.physical.canonicalBeforeBytes).toBe(orphan.length);
    expect(done.physical.canonicalAfterBytes).toBe(orphan.length + audio.length);
  });

  it('does not migrate a library deleted after the prefix snapshot, and a missing object never becomes a dangling pointer', async () => {
    const f = fixture(), key = 'community/3/a.wav'; f.seed(key, audio);
    await reachMigration(f.env);
    f.sqlite.exec('DELETE FROM libraries WHERE id=3');
    const done = await finish(f.env);
    expect(done.totals.migrated).toBe(0);
    expect(f.objects.get(key)?.bytes).toEqual(audio);
    expect(f.bucket.put).not.toHaveBeenCalled();
  });

  it('start is idempotent while active, status distinguishes partial inventories from completed measured savings', async () => {
    const f = fixture(); f.seed('community/3/a.wav', audio);
    expect(await sharedSoundMaintenanceStatus(f.env.DB)).toMatchObject({ jobId: null, phase: 'idle', complete: false });
    const initial = await startSharedSoundMaintenance(f.env);
    expect(await startSharedSoundMaintenance(f.env)).toMatchObject({ jobId: initial.jobId, phase: 'before' });
    expect(initial.physical.afterBytes).toBeNull();
    expect(initial.physical.netBytesFreed).toBeNull();
    expect(initial.gc.auditComplete).toBe(false);
    const run = await runSharedSoundMaintenance(f.env, { limit: 1 });
    expect(run.scanned).toBeLessThanOrEqual(1);
    expect(run.physical.afterBytes).toBeNull();
    expect((await finish(f.env)).physical.afterBytes).not.toBeNull();
  });

  it('a time budget ending mid-page checkpoints only the fully processed object and resumes without skipping the rest', async () => {
    vi.useFakeTimers();
    const f = fixture();
    for (let i = 0; i < 3; i++) f.seed(`community/3/${i}.wav`, audio);
    await reachMigration(f.env);
    const result = await runSharedSoundMaintenance(f.env, { limit: 10, maxMs: 10,
      onIndexed: async () => { await vi.advanceTimersByTimeAsync(15); } });
    expect(result).toMatchObject({ attempted: 1, objectCursor: 'community/3/0.wav', phase: 'migrate' });
    expect(readSharedSoundRefMetadata(f.objects.get('community/3/1.wav')?.metadata)).toBeNull();
    expect((await finish(f.env)).totals).toMatchObject({ migrated: 3, pending: 0 });
  });

  it('a transient HEAD failure is durably retried even before source metadata could be read', async () => {
    vi.useFakeTimers();
    const f = fixture(), key = 'community/3/a.wav'; f.seed(key, audio);
    await reachMigration(f.env);
    let once = true;
    f.setBeforeHead(path => { if (path === key && once) { once = false; throw new Error('private network error'); } });
    expect(await runSharedSoundMaintenance(f.env, { limit: 1 })).toMatchObject({ failed: 1 });
    expect(f.sqlite.prepare('SELECT state,prior_etag,last_error FROM shared_sound_maintenance_files').get())
      .toEqual({ state: 'retry', prior_etag: '', last_error: 'sound migration unavailable' });
    for (let i = 0; i < 20 && (await sharedSoundMaintenanceStatus(f.env.DB)).phase !== 'retry'; i++) await runSharedSoundMaintenance(f.env, { limit: 1 });
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await finish(f.env)).totals).toMatchObject({ migrated: 1, failed: 0, pending: 0 });
  });
});
