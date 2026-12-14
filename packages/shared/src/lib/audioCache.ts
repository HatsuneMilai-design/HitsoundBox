/**
 * 首页、搜索与工坊共用原音缓存及在途下载。
 * 普通库仅保留当前身份的短时内存缓存；静态采样可持久化。两层均有条数／字节上限。
 */
import { openDB, type IDBPDatabase } from 'idb';

const DB_NAME = 'osu-sound-library-cache';
const STORE = 'audio';
const PEAKS_STORE = 'peaks';
const DB_VERSION = 2;
const CAP = 200;

let dbPromise: Promise<IDBPDatabase> | null = null;
/** Max wait for IndexedDB open before falling back to network-only mode. */
const OPEN_TIMEOUT_MS = 1500;

/**
 * Shared cache DB handle (audio blobs + waveform peaks).
 *
 * Resilience: an old tab running a previous version can hold a v1 connection
 * and block the v2 upgrade (IDB upgrades need every tab's connection closed).
 * If open doesn't complete quickly, reject so callers fall back to network
 * fetch / fresh decode; the app stays fully functional, just uncached.
 * The promise resets on failure so later calls retry once the old tab closes.
 */
export function cacheDb(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    let raced: Promise<IDBPDatabase> | null = null;
    const reset = () => {
      if (dbPromise === raced) {
        dbPromise = null;
        persistedIndex = null;
        persistedBytes = 0;
        persistedSeed = null;
      }
    };
    const req = openDB(DB_NAME, DB_VERSION, {
      upgrade(d, oldVersion) {
        if (oldVersion < 1) d.createObjectStore(STORE);
        if (oldVersion < 2) d.createObjectStore(PEAKS_STORE);
      },
      blocking() {
        reset();
        void req.then((d) => d.close()).catch(() => {});
      },
      terminated() {
        reset();
      },
    });
    // Cooperate with future upgrades from other tabs: don't be the blocker.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    const guardedReq = req.then((d) => {
      clearTimer();
      if (timedOut) {
        d.close();
        throw new Error('indexeddb open blocked');
      }
      d.addEventListener('versionchange', () => {
        reset();
        d.close();
      });
      return d;
    }, (err) => {
      clearTimer();
      throw err;
    });
    raced = Promise.race([
      guardedReq,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error('indexeddb open blocked'));
        }, OPEN_TIMEOUT_MS);
      }),
    ]);
    // Suppress unhandled rejection if guardedReq fails after timeout already won the race.
    guardedReq.catch(() => {});
    dbPromise = raced;
    dbPromise.catch(() => {
      reset();
    });
  }
  return dbPromise;
}
const db = cacheDb;

