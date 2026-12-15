/* eslint-disable @typescript-eslint/no-explicit-any -- real SQLite with a narrow D1 adapter */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import * as ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runSoundContentBackfill, ensureSoundContentBackfillSchema, soundContentBackfillStatus } from '../../cloud/src/soundContentBackfill';
import { OFFICIAL_STABLE_SOUNDS, STABLE_INDEX_PREFIX } from '../../src/lib/officialStable';

const core = vi.hoisted(() => ({ migrate: vi.fn(), store: vi.fn() }));
vi.mock('../../cloud/src/sharedSoundStorage', () => ({
  migrateSharedSoundObject: core.migrate, ensureSharedSoundContent: core.store,
  sha256:async()=> 'b'.repeat(64),
  readSharedSoundRefMetadata: (metadata?: { sha: string }) => metadata?.sha ? { sha256: metadata.sha, size: 3 } : null,
}));
const opened: DatabaseSync[] = [];
function fixture(count = 1) {
  const sql = new DatabaseSync(':memory:'); opened.push(sql);
  sql.exec(`CREATE TABLE libraries(id INTEGER PRIMARY KEY,initializing INTEGER DEFAULT 0,
    sound_storage TEXT,active_prefix TEXT,is_system INTEGER DEFAULT 0);
    CREATE TABLE library_files(id INTEGER PRIMARY KEY,library_id INTEGER,path TEXT,size INTEGER);
    INSERT INTO libraries(id) VALUES(1);`);
  for (let id = 1; id <= count; id++) sql.prepare('INSERT INTO library_files VALUES(?,1,?,3)').run(id, `sample${id}.wav`);
  const executed: { sql: string; args: any[]; method: string }[] = [];
  const db = {
    prepare(q: string) {
      let args: any[] = [];
      const statement = {
        bind(...values: any[]) { args = values; return statement; },
        async run() { executed.push({ sql: q, args, method: 'run' }); const result = sql.prepare(q).run(...args); return { meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } }; },
        async first() { executed.push({ sql: q, args, method: 'first' }); return sql.prepare(q).get(...args) ?? null; },
        async all() { executed.push({ sql: q, args, method: 'all' }); return { results: sql.prepare(q).all(...args) }; },
      };
      return statement;
    },
    async batch(statements: any[]) {
      sql.exec('BEGIN');
      try { const output = []; for (const statement of statements) output.push(await statement.run()); sql.exec('COMMIT'); return output; }
      catch (error) { sql.exec('ROLLBACK'); throw error; }
    },
  };
  const head = { etag: 'original-etag', size: 3, customMetadata: { sha: 'a'.repeat(64) } };
  const env = { DB: db, SOUNDS: { original: true, head: vi.fn(async () => ({ ...head })) }, ASSETS: { fetch: vi.fn() } } as any;
  return { sql, env, head, executed, indexed: vi.fn(async () => {}) };
}

/** Execute the real scheduled method with unrelated cron services isolated. The
 * backfill and its D1 statements remain real, so this audits the actual option
 * passed by worker.ts rather than duplicating the scheduled call in the test.
 */
