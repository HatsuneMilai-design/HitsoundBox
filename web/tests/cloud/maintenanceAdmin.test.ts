/* eslint-disable @typescript-eslint/no-explicit-any -- 隔离维护接口的 D1/R2 适配器 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { unzipSync, zipSync } from 'fflate';

const deps = vi.hoisted(() => ({
  user: { id: 1, role: 'superadmin' } as { id: number; role: string } | null,
  count: vi.fn(async () => ({ c: 3 })),
  rows: vi.fn(async () => [{ id: 1 }]),
  du: vi.fn(async () => ({ bytes: 20, files: 2 })),
  log: vi.fn(async () => {}),
  library: vi.fn(async () => ({ id: 2, owner_id: 1, is_system: 1, library_name: 'official' })),
}));
vi.mock('../../cloud/src/guards', async (original) => ({
  ...await original<typeof import('../../cloud/src/guards')>(),
  requireRole: async (_r: Request, _e: unknown, role: string) => {
    if (!deps.user || (role === 'superadmin' && deps.user.role !== 'superadmin')) {
      return { res: new Response(null, { status: 403 }) };
    }
    return { user: deps.user };
  },
}));
vi.mock('../../cloud/src/db', async (original) => ({
  ...await original<typeof import('../../cloud/src/db')>(),
  queryOne: deps.count,
  getLibrary: deps.library,
  queryAll: deps.rows,
}));
vi.mock('../../cloud/src/r2', async (original) => ({
  ...await original<typeof import('../../cloud/src/r2')>(), duPrefix: deps.du,
}));
vi.mock('../../cloud/src/libraries', () => ({ logAdminAction: deps.log }));
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
vi.mock('../../cloud/src/quota', async (original) => ({ ...await original<typeof import('../../cloud/src/quota')>(), invalidateAllUserStorage: vi.fn(async () => {}) }));
vi.mock('../../cloud/src/favoriteBeatmaps', async (original) => ({ ...await original<typeof import('../../cloud/src/favoriteBeatmaps')>(), ensureFavoriteBeatmaps: async () => {} }));
vi.mock('../../cloud/src/libraryClassification', async (original) => ({ ...await original<typeof import('../../cloud/src/libraryClassification')>(), repairLibraryClassification: async () => {} }));
import { apiAdminBackup, apiAdminStorage, apiAdminFileDelete, apiAdminFileReplace, apiAdminBackupRestore } from '../../cloud/src/adminOps';
import { createSharedSoundBucket } from '../../cloud/src/sharedSoundStorage';

function fixture() {
  const objects = new Map<string, Uint8Array>();
  objects.set('backup/backup-2026-10-09.zip', new Uint8Array([1, 2, 3]));
  const bucket = {
    list: vi.fn(async ({ prefix }: { prefix: string }) => ({
      objects: [...objects].filter(([key]) => key.startsWith(prefix)).map(([key, b]) => ({ key, size: b.length })),
      truncated: false,
    })),
    head: vi.fn(async (key: string) => objects.has(key) ? { size: objects.get(key)!.length, httpEtag: '"old"' } : null),
    get: vi.fn(async (key: string) => objects.has(key) ? { body: objects.get(key)!, size: objects.get(key)!.length, httpEtag: '"old"' } : null),
    put: vi.fn(async (key: string, bytes: Uint8Array) => { objects.set(key, bytes); }),
    delete: vi.fn(async (keys: string[]) => { keys.forEach(key => objects.delete(key)); }),
  };
  // Backup ensures favorite/bookmark tables and their editor schema dependency; fixture models current schemas.
  const database = {
    prepare: vi.fn(() => {
      let version = 3;
      const statement = {
        run: async () => ({}),
        first: async () => ({ v: version }),
        bind(key: string) {
          version = key === 'event_posts' ? 5 : 3;
          return statement;
        },
      };
      return statement;
    }),
  };
  return { env: { DB: database, SOUNDS: bucket } as any, bucket, objects };
}
const request = (path: string, method = 'GET') => new Request(`https://local.test/api/admin/${path}`, { method });
const restoreDatabases: DatabaseSync[] = [];
function discussionFixture() {
  const sqlite = new DatabaseSync(':memory:');
  restoreDatabases.push(sqlite);
  sqlite.exec(`CREATE TABLE editor_discussion_policies(
    beatmapset_id INTEGER PRIMARY KEY, uploader_osu_id INTEGER NOT NULL, beatmap_ids TEXT NOT NULL,
    verified_at INTEGER NOT NULL, visibility TEXT NOT NULL DEFAULT 'public' CHECK(visibility IN ('public','private')),
    updated_at INTEGER NOT NULL);
    INSERT INTO editor_discussion_policies VALUES
      (70,202,'[700]',100,'private',100),(80,303,'[800]',200,'public',200),(90,404,'[900]',300,'private',300);`);
  const db = {
    prepare(sql: string) {
      let args: any[] = [];
      const statement = {
        bind(...values: any[]) { args = values; return statement; },
        async first() { return sqlite.prepare(sql).get(...args) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...args) }; },
        async run() { const result = sqlite.prepare(sql).run(...args); return { meta: { changes: Number(result.changes) } }; },
      };
      return statement;
    },
    async batch(statements: any[]) {
      sqlite.exec('BEGIN');
      try { const results = []; for (const statement of statements) results.push(await statement.run()); sqlite.exec('COMMIT'); return results; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  return { sqlite, env: { DB: db, SOUNDS: {} } as any };
}
function restorePolicies(rows: any[]) {
  const data = zipSync({ 'meta/editor_discussion_policies.json': new TextEncoder().encode(JSON.stringify(rows)) }, { level: 0 });
  const form = new FormData(); form.set('file', new File([data], 'backup.zip', { type: 'application/zip' }));
  return new Request('https://local.test/api/admin/backup/restore', { method: 'POST', body: form });
}

function restoreFiles(entries:Record<string,string>) {
  const bytes=zipSync(Object.fromEntries(Object.entries(entries).map(([k,v])=>[k,new TextEncoder().encode(v)])));
  const form=new FormData();form.set('file',new File([bytes],'backup.zip'));
  return new Request('https://local.test/api/admin/backup/restore',{method:'POST',body:form});
}
const format='osl-d1-json-1';
describe('管理员维护请求缓存与读取备份', () => {
  it('restores event attachments only when the R2 object exists', async () => {
    const f = discussionFixture();
    f.sqlite.exec("CREATE TABLE users(id INTEGER PRIMARY KEY,role TEXT); INSERT INTO users VALUES(1,'admin')");
    f.env.SOUNDS.head = vi.fn(async (key: string) => key === 'present' ? {} : null);
    const entries = {
      event_post_comments: [], event_review_configs: [], event_review_reviewers: [], event_review_submission_notes: [],
      event_posts: [{id:'post',author_id:1,title:'p',body:'b',category:'event',feature_type:'beatmap_review',published_at:1,created_at:1,updated_at:1}],
      event_review_submissions: ['present','missing'].map(id => ({id,post_id:'post',submitter_id:1,source_type:'osz',qq_number:'12345',created_at:1,updated_at:1,osz_r2_key:id,osz_expired:0})),
    };
    const bytes = zipSync(Object.fromEntries(Object.entries(entries).map(([name,rows]) =>
      ['meta/'+name+'.json',new TextEncoder().encode(JSON.stringify(rows))])));
    const form = new FormData();
    form.set('file',new File([bytes],'backup.zip'));
    expect((await apiAdminBackupRestore(new Request('https://local.test',{method:'POST',body:form}),f.env)).status).toBe(200);
    expect(f.sqlite.prepare('SELECT osz_r2_key,osz_expired FROM event_review_submissions ORDER BY id').all())
      .toEqual([{osz_r2_key:null,osz_expired:1},{osz_r2_key:'present',osz_expired:0}]);
  });

  it('通用文件删除和替换也必须拒绝普通管理员修改官方overlay', async () => {
    deps.user = { id: 2, role: 'admin' }; const f = fixture();
    const request = new Request('https://local.test/api/admin/files', { method: 'DELETE', body: JSON.stringify({ libraryId: 2, path: '__extra__/x.wav' }) });
    expect((await apiAdminFileDelete(request, f.env)).status).toBe(403);
    const form = new FormData(); form.set('libraryId', '2'); form.set('path', '__extra__/x.wav'); form.set('file', new File(['RIFF'], 'x.wav'));
    expect((await apiAdminFileReplace(new Request('https://local.test/api/admin/files/replace', { method:'POST', body:form }),f.env)).status).toBe(403);
    expect(f.bucket.put).not.toHaveBeenCalled(); expect(f.bucket.delete).not.toHaveBeenCalled();
  });
  beforeEach(() => { vi.clearAllMocks(); deps.user = { id: 1, role: 'superadmin' }; });
  afterEach(() => { vi.useRealTimers(); deps.du.mockImplementation(async () => ({ bytes: 20, files: 2 })); restoreDatabases.splice(0).forEach(db => db.close()); });
  it('同账号统计完成后命中短缓存且不跨请求共享在途 Promise，短缓存命中前仍检查权限', async () => {
    const f = fixture();
    const results = await Promise.all([apiAdminStorage(request('storage'), f.env), apiAdminStorage(request('storage'), f.env)]);
    expect(await results[0].json()).toEqual(await results[1].json());
    expect(deps.du).toHaveBeenCalledTimes(18);
    await apiAdminStorage(request('storage'), f.env);
    expect(deps.du).toHaveBeenCalledTimes(18);
    deps.user = null;
    expect((await apiAdminStorage(request('storage'), f.env)).status).toBe(403);
    expect(deps.du).toHaveBeenCalledTimes(18);
  });
  it('强刷绕过结果缓存，缓存按账号和环境隔离，30秒后重算', async () => {
    vi.useFakeTimers(); vi.setSystemTime(100_000);
    const f = fixture();
    await apiAdminStorage(request('storage'), f.env);
    await apiAdminStorage(request('storage?refresh=1'), f.env);
    expect(deps.du).toHaveBeenCalledTimes(18);
    deps.user = { id: 2, role: 'superadmin' };
    await apiAdminStorage(request('storage'), f.env);
    await apiAdminStorage(request('storage'), fixture().env);
    expect(deps.du).toHaveBeenCalledTimes(36);
    vi.setSystemTime(131_000);
    await apiAdminStorage(request('storage'), f.env);
    expect(deps.du).toHaveBeenCalledTimes(45);
  });
  it('共享音频的后台统计使用原始物理大小，跨请求包装仍命中同一统计缓存', async () => {
    const actual = await vi.importActual<typeof import('../../cloud/src/r2')>('../../cloud/src/r2');
    deps.du.mockImplementation(async (bucket?: unknown, prefix?: string) => actual.duPrefix(bucket as R2Bucket, prefix ?? ''));
    const hash = 'a'.repeat(64), audioSize = 2048;
    const pointerBytes = new TextEncoder().encode(JSON.stringify({ kind: 'osl-shared-sound', version: 1, sha256: hash, size: audioSize }));
    const pointerMetadata = { 'osl-shared-sound': 'v1', 'osl-sha256': hash, 'osl-size': String(audioSize), 'osl-content-etag': 'audio' };
    const objects = [
      { key: 'community/1/a.wav', size: pointerBytes.length, customMetadata: pointerMetadata },
      { key: 'community/2/renamed.wav', size: pointerBytes.length, customMetadata: pointerMetadata },
      { key: `shared-sounds/sha256/${hash}`, size: audioSize, customMetadata: {} },
    ];
    const raw = { list: vi.fn(async (options: R2ListOptions) => ({ objects: objects.filter(object => object.key.startsWith(options.prefix ?? '')),
      truncated: false, delimitedPrefixes: [] })) } as unknown as R2Bucket;
    const f = fixture();
    const wrapped = createSharedSoundBucket({ SOUNDS: raw });
    expect((await actual.duPrefix(wrapped, 'community/')).bytes).toBe(audioSize * 2);
    const snapshot = await (await apiAdminStorage(request('storage'), { ...f.env, SOUNDS: wrapped })).json() as any;
    expect(snapshot.dirs).toHaveLength(6);
    expect(snapshot.dirs.find((dir: any) => dir.name === 'community')).toMatchObject({ bytes: pointerBytes.length * 2, files: 2 });
    expect(snapshot.dirs.find((dir: any) => dir.name === 'shared-audio')).toMatchObject({ bytes: audioSize, files: 1 });
    expect(snapshot.dirs.reduce((sum: number, dir: any) => sum + dir.bytes, 0)).toBe(audioSize + pointerBytes.length * 2);
    expect(deps.du.mock.calls.every(call => (call as unknown[])[0] === raw)).toBe(true);
    expect(deps.du).toHaveBeenCalledTimes(9);
    const nextRequestBucket = createSharedSoundBucket({ SOUNDS: raw });
    expect(await (await apiAdminStorage(request('storage'), { ...f.env, SOUNDS: nextRequestBucket })).json()).toEqual(snapshot);
    expect(deps.du).toHaveBeenCalledTimes(9);
  });
  it('统计失败不缓存失败 Promise，下次可以重试', async () => {
    const f = fixture(); deps.du.mockRejectedValueOnce(new Error('R2 failure'));
    await expect(apiAdminStorage(request('storage'), f.env)).rejects.toThrow('R2 failure');
    expect((await apiAdminStorage(request('storage'), f.env)).status).toBe(200);
  });
  it('HEAD仅查已存备份元信息，不查导出表、不读取正文或写R2', async () => {
    const f = fixture();
    const response = await apiAdminBackup(request('backup', 'HEAD'), f.env);
    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
    expect(response.headers.get('Content-Length')).toBe('3');
    expect(deps.rows).not.toHaveBeenCalled();
    expect(f.bucket.get).not.toHaveBeenCalled();
    expect(f.bucket.put).not.toHaveBeenCalled();
  });
  it('GET下载已有备份，指定不存在的名称404，不产生新归档', async () => {
    const f = fixture();
    const response = await apiAdminBackup(request('backup'), f.env);
    expect(response.headers.get('Content-Length')).toBe('3');
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1, 2, 3]);
    expect((await apiAdminBackup(request('backup?name=backup-missing.zip'), f.env)).status).toBe(404);
    expect(deps.rows).not.toHaveBeenCalled();
    expect(f.bucket.put).not.toHaveBeenCalled();
  });
  it('POST各自独立生成有效备份且排除私人工程表；普通管理员无权生成或读旧备份', async () => {
    const f = fixture();
    const sqlite=new DatabaseSync(':memory:'); restoreDatabases.push(sqlite);
    for(const table of ['favorite_beatmap_snapshots','editor_bookmark_comments','event_posts','event_post_comments','event_media','event_review_configs','event_review_reviewers','event_review_submissions','event_review_submission_notes','editor_saves','workshop_projects']) sqlite.exec(`CREATE TABLE ${table}(id INTEGER)`);
    const original=f.env.DB.prepare;
    f.env.DB.prepare=(sql:string)=>{
      if(!sql.startsWith('SELECT m.name')&&!sql.startsWith('WITH q AS'))return original(sql);
      let args:string[]=[]; const stmt={bind:(...a:string[])=>{args=a;return stmt;},all:async()=>({results:sqlite.prepare(sql).all(...args)})};return stmt;
    };
    f.env.DB.batch=(ss:{all?:()=>Promise<unknown>;run?:()=>Promise<unknown>}[])=>Promise.all(ss.map(s=>typeof s.all==='function'?s.all():s.run?.()));
    const [a, b] = await Promise.all([apiAdminBackup(request('backup', 'POST'), f.env), apiAdminBackup(request('backup', 'POST'), f.env)]);
    expect(a.status).toBe(200); expect(b.status).toBe(200);
    expect(f.bucket.put).toHaveBeenCalledTimes(2);
    const archive = await a.arrayBuffer(); expect(new Uint8Array(archive).byteLength).toBeGreaterThan(0);
    expect(new Uint8Array(await b.arrayBuffer()).byteLength).toBeGreaterThan(0);
    expect(deps.log).toHaveBeenCalledTimes(2);
    // The existing maintenance archive excludes private editor/workshop projects and their blob ledger.
    // Adding only project rows without registry/object mappings would create broken GC references on restore.
    const files = unzipSync(new Uint8Array(archive));
    for (const table of ['favorite_beatmap_snapshots','editor_bookmark_comments','event_posts','event_post_comments','event_media','event_review_configs','event_review_reviewers','event_review_submissions','event_review_submission_notes']) {
      expect(files['meta/' + table + '.json']).toBeDefined();
    }
    for (const table of ['workshop_projects', 'workshop_project_blobs', 'editor_blobs', 'editor_blob_objects', 'editor_saves']) {
      expect(files[`meta/${table}.json`]).toBeUndefined();
      expect(deps.rows).not.toHaveBeenCalledWith(f.env.DB, `SELECT * FROM ${table}`);
    }
    sqlite.exec('CREATE TABLE libraries(id INTEGER PRIMARY KEY,initializing INTEGER DEFAULT 0);INSERT INTO libraries VALUES(1,1)');
    for(const state of [1,2]){
      sqlite.prepare('UPDATE libraries SET initializing=?').run(state);
      const r=await apiAdminBackup(request('backup','POST'),f.env);
      expect(r.status).toBe(409);expect(f.bucket.put).toHaveBeenCalledTimes(2);
    }
    deps.user = { id: 2, role: 'admin' };
    for (const method of ['GET', 'HEAD', 'POST']) expect((await apiAdminBackup(request('backup', method), f.env)).status).toBe(403);
  });
  it.each([
    ['合法 JSON 被截短',JSON.stringify({format,tables:{settings:2}}),{}],
    ['增加未声明行',JSON.stringify({format,tables:{settings:0}}),{}],
    ['缺少整表',JSON.stringify({format,tables:{settings:1,comments:0}}),{}],
    ['额外整表',JSON.stringify({format,tables:{settings:1}}),{'meta/comments.json':'[]'}],
    ['未知表',JSON.stringify({format,tables:{settings:1,unexpected:0}}),{'meta/unexpected.json':'[]'}],
    ['未知格式',JSON.stringify({format:'osl-d1-json-2',tables:{settings:1}}),{}],
    ['版本冲突',JSON.stringify({format,version:2,tables:{settings:1}}),{}],
    ['字符串行数',JSON.stringify({format,tables:{settings:'1'}}),{}],
    ['负行数',JSON.stringify({format,tables:{settings:-1}}),{}],
    ['小数行数',JSON.stringify({format,tables:{settings:1.5}}),{}],
    ['不安全的整数',JSON.stringify({format,tables:{settings:2**53}}),{}],
    ['缺少表清单',JSON.stringify({format}),{}],['空清单文件','',{}],['非法 JSON','{',{}],
  ] as const)('不匹配的现代备份在任何恢复写入前关停：%s',async(_label,manifest,extra)=>{
    const f=discussionFixture();
    f.sqlite.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);INSERT INTO settings VALUES('original','keep')");
    const write=vi.spyOn(f.env.DB,'batch'), head=vi.fn();f.env.SOUNDS.head=head;
    const response=await apiAdminBackupRestore(restoreFiles({'manifest.json':manifest,'meta/settings.json':'[{"key":"changed","value":"lose"}]',...extra}),f.env);
    expect(response.status).toBe(422);
    expect(write).not.toHaveBeenCalled();expect(head).not.toHaveBeenCalled();
    expect(f.sqlite.prepare('SELECT * FROM settings').all()).toEqual([{key:'original',value:'keep'}]);
  });
  it.each([null,{format,tables:{settings:1}},{format,version:1,tables:{settings:1}}])('有效旧式手工包、格式一清单和显式版本一均可恢复',async manifest=>{
    const f=discussionFixture();f.sqlite.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);INSERT INTO settings VALUES('before','1')");
    const entries:Record<string,string>={'meta/settings.json':'[{"key":"after","value":"2"}]'};
    if(manifest)entries['manifest.json']=JSON.stringify(manifest);
    expect((await apiAdminBackupRestore(restoreFiles(entries),f.env)).status).toBe(200);
    expect(f.sqlite.prepare('SELECT key FROM settings').all()).toEqual([{key:'after'}]);
  });
  it('非规范清单文件名不能回落成无清单局部导入',async()=>{
    const f=discussionFixture();f.sqlite.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);INSERT INTO settings VALUES('before','keep')");
    const write=vi.spyOn(f.env.DB,'batch');
    for(const name of ['MANIFEST.JSON','./manifest.json']){
      expect((await apiAdminBackupRestore(restoreFiles({[name]:'{}','meta/settings.json':'[]'}),f.env)).status).toBe(422);
    }
    expect(write).not.toHaveBeenCalled();expect(f.sqlite.prepare('SELECT key FROM settings').get()).toEqual({key:'before'});
  });
  it.each([1,2,'2'])('部分导入与现代备份都不能恢复待操作音效库 initializing=%s',async value=>{
    const f=discussionFixture();f.sqlite.exec('CREATE TABLE libraries(id INTEGER PRIMARY KEY,initializing INTEGER DEFAULT 0); INSERT INTO libraries VALUES(99,0)');
    const write=vi.spyOn(f.env.DB,'batch');
    for(const modern of [false,true]){
      const entries:Record<string,string>={'meta/libraries.json':JSON.stringify([{id:1},{id:2,initializing:value}])};
      if(modern)entries['manifest.json']=JSON.stringify({format,tables:{libraries:2}});
      expect((await apiAdminBackupRestore(restoreFiles(entries),f.env)).status).toBe(409);
    }
    expect(write).not.toHaveBeenCalled();expect(f.sqlite.prepare('SELECT * FROM libraries').all()).toEqual([{id:99,initializing:0}]);
  });
  it('无清单旧包缺少 initializing 时恢复为稳定默认值',async()=>{
    const f=discussionFixture();f.sqlite.exec('CREATE TABLE libraries(id INTEGER PRIMARY KEY,initializing INTEGER DEFAULT 0)');
    expect((await apiAdminBackupRestore(restoreFiles({'meta/libraries.json':'[{"id":1}]'}),f.env)).status).toBe(200);
    expect(f.sqlite.prepare('SELECT initializing FROM libraries').get()).toEqual({initializing:0});
  });
  it.each([
    ['备份中该谱面集为 public', [{ beatmapset_id: 70, uploader_osu_id: 111, beatmap_ids: '[700]', verified_at: 50, visibility: 'public', updated_at: 50 }]],
    ['备份中缺失该谱面集', []],
  ])('恢复旧备份后当前 private 讨论策略仍为 private（%s），普通 public 不受影响', async (_name, backupRows) => {
    const f = discussionFixture();
    const rows = [...backupRows, { beatmapset_id: 80, uploader_osu_id: 888, beatmap_ids: '[800]', verified_at: 250, visibility: 'public', updated_at: 250 }];
    deps.rows.mockImplementationOnce(async (_db: any, sql: string) => f.sqlite.prepare(sql).all());
    expect((await apiAdminBackupRestore(restorePolicies(rows), f.env)).status).toBe(200);
    expect(f.sqlite.prepare('SELECT * FROM editor_discussion_policies ORDER BY beatmapset_id').all()).toEqual([
      { beatmapset_id: 70, uploader_osu_id: 202, beatmap_ids: '[700]', verified_at: 100, visibility: 'private', updated_at: 100 },
      { beatmapset_id: 80, uploader_osu_id: 888, beatmap_ids: '[800]', verified_at: 250, visibility: 'public', updated_at: 250 },
      { beatmapset_id: 90, uploader_osu_id: 404, beatmap_ids: '[900]', verified_at: 300, visibility: 'private', updated_at: 300 },
    ]);
  });
});
