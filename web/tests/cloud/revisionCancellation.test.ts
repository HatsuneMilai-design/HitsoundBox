import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSession } from '../../cloud/src/db';
import { ensureRevisionSchema, decideLibraryRevision } from '../../cloud/src/libraryRevisions';
import { cleanupFailedLibraryWrites, cleanupFailedRevision } from '../../cloud/src/revisionCleanup';
import { userStorageBytes } from '../../cloud/src/quota';
import { quotaFixture } from './quotaFixture';
import { securityDbFixture } from './securityDbFixture';

vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
vi.mock('../../cloud/src/libraryClassification', async original => ({
  ...await original<typeof import('../../cloud/src/libraryClassification')>(), ensureLibraryClassification: async () => {},
}));
vi.mock('../../cloud/src/fileCounts', async original => ({
  ...await original<typeof import('../../cloud/src/fileCounts')>(), ensureFileCounts: async () => {},
}));
import worker from '../../cloud/src/worker';

const open: { close(): void }[] = [];
afterEach(() => { for (const db of open.splice(0)) db.close(); });
async function fixture(token = crypto.randomUUID()) {
  const f = securityDbFixture(), r2 = quotaFixture();
  open.push(f.sqlite, r2.sqlite);
  f.sqlite.exec(`ALTER TABLE libraries ADD COLUMN sound_storage TEXT DEFAULT 'community';
    INSERT INTO users(id,username,role) VALUES(2,'owner','user'),(3,'admin','admin'),(4,'super','superadmin'),(5,'other','user');
    INSERT INTO libraries(id,owner_id,library_name,verification_status) VALUES(1,2,'current','approved');`);
  await ensureRevisionSchema(f.db);
  const currentId = crypto.randomUUID(), historyId = crypto.randomUUID();
  const prefix = (id: string) => `community/1/revisions/${id}/`;
  for (const [id, state, version, name, size] of [
    [currentId, 'approved', '1.0', 'current.wav', 3],
    [historyId, 'approved', '0.9', 'history.wav', 2],
    [token, 'pending', '1.1', 'new.wav', 4],
  ] as const) {
    f.sqlite.prepare(`INSERT INTO library_revisions(id,library_id,version,notes,prefix,state,created_by,base_version,total_size)
      VALUES(?,1,?,'',?,?,2,'1.0',?)`).run(id, version, prefix(id), state, size);
    f.sqlite.prepare("INSERT INTO library_revision_files VALUES(?,?,?,'','wav',?,NULL)").run(id, name, name, size);
    r2.objects.set(prefix(id) + name, new Uint8Array(size).fill(size));
    if (state === 'approved') f.sqlite.prepare(`INSERT INTO library_versions(library_id,version,notes,revision_id)
      VALUES(1,?,'',?)`).run(version, id);
  }
  f.sqlite.prepare('UPDATE libraries SET active_prefix=? WHERE id=1').run(prefix(currentId));
  f.sqlite.exec("INSERT INTO library_files(library_id,filename,path,category,format,size) VALUES(1,'current.wav','current.wav','','wav',3)");
  const env = { ...f.env, SOUNDS: r2.bucket, RATE_LIMITS: 'off', EDGE_CACHE: 'off' } as unknown as typeof f.env;
  async function cancel(userId: number | null = 2, id = token) {
    const headers = new Headers({ Origin: 'https://example.test' });
    if (userId !== null) headers.set('Cookie', `osl_session=${await createSession(f.db, userId)}`);
    return worker.fetch(new Request(`https://example.test/api/libraries/1/revisions/${id}`, { method: 'DELETE', headers }), env, { waitUntil() {} } as unknown as ExecutionContext);
  }
  const publicState = () => ({
    library: f.sqlite.prepare('SELECT version,active_prefix,verification_status FROM libraries WHERE id=1').get(),
    files: f.sqlite.prepare('SELECT * FROM library_files').all(),
    versions: f.sqlite.prepare('SELECT * FROM library_versions').all(),
    approved: f.sqlite.prepare("SELECT * FROM library_revisions WHERE state='approved' ORDER BY id").all(),
    approvedFiles: f.sqlite.prepare("SELECT * FROM library_revision_files WHERE revision_id IN (SELECT id FROM library_revisions WHERE state='approved') ORDER BY revision_id").all(),
  });
  return { ...f, ...r2, sqlite: f.sqlite, db: f.db, env, token, prefix: prefix(token), cancel, publicState };
}

