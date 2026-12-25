import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession, getLibrary } from '../../cloud/src/db';
import { ensureRevisionSchema, historicalRevisionFiles, decideLibraryRevision } from '../../cloud/src/libraryRevisions';
import { libraryFileKey } from '../../cloud/src/libraryStorage';
import { apiRestoreVersion } from '../../cloud/src/libraries';
import { userStorageBytes } from '../../cloud/src/quota';
import { cleanupFailedLibraryWrites } from '../../cloud/src/revisionCleanup';
import { securityDbFixture } from './securityDbFixture';
import type { Env } from '../../cloud/src/env';

vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
import { apiAdminFileDelete, apiAdminFileReplace } from '../../cloud/src/adminOps';
import { apiOwnerFileAdd, apiOwnerFileDelete, apiOwnerFileRename, apiOwnerFileReplace, apiOwnerFilesOrganize } from '../../cloud/src/ownerFiles';
import worker from '../../cloud/src/worker';
import { classifyMutationEvents } from '../../cloud/src/siteEvents';

const approvedId = '11111111-1111-4111-8111-111111111111';
const approvedPrefix = `community/1/revisions/${approvedId}/`;
let fixture: ReturnType<typeof securityDbFixture>;
let env: Env;
let token: string;
let objects: Map<string, Uint8Array>;
let onPut: ((key: string) => void) | undefined;
let failPut: ((key: string) => boolean) | undefined;
let failDelete = false;
let writes: string[];

beforeEach(async () => {
  fixture = securityDbFixture();
  fixture.sqlite.exec(`ALTER TABLE libraries ADD COLUMN sound_storage TEXT;
    INSERT INTO users(id,osu_id,username,role) VALUES(1,101,'owner','user'),(2,102,'admin','admin');`);
  await ensureRevisionSchema(fixture.db);
  fixture.sqlite.prepare(`INSERT INTO libraries(id,owner_id,library_name,version,verification_status,active_prefix)
    VALUES(1,1,'library','1.0','approved',?)`).run(approvedPrefix);
  fixture.sqlite.exec(`INSERT INTO library_files(id,library_id,filename,path,category,format,size,duration)
    VALUES(1,1,'a.wav','a.wav','','wav',3,NULL),(2,1,'b.wav','b.wav','','wav',2,NULL);
    INSERT INTO library_versions(id,library_id,version,notes,file_changes,review_status,revision_id)
    VALUES(1,1,'1.0','','{}','approved','${approvedId}');
    INSERT INTO library_revisions(id,library_id,version,notes,prefix,state,created_by,base_version,file_count,total_size,version_row_id)
    VALUES('${approvedId}',1,'1.0','','${approvedPrefix}','approved',1,'1.0',2,5,1);
    INSERT INTO library_revision_files(revision_id,filename,path,category,format,size,duration)
    SELECT '${approvedId}',filename,path,category,format,size,duration FROM library_files;`);
  objects = new Map([[approvedPrefix + 'a.wav', new Uint8Array([1, 1, 1])], [approvedPrefix + 'b.wav', new Uint8Array([2, 2])]]);
  writes = []; onPut = undefined; failPut = undefined; failDelete = false;
  const etag = (bytes:Uint8Array) => createHash('md5').update(bytes).digest('hex');
  const bucket = {
    async head(key: string) { const bytes = objects.get(key); return bytes ? { key, size: bytes.byteLength, etag:etag(bytes), httpMetadata: {} } : null; },
    async get(key: string) {
      const bytes = objects.get(key); if (!bytes) return null;
      return { key, size: bytes.byteLength, etag:etag(bytes), httpMetadata: {}, body: new Response(bytes.slice()).body,
        async arrayBuffer() { return bytes.slice().buffer; } };
    },
    async put(key: string, value: BodyInit) {
      writes.push(key);
      if (failPut?.(key)) throw new Error('fixture copy failure');
      objects.set(key, new Uint8Array(await new Response(value).arrayBuffer()));
      onPut?.(key);
      return {};
    },
    async delete(keys: string | string[]) {
      if (failDelete) throw new Error('fixture cleanup failure');
      for (const key of typeof keys === 'string' ? [keys] : keys) objects.delete(key);
    },
    async list({ prefix = '' }: { prefix?: string }) {
      return { objects: [...objects].filter(([key]) => key.startsWith(prefix)).map(([key, bytes]) => ({ key, size: bytes.byteLength })), truncated: false };
    },
  } as unknown as R2Bucket;
  env = { ...fixture.env, SOUNDS: bucket };
  token = await createSession(fixture.db, 2);
});
afterEach(() => { fixture.sqlite.close(); vi.restoreAllMocks(); });

