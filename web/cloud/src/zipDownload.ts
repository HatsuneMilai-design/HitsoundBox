/** 按需 ZIP：登记文件清单、单次大小检查、有背压的流，以及消费者取消。 */
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { getLibrary, incrLibraryDownloads, queryAll } from './db';
import { json, sessionUser, canSeeLibrary } from './guards';
import { libraryLivePrefix, registeredLibraryLiveEntries, type LibraryLiveEntry, type LibraryStorage } from './libraryStorage';
import { hit } from './rateLimit';
import type { Env } from './env';
import { libraryZipReader } from './libraryZipParts';
import { readSharedSoundRefMetadata } from './sharedSoundStorage';
import { optionalCacheOperation } from './edgeCache';

const ZIP_MAX_BYTES = 300 * 1024 * 1024;
const ZIP_QUEUE_BYTES = 512 * 1024;
const ZIP_INPUT_CHUNK_BYTES = 64 * 1024;

// Cache only complete immutable revisions. Validate their current object inventory before
// reuse, so even an externally removed object or a replaced legacy cover invalidates the ZIP.
async function archiveCache(request: Request, env: Env, lib: LibraryStorage, entries: LibraryLiveEntry[]) {
  if (!lib.active_prefix || libraryLivePrefix(lib) !== lib.active_prefix || env.EDGE_CACHE === 'off' || typeof caches === 'undefined') return null;
  const cache = await optionalCacheOperation(() => caches.open('hitsoundbox-library-zips-v1'));
  if (!cache) return null;
  const expected = new Set(entries.map(entry => entry.key));
  const identity = new Map<string,string>();
  const digests = new Map<string,string>();
  let cursor: string | undefined;
  do {
    const page = await env.SOUNDS.list({ prefix: lib.active_prefix, cursor, include:['customMetadata'] });
    for (const object of page.objects) if (expected.has(object.key)) {
      identity.set(object.key, object.version || object.httpEtag);
      const ref = readSharedSoundRefMetadata(object.customMetadata);
      if (ref && ref.size === object.size) digests.set(object.key, ref.sha256);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  for (const { key } of entries) {
    if (!key.startsWith(lib.active_prefix)) {
      const cover = await env.SOUNDS.head(key);
      if (cover) identity.set(key, cover.version || cover.httpEtag);
    } else if (!identity.has(key)) {
      return null; // The streaming path reports a missing required file.
    }
  }
  const manifest = [...entries]
    .sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    .map(({path,key}) => [path,key,identity.get(key) ?? null]);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(manifest))));
  const digest = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
  return {cache, key: new Request(new URL('/__archive-cache/' + digest, request.url)), identity, digests};
}

// The caller controls source backpressure. If the cache stops reading, discard its
// bounded copy rather than holding the download (or retaining the entire archive).
function storeWhileDownloading(source: ReadableStream<Uint8Array>, cache: Cache, key: Request, ctx: ExecutionContext) {
  const reader = source.getReader();
  let copying = true;
  let cacheController!: ReadableStreamDefaultController<Uint8Array>;
  let finishTimer: ReturnType<typeof setTimeout> | null = null;
  let wakeCache: (() => void) | null = null;
  let waitBudget = 2_000;
  let detached!: () => void;
  const abandoned = new Promise<void>(resolve => { detached = resolve; });
  const discard = () => {
    if (!copying) return;
    copying = false;
    clearTimeout(finishTimer);
    cacheController.error(new Error('ZIP cache copy stopped'));
    wakeCache?.();
    detached();
  };
  const copy = new ReadableStream<Uint8Array>({
    start(controller) { cacheController = controller; },
    pull(controller) { if ((controller.desiredSize ?? 0) > 0) wakeCache?.(); },
    cancel() { discard(); },
  }, { highWaterMark: 2 * ZIP_QUEUE_BYTES, size: chunk => chunk.byteLength });
  const storing = Promise.resolve().then(() => cache.put(key, new Response(copy, { headers: { 'Cache-Control': 'public, max-age=86400' } })))
    .catch(() => {}).finally(discard);
  ctx.waitUntil(Promise.race([storing,abandoned]));
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const {done,value} = await reader.read();
        if (done) {
          if (copying) {
            cacheController.close();
            finishTimer = setTimeout(discard, 5000);
          }
          controller.close();
        } else {
          if (copying) {
            if ((cacheController.desiredSize ?? 0) <= 0) {
              // Allow an active cache reader a brief drain between bursts. A sustained
              // stall costs at most 250 ms, or two seconds in total across a large ZIP.
              const since = Date.now();
              await new Promise<void>(resolve => {
                const timer = setTimeout(discard, Math.min(waitBudget,250));
                wakeCache = () => { clearTimeout(timer); wakeCache = null; resolve(); };
              });
              waitBudget = Math.max(0, waitBudget - (Date.now()-since));
            }
            if (copying) cacheController.enqueue(value);
          }
          controller.enqueue(value);
        }
      } catch (error) {
        discard();
        controller.error(error);
      }
    },
    async cancel(reason) {
      discard();
      await reader.cancel(reason);
    },
  }, { highWaterMark: 0 });
}

