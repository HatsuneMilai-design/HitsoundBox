import { afterEach, describe, expect, it, vi } from 'vitest';
import { quotaFixture } from './quotaFixture';
import { editorManifestBytes, editorManifestFixture } from './editorManifestFixture';
const auth = vi.hoisted(()=>({ user:{id:1,role:'user'} }));
vi.mock('../../cloud/src/guards',async original=>({
  ...await original<typeof import('../../cloud/src/guards')>(),
  requireWriter:async()=>({user:auth.user}),requireAuth:async()=>({user:auth.user}),
}));
import { apiEditorBlobPut, apiEditorBlobGet, apiEditorSaveCreate, apiEditorSaveDelete, apiEditorFileDelete, apiEditorSaveMeta, apiEditorSavesList, ensureEditorSchema } from '../../cloud/src/editorSaves';
import { cleanupExpiredEditorBlobs, ensureEditorReservations } from '../../cloud/src/editorBlobReservations';
import { HOT_QUERIES } from '../../cloud/src/hotQueries';

const fixtures:ReturnType<typeof quotaFixture>[]=[];
const fixture=()=>{const f=quotaFixture();fixtures.push(f);return f;};
afterEach(()=>{vi.restoreAllMocks();auth.user.id=1;fixtures.splice(0).forEach(f=>f.sqlite.close());});
async function blob(f:ReturnType<typeof fixture>,bytes=editorManifestBytes()){
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  const sha=[...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('');
  expect((await apiEditorBlobPut(new Request('https://local.test',{method:'PUT',body:bytes}),f.env,sha)).status).toBe(201);
  return{sha,bytes};
}
const save=(f:ReturnType<typeof fixture>,sha:string)=>apiEditorSaveCreate(new Request('https://local.test',{method:'POST',body:JSON.stringify({fileKey:'normal',name:'正常谱面',manifest:sha,blobs:[sha]})}),f.env);
const submit=(f:ReturnType<typeof fixture>,manifest:string,blobs:string[])=>apiEditorSaveCreate(new Request('https://local.test',{method:'POST',body:JSON.stringify({fileKey:'normal',name:'正常谱面',manifest,blobs})}),f.env);
const jsonBytes=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value));

const metaRequest = new Request('https://local.test/api/editor/saves/unused/meta');
const list = (f: ReturnType<typeof fixture>, query = '') => apiEditorSavesList(new Request(`https://local.test/api/editor/saves${query}`), f.env);

async function legacySave(f: ReturnType<typeof fixture>, value = editorManifestFixture()) {
  value.project.beatmap.metadata.title = '  Legacy  ';
  const { sha, bytes } = await blob(f, jsonBytes(value));
  const id = crypto.randomUUID();
  f.sqlite.prepare('INSERT INTO editor_saves VALUES(?,?,?,?,?,?,?,?)')
    .run(id, 1, 'normal', 'old', sha, JSON.stringify([sha]), bytes.length, 1);
  return id;
}