function deleteRequest() {
  return new Request('https://example.test/api/admin/files', { method: 'DELETE', headers: { Cookie: `osl_session=${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ libraryId: 1, path: 'a.wav' }) });
}
function minimalWav(tag = 9) {
  const bytes = new Uint8Array(48);
  const view = new DataView(bytes.buffer);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); view.setUint32(4, 40, true); bytes.set([0x57, 0x41, 0x56, 0x45], 8);
  bytes.set([0x66, 0x6d, 0x74, 0x20], 12); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 44100, true); view.setUint32(28, 88200, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  bytes.set([0x64, 0x61, 0x74, 0x61], 36); view.setUint32(40, 4, true); bytes.fill(tag, 44);
  return bytes;
}
function replaceRequest(bytes = minimalWav(9)) {
  const form = new FormData(); form.set('libraryId', '1'); form.set('path', 'a.wav'); form.set('file', new File([bytes], 'a.wav'));
  return new Request('https://example.test/api/admin/files/replace', { method: 'POST', headers: { Cookie: `osl_session=${token}` }, body: form });
}
async function current() { return (await getLibrary(fixture.db, 1))!; }

describe('后台文件维护保留批准版本的原始内容', () => {
  it('历史对象在核对与复制之间被等长替换时，恢复返回 422 并撤销暂存', async () => {
    const key=approvedPrefix+'b.wav';
    const get=env.SOUNDS.get.bind(env.SOUNDS);
    vi.spyOn(env.SOUNDS,'get').mockImplementation(async (name, options) => {
      if(name===key) objects.set(name,new Uint8Array([7,8]));
      return get(name,options);
    });
    const ownerToken=await createSession(fixture.db,1);
    const req=new Request('https://example.test/api/libraries/1/versions/1.0/restore',{
      method:'POST',headers:{Cookie:`osl_session=${ownerToken}`},
    });
    expect((await apiRestoreVersion(req,env,'1','1.0')).status).toBe(422);
    expect((await current()).active_prefix).toBe(approvedPrefix);
    expect([...objects.keys()].sort()).toEqual([approvedPrefix+'a.wav',key]);
    expect(fixture.sqlite.prepare("SELECT id FROM library_revisions WHERE state='staging'").all()).toEqual([]);
  });
  it.each([['1.0',404],['0.9',422]] as const)('恢复 %s 的请求不能先把当前库写成历史证据', async (version,status) => {
    fixture.sqlite.exec('DELETE FROM library_revision_files; DELETE FROM library_revisions; UPDATE libraries SET active_prefix=NULL');
    objects=new Map([['community/1/a.wav',new Uint8Array(3)],['community/1/b.wav',new Uint8Array(2)],['community/1/versions/0.9/old.wav',new Uint8Array(1)]]);
    const before=await current(), stored=[...objects];
    const files=()=>fixture.sqlite.prepare('SELECT * FROM library_files ORDER BY id').all(), expected=files();
    const access=await createSession(fixture.db,1);
    const request=new Request(`https://example.test/api/libraries/1/versions/${version}/restore`,{method:'POST',headers:{Cookie:`osl_session=${access}`}});
    expect((await apiRestoreVersion(request,env,'1',version)).status).toBe(status);
    expect(fixture.sqlite.prepare('SELECT * FROM library_revisions').all()).toEqual([]);
    expect(fixture.sqlite.prepare('SELECT * FROM library_revision_files').all()).toEqual([]);
    expect(await current()).toEqual(before); expect(files()).toEqual(expected);
    expect([...objects]).toEqual(stored); expect(writes).toEqual([]);
  });
  it('仍服务旧目录且无法核对残缺历史时，管理员替换不会覆盖修复来源', async () => {
    fixture.sqlite.exec(`UPDATE libraries SET active_prefix=NULL;
      UPDATE library_revisions SET prefix='community/1/',total_size=999;
      DELETE FROM library_revision_files WHERE path='b.wav';`);
    objects = new Map([['community/1/a.wav', new Uint8Array([1,1,1])], ['community/1/b.wav', new Uint8Array([2,2])]]);
    const before = await current();
    const response = await apiAdminFileReplace(replaceRequest(), env);
    expect(response.status).toBe(409);
    expect(await current()).toEqual(before);
    expect(writes).toHaveLength(0);
    expect(fixture.sqlite.prepare('SELECT path FROM library_revision_files').all()).toEqual([{ path: 'a.wav' }]);
  });
  it('恢复接口拒绝已有的残缺旧快照，当前清单、版本、字节和用量不变', async () => {
    fixture.sqlite.exec(`INSERT INTO library_revisions(id,library_id,version,notes,prefix,state,created_by,base_version,file_count,total_size)
      VALUES('legacy',1,'0.9','旧版内容','community/1/','approved',0,'0.9',2,6);
      INSERT INTO library_revision_files VALUES('legacy','old.wav','old.wav','','wav',3,NULL)`);
    objects.set('community/1/old.wav', new Uint8Array([8, 8, 8]));
    const ownerToken = await createSession(fixture.db, 1);
    const req = new Request('https://example.test/api/libraries/1/versions/0.9/restore', {
      method: 'POST', headers: { Cookie: `osl_session=${ownerToken}` },
    });
    const rows = () => fixture.sqlite.prepare('SELECT * FROM library_files WHERE library_id=1 ORDER BY id').all();
    const before = await current(), files = rows(), stored = [...objects];
    const response = await apiRestoreVersion(req, env, '1', '0.9');
    expect(response.status).toBe(422);
    expect((await response.json()).error).toContain('快照清单');
    expect(await current()).toEqual(before);
    expect(rows()).toEqual(files);
    expect([...objects]).toEqual(stored);
    expect(writes).toHaveLength(0);
    expect(fixture.sqlite.prepare('SELECT COUNT(*) AS n FROM library_versions').get()).toEqual({ n: 1 });
  });
  it('HTTP 替换切换完整当前目录，批准快照仍返回原始字节，存储账本计入全部复制', async () => {
    const response = await apiAdminFileReplace(replaceRequest(), env);
    expect(response.status).toBe(200);
    const lib = await current();
    expect(lib.active_prefix).not.toBe(approvedPrefix);
    expect(objects.get(libraryFileKey(lib, 'a.wav'))).toEqual(minimalWav(9));
    expect(objects.get(libraryFileKey(lib, 'b.wav'))).toEqual(new Uint8Array([2, 2]));
    const history = await historicalRevisionFiles(env, lib, '1.0');
    expect(objects.get(history.find(e => e.file.path === 'a.wav')!.key)).toEqual(new Uint8Array([1, 1, 1]));
    expect(fixture.sqlite.prepare("SELECT state FROM library_revisions WHERE prefix=?").get(lib.active_prefix)).toEqual({ state: 'managed' });
    expect(await userStorageBytes(env, 1, { force: true })).toBe([...objects.values()].reduce((n, bytes) => n + bytes.byteLength, 0));
    expect(fixture.sqlite.prepare('SELECT * FROM storage_write_reservations').all()).toEqual([]);
  });

  it('HTTP 删除只影响当前索引与新目录，历史文件、历史清单以及未删除的文件保持完整', async () => {
    const response = await apiAdminFileDelete(deleteRequest(), env);
    expect(response.status).toBe(200);
    const lib = await current();
    expect(lib.active_prefix).not.toBe(approvedPrefix);
    expect(fixture.sqlite.prepare('SELECT path FROM library_files ORDER BY id').all()).toEqual([{ path: 'b.wav' }]);
    expect(objects.has(libraryFileKey(lib, 'a.wav'))).toBe(false);
    expect(objects.get(libraryFileKey(lib, 'b.wav'))).toEqual(new Uint8Array([2, 2]));
    expect((await historicalRevisionFiles(env, lib, '1.0')).map(e => e.file.path)).toEqual(['a.wav', 'b.wav']);
    expect(objects.get(approvedPrefix + 'a.wav')).toEqual(new Uint8Array([1, 1, 1]));
  });

  it('旧 Lasse sounds/ 原件成为历史，新目录生成完整 audio/tree 元数据且不混入未登记文件', async () => {
    fixture.sqlite.exec('DELETE FROM library_revision_files; DELETE FROM library_revisions; UPDATE libraries SET active_prefix=NULL,sound_storage=\'sounds\';');
    objects = new Map([['sounds/a.wav', new Uint8Array([1, 1, 1])], ['sounds/b.wav', new Uint8Array([2, 2])], ['sounds/unregistered.wav', new Uint8Array([7])]]);
    expect((await apiAdminFileReplace(replaceRequest(), env)).status).toBe(200);
    const lib = await current();
    expect(objects.get('sounds/a.wav')).toEqual(new Uint8Array([1, 1, 1]));
    const audio = JSON.parse(new TextDecoder().decode(objects.get(lib.active_prefix + '_index/audio.json')));
    expect(audio.sounds.map((file: { path: string }) => file.path)).toEqual(['a.wav', 'b.wav']);
    expect(objects.has(lib.active_prefix + '_index/tree.json')).toBe(true);
    expect(objects.has(lib.active_prefix + 'unregistered.wav')).toBe(false);
    expect((await historicalRevisionFiles(env, lib, '1.0')).find(e => e.file.path === 'a.wav')!.key).toBe('sounds/a.wav');
  });

  it('复制失败保留原公开指针、当前索引和原件，清理自己的半成品', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    failPut = key => key.endsWith('b.wav');
    const response = await apiAdminFileReplace(replaceRequest(), env);
    expect(response.status).toBe(500);
    expect((await current()).active_prefix).toBe(approvedPrefix);
    expect(fixture.sqlite.prepare('SELECT size FROM library_files WHERE id=1').get()).toEqual({ size: 3 });
    expect([...objects.keys()].sort()).toEqual([approvedPrefix + 'a.wav', approvedPrefix + 'b.wav']);
  });

  it('审批或另一个维护先切换时返回 409，不能覆盖获胜指针、索引或清理获胜目录', async () => {
    const winner = 'community/1/revisions/22222222-2222-4222-8222-222222222222/';
    onPut = () => {
      onPut = undefined;
      fixture.sqlite.prepare('UPDATE libraries SET active_prefix=?,version=\'2.0\' WHERE id=1').run(winner);
      fixture.sqlite.exec('UPDATE library_files SET size=99 WHERE id=1');
      objects.set(winner + 'a.wav', new Uint8Array([8]));
    };
    expect((await apiAdminFileReplace(replaceRequest(), env)).status).toBe(409);
    expect((await current()).active_prefix).toBe(winner);
    expect(fixture.sqlite.prepare('SELECT size FROM library_files WHERE id=1').get()).toEqual({ size: 99 });
    expect(objects.get(winner + 'a.wav')).toEqual(new Uint8Array([8]));
  });

  it('过期回收已将 maintenance 改为 failed 时不能发布，header 与公开切换必须同一事务 CAS', async () => {
    onPut = () => { onPut = undefined; fixture.sqlite.exec("UPDATE library_revisions SET state='failed' WHERE state='maintenance'"); };
    expect((await apiAdminFileReplace(replaceRequest(), env)).status).toBe(409);
    expect((await current()).active_prefix).toBe(approvedPrefix);
    expect(fixture.sqlite.prepare('SELECT size FROM library_files WHERE id=1').get()).toEqual({ size: 3 });
  });

  it('当前指针变化后旧候审仍可驳回，但批准必须重新提交以防覆盖管理变更', async () => {
    const id = '33333333-3333-4333-8333-333333333333';
    fixture.sqlite.prepare(`INSERT INTO library_revisions(id,library_id,version,notes,prefix,state,created_by,base_prefix,base_version)
      VALUES(?,1,'2.0','',?,'pending',1,?,'1.0')`).run(id, `community/1/revisions/${id}/`, approvedPrefix);
    expect((await apiAdminFileDelete(deleteRequest(), env)).status).toBe(200);
    await expect(decideLibraryRevision(fixture.db, 1, id, 'approve')).rejects.toMatchObject({ status: 409 });
    expect((await decideLibraryRevision(fixture.db, 1, id, 'reject')).revision.state).toBe('rejected');
  });

  it('按库主真实容量预留，空间不足时在任何 R2 写入前拒绝，不能使用执行管理员的豁免', async () => {
    fixture.sqlite.exec("INSERT INTO settings(key,value) VALUES('maxStorageMBPerUser','1');");
    objects.set(approvedPrefix + 'b.wav', new Uint8Array(600 * 1024));
    expect((await apiAdminFileReplace(replaceRequest(), env)).status).toBe(413);
    expect(writes).toEqual([]);
    expect((await current()).active_prefix).toBe(approvedPrefix);
  });

  it('失败复制的清理失败时保留 failed 账本，用量先计入残留对象再释放写入预留', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    failPut = key => key.endsWith('b.wav'); failDelete = true;
    expect((await apiAdminFileReplace(replaceRequest(), env)).status).toBe(500);
    expect(fixture.sqlite.prepare("SELECT state FROM library_revisions WHERE id!=?").all(approvedId)).toEqual([{ state: 'failed' }]);
    expect([...objects.keys()].some(key => !key.startsWith(approvedPrefix))).toBe(true);
    expect(await userStorageBytes(env, 1, { force: true })).toBe([...objects.values()].reduce((n, bytes) => n + bytes.byteLength, 0));
    expect((await current()).active_prefix).toBe(approvedPrefix);
  });

  it('连续维护将无批准历史引用的旧 managed 副本标记回收，cron 不删除批准历史或当前目录', async () => {
    expect((await apiAdminFileReplace(replaceRequest(), env)).status).toBe(200);
    const managed = (await current()).active_prefix;
    expect((await apiAdminFileReplace(replaceRequest(minimalWav(8)), env)).status).toBe(200);
    const newest = (await current()).active_prefix;
    expect(fixture.sqlite.prepare('SELECT state FROM library_revisions WHERE prefix=?').get(managed)).toEqual({ state: 'failed' });
    await cleanupFailedLibraryWrites(env);
    expect([...objects.keys()].some(key => key.startsWith(managed))).toBe(false);
    expect(objects.get(newest + 'a.wav')).toEqual(minimalWav(8));
    expect(objects.get(approvedPrefix + 'a.wav')).toEqual(new Uint8Array([1, 1, 1]));
  });

  it('最后一次租约检查之后回收抢赢，发布 SQL 自身仍阻止 pointer/file 更新', async () => {
    const prepare = fixture.db.prepare.bind(fixture.db);
    fixture.db.prepare = (sql: string) => {
      const statement = prepare(sql);
      if (sql.startsWith("UPDATE library_revisions SET state='managed'")) {
        const run = statement.run.bind(statement);
        statement.run = async () => { fixture.sqlite.exec("UPDATE library_revisions SET state='failed' WHERE state='maintenance'"); return run(); };
      }
      return statement;
    };
    expect((await apiAdminFileReplace(replaceRequest(), env)).status).toBe(409);
    expect((await current()).active_prefix).toBe(approvedPrefix);
    expect(fixture.sqlite.prepare('SELECT size FROM library_files WHERE id=1').get()).toEqual({ size: 3 });
  });

  it('发布事务的索引写入失败时 header 和公开指针一起回滚，保留原内容', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fixture.sqlite.exec("CREATE TRIGGER fixture_write_failure BEFORE UPDATE ON library_files BEGIN SELECT RAISE(ABORT,'fixture'); END;");
    expect((await apiAdminFileReplace(replaceRequest(), env)).status).toBe(500);
    expect((await current()).active_prefix).toBe(approvedPrefix);
    expect(fixture.sqlite.prepare("SELECT state FROM library_revisions").all()).toEqual([{ state: 'approved' }]);
    expect([...objects.keys()].sort()).toEqual([approvedPrefix + 'a.wav', approvedPrefix + 'b.wav']);
  });

  it('仅当前文件清单在复制期间变化也会阻止发布，保留获胜的元数据', async () => {
    onPut = () => { onPut = undefined; fixture.sqlite.exec('UPDATE library_files SET duration=12 WHERE id=2'); };
    expect((await apiAdminFileReplace(replaceRequest(), env)).status).toBe(409);
    expect((await current()).active_prefix).toBe(approvedPrefix);
    expect(fixture.sqlite.prepare('SELECT duration FROM library_files WHERE id=2').get()).toEqual({ duration: 12 });
  });

  it('R2 迟到写入晚于 header 回收时复建 failed 所属账本，失败对象仍可后续清理', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    onPut = () => {
      onPut = undefined;
      fixture.sqlite.exec("DELETE FROM library_revision_files WHERE revision_id IN(SELECT id FROM library_revisions WHERE state='maintenance'); DELETE FROM library_revisions WHERE state='maintenance';");
    };
    failDelete = true;
    expect((await apiAdminFileReplace(replaceRequest(), env)).status).toBe(409);
    expect(fixture.sqlite.prepare("SELECT state FROM library_revisions WHERE id!=?").all(approvedId)).toEqual([{ state: 'failed' }]);
    failDelete = false;
    await cleanupFailedLibraryWrites(env);
    expect([...objects.keys()].sort()).toEqual([approvedPrefix + 'a.wav', approvedPrefix + 'b.wav']);
  });

  it('建库仍写入时管理操作返回 409，不与初始上传争用当前目录', async () => {
    fixture.sqlite.exec('UPDATE libraries SET initializing=1');
    expect((await apiAdminFileReplace(replaceRequest(), env)).status).toBe(409);
    expect(writes).toEqual([]);
    expect((await current()).active_prefix).toBe(approvedPrefix);
  });

  it('初审在复制期间先通过时不能按过期的 pending 状态发布或捕获历史', async () => {
    fixture.sqlite.exec("UPDATE libraries SET verification_status='pending'");
    onPut = () => { onPut = undefined; fixture.sqlite.exec("UPDATE libraries SET verification_status='approved'"); };
    expect((await apiAdminFileReplace(replaceRequest(), env)).status).toBe(409);
    expect((await current()).active_prefix).toBe(approvedPrefix);
    expect(fixture.sqlite.prepare('SELECT size FROM library_files WHERE id=1').get()).toEqual({ size: 3 });
  });

  it('官方静态文件继续只读，普通账号继续不能调用管理删除', async () => {
    fixture.sqlite.exec('UPDATE libraries SET is_system=1');
    expect((await apiAdminFileDelete(deleteRequest(), env)).status).toBe(403);
    token = await createSession(fixture.db, 1);
    fixture.sqlite.exec('UPDATE libraries SET is_system=0');
    expect((await apiAdminFileDelete(deleteRequest(), env)).status).toBe(403);
    expect(writes).toEqual([]);
    expect(objects.has(approvedPrefix + 'a.wav')).toBe(true);
  });
});