/** Cache reads must not hold an explicit play behind a blocked upgrade or transaction. */
const CACHE_READ_BUDGET_MS = 100;
export async function readCacheRecord<T>(store: string, key: IDBValidKey): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      cacheDb().then(d => d.get(store, key) as Promise<T | undefined>),
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), CACHE_READ_BUDGET_MS); }),
    ]);
  } catch {
    return undefined;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface CacheRecord { blob: Blob; ts: number }
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const LIBRARY_TTL_MS = 60 * 60 * 1000; // 不超过现有私人音频的一小时浏览器缓存期限。
const STATIC_TTL_MS = 24 * 60 * 60 * 1000;
const memory = new Map<string, CacheRecord>();
let memoryBytes = 0;
let persistedIndex: Map<string, { ts: number; size: number }> | null = null;
let persistedBytes = 0;
let persistedSeed: Promise<void> | null = null;

/** 不依赖登录权限的正式静态采样才跨页面重载持久化，旧普通库IDB记录不再读取。 */
const isStatic = (url: string) => url.startsWith('/samples/');
function canonicalUrl(url: string): string {
  const trimmed = url.trim();
  if (trimmed.startsWith('blob:') || typeof window === 'undefined' || !window.location?.href) return trimmed;
  const target = new URL(url, window.location.href);
  if (target.protocol === 'blob:') return trimmed;
  return target.origin === window.location.origin ? target.pathname + target.search : target.href;
}
function forget(url: string): void {
  const record = memory.get(url);
  if (record) memoryBytes -= record.blob.size;
  memory.delete(url);
}
function remember(url: string, record: CacheRecord): void {
  forget(url);
  if (record.blob.size > MAX_CACHE_BYTES) return;
  memory.set(url, record); memoryBytes += record.blob.size;
  while (memory.size > CAP || memoryBytes > MAX_CACHE_BYTES) forget(memory.keys().next().value!);
}
async function seedPersistedIndex(d: IDBPDatabase): Promise<void> {
  if (persistedIndex) return;
  if (!persistedSeed) {
    persistedSeed = (async () => {
      const keys = (await d.getAllKeys(STORE)).map(String);
      const next = new Map<string, { ts: number; size: number }>();
      let bytes = 0;
      if (keys.length > 0) {
        const tx = d.transaction(STORE, 'readonly');
        const records = await Promise.all(keys.map(async key => ({ key, value: await tx.store.get(key) as CacheRecord | undefined })));
        await tx.done;
        for (const item of records) {
          const size = item.value?.blob?.size ?? 0;
          const ts = item.value?.ts ?? 0;
          next.set(item.key, { ts, size });
          bytes += size;
        }
      }
      persistedIndex = next;
      persistedBytes = bytes;
    })().finally(() => {
      persistedSeed = null;
    });
  }
  await persistedSeed;
}
async function persist(url: string, record: CacheRecord): Promise<void> {
  if (record.blob.size > MAX_CACHE_BYTES) return;
  try {
    const d = await db();
    await seedPersistedIndex(d);
    await d.put(STORE, record, url);
    const index = persistedIndex!;
    const prev = index.get(url);
    if (prev) persistedBytes -= prev.size;
    index.set(url, { ts: record.ts, size: record.blob.size });
    persistedBytes += record.blob.size;
    if (index.size <= CAP && persistedBytes <= MAX_CACHE_BYTES) return;
    const evict: string[] = [];
    let count = index.size;
    let bytes = persistedBytes;
    for (const [key, meta] of [...index.entries()].sort((a, b) => a[1].ts - b[1].ts)) {
      if (count <= CAP && bytes <= MAX_CACHE_BYTES) break;
      evict.push(key);
      count--;
      bytes -= meta.size;
    }
    if (!evict.length) return;
    const tx = d.transaction(STORE, 'readwrite');
    for (const key of evict) await tx.store.delete(key);
    await tx.done;
    for (const key of evict) {
      const removed = index.get(key);
      if (removed) persistedBytes -= removed.size;
      index.delete(key);
    }
  } catch { /* persistence is best-effort */ }
}

export interface AudioBlobOptions { signal?: AbortSignal; maxBytes?: number }
interface Consumer { maxBytes: number; reject(error: unknown): void }
interface Download {
  controller: AbortController;
  consumers: Set<Consumer>;
  promise: Promise<Blob>;
  settled: boolean;
}
const inflight = new Map<string, Download>();
const sizeError = (max: number) => new Error(`音频不能超过 ${max >= 1024 * 1024 ? `${max / 1024 / 1024} MiB` : `${max} 字节`}`);
function checkSize(job: Download, bytes: number): void {
  for (const consumer of [...job.consumers]) if (bytes > consumer.maxBytes) consumer.reject(sizeError(consumer.maxBytes));
  job.controller.signal.throwIfAborted();
}
async function readAudio(url: string, job: Download): Promise<Blob> {
  const signal = job.controller.signal;
  if (isStatic(url)) {
    try {
      const hit = await readCacheRecord<CacheRecord>(STORE, url);
      signal.throwIfAborted();
      if (hit?.blob && Date.now() - hit.ts < STATIC_TTL_MS) {
        checkSize(job, hit.blob.size); return hit.blob;
      }
    } catch (error) { if (signal.aborted) throw error; /* IDB不可用仍可正常读取 */ }
  }
  signal.throwIfAborted();
  // 普通库重新取源时必须复核权限／ETag，不借浏览器旧账号的一天强缓存绕过门禁。
  const response = await fetch(url, { signal, redirect: 'error', cache: isStatic(url) ? 'default' : 'no-cache' });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw Object.assign(new Error(`audio fetch failed: HTTP ${response.status}`), { status: response.status });
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('无法读取音频内容');
  const chunks: Uint8Array<ArrayBuffer>[] = []; let bytes = 0;
  try {
    checkSize(job, Number(response.headers.get('content-length')) || 0);
    for (;;) {
      const { value, done } = await reader.read(); signal.throwIfAborted();
      if (done) break;
      bytes += value.byteLength; checkSize(job, bytes); chunks.push(new Uint8Array(value));
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { reader.releaseLock(); }
  return new Blob(chunks, { type: response.headers.get('content-type') ?? 'application/octet-stream' });
}

/** 取消只退出自己的等待；最后一个消费者退出才中止底层下载。 */
function subscribe(url: string, job: Download, options: AudioBlobOptions): Promise<Blob> {
  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = (error?: unknown, blob?: Blob) => {
      if (finished) return;
      finished = true; options.signal?.removeEventListener('abort', abort); job.consumers.delete(consumer);
      if (!job.settled && job.consumers.size === 0) {
        if (inflight.get(url) === job) inflight.delete(url);
        job.controller.abort();
      }
      if (error !== undefined) reject(error); else resolve(blob!);
    };
    const consumer: Consumer = { maxBytes: options.maxBytes ?? Infinity, reject: error => finish(error) };
    const abort = () => finish(options.signal?.reason ?? new DOMException('操作已取消', 'AbortError'));
    job.consumers.add(consumer); options.signal?.addEventListener('abort', abort, { once: true });
    void job.promise.then(blob => {
      if (blob.size > consumer.maxBytes) finish(sizeError(consumer.maxBytes)); else finish(undefined, blob);
    }, error => finish(error));
    if (options.signal?.aborted) abort();
  });
}

export function getAudioBlob(rawUrl: string, options: AudioBlobOptions = {}): Promise<Blob> {
  if (options.signal?.aborted) return Promise.reject(options.signal.reason);
  const url = canonicalUrl(rawUrl), hit = memory.get(url);
  if (hit && Date.now() - hit.ts < (isStatic(url) ? STATIC_TTL_MS : LIBRARY_TTL_MS)) {
    if (hit.blob.size > (options.maxBytes ?? Infinity)) return Promise.reject(sizeError(options.maxBytes!));
    memory.delete(url); memory.set(url, hit);
    return Promise.resolve(hit.blob);
  }
  forget(url);
  let job = inflight.get(url);
  if (!job) {
    const download: Download = { controller: new AbortController(), consumers: new Set(), settled: false, promise: Promise.resolve(new Blob()) };
    download.promise = Promise.resolve().then(async () => {
      const blob = await readAudio(url, download); download.controller.signal.throwIfAborted();
      const record = { blob, ts: Date.now() };
      remember(url, record); if (isStatic(url)) void persist(url, record);
      return blob;
    }).finally(() => {
      download.settled = true;
      if (inflight.get(url) === download) inflight.delete(url);
    });
    inflight.set(url, download); job = download;
  }
  return subscribe(url, job, options);
}

const invalidateListeners = new Set<(prefix?: string) => void>();

/** 供派生缓存（如 peaksCache）同步接收身份切换或库文件替换的失效通知。 */
export function onAudioCacheInvalidate(listener: (prefix?: string) => void): () => void {
  invalidateListeners.add(listener);
  return () => { invalidateListeners.delete(listener); };
}

/** 身份变化默认清除全部普通库；刷新某库可传其URL前缀，静态鼓组不受影响。 */
export function invalidateAudioCache(prefix?: string): void {
  const matches = (url: string) => prefix === undefined ? !isStatic(url) : url.startsWith(prefix);
  for (const url of memory.keys()) if (matches(url)) forget(url);
  for (const [url, job] of inflight) if (matches(url)) {
    inflight.delete(url); job.controller.abort();
    for (const consumer of [...job.consumers]) consumer.reject(new DOMException('音源或登录身份已变化', 'AbortError'));
  }
  for (const listener of invalidateListeners) listener(prefix);
}