describe('云存档元数据', () => {
  it('新版本声明的音频未入清单时不创建存档', async () => {
    const f = fixture(), manifest = editorManifestFixture();
    manifest.project.audioRef = {filename:'missing.mp3'};
    const stored = await blob(f, jsonBytes(manifest));
    expect((await submit(f, stored.sha, [stored.sha])).status).toBe(400);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_saves').get()).toMatchObject({n:0});
  });
  it('新保存、同哈希重复保存和所有列表入口返回同一摘要，跨账号不可见', async () => {
    const f = fixture();
    const thumbnail = await blob(f, new TextEncoder().encode('thumbnail'));
    const manifest = editorManifestFixture();
    manifest.project.beatmap.metadata.title = '  Current  ';
    const bytes = jsonBytes({ ...manifest, thumbnail: { filename: '.hsb-thumb.webp', sha: thumbnail.sha } });
    const stored = await blob(f, bytes);
    expect((await submit(f, stored.sha, [stored.sha])).status).toBe(400);
    const created = await submit(f, stored.sha, [stored.sha, thumbnail.sha]);
    expect(created.status).toBe(201);
    const { save: saved } = await created.json();
    const expected = { title: 'Current', difficultyCount: 1, fileCount: 1, thumbSha: thumbnail.sha, backgroundSha: null };
    expect(saved.meta).toMatchObject(expected);
    const unchanged = await submit(f, stored.sha, [stored.sha, thumbnail.sha]);
    expect(await unchanged.json()).toMatchObject({ unchanged: true, save: { id: saved.id, meta: expected } });
    f.bucket.get.mockClear();
    for (const query of ['', '?files=1&currentFileKey=normal', '?fileKey=normal', '?cursor=9999999999999:9']) {
      const body = await (await list(f, query)).json();
      expect(body.saves).toMatchObject([{ id: saved.id, meta: expected }]);
      if (query.includes('currentFileKey')) expect(body.currentFile.meta).toMatchObject(expected);
    }
    const response = await apiEditorSaveMeta(metaRequest, f.env, saved.id);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({ meta: expected });
    expect(f.bucket.get).not.toHaveBeenCalled();
    auth.user.id = 2;
    expect((await apiEditorSaveMeta(metaRequest, f.env, saved.id)).status).toBe(404);
    expect(await (await list(f)).json()).toMatchObject({ saves: [] });
    expect(f.bucket.get).not.toHaveBeenCalled();
  });

  it('旧存档并发回填为一行，损坏的缓存 JSON 安全返回 null', async () => {
    const f = fixture();
    const id = await legacySave(f);
    expect(await (await list(f)).json()).toMatchObject({ saves: [{ id, meta: null }] });
    const requests = await Promise.all([apiEditorSaveMeta(metaRequest, f.env, id), apiEditorSaveMeta(metaRequest, f.env, id)]);
    for (const response of requests) expect(await response.json()).toMatchObject({ meta: { title: 'Legacy', fileCount: 1 } });
    expect(f.sqlite.prepare('SELECT save_id,user_id FROM editor_save_meta').all()).toEqual([{ save_id: id, user_id: 1 }]);
    f.sqlite.prepare('UPDATE editor_save_meta SET meta_json = ? WHERE save_id = ?').run('{"title":[]}', id);
    f.bucket.get.mockClear();
    expect(await (await list(f)).json()).toMatchObject({ saves: [{ id, meta: null }] });
    expect(await (await apiEditorSaveMeta(metaRequest, f.env, id)).json()).toEqual({ meta: null });
    expect(f.bucket.get).not.toHaveBeenCalled();
  });

  it('R2 读取期间删除旧版，不会复活摘要', async () => {
    const f = fixture();
    const id = await legacySave(f);
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const get = f.bucket.get.getMockImplementation()!;
    f.bucket.get.mockImplementationOnce(async key => {
      const snapshot = await get(key);
      started.resolve();
      await resume.promise;
      return snapshot;
    });
    const backfill = apiEditorSaveMeta(metaRequest, f.env, id);
    const stage = await Promise.race([started.promise.then(() => 'started'), backfill.then(() => 'finished')]);
    expect(stage).toBe('started');
    try {
      expect((await apiEditorSaveDelete(new Request('https://local.test', { method: 'DELETE' }), f.env, id)).status).toBe(200);
    } finally { resume.resolve(); }
    expect((await backfill).status).toBe(404);
    expect(f.sqlite.prepare('SELECT * FROM editor_save_meta').all()).toEqual([]);
  });

  it('存入第 21 版淘汰元数据，显式删除联动清理并保留其它账号行', async () => {
    const f = fixture();
    const id = await legacySave(f);
    expect((await apiEditorSaveMeta(metaRequest, f.env, id)).status).toBe(200);
    let lastId = '';
    for (let i = 0; i < 20; i++) {
      const version = await blob(f, editorManifestBytes(String(i)));
      const result = await save(f, version.sha);
      expect(result.status).toBe(201);
      lastId = (await result.json()).save.id;
    }
    auth.user.id = 2;
    const other = await blob(f);
    const otherId = (await (await save(f, other.sha)).json()).save.id;
    auth.user.id = 1;
    expect((await apiEditorSaveMeta(metaRequest, f.env, id)).status).toBe(404);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_save_meta WHERE user_id = 1').get()).toEqual({ n: 20 });
    expect(f.sqlite.prepare('SELECT * FROM editor_save_meta WHERE save_id = ?').get(id)).toBeUndefined();
    expect((await apiEditorSaveDelete(new Request('https://local.test', { method: 'DELETE' }), f.env, lastId)).status).toBe(200);
    expect(f.sqlite.prepare('SELECT * FROM editor_save_meta WHERE save_id = ?').get(lastId)).toBeUndefined();
    expect(f.sqlite.prepare('SELECT user_id FROM editor_save_meta WHERE save_id = ?').get(otherId)).toEqual({ user_id: 2 });
  });

  it('元数据写失败时，同事务回滚新建版本', async () => {
    const f = fixture();
    const stored = await blob(f);
    f.sqlite.exec("CREATE TRIGGER reject_meta BEFORE INSERT ON editor_save_meta BEGIN SELECT RAISE(ABORT, 'meta write failed'); END");
    await expect(save(f, stored.sha)).rejects.toThrow('meta write failed');
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_saves').get()).toEqual({ n: 0 });
  });

  it('第 21 版的淘汰失败时回滚新版本，重试仍会完整淘汰旧版', async () => {
    const f = fixture();
    const firstId = await legacySave(f);
    expect((await apiEditorSaveMeta(metaRequest, f.env, firstId)).status).toBe(200);
    for (let i = 0; i < 19; i++) await legacySave(f, editorManifestFixture(String(i)));
    const stored = await blob(f);
    f.sqlite.exec("CREATE TRIGGER reject_prune BEFORE DELETE ON editor_save_meta BEGIN SELECT RAISE(ABORT, 'prune failed'); END");
    await expect(save(f, stored.sha)).rejects.toThrow('prune failed');
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_saves').get()).toEqual({ n: 20 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_save_meta').get()).toEqual({ n: 1 });
    f.sqlite.exec('DROP TRIGGER reject_prune');
    expect((await save(f, stored.sha)).status).toBe(201);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_saves').get()).toEqual({ n: 20 });
    expect(f.sqlite.prepare('SELECT 1 FROM editor_save_meta WHERE save_id=?').get(firstId)).toBeUndefined();
  });

  it('D1 热点守卫覆盖四种列表形态与归属查询，并且都走索引', async () => {
    const f = fixture();
    await ensureEditorSchema(f.env.DB);
    const queries = HOT_QUERIES.filter(q => q.sql.includes('editor_saves'));
    expect(queries.length).toBeGreaterThanOrEqual(6);
    for (const query of queries) {
      const rows = await f.env.DB.prepare(`EXPLAIN QUERY PLAN ${query.sql}`).bind(...query.params).all();
      expect(rows.results.length, query.name).toBeGreaterThan(0);
      expect(rows.results.map((row: { detail: string }) => row.detail), query.name).not.toEqual(expect.arrayContaining([expect.stringMatching(/^SCAN\b/)]));
    }
  });
});

