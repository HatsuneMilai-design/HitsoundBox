/* eslint-disable @typescript-eslint/no-explicit-any -- 隔离 D1/R2 与可控并发读写 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invalidateAllUserStorage, invalidateUserStorage, userStorageBytes, withUserStorageInvalidation } from '../../cloud/src/quota';
import { ensureSchemaOnce } from '../../cloud/src/schemaOnce';

const databases: DatabaseSync[] = [];
function fixture() {
  const sqlite = new DatabaseSync(':memory:'); databases.push(sqlite);
  sqlite.exec(`CREATE TABLE libraries(id INTEGER, owner_id INTEGER, is_system INTEGER, sound_storage TEXT);
    INSERT INTO libraries VALUES(1,1,0,NULL),(2,2,0,NULL);`);
  const prepare = vi.fn((sql: string) => {
    let args: any[] = [];
    const runSync = () => { const result = sqlite.prepare(sql).run(...args); return { meta: { changes: Number(result.changes) } }; };
    const statement = {
      bind(...values: any[]) { args = values; return statement; },
      _runSync: runSync,
      async first() { return sqlite.prepare(sql).get(...args) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...args) }; },
      async run() { return runSync(); },
    };
    return statement;
  });
  const db = { prepare, async batch(statements: any[]) {
    sqlite.exec('BEGIN');
    try { const results = statements.map(s => s._runSync()); sqlite.exec('COMMIT'); return results; }
    catch (e) { sqlite.exec('ROLLBACK'); throw e; }
  } };
  let bytes = 10;
  const page = (size = bytes) => ({ objects: [{ key: 'sound.wav', size }], truncated: false });
  const bucket = { list: vi.fn(async () => page()) };
  return { sqlite, db, bucket, page, env: { DB: db, SOUNDS: bucket } as any, setBytes: (value: number) => { bytes = value; } };
}
afterEach(() => { databases.splice(0).forEach(db => db.close()); vi.restoreAllMocks(); });

describe('用量缓存与代次失效（无跨请求 Promise 共享）', () => {
  it('同用户并发现算各自独立完成后命中 D1 缓存，不同账号与环境独立', async () => {
    const f = fixture();
    expect(await Promise.all([userStorageBytes(f.env, 1), userStorageBytes(f.env, 1)])).toEqual([10, 10]);
    const afterCold = f.bucket.list.mock.calls.length;
    await userStorageBytes(f.env, 1);
    expect(f.bucket.list).toHaveBeenCalledTimes(afterCold);
    await userStorageBytes(f.env, 2);
    expect(f.bucket.list).toHaveBeenCalledTimes(afterCold + 1);
    const other = fixture(); await userStorageBytes(other.env, 1);
    expect(other.bucket.list).toHaveBeenCalledOnce();
  });
  it('写入期间失效踢掉旧扫描，旧等待者重算且不回填旧用量', async () => {
    const f = fixture();
    let release!: () => void; let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    f.bucket.list.mockImplementationOnce(async () => { const old = f.page(); entered(); await gate; return old; });
    const old = userStorageBytes(f.env, 1); const oldWaiter = userStorageBytes(f.env, 1);
    await started;
    await invalidateUserStorage(f.env, 1); f.setBytes(70);
    expect(await userStorageBytes(f.env, 1)).toBe(70);
    release();
    expect(await Promise.all([old, oldWaiter])).toEqual([70, 70]);
    expect(f.sqlite.prepare('SELECT bytes FROM user_storage_cache_v2 WHERE user_id=1').get()).toMatchObject({ bytes: 70 });
  });
  it('另一isolate绑定对象失效也阻止旧扫描CAS回写', async () => {
    const f = fixture();
    const other = { ...f.env, DB: { ...f.db } };
    let release!: () => void; let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    f.bucket.list.mockImplementationOnce(async () => { const old = f.page(); entered(); await gate; return old; });
    const old = userStorageBytes(f.env, 1); await started;
    f.setBytes(80); await invalidateUserStorage(other, 1); release();
    expect(await old).toBe(80);
    expect(await userStorageBytes(f.env, 1)).toBe(80);
  });
  it('强制重算不复用旧结果，计算失败不留下失败的在途请求', async () => {
    const f = fixture(); await userStorageBytes(f.env, 1); f.setBytes(90);
    expect(await userStorageBytes(f.env, 1, { force: true })).toBe(90);
    await invalidateUserStorage(f.env, 1);
    f.bucket.list.mockRejectedValueOnce(new Error('R2 down'));
    await expect(userStorageBytes(f.env, 1)).rejects.toThrow('R2 down');
    expect(await userStorageBytes(f.env, 1)).toBe(90);
  });
  it('不同DB都初始化，单DB同schema并发幂等且完成后不再重复查库，版本升级可执行', async () => {
    const a = fixture(); const b = fixture(); const sql = ['CREATE TABLE example(value INTEGER)'];
    await Promise.all([ensureSchemaOnce(a.db as any, 'maintenance-fixture', 1, sql), ensureSchemaOnce(a.db as any, 'maintenance-fixture', 1, sql)]);
    await ensureSchemaOnce(b.db as any, 'maintenance-fixture', 1, sql);
    expect(a.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='example'").get()).toBeTruthy();
    expect(b.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='example'").get()).toBeTruthy();
    const prepareCountAfterInit = a.db.prepare.mock.calls.length;
    await ensureSchemaOnce(a.db as any, 'maintenance-fixture', 1, sql);
    expect(a.db.prepare).toHaveBeenCalledTimes(prepareCountAfterInit);
    await ensureSchemaOnce(a.db as any, 'maintenance-fixture', 2, ['ALTER TABLE example ADD COLUMN more INTEGER']);
    expect(a.sqlite.prepare('PRAGMA table_info(example)').all()).toHaveLength(2);
  });
  it('force踢掉仍在运行的旧扫描，两个调用都返回重新计算的值', async () => {
    const f = fixture(); let release!: () => void; let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    f.bucket.list.mockImplementationOnce(async () => { const old = f.page(); entered(); await gate; return old; });
    const old = userStorageBytes(f.env, 1); await started; f.setBytes(110);
    expect(await userStorageBytes(f.env, 1, { force: true })).toBe(110);
    release(); expect(await old).toBe(110);
    expect(f.bucket.list).toHaveBeenCalledTimes(2);
  });
  it('连续失效有限重试后明确报错，不把旧低用量作为配额依据', async () => {
    const f = fixture();
    f.bucket.list.mockImplementation(async () => { await invalidateUserStorage(f.env, 1); return f.page(); });
    await expect(userStorageBytes(f.env, 1)).rejects.toMatchObject({ status: 503 });
    expect(f.bucket.list).toHaveBeenCalledTimes(3);
    expect(f.sqlite.prepare('SELECT * FROM user_storage_cache_v2').all()).toHaveLength(0);
  });
  it('失效batch尚未落盘时，新读必须等候，不能拿本地新代次读取持久旧缓存', async () => {
    const f = fixture(); await userStorageBytes(f.env, 1); f.setBytes(120);
    let release!: () => void; let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const batch = f.db.batch.bind(f.db);
    vi.spyOn(f.db, 'batch').mockImplementationOnce(async statements => { entered(); await gate; return batch(statements); });
    const invalidate = invalidateUserStorage(f.env, 1); await started;
    let completed = false;
    const read = userStorageBytes(f.env, 1).then(value => { completed = true; return value; });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(completed).toBe(false);
    release(); await invalidate; expect(await read).toBe(120);
  });
  it('重叠失效全部落盘后读新值，失效失败后重试不会留下永久barrier', async () => {
    const f = fixture(); await userStorageBytes(f.env, 1); f.setBytes(130);
    let release!: () => void; let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const batch = f.db.batch.bind(f.db);
    const spy = vi.spyOn(f.db, 'batch').mockImplementationOnce(async statements => { entered(); await gate; return batch(statements); });
    const a = invalidateUserStorage(f.env, 1); await started;
    const b = invalidateUserStorage(f.env, 1); const read = userStorageBytes(f.env, 1);
    release(); await Promise.all([a, b]); expect(await read).toBe(130);
    expect((f.sqlite.prepare('SELECT generation FROM user_storage_generation WHERE user_id=1').get() as { generation: number }).generation).toBeGreaterThanOrEqual(2);
    spy.mockRejectedValueOnce(new Error('D1 batch unavailable'));
    await expect(invalidateUserStorage(f.env, 1)).rejects.toThrow('D1 batch unavailable');
    f.setBytes(140); expect(await userStorageBytes(f.env, 1)).toBe(140);
  });
  it('写前失效后算到旧值，写完或部分失败后再次清缓存', async () => {
    const f = fixture(); await userStorageBytes(f.env, 1);
    await withUserStorageInvalidation(f.env, 1, async () => {
      expect(await userStorageBytes(f.env, 1)).toBe(10);
      f.setBytes(150);
    });
    expect(await userStorageBytes(f.env, 1)).toBe(150);
    await expect(withUserStorageInvalidation(f.env, 1, async () => {
      await userStorageBytes(f.env, 1); f.setBytes(160); throw new Error('partial write');
    })).rejects.toThrow('partial write');
    expect(await userStorageBytes(f.env, 1)).toBe(160);
  });
  it('全库恢复前后的全局失效也阻止另一binding旧扫描回填', async () => {
    const f = fixture(); const other = { ...f.env, DB: { ...f.db } };
    let release!: () => void; let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    f.bucket.list.mockImplementationOnce(async () => { const old = f.page(); entered(); await gate; return old; });
    const old = userStorageBytes(f.env, 1); await started;
    f.setBytes(170); await invalidateAllUserStorage(other); release();
    expect(await old).toBe(170);
    expect(await userStorageBytes(f.env, 1)).toBe(170);
  });
  it('v1运行时升级、迁移先跑或后跑均不重复ALTER，也不降低较高marker', async () => {
    const migration = readFileSync(new URL('../../cloud/migrations/0008_user_storage_cache_v2.sql', import.meta.url), 'utf8');
    const old = fixture();
    old.sqlite.exec(`CREATE TABLE schema_meta(key TEXT PRIMARY KEY, v INTEGER NOT NULL);
      INSERT INTO schema_meta VALUES('user_storage',1);
      CREATE TABLE user_storage_cache(user_id INTEGER PRIMARY KEY,bytes INTEGER,computed_at INTEGER);
      INSERT INTO user_storage_cache VALUES(1,1,${Date.now()});`);
    expect(await userStorageBytes(old.env, 1)).toBe(10);
    old.sqlite.exec(migration); old.sqlite.exec(migration);
    const migrated = fixture(); migrated.sqlite.exec(migration);
    expect(await userStorageBytes(migrated.env, 1)).toBe(10);
    migrated.sqlite.exec("UPDATE schema_meta SET v=3 WHERE key='user_storage'");
    migrated.sqlite.exec(migration);
    expect(migrated.sqlite.prepare("SELECT v FROM schema_meta WHERE key='user_storage'").get()).toMatchObject({ v: 3 });
  });
  it('较低版本在途初始化迟到时不能降级较高marker', async () => {
    const f = fixture(); const batch = f.db.batch.bind(f.db);
    let release!: () => void; let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(f.db, 'batch').mockImplementationOnce(async statements => { entered(); await gate; return batch(statements); });
    const old = ensureSchemaOnce(f.db as any, 'rolling-version', 1, ['CREATE TABLE IF NOT EXISTS rolling(value INTEGER)']);
    await started;
    await ensureSchemaOnce(f.db as any, 'rolling-version', 2, ['CREATE TABLE IF NOT EXISTS rolling(value INTEGER)']);
    release(); await old;
    expect(f.sqlite.prepare("SELECT v FROM schema_meta WHERE key='rolling-version'").get()).toMatchObject({ v: 2 });
  });
  it('另一binding完成升级后，重复DDL失败只在已确认marker足够高时复用', async () => {
    const f = fixture();
    f.sqlite.exec("CREATE TABLE schema_meta(key TEXT PRIMARY KEY, v INTEGER NOT NULL); INSERT INTO schema_meta VALUES('racing-upgrade',1); CREATE TABLE racing(value INTEGER)");
    vi.spyOn(f.db, 'batch').mockImplementationOnce(async () => {
      f.sqlite.exec("ALTER TABLE racing ADD COLUMN more INTEGER; UPDATE schema_meta SET v=2 WHERE key='racing-upgrade'");
      throw new Error('duplicate column name: more');
    });
    await ensureSchemaOnce(f.db as any, 'racing-upgrade', 2, ['ALTER TABLE racing ADD COLUMN more INTEGER']);
    expect(f.sqlite.prepare('PRAGMA table_info(racing)').all()).toHaveLength(2);
    vi.spyOn(f.db, 'batch').mockRejectedValueOnce(new Error('D1 down'));
    await expect(ensureSchemaOnce(f.db as any, 'unconfirmed-upgrade', 2, ['CREATE TABLE failure(value INTEGER)'])).rejects.toThrow('D1 down');
  });
});
