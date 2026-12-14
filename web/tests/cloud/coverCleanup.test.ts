/* eslint-disable @typescript-eslint/no-explicit-any -- 可控 R2 故障与真实 SQLite 夹具 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const deps = vi.hoisted(() => ({
  reserve: vi.fn(),
  assert: vi.fn(async () => {}),
  finish: vi.fn(async () => {}),
  rollback: vi.fn(async () => {}),
  invalidate: vi.fn(async () => {}),
}));
vi.mock('../../cloud/src/guards', async original => ({
  ...await original<typeof import('../../cloud/src/guards')>(),
  requireWriter: async () => ({ user: { id: 3, role: 'user' } }),
}));
vi.mock('../../cloud/src/quota', async original => ({
  ...await original<typeof import('../../cloud/src/quota')>(),
  withUserStorageInvalidation: async (_env: unknown, _id: unknown, work: () => Promise<unknown>) => work(),
  invalidateUserStorage: deps.invalidate,
}));
vi.mock('../../cloud/src/scanUploadSessions', async original => ({
  ...await original<typeof import('../../cloud/src/scanUploadSessions')>(),
  reservePersistentWrite: deps.reserve,
  assertPersistentWrite: deps.assert,
  finishPersistentWrite: deps.finish,
  rollbackPersistentWrite: deps.rollback,
}));
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
import { apiCoverPost } from '../../cloud/src/libraries';
import { beginCoverWrite, commitCoverWrite } from '../../cloud/src/coverWrites';
import { cleanupCoverTrash, enqueueCoverDeletion } from '../../cloud/src/coverCleanup';
import type { Env } from '../../cloud/src/env';
import { quotaFixture } from './quotaFixture';
import { securityDbFixture } from './securityDbFixture';

const fixtures: { close(): void }[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const fixture of fixtures.splice(0)) fixture.close();
});
beforeEach(() => {
  vi.clearAllMocks();
  deps.reserve.mockReset().mockResolvedValue({ token: 'r', userId: 3 });
  deps.finish.mockResolvedValue(undefined);
  deps.rollback.mockResolvedValue(undefined);
});

const bytes = (value: string) => new TextEncoder().encode(value);
function request() {
  const form = new FormData();
  form.set('cover', new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1])], 'cover.png'));
  return new Request('https://local.test/api/libraries/1/cover', { method: 'POST', body: form });
}

function coverFixture() {
  const db = securityDbFixture();
  const r2 = quotaFixture();
  fixtures.push(db.sqlite, r2.sqlite);
  db.sqlite.exec("INSERT INTO users(id,username) VALUES(3,'owner')");
  const oldFile = `cover-${crypto.randomUUID()}.png`;
  db.sqlite.prepare("INSERT INTO libraries(id,owner_id,library_name,visibility,cover_image) VALUES(1,3,'test','public',?)").run(oldFile);
  const oldKey = `community/1/${oldFile}`;
  r2.objects.set(oldKey, new Uint8Array([1, 2, 3]));
  return { db, oldKey, r2, env: { ...db.env, SOUNDS: r2.bucket } as Env };
}

describe('封面删除重试账本', () => {
  it('旧封面删除失败时持久保留已提交记录，恢复后可清掉目标与记录', async () => {
    const f = coverFixture();
    f.r2.failDelete(true);
    expect((await apiCoverPost(request(), f.env, '1')).status).toBe(200);

    expect(f.r2.objects.has(f.oldKey)).toBe(true);
    const intent=f.db.sqlite.prepare('SELECT * FROM library_cover_writes').get()!;
    expect(intent.state).toBe('committed');expect('community/1/'+intent.old_cover).toBe(f.oldKey);
    expect(f.db.sqlite.prepare('SELECT cover_image FROM libraries WHERE id=1').get().cover_image).toMatch(/^cover-[0-9a-f-]{36}\.png$/);

    f.r2.failDelete(false);
    expect(await cleanupCoverTrash(f.env)).toMatchObject({ scanned: 1, deleted: 1, errors: 0 });
    expect(f.r2.objects.has(f.oldKey)).toBe(false);
    expect(f.db.sqlite.prepare('SELECT filename FROM library_retired_covers').all()).toEqual([{filename:f.oldKey.split('/').at(-1)}]);
    expect(f.db.sqlite.prepare('SELECT * FROM library_cover_writes').all()).toEqual([]);
  });

  it('CAS 失败回滚候选封面时，删除失败同样入队且不改变原响应', async () => {
    const f = coverFixture();
    f.r2.failDelete(true);
    const basePut = f.r2.bucket.put.getMockImplementation()!;
    f.r2.bucket.put.mockImplementation(async (key: string, value: any, options?: any) => {
      const result = await basePut(key, value, options);
      if (key.startsWith('community/1/cover-') && key !== f.oldKey) {
        f.db.sqlite.prepare('UPDATE libraries SET cover_image=? WHERE id=1').run(`cover-${crypto.randomUUID()}.png`);
      }
      return result;
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect((await apiCoverPost(request(), f.env, '1')).status).toBe(409);
    const candidate = [...f.r2.objects.keys()].find(key => key.startsWith('community/1/cover-') && key !== f.oldKey)!;
    expect(f.r2.objects.has(candidate)).toBe(true);
    const intent=f.db.sqlite.prepare('SELECT candidate,state FROM library_cover_writes').get()!;
    expect(intent.state).toBe('abandoned');expect('community/1/'+intent.candidate).toBe(candidate);
    expect(deps.rollback).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalled();
  });

  it('目标删除仍失败时保留 marker 供下一轮重试', async () => {
    const f = quotaFixture();
    fixtures.push(f.sqlite);
    const target = `community/1/cover-${crypto.randomUUID()}.png`;
    f.objects.set(target, new Uint8Array([1]));
    expect(await enqueueCoverDeletion(f.env, target)).toBe(true);
    const marker = [...f.objects.keys()].find(key => key.startsWith('cover-trash/'))!;

    f.failDelete(true);
    expect(await cleanupCoverTrash(f.env)).toMatchObject({ scanned: 1, deleted: 0, errors: 1 });
    expect(f.objects.has(target)).toBe(true);
    expect(f.objects.has(marker)).toBe(true);

    f.failDelete(false);
    expect(await cleanupCoverTrash(f.env)).toMatchObject({ scanned: 1, deleted: 1, errors: 0 });
    expect(f.objects.has(target)).toBe(false);
    expect(f.objects.has(marker)).toBe(false);
  });

  it('非法 marker/key 不删除任意对象，坏 marker 也不阻塞合法重试', async () => {
    const f = quotaFixture();
    fixtures.push(f.sqlite);
    const validKey = `community/1/cover-${crypto.randomUUID()}.png`;
    f.objects.set(validKey, new Uint8Array([1]));
    expect(await enqueueCoverDeletion(f.env, validKey)).toBe(true);
    f.objects.set('sounds/keep.wav', bytes('keep'));
    f.objects.set('cover-trash/000-broken.json', bytes('{not json'));
    f.objects.set('cover-trash/001-outside.json', bytes(JSON.stringify({ key: 'sounds/keep.wav', createdAt: Date.now() })));
    f.objects.set('cover-trash/002-shape.json', bytes(JSON.stringify({ key: 'community/1/cover-not-a-uuid.png', createdAt: Date.now() })));
    const before = new Set(f.objects.keys());

    expect(await cleanupCoverTrash(f.env)).toMatchObject({ scanned: 4, deleted: 1, errors: 3 });
    expect(f.objects.has(validKey)).toBe(false);
    expect(f.objects.has('sounds/keep.wav')).toBe(true);
    for (const marker of ['cover-trash/000-broken.json', 'cover-trash/001-outside.json', 'cover-trash/002-shape.json']) {
      expect(f.objects.has(marker), marker).toBe(true);
      expect(before.has(marker)).toBe(true);
    }
    expect([...f.objects.keys()].some(key => key.startsWith('cover-trash/') && !before.has(key))).toBe(false);
    expect(f.objects.size).toBe(4);
  });

  it('旧版无 UUID 的 cover.jpeg 也能入队并回收，成功后失效库主配额缓存', async () => {
    const f = coverFixture();
    const key = 'community/1/cover.jpeg';
    f.r2.objects.set(key, new Uint8Array([1]));
    expect(await enqueueCoverDeletion(f.env, key)).toBe(true);
    const marker = [...f.r2.objects.keys()].find(value => value.startsWith('cover-trash/'))!;
    expect(await cleanupCoverTrash(f.env)).toMatchObject({ scanned: 1, deleted: 1, errors: 0 });
    expect(f.r2.objects.has(key)).toBe(false);
    expect(f.r2.objects.has(marker)).toBe(false);
    expect(deps.invalidate).toHaveBeenCalledWith(f.env, 3);
  });

  it('旧版无 UUID 的 cover.png 也能入队并回收', async () => {
    const f = quotaFixture();
    fixtures.push(f.sqlite);
    f.objects.set('community/1/cover.png', new Uint8Array([1]));
    expect(await enqueueCoverDeletion(f.env, 'community/1/cover.png')).toBe(true);
    const marker = [...f.objects.keys()].find(key => key.startsWith('cover-trash/'))!;
    expect(marker).toMatch(/^cover-trash\/[0-9a-f-]{36}\.json$/);
    expect(await cleanupCoverTrash(f.env)).toMatchObject({ scanned: 1, deleted: 1, errors: 0 });
    expect(f.objects.has('community/1/cover.png')).toBe(false);
    expect(f.objects.has(marker)).toBe(false);
    expect(deps.invalidate).not.toHaveBeenCalled(); // 库行已不存在时跳过
  });

  it('对象写入后进程退出，活动写入不被回收，超时后回收未提交的候选',async()=>{
    const f=coverFixture(),old=f.oldKey.split('/').at(-1)!,candidate=`cover-${crypto.randomUUID()}.png`,key='community/1/'+candidate;
    await beginCoverWrite(f.env.DB,1,3,old,candidate);await f.env.SOUNDS.put(key,new Uint8Array([8]));
    expect((await cleanupCoverTrash(f.env)).scanned).toBe(0);expect(f.r2.objects.has(key)).toBe(true);
    f.db.sqlite.exec("UPDATE library_cover_writes SET due=0");
    expect(await cleanupCoverTrash(f.env)).toMatchObject({deleted:1,errors:0});
    expect(f.r2.objects.has(key)).toBe(false);expect(f.r2.objects.has(f.oldKey)).toBe(true);
    await expect(commitCoverWrite(f.env.DB,candidate)).rejects.toMatchObject({status:409});
  });
  it('D1 提交成功但调用方丢失确认，异常清理只删除旧图并保留现行封面',async()=>{
    const f=coverFixture();const originalPut=f.r2.bucket.put.getMockImplementation()!;
    f.r2.bucket.put.mockImplementationOnce(async(key,value)=>{
      const result=await originalPut(key,value);
      const batch=f.env.DB.batch.bind(f.env.DB);
      vi.spyOn(f.env.DB,'batch').mockImplementationOnce(async statements=>{
        await batch(statements);throw new Error('lost commit acknowledgement');
      });
      return result;
    });
    expect((await apiCoverPost(request(),f.env,'1')).status).toBe(500);
    const current=f.db.sqlite.prepare('SELECT cover_image FROM libraries WHERE id=1').get()!.cover_image;
    expect(f.r2.objects.has('community/1/'+current)).toBe(true);expect(f.r2.objects.has(f.oldKey)).toBe(false);
    expect(f.db.sqlite.prepare('SELECT * FROM library_cover_writes').all()).toEqual([]);
  });
  it('回收开始时旧图重新成为当前封面，保留字节且不登记为已退役',async()=>{
    const f=coverFixture(),old=f.oldKey.split('/').at(-1)!,candidate=`cover-${crypto.randomUUID()}.png`;
    await beginCoverWrite(f.env.DB,1,3,old,candidate);await f.env.SOUNDS.put('community/1/'+candidate,new Uint8Array([8]));
    await commitCoverWrite(f.env.DB,candidate);
    f.db.sqlite.prepare('UPDATE libraries SET cover_image=? WHERE id=1').run(old);
    expect(await cleanupCoverTrash(f.env)).toMatchObject({deleted:1,errors:0});expect(f.r2.objects.has(f.oldKey)).toBe(true);
    expect(f.db.sqlite.prepare('SELECT * FROM library_retired_covers').all()).toEqual([]);
  });
  it('数据库无法登记操作时拒绝写 R2',async()=>{
    const f=coverFixture();f.db.sqlite.exec("CREATE TABLE library_cover_writes(unexpected INTEGER)");
    expect((await apiCoverPost(request(),f.env,'1')).status).toBe(500);expect(f.r2.bucket.put).not.toHaveBeenCalled();
  });
});