describe('编辑器保存／引用与R2回收真实接口',()=>{
  it('拒绝非JSON清单和版本列表之外的资产；无保存记录被写入',async()=>{
    const f=fixture();const raw=await blob(f,new Uint8Array([1,2,3]));
    expect((await save(f,raw.sha)).status).toBe(400);
    const asset=await blob(f,new Uint8Array([7]));const manifest=editorManifestFixture();
    manifest.audio={filename:'audio.mp3',sha:asset.sha};
    const stored=await blob(f,jsonBytes(manifest));
    expect((await save(f,stored.sha)).status).toBe(400);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_saves').get()).toMatchObject({n:0});
    expect((await submit(f,stored.sha,[stored.sha,asset.sha])).status).toBe(201);
  });
  it('同一SHA按每次引用计入展开总量，拒绝超额且不读取资产内容',async()=>{
    const f=fixture();const asset=await blob(f,new Uint8Array([8]));
    // 仅模拟已登记大文件的大小，回归测试本身不分配大块内存。
    f.sqlite.prepare('UPDATE editor_blobs SET size=? WHERE sha256=?').run(50*1024*1024,asset.sha);
    const manifest=editorManifestFixture();manifest.extraFiles=Array.from({length:22},(_,i)=>({filename:`asset-${i}`,sha:asset.sha}));
    const stored=await blob(f,jsonBytes(manifest));f.bucket.get.mockClear();
    const response=await submit(f,stored.sha,[stored.sha,asset.sha]);expect(response.status).toBe(413);
    expect(f.bucket.get).toHaveBeenCalledTimes(1);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_saves').get()).toMatchObject({n:0});
  });
  it('难度JSON有独立累计预算，重复SHA不能利用唯一文件大小绕过',async()=>{
    const f=fixture();const asset=await blob(f,jsonBytes({kind:'raw',text:'osu file format v14'}));
    f.sqlite.prepare('UPDATE editor_blobs SET size=? WHERE sha256=?').run(50*1024*1024,asset.sha);
    const manifest=editorManifestFixture();manifest.project.difficultySet={currentId:'current',entries:['current','a','b','c'].map(id=>({id,filename:`${id}.osu`,version:id,mode:0,objectCount:0}))};
    manifest.difficulties=['a','b','c'].map(id=>({id,sha:asset.sha}));
    const stored=await blob(f,jsonBytes(manifest));
    expect((await submit(f,stored.sha,[stored.sha,asset.sha])).status).toBe(413);
  });
  it('别名和重复文件名按去重实际容量计费；新版本拒绝丢失兄弟难度',async()=>{
    const f=fixture();const asset=await blob(f,new Uint8Array([9]));const manifest=editorManifestFixture();
    manifest.embeddedSamples=[{filename:'same.wav',sha:asset.sha},{filename:'same.wav',sha:asset.sha},{filename:'alias.wav',sha:asset.sha}];
    manifest.project.difficultySet={currentId:'current',entries:['current','missing'].map(id=>({id,filename:`${id}.osu`,version:id,mode:0,objectCount:0}))};
    const incomplete=await blob(f,jsonBytes(manifest));
    expect((await submit(f,incomplete.sha,[incomplete.sha,asset.sha])).status).toBe(400);
    f.sqlite.prepare('INSERT INTO editor_saves VALUES(?,?,?,?,?,?,?,?)').run(crypto.randomUUID(),1,'normal','old',
      incomplete.sha,JSON.stringify([incomplete.sha,asset.sha]),incomplete.bytes.length+asset.bytes.length,1);
    expect(await (await submit(f,incomplete.sha,[incomplete.sha,asset.sha])).json()).toMatchObject({unchanged:true});
    manifest.project.difficultySet.entries.pop(); // A deliberately single-difficulty project has no sibling reference.
    const stored=await blob(f,jsonBytes(manifest));const response=await submit(f,stored.sha,[stored.sha,asset.sha]);
    expect(response.status).toBe(201);expect((await response.json()).save.size).toBe(stored.bytes.length+asset.bytes.length);
  });
  it('存量不合法清单不能通过同清单unchanged分支继续保存',async()=>{
    const f=fixture();const bad=await blob(f,jsonBytes({v:1}));
    f.sqlite.prepare('INSERT INTO editor_saves VALUES(?,?,?,?,?,?,?,?)').run(crypto.randomUUID(),1,'normal','old',bad.sha,JSON.stringify([bad.sha]),bad.bytes.length,1);
    expect((await save(f,bad.sha)).status).toBe(400);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_saves').get()).toMatchObject({n:1});
  });
  it('超大清单在R2读取及JSON解析前拒绝',async()=>{
    const f=fixture();const stored=await blob(f);f.bucket.get.mockClear();
    f.sqlite.prepare('UPDATE editor_blobs SET size=? WHERE sha256=?').run(8*1024*1024+1,stored.sha);
    expect((await save(f,stored.sha)).status).toBe(413);expect(f.bucket.get).not.toHaveBeenCalled();
  });
  it('已声明超过 50 MiB 的上传在读取正文或写入存储前返回 413', async () => {
    const f = fixture(), read = vi.fn();
    const body = new ReadableStream<Uint8Array>({pull: read}, {highWaterMark: 0});
    const request = new Request('https://local.test', {
      method:'PUT', headers:{'Content-Length': String(50 * 1024 * 1024 + 1)}, body, duplex:'half',
    } as RequestInit);
    const prepare = vi.spyOn(f.db, 'prepare');
    const result = await apiEditorBlobPut(request, f.env, 'a'.repeat(64));
    expect(result.status).toBe(413);
    expect(await result.json()).toMatchObject({error:'单个文件不能超过 50MB'});
    expect(read).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    expect(f.bucket.put).not.toHaveBeenCalled();
    await body.cancel();
  });
  it('真实容量预留失败保留413错误语义，且不写入R2',async()=>{
    const f=fixture();await ensureEditorSchema(f.env.DB);f.sqlite.exec('INSERT INTO editor_usage VALUES(1,1073741824)');
    const bytes=new Uint8Array([4]);const sha=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');
    const r=await apiEditorBlobPut(new Request('https://local.test',{method:'PUT',body:bytes}),f.env,sha);
    expect(r.status).toBe(413);expect(f.objects.size).toBe(0);
  });
  it('新物理对象映射、正常读取保存和重复SHA兼容，跨账号不共享',async()=>{
    const f=fixture();const{sha,bytes}=await blob(f);
    const fetched=await apiEditorBlobGet(new Request('https://local.test'),f.env,sha);
    expect(fetched.status).toBe(200);expect(new Uint8Array(await fetched.arrayBuffer())).toEqual(bytes);
    expect((await save(f,sha)).status).toBe(201);
    expect((await save(f,sha)).status).toBe(200);
    expect((await apiEditorBlobPut(new Request('https://local.test',{method:'PUT',body:bytes}),f.env,sha)).status).toBe(200);
    expect(f.objects.size).toBe(1);auth.user.id=2;
    expect((await apiEditorBlobGet(new Request('https://local.test'),f.env,sha)).status).toBe(404);
  });
  it('scopes expired blob cleanup and account locks to the uploader until the global sweep', async () => {
    const f = fixture();
    await ensureEditorReservations(f.env);
    f.sqlite.exec(`
      CREATE TABLE locked_users(user_id INTEGER);
      CREATE TRIGGER record_lock AFTER INSERT ON editor_account_locks
        BEGIN INSERT INTO locked_users VALUES(NEW.user_id); END;
      INSERT INTO editor_blob_reservations(user_id,sha256,token,size,object_key,created_at,expires_at,state)
        VALUES (1,'a','r1',1,'writing1',0,1,'writing'), (2,'a','r2',1,'writing2',0,1,'writing'),
               (1,'b','r3',1,'cleanup1',0,1,'cleanup'), (2,'b','r4',1,'cleanup2',0,1,'cleanup');
      INSERT INTO editor_blob_cleanup VALUES ('o1',1,1,'orphan1',0), ('o2',2,1,'orphan2',0);
      INSERT INTO editor_blob_deletions VALUES (1,'c','delete1','d1',0), (2,'c','delete2','d2',0);
    `);
    const pending = f.sqlite.prepare(`SELECT object_key FROM editor_blob_reservations
      UNION ALL SELECT object_key FROM editor_blob_cleanup
      UNION ALL SELECT object_key FROM editor_blob_deletions ORDER BY object_key`);
    await cleanupExpiredEditorBlobs(f.env, 10, 1);
    expect(f.sqlite.prepare('SELECT DISTINCT user_id FROM locked_users').all()).toEqual([{ user_id: 1 }]);
    expect(pending.all().map(row => row.object_key)).toEqual(['cleanup2', 'delete2', 'orphan2', 'writing2']);
    expect(f.bucket.delete.mock.calls.flat(2).sort()).toEqual(['cleanup1', 'delete1', 'orphan1', 'writing1']);
    await cleanupExpiredEditorBlobs(f.env, 10);
    expect(pending.all()).toEqual([]);
  });
  it('R2删除失败保持真实用量及删除标记，新增引用被拒绝，回收成功后释放',async()=>{
    const f=fixture();const{sha,bytes}=await blob(f);const saved=await(await save(f,sha)).json();
    vi.spyOn(console,'error').mockImplementation(()=>{});
    f.failDelete(true);
    const response=await apiEditorSaveDelete(new Request('https://local.test',{method:'DELETE'}),f.env,saved.save.id);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ok:true,cleanupPending:true});
    expect(f.sqlite.prepare('SELECT 1 FROM editor_saves').get()).toBeUndefined();
    expect(f.sqlite.prepare('SELECT sha256 FROM editor_blob_deletions').get()).toEqual({sha256:sha});
    expect(f.sqlite.prepare('SELECT bytes FROM editor_usage WHERE user_id=1').get()).toMatchObject({bytes:bytes.length});
    expect((await save(f,sha)).status).toBe(400);expect(f.objects.size).toBe(1);
    f.failDelete(false);await cleanupExpiredEditorBlobs(f.env);
    expect(f.sqlite.prepare('SELECT bytes FROM editor_usage WHERE user_id=1').get()).toMatchObject({bytes:0});expect(f.objects.size).toBe(0);
  });
  it('第21版提交后R2失败保留原子待办，重试不新增版本',async()=>{
    const f=fixture();const firstId=await legacySave(f);
    for(let i=0;i<19;i++)await legacySave(f,editorManifestFixture(String(i)));
    const last=await blob(f);
    vi.spyOn(console,'error').mockImplementation(()=>{});
    f.failDelete(true);
    const result=await save(f,last.sha);
    expect(result.status).toBe(201);
    expect(await result.json()).toMatchObject({cleanupPending:true});
    expect(f.sqlite.prepare('SELECT id FROM editor_saves WHERE id=?').get(firstId)).toBeUndefined();
    expect(f.sqlite.prepare('SELECT COUNT(*) n FROM editor_blob_deletions').get()).toEqual({n:1});
    expect(await (await save(f,last.sha)).json()).toMatchObject({unchanged:true});
    f.failDelete(false);
    await cleanupExpiredEditorBlobs(f.env);
    expect(f.objects.size).toBe(20);
    expect(f.sqlite.prepare('SELECT COUNT(*) n FROM editor_saves').get()).toEqual({n:20});
  });
  it('R2慢删除不占账号锁，旧请求迟到不能删除同SHA重新上传的新对象',async()=>{
    const f=fixture();const{sha,bytes}=await blob(f);const saved=await(await save(f,sha)).json();
    const other=await blob(f,editorManifestBytes('other'));
    let resume!:()=>void;let entered!:()=>void;const gate=new Promise<void>(r=>{resume=r;});const started=new Promise<void>(r=>{entered=r;});
    const deletion=f.bucket.delete.getMockImplementation()!;f.bucket.delete.mockImplementationOnce(async keys=>{entered();await gate;return deletion(keys);});
    const work:Promise<unknown>[]=[];
    const deleting=apiEditorSaveDelete(new Request('https://local.test',{method:'DELETE'}),f.env,saved.save.id,{waitUntil(p){work.push(p);}});await started;
    expect(await (await deleting).json()).toEqual({ok:true,deletedLastVersion:true,cleanupPending:true});
    expect((await save(f,sha)).status).toBe(400);
    expect((await save(f,other.sha)).status).toBe(201);
    await cleanupExpiredEditorBlobs(f.env);
    await blob(f,bytes);
    expect((await save(f,sha)).status).toBe(201);
    resume();await Promise.all(work);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_saves').get()).toEqual({n:2});
    expect(f.objects.size).toBe(2);
    expect((await apiEditorBlobGet(new Request('https://local.test'),f.env,sha)).status).toBe(200);
  });
  it('孤儿回收按账号一次展开存档引用，保留传图、工坊、皮肤与跨账号对象',async()=>{
    const f=fixture();const victim=await legacySave(f);
    const hashes=Array.from({length:6},(_,i)=>String(i).repeat(64));
    for (const sha of hashes) {
      f.sqlite.prepare('INSERT INTO editor_blobs VALUES(1,?,1,0)').run(sha);
      f.objects.set('editor/1/'+sha,new Uint8Array([1]));
    }
    f.sqlite.prepare('INSERT INTO editor_blobs VALUES(2,?,1,0)').run(hashes[0]);
    f.sqlite.prepare("INSERT INTO editor_saves VALUES('kept',1,'a','b',?,?,1,0)").run(hashes[1],JSON.stringify([hashes[1]]));
    f.sqlite.prepare("INSERT INTO editor_saves VALUES('foreign',2,'a','b',?,?,1,0)").run(hashes[0],JSON.stringify([hashes[0]]));
    f.sqlite.prepare("INSERT INTO editor_transfer_blobs VALUES('t',1,?)").run(hashes[2]);
    f.sqlite.prepare("INSERT INTO workshop_project_blobs VALUES('w',1,?)").run(hashes[3]);
    f.sqlite.prepare("INSERT INTO editor_skin_blobs VALUES('s',1,?)").run(hashes[4]);
    const spy=vi.spyOn(f.db,'prepare');
    expect((await apiEditorSaveDelete(new Request('https://local.test',{method:'DELETE'}),f.env,victim)).status).toBe(200);
    const query=spy.mock.calls.find(([sql])=>sql.startsWith('SELECT b.sha256 FROM editor_blobs'))![0];
    const plan=f.sqlite.prepare('EXPLAIN QUERY PLAN '+query).all(1,Date.now(),1);
    expect(plan.some(row=>/^LIST SUBQUERY/.test(String(row.detail)))).toBe(true);
    expect(f.sqlite.prepare('SELECT sha256 FROM editor_blobs WHERE user_id=1 ORDER BY sha256').all().map(r=>r.sha256)).toEqual(hashes.slice(1,5));
    expect(f.sqlite.prepare('SELECT sha256 FROM editor_blobs WHERE user_id=2').get()).toEqual({sha256:hashes[0]});
    expect(f.bucket.delete).toHaveBeenCalledOnce();
  });

  it('reports whether this deletion removed the final version of its own file', async () => {
    const f = fixture();
    const ids: string[] = [];
    for (const name of ['first', 'second']) {
      const { sha } = await blob(f, editorManifestBytes(name));
      ids.push((await (await save(f, sha)).json()).save.id);
    }
    for (const [index, id] of ids.entries()) {
      const response = await apiEditorSaveDelete(new Request('https://local.test', { method: 'DELETE' }), f.env, id);
      expect(await response.json()).toMatchObject({ ok: true, deletedLastVersion: index === 1 });
    }
  });

  it.each(['files/normal?', 'saves?fileKey=normal&'])('compares the confirmed version under the account lock (%s)', async path => {
    const f = fixture();
    const remove = (query: string) => apiEditorFileDelete(new Request('https://local.test/api/editor/' + path + query,
      { method: 'DELETE' }), f.env);
    const ids: string[] = [];
    for (const name of ['first', 'second']) {
      const { sha } = await blob(f, editorManifestBytes(name));
      const response = await save(f, sha);
      ids.push(((await response.json()) as { save: { id: string } }).save.id);
    }
    // Match the file list's rowid tie-break even for versions saved in the same millisecond.
    f.sqlite.exec('UPDATE editor_saves SET created_at=100');
    for (const guard of ['expectedLatestId=' + ids[0], 'expectedVersionCount=1',
      'expectedLatestId=' + ids[0] + '&expectedVersionCount=2',
      'expectedLatestId=' + ids[1] + '&expectedVersionCount=1']) {
      const response = await remove(guard);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: '云端版本已变化，请刷新后再试' });
      for (const table of ['editor_saves', 'editor_save_meta', 'editor_blobs']) {
        expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM ' + table).get()).toEqual({ n: 2 });
      }
    }
    const deleted = await remove('expectedLatestId=' + ids[1] + '&expectedVersionCount=2');
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toMatchObject({ deletedCount: 2 });
    expect((await remove('expectedLatestId=' + ids[1])).status).toBe(409);
  });

  it('rejects ambiguous or malformed expectations without deleting any version', async () => {
    const f = fixture();
    await save(f, (await blob(f)).sha);
    for (const query of ['expectedLatestId=', 'expectedVersionCount=1.5', 'expectedVersionCount=-1',
      'expectedVersionCount=', 'expectedVersionCount=1&expectedVersionCount=2', 'expectedVersionCount=9007199254740992']) {
      const response = await apiEditorFileDelete(new Request('https://local.test/api/editor/saves?fileKey=normal&' + query,
        { method: 'DELETE' }), f.env);
      expect(response.status).toBe(400);
    }
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_saves').get()).toEqual({ n: 1 });
  });

  it('apiEditorFileDelete 原子删除同一图谱的全部版本与元数据，回收独享 blob 并保留共享 blob', async () => {
    const f = fixture();
    const shared = await blob(f, editorManifestBytes('shared-audio'));
    const onlyA1 = await blob(f, editorManifestBytes('only-a-1'));
    const onlyA2 = await blob(f, editorManifestBytes('only-a-2'));
    const otherB = await blob(f, editorManifestBytes('other-b'));

    const createFor = (fileKey: string, manifest: string, blobs: string[]) =>
      apiEditorSaveCreate(
        new Request('https://local.test', {
          method: 'POST',
          body: JSON.stringify({ fileKey, name: fileKey, manifest, blobs }),
        }),
        f.env,
      );

    expect((await createFor('map_a', onlyA1.sha, [onlyA1.sha, shared.sha])).status).toBe(201);
    expect((await createFor('map_a', onlyA2.sha, [onlyA2.sha, shared.sha])).status).toBe(201);
    expect((await createFor('map_b', otherB.sha, [otherB.sha, shared.sha])).status).toBe(201);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_saves WHERE user_id=1 AND file_key=?').get('map_a')).toEqual({ n: 2 });

    // 缺失 / 非法 fileKey → 400
    expect((await apiEditorFileDelete(new Request('https://local.test/api/editor/saves', { method: 'DELETE' }), f.env)).status).toBe(400);
    expect((await apiEditorFileDelete(new Request('https://local.test/api/editor/saves?fileKey=bad/key!', { method: 'DELETE' }), f.env)).status).toBe(400);

    // 跨账号不可删（404）
    auth.user.id = 2;
    const crossRes = await apiEditorFileDelete(new Request('https://local.test/api/editor/saves?fileKey=map_a', { method: 'DELETE' }), f.env);
    expect(crossRes.status).toBe(404);
    expect(await crossRes.json()).toEqual({ error: '记录不存在' });
    auth.user.id = 1;

    // 正常批量删除 map_a 的全部 2 个版本
    const delRes = await apiEditorFileDelete(new Request('https://local.test/api/editor/saves?fileKey=map_a', { method: 'DELETE' }), f.env);
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true, deletedCount: 2 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_saves WHERE user_id=1 AND file_key=?').get('map_a')).toEqual({ n: 0 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_save_meta WHERE user_id=1').get()).toEqual({ n: 1 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_saves WHERE user_id=1 AND file_key=?').get('map_b')).toEqual({ n: 1 });

    // 独享 blob 已回收，共享 blob 与 map_b 的 blob 完好保留
    const remaining = f.sqlite.prepare('SELECT sha256 FROM editor_blobs WHERE user_id=1 ORDER BY sha256').all().map((r) => r.sha256);
    expect(remaining).toEqual([otherB.sha, shared.sha].sort());
    expect((await apiEditorBlobGet(new Request('https://local.test'), f.env, shared.sha)).status).toBe(200);
    expect((await apiEditorBlobGet(new Request('https://local.test'), f.env, onlyA1.sha)).status).toBe(404);
    expect((await apiEditorBlobGet(new Request('https://local.test'), f.env, onlyA2.sha)).status).toBe(404);

    // 再次删除已清空的 fileKey → 404
    const missingRes = await apiEditorFileDelete(new Request('https://local.test/api/editor/saves?fileKey=map_a', { method: 'DELETE' }), f.env);
    expect(missingRes.status).toBe(404);
  });
});