/** 压缩音频／图片直接 STORE，WAV 仅使用低压缩等级，避免反复压缩已压缩内容。 */
function zipEntry(path: string) {
  return /\.(ogg|mp3|jpe?g|png)$/i.test(path) ? new ZipPassThrough(path) : new ZipDeflate(path, { level: 1 });
}

/** fflate 同步输出与 ReadableStream 的背压连接；最多提前读当前 R2 输入块。 */
function libraryZipStream(entries: LibraryLiveEntry[], requiredPaths: Set<string>, getObject: ReturnType<typeof libraryZipReader>, identity?: Map<string,string>): ReadableStream<Uint8Array> {
  let ctrl: ReadableStreamDefaultController<Uint8Array>;
  let stopped = false;
  let finished = false;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const abort = new AbortController();
  let audioBytes = 0;
  let wake: (() => void) | null = null;
  const resume = () => { wake?.(); wake = null; };
  const zip = new Zip((err, chunk, final) => {
    if (stopped || finished) return;
    if (err) {
      stopped = true;
      ctrl.error(err);
      resume();
      return;
    }
    if (chunk.length) ctrl.enqueue(chunk);
    if (final) { finished = true; ctrl.close(); }
  });
  const stream = new ReadableStream<Uint8Array>({
    start(c) { ctrl = c; },
    pull() { resume(); },
    async cancel(reason) {
      stopped = true;
      abort.abort();
      zip.terminate();
      resume();
      await reader?.cancel(reason).catch(() => {});
    },
  }, { highWaterMark: ZIP_QUEUE_BYTES, size: chunk => chunk.byteLength });
  const room = async () => {
    while (!stopped && (ctrl.desiredSize ?? 0) <= 0) {
      await new Promise<void>(resolve => { wake = resolve; });
    }
    return !stopped;
  };
  const pump = async () => {
    try {
      for (const [index, { key, path }] of entries.entries()) {
        if (!(await room())) return;
        const obj = await getObject(index, abort.signal);
        // get 已经在途时取消：R2 无请求取消参数，返回后立即取消正文。
        if (stopped) { await obj?.body.cancel().catch(() => {}); return; }
        if (identity && (obj?.version || obj?.httpEtag) !== identity.get(key)) {
          await obj?.body.cancel().catch(() => {});
          throw new Error('音效库文件缺失或已更新，请刷新后重试下载');
        }
        if (!obj) {
          // 封面可选；登记音频缺失（包括下载期间版本被回收）必须中断正文，不能返回完整但缺文件的 ZIP。
          if (requiredPaths.has(path)) throw new Error('音效库文件缺失或已更新，请刷新后重试下载');
          continue;
        }
        const entry = zipEntry(path);
        zip.add(entry);
        reader = obj.body.getReader();
        let exhausted = false;
        try {
          for (;;) {
            if (!(await room())) return;
            const { done, value } = await reader.read();
            if (stopped) return;
            if (done) { exhausted = true; break; }
            if (requiredPaths.has(path)) {
              audioBytes += value.byteLength;
              if (audioBytes > ZIP_MAX_BYTES) throw new Error('音效库超过 300MB，无法打包下载');
            }
            for (let start = 0; start < value.length; start += ZIP_INPUT_CHUNK_BYTES) {
              if (!(await room())) return;
              entry.push(value.subarray(start, start + ZIP_INPUT_CHUNK_BYTES), false);
            }
          }
          if (!(await room())) return;
          entry.push(new Uint8Array(0), true);
        } finally {
          if (!exhausted) await reader.cancel().catch(() => {});
          reader.releaseLock();
          reader = null;
        }
      }
      if (await room()) zip.end();
    } catch (err) {
      if (!stopped && !finished) { stopped = true; ctrl.error(err); }
    } finally {
      zip.terminate();
      resume();
    }
  };
  void pump();
  return stream;
}