function scheduledWorker(backfill: typeof runSoundContentBackfill) {
  const source = ts.createSourceFile('worker.ts', readFileSync('cloud/src/worker.ts', 'utf8'), ts.ScriptTarget.ES2022, true);
  const entry = source.statements.find(ts.isExportAssignment)!;
  const scheduled = (entry.expression as ts.ObjectLiteralExpression).properties.find(property =>
    ts.isMethodDeclaration(property) && property.name.getText(source) === 'scheduled')!;
  const method = ts.transpileModule(`return ({${scheduled.getText(source)}}).scheduled;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  const noop = async () => {};
  const dependencies = {
    createSharedSoundBucket: (env: any) => env.SOUNDS,
    recordMaintenance: noop, invalidateMutableSoundMetadata: noop, recordStoredSound: noop,
    ensureLibraryClassification: noop, ensureRevisionSchema: noop, ensureEditorSchema: noop,
    cleanupDesktopAuth: noop, cleanupExpiredMultipartSessions: noop, cleanupExpiredScanSessions: noop, cleanupExpiredPersistentWrites: noop,sweepEditorOrphans:noop,
    cleanupExpiredEditorTransfers: noop, cleanupExpiredEditorBlobs: noop, cleanupFailedLibraryWrites: noop, cleanupExpiredLiveRooms: noop, cleanupExpiredModQueueOsz: noop, cleanupExpiredNewcomerEventOsz: noop, cleanupDeletingEventPosts: noop, cleanupOrphanEventMedia: noop, cleanTmp: noop,
    backfillBeatmapMetadata: noop, syncChangelogNotifications: noop, runSoundContentBackfill: backfill, recordSoundLocation: noop,
    console: { info: vi.fn(), error: vi.fn() },
  };
  return new Function(...Object.keys(dependencies), method)(...Object.values(dependencies)) as
    (_event: unknown, env: any, ctx: { waitUntil(work: Promise<unknown>): void }) => Promise<void>;
}

beforeEach(() => {
  core.migrate.mockReset().mockResolvedValue({ sha256: 'a'.repeat(64), size: 3, migrated: true });
  core.store.mockReset().mockImplementation(async (_bucket, bytes: Uint8Array) => ({ sha256: 'b'.repeat(64), size: bytes.byteLength }));
});
afterEach(() => { for (const sql of opened.splice(0)) sql.close(); vi.useRealTimers(); });

describe('bounded registered sound content backfill', () => {
  it('the actual scheduled method indexes a bounded batch without global COUNT/SUM/LEFT JOIN statistics', async () => {
    const f = fixture(2487), runs: Promise<unknown>[] = [];
    let progress: Awaited<ReturnType<typeof runSoundContentBackfill>> | undefined;
    const backfill = vi.fn(async (env, options) => {
      const result = await runSoundContentBackfill(env, options); progress = result; return result;
    }) as unknown as typeof runSoundContentBackfill;
    await scheduledWorker(backfill)({}, f.env, { waitUntil: work => { runs.push(work); } });
    await Promise.all(runs);
    expect(backfill).toHaveBeenCalledWith(f.env, expect.objectContaining({ includeStatus: false }));
    expect(progress).toMatchObject({ attempted: 8, succeeded: 8, cursor: 8, leaseUntil: 0, passComplete: false });
    expect(progress).not.toHaveProperty('registered'); expect(progress).not.toHaveProperty('indexed');
    expect(progress).not.toHaveProperty('pending'); expect(progress).not.toHaveProperty('complete');
    const statistics = f.executed.filter(query => /COUNT\s*\(|\bSUM\s*\(|LEFT\s+JOIN\s+sound_content_backfill_files/i.test(query.sql));
    expect(statistics).toEqual([]);
    const batches = f.executed.filter(query => /f\.id>\? ORDER BY f\.id LIMIT \?/.test(query.sql));
    expect(batches).toHaveLength(1); expect(batches[0].args).toEqual([0, 8]);
    expect(core.migrate).toHaveBeenCalledTimes(8);
  });

  it('lightweight empty and lease-skipped paths omit unknown counts and use only job-key cursor reads', async () => {
    const empty = fixture(0);
    expect(await runSoundContentBackfill(empty.env, { includeStatus: false })).toEqual({
      attempted: 0, succeeded: 0, migrated: 0, failed: 0, changed: 0, unchanged: 0, skipped: false,
      cursor: 0, leaseUntil: 0, passComplete: true,
    });
    const locked = fixture(1); await ensureSoundContentBackfillSchema(locked.env.DB);
    const until = Date.now() + 120_000;
    locked.sql.prepare("INSERT INTO sound_content_backfill_job(job_key,cursor_id,lease_token,lease_until) VALUES('live',77,'another',?)").run(until);
    expect(await runSoundContentBackfill(locked.env, { includeStatus: false })).toMatchObject({ skipped: true, cursor: 77, leaseUntil: until, passComplete: false });
    expect([...empty.executed, ...locked.executed].filter(query => /COUNT\s*\(|\bSUM\s*\(/i.test(query.sql))).toEqual([]);
  });

  it('default callers keep the exact full-status contract and explicit admin status still computes truthful totals', async () => {
    const f = fixture(9);
    const result = await runSoundContentBackfill(f.env);
    expect(Object.keys(result).sort()).toEqual(['attempted','succeeded','migrated','failed','changed','unchanged','skipped','registered','indexed','pending','complete'].sort());
    expect(result).toMatchObject({ registered: 9, indexed: 8, pending: 1, complete: false });
    expect(f.executed.filter(query => /COUNT\(\*\) AS registered/.test(query.sql))).toHaveLength(1);
    expect(await soundContentBackfillStatus(f.env.DB)).toEqual({ registered: 9, indexed: 8, pending: 1, complete: false });
  });

  it('uses only registered live files, at most eight per run, then resumes from the cursor', async () => {
    const f = fixture(10);
    f.sql.exec("INSERT INTO libraries(id,initializing) VALUES(2,1); INSERT INTO library_files VALUES(11,2,'unfinished.wav',3)");
    expect(await runSoundContentBackfill(f.env, { onIndexed: f.indexed })).toMatchObject({ attempted: 8, succeeded: 8, migrated: 8, registered: 10, indexed: 8, pending: 2, complete: false });
    expect(core.migrate.mock.calls.map(call => call[1])).toEqual(Array.from({ length: 8 }, (_, i) => `community/1/sample${i + 1}.wav`));
    expect(core.migrate.mock.calls.every(call => call[0] === f.env.SOUNDS)).toBe(true);
    expect(await runSoundContentBackfill(f.env)).toMatchObject({ attempted: 2, succeeded: 2, indexed: 10, pending: 0, complete: true });
    expect(await runSoundContentBackfill(f.env)).toMatchObject({ attempted: 0 });
    expect(f.sql.prepare('SELECT cursor_id FROM sound_content_backfill_job').get()).toMatchObject({ cursor_id: 0 });
  });

  it('does not let concurrent scheduled runs migrate the same batch', async () => {
    const f = fixture();
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    core.migrate.mockImplementation(async () => { started(); await hold; return { sha256: 'a'.repeat(64), size: 3, migrated: true }; });
    const first = runSoundContentBackfill(f.env);
    await ready;
    expect(await runSoundContentBackfill(f.env)).toMatchObject({ skipped: true, attempted: 0 });
    release();
    expect(await first).toMatchObject({ succeeded: 1 });
    expect(core.migrate).toHaveBeenCalledTimes(1);
  });

  it('persists retry backoff without storing raw upstream errors and retries later', async () => {
    vi.useFakeTimers();
    const f = fixture();
    core.migrate.mockRejectedValueOnce(new Error('secret response body'));
    expect(await runSoundContentBackfill(f.env)).toMatchObject({ failed: 1, succeeded: 0 });
    expect(f.sql.prepare('SELECT failure_count,last_error FROM sound_content_backfill_files').get())
      .toEqual({ failure_count: 1, last_error: 'sound content unavailable' });
    await runSoundContentBackfill(f.env); // wrap
    expect(await runSoundContentBackfill(f.env)).toMatchObject({ attempted: 0 });
    await vi.advanceTimersByTimeAsync(60_000);
    await runSoundContentBackfill(f.env); // wrap
    expect(await runSoundContentBackfill(f.env, { onIndexed: f.indexed })).toMatchObject({ succeeded: 1, failed: 0 });
    expect(f.indexed).toHaveBeenCalledTimes(1);
    expect(f.sql.prepare('SELECT failure_count,last_error FROM sound_content_backfill_files').get()).toEqual({ failure_count: 0, last_error: null });
  });

  it('does not register a hash if conditional migration lost an object race or the library pointer changed', async () => {
    const f = fixture(2);
    core.migrate.mockResolvedValueOnce(null).mockImplementationOnce(async () => {
      f.sql.prepare('UPDATE libraries SET active_prefix=? WHERE id=1').run('community/1/revisions/00000000-0000-0000-0000-000000000000/');
      return { sha256: 'a'.repeat(64), size: 3, migrated: true };
    });
    expect(await runSoundContentBackfill(f.env, { onIndexed: f.indexed })).toMatchObject({ changed: 2, succeeded: 0 });
    expect(f.indexed).not.toHaveBeenCalled();
    expect(f.sql.prepare('SELECT * FROM sound_content_backfill_files').all()).toHaveLength(0);
  });

  it('stops publishing source records after losing its lease', async () => {
    const f = fixture(2);
    core.migrate.mockImplementationOnce(async () => {
      f.sql.exec("UPDATE sound_content_backfill_job SET lease_token='another-job'");
      return { sha256: 'a'.repeat(64), size: 3, migrated: true };
    });
    expect(await runSoundContentBackfill(f.env, { onIndexed: f.indexed })).toMatchObject({ succeeded: 0 });
    expect(core.migrate).toHaveBeenCalledTimes(1);
    expect(f.indexed).not.toHaveBeenCalled();
    expect(f.sql.prepare('SELECT lease_token FROM sound_content_backfill_job').get()).toEqual({ lease_token: 'another-job' });
  });

  it('indexes allowlisted official assets without storing another R2 copy', async () => {
    const f = fixture();
    const sound = OFFICIAL_STABLE_SOUNDS[0];
    f.sql.exec('UPDATE libraries SET is_system=1');
    f.sql.prepare('UPDATE library_files SET path=?,size=?').run(STABLE_INDEX_PREFIX + sound.path, sound.size);
    f.env.ASSETS.fetch.mockResolvedValue(new Response(new Uint8Array(sound.size)));
    expect(await runSoundContentBackfill(f.env, { onIndexed: f.indexed })).toMatchObject({ succeeded: 1, migrated: 0 });
    expect(core.migrate).not.toHaveBeenCalled();
    expect(core.store).not.toHaveBeenCalled();
    expect(f.indexed).toHaveBeenCalledWith(expect.objectContaining({ key: `asset:/samples/official/v2/${sound.path}`, sha256: 'b'.repeat(64) }));
    expect(String(f.env.ASSETS.fetch.mock.calls[0][0].url)).toBe(`https://sound-content-backfill.invalid/samples/official/v2/${sound.path}`);
  });

  it('rejects unsafe registered paths and changed-size static responses without migration or source registration', async () => {
    const f = fixture(2);
    const sound = OFFICIAL_STABLE_SOUNDS[0];
    f.sql.exec('UPDATE libraries SET is_system=1');
    f.sql.prepare('UPDATE library_files SET path=? WHERE id=1').run('../private.wav');
    f.sql.prepare('UPDATE library_files SET path=?,size=? WHERE id=2').run(STABLE_INDEX_PREFIX + sound.path, sound.size);
    f.env.ASSETS.fetch.mockResolvedValue(new Response(new Uint8Array(2)));
    expect(await runSoundContentBackfill(f.env, { onIndexed: f.indexed })).toMatchObject({ failed: 2, succeeded: 0 });
    expect(core.migrate).not.toHaveBeenCalled();
    expect(core.store).not.toHaveBeenCalled();
    expect(f.indexed).not.toHaveBeenCalled();
  });

  it('resets backoff when the registered active revision changes', async () => {
    const f = fixture();
    await ensureSoundContentBackfillSchema(f.env.DB);
    f.sql.prepare("INSERT INTO sound_content_backfill_files(file_id,object_key,next_attempt_at,failure_count) VALUES(1,'community/1/sample1.wav',?,6)").run(Date.now() + 999_999);
    const prefix = 'community/1/revisions/00000000-0000-0000-0000-000000000000/';
    f.sql.prepare('UPDATE libraries SET active_prefix=?').run(prefix);
    expect(await runSoundContentBackfill(f.env, { onIndexed: f.indexed })).toMatchObject({ succeeded: 1 });
    expect(core.migrate).toHaveBeenCalledWith(f.env.SOUNDS, `${prefix}sample1.wav`);
  });

  it('checks only HEAD for an unchanged completed object and rehashes a same-size same-path edit', async () => {
    const f = fixture();
    expect(await runSoundContentBackfill(f.env, { onIndexed: f.indexed })).toMatchObject({ succeeded: 1 });
    await runSoundContentBackfill(f.env); // wrap
    expect(await runSoundContentBackfill(f.env, { onIndexed: f.indexed })).toMatchObject({ unchanged: 1, succeeded: 0 });
    expect(core.migrate).toHaveBeenCalledTimes(1);
    expect(f.indexed).toHaveBeenCalledTimes(1);
    await runSoundContentBackfill(f.env); // wrap
    f.head.etag = 'edited-etag';
    f.head.customMetadata.sha = 'c'.repeat(64);
    core.migrate.mockResolvedValue({ sha256: 'c'.repeat(64), size: 3, migrated: true });
    expect(await runSoundContentBackfill(f.env, { onIndexed: f.indexed })).toMatchObject({ succeeded: 1, unchanged: 0 });
    expect(core.migrate).toHaveBeenCalledTimes(2);
    expect(f.indexed).toHaveBeenLastCalledWith(expect.objectContaining({ sha256: 'c'.repeat(64) }));
  });

  it('reports new current revision locations as pending and upgrades the old backfill schema', async () => {
    const f = fixture();
    f.sql.exec(`CREATE TABLE schema_meta(key TEXT PRIMARY KEY,v INTEGER NOT NULL);
      INSERT INTO schema_meta VALUES('sound-content-backfill',1);
      CREATE TABLE sound_content_backfill_files(file_id INTEGER PRIMARY KEY,object_key TEXT NOT NULL,sha256 TEXT,
        next_attempt_at INTEGER NOT NULL DEFAULT 0,failure_count INTEGER NOT NULL DEFAULT 0,last_error TEXT,updated_at INTEGER NOT NULL DEFAULT 0);`);
    await runSoundContentBackfill(f.env);
    expect(await soundContentBackfillStatus(f.env.DB)).toEqual({ registered: 1, indexed: 1, pending: 0, complete: true });
    f.sql.prepare('UPDATE libraries SET active_prefix=?').run('community/1/revisions/00000000-0000-0000-0000-000000000000/');
    expect(await soundContentBackfillStatus(f.env.DB)).toEqual({ registered: 1, indexed: 0, pending: 1, complete: false });
    expect(f.sql.prepare('PRAGMA table_info(sound_content_backfill_files)').all().map(row => row.name)).toContain('raw_etag');
  });
});
