/* eslint-disable @typescript-eslint/no-explicit-any -- 隔离 Worker 下载路径的 D1／R2 适配器 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { unzipSync } from 'fflate';

const deps = vi.hoisted(() => ({
  lib: {} as any,
  viewer: null as { id: number } | null,
  files: [] as { path: string; size: number }[],
  getLibrary: vi.fn(async () => deps.lib),
  queryAll: vi.fn(async (_db: unknown, sql: string) => sql.includes('SUM(size)')
    ? [{ total: deps.files.reduce((n, f) => n + f.size, 0) }]
    : deps.files),
  queryOne: vi.fn(async () => ({ id: 1 })),
  countLibrary: vi.fn(async () => {}),
  countFile: vi.fn(async () => {}),
  hit: vi.fn(async () => true),
  search: vi.fn(async () => ({ files: [], libraries: [], users: [] })),
}));
vi.mock('../../cloud/src/db', async (original) => ({
  ...await original<typeof import('../../cloud/src/db')>(),
  getLibrary: deps.getLibrary,
  getLegacySoundLibrary: deps.getLibrary,
  getSystemLibrary: deps.getLibrary,
  queryAll: deps.queryAll,
  queryOne: deps.queryOne,
  incrLibraryDownloads: deps.countLibrary,
  incrFileStat: deps.countFile,
}));
vi.mock('../../cloud/src/guards', async (original) => ({
  ...await original<typeof import('../../cloud/src/guards')>(),
  sessionUser: async () => deps.viewer,
}));
vi.mock('../../cloud/src/fileCounts', async (original) => ({
  ...await original<typeof import('../../cloud/src/fileCounts')>(), ensureFileCounts: async () => {},
}));
vi.mock('../../cloud/src/libraryClassification', () => ({ ensureLibraryClassification: async () => {} }));
vi.mock('../../cloud/src/libraryRevisions', async (original) => ({
  ...await original<typeof import('../../cloud/src/libraryRevisions')>(), ensureRevisionSchema: async () => {},
  getLibraryRevision: async (_db:unknown, id:number, token:string) => ({
    library_id:id, id:token, state:'pending', prefix:`community/${id}/revisions/${token}/`,
  }),
}));
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
vi.mock('../../cloud/src/rateLimit', async (original) => ({
  ...await original<typeof import('../../cloud/src/rateLimit')>(), hit: deps.hit,
}));
vi.mock('../../cloud/src/search', () => ({ searchAll: deps.search }));
import worker from '../../cloud/src/worker';
import { apiLibraryDownloadZip } from '../../cloud/src/zipDownload';
import { LibraryZipPartDO } from '../../cloud/src/libraryZipParts';

const request = (path: string, method = 'GET', headers: Record<string, string> = {}) =>
  new Request(`https://local.test${path}`, { method, headers });
const zipRequest = (method = 'GET') => request('/api/libraries/7/download.zip', method, { 'CF-Connecting-IP': '192.0.2.1' });
const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 71 + Math.floor(i / 17)) % 256);
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function fixture() {
  const objects = new Map<string, Uint8Array>([['community/7/a.wav', bytes(32)]]);
  const meta = (key: string) => objects.has(key) ? {
    size: objects.get(key)!.length, httpEtag: '"fixture"', uploaded: new Date(1_700_000_000_000),
  } : null;
  const bucket = {
    list: vi.fn(async ({ prefix }: { prefix: string }) => ({
      objects: [...objects].filter(([key]) => key.startsWith(prefix)).map(([key]) => ({ key, ...meta(key) })), truncated: false,
    })),
    head: vi.fn(async (key: string) => meta(key)),
    get: vi.fn(async (key: string, options?: any) => {
      const m = meta(key);
      if (!m) return null;
      if (options?.onlyIf?.get('If-None-Match') === m.httpEtag) return m;
      const b = objects.get(key)!;
      const part = options?.range ? b.slice(options.range.offset, options.range.offset + options.range.length) : b;
      return { ...m, body: new ReadableStream<Uint8Array>({ start(c) { c.enqueue(part); c.close(); } }) };
    }),
  };
  return { env: { DB: {}, SOUNDS: bucket, RATE_LIMITS: 'off' } as any, bucket, objects };
}
const fetchWorker = (req: Request, env: any) => worker.fetch(req, env, { waitUntil() {} } as any);

beforeEach(() => {
  vi.clearAllMocks();
  deps.lib = { id: 7, owner_id: 8, library_name: '测试库', visibility: 'public', verification_status: 'verified', version: '1.0' };
  deps.viewer = null;
  deps.files = [{ path: 'a.wav', size: 32 }];
  deps.hit.mockResolvedValue(true);
  deps.countFile.mockResolvedValue(undefined);
  deps.countLibrary.mockResolvedValue(undefined);
});

describe('下载 HEAD、范围与额度', () => {
  it.each(['initial','00000000-0000-0000-0000-000000000007'])('候审文件 %s 的媒体 GET、HEAD、Range 各点查一次',async(token)=>{
    const f=fixture(); deps.viewer={id:8}; deps.lib.verification_status='pending';
    const prefix=token==='initial'?'community/7/':`community/7/revisions/${token}/`;
    f.objects.set(prefix+'a.wav',bytes(32));
    const url=`/api/libraries/7/revisions/${token}/file?path=a.wav`;
    for(const [method,headers,status] of [['GET',{},200],['HEAD',{},200],['GET',{Range:'bytes=0-3'},206]] as const) {
      const res=await fetchWorker(request(url,method,headers as Record<string,string>),f.env);
      expect(res.status).toBe(status); await res.arrayBuffer();
    }
    expect(deps.queryAll).not.toHaveBeenCalled();
    expect(deps.queryOne).toHaveBeenCalledTimes(3);
    expect(deps.queryOne).toHaveBeenCalledWith(f.env.DB,expect.stringContaining('path'),[token==='initial'?7:token,'a.wav']);
    deps.viewer=null;
    expect((await fetchWorker(request(url),f.env)).status).toBe(404);
    expect(deps.queryOne).toHaveBeenCalledTimes(3);
  });
  it('整库 HEAD 先鉴权，只返回下载头，不读全文件清单、R2、统计或限流桶', async () => {
    const f = fixture();
    const res = await apiLibraryDownloadZip(zipRequest('HEAD'), f.env, '7');
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
    expect(res.headers.get('Content-Type')).toBe('application/zip');
    expect(res.headers.get('Content-Disposition')).toContain('attachment;');
    expect(deps.queryAll).not.toHaveBeenCalled();
    expect(deps.countLibrary).not.toHaveBeenCalled();
    expect(deps.hit).not.toHaveBeenCalled();
    expect(f.bucket.list).not.toHaveBeenCalled();
    expect(f.bucket.get).not.toHaveBeenCalled();
    deps.lib.visibility = 'private';
    expect((await apiLibraryDownloadZip(zipRequest('HEAD'), f.env, '7')).status).toBe(404);
    deps.viewer = { id: 8 };
    expect((await apiLibraryDownloadZip(zipRequest('HEAD'), f.env, '7')).status).toBe(200);
    deps.lib.is_system = 1;
    expect((await apiLibraryDownloadZip(zipRequest('HEAD'), f.env, '7')).status).toBe(403);
  });

  it('整库 GET 超出独立桶返回429，拒绝后不查清单或读R2；隐藏库不占桶', async () => {
    const f = fixture(); deps.hit.mockResolvedValue(false);
    const res = await apiLibraryDownloadZip(zipRequest(), f.env, '7');
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
    expect(deps.hit).toHaveBeenCalledWith(f.env, 'download', 'ip:192.0.2.1');
    expect(deps.queryAll).not.toHaveBeenCalled();
    expect(f.bucket.get).not.toHaveBeenCalled();
    deps.lib.visibility = 'private';
    expect((await apiLibraryDownloadZip(zipRequest(), f.env, '7')).status).toBe(404);
    expect(deps.hit).toHaveBeenCalledTimes(1);
    deps.viewer = { id: 8 };
    await apiLibraryDownloadZip(zipRequest(), f.env, '7');
    expect(deps.hit).toHaveBeenLastCalledWith(f.env, 'download', 'u:8');
  });

  it.each(['/api/libraries/7/file/download?path=a.wav', '/api/download?path=a.wav'])(
    '单文件 %s：HEAD 只做一次元信息读取且不计数，Range保持起始计数语义', async (path) => {
      const f = fixture();
      const head = await fetchWorker(request(path, 'HEAD'), f.env);
      expect(head.status).toBe(200); expect(head.body).toBeNull();
      expect(head.headers.get('Content-Length')).toBe('32');
      expect(deps.countFile).not.toHaveBeenCalled();
      expect(f.bucket.head).toHaveBeenCalledTimes(1);
      expect(f.bucket.get).not.toHaveBeenCalled();
      f.bucket.head.mockClear();
      const start = await fetchWorker(request(path, 'GET', { Range: 'bytes=0-3' }), f.env);
      expect(start.status).toBe(206); expect(new Uint8Array(await start.arrayBuffer())).toEqual(bytes(32).slice(0, 4));
      expect(f.bucket.head).toHaveBeenCalledTimes(1);
      expect(deps.countFile).toHaveBeenCalledTimes(1);
      const resume = await fetchWorker(request(path, 'GET', { Range: 'bytes=4-' }), f.env);
      expect(resume.status).toBe(206); await resume.body?.cancel();
      expect(deps.countFile).toHaveBeenCalledTimes(1);
    },
  );

  it('普通GET只读一次对象、不额外HEAD，304和无效Range不写下载统计', async () => {
    const f = fixture();
    const path = '/api/libraries/7/file/download?path=a.wav';
    const full = await fetchWorker(request(path), f.env);
    expect(full.status).toBe(200); await full.arrayBuffer();
    expect(f.bucket.head).not.toHaveBeenCalled(); expect(f.bucket.get).toHaveBeenCalledTimes(1);
    expect(f.bucket.get.mock.calls[0][1]?.onlyIf).toBeUndefined();
    expect(deps.countFile).toHaveBeenCalledTimes(1);
    const unchanged = await fetchWorker(request(path, 'GET', { 'If-None-Match': '"fixture"' }), f.env);
    expect(unchanged.status).toBe(304); expect(deps.countFile).toHaveBeenCalledTimes(1);
    const invalid = await fetchWorker(request(path, 'GET', { Range: 'bytes=0-999,1000-2000' }), f.env);
    expect(invalid.status).toBe(416); expect(deps.countFile).toHaveBeenCalledTimes(1);
  });

  it('单文件HEAD保留可见性门禁，稳定官方资源HEAD也不计数', async () => {
    const f = fixture(); deps.lib.visibility = 'private';
    expect((await fetchWorker(request('/api/libraries/7/file/download?path=a.wav', 'HEAD'), f.env)).status).toBe(404);
    expect(f.bucket.head).not.toHaveBeenCalled();
    deps.lib.visibility = 'public'; deps.lib.is_system = 1;
    f.env.ASSETS = { fetch: vi.fn(async () => new Response(null, { headers: { 'Content-Length': '32' } })) };
    const res = await fetchWorker(request('/api/download?path=__stable__/normal/hitnormal.wav', 'HEAD'), f.env);
    expect(res.status).toBe(200); expect(deps.countFile).not.toHaveBeenCalled();
    expect(f.env.ASSETS.fetch).toHaveBeenCalledTimes(1);
  });

  it('缺失R2物件不计数；统计写入失败时取消已打开的正文', async () => {
    const f = fixture(); f.objects.clear();
    const path = '/api/libraries/7/file/download?path=a.wav';
    expect((await fetchWorker(request(path), f.env)).status).toBe(404);
    expect(deps.countFile).not.toHaveBeenCalled();
    const cancel = vi.fn();
    f.bucket.get.mockResolvedValueOnce({ size: 32, httpEtag: '"fixture"', uploaded: new Date(), body: new ReadableStream({ cancel }) });
    deps.countFile.mockRejectedValueOnce(new Error('isolated stats failure'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try { expect((await fetchWorker(request(path), f.env)).status).toBe(500); }
    finally { log.mockRestore(); }
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe('按需ZIP只读取登记文件且有界流式处理', () => {
  it('缓存完全不读时，客户端仍可完整读取大于缓存队列的归档，并释放 waitUntil', async()=>{
    const f=fixture(), tasks:Promise<unknown>[]=[];
    const prefix='community/7/revisions/00000000-0000-0000-0000-000000000007/';
    deps.lib.active_prefix=prefix; deps.files=[{path:'long.ogg',size:2*1024*1024}];
    f.objects.set(prefix+'long.ogg',bytes(deps.files[0].size));
    let stalled:Response|undefined;
    const store=vi.fn((_key:Request,response:Response)=>{stalled=response;return new Promise<void>(()=>{});});
    vi.stubGlobal('caches',{open:async()=>({match:async()=>undefined,put:store})});
    try {
      const response=await apiLibraryDownloadZip(zipRequest(),f.env,'7',{waitUntil:(p:Promise<unknown>)=>tasks.push(p)} as ExecutionContext);
      const archive=unzipSync(new Uint8Array(await response.arrayBuffer()));
      expect(archive['long.ogg'].byteLength).toBe(2*1024*1024);
      await Promise.all(tasks);
      await expect(stalled!.arrayBuffer()).rejects.toThrow();
    } finally {vi.unstubAllGlobals();}
  });
  it('挂起的缓存查找会回退；晚到的命中会取消正文',async()=>{
    vi.useFakeTimers();
    const f=fixture(), prefix='community/7/revisions/00000000-0000-0000-0000-000000000007/';
    deps.lib.active_prefix=prefix; f.objects.set(prefix+'a.wav',bytes(32));
    const cancel=vi.fn(); let finish!: (r:Response)=>void;
    const cache={match:vi.fn(()=>new Promise(resolve=>{finish=resolve;})),put:async(_key:Request,r:Response)=>{await r.arrayBuffer();}};
    vi.stubGlobal('caches',{open:async()=>cache});
    try {
      const pending=apiLibraryDownloadZip(zipRequest(),f.env,'7',{waitUntil(){}} as ExecutionContext);
      await vi.waitFor(()=>expect(cache.match).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(1510);
      const response=await pending;
      expect(unzipSync(new Uint8Array(await response.arrayBuffer()))['a.wav']).toEqual(bytes(32));
      finish(new Response(new ReadableStream({cancel})));
      await Promise.resolve();
      expect(cancel).toHaveBeenCalledTimes(1);
    } finally {vi.unstubAllGlobals();vi.useRealTimers();}
  });
  it('客户端取消时中止在途的小文件批读取',async()=>{
    const f=fixture();
    deps.files=Array.from({length:32},(_,i)=>({path:'s'+i+'.ogg',size:4}));
    let received:AbortSignal|undefined;
    const fetchPart=vi.fn((_url:string,init:RequestInit)=>new Promise<Response>((_,reject)=>{
      received=init.signal!; received.addEventListener('abort',()=>reject(new Error('aborted')),{once:true});
    }));
    f.env.LIBRARY_ZIP_PARTS={idFromName:(id:string)=>id,get:()=>({fetch:fetchPart})};
    const response=await apiLibraryDownloadZip(zipRequest(),f.env,'7');
    expect(fetchPart).toHaveBeenCalledTimes(1);
    await response.body!.cancel();
    expect(received!.aborted).toBe(true);
    expect(fetchPart).toHaveBeenCalledTimes(1);
  });
  it('旧索引大小与大文件 R2 实体不符时在输出前取消正文',async()=>{
    const f=fixture(), cancel=vi.fn(); deps.files=[{path:'old.ogg',size:1024}];
    f.bucket.get.mockResolvedValueOnce({size:303*1024*1024,httpEtag:'"changed"',uploaded:new Date(),
      body:new ReadableStream({cancel}, {highWaterMark:0})} as any);
    const response=await apiLibraryDownloadZip(zipRequest(),f.env,'7');
    await expect(response.arrayBuffer()).rejects.toThrow('缺失或已更新');
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it('旧库批读取按已登记精确键筛选前缀页，只取一次相同实体',async()=>{
    const f=fixture(), sha='d'.repeat(64), body=bytes(4);
    const refs=Array.from({length:100},(_,i)=>({key:'community/7/f'+i+'.ogg',size:4}));
    const list=vi.fn(async()=>({objects:[...refs,{key:'community/7/versions/old.ogg',size:4}].map(r=>({...r,customMetadata:{'osl-shared-sound':'v1','osl-size':'4','osl-sha256':sha}}))}));
    const get=vi.fn(async(key:string)=>key==='shared-sounds/sha256/'+sha?{size:4,arrayBuffer:async()=>body.buffer}:null);
    const part=new LibraryZipPartDO({} as DurableObjectState,{...f.env,SOUNDS:{list,get}});
    const response=await part.fetch(new Request('https://library-zip-part/read',{method:'POST',body:JSON.stringify(refs)}));
    expect(response.status).toBe(200);
    expect((await response.arrayBuffer()).byteLength).toBe(400);
    expect(list).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
  });
  it.each([1,5000])('5000个小音效、%i个不同实体冷下载分成50个有界调用，解包完整', async(distinct)=>{
    const f=fixture();
    const prefix='community/7/revisions/00000000-0000-0000-0000-000000000007/';
    deps.lib.active_prefix=prefix;
    deps.files=Array.from({length:5000},(_,i)=>({path:'sample'+i+'.ogg',size:4}));
    const body=new Uint8Array([1,2,3,4]);
    const listing=deps.files.map((row,i)=>({key:prefix+row.path,size:4,version:'v1',httpEtag:'"v1"',customMetadata:{
      'osl-shared-sound':'v1','osl-sha256':(i%distinct).toString(16).padStart(64,'0'),'osl-size':'4',
    }}));
    f.env.SOUNDS.list=vi.fn(async({cursor}:{cursor?:string})=>{
      const offset=Number(cursor||0), next=offset+1000;
      return {objects:listing.slice(offset,next),truncated:next<listing.length,cursor:String(next)};
    });
    const valid=new Set(listing.map(row=>'shared-sounds/sha256/'+row.customMetadata['osl-sha256']));
    const get=vi.fn(async(key:string)=>valid.has(key) ? {
      size:body.length,body:new Response(body).body,arrayBuffer:async()=>body.buffer,
    }:null);
    const part=new LibraryZipPartDO({} as DurableObjectState,{SOUNDS:{get}} as any);
    const fetchPart=vi.fn((url:string,init:RequestInit)=>part.fetch(new Request(url,init)));
    f.env.LIBRARY_ZIP_PARTS={idFromName:(name:string)=>name,get:()=>({fetch:fetchPart})};
    const tasks:Promise<unknown>[]=[];
    vi.stubGlobal('caches',{open:async()=>({match:async()=>undefined,put:async(_key:Request,res:Response)=>{await res.arrayBuffer();}})});
    try {
      const res=await apiLibraryDownloadZip(zipRequest(),f.env,'7',{waitUntil:(p:Promise<unknown>)=>tasks.push(p)} as ExecutionContext);
      const archive=unzipSync(new Uint8Array(await res.arrayBuffer()));
      expect(Object.keys(archive)).toHaveLength(5000);
      expect(archive['sample4999.ogg']).toEqual(body);
      expect(f.env.SOUNDS.list).toHaveBeenCalledTimes(5);
      expect(fetchPart).toHaveBeenCalledTimes(50);
      expect(get).toHaveBeenCalledTimes(distinct===1?50:5000);
      expect(f.bucket.get).not.toHaveBeenCalled();
      await Promise.all(tasks);
    } finally {vi.unstubAllGlobals();}
  });
  it('不可变版本复用完整归档，每次仍鉴权并校验登记对象，缺文件不能命中旧包', async () => {
    const f=fixture(), tasks:Promise<unknown>[]=[];
    const ctx={waitUntil:(p:Promise<unknown>)=>tasks.push(p)} as ExecutionContext;
    const copies=new Map<string,ArrayBuffer>();
    const cache={
      put:vi.fn(async(key:Request,body:Response)=>{copies.set(key.url,await body.arrayBuffer());}),
      match:vi.fn(async(key:Request)=>copies.has(key.url)?new Response(copies.get(key.url)!):undefined),
    };
    vi.stubGlobal('caches',{open:async()=>cache});
    const prefix='community/7/revisions/00000000-0000-0000-0000-000000000007/';
    deps.lib.active_prefix=prefix;
    f.objects.set(prefix+'a.wav',bytes(32));
    try {
      const first=await apiLibraryDownloadZip(zipRequest(),f.env,'7',ctx);
      const archive=await first.arrayBuffer();
      expect(unzipSync(new Uint8Array(archive))['a.wav']).toEqual(bytes(32));
      await Promise.all(tasks);
      expect(copies.size).toBe(1);
      f.bucket.get.mockClear();
      const next=await apiLibraryDownloadZip(zipRequest(),f.env,'7',ctx);
      expect(await next.arrayBuffer()).toEqual(archive);
      expect(next.headers.get('Cache-Control')).toContain('private');
      expect(f.bucket.get).not.toHaveBeenCalled();
      deps.lib.visibility='private';
      expect((await apiLibraryDownloadZip(zipRequest(),f.env,'7',ctx)).status).toBe(404);
      deps.viewer={id:8}; f.objects.delete(prefix+'a.wav');
      const missing=await apiLibraryDownloadZip(zipRequest(),f.env,'7',ctx);
      await expect(missing.arrayBuffer()).rejects.toThrow('文件缺失或已更新');
      expect(cache.put).toHaveBeenCalledTimes(1);
    } finally {vi.unstubAllGlobals();}
  });
  it.each([0, 1])('第%i个登记音频缺失时中断输出，不能生成成功但缺文件的ZIP', async (missingIndex) => {
    const f = fixture();
    deps.files = [{ path: 'a.wav', size: 32 }, { path: 'b.ogg', size: 41 }, { path: 'later.wav', size: 20 }];
    for (const row of deps.files) f.objects.set(`community/7/${row.path}`, bytes(row.size));
    f.objects.delete(`community/7/${deps.files[missingIndex].path}`);
    const res = await apiLibraryDownloadZip(zipRequest(), f.env, '7');
    await expect(res.arrayBuffer()).rejects.toThrow('文件缺失或已更新');
    expect(f.bucket.get).toHaveBeenCalledTimes(missingIndex + 1);
  });

  it('可选封面缺失仍可完整下载所有登记音频', async () => {
    const f = fixture(); deps.lib.cover_image = 'cover.png';
    const res = await apiLibraryDownloadZip(zipRequest(), f.env, '7');
    const unpacked = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(Object.keys(unpacked)).toEqual(['a.wav']);
    expect(unpacked['a.wav']).toEqual(bytes(32));
  });

  it.each(['', 'sounds'])('存储%s：不列举R2历史，只打包登记音频及当前封面，解包字节一致', async (storage) => {
    const f = fixture(); deps.lib.sound_storage = storage; deps.lib.cover_image = 'cover.png';
    deps.files = [{ path: 'a.wav', size: 32 }, { path: 'b.ogg', size: 41 }, { path: 'c.mp3', size: 51 }];
    const prefix = storage === 'sounds' ? 'sounds/' : 'community/7/';
    f.objects.clear();
    for (const row of deps.files) f.objects.set(`${prefix}${row.path}`, bytes(row.size));
    f.objects.set('community/7/cover.png', bytes(19));
    f.objects.set(`${prefix}unregistered.wav`, bytes(32));
    f.objects.set('community/7/versions/1.0/old.wav', bytes(32));
    const res = await apiLibraryDownloadZip(zipRequest(), f.env, '7');
    expect(res.status).toBe(200);
    const packed = new Uint8Array(await res.arrayBuffer());
    const unpacked = unzipSync(packed);
    expect(Object.keys(unpacked)).toEqual(['a.wav', 'b.ogg', 'c.mp3', 'cover.png']);
    for (const row of deps.files) expect(unpacked[row.path]).toEqual(bytes(row.size));
    expect(unpacked['cover.png']).toEqual(bytes(19));
    expect(f.bucket.list).not.toHaveBeenCalled();
    expect(deps.queryAll).toHaveBeenCalledTimes(1);
    expect(deps.queryAll).toHaveBeenCalledWith(f.env.DB, 'SELECT path, size FROM library_files WHERE library_id = ?', [7]);
    expect(f.bucket.get.mock.calls.map(([key]) => key)).toEqual([...deps.files.map(row => `${prefix}${row.path}`), 'community/7/cover.png']);
    // 本地文件头：压缩过的音频与图片 STORE，WAV 使用 DEFLATE。
    const methods: Record<string, number> = {};
    for (let i = 0; i + 46 < packed.length; i++) {
      if (packed[i] === 0x50 && packed[i + 1] === 0x4b && packed[i + 2] === 1 && packed[i + 3] === 2) {
        const v = new DataView(packed.buffer, packed.byteOffset + i);
        const len = v.getUint16(28, true);
        methods[new TextDecoder().decode(packed.slice(i + 46, i + 46 + len))] = v.getUint16(10, true);
      }
    }
    expect(methods).toEqual({ 'a.wav': 8, 'b.ogg': 0, 'c.mp3': 0, 'cover.png': 0 });
  });

  it('无登记文件或索引超过300MiB，不启动统计或R2；危险封面元数据不能越库', async () => {
    const f = fixture(); deps.files = [];
    expect((await apiLibraryDownloadZip(zipRequest(), f.env, '7')).status).toBe(404);
    deps.files = [{ path: 'large.wav', size: 301 * 1024 * 1024 }];
    expect((await apiLibraryDownloadZip(zipRequest(), f.env, '7')).status).toBe(413);
    expect(f.bucket.get).not.toHaveBeenCalled(); expect(deps.countLibrary).not.toHaveBeenCalled();
    deps.files = [{ path: 'a.wav', size: 32 }]; deps.lib.cover_image = '../8/cover.png';
    const res = await apiLibraryDownloadZip(zipRequest(), f.env, '7'); await res.arrayBuffer();
    expect(f.bucket.get.mock.calls.map(([key]) => key)).toEqual(['community/7/a.wav']);
  });

  it('输出未消费时读取有界，取消会停掉当前R2流，不再取后续文件', async () => {
    const f = fixture();
    deps.files = [{ path: 'a.ogg', size: 10 * 1024 * 1024 }, { path: 'next.wav', size: 32 }];
    let pulled = 0; const cancel = vi.fn();
    f.bucket.get.mockImplementation(async () => ({
      size: 10 * 1024 * 1024, httpEtag: '"fixture"', uploaded: new Date(),
      body: new ReadableStream<Uint8Array>({
        pull(c) { pulled++; if (pulled <= 40) c.enqueue(bytes(256 * 1024)); else c.close(); }, cancel,
      }, { highWaterMark: 0 }),
    }));
    const res = await apiLibraryDownloadZip(zipRequest(), f.env, '7');
    await tick(); await tick();
    expect(pulled).toBeLessThanOrEqual(5);
    await res.body!.cancel('下载已取消'); await tick();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(f.bucket.get).toHaveBeenCalledTimes(1);
  });

  it('取消在R2.get尚未返回时，也取消迟到的正文并停止泵', async () => {
    const f = fixture(); deps.files.push({ path: 'next.wav', size: 32 });
    let resolve!: (value: any) => void;
    const cancel = vi.fn();
    f.bucket.get.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const res = await apiLibraryDownloadZip(zipRequest(), f.env, '7');
    const cancelled = res.body!.cancel();
    resolve({ size: 32, body: new ReadableStream({ cancel }) });
    await cancelled; await tick();
    expect(cancel).toHaveBeenCalledTimes(1); expect(f.bucket.get).toHaveBeenCalledTimes(1);
  });

  it('R2读取失败令输出失败并停止后续文件；统计写入失败不启动R2泵', async () => {
    const f = fixture(); deps.files.push({ path: 'next.wav', size: 32 });
    f.bucket.get.mockRejectedValueOnce(new Error('isolated R2 failure'));
    const res = await apiLibraryDownloadZip(zipRequest(), f.env, '7');
    await expect(res.arrayBuffer()).rejects.toThrow('isolated R2 failure');
    expect(f.bucket.get).toHaveBeenCalledTimes(1);
    f.bucket.get.mockClear();
    deps.countLibrary.mockRejectedValueOnce(new Error('isolated counter failure'));
    await expect(apiLibraryDownloadZip(zipRequest(), f.env, '7')).rejects.toThrow('isolated counter failure');
    expect(f.bucket.get).not.toHaveBeenCalled();
  });
});

describe('搜索路由读取保护', () => {
  it('HEAD无正文、不执行搜索或限流；空词GET不占桶', async () => {
    const f = fixture();
    const head = await fetchWorker(request('/api/search?q=kick', 'HEAD'), f.env);
    expect(head.status).toBe(200); expect(head.body).toBeNull();
    expect(deps.search).not.toHaveBeenCalled(); expect(deps.hit).not.toHaveBeenCalled();
    await fetchWorker(request('/api/search?q=%20%20'), f.env);
    expect(deps.hit).not.toHaveBeenCalled();
  });

  it('非空GET按身份限流，scope=files传入搜索，429后不执行查询', async () => {
    const f = fixture(); deps.viewer = { id: 8 };
    await fetchWorker(request('/api/search?q=kick&scope=files'), f.env);
    expect(deps.hit).toHaveBeenCalledWith(expect.objectContaining({ DB:f.env.DB, RATE_LIMITS:'off' }), 'search', 'u:8');
    expect(deps.search).toHaveBeenCalledWith(f.env.DB, 'kick', 8, expect.any(Object), 'files');
    deps.hit.mockResolvedValue(false); deps.search.mockClear();
    const limited = await fetchWorker(request('/api/search?q=kick'), f.env);
    expect(limited.status).toBe(429); expect(limited.headers.get('Retry-After')).toBe('60');
    expect(deps.search).not.toHaveBeenCalled();
  });
});
