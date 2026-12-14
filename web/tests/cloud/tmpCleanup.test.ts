/* eslint-disable @typescript-eslint/no-explicit-any -- 隔离R2分页、并发与清理故障 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const multipart = vi.hoisted(() => ({ cleanup: vi.fn(async () => {}) }));
const covers = vi.hoisted(() => ({ cleanup: vi.fn(async () => ({ scanned: 0, deleted: 0, errors: 0 })) }));
vi.mock('../../cloud/src/coverCleanup', async original => ({
  ...await original<typeof import('../../cloud/src/coverCleanup')>(),
  cleanupCoverTrash: covers.cleanup,
}));
vi.mock('../../cloud/src/multipartUploadSessions', async original => ({
  ...await original<typeof import('../../cloud/src/multipartUploadSessions')>(),
  cleanupExpiredMultipartSessions: multipart.cleanup,
}));
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
vi.mock('../../cloud/src/scanUploadSessions', async original => ({
  ...await original<typeof import('../../cloud/src/scanUploadSessions')>(),
  cleanupExpiredScanSessions: vi.fn(async () => {}),
  cleanupExpiredPersistentWrites: vi.fn(async () => {}),
}));
import { cleanTmp } from '../../cloud/src/uploads';

const HOUR = 60 * 60 * 1000;
const ID = '00000000-0000-0000-0000-000000000001';
function fixture() {
  const objects = new Map<string, { value: unknown; uploaded: Date; etag: string }>();
  const ledger = new Set<string>();
  let failDelete = false;
  const bucket = {
    list: vi.fn(async ({ prefix, cursor, limit = 1000 }: { prefix: string; cursor?: string; limit?: number }) => {
      const keys = [...objects.keys()].filter(key => key.startsWith(prefix) && (!cursor || key > cursor)).sort();
      const page = keys.slice(0, limit).map(key => ({ key, uploaded: objects.get(key)!.uploaded, size: 1 }));
      return { objects: page, truncated: keys.length > limit, cursor: page.at(-1)?.key };
    }),
    get: vi.fn(async (key: string) => {
      const o = objects.get(key);
      return o ? { uploaded: o.uploaded, httpEtag: o.etag, async json() { if (o.value === 'broken') throw new Error('bad json'); return o.value; } } : null;
    }),
    head: vi.fn(async (key: string) => objects.has(key) ? { httpEtag: objects.get(key)!.etag } : null),
    delete: vi.fn(async (keys: string | string[]) => {
      if (failDelete) throw new Error('R2 delete failed');
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    }),
  };
  const db = { prepare() { let key: string; const statement = { bind(v: string) { key = v; return statement; }, async first() { return ledger.has(key) ? { key } : null; } }; return statement; } };
  const put = (key: string, value: unknown, age = HOUR + 1, etag = 'old') => objects.set(key, { value, uploaded: new Date(Date.now() - age), etag });
  return { objects, bucket, ledger, put, env: { DB: db, SOUNDS: bucket } as any, failDelete: (value: boolean) => { failDelete = value; } };
}
beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(10 * HOUR); });
afterEach(() => vi.useRealTimers());

describe('有上限且可继续的暂存清理', () => {
  it('每轮最多3页和300对象，未过期清单不取正文，下一轮接续进度', async () => {
    const f = fixture();
    for (let i = 0; i < 350; i++) f.put(`tmp-meta/${String(i).padStart(4, '0')}.json`, { createdAt: Date.now() }, 0);
    const first = await cleanTmp(f.env);
    expect(first).toMatchObject({ done: false, scanned: 300, deleted: 0, errors: 0 });
    expect(f.bucket.list).toHaveBeenCalledTimes(3);
    expect(f.bucket.get).not.toHaveBeenCalled();
    const next = await cleanTmp(f.env);
    expect(next).toMatchObject({ done: true, scanned: 50, deleted: 0, errors: 0 });
    const before = f.bucket.list.mock.calls.length;
    await cleanTmp(f.env);
    expect(f.bucket.list).toHaveBeenCalledTimes(before);
  });
  it('损坏的新清单与刚好1h的暂存保留，仅清掉真正过期内容', async () => {
    const f = fixture();
    f.put(`tmp-meta/${ID}.json`, { createdAt: Date.now() - HOUR - 1 });
    f.put(`tmp/${ID}/kick.wav`, 'bytes');
    f.put('tmp-meta/new.json', 'broken', 0);
    f.put('tmp-zip/exact.zip', 'bytes', HOUR);
    let result = await cleanTmp(f.env);
    while (!result.done) result = await cleanTmp(f.env);
    expect(f.objects.has(`tmp-meta/${ID}.json`)).toBe(false);
    expect(f.objects.has(`tmp/${ID}/kick.wav`)).toBe(false);
    expect(f.objects.has('tmp-meta/new.json')).toBe(true);
    expect(f.objects.has('tmp-zip/exact.zip')).toBe(true);
  });
  it('解压目录删除失败保留清单与进度，重试后才能删清单', async () => {
    const f = fixture();
    f.put(`tmp-meta/${ID}.json`, { createdAt: Date.now() - HOUR - 1 }); f.put(`tmp/${ID}/kick.wav`, 'bytes');
    f.failDelete(true);
    expect(await cleanTmp(f.env)).toMatchObject({ done: false, errors: 1 });
    expect(f.objects.has(`tmp-meta/${ID}.json`)).toBe(true);
    f.failDelete(false);
    let result = await cleanTmp(f.env); while (!result.done) result = await cleanTmp(f.env);
    expect(f.objects.has(`tmp-meta/${ID}.json`)).toBe(false);
  });
  it('账本仍持有的分片对象不被普通R2扫删，确认回收仍交原helper', async () => {
    const f = fixture(); const key = `tmp-mp/${ID}.zip`; f.put(key, 'bytes'); f.ledger.add(key);
    await cleanTmp(f.env);
    expect(f.objects.has(key)).toBe(true);
    expect(multipart.cleanup).toHaveBeenCalledOnce();
  });
  it('同环境并发调用不重复扫桶且不共享跨请求 Promise，管理强刷可绕过完成后的冷却，每轮调用一次封面回收', async () => {
    const f = fixture();
    const [a, b] = await Promise.all([cleanTmp(f.env), cleanTmp(f.env)]);
    expect(a).toEqual({ done: true, scanned: 0, deleted: 0, errors: 0 });
    expect(b).toEqual({ done: false, scanned: 0, deleted: 0, errors: 0 });
    expect(f.bucket.list).toHaveBeenCalledTimes(3);
    expect(covers.cleanup).toHaveBeenCalledOnce();
    await cleanTmp(f.env, HOUR, { force: true });
    expect(f.bucket.list).toHaveBeenCalledTimes(6);
    expect(covers.cleanup).toHaveBeenCalledTimes(2);
  });
  it('分页最后的旧清单含新文件时保留清单，但仍推进到下一页', async () => {
    const f = fixture(); const id = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
    for (let i = 0; i < 99; i++) f.put(`tmp-meta/a${i.toString().padStart(3, '0')}.json`, {}, 0);
    f.put(`tmp-meta/${id}.json`, { createdAt: Date.now() - HOUR - 1 });
    f.put(`tmp/${id}/new.wav`, 'bytes', 0);
    for (let i = 0; i < 120; i++) f.put(`tmp-meta/z${i.toString().padStart(3, '0')}.json`, {}, 0);
    let result = await cleanTmp(f.env);
    for (let i = 0; i < 5 && !result.done; i++) result = await cleanTmp(f.env);
    expect(result.done).toBe(true);
    expect(f.objects.has(`tmp-meta/${id}.json`)).toBe(true);
    expect(f.bucket.get).toHaveBeenCalledTimes(1);
  });
  it('大型旧解压目录跨轮回收，清单只有全部旧文件删除成功后才删', async () => {
    const f = fixture(); f.put(`tmp-meta/${ID}.json`, { createdAt: Date.now() - HOUR - 1 });
    for (let i = 0; i < 250; i++) f.put(`tmp/${ID}/${i.toString().padStart(3, '0')}.wav`, 'bytes');
    const first = await cleanTmp(f.env);
    expect(first).toMatchObject({ done: false, deleted: 200 });
    expect(f.objects.has(`tmp-meta/${ID}.json`)).toBe(true);
    expect(await cleanTmp(f.env)).toMatchObject({ done: true, deleted: 51 });
    expect(f.objects.size).toBe(0);
  });
  it('取页期间清单被更新时不删除有效任务文件', async () => {
    const f = fixture(); f.put(`tmp-meta/${ID}.json`, { createdAt: Date.now() - HOUR - 1 });
    f.put(`tmp/${ID}/kick.wav`, 'bytes');
    f.bucket.head.mockImplementationOnce(async key => {
      f.put(key, { createdAt: Date.now() }, 0, 'new'); return { httpEtag: 'new' };
    });
    let result = await cleanTmp(f.env); while (!result.done) result = await cleanTmp(f.env);
    expect(f.objects.has(`tmp/${ID}/kick.wav`)).toBe(true);
    expect(f.bucket.delete).not.toHaveBeenCalled();
  });
});
