import { afterEach, describe, expect, it } from 'vitest';
import { securityDbFixture } from './securityDbFixture';
import { quotaFixture } from './quotaFixture';
import { ensureRevisionSchema, decideLibraryRevision } from '../../cloud/src/libraryRevisions';
import { cleanupFailedLibraryWrites } from '../../cloud/src/revisionCleanup';
import { userStorageBytes } from '../../cloud/src/quota';

const fixtures: { sqlite: {close():void}; r2: ReturnType<typeof quotaFixture> }[]=[];
afterEach(()=>{for(const f of fixtures.splice(0)){f.sqlite.close();f.r2.sqlite.close();}});
async function fixture(){
  const f=securityDbFixture(),r2=quotaFixture();fixtures.push({...f,r2});
  f.sqlite.exec("ALTER TABLE libraries ADD COLUMN sound_storage TEXT DEFAULT 'community'; INSERT INTO users(id,username) VALUES(2,'owner'); INSERT INTO libraries(id,owner_id,library_name) VALUES(1,2,'safe');");
  const env={...f.env,SOUNDS:r2.bucket} as unknown as typeof f.env;
  await ensureRevisionSchema(f.db);
  return {...f,...r2,sqlite:f.sqlite,env};
}
function failed(f:Awaited<ReturnType<typeof fixture>>,state='failed',date='2000-01-01 00:00:00'){
  const id=crypto.randomUUID(),prefix=`community/1/revisions/${id}/`;
  f.sqlite.prepare('INSERT INTO library_revisions(id,library_id,version,notes,prefix,state,created_by,base_version,created_at) VALUES(?,1,\'1.1\',\'\',?,?,2,\'1.0\',?)').run(id,prefix,state,date);
  f.objects.set(prefix+'partial.wav',new Uint8Array([3,3]));return{id,prefix};
}
describe('失败库写入定时回收',()=>{
  it('十个过期旧根历史不阻塞后面的可回收版本',async()=>{
    const f=await fixture();
    for(let n=0;n<10;n++) f.sqlite.prepare("INSERT INTO library_revisions(id,library_id,version,notes,prefix,state,created_by,base_version,created_at) VALUES(?,1,'1','','community/1/','rejected',0,'1','1999-01-01')").run('legacy'+n);
    const r=failed(f);
    await cleanupFailedLibraryWrites(f.env);
    expect(f.objects.has(r.prefix+'partial.wav')).toBe(false);
    expect(f.sqlite.prepare("SELECT count(*) AS n FROM library_revisions WHERE state='rejected'").get()).toEqual({n:10});
  });
  it('重试删除同时回收旧 sounds、自己的覆盖和历史，保留官方与无关覆盖',async()=>{
    const f=await fixture(), r=failed(f,'approved');
    f.sqlite.exec(`UPDATE libraries SET sound_storage='sounds',initializing=2 WHERE id=1;
      INSERT INTO libraries(id,owner_id,library_name,is_system) VALUES(2,2,'official',1);
      INSERT INTO library_files(library_id,path) VALUES (1,'__extra__/own.wav'),(1,'__extra__/official.wav'),(2,'__extra__/official.wav');
      INSERT INTO library_revision_files VALUES('${r.id}','a.wav','a.wav','','wav',1,NULL)`);
    for(const key of ['sounds/a.wav','extra/own.wav','extra/official.wav','extra/other.wav']) f.objects.set(key,new Uint8Array([1]));
    f.failDelete(true); await cleanupFailedLibraryWrites(f.env);
    expect(f.sqlite.prepare('SELECT id FROM libraries WHERE id=1').get()).toBeTruthy();
    f.failDelete(false); await cleanupFailedLibraryWrites(f.env);
    expect([...f.objects.keys()].sort()).toEqual(['extra/official.wav','extra/other.wav']);
    expect(f.sqlite.prepare('SELECT id FROM libraries WHERE id=1').get()).toBeUndefined();
    expect(f.sqlite.prepare('SELECT * FROM library_revision_files').all()).toHaveLength(0);
    expect(f.sqlite.prepare('SELECT * FROM library_revisions').all()).toHaveLength(0);
  });
  it('R2删除失败保留库归属和实际计费，恢复后可清理释放',async()=>{
    const f=await fixture(),r=failed(f);expect(await userStorageBytes(f.env,2,{force:true})).toBe(2);
    f.failDelete(true);await cleanupFailedLibraryWrites(f.env);
    expect(f.sqlite.prepare('SELECT id FROM library_revisions').all()).toHaveLength(1);expect(await userStorageBytes(f.env,2,{force:true})).toBe(2);
    f.failDelete(false);await cleanupFailedLibraryWrites(f.env);
    expect(f.objects.has(r.prefix+'partial.wav')).toBe(false);expect(f.sqlite.prepare('SELECT id FROM library_revisions').all()).toHaveLength(0);expect(await userStorageBytes(f.env,2,{force:true})).toBe(0);
  });
  it('过期staging回收，新staging和当前公开前缀均保留',async()=>{
    const f=await fixture(),old=failed(f,'staging');
    // 同库只容许一个staging，将新事务放到独立库。
    f.sqlite.exec("INSERT INTO libraries(id,owner_id,library_name) VALUES(3,2,'live');");
    const id=crypto.randomUUID(),p=`community/3/revisions/${id}/`;
    f.sqlite.prepare("INSERT INTO library_revisions(id,library_id,version,notes,prefix,state,created_by,base_version) VALUES(?,3,'1.0','',?,'maintenance',2,'1.0')").run(id,p);
    f.objects.set(p+'safe.wav',new Uint8Array([5]));
    await cleanupFailedLibraryWrites(f.env);expect(f.objects.has(old.prefix+'partial.wav')).toBe(false);expect(f.objects.has(p+'safe.wav')).toBe(true);
    f.sqlite.prepare("UPDATE library_revisions SET state='failed',created_at='2000-01-01' WHERE id=?").run(id);f.sqlite.prepare('UPDATE libraries SET active_prefix=? WHERE id=3').run(p);
    await cleanupFailedLibraryWrites(f.env);expect(f.objects.has(p+'safe.wav')).toBe(true);
  });
  it('超过保留期的 rejected 回收 R2 前缀、revision 行并释放配额',async()=>{
    const f=await fixture(),r=failed(f,'rejected');expect(await userStorageBytes(f.env,2,{force:true})).toBe(2);
    await cleanupFailedLibraryWrites(f.env);
    expect(f.objects.has(r.prefix+'partial.wav')).toBe(false);expect(f.sqlite.prepare('SELECT id FROM library_revisions WHERE id=?').get(r.id)).toBeUndefined();expect(await userStorageBytes(f.env,2,{force:true})).toBe(0);
  });
  it('八天前提交、今天驳回的 rejected 从驳回时间起算，七天内保留',async()=>{
    const f=await fixture(),eightDaysAgo=new Date(Date.now()-8*24*60*60*1000).toISOString().replace('T',' ').slice(0,19),r=failed(f,'pending',eightDaysAgo);
    const decided=await decideLibraryRevision(f.env.DB,1,r.id,'reject');
    expect(decided.revision.rejected_at).toBeTruthy();
    await cleanupFailedLibraryWrites(f.env);
    expect(f.objects.has(r.prefix+'partial.wav')).toBe(true);
    expect(f.sqlite.prepare('SELECT state FROM library_revisions WHERE id=?').get(r.id)).toEqual({state:'rejected'});
  });
  it('真正驳回超过七天才回收 rejected',async()=>{
    const f=await fixture(),eightDaysAgo=new Date(Date.now()-8*24*60*60*1000).toISOString().replace('T',' ').slice(0,19),r=failed(f,'rejected');
    f.sqlite.prepare('UPDATE library_revisions SET rejected_at=? WHERE id=?').run(eightDaysAgo,r.id);
    await cleanupFailedLibraryWrites(f.env);
    expect(f.objects.has(r.prefix+'partial.wav')).toBe(false);
    expect(f.sqlite.prepare('SELECT id FROM library_revisions WHERE id=?').get(r.id)).toBeUndefined();
  });
  it('旧 rejected 行没有 rejected_at 时回退 created_at 判断',async()=>{
    const f=await fixture(),eightDaysAgo=new Date(Date.now()-8*24*60*60*1000).toISOString().replace('T',' ').slice(0,19),r=failed(f,'rejected',eightDaysAgo);
    expect(f.sqlite.prepare('SELECT rejected_at FROM library_revisions WHERE id=?').get(r.id)).toEqual({rejected_at:null});
    await cleanupFailedLibraryWrites(f.env);
    expect(f.objects.has(r.prefix+'partial.wav')).toBe(false);
    expect(f.sqlite.prepare('SELECT id FROM library_revisions WHERE id=?').get(r.id)).toBeUndefined();
  });
  it('保留期内的 rejected 不回收',async()=>{
    const f=await fixture(),r=failed(f,'rejected',new Date().toISOString().replace('T',' ').slice(0,19));
    await cleanupFailedLibraryWrites(f.env);
    expect(f.objects.has(r.prefix+'partial.wav')).toBe(true);expect(f.sqlite.prepare('SELECT state FROM library_revisions WHERE id=?').get(r.id)).toEqual({state:'rejected'});expect(await userStorageBytes(f.env,2,{force:true})).toBe(2);
  });
  it('当前公开前缀的 rejected 永不回收',async()=>{
    const f=await fixture(),r=failed(f,'rejected');f.sqlite.prepare('UPDATE libraries SET active_prefix=? WHERE id=1').run(r.prefix);
    await cleanupFailedLibraryWrites(f.env);
    expect(f.objects.has(r.prefix+'partial.wav')).toBe(true);expect(f.sqlite.prepare('SELECT state FROM library_revisions WHERE id=?').get(r.id)).toEqual({state:'rejected'});expect(await userStorageBytes(f.env,2,{force:true})).toBe(2);
  });
  it('失败首次建库保留至R2确认删除，进行中的建库不回收',async()=>{
    const f=await fixture();f.sqlite.exec('UPDATE libraries SET initializing=2 WHERE id=1');f.objects.set('community/1/partial.wav',new Uint8Array([2]));
    f.failDelete(true);await cleanupFailedLibraryWrites(f.env);expect(f.sqlite.prepare('SELECT id FROM libraries WHERE id=1').get()).toBeTruthy();
    f.failDelete(false);await cleanupFailedLibraryWrites(f.env);expect(f.sqlite.prepare('SELECT id FROM libraries WHERE id=1').get()).toBeUndefined();expect(f.objects.size).toBe(0);
    f.sqlite.exec("INSERT INTO libraries(id,owner_id,library_name,initializing) VALUES(4,2,'working',1)");f.objects.set('community/4/file.wav',new Uint8Array([1]));
    await cleanupFailedLibraryWrites(f.env);expect(f.objects.has('community/4/file.wav')).toBe(true);
  });
});
