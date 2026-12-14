/* eslint-disable @typescript-eslint/no-explicit-any -- D1/R2 测试适配器 */
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markLibraryDeleting, captureLegacyVersion, ensureRevisionSchema, stageLibraryRevision, decideLibraryRevision, historicalRevisionFiles } from '../../cloud/src/libraryRevisions';

import { recordSoundLocation } from '../../cloud/src/soundContents';

const open: DatabaseSync[] = [];
afterEach(() => { for (const d of open.splice(0)) d.close(); });
function fixture() {
  const sql = new DatabaseSync(':memory:'); open.push(sql);
  sql.exec(`CREATE TABLE libraries(id INTEGER PRIMARY KEY, owner_id INTEGER, version TEXT, verification_status TEXT,visibility TEXT,sound_storage TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE library_files(id INTEGER PRIMARY KEY, library_id INTEGER, filename TEXT, path TEXT, category TEXT, format TEXT, size INTEGER, duration REAL);
    CREATE TABLE library_versions(id INTEGER PRIMARY KEY, library_id INTEGER, version TEXT, notes TEXT, file_changes TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO libraries(id,owner_id,version,verification_status) VALUES(1,2,'1.0','approved');
    INSERT INTO library_files(library_id,filename,path,category,format,size) VALUES(1,'a.wav','a.wav','','wav',3);`);
  const db = { prepare(q: string) { let a: any[] = []; const s = {
    bind(...v: any[]) { a = v; return s; },
    async run() { const r = sql.prepare(q).run(...a); return {meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}}; },
    async first() { return sql.prepare(q).get(...a) ?? null; },
    async all() { return {results:sql.prepare(q).all(...a)}; },
  }; return s; }, async batch(stmts: any[]) { sql.exec('BEGIN'); try { const r = []; for (const s of stmts) r.push(await s.run()); sql.exec('COMMIT'); return r; } catch(e) { sql.exec('ROLLBACK'); throw e; } } };
  const objects = new Map<string, Uint8Array>([['community/1/a.wav', new Uint8Array([1,1,1])]]);
  const meta = (k:string) => ({key:k, size:objects.get(k)!.length, etag:createHash('md5').update(objects.get(k)!).digest('hex'),uploaded:new Date('2026-11-24T15:55:58.601Z')});
  const env = { DB:db, SOUNDS:{ async put(k: string, v: Uint8Array) {objects.set(k,v);}, async head(k:string) {return objects.has(k)?meta(k):null;}, async delete(keys: string|string[]) { for(const k of [keys].flat()) objects.delete(k); }, async list({prefix,startAfter=''}: any) {return {objects:[...objects.keys()].filter(k=>k.startsWith(prefix) && k>startAfter).map(meta),truncated:false};} } } as any;
  const lib = () => sql.prepare('SELECT * FROM libraries WHERE id=1').get() as any;
  const filePaths = () => sql.prepare('SELECT path FROM library_files WHERE library_id=1').all().map((r:any)=>r.path);
  const stage = (needsReview = true) => stageLibraryRevision(env, lib(), {id:2}, '1.1', 'new', needsReview,
    async (prefix: string) => { const bytes = new Uint8Array([2,2]); await env.SOUNDS.put(prefix+'b.wav',bytes); return [{filename:'b.wav',path:'b.wav',category:'',format:'wav',size:2,duration:1}]; });
  return {sql,env,objects,lib,filePaths,stage};
}
describe('不可变候审版本与原子公开切换', () => {
  it.each([[1, false], [2, true]])('同长度音频按内容识别变更 %s', async (sample, changed) => {
    const f = fixture();
    const result = await stageLibraryRevision(f.env, f.lib(), {id:2}, '1.1','',true, async prefix => {
      await f.env.SOUNDS.put(prefix+'a.wav', new Uint8Array([sample,sample,sample]));
      return [{filename:'a.wav',path:'a.wav',category:'',format:'wav',size:3,duration:null}];
    });
    expect(result.diff.changed).toEqual(changed ? ['a.wav'] : []);
    expect(JSON.parse(result.revision.diff)).toEqual(result.diff);
  });
  it('已索引的等长文件按 SHA-256 比较，不再读取 R2 对象', async () => {
    const f = fixture(), key = 'community/1/a.wav';
    const digest = (bytes:Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    await recordSoundLocation(f.env.DB,{key, sha256:digest(f.objects.get(key)!), size:3, libraryId:1,path:'a.wav'});
    const head = vi.spyOn(f.env.SOUNDS,'head'), list = vi.spyOn(f.env.SOUNDS,'list');
    const result = await stageLibraryRevision(f.env, f.lib(), {id:2}, '1.1','',true, async prefix => {
      const bytes = new Uint8Array([1,2,1]);
      await f.env.SOUNDS.put(prefix+'a.wav', bytes);
      await recordSoundLocation(f.env.DB,{key:prefix+'a.wav',sha256:digest(bytes),size:3,libraryId:1,path:'a.wav'});
      return [{filename:'a.wav',path:'a.wav',category:'',format:'wav',size:3,duration:null}];
    });
    expect(result.diff.changed).toEqual(['a.wav']);
    expect(head).not.toHaveBeenCalled(); expect(list).not.toHaveBeenCalled();
  });
  it('提交候审不改变当前批准版、索引或版本历史', async () => {
    const f = fixture(); const r = await f.stage();
    expect(r.pending).toBe(true); expect(f.lib().version).toBe('1.0');
    expect(f.lib().verification_status).toBe('approved'); expect(f.lib().active_prefix).toBeNull();
    expect(f.filePaths()).toEqual(['a.wav']); expect(f.sql.prepare('SELECT * FROM library_versions').all()).toHaveLength(0);
    expect(f.objects.get(r.revision.prefix+'b.wav')).toEqual(new Uint8Array([2,2]));
  });
  it('批准具体提交一次性切换指针与文件表，重复批准不重复写版本', async () => {
    const f = fixture(); const r = await f.stage();
    const a = await decideLibraryRevision(f.env.DB,1,r.revision.id,'approve');
    expect(a.changed).toBe(true); expect(f.lib().active_prefix).toBe(r.revision.prefix);
    expect(f.lib().version).toBe('1.1'); expect(f.filePaths()).toEqual(['b.wav']);
    expect((await decideLibraryRevision(f.env.DB,1,r.revision.id,'approve')).changed).toBe(false);
    expect(f.sql.prepare('SELECT * FROM library_versions').all()).toHaveLength(1);
    await expect(decideLibraryRevision(f.env.DB,1,r.revision.id,'reject')).rejects.toMatchObject({status:409});
  });
  it('旧页的提交标识不能审批新提交，拒绝不影响旧公开内容', async () => {
    const f = fixture(); const r = await f.stage();
    await expect(decideLibraryRevision(f.env.DB,1,crypto.randomUUID(),'approve')).rejects.toMatchObject({status:404});
    await decideLibraryRevision(f.env.DB,1,r.revision.id,'reject');
    expect(f.lib().version).toBe('1.0'); expect(f.filePaths()).toEqual(['a.wav']);
  });
  it('单库同时只能有一个候审提交，写对象失败不会公开部分文件', async () => {
    const f=fixture(); await f.stage(); await expect(f.stage()).rejects.toMatchObject({status:409});
    expect(f.filePaths()).toEqual(['a.wav']);
    const g=fixture(); await expect(stageLibraryRevision(g.env,g.lib(),{id:2},'1.1','',true,async p=>{await g.env.SOUNDS.put(p+'partial.wav',new Uint8Array([3]));throw new Error('R2 failed');})).rejects.toThrow('R2 failed');
    expect(g.filePaths()).toEqual(['a.wav']); expect([...g.objects.keys()]).toEqual(['community/1/a.wav']);
  });
  it('旧 runtime schema v1 幂等补 rejected_at 列且不无条件重建表', async () => {
    const f=fixture();
    f.sql.exec(`CREATE TABLE schema_meta(key TEXT PRIMARY KEY, v INTEGER NOT NULL);
      INSERT INTO schema_meta VALUES('library-revisions',1);
      CREATE TABLE library_revisions(id TEXT PRIMARY KEY);`);
    await ensureRevisionSchema(f.env.DB); await ensureRevisionSchema(f.env.DB);
    const columns=(f.sql.prepare('PRAGMA table_info(library_revisions)').all() as {name:string}[]).map(c=>c.name);
    expect(columns).toContain('rejected_at'); expect(columns).toHaveLength(2);
  });
  it('无需审核的正常版本使用相同事务并立即生效，重复 schema 初始化安全', async () => {
    const f=fixture(); await ensureRevisionSchema(f.env.DB); await ensureRevisionSchema(f.env.DB);
    const r=await f.stage(false); expect(r.pending).toBe(false); expect(f.lib().version).toBe('1.1'); expect(f.filePaths()).toEqual(['b.wav']);
  });
  it('旧 Lasse 历史恢复明确读取 sounds/，不会跟随当前新版指针',async()=>{
    const f=fixture();await ensureRevisionSchema(f.env.DB);const id=crypto.randomUUID();
    f.objects.set('sounds/a.wav',new Uint8Array([1,1,1]));
    f.sql.prepare("INSERT INTO library_revisions(id,library_id,version,notes,prefix,state,created_by,base_version,file_count,total_size) VALUES(?,1,'1.0','','sounds/','approved',2,'1.0',1,3)").run(id);
    f.sql.prepare("INSERT INTO library_revision_files VALUES(?,'a.wav','a.wav','','wav',3,NULL)").run(id);
    await f.stage(false);
    const entries=await historicalRevisionFiles(f.env,{...f.lib(),sound_storage:'sounds'},'1.0');
    expect(entries.map(e=>e.key)).toEqual(['sounds/a.wav']);expect(entries[0].file.size).toBe(3);
  });
  it('旧版快照明细写入失败时整笔回滚，重试仅创建一个完整快照', async () => {
    const f = fixture();
    await ensureRevisionSchema(f.env.DB);
    const add = f.sql.prepare("INSERT INTO library_files(library_id,filename,path,category,format,size) VALUES(1,?,?,'','wav',1)");
    for (let n = 1; n <= 76; n++) add.run(`clip${n}.wav`, `clip${n}.wav`);
    f.sql.exec(`CREATE TRIGGER fail_capture BEFORE INSERT ON library_revision_files WHEN NEW.path='clip76.wav'
      BEGIN SELECT RAISE(ABORT,'capture interrupted'); END;`);
    await expect(captureLegacyVersion(f.env, f.lib())).rejects.toThrow('capture interrupted');
    expect(f.sql.prepare('SELECT COUNT(*) AS n FROM library_revisions').get()).toEqual({ n: 0 });
    expect(f.sql.prepare('SELECT COUNT(*) AS n FROM library_revision_files').get()).toEqual({ n: 0 });
    expect(f.filePaths()).toHaveLength(77);
    f.sql.exec('DROP TRIGGER fail_capture');
    await captureLegacyVersion(f.env, f.lib());
    await captureLegacyVersion(f.env, f.lib());
    expect(f.sql.prepare('SELECT file_count,total_size,state FROM library_revisions').all()).toEqual([{ file_count: 77, total_size: 79, state: 'approved' }]);
    expect(f.sql.prepare('SELECT COUNT(*) AS n,SUM(size) AS bytes FROM library_revision_files').get()).toEqual({ n: 77, bytes: 79 });
  });
  it('旧请求不能把当前索引捕获为另一个版本，未审核内容也不能进入已批准历史', async () => {
    const f = fixture(), stale = f.lib();
    f.sql.exec("UPDATE libraries SET version='2.0', verification_status='pending'");
    await captureLegacyVersion(f.env, stale);
    expect(f.sql.prepare('SELECT id FROM library_revisions').get()).toBeUndefined();
    await captureLegacyVersion(f.env, f.lib());
    expect(f.sql.prepare('SELECT version,state FROM library_revisions').get()).toEqual({ version: '2.0', state: 'rejected' });
  });
  it('旧根目录仍是当前版本时，只补齐与原头部及已存明细完全吻合的文件', async () => {
    const f = fixture();
    f.sql.exec("INSERT INTO library_files(library_id,filename,path,category,format,size) VALUES(1,'z.wav','z.wav','','wav',1)");
    f.objects.set('community/1/z.wav', new Uint8Array([8]));
    await captureLegacyVersion(f.env, f.lib());
    const row = f.sql.prepare('SELECT id FROM library_revisions').get();
    f.sql.exec("DELETE FROM library_revision_files WHERE path='z.wav'");
    await captureLegacyVersion(f.env, f.lib());
    expect(f.sql.prepare('SELECT id FROM library_revisions').all()).toEqual([row]);
    await f.stage(false);
    expect((await historicalRevisionFiles(f.env, f.lib(), '1.0')).map(e => e.file.path)).toEqual(['a.wav', 'z.wav']);
  });
  it.each(['', 'sounds'])('旧根目录不能用 R2 补写未知字节数或改变原快照：%s', async storage => {
    const f = fixture(), prefix = storage ? 'sounds/' : 'community/1/';
    f.sql.prepare('UPDATE libraries SET sound_storage=?').run(storage);
    f.sql.exec(`UPDATE library_files SET size=0;
      INSERT INTO library_files(library_id,filename,path,category,format,size) VALUES(1,'z.wav','z.wav','','wav',1)`);
    f.objects.set(prefix+'a.wav', new Uint8Array(3)); f.objects.set(prefix+'z.wav', new Uint8Array(1));
    await captureLegacyVersion(f.env, f.lib());
    f.sql.exec("DELETE FROM library_revision_files WHERE path='z.wav'; UPDATE library_files SET size=3 WHERE path='a.wav'");
    await captureLegacyVersion(f.env, f.lib());
    const header = () => f.sql.prepare('SELECT * FROM library_revisions').get();
    const details = () => f.sql.prepare('SELECT path,size FROM library_revision_files ORDER BY path').all();
    const before = {lib:f.lib(),header:header(),details:details(),paths:f.filePaths()};
    expect(before.header).toMatchObject({ total_size: 1, file_count: 2 });
    expect(before.details).toEqual([{path:'a.wav',size:0},{path:'z.wav',size:1}]);
    const head=vi.spyOn(f.env.SOUNDS,'head');
    await expect(historicalRevisionFiles(f.env, f.lib(), '1.0')).rejects.toMatchObject({ status: 422 });
    expect(head).not.toHaveBeenCalled();
    expect({lib:f.lib(),header:header(),details:details(),paths:f.filePaths()}).toEqual(before);
  });
  it('新不可变版本即使 R2 非空也拒绝声明零字节的索引', async () => {
    const f = fixture(), r = await f.stage(false);
    f.sql.prepare('UPDATE library_revisions SET total_size=0 WHERE id=?').run(r.revision.id);
    f.sql.prepare('UPDATE library_revision_files SET size=0 WHERE revision_id=?').run(r.revision.id);
    await expect(historicalRevisionFiles(f.env, f.lib(), '1.1')).rejects.toMatchObject({ status: 422 });
  });
  it.each([[null,404],[0,422],[3,422]])('无声明的旧历史仅查询一个对象以区别不存在，保留目录与库状态（大小 %s）', async (size,status) => {
    const f = fixture(), prefix = 'community/1/versions/0.8/';
    if (size!==null) f.objects.set(prefix+'test.wav', new Uint8Array(size));
    const list=vi.spyOn(f.env.SOUNDS,'list'), head=vi.spyOn(f.env.SOUNDS,'head'), stored=[...f.objects];
    await expect(historicalRevisionFiles(f.env, f.lib(), '0.8')).rejects.toMatchObject({status});
    expect(list.mock.calls).toEqual([[{prefix,limit:1}]]);
    expect(head).not.toHaveBeenCalled();
    expect(f.sql.prepare('SELECT * FROM library_revisions').all()).toEqual([]);
    expect(f.lib()).toMatchObject({version:'1.0',active_prefix:null});
    expect([...f.objects]).toEqual(stored);
  });
  it.each([false,true])('独立的初次发布清单只能从同版本历史目录解析，忽略后来改变的当前目录（已捕获 %s）', async captured => {
    const f=fixture();
    await ensureRevisionSchema(f.env.DB);
    f.sql.prepare("INSERT INTO library_versions(library_id,version,review_status,file_changes,created_at) VALUES(1,'1.0','approved',?,'2026-11-24 15:55:59')")
      .run(JSON.stringify([{path:'Old/b.wav',size:3}]));
    const key='community/1/versions/1.0/Old/b.wav';
    f.objects.set(key,new Uint8Array([9,8,7]));
    if (captured) await captureLegacyVersion(f.env,f.lib());
    const [entry]=await historicalRevisionFiles(f.env,f.lib(),'1.0');
    expect(entry).toEqual({key,etag:createHash('md5').update(new Uint8Array([9,8,7])).digest('hex'),
      file:{path:'Old/b.wav',size:3,filename:'b.wav',category:'Old',format:'wav',duration:null}});
    expect(f.filePaths()).toEqual(['a.wav']);
  });
  it.each(['missing','extra','size','unsafe','duplicate path','duplicate version','diff','empty','pending','replaced after release'])(
    '旧版初次发布证据不完整时保留现状：%s', async problem => {
      const f=fixture(), key='community/1/versions/1.0/b.wav';
      await ensureRevisionSchema(f.env.DB);
      const item={path:problem==='unsafe'?'../b.wav':'b.wav',size:3};
      const manifest=problem==='diff'?{added:['b.wav'],total:1}:problem==='empty'?[]:problem==='duplicate path'?[item,item]:[item];
      const insert=f.sql.prepare("INSERT INTO library_versions(library_id,version,review_status,file_changes,created_at) VALUES(1,'1.0',?,?,?)");
      const timestamp=problem==='replaced after release'?'2026-11-23 00:00:00':'2026-11-24 15:55:59';
      insert.run(problem==='pending'?'pending':'approved',JSON.stringify(manifest),timestamp);
      if(problem==='duplicate version') insert.run('approved',JSON.stringify(manifest),timestamp);
      if(problem!=='missing') f.objects.set(key,new Uint8Array(problem==='size'?2:3));
      if(problem==='extra') f.objects.set(key+'x',new Uint8Array(1));
      await expect(historicalRevisionFiles(f.env,f.lib(),'1.0')).rejects.toMatchObject({status:problem==='pending'?404:422});
      expect(f.lib().active_prefix).toBeNull();
      expect(f.filePaths()).toEqual(['a.wav']);
    });
  it('分页到最后一页仍检查目录中额外的音频', async () => {
    const f=fixture(), prefix='community/1/versions/1.0/';
    await ensureRevisionSchema(f.env.DB);
    f.sql.prepare("INSERT INTO library_versions(library_id,version,review_status,file_changes,created_at) VALUES(1,'1.0','approved',?,'2026-11-24 15:55:59')")
      .run(JSON.stringify([{path:'b.wav',size:3}]));
    f.objects.set(prefix+'b.wav',new Uint8Array(3));
    f.objects.set(prefix+'extra.wav',new Uint8Array(2));
    const known=await f.env.SOUNDS.head(prefix+'b.wav'), extra=await f.env.SOUNDS.head(prefix+'extra.wav');
    const list=vi.spyOn(f.env.SOUNDS,'list')
      .mockResolvedValueOnce({objects:[known],truncated:true,cursor:'next'})
      .mockResolvedValueOnce({objects:[extra],truncated:false});
    await expect(historicalRevisionFiles(f.env,f.lib(),'1.0')).rejects.toMatchObject({status:422});
    expect(list.mock.calls[1]).toEqual([{prefix,limit:2,cursor:'next'}]);
  });
  it.each(['现存明细被改', '合计大小变了'])('旧来源证据不符时不能补写或批准排队中的新提交：%s', async defect => {
    const f = fixture();
    f.sql.exec("INSERT INTO library_files(library_id,filename,path,category,format,size) VALUES(1,'z.wav','z.wav','','wav',1)");
    await captureLegacyVersion(f.env, f.lib());
    const candidate = await f.stage();
    f.sql.exec("DELETE FROM library_revision_files WHERE path='z.wav'");
    if (defect === '现存明细被改') f.sql.exec("UPDATE library_files SET filename='renamed' WHERE path='a.wav'");
    else f.sql.exec("UPDATE library_files SET size=8 WHERE path='z.wav'");
    await expect(captureLegacyVersion(f.env, f.lib())).rejects.toMatchObject({ status: 409 });
    await expect(decideLibraryRevision(f.env.DB, 1, candidate.revision.id, 'approve')).rejects.toMatchObject({ status: 409 });
    expect(f.lib().active_prefix).toBeNull();
    expect(f.lib().version).toBe('1.0');
    expect(f.sql.prepare("SELECT path FROM library_revision_files WHERE revision_id=(SELECT id FROM library_revisions WHERE version='1.0')").all()).toEqual([{ path: 'a.wav' }]);
  });
  it.each(['缺少明细', '总字节不符', '对象大小变化'] as const)('拒绝不完整历史快照且不改变当前版本：%s', async defect => {
    const f = fixture();
    await captureLegacyVersion(f.env, f.lib());
    await f.stage(false);
    if (defect === '缺少明细') f.sql.exec("UPDATE library_revisions SET file_count=76 WHERE version='1.0'");
    if (defect === '总字节不符') f.sql.exec("UPDATE library_revisions SET total_size=7 WHERE version='1.0'");
    if (defect === '对象大小变化') f.objects.set('community/1/a.wav', new Uint8Array(4));
    const live = f.lib();
    await captureLegacyVersion(f.env, live);
    await expect(historicalRevisionFiles(f.env, live, '1.0')).rejects.toMatchObject({ status: 422 });
    expect(f.lib()).toEqual(live);
    expect(f.filePaths()).toEqual(['b.wav']);
    const entries = await historicalRevisionFiles(f.env, live, live.version);
    expect(entries.map(entry => entry.file.path)).toEqual(['b.wav']);
  });
  it('R2清理暂时失败留下failed状态，可再提交，已写字节仍保留待回收',async()=>{
    const f=fixture();const del=f.env.SOUNDS.delete;f.env.SOUNDS.delete=async()=>{throw new Error('temporary delete');};
    await expect(stageLibraryRevision(f.env,f.lib(),{id:2},'1.1','',true,async p=>{await f.env.SOUNDS.put(p+'partial.wav',new Uint8Array([3]));throw new Error('write failed');})).rejects.toThrow('write failed');
    expect(f.sql.prepare('SELECT state FROM library_revisions').get()).toMatchObject({state:'failed'});
    expect([...f.objects.keys()].some(k=>k.endsWith('partial.wav'))).toBe(true);
    f.env.SOUNDS.delete=del;expect((await f.stage()).pending).toBe(true);
  });
  it('审核事务中途失败回滚文件表、指针、审核状态和版本记录',async()=>{
    const f=fixture();const r=await f.stage();
    f.sql.exec("CREATE TRIGGER reject_version BEFORE INSERT ON library_versions BEGIN SELECT RAISE(ABORT,'DB unavailable'); END;");
    await expect(decideLibraryRevision(f.env.DB,1,r.revision.id,'approve')).rejects.toThrow('DB unavailable');
    expect(f.lib().active_prefix).toBeNull();expect(f.lib().version).toBe('1.0');expect(f.filePaths()).toEqual(['a.wav']);
    expect(f.sql.prepare('SELECT state FROM library_revisions').get()).toMatchObject({state:'pending'});
    expect(f.sql.prepare('SELECT * FROM library_versions').all()).toHaveLength(0);
  });
});

describe('删库与候选登记原子互斥',()=>{
  it.each(['deleting','gone','changed'])('父库已经%s时不执行对象写入',async state=>{
    const f=fixture();await ensureRevisionSchema(f.env.DB);const stale=f.lib();
    if(state==='deleting')expect((await markLibraryDeleting(f.env.DB,1,2)).meta.changes).toBe(1);
    else if(state==='gone')f.sql.exec('DELETE FROM libraries');
    else f.sql.exec("UPDATE libraries SET version='2.0'");
    const write=vi.fn();
    await expect(stageLibraryRevision(f.env,stale,{id:2},'1.1','',true,write)).rejects.toMatchObject({status:409});
    expect(write).not.toHaveBeenCalled();expect(f.sql.prepare('SELECT * FROM library_revisions').all()).toHaveLength(0);
  });
  it('先登记 staging 时，删除标记不能获得所有权',async()=>{
    const f=fixture();await ensureRevisionSchema(f.env.DB);
    await stageLibraryRevision(f.env,f.lib(),{id:2},'1.1','',true,async prefix=>{
      expect((await markLibraryDeleting(f.env.DB,1,2)).meta.changes).toBe(0);
      expect(f.lib().initializing).toBe(0);
      await f.env.SOUNDS.put(prefix+'b.wav',new Uint8Array(1));
      return [{filename:'b.wav',path:'b.wav',category:'',format:'wav',size:1,duration:null}];
    });
    expect((await markLibraryDeleting(f.env.DB,1,2)).meta.changes).toBe(0);
  });
});
