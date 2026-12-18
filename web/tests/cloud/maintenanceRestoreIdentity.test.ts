/* eslint-disable @typescript-eslint/no-explicit-any -- 真SQLite与D1 batch的恢复并发适配器 */
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zipSync } from 'fflate';
const calls = vi.hoisted(() => ({ invalidation: vi.fn(async () => {}), log: vi.fn(async () => {}) }));
vi.mock('../../cloud/src/guards', async original => ({ ...await original<typeof import('../../cloud/src/guards')>(), requireRole: async () => ({ user: { id: 1, role: 'superadmin' } }) }));
vi.mock('../../cloud/src/quota', async original => ({ ...await original<typeof import('../../cloud/src/quota')>(), invalidateAllUserStorage: calls.invalidation }));
vi.mock('../../cloud/src/libraries', () => ({ logAdminAction: calls.log }));
vi.mock('../../cloud/src/favoriteBeatmaps', async original => ({ ...await original<typeof import('../../cloud/src/favoriteBeatmaps')>(), ensureFavoriteBeatmaps: async () => {} }));
vi.mock('../../cloud/src/libraryClassification', async original => ({ ...await original<typeof import('../../cloud/src/libraryClassification')>(), repairLibraryClassification: async () => {} }));
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
import { retireCover } from '../../cloud/src/coverWrites';
import { ensureEventMediaGc } from '../../cloud/src/eventMediaLifecycle';
import { ensureEventPostsSchema } from '../../cloud/src/eventPostSchema';
import { libraryAudioSnapshot } from '../../cloud/src/restoreGuards';
import { apiAdminBackupRestore } from '../../cloud/src/adminOps';
const fixtures: ReturnType<typeof fixture>[] = [];
function fixture(count = 2) {
 const sqlite = new DatabaseSync(':memory:');
 sqlite.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,osu_id INTEGER UNIQUE,username TEXT); CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE workshop_projects(id TEXT,user_id INTEGER,name TEXT); CREATE TABLE workshop_project_blobs(project_id TEXT,user_id INTEGER,sha256 TEXT);
 CREATE TABLE editor_blobs(user_id INTEGER,sha256 TEXT,size INTEGER); CREATE TABLE editor_saves(id TEXT,user_id INTEGER); CREATE TABLE editor_usage(user_id INTEGER,bytes INTEGER);
 INSERT INTO settings VALUES('before','intact'); INSERT INTO workshop_projects VALUES('private',2,'secret'); INSERT INTO workshop_project_blobs VALUES('private',2,'source');
 INSERT INTO editor_blobs VALUES(2,'source',10); INSERT INTO editor_saves VALUES('private-map',2); INSERT INTO editor_usage VALUES(2,10);`);
 for(let id = 1; id <= count; id++) sqlite.prepare('INSERT INTO users VALUES(?,?,?)').run(id,1000 + id,`current-${id}`);
 const commands: string[] = []; let beforeBatch: (() => void) | undefined;
 const db = {
  prepare(sql: string) { let args: any[] = []; const stmt = {
   sql, bind(...values: any[]) { args=values; return stmt; },
   async first() { return sqlite.prepare(sql).get(...args) ?? null; }, async all() { return { results: sqlite.prepare(sql).all(...args) }; },
   async run() { commands.push(sql); const r=sqlite.prepare(sql).run(...args); return { meta:{ changes:Number(r.changes) } }; },
  }; return stmt; },
  batch: vi.fn(async (statements: any[]) => { const action=beforeBatch;beforeBatch=undefined;action?.();sqlite.exec('BEGIN');try{const results=[];for(const stmt of statements)results.push(await stmt.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;} }),
 };
 const bucket={ put:vi.fn(), delete:vi.fn(), get:vi.fn(), list:vi.fn() };
 const snapshot=()=>Object.fromEntries(['users','settings','workshop_projects','workshop_project_blobs','editor_blobs','editor_saves','editor_usage'].map(table=>[table,sqlite.prepare(`SELECT * FROM ${table}`).all()]));
 const result={sqlite,db,bucket,commands,snapshot,env:{DB:db,SOUNDS:bucket} as any,onBatch(action:()=>void){beforeBatch=action;}};fixtures.push(result);return result;
}
function restore(users: any[] | null, files:Record<string,unknown> = {}) {
 const entries:Record<string,Uint8Array>={};if(users)entries['meta/users.json']=new TextEncoder().encode(JSON.stringify(users));
 for(const [name,value]of Object.entries(files))entries[name]=new TextEncoder().encode(JSON.stringify(value));
 const data=zipSync(entries,{level:0}),form=new FormData();form.set('file',new File([data],'backup.zip',{type:'application/zip'}));return new Request('https://local.test/api/admin/backup/restore',{method:'POST',body:form});
}
const identities=(count=2)=>Array.from({length:count},(_,i)=>({id:i+1,osu_id:1001+i,username:`restored-${i+1}`}));
function noWrites(f:ReturnType<typeof fixture>){expect(f.db.batch).not.toHaveBeenCalled();expect(f.commands).toEqual([]);expect(calls.invalidation).not.toHaveBeenCalled();expect(calls.log).not.toHaveBeenCalled();expect(f.bucket.put).not.toHaveBeenCalled();expect(f.bucket.delete).not.toHaveBeenCalled();}
beforeEach(()=>vi.clearAllMocks());afterEach(()=>fixtures.splice(0).forEach(f=>f.sqlite.close()));
describe('维护恢复保持账号身份与私人工程隔离',()=>{
 it('非用户表后批次唯一键失败时，用户资料及原设置一起回滚',async()=>{
  const f=fixture(),before=f.snapshot();const rows=Array.from({length:1100},(_,i)=>({key:`key-${i}`,value:'restore'}));rows[1000].key='key-0';
  const response=await apiAdminBackupRestore(restore(identities(),{'meta/settings.json':rows}),f.env);
  expect(response.status).toBe(500);expect(f.snapshot()).toEqual(before);expect(calls.log).not.toHaveBeenCalled();
 });
 it('缺少最高ID账号时409，在所有数据库/R2写前拒绝，后续新增账号不能复用该ID',async()=>{
  const f=fixture(),before=f.snapshot();const response=await apiAdminBackupRestore(restore(identities(1),{'meta/settings.json':[{key:'after',value:'unsafe'}]}),f.env);
  expect(response.status).toBe(409);expect((await response.json()).error).toContain('账号');expect(f.snapshot()).toEqual(before);noWrites(f);
  f.sqlite.prepare('INSERT INTO users(osu_id,username) VALUES(?,?)').run(2000,'new-account');expect(f.sqlite.prepare('SELECT id FROM users WHERE osu_id=2000').get()).toMatchObject({id:3});
  expect(f.sqlite.prepare('SELECT * FROM workshop_projects WHERE user_id=3').all()).toEqual([]);
 });
 it.each(['rebind','swap'] as const)('同ID换osu身份或交换映射（%s）409且无写入',async mode=>{
  const f=fixture(),before=f.snapshot(),users=identities();users[0].osu_id=mode==='swap'?1002:3000;if(mode==='swap')users[1].osu_id=1001;
  expect((await apiAdminBackupRestore(restore(users),f.env)).status).toBe(409);expect(f.snapshot()).toEqual(before);noWrites(f);
 });
 it.each(['OSU_ID','ID','rowid','_rowid_','oid'])('拒绝SQLite列别名%s，不能以另一拼写重绑账号',async alias=>{
  const f=fixture(),before=f.snapshot(),users:any[]=identities();users[0]={id:1,[alias]:9000,...users[0]};
  expect((await apiAdminBackupRestore(restore(users),f.env)).status).toBe(422);expect(f.snapshot()).toEqual(before);noWrites(f);
 });
 it('完整同身份备份正常恢复资料及其它元数据，私人数据保持且不DELETE users',async()=>{
  const f=fixture(),before=f.snapshot();const response=await apiAdminBackupRestore(restore(identities(),{'meta/settings.json':[{key:'after',value:'safe'}]}),f.env);
  expect(response.status).toBe(200);expect(f.sqlite.prepare('SELECT * FROM users ORDER BY id').all()).toEqual(identities());
  expect(f.sqlite.prepare('SELECT * FROM settings').all()).toEqual([{key:'after',value:'safe'}]);for(const table of ['workshop_projects','workshop_project_blobs','editor_blobs','editor_saves','editor_usage'])expect(f.snapshot()[table]).toEqual(before[table]);
  expect(f.commands.some(sql=>/DELETE\s+FROM\s+users\b/i.test(sql))).toBe(false);
 });
 it('预检后OAuth新增账号：实际同batch guard拒绝并回滚，不能先改资料或清理其它表',async()=>{
  const f=fixture();let afterLogin:unknown;f.onBatch(()=>{f.sqlite.prepare('INSERT INTO users(osu_id,username) VALUES(?,?)').run(9000,'concurrent-login');afterLogin=f.snapshot();});
  const response=await apiAdminBackupRestore(restore(identities(),{'meta/settings.json':[{key:'after',value:'unsafe'}]}),f.env);
  expect(response.status).toBe(409);expect(f.snapshot()).toEqual(afterLogin);expect(calls.invalidation).not.toHaveBeenCalled();expect(calls.log).not.toHaveBeenCalled();expect(f.bucket.put).not.toHaveBeenCalled();
  expect(f.commands.every(sql=>/^SELECT\b/.test(sql))).toBe(true);
 });
 it('600账号一次原子恢复，无旧499拆批空窗且ID映射保留',async()=>{
  const f=fixture(600);expect((await apiAdminBackupRestore(restore(identities(600)),f.env)).status).toBe(200);
  expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM users').get()).toMatchObject({n:600});expect(f.sqlite.prepare('SELECT username FROM users WHERE id=600').get()).toMatchObject({username:'restored-600'});
  expect(f.db.batch).toHaveBeenCalledTimes(1);expect(f.db.batch.mock.calls[0][0]).toHaveLength(2);
 });
 it('重复users别名拒绝，不允许第二份清表或重绑',async()=>{
  const f=fixture(),before=f.snapshot();expect((await apiAdminBackupRestore(restore(identities(),{'meta/users.JSON':identities(1)}),f.env)).status).toBe(422);expect(f.snapshot()).toEqual(before);noWrites(f);
 });
 it('超过原子用户绑定预算在写前413，不能回退成危险分批',async()=>{
  const f=fixture(),users=identities();users[0].username='x'.repeat(1024*1024);const before=f.snapshot();expect((await apiAdminBackupRestore(restore(users),f.env)).status).toBe(413);expect(f.snapshot()).toEqual(before);noWrites(f);
 });
});

describe('局部恢复的外键闭包和目标库的事务保护',()=>{
 it.each(['same','missing','replacement','legacy-missing','oversize'])('按社区音频的对象清单核对恢复（%s）',async scenario=>{
  const f=fixture();
  f.sqlite.exec(`CREATE TABLE libraries(id INTEGER PRIMARY KEY,owner_id INTEGER,version TEXT);
   INSERT INTO libraries VALUES(7,1,'1.0');
   CREATE TABLE library_files(library_id INTEGER,path TEXT,size INTEGER);
   INSERT INTO library_files VALUES(7,'a.wav',5)`);
  const libs=[{id:7,owner_id:1,version:'1.0'}],audio=[{library_id:7,path:'a.wav',size:5}];
  const object={key:'community/7/a.wav',size:5,etag:'original'};
  f.bucket.list.mockResolvedValue({objects:[object],truncated:false});
  const snapshot=await libraryAudioSnapshot(f.env.SOUNDS,libs,audio,false);
  const payload:Record<string,unknown>={'meta/libraries.json':libs,'meta/library_files.json':audio};
  if(scenario!=='legacy-missing')payload['manifest.json']={format:'osl-d1-json-1',tables:{libraries:1,library_files:1},libraryAudio:snapshot};
  if(scenario.includes('missing'))f.bucket.list.mockResolvedValue({objects:[],truncated:false});
  if(scenario==='replacement')f.bucket.list.mockResolvedValue({objects:[{...object,etag:'different'}],truncated:false});
  if(scenario==='oversize')f.bucket.list.mockResolvedValue({objects:[],truncated:true,cursor:'next'});
  const result=await apiAdminBackupRestore(restore(null,payload),f.env);
  expect(result.status).toBe(scenario==='same'?200:scenario==='oversize'?413:409);
  if(scenario!=='same') noWrites(f);
  expect(f.bucket.get).not.toHaveBeenCalled();
 });

 it.each([{owner_id:2},{id:2},{created_at:'old'},{sound_storage:'sounds'},{is_system:1}])('备份与实际音效库身份不符（%o）时回滚整笔事务',async change=>{
  const f=fixture();
  f.sqlite.exec(`CREATE TABLE libraries(id INTEGER PRIMARY KEY,owner_id INTEGER,created_at TEXT,sound_storage TEXT,is_system INTEGER,initializing INTEGER DEFAULT 0);
    INSERT INTO libraries VALUES(1,1,'now','community',0,0)`);
  const original=f.sqlite.prepare('SELECT * FROM libraries').get();
  const response=await apiAdminBackupRestore(restore(null,{'meta/libraries.json':[{...original,...change}],
    'meta/settings.json':[{key:'other',value:'changed'}]}),f.env);
  expect(response.status).toBe(409);
  expect(f.sqlite.prepare('SELECT * FROM libraries').get()).toEqual(original);
  expect(f.sqlite.prepare('SELECT key FROM settings').get()).toEqual({key:'before'});
 });

 it.each(['claimed','removed','moved','partial','valid'])('活动图片恢复与回收在同一事务互斥（%s）',async scenario=>{
  const f=fixture();
  await ensureEventPostsSchema(f.env.DB);
  await ensureEventMediaGc(f.env.DB);
  const id=crypto.randomUUID()+'.jpg',key='event-posts/media/'+id;
  f.sqlite.prepare("INSERT INTO event_media VALUES(?,?,'image/jpeg',4,1,1)").run(id,key);
  f.sqlite.exec("INSERT INTO event_posts(id,author_id,title,body,category,feature_type,published_at,created_at,updated_at) VALUES('p',1,'title','current','event','none',1,1,1)");
  const files:Record<string,unknown>={'meta/event_post_comments.json':[
    {id:'c',post_id:'p',author_id:1,body:'![image](/api/events/media/'+id+')',created_at:2}]};
  if(scenario!=='partial')files['meta/event_media.json']=f.sqlite.prepare('SELECT * FROM event_media').all();
  f.onBatch(()=>{
    if(scenario==='removed') f.sqlite.exec('DELETE FROM event_media');
    if(scenario==='moved') f.sqlite.exec("UPDATE event_media SET r2_key='new-key'");
    if(scenario==='claimed'||scenario==='partial') f.sqlite.prepare('INSERT INTO event_media_gc VALUES(?,?)').run(id,key);
  });
  const result=await apiAdminBackupRestore(restore(null,files),f.env);
  expect(result.status).toBe(scenario==='valid'?200:409);
  expect(f.sqlite.prepare('SELECT * FROM event_post_comments').all()).toHaveLength(scenario==='valid'?1:0);
  expect(f.sqlite.prepare('SELECT r2_key FROM event_media').get()?.r2_key).toBe(scenario==='removed'?undefined:scenario==='moved'?'new-key':key);
 });

 it.each(['favorites','editor_bookmark_scopes','editor_bookmarks'])('%s 单表导入在写入前拒绝，后代行保持不变',async table=>{
  const f=fixture();
  f.sqlite.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE favorites(id INTEGER PRIMARY KEY);
    CREATE TABLE favorite_beatmap_snapshots(favorite_id INTEGER PRIMARY KEY REFERENCES favorites(id) ON DELETE CASCADE);
    CREATE TABLE editor_bookmark_scopes(id INTEGER PRIMARY KEY);
    CREATE TABLE editor_bookmarks(id INTEGER PRIMARY KEY,scope INTEGER REFERENCES editor_bookmark_scopes(id) ON DELETE CASCADE);
    CREATE TABLE editor_bookmark_comments(id INTEGER PRIMARY KEY,bookmark_id INTEGER REFERENCES editor_bookmarks(id) ON DELETE CASCADE);
    INSERT INTO favorites VALUES(1); INSERT INTO favorite_beatmap_snapshots VALUES(1);
    INSERT INTO editor_bookmark_scopes VALUES(1); INSERT INTO editor_bookmarks VALUES(1,1); INSERT INTO editor_bookmark_comments VALUES(1,1)`);
  expect((await apiAdminBackupRestore(restore(null,{[`meta/${table}.json`]:f.sqlite.prepare(`SELECT * FROM ${table}`).all()}),f.env)).status).toBe(422);
  noWrites(f);expect(f.sqlite.prepare('SELECT * FROM favorite_beatmap_snapshots').all()).toHaveLength(1);
  expect(f.sqlite.prepare('SELECT * FROM editor_bookmark_comments').all()).toHaveLength(1);
 });
 it('在包内声明父子两表时按依赖顺序原子恢复',async()=>{
  const f=fixture();f.sqlite.exec('CREATE TABLE favorites(id INTEGER PRIMARY KEY);CREATE TABLE favorite_beatmap_snapshots(favorite_id INTEGER REFERENCES favorites(id) ON DELETE CASCADE);');
  expect((await apiAdminBackupRestore(restore(null,{'meta/favorite_beatmap_snapshots.json':[{favorite_id:7}],'meta/favorites.json':[{id:7}]}),f.env)).status).toBe(200);
  expect(f.sqlite.prepare('SELECT * FROM favorite_beatmap_snapshots').all()).toEqual([{favorite_id:7}]);
 });
 it.each([
  ['UPDATE libraries SET initializing=1',false],['UPDATE libraries SET initializing=2',false],
  ['UPDATE libraries SET initializing=2',true],['DELETE FROM libraries',true],
  ["INSERT INTO library_revisions VALUES('staging')",true],
 ] as const)('目标库操作 %s，提交前改变=%s 时整笔拒绝',async(sql,late)=>{
  const f=fixture();f.sqlite.exec("CREATE TABLE libraries(id INTEGER PRIMARY KEY,initializing INTEGER DEFAULT 0);INSERT INTO libraries VALUES(1,0);CREATE TABLE library_revisions(state TEXT);");
  if(late)f.onBatch(()=>f.sqlite.exec(sql));else f.sqlite.exec(sql);
  const response=await apiAdminBackupRestore(restore(null,{'meta/libraries.json':[{id:1,initializing:0}],'meta/library_revisions.json':[],'meta/settings.json':[{key:'unsafe',value:'unexpected'}]}),f.env);
  expect(response.status).toBe(409);expect(f.sqlite.prepare('SELECT * FROM settings').all()).toEqual([{key:'before',value:'intact'}]);
  if(!late)noWrites(f);else expect(f.db.batch).toHaveBeenCalledOnce();
  if(sql.startsWith('DELETE'))expect(f.sqlite.prepare('SELECT * FROM libraries').all()).toEqual([]);
  if(sql.includes('=2'))expect(f.sqlite.prepare('SELECT initializing FROM libraries').get()).toEqual({initializing:2});
 });
});

