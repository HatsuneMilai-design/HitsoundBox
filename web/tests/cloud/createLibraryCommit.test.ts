/* eslint-disable @typescript-eslint/no-explicit-any -- 隔离通知/回读故障与真实 SQLite 夹具 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { securityDbFixture } from './securityDbFixture';
import { quotaFixture } from './quotaFixture';
import { createScanSession, reserveScanBytes, finishScan } from '../../cloud/src/scanUploadSessions';
import { ensureRevisionSchema } from '../../cloud/src/libraryRevisions';
import { createSession } from '../../cloud/src/db';

const deps = vi.hoisted(() => ({
  notifyUsers: vi.fn(async () => {}),
  failNotify: false,
  failGet: false,
}));

vi.mock('../../cloud/src/db', async original => {
  const actual = await original<typeof import('../../cloud/src/db')>();
  return {
    ...actual,
    notifyUsers: async (...args: Parameters<typeof actual.notifyUsers>) => {
      if (deps.failNotify) throw new Error('notification unavailable');
      return deps.notifyUsers(...args);
    },
    getLibrary: async (db: any, id: number) => {
      if (deps.failGet) throw new Error('library read unavailable');
      return actual.getLibrary(db, id);
    },
  };
});
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
import { apiCreateLibrary } from '../../cloud/src/uploads';

const open: { close(): void }[] = [];
afterEach(() => {
  open.splice(0).forEach(db => db.close());
  vi.restoreAllMocks();
});
beforeEach(() => {
  deps.failNotify = false;
  deps.failGet = false;
  deps.notifyUsers.mockReset().mockResolvedValue(undefined);
});

const user = { id: 2, role: 'user' };

async function fixture() {
  const f = securityDbFixture(), r2 = quotaFixture();
  open.push(f.sqlite, r2.sqlite);
  f.sqlite.exec(`ALTER TABLE libraries ADD COLUMN sound_storage TEXT DEFAULT 'community';
    INSERT INTO users(id,username,role) VALUES(2,'owner','user');`);
  await ensureRevisionSchema(f.db);
  const env = { ...f.env, SOUNDS: r2.bucket } as typeof f.env;
  const scan = async () => {
    const lease = await createScanSession(env, user, 'tmp-zip/source.zip', 1);
    await reserveScanBytes(env, lease, 4);
    r2.objects.set(`tmp/${lease.uploadId}/new.wav`, new Uint8Array([4, 5, 6, 7]));
    r2.objects.set(`tmp-meta/${lease.uploadId}.json`, new TextEncoder().encode(JSON.stringify({
      paths: [{ path: 'new.wav', size: 4, duration: 1 }],
      totalFiles: 1,
      totalSize: 4,
      formats: { wav: 1 },
      createdAt: Date.now(),
    })));
    await finishScan(env, lease);
    return lease.uploadId;
  };
  const request = async (uploadId: string) => new Request('https://example.test/api/libraries', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: `osl_session=${await createSession(f.db, 2)}`,
    },
    body: JSON.stringify({ uploadId, name: '审计建库', visibility: 'public', sourceType: 'original' }),
  });
  return { ...f, ...r2, sqlite: f.sqlite, db: f.db, env, scan, request };
}

function created(f: Awaited<ReturnType<typeof fixture>>) {
  const lib = f.sqlite.prepare('SELECT id,initializing,visibility FROM libraries WHERE owner_id=2').get() as
    { id: number; initializing: number; visibility: string };
  const keys = [...f.objects.keys()];
  return {
    lib,
    hasLive: keys.includes(`community/${lib.id}/new.wav`),
    hasSnapshot: keys.includes(`community/${lib.id}/versions/1.0/new.wav`),
  };
}

describe('建库提交点后的通知/回读失败不回滚正式数据', () => {
  it('发布事务已提交但回执丢失时按账号、上传和原请求重放，不重建库或重复通知', async () => {
    const f = await fixture(), id = await f.scan();
    const batch = f.db.batch.bind(f.db);
    let lost = false;
    f.db.batch = async statements => {
      const result = await batch(statements);
      if (!lost && f.sqlite.prepare('SELECT 1 FROM libraries WHERE initializing=0').get()) {
        lost = true;
        throw new Error('D1 reply lost after commit');
      }
      return result;
    };
    const first = await apiCreateLibrary(await f.request(id),f.env);
    expect(lost).toBe(true);
    expect(first.status).toBe(200);
    const retry = await apiCreateLibrary(await f.request(id),f.env);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({...await first.json(),replayed:true});
    const req = await f.request(id);
    const changed = new Request(req.url, {method:'POST',headers:req.headers,body:JSON.stringify({...await req.json(),name:'other'})});
    expect((await apiCreateLibrary(changed,f.env)).status).toBe(422);
    f.sqlite.exec("INSERT INTO users(id,username) VALUES(3,'different owner')");
    const foreign = await f.request(id);
    foreign.headers.set('Cookie', 'osl_session='+await createSession(f.db,3));
    expect((await apiCreateLibrary(foreign,f.env)).status).toBe(422);
    expect(deps.notifyUsers).toHaveBeenCalledOnce();
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM libraries').get()).toEqual({n:1});
    expect(f.sqlite.prepare('SELECT state FROM scan_upload_sessions').all()).toEqual([]);
    expect(created(f)).toMatchObject({hasLive:true,hasSnapshot:true});
  });

  it('发布事务执行中断时回滚回执，原上传可安全重试',async()=>{
    const f = await fixture(), id = await f.scan();
    vi.spyOn(console,'error').mockImplementation(()=>{});
    f.sqlite.exec(`CREATE TRIGGER fail_publish BEFORE UPDATE OF initializing ON libraries
      WHEN NEW.initializing=0 BEGIN SELECT RAISE(ABORT,'publish failed'); END`);
    expect((await apiCreateLibrary(await f.request(id),f.env)).status).toBe(500);
    expect(f.sqlite.prepare('SELECT * FROM library_creation_receipts').all()).toEqual([]);
    expect(f.sqlite.prepare('SELECT state FROM scan_upload_sessions').get()).toEqual({state:'ready'});
    f.sqlite.exec('DROP TRIGGER fail_publish');
    expect((await apiCreateLibrary(await f.request(id),f.env)).status).toBe(200);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM libraries').get()).toEqual({n:1});
  });

  it('notifyUsers 抛错时响应仍成功，库行和 live/快照文件都保留', async () => {
    const f = await fixture();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    deps.failNotify = true;

    const response = await apiCreateLibrary(await f.request(await f.scan()), f.env);

    expect(response.status).toBe(200);
    expect((await response.json() as any).library).toMatchObject({ id: created(f).lib.id, visibility: 'public' });
    expect(created(f)).toMatchObject({
      lib: { initializing: 0, visibility: 'public' },
      hasLive: true,
      hasSnapshot: true,
    });
    expect(error).toHaveBeenCalledWith('[uploads] library published notification failed', expect.any(Error));
  });

  it('getLibrary 抛错时返回 500，但不删库、不删音频、不把库标成回滚状态', async () => {
    const f = await fixture();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    deps.failGet = true;

    const response = await apiCreateLibrary(await f.request(await f.scan()), f.env);

    expect(response.status).toBe(500);
    expect(created(f)).toMatchObject({
      lib: { initializing: 0, visibility: 'public' },
      hasLive: true,
      hasSnapshot: true,
    });
    expect(error).toHaveBeenCalledWith('[uploads] create library failed', expect.any(Error));
  });
});
