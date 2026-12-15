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
import { apiOwnerFileAdd, apiOwnerFileDelete, apiOwnerFileRename, apiOwnerFileReplace } from '../../cloud/src/ownerFiles';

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
function replaceRequest(bytes = new Uint8Array([9, 9, 9, 9])) {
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
    expect(objects.get(libraryFileKey(lib, 'a.wav'))).toEqual(new Uint8Array([9, 9, 9, 9]));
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
    expect((await apiAdminFileReplace(replaceRequest(new Uint8Array([8, 8])), env)).status).toBe(200);
    const newest = (await current()).active_prefix;
    expect(fixture.sqlite.prepare('SELECT state FROM library_revisions WHERE prefix=?').get(managed)).toEqual({ state: 'failed' });
    await cleanupFailedLibraryWrites(env);
    expect([...objects.keys()].some(key => key.startsWith(managed))).toBe(false);
    expect(objects.get(newest + 'a.wav')).toEqual(new Uint8Array([8, 8]));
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