it.each(['CRC32','UTF-8'])('行数不变但表文件 %s 损坏时拒绝恢复，无数据库写入',async damage=>{
  const f=fixture(),before=f.snapshot(),table=new TextEncoder().encode('[{"key":"stable","value":"keep"}]');
  if(damage==='UTF-8')table[Buffer.from(table).indexOf('keep')]=0xff;
  const bytes=zipSync({'meta/settings.json':table},{level:0});
  if(damage==='CRC32')bytes[Buffer.from(bytes).indexOf('keep')]=0x78;
  const form=new FormData();form.set('file',new File([bytes],'backup.zip'));
  expect((await apiAdminBackupRestore(new Request('https://test/',{method:'POST',body:form}),f.env)).status).toBe(422);
  expect(f.snapshot()).toEqual(before);noWrites(f);
});

it.each(['staging','maintenance','failed','unknown'])('归档内的未稳定版本 %s 不进入写入计划',async state=>{
 const f=fixture();expect((await apiAdminBackupRestore(restore(null,{'meta/library_revisions.json':[{state}]}),f.env)).status).toBe(409);noWrites(f);
});

it('恢复预检后并发封面替换和回收已经全部完成，旧快照不能重新指向已删除的图',async()=>{
 const f=fixture();f.sqlite.exec("CREATE TABLE libraries(id INTEGER PRIMARY KEY,initializing INTEGER DEFAULT 0,cover_image TEXT);INSERT INTO libraries VALUES(1,0,'cover.png')");
 // Initialize the same ledger used by the publisher. A currently referenced cover cannot be claimed for deletion.
 expect(await retireCover(f.env.DB,1,'cover.png')).toBe(false);
 f.onBatch(()=>{f.sqlite.exec("UPDATE libraries SET cover_image='cover-new.png';INSERT INTO library_retired_covers VALUES(1,'cover.png')");});
 const response=await apiAdminBackupRestore(restore(null,{'meta/libraries.json':[{id:1,cover_image:'cover.png'}],'meta/settings.json':[{key:'unsafe',value:'unexpected'}]}),f.env);
 expect(response.status).toBe(409);
 expect(f.sqlite.prepare('SELECT cover_image FROM libraries').get()).toEqual({cover_image:'cover-new.png'});
 expect(f.sqlite.prepare('SELECT key FROM settings').get()).toEqual({key:'before'});
});
