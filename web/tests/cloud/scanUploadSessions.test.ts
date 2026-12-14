import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { quotaFixture } from './quotaFixture';
import { createScanSession, reserveScanBytes, finishScan, readOwnedScan, claimScanForUse, finishScanUse, rollbackScanUse, cancelScanSession, reservedScanBytes, cleanupExpiredScanSessions, SCAN_TTL_MS, reservePersistentWrite, finishPersistentWrite, abortScanLease, assertScanLease } from '../../cloud/src/scanUploadSessions';

const fixtures: ReturnType<typeof quotaFixture>[] = [];
const fixture = () => { const f = quotaFixture(); fixtures.push(f); return f; };
const user = { id: 1, role: 'user' };
afterEach(() => { vi.restoreAllMocks(); fixtures.splice(0).forEach(f => f.sqlite.close()); });

describe('扫描暂存账号账本与实际字节预留', () => {
  it('两个并发扫描逐文件预留不能合计越过账号容量', async () => {
    const f = fixture(); const a = await createScanSession(f.env, user, 'tmp-zip/a.zip', 1); const b = await createScanSession(f.env, user, 'tmp-zip/b.zip', 1);
    const results = await Promise.allSettled([reserveScanBytes(f.env, a, 600_000), reserveScanBytes(f.env, b, 600_000)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(await reservedScanBytes(f.env, 1)).toBe(600_002);
  });
  it('分片原包与扫描暂存共用预算和三任务上限，其他账号独立',async()=>{
    const f=fixture();await createScanSession(f.env,user,'tmp-zip/a.zip',1);
    f.sqlite.prepare(`INSERT INTO multipart_upload_sessions(key,upload_id,user_id,declared_size,created_at,expires_at)
      VALUES('tmp-mp/held.zip','up',1,900000,?,?)`).run(Date.now(),Date.now()+SCAN_TTL_MS);
    await expect(createScanSession(f.env,user,'tmp-zip/b.zip',200000)).rejects.toMatchObject({status:413});
    await createScanSession(f.env,user,'tmp-zip/c.zip',1);
    await expect(createScanSession(f.env,user,'tmp-zip/d.zip',1)).rejects.toMatchObject({status:429});
    await expect(createScanSession(f.env,{id:2,role:'user'},'tmp-zip/e.zip',1)).resolves.toBeTruthy();
  });
  it('账号隔离、扫描未完成不可消费，正式副本预留和失败恢复不丢暂存容量', async () => {
    const f = fixture(); const s = await createScanSession(f.env, user, 'tmp-zip/a.zip', 1); await reserveScanBytes(f.env, s, 5);
    await expect(readOwnedScan(f.env, 2, s.uploadId)).resolves.toBeNull();
    await expect(readOwnedScan(f.env, 1, s.uploadId)).resolves.toBeNull();
    await finishScan(f.env, s);
    const consume = await claimScanForUse(f.env, user, s.uploadId, 10);
    expect(await reservedScanBytes(f.env, 1)).toBe(15);
    await expect(claimScanForUse(f.env, user, s.uploadId, 10)).rejects.toMatchObject({ status: 409 });
    await rollbackScanUse(f.env, consume);
    expect(await reservedScanBytes(f.env, 1)).toBe(5);
    expect(await readOwnedScan(f.env, 1, s.uploadId)).not.toBeNull();
  });
  it('清理失败保留所有预留，成功删除R2后才释放', async () => {
    const f = fixture(); const s = await createScanSession(f.env, user, 'tmp-zip/a.zip', 1);
    await reserveScanBytes(f.env, s, 5); await f.bucket.put(`tmp/${s.uploadId}/a.wav`, new Uint8Array(5)); await finishScan(f.env, s);
    f.failDelete(true); await expect(cancelScanSession(f.env, 1, s.uploadId)).rejects.toMatchObject({ status: 503 });
    expect(await reservedScanBytes(f.env, 1)).toBe(5);
    f.failDelete(false); await cleanupExpiredScanSessions(f.env);
    expect(await reservedScanBytes(f.env, 1)).toBe(0); expect(f.objects.size).toBe(0);
  });
  it('消费成功保守转账，真实持久文件由用量缓存计入，暂存不再双计', async () => {
    const f = fixture(); const s = await createScanSession(f.env, user, 'tmp-zip/a.zip', 1); await reserveScanBytes(f.env, s, 5); await finishScan(f.env, s);
    const c = await claimScanForUse(f.env, user, s.uploadId, 10);
    f.sqlite.exec('INSERT INTO libraries VALUES(1,1,0,NULL)'); await f.bucket.put('community/1/a.wav', new Uint8Array(10));
    await finishScanUse(f.env, c);
    expect(await reservedScanBytes(f.env, 1)).toBe(0);
    const p = await reservePersistentWrite(f.env, user, 5); await finishPersistentWrite(f.env, p);
    expect(f.sqlite.prepare('SELECT bytes FROM user_storage_cache_v2 WHERE user_id=1').get()).toMatchObject({ bytes: 10 });
  });
  it('过期账户记录仍计容量，恢复删除users不会丢失回收账本', async () => {
    const f = fixture(); const s = await createScanSession(f.env, user, 'tmp-zip/a.zip', 1); await reserveScanBytes(f.env, s, 5);
    f.sqlite.exec('CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES(1); DELETE FROM users');
    expect(await reservedScanBytes(f.env, 1)).toBe(6);
    await cleanupExpiredScanSessions(f.env, Date.now() + SCAN_TTL_MS + 1);
    expect(await reservedScanBytes(f.env, 1)).toBe(0);
  });
  it('清理单次最多3页，超过300文件保留账本继续回收', async () => {
    const f = fixture(); const s = await createScanSession(f.env, user, 'tmp-zip/a.zip', 1); await reserveScanBytes(f.env, s, 350); await finishScan(f.env, s);
    for (let i = 0; i < 350; i++) await f.bucket.put(`tmp/${s.uploadId}/${i}.wav`, new Uint8Array(1));
    await cancelScanSession(f.env, 1, s.uploadId); expect(f.bucket.list).toHaveBeenCalledTimes(3); expect(await reservedScanBytes(f.env, 1)).toBe(350);
    await cleanupExpiredScanSessions(f.env); expect(await reservedScanBytes(f.env, 1)).toBe(0);
  });
  it('迁移可重复应用，清理查询使用期限索引', async () => {
    const f = fixture(); await reservedScanBytes(f.env, 1);
    const sql = readFileSync(new URL('../../cloud/migrations/0009_scan_upload_sessions.sql', import.meta.url), 'utf8'); f.sqlite.exec(sql); f.sqlite.exec(sql);
    const plan = f.sqlite.prepare("EXPLAIN QUERY PLAN SELECT upload_id FROM scan_upload_sessions WHERE (state='ready' AND expires_at<=?) OR (state IN ('scanning','consuming','cleanup') AND lease_until<=?) LIMIT 20").all(Date.now(),Date.now()) as { detail: string }[];
    expect(plan.map(r => r.detail).join('\n')).not.toMatch(/SCAN scan_upload_sessions/);
  });
  it('清理完成后迟到的旧R2写入仍归属原UUID，失败保留预算而不删除新任务',async()=>{
    const f=fixture();const old=await createScanSession(f.env,user,'tmp-zip/old.zip',1);await reserveScanBytes(f.env,old,5);
    await cleanupExpiredScanSessions(f.env,Date.now()+SCAN_TTL_MS+1);
    const newer=await createScanSession(f.env,user,'tmp-zip/new.zip',1);
    await f.bucket.put(`tmp/${old.uploadId}/late.wav`,new Uint8Array(5));
    await expect(assertScanLease(f.env,old)).rejects.toMatchObject({status:409});
    f.failDelete(true);await expect(abortScanLease(f.env,old)).rejects.toMatchObject({status:503});
    expect(await reservedScanBytes(f.env,1)).toBe(7);
    f.failDelete(false);await cleanupExpiredScanSessions(f.env);
    expect(f.objects.size).toBe(0);await expect(assertScanLease(f.env,newer)).resolves.toBeUndefined();
  });
});
