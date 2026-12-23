import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { quotaFixture } from './quotaFixture';
import { ensureEditorReservations, sweepEditorOrphans, EDITOR_ORPHAN_TTL_MS } from '../../cloud/src/editorBlobReservations';
import { reserveEditorBlob, putReservedEditorBlob, reservedEditorBytes, cleanupExpiredEditorBlobs, withEditorAccountLock, editorBlobObjectKey, EDITOR_RESERVATION_TTL_MS } from '../../cloud/src/editorBlobReservations';

const fixtures: ReturnType<typeof quotaFixture>[] = [];
const fixture = () => { const f = quotaFixture(); fixtures.push(f); return f; };
const a = 'a'.repeat(64); const b = 'b'.repeat(64);
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); fixtures.splice(0).forEach(f=>f.sqlite.close()); });

describe('编辑器内容寻址上传原子预算', () => {
  it('同账号四路并发上传在 D1 有延迟时都能提交，且每个文件在同一批次确认对象键', async () => {
    const f = fixture();
    const reservations = await Promise.all(['a', 'b', 'c', 'd'].map(async digit => {
      const reservation = await reserveEditorBlob(f.env, 1, digit.repeat(64), 2, 8);
      if ('existed' in reservation) throw new Error('unexpected existing');
      return reservation;
    }));
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const batch = f.db.batch;
    const commits = vi.spyOn(f.db, 'batch').mockImplementation(async statements => {
      // 最后一个上传至少等待前三个批次，超过旧锁的 450 ms 预算。
      await new Promise(resolve => setTimeout(resolve, 160));
      return batch(statements);
    });
    const pending = Promise.allSettled(reservations.map(s => putReservedEditorBlob(f.env, s, new Uint8Array(2))));
    await vi.runAllTimersAsync();
    expect((await pending).filter(r => r.status === 'rejected')).toEqual([]);
    expect(commits.mock.calls.map(([statements]) => statements.length)).toEqual([4, 4, 4, 4]);
    for (const s of reservations) expect(await editorBlobObjectKey(f.env.DB, 1, s.sha)).toBe(s.objectKey);
    expect(f.bucket.delete).not.toHaveBeenCalled();
    expect(await reservedEditorBytes(f.env, 1)).toBe(0);
    expect(f.sqlite.prepare('SELECT bytes FROM editor_usage WHERE user_id=1').get()).toEqual({ bytes: 8 });
    expect(f.sqlite.prepare('SELECT * FROM editor_account_locks').all()).toEqual([]);
  });

  it('等待账号锁时过期的 writer 不能提交，也不能占用正式配额', async () => {
    const f = fixture();
    vi.useFakeTimers();
    const s = await reserveEditorBlob(f.env, 1, a, 2, 8);
    if ('existed' in s) throw new Error('unexpected existing');
    f.sqlite.prepare('UPDATE editor_blob_reservations SET expires_at=?').run(Date.now() + 10);
    f.sqlite.prepare('INSERT INTO editor_account_locks VALUES(1,?,?)').run('busy', Date.now() + 10);
    const pending = putReservedEditorBlob(f.env, s, new Uint8Array(2)).catch(err => err);
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ status: 409, message: '上传任务已被清理，请重新上传' });
    expect(f.sqlite.prepare('SELECT * FROM editor_blobs').all()).toEqual([]);
    expect(f.sqlite.prepare('SELECT * FROM editor_blob_objects').all()).toEqual([]);
    expect(f.objects.size).toBe(0);
    expect(await reservedEditorBytes(f.env, 1)).toBe(0);
  });

  it('定时分页回收不再登录的账号，只释放过期未引用对象和对应配额',async()=>{
    const f=fixture();await ensureEditorReservations(f.env);
    const now=Date.now(), old=now-EDITOR_ORPHAN_TTL_MS-1;
    const add=(u:number,sha:string,t:number)=>{f.sqlite.prepare('INSERT INTO editor_blobs VALUES(?,?,?,?)').run(u,sha,1,t);f.objects.set(`editor/${u}/${sha}`,new Uint8Array([1]));};
    for(let i=0;i<21;i++)add(1,i.toString(16).padStart(64,'0'),old);
    add(2,a,old);add(2,b,now);
    f.sqlite.prepare("INSERT INTO editor_saves(id,user_id,file_key,name,manifest,blobs,size,created_at) VALUES('s',2,'a','x',?,?,1,?)").run(a,JSON.stringify([a]),old);
    await sweepEditorOrphans(f.env,now);
    expect(f.objects.size).toBe(3);
    f.failDelete(true);await sweepEditorOrphans(f.env,now);
    expect(f.sqlite.prepare('SELECT count(*) AS n FROM editor_blob_deletions').get()).toEqual({n:1});
    f.failDelete(false);await cleanupExpiredEditorBlobs(f.env,now);
    expect([...f.objects.keys()].sort()).toEqual([`editor/2/${a}`,`editor/2/${b}`]);
    expect(f.sqlite.prepare('SELECT bytes FROM editor_usage WHERE user_id=2').get()).toEqual({bytes:2});
  });
  it('两个并发请求不能把共同剩余容量花两次', async () => {
    const f = fixture();
    const results = await Promise.allSettled([reserveEditorBlob(f.env,1,a,6,10),reserveEditorBlob(f.env,1,b,6,10)]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(await reservedEditorBytes(f.env,1)).toBe(6);
  });
  it('悬停R2写期间预算保持，完成后转正式用量，重复SHA不双计且账号独立', async () => {
    const f = fixture(); const reservation = await reserveEditorBlob(f.env,1,a,6,10); expect(reservation).not.toHaveProperty('existed');
    if ('existed' in reservation) throw new Error('unexpected existing');
    let resume!:()=>void; let entered!:()=>void;
    const gate = new Promise<void>(r=>{resume=r;}); const started = new Promise<void>(r=>{entered=r;});
    const put = f.bucket.put.getMockImplementation()!;
    f.bucket.put.mockImplementationOnce(async (key,value)=>{entered();await gate;return put(key,value);});
    const pending = putReservedEditorBlob(f.env,reservation,new Uint8Array(6)); await started;
    await expect(reserveEditorBlob(f.env,1,b,6,10)).rejects.toMatchObject({status:413});
    await expect(reserveEditorBlob(f.env,1,a,6,10)).rejects.toMatchObject({status:409});
    resume(); await pending;
    expect(await reservedEditorBytes(f.env,1)).toBe(0);
    expect(f.sqlite.prepare('SELECT bytes FROM editor_usage WHERE user_id=1').get()).toMatchObject({bytes:6});
    await expect(reserveEditorBlob(f.env,1,a,6,10)).resolves.toEqual({existed:true});
    await expect(reserveEditorBlob(f.env,2,a,6,10)).resolves.toBeTruthy();
    expect(await editorBlobObjectKey(f.env.DB,1,a)).toContain(reservation.token);
  });
  it('写入失败且R2清理失败不释放预算，下一轮确认删除才释放', async () => {
    const f = fixture(); const s = await reserveEditorBlob(f.env,1,a,6,10); if ('existed' in s) throw new Error('unexpected');
    f.bucket.put.mockImplementationOnce(async key=>{ f.objects.set(key,new Uint8Array(6));throw new Error('put interrupted'); }); f.failDelete(true);
    await expect(putReservedEditorBlob(f.env,s,new Uint8Array(6))).rejects.toMatchObject({status:503});
    expect(await reservedEditorBytes(f.env,1)).toBe(6);
    f.failDelete(false); await cleanupExpiredEditorBlobs(f.env); expect(await reservedEditorBytes(f.env,1)).toBe(0); expect(f.objects.size).toBe(0);
  });
  it('引用创建和GC使用相同账号CAS锁，其他账号不阻塞', async () => {
    const f = fixture(); let resume!:()=>void; let entered!:()=>void;
    const gate=new Promise<void>(r=>{resume=r;}); const started=new Promise<void>(r=>{entered=r;});
    const pending=withEditorAccountLock(f.env,1,async()=>{entered();await gate;}); await started;
    await expect(withEditorAccountLock(f.env,1,async()=>{})).rejects.toMatchObject({status:409});
    await expect(withEditorAccountLock(f.env,2,async()=>{})).resolves.toBeUndefined();
    resume(); await pending; await expect(withEditorAccountLock(f.env,1,async()=>{})).resolves.toBeUndefined();
  });
  it('过期旧writer不能注册对象，独立物理key不会删同SHA的新上传', async () => {
    const f=fixture(); const s=await reserveEditorBlob(f.env,1,a,6,10); if('existed' in s) throw new Error('unexpected');
    let resume!:()=>void; let entered!:()=>void; const gate=new Promise<void>(r=>{resume=r;});const started=new Promise<void>(r=>{entered=r;});
    const put=f.bucket.put.getMockImplementation()!; f.bucket.put.mockImplementationOnce(async(key,value)=>{entered();await gate;return put(key,value);});
    const pending=putReservedEditorBlob(f.env,s,new Uint8Array(6)).catch(error=>error); await started;
    await cleanupExpiredEditorBlobs(f.env,Date.now()+EDITOR_RESERVATION_TTL_MS+1);
    const newer=await reserveEditorBlob(f.env,1,a,6,10);if('existed' in newer)throw new Error('unexpected'); await putReservedEditorBlob(f.env,newer,new Uint8Array(6));
    resume(); expect(await pending).toMatchObject({status:409}); expect(f.objects.size).toBe(1); expect(await editorBlobObjectKey(f.env.DB,1,a)).toContain(newer.token);
  });
  it('幂等migration与运行时兼容既有blob，清理走复合索引且保留users恢复账本',async()=>{
    const f=fixture();await reserveEditorBlob(f.env,1,a,6,10);
    const sql=readFileSync(new URL('../../cloud/migrations/0010_editor_blob_reservations.sql',import.meta.url),'utf8');f.sqlite.exec(sql);f.sqlite.exec(sql);
    const plan=f.sqlite.prepare("EXPLAIN QUERY PLAN SELECT * FROM editor_blob_reservations WHERE state='writing' AND expires_at<=? OR state='cleanup' AND lease_until<=? LIMIT 20").all(Date.now(),Date.now()) as {detail:string}[];
    expect(plan.map(r=>r.detail).join('\n')).not.toMatch(/SCAN editor_blob_reservations/);
    expect(await editorBlobObjectKey(f.env.DB,1,b)).toBe(`editor/1/${b}`);
  });
});