describe('库主批量整理', () => {
  const path = '/api/libraries/1/files/organize';
  let ownerToken: string;
  const request = (body: unknown, session = ownerToken) => new Request('https://example.test' + path, {
    method: 'POST', headers: { Cookie: 'osl_session=' + session, 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const organize = (body: unknown, session = ownerToken) => apiOwnerFilesOrganize(request(body, session), env, '1');
  const move = (from: string, to: string) => ({ from, to });
  const rows = () => fixture.sqlite.prepare('SELECT id,path,filename,category,size,duration FROM library_files WHERE library_id=1 ORDER BY id').all();
  const tags = () => fixture.sqlite.prepare('SELECT path,tag FROM file_tags WHERE library_id=1 ORDER BY id').all();
  const stats = () => fixture.sqlite.prepare('SELECT path,plays,downloads FROM file_stats WHERE library_id=1 ORDER BY plays').all();
  const revisions = () => fixture.sqlite.prepare('SELECT id,state FROM library_revisions').all();
  const original = () => {
    expect(revisions()).toEqual([{ id: approvedId, state: 'approved' }]);
    expect(fixture.sqlite.prepare('SELECT revision_id,path FROM library_revision_files ORDER BY path').all())
      .toEqual(['a.wav', 'b.wav'].map(path => ({ revision_id: approvedId, path })));
    expect([...objects.keys()].sort()).toEqual([approvedPrefix + 'a.wav', approvedPrefix + 'b.wav']);
  };
  beforeEach(async () => {
    ownerToken = await createSession(fixture.db, 1);
    fixture.sqlite.exec(`UPDATE library_files SET duration=id*0.5;
      INSERT INTO file_tags(library_id,path,tag) VALUES(1,'a.wav','same'),(1,'a.wav','first'),(1,'b.wav','same');
      INSERT INTO file_stats VALUES(1,'a.wav',10,1),(1,'b.wav',20,2);`);
  });

  it('Worker 分发 POST 并计入内容限流', async () => {
    fixture.sqlite.exec("INSERT OR REPLACE INTO schema_meta(key,v) VALUES('library-classification',3)");
    const res = await worker.fetch(request({}), env, { waitUntil() {} } as ExecutionContext);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, moved: 0, deleted: 0 });
    expect(fixture.sqlite.prepare("SELECT n FROM rate_limits WHERE k LIKE 'content:%'").get()).toEqual({ n: 1 });
  });
  it('仅 POST 失效当前库和文件清单', () => {
    expect(classifyMutationEvents('POST', path)).toEqual([
      { scope: 'libraries', libraryId: '1' }, { scope: 'library_files', libraryId: '1' },
    ]);
    expect(classifyMutationEvents('DELETE', path)).toEqual([]);
  });

  it('多文件归入目录、重命名整个目录、删除整个目录，每次仅发布一个副本并保留批准历史', async () => {
    fixture.sqlite.exec("UPDATE libraries SET verification_status='verified'");
    const res = await organize({ moves: [move('a.wav', 'Kit/a.wav'), move('b.wav', 'Kit/Sub/b.wav')] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, moved: 2, deleted: 0 });
    const first = (await current()).active_prefix;
    expect(first).not.toBe(approvedPrefix);
    expect(revisions()).toHaveLength(2);
    expect(writes).toHaveLength(4);
    expect((await organize({ moves: [move('Kit/a.wav', '新/a.wav'), move('Kit/Sub/b.wav', '新/Sub/b.wav')] })).status).toBe(200);
    const second = (await current()).active_prefix;
    expect(fixture.sqlite.prepare('SELECT state FROM library_revisions WHERE prefix=?').get(first)).toEqual({ state: 'failed' });
    expect(rows()).toEqual([
      { id: 1, path: '新/a.wav', filename: 'a.wav', category: '新', size: 3, duration: 0.5 },
      { id: 2, path: '新/Sub/b.wav', filename: 'b.wav', category: '新/Sub', size: 2, duration: 1 },
    ]);
    const index = (prefix: string, file: string) => JSON.parse(new TextDecoder().decode(objects.get(prefix + '_index/' + file + '.json')));
    expect(index(second, 'audio').sounds.map((f: { path: string }) => f.path).sort()).toEqual(['新/Sub/b.wav', '新/a.wav']);
    expect(index(second, 'tree').children[0]).toMatchObject({ path: '新', count: 2 });
    expect(objects.get(second + '新/Sub/b.wav')).toEqual(new Uint8Array([2, 2]));
    const removed = await organize({ deletes: ['新/a.wav', '新/Sub/b.wav'] });
    expect(await removed.json()).toEqual({ ok: true, moved: 0, deleted: 2 });
    expect([rows(), tags(), stats()]).toEqual([[], [], []]);
    const lib = await current();
    expect(index(lib.active_prefix, 'audio').sounds).toEqual([]);
    expect((await historicalRevisionFiles(env, lib, '1.0')).map(e => e.file.path)).toEqual(['a.wav', 'b.wav']);
    expect(objects.get(approvedPrefix + 'a.wav')).toEqual(new Uint8Array([1, 1, 1]));
    expect(fixture.sqlite.prepare('SELECT * FROM storage_write_reservations').all()).toEqual([]);
  });

  it.each([
    ['互换', 'b.wav', 'a.wav'],
    ['链式改名并清理目标孤儿', 'b.wav', 'old.wav'],
    ['仅大小写改名和恒等移动', 'A.WAV', 'b.wav'],
  ])('%s 按原路径复制，文件 ID、标签和统计跟随原文件', async (_, a, b) => {
    if (b === 'old.wav') fixture.sqlite.exec(`INSERT INTO file_tags(library_id,path,tag) VALUES(1,'old.wav','stale');
      INSERT INTO file_stats VALUES(1,'old.wav',99,99);`);
    const res = await organize({ moves: [move('a.wav', a), move('b.wav', b)] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, moved: b === 'b.wav' ? 1 : 2, deleted: 0 });
    expect(rows()).toEqual([
      { id: 1, path: a, filename: a, category: '', size: 3, duration: 0.5 },
      { id: 2, path: b, filename: b, category: '', size: 2, duration: 1 },
    ]);
    expect(tags()).toEqual([{ path: a, tag: 'same' }, { path: a, tag: 'first' }, { path: b, tag: 'same' }]);
    expect(stats()).toEqual([{ path: a, plays: 10, downloads: 1 }, { path: b, plays: 20, downloads: 2 }]);
    const prefix = (await current()).active_prefix;
    expect(objects.get(prefix + a)).toEqual(new Uint8Array([1, 1, 1]));
    expect(objects.get(prefix + b)).toEqual(new Uint8Array([2, 2]));
  });

  it('删除腾出的路径可以接收移动，不能继承已删文件的统计或标签', async () => {
    const res = await organize({ moves: [move('a.wav', 'b.wav')], deletes: ['b.wav'] });
    expect(await res.json()).toEqual({ ok: true, moved: 1, deleted: 1 });
    expect(rows()).toEqual([{ id: 1, path: 'b.wav', filename: 'b.wav', category: '', size: 3, duration: 0.5 }]);
    expect(tags()).toEqual([{ path: 'b.wav', tag: 'same' }, { path: 'b.wav', tag: 'first' }]);
    expect(stats()).toEqual([{ path: 'b.wav', plays: 10, downloads: 1 }]);
  });

  it('两个窗口持有同一清单，等长文件互换后旧窗口不能按原路径误删另一个文件', async () => {
    fixture.sqlite.exec('UPDATE library_files SET size=3,duration=1');
    objects.set(approvedPrefix + 'b.wav', new Uint8Array([2, 2, 2]));
    const digest = createHash('sha256').update('1:a.wav\n2:b.wav').digest('hex');
    const swap = await organize({
      moves: [move('a.wav', 'b.wav'), move('b.wav', 'a.wav')],
      expectedManifestSha256: digest.toUpperCase(),
    });
    expect(swap.status).toBe(200);
    const prefix = (await current()).active_prefix;
    expect(objects.get(prefix + 'a.wav')).toEqual(new Uint8Array([2, 2, 2]));
    const swapped = rows(), snapshot = revisions();
    expect(swapped.map(f => [f.id, f.path, f.size])).toEqual([[1, 'b.wav', 3], [2, 'a.wav', 3]]);
    const calls = (['head', 'get', 'list', 'put', 'delete'] as const).map(method => vi.spyOn(env.SOUNDS, method));
    const stale = await organize({ deletes: ['a.wav'], expectedManifestSha256: digest });
    expect.soft(stale.status).toBe(409);
    expect.soft(rows()).toEqual(swapped);
    expect(await stale.json()).toEqual({ error: '音效库文件清单已在其他窗口变更，请刷新后重试' });
    expect((await current()).active_prefix).toBe(prefix);
    expect(revisions()).toEqual(snapshot);
    for (const call of calls) expect(call).not.toHaveBeenCalled();

    const fresh = createHash('sha256').update('1:b.wav\n2:a.wav').digest('hex');
    const retry = await organize({ deletes: ['b.wav'], expectedManifestSha256: fresh });
    expect(retry.status).toBe(200);
    expect(rows().map(f => f.id)).toEqual([2]);
  });

  it('空操作和恒等移动也校验清单摘要，匹配时仍跳过发布', async () => {
    const digest = createHash('sha256').update('1:a.wav\n2:b.wav').digest('hex');
    for (const moves of [[], [move('a.wav', 'a.wav')]]) {
      expect((await organize({ moves, expectedManifestSha256: '0'.repeat(64) })).status).toBe(409);
      const res = await organize({ moves, expectedManifestSha256: digest });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, moved: 0, deleted: 0 });
    }
    expect(writes).toEqual([]);
    original();
  });

  it('清单摘要必须为 64 位十六进制字符串', async () => {
    for (const expectedManifestSha256 of [null, 42, false, {}, ['a'.repeat(64)], '', 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64)]) {
      expect((await organize({ expectedManifestSha256 })).status).toBe(422);
    }
    expect(writes).toEqual([]);
    original();
  });

  it('空操作或有效恒等移动返回 200，不创建版本或写入 R2', async () => {
    for (const body of [{}, { moves: [], deletes: [] }, { moves: [move('a.wav', 'a.wav')] }]) {
      const res = await organize(body);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, moved: 0, deleted: 0 });
    }
    expect(writes).toEqual([]);
    original();
  });
  it.each([
    ['缺少移动源', { moves: [move('missing.wav', 'x.wav')] }],
    ['缺少恒等源', { moves: [move('missing.wav', 'missing.wav')] }],
    ['缺少删除源', { deletes: ['missing.wav'] }],
    ['与保留文件重名', { moves: [move('a.wav', 'B.wav')] }],
    ['两个目标重名', { moves: [move('a.wav', 'x.wav'), move('b.wav', 'X.wav')] }],
  ] as const)('%s 拒绝整批', async (label, body) => {
    const res = await organize(body);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: label.startsWith('缺少') ? '文件清单已变化，请刷新后重试' : '目标路径存在重名冲突，请调整后再保存' });
    expect(writes).toEqual([]);
    original();
  });
  it('校验 JSON、实际字节上限、数组类型、操作总数及重复源', async () => {
    expect((await organize('{')).status).toBe(400);
    expect((await organize('{}'.padEnd(256 * 1024 + 1))).status).toBe(413);
    expect((await organize('{}'.padEnd(256 * 1024))).status).toBe(200);
    const deletes = Array.from({ length: 2000 }, (_, i) => i + '.wav');
    expect((await organize({ deletes })).status).toBe(409);
    for (const body of [
      null, [], { moves: null }, { deletes: {} }, { moves: [null] }, { deletes: [1] },
      { moves: [move('a.wav', 'a.mp3')] }, { moves: [move('a.wav', 'a.wav')], deletes },
      { moves: [move('a.wav', 'a.wav'), move('a.wav', 'x.wav')] },
      { deletes: ['a.wav', 'a.wav'] }, { moves: [move('a.wav', 'a.wav')], deletes: ['a.wav'] },
    ]) expect((await organize(body)).status).toBe(422);
    expect(writes).toEqual([]);
    original();
  });
  it('拒绝非法源、删除路径、非法目标及内部目录', async () => {
    for (const bad of ['', '../a.wav', '/a.wav', './a.wav', 'a//b.wav', 'a\\b.wav', 'x\0.wav', 'x\n.wav', 'x'.repeat(509) + '.wav']) {
      expect((await organize({ moves: [move(bad, 'x.wav')] })).status).toBe(422);
      expect((await organize({ moves: [move('a.wav', bad)] })).status).toBe(422);
      expect((await organize({ deletes: [bad] })).status).toBe(422);
    }
    for (const bad of ['C:/a.wav', 'versions/a.wav', 'revisions/a.wav', '_index/a.wav']) {
      expect((await organize({ moves: [move('a.wav', bad)] })).status).toBe(422);
    }
    expect(writes).toEqual([]);
    original();
  });
  it('登录写权限、库主、非系统、原创和审核门禁均在空操作前执行', async () => {
    expect((await organize({}, '')).status).toBe(401);
    expect((await organize({}, token)).status).toBe(404);
    fixture.sqlite.exec("UPDATE users SET status='suspended' WHERE id=1");
    expect((await organize({})).status).toBe(403);
    fixture.sqlite.exec("UPDATE users SET status='normal'; UPDATE libraries SET is_system=1");
    expect((await organize({})).status).toBe(404);
    fixture.sqlite.exec("UPDATE libraries SET is_system=0,source_type='reupload'");
    expect((await organize({})).status).toBe(409);
    fixture.sqlite.exec("UPDATE libraries SET source_type='original',verification_status='pending'");
    expect((await organize({})).status).toBe(409);
    fixture.sqlite.exec("UPDATE libraries SET verification_status='approved'; INSERT OR REPLACE INTO settings VALUES('reviewMode','all')");
    expect((await organize({})).status).toBe(409);
    expect(writes).toEqual([]);
  });
  it.each(['R2 写入失败', '源长度变化', '清单并发变化', 'D1 最终改名失败'])('%s 时撤销副本、预留和临时路径', async reason => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const before = rows(), oldTags = tags(), oldStats = stats();
    if (reason === 'R2 写入失败') failPut = key => key.endsWith('/y.wav');
    if (reason === '源长度变化') objects.set(approvedPrefix + 'b.wav', new Uint8Array(4));
    if (reason === '清单并发变化') onPut = () => { fixture.sqlite.exec('UPDATE library_files SET duration=9 WHERE id=2'); };
    if (reason === 'D1 最终改名失败') fixture.sqlite.exec(`CREATE TRIGGER stop_publish BEFORE UPDATE OF path ON library_files
      WHEN NEW.path='x.wav' BEGIN SELECT RAISE(ABORT,'fixture'); END;`);
    const res = await organize({ moves: [move('a.wav', 'x.wav'), move('b.wav', 'y.wav')] });
    expect(res.status).toBe(reason.endsWith('失败') ? 500 : 409);
    expect(writes.length).toBeGreaterThan(0);
    expect((await current()).active_prefix).toBe(approvedPrefix);
    if (reason === '清单并发变化') before[1].duration = 9;
    expect(rows()).toEqual(before);
    expect(tags()).toEqual(oldTags);
    expect(stats()).toEqual(oldStats);
    expect(fixture.sqlite.prepare('SELECT * FROM storage_write_reservations').all()).toEqual([]);
    original();
  });
});