describe('取消候审版本后的有界持久清理', () => {
  it('删除故障仍留下failed归属和真实计费，cron恢复后才释放，不改当前或批准历史', async () => {
    const f = await fixture(), before = f.publicState();
    expect(await userStorageBytes(f.env, 2, { force: true })).toBe(9);
    f.failDelete(true);
    const response = await f.cancel();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, cleanupPending: true });
    expect(f.sqlite.prepare('SELECT state FROM library_revisions WHERE id=?').get(f.token)).toEqual({ state: 'failed' });
    expect(f.sqlite.prepare('SELECT revision_id FROM library_revision_files WHERE revision_id=?').get(f.token)).toBeTruthy();
    expect(await userStorageBytes(f.env, 2, { force: true })).toBe(9);
    f.failDelete(false);
    await cleanupFailedLibraryWrites(f.env);
    expect(f.sqlite.prepare('SELECT id FROM library_revisions WHERE id=?').get(f.token)).toBeUndefined();
    expect(f.sqlite.prepare('SELECT revision_id FROM library_revision_files WHERE revision_id=?').get(f.token)).toBeUndefined();
    expect(f.objects.has(f.prefix + 'new.wav')).toBe(false);
    expect(await userStorageBytes(f.env, 2, { force: true })).toBe(5);
    expect(f.publicState()).toEqual(before);
  });

  it('正常取消只清自身UUID区域和文件记录，其他库候审、当前和历史字节保持原样', async () => {
    const f = await fixture(), before = f.publicState();
    const other = crypto.randomUUID(), prefix = `community/8/revisions/${other}/`;
    f.sqlite.exec("INSERT INTO libraries(id,owner_id,library_name) VALUES(8,5,'other')");
    f.sqlite.prepare("INSERT INTO library_revisions(id,library_id,version,notes,prefix,state,created_by,base_version) VALUES(?,8,'1.1','',?,'pending',5,'1.0')").run(other, prefix);
    f.objects.set(prefix + 'other.wav', new Uint8Array([7]));
    const keep = [...f.objects].filter(([key]) => !key.startsWith(f.prefix));
    const response = await f.cancel();
    expect(response.status).toBe(200); expect(await response.json()).toEqual({ ok: true });
    expect(f.sqlite.prepare('SELECT id FROM library_revisions WHERE id=?').get(f.token)).toBeUndefined();
    expect(f.sqlite.prepare('SELECT * FROM library_revision_files WHERE revision_id=?').all(f.token)).toEqual([]);
    expect([...f.objects]).toEqual(keep); expect(f.publicState()).toEqual(before);
    expect(f.sqlite.prepare('SELECT state FROM library_revisions WHERE id=?').get(other)).toEqual({ state: 'pending' });
  });

  it('超过单轮清理预算仍留failed和剩余真实计费，下一轮cron续收', async () => {
    const f = await fixture();
    for (let i = 0; i < 300; i++) f.objects.set(f.prefix + `extra-${i}.wav`, new Uint8Array([1]));
    const response = await f.cancel();
    expect(await response.json()).toEqual({ ok: true, cleanupPending: true });
    expect(f.sqlite.prepare('SELECT state FROM library_revisions WHERE id=?').get(f.token)).toEqual({ state: 'failed' });
    expect([...f.objects.keys()].filter(key => key.startsWith(f.prefix))).toHaveLength(1);
    expect(await userStorageBytes(f.env, 2, { force: true })).toBe(9);
    await cleanupFailedLibraryWrites(f.env);
    expect(f.sqlite.prepare('SELECT id FROM library_revisions WHERE id=?').get(f.token)).toBeUndefined();
    expect(await userStorageBytes(f.env, 2, { force: true })).toBe(5);
  });

  it.each([[null, 401], [5, 404], [3, 404], [4, 200], [2, 200]] as const)('用户%s取消返回%s，拒绝请求不能改变提交或字节', async (user, status) => {
    const f = await fixture(), before = [...f.objects];
    expect((await f.cancel(user)).status).toBe(status);
    if (status !== 200) {
      expect(f.sqlite.prepare('SELECT state FROM library_revisions WHERE id=?').get(f.token)).toEqual({ state: 'pending' });
      expect([...f.objects]).toEqual(before);
    }
  });

  it.each([2, 4])('暂停的账号%s即使是库主或超管也不能取消', async user => {
    const f = await fixture(); f.sqlite.prepare("UPDATE users SET status='suspended' WHERE id=?").run(user);
    expect((await f.cancel(user)).status).toBe(403);
    expect(f.sqlite.prepare('SELECT state FROM library_revisions WHERE id=?').get(f.token)).toEqual({ state: 'pending' });
    expect(f.objects.has(f.prefix + 'new.wav')).toBe(true);
  });

  it('正常清理和等待清理时重复取消均明确返回409，不重写拒绝历史', async () => {
    const f = await fixture(); expect((await f.cancel()).status).toBe(200); expect((await f.cancel()).status).toBe(409);
    const g = await fixture(); g.failDelete(true); await g.cancel();
    expect((await g.cancel()).status).toBe(409);
    expect(g.sqlite.prepare('SELECT state FROM library_revisions WHERE id=?').get(g.token)).toEqual({ state: 'failed' });
  });

  it('管理员驳回继续保留rejected历史和字节，库主取消和cron均不能误删', async () => {
    const f = await fixture();
    await decideLibraryRevision(f.db, 1, f.token, 'reject');
    expect((await f.cancel()).status).toBe(409);
    await cleanupFailedLibraryWrites(f.env);
    expect(f.sqlite.prepare('SELECT state FROM library_revisions WHERE id=?').get(f.token)).toEqual({ state: 'rejected' });
    expect(f.objects.has(f.prefix + 'new.wav')).toBe(true);
    expect(await userStorageBytes(f.env, 2, { force: true })).toBe(9);
  });

  it('36个十六进制字符不等于严格UUID，畸形提交标识不能取消或回收', async () => {
    const f = await fixture('a'.repeat(36));
    expect((await f.cancel()).status).toBe(404);
    expect(f.sqlite.prepare('SELECT state FROM library_revisions WHERE id=?').get(f.token)).toEqual({ state: 'pending' });
    expect(f.objects.has(f.prefix + 'new.wav')).toBe(true);
  });

  it('取消状态batch第二条故障全部回滚pending，R2与当前和历史均不变化', async () => {
    const f = await fixture(), before = f.publicState(), bytes = [...f.objects];
    f.sqlite.exec("CREATE TRIGGER fail_cancel BEFORE UPDATE OF state ON library_revisions WHEN NEW.state='failed' BEGIN SELECT RAISE(ABORT,'DB unavailable'); END;");
    expect((await f.cancel()).status).toBe(500);
    expect(f.sqlite.prepare('SELECT state,decision_nonce FROM library_revisions WHERE id=?').get(f.token)).toEqual({ state: 'pending', decision_nonce: null });
    expect([...f.objects]).toEqual(bytes); expect(f.publicState()).toEqual(before);
    expect(f.bucket.delete).not.toHaveBeenCalled();
  });

  it.each(['approved', 'current'] as const)('每轮删除前再次核对%s变化，不能误删已批准或当前区域', async change => {
    const f = await fixture(); f.sqlite.prepare("UPDATE library_revisions SET state='failed' WHERE id=?").run(f.token);
    f.bucket.list.mockImplementationOnce(async () => {
      if (change === 'approved') f.sqlite.prepare("UPDATE library_revisions SET state='approved' WHERE id=?").run(f.token);
      else f.sqlite.prepare('UPDATE libraries SET active_prefix=? WHERE id=1').run(f.prefix);
      return { objects: [{ key: f.prefix + 'new.wav', size: 4 }], truncated: false };
    });
    expect(await cleanupFailedRevision(f.env, f.token)).toBe(false);
    expect(f.bucket.delete).not.toHaveBeenCalled(); expect(f.objects.has(f.prefix + 'new.wav')).toBe(true);
    expect(f.sqlite.prepare('SELECT id FROM library_revisions WHERE id=?').get(f.token)).toBeTruthy();
    expect(f.sqlite.prepare('SELECT revision_id FROM library_revision_files WHERE revision_id=?').get(f.token)).toBeTruthy();
  });

  it('已由其他调用清空并删除头记录时重复清理幂等，批准历史继续保留', async () => {
    const f = await fixture(), before = f.publicState();
    expect((await f.cancel()).status).toBe(200);
    expect(await cleanupFailedRevision(f.env, f.token)).toBe(true);
    await cleanupFailedLibraryWrites(f.env);
    expect(f.publicState()).toEqual(before); expect(f.objects.size).toBe(2);
  });
});