export async function apiLibraryDownloadZip(request: Request, env: Env, seg: string, ctx?: ExecutionContext) {
  const id = Number(seg);
  const lib = Number.isInteger(id) ? await getLibrary(env.DB, id) : null;
  const viewer = lib ? await sessionUser(request, env) : null;
  if (!lib || !canSeeLibrary(env, lib, viewer)) return json({ error: '音效库不存在' }, 404);
  if ((lib as any).is_system) return json({ error: '官方库请单独下载文件' }, 403);
  const filename = `${(lib as any).library_name}-v${(lib as any).version ?? '1.0'}.zip`;
  const headers = {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="library-${id}.zip"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    // 每次请求先检查当前权限与内容，整库包不进共享缓存。
    'Cache-Control': 'private, no-store',
  };
  // HEAD 只验证库和门禁；不生成包、不声明未知大小、不扫文件表或写统计。
  if (request.method === 'HEAD') return new Response(null, { headers });
  const who = viewer ? `u:${(viewer as any).id}` : `ip:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`;
  if (!(await hit(env, 'download', who))) {
    return json({ error: '整库下载过于频繁，请稍后重试' }, 429, { 'Retry-After': '60' });
  }
  // 一组 SELECT 同时用于容量判断与打包清单，避免 SUM 与路径查询重复读同库文件。
  const files = await queryAll(env.DB, 'SELECT path, size FROM library_files WHERE library_id = ?', [id]);
  if (files.reduce((total, row: any) => total + Number(row.size ?? 0), 0) > ZIP_MAX_BYTES) {
    return json({ error: '音效库超过 300MB，无法打包下载' }, 413);
  }
  const sizes = new Map<string, number>(files.map((row: any) => [row.path, Number(row.size)]));
  const requiredPaths = new Set(sizes.keys());
  const entries = registeredLibraryLiveEntries(lib, [...requiredPaths]);
  if (entries.length === 0) return json({ error: '音效库文件缺失' }, 404);
  if (entries.length >= 32 && env.LIBRARY_ZIP_PARTS) entries.sort((a,b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  await incrLibraryDownloads(env.DB, id);
  const archive = ctx ? await archiveCache(request, env, lib, entries).catch(() => null) : null;
  const getObject = libraryZipReader(env,id,entries,sizes,archive?.identity,archive?.digests);
  if (archive && ctx) {
    const cached = await optionalCacheOperation(() => archive.cache.match(archive.key), late => { void late?.body?.cancel().catch(() => {}); });
    if (cached?.body) return new Response(cached.body, { headers });
    const stream = libraryZipStream(entries, requiredPaths, getObject, archive.identity);
    return new Response(storeWhileDownloading(stream, archive.cache, archive.key, ctx), { headers });
  }
  return new Response(libraryZipStream(entries, requiredPaths, getObject), { headers });
}