describe('库主单文件维护', () => {
  const wav = () => new Uint8Array(readFileSync('public/samples/official/v2/normal/hitclap.wav'));
  const ownerRequest = (path: string, body: BodyInit, headers: Record<string, string> = {}) => new Request('https://example.test' + path, {
    method: 'POST', headers: { Cookie: 'osl_session=' + ownerToken, ...headers }, body,
  });
  let ownerToken = '';
  beforeEach(async () => { ownerToken = await createSession(fixture.db, 1); });
  it.each(['数量', '清单大小', '实际大小'])('追加超过单库%s上限时不写新版本', async limit => {
    const head = vi.spyOn(env.SOUNDS, 'head');
    if (limit === '数量') {
      fixture.sqlite.exec(`WITH RECURSIVE nums(n) AS (VALUES(3) UNION ALL SELECT n+1 FROM nums WHERE n<5000)
        INSERT INTO library_files(library_id,filename,path,category,format,size)
        SELECT 1,n||'.wav',n||'.wav','','wav',1 FROM nums`);
    } else if (limit === '清单大小') {
      fixture.sqlite.exec('UPDATE library_files SET size=536870912');
    } else {
      head.mockResolvedValue({ size: 512 * 1024 * 1024 } as R2Object);
    }
    const form = new FormData();
    form.set('file', new File([wav()], 'c.wav'));
    const res = await apiOwnerFileAdd(ownerRequest('/api/libraries/1/file/add', form), env, '1');
    expect(res.status).toBe(413);
    expect(await res.text()).toContain('单库');
    if (limit !== '实际大小') expect(head).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
    expect((await current()).active_prefix).toBe(approvedPrefix);
  });

  it('重命名后新清单记录实际大小，未知长度的旧声明仍不能自动恢复', async () => {
    fixture.sqlite.exec(`DELETE FROM library_revision_files; DELETE FROM library_revisions;
      UPDATE libraries SET active_prefix=NULL; UPDATE library_files SET size=0 WHERE path='a.wav'`);
    objects = new Map([['community/1/a.wav', new Uint8Array([1,1,1])], ['community/1/b.wav', new Uint8Array([2,2])]]);
    const renamed = await apiOwnerFileRename(ownerRequest('/api/libraries/1/file/rename',
      JSON.stringify({ path: 'a.wav', newPath: 'renamed.wav' }), { 'Content-Type': 'application/json' }), env, '1');
    expect(renamed.status).toBe(200);
    expect(fixture.sqlite.prepare("SELECT size FROM library_files WHERE path='renamed.wav'").get()).toEqual({ size: 3 });
    const lib=await current();
    await expect(historicalRevisionFiles(env,lib,'1.0')).rejects.toMatchObject({status:422});
    expect(await current()).toEqual(lib);
    expect(fixture.sqlite.prepare("SELECT f.size FROM library_revision_files f JOIN library_revisions r ON f.revision_id=r.id WHERE r.prefix='community/1/' AND f.path='a.wav'").get()).toEqual({size:0});
    expect(objects.get('community/1/a.wav')).toEqual(new Uint8Array([1,1,1]));
  });

  it('替换 / 重命名 / 追加 / 删除都切换完整当前目录，并保留旧批准对象', async () => {
    const replaced = await apiOwnerFileReplace(ownerRequest('/api/libraries/1/file/replace', (() => {
      const form = new FormData(); form.set('path', 'a.wav'); form.set('file', new File([wav()], 'a.wav')); return form;
    })()), env, '1');
    expect(replaced.status).toBe(200);
    let lib = await current();
    expect(objects.get(libraryFileKey(lib, 'a.wav'))).toEqual(wav());

    const renamed = await apiOwnerFileRename(ownerRequest('/api/libraries/1/file/rename', JSON.stringify({ path: 'a.wav', newPath: 'renamed.wav' }), { 'Content-Type': 'application/json' }), env, '1');
    expect(renamed.status).toBe(200);
    lib = await current();
    expect(fixture.sqlite.prepare('SELECT path FROM library_files ORDER BY path').all()).toEqual([{ path: 'b.wav' }, { path: 'renamed.wav' }]);
    expect(objects.get(libraryFileKey(lib, 'renamed.wav'))).toEqual(wav());

    const added = await apiOwnerFileAdd(ownerRequest('/api/libraries/1/file/add', (() => {
      const form = new FormData(); form.set('file', new File([wav()], 'c.wav')); form.set('folder', 'extras'); return form;
    })()), env, '1');
    expect(added.status).toBe(200);
    lib = await current();
    expect(fixture.sqlite.prepare("SELECT path, category FROM library_files WHERE path='extras/c.wav'").get()).toEqual({ path: 'extras/c.wav', category: 'extras' });
    expect(objects.get(libraryFileKey(lib, 'extras/c.wav'))).toEqual(wav());

    const deleted = await apiOwnerFileDelete(ownerRequest('/api/libraries/1/file', JSON.stringify({ path: 'b.wav' }), { 'Content-Type': 'application/json' }), env, '1');
    expect(deleted.status).toBe(200);
    expect(fixture.sqlite.prepare("SELECT 1 FROM library_files WHERE path='b.wav'").get()).toBeUndefined();
    expect(objects.get(approvedPrefix + 'a.wav')).toEqual(new Uint8Array([1, 1, 1]));
  });

  it('只允许库主；转载 / 审核模式 all 会拒绝单文件维护', async () => {
    const body = JSON.stringify({ path: 'a.wav', newPath: 'renamed.wav' });
    const asAdmin = new Request('https://example.test/api/libraries/1/file/rename', { method: 'POST', headers: { Cookie: 'osl_session=' + token, 'Content-Type': 'application/json' }, body });
    expect((await apiOwnerFileRename(asAdmin, env, '1')).status).toBe(404);
    fixture.sqlite.exec("UPDATE libraries SET source_type='reupload'");
    expect((await apiOwnerFileRename(ownerRequest('/api/libraries/1/file/rename', body, { 'Content-Type': 'application/json' }), env, '1')).status).toBe(409);
    fixture.sqlite.exec("UPDATE libraries SET source_type='original'");
    fixture.sqlite.exec("INSERT OR REPLACE INTO settings(key,value) VALUES('reviewMode','all')");
    expect((await apiOwnerFileRename(ownerRequest('/api/libraries/1/file/rename', body, { 'Content-Type': 'application/json' }), env, '1')).status).toBe(409);
  });
});
