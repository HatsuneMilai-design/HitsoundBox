/**
 * 用户触发的无视频谱面下载；支持 IDM 式动态二分分段加速与慢速/异常自动切镜像，不经过本站存储。
 * 默认优先使用国内镜像（Sayo），连不上、超时或持续过慢时自动切换 osu.direct（多线程）、Mino、Nekoha 等备用镜像。
 */
export const BEATMAP_DOWNLOAD_MAX_BYTES = 128 * 1024 * 1024;
export const BEATMAP_DOWNLOAD_TIMEOUT_MS = 90_000;
export const BEATMAP_FIRST_BYTE_TIMEOUT_MS = 8_000;
export const BEATMAP_METADATA_MAX_BYTES = 1024 * 1024;
export const BEATMAP_METADATA_TIMEOUT_MS = 15_000;

const PROBE_RANGE_BYTES = 256 * 1024; // 256 KiB 首段 Range 探测
const SEGMENTED_MIN_TOTAL_BYTES = 1024 * 1024; // >= 1 MiB 启用分段并发
const MIN_SPLIT_REMAINING_BYTES = 512 * 1024; // 512 KiB 最小动态对半切分阈值
const SLOW_GRACE_MS = 6_000;
const SLOW_SPEED_THRESHOLD_BPS = 32 * 1024; // 持续 6 秒平均速度低于 32 KB/s 自动切镜像
const WEB_DEFAULT_WORKERS = 4;
const MAX_SEGMENT_RETRIES = 3;
const MAX_URL_REFRESHES = 2;
const SPEED_WINDOW_MS = 1_500;
const PROGRESS_THROTTLE_MS = 80;
const WEB_SOURCE_PREF_STORAGE_KEY = 'hsb.beatmapDownload.webSourcePref.v1';

export type BeatmapDownloadSource = 'sayobot' | 'cloud_relay' | 'osu_direct';
export type WebBeatmapDownloadSource = 'sayobot' | 'cloud_relay' | 'osu_direct';
export type WebBeatmapDownloadSourcePref = 'auto' | 'cloud_relay_first' | 'osu_direct_first';
export type NativeBeatmapDownloadSourcePref = 'auto' | 'cloud_relay_first' | 'osu_direct_first';

export const BEATMAP_DOWNLOAD_SOURCES: readonly BeatmapDownloadSource[] = [
  'sayobot',
  'cloud_relay',
  'osu_direct',
];

export const WEB_BEATMAP_DOWNLOAD_SOURCES: readonly WebBeatmapDownloadSource[] = [
  'sayobot',
  'cloud_relay',
  'osu_direct',
];

export function isBeatmapDownloadSource(value: unknown): value is BeatmapDownloadSource {
  return typeof value === 'string' && (BEATMAP_DOWNLOAD_SOURCES as readonly string[]).includes(value);
}

export function normalizeWebBeatmapSourcePref(value: unknown): WebBeatmapDownloadSourcePref {
  if (value === 'cloud_relay_first' || value === 'osu_direct_first') {
    return value;
  }
  return 'auto';
}

export function normalizeNativeBeatmapSourcePref(value: unknown): NativeBeatmapDownloadSourcePref {
  if (value === 'cloud_relay_first' || value === 'osu_direct_first') {
    return value;
  }
  return 'auto';
}

export interface BeatmapDownloadTarget {
  /** 归一后的 osu! 链接；有 #osu 难度时保留，以便编辑器预选。 */
  url: string;
  setId: number | null;
  beatmapId: number | null;
}

export interface BeatmapDownloadProgress {
  loaded: number;
  total: number | null;
  speedBytesPerSec?: number;
  source?: BeatmapDownloadSource;
}

export interface BeatmapArchiveDownload {
  blob: Blob;
  filename: string;
  url: string;
  target: BeatmapDownloadTarget;
  source?: BeatmapDownloadSource;
  fallbackNotice?: string | null;
}

export interface BeatmapDownloadOptions {
  signal?: AbortSignal;
  onProgress?: (progress: BeatmapDownloadProgress) => void;
  fetcher?: typeof fetch;
  /** 覆盖网页端源偏好（测试或特殊调用使用）。 */
  sourcePref?: WebBeatmapDownloadSourcePref;
  /** 覆盖单源首包超时（默认 8 秒）。 */
  firstByteTimeoutMs?: number;
  /** 强制走浏览器 fetch 路径（测试或特殊降级用）。 */
  skipNative?: boolean;
}

export type NativeBeatmapDownloader = (
  target: BeatmapDownloadTarget,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: BeatmapDownloadProgress) => void;
  },
) => Promise<BeatmapArchiveDownload>;

export interface NativeBeatmapSourcePrefController {
  read(): NativeBeatmapDownloadSourcePref;
  write(pref: NativeBeatmapDownloadSourcePref): void | Promise<void>;
  subscribe(listener: () => void): () => void;
}

let nativeBeatmapDownloader: NativeBeatmapDownloader | null = null;
let nativeSourcePrefController: NativeBeatmapSourcePrefController | null = null;
let nativeSourcePrefControllerUnsub: (() => void) | null = null;
const webSourcePrefListeners = new Set<() => void>();
const nativeSourcePrefListeners = new Set<() => void>();

export function registerNativeBeatmapDownloader(handler: NativeBeatmapDownloader | null): void {
  nativeBeatmapDownloader = handler;
}

export function hasNativeBeatmapDownloader(): boolean {
  return nativeBeatmapDownloader !== null;
}

export function registerNativeBeatmapSourcePrefController(
  controller: NativeBeatmapSourcePrefController | null,
): void {
  nativeSourcePrefControllerUnsub?.();
  nativeSourcePrefControllerUnsub = null;
  nativeSourcePrefController = controller;
  if (controller) {
    nativeSourcePrefControllerUnsub = controller.subscribe(() => {
      nativeSourcePrefListeners.forEach((fn) => fn());
    });
  }
  nativeSourcePrefListeners.forEach((fn) => fn());
}

export function hasNativeBeatmapSourcePrefController(): boolean {
  return nativeSourcePrefController !== null;
}

export function readNativeBeatmapSourcePref(): NativeBeatmapDownloadSourcePref {
  if (!nativeSourcePrefController) return 'auto';
  return normalizeNativeBeatmapSourcePref(nativeSourcePrefController.read());
}

export function writeNativeBeatmapSourcePref(
  pref: NativeBeatmapDownloadSourcePref,
): NativeBeatmapDownloadSourcePref {
  const normalized = normalizeNativeBeatmapSourcePref(pref);
  if (nativeSourcePrefController) {
    void nativeSourcePrefController.write(normalized);
  }
  return normalized;
}

export function subscribeNativeBeatmapSourcePref(listener: () => void): () => void {
  nativeSourcePrefListeners.add(listener);
  return () => {
    nativeSourcePrefListeners.delete(listener);
  };
}

export function readWebBeatmapSourcePref(
  storage?: Pick<Storage, 'getItem'>,
): WebBeatmapDownloadSourcePref {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return 'auto';
    return normalizeWebBeatmapSourcePref(store.getItem(WEB_SOURCE_PREF_STORAGE_KEY));
  } catch {
    return 'auto';
  }
}

export function writeWebBeatmapSourcePref(
  pref: WebBeatmapDownloadSourcePref,
  storage?: Pick<Storage, 'setItem'>,
): WebBeatmapDownloadSourcePref {
  const normalized = normalizeWebBeatmapSourcePref(pref);
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    store?.setItem(WEB_SOURCE_PREF_STORAGE_KEY, normalized);
  } catch {
    /* ignore blocked storage / quota */
  }
  webSourcePrefListeners.forEach((fn) => fn());
  return normalized;
}

export function subscribeWebBeatmapSourcePref(listener: () => void): () => void {
  webSourcePrefListeners.add(listener);
  return () => { webSourcePrefListeners.delete(listener); };
}

export function beatmapDownloadSourceLabel(source?: BeatmapDownloadSource | string | null): string {
  if (source === 'sayobot') return 'Sayo';
  if (source === 'cloud_relay') return '云端镜像';
  if (source === 'osu_direct') return '直连';
  return '';
}

export function formatDownloadSpeed(bytesPerSec?: number | null): string {
  if (typeof bytesPerSec !== 'number' || !Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';
  if (bytesPerSec >= 1024 * 1024) {
    return `${(bytesPerSec / 1024 / 1024).toFixed(1)} MB/s`;
  }
  return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
}

const OSU_HOSTS = new Set(['osu.ppy.sh', 'www.osu.ppy.sh', 'old.ppy.sh']);
const OSU_DIRECT_ORIGIN = 'https://osu.direct';
const OSU_DIRECT_STORAGE_ORIGIN = 'https://storage.osu.direct';
const SAYO_ORIGIN = 'https://txy1.sayobot.cn';
const CLOUD_RELAY_ORIGIN = 'https://live.hitsoundbox.com';
/**
 * Sayo 按访问者网络分配下载节点（直连国内 → cmcc，走代理 / 海外 → tc1），
 * 节点名会变，只认「单级子域.sayobot.cn:25225」+ 固定路径格式。
 */
const SAYO_CDN_HOST = /^[a-z0-9-]+\.sayobot\.cn$/;
const SAYO_CDN_PORT = '25225';

class DownloadError extends Error {
  readonly fatal: boolean;
  readonly tooSlow: boolean;
  constructor(message: string, fatal = false, tooSlow = false) {
    super(message);
    this.fatal = fatal;
    this.tooSlow = tooSlow;
  }
}

const badLink = () => new DownloadError('请输入有效的 osu! 谱面链接', true);
const badArchive = () => new DownloadError('下载内容不是有效的 .osz');

function positiveId(value: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw badLink();
  return id;
}

export function parseBeatmapDownloadLink(value: string): BeatmapDownloadTarget {
  if (typeof value !== 'string' || value.length > 2_048) throw badLink();
  let input: URL;
  try { input = new URL(value.trim()); } catch { throw badLink(); }
  if (!OSU_HOSTS.has(input.hostname) || !['http:', 'https:'].includes(input.protocol)
    || input.username || input.password || input.port) throw badLink();
  const path = input.pathname.replace(/\/+$/, '');
  const set = /^\/(?:beatmapsets|s)\/(\d+)$/.exec(path);
  if (set) {
    const setId = positiveId(set[1]);
    const difficulty = /^#osu\/(\d+)$/.exec(input.hash);
    const beatmapId = difficulty ? positiveId(difficulty[1]) : null;
    return {
      url: `https://osu.ppy.sh/beatmapsets/${setId}${beatmapId ? `#osu/${beatmapId}` : ''}`,
      setId,
      beatmapId,
    };
  }
  const difficulty = /^\/(?:beatmaps|b)\/(\d+)$/.exec(path);
  if (difficulty) {
    const beatmapId = positiveId(difficulty[1]);
    return { url: `https://osu.ppy.sh/beatmaps/${beatmapId}`, setId: null, beatmapId };
  }
  throw badLink();
}

function normalizedTarget(target: BeatmapDownloadTarget): BeatmapDownloadTarget {
  const parsed = parseBeatmapDownloadLink(target.url);
  if (parsed.setId !== target.setId || parsed.beatmapId !== target.beatmapId) throw badLink();
  return parsed;
}

export function osuDirectDownloadUrl(setId: number): string {
  return `${OSU_DIRECT_ORIGIN}/api/d/${setId}?noVideo=1`;
}

export function sayobotDownloadUrl(setId: number): string {
  return `${SAYO_ORIGIN}/beatmaps/download/novideo/${setId}`;
}

export function cloudRelayDownloadUrl(setId: number): string {
  return `${CLOUD_RELAY_ORIGIN}/api/mirror/beatmapsets/${setId}`;
}

export function beatmapDownloadUrl(
  target: BeatmapDownloadTarget,
  source: WebBeatmapDownloadSource = 'sayobot',
): string {
  const parsed = normalizedTarget(target);
  if (!parsed.setId) throw new DownloadError('请先解析谱面难度链接', true);
  if (source === 'cloud_relay') return cloudRelayDownloadUrl(parsed.setId);
  if (source === 'osu_direct') return osuDirectDownloadUrl(parsed.setId);
  return sayobotDownloadUrl(parsed.setId);
}

export function buildWebSourcePlan(pref: WebBeatmapDownloadSourcePref): WebBeatmapDownloadSource[] {
  if (pref === 'cloud_relay_first') return ['cloud_relay', 'sayobot', 'osu_direct'];
  return pref === 'osu_direct_first'
    ? ['osu_direct', 'cloud_relay', 'sayobot']
    : ['sayobot', 'cloud_relay', 'osu_direct'];
}

function trustedResponseUrl(value: string, setId: number, source: WebBeatmapDownloadSource): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    if (source === 'cloud_relay') {
      return url.origin === CLOUD_RELAY_ORIGIN && url.pathname === `/api/mirror/beatmapsets/${setId}`;
    }
    if (source === 'sayobot') {
      if (url.origin === SAYO_ORIGIN) return url.pathname === `/beatmaps/download/novideo/${setId}`;
      if (url.protocol === 'https:' && SAYO_CDN_HOST.test(url.hostname) && url.port === SAYO_CDN_PORT) {
        return /^\/beatmaps\/\d+\/\d+\/novideo$/.test(url.pathname);
      }
      return false;
    }
    if (url.origin === OSU_DIRECT_ORIGIN) return url.pathname === `/api/d/${setId}`;
    if (url.origin === OSU_DIRECT_STORAGE_ORIGIN) {
      const m = /^\/osudirect\/oszn?\/([^/]+)$/.exec(url.pathname);
      if (!m) return false;
      const name = decodeURIComponent(m[1]);
      return name.startsWith(`${setId} `) || name === `${setId}.osz`;
    }
    return false;
  } catch {
    return false;
  }
}

function parseContentRange(header: string | null): { start: number; end: number; total: number } | null {
  if (!header) return null;
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(header.trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  const total = Number(m[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(total)) return null;
  if (start < 0 || end < start || end >= total || total <= 0) return null;
  return { start, end, total };
}

/** 同时约束响应头与读取过程；注入的 fetcher 即使忽略取消，也不能拖住 UI。 */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(new DOMException('已取消调取', 'AbortError'));
    if (signal.aborted) { void work.catch(() => {}); cancel(); return; }
    signal.addEventListener('abort', cancel, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}

function waitForRangeRetry(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, 400);
    const cancel = () => { clearTimeout(timer); reject(new DOMException('已取消调取', 'AbortError')); };
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
}

class SpeedTracker {
  private readonly startedAt = Date.now();
  private readonly samples: Array<{ t: number; bytes: number }> = [];
  private lastEmit = 0;

  isTooSlow(loaded: number): boolean {
    const elapsedMs = Date.now() - this.startedAt;
    if (elapsedMs < SLOW_GRACE_MS) return false;
    const avgBps = loaded / (elapsedMs / 1000);
    return avgBps < SLOW_SPEED_THRESHOLD_BPS;
  }

  record(loaded: number, force = false): number | null {
    const now = Date.now();
    this.samples.push({ t: now, bytes: loaded });
    while (this.samples.length > 1 && now - this.samples[0].t > SPEED_WINDOW_MS) {
      this.samples.shift();
    }
    if (!force && now - this.lastEmit < PROGRESS_THROTTLE_MS) {
      return null;
    }
    this.lastEmit = now;
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    const elapsedSec = (last.t - first.t) / 1000;
    if (elapsedSec >= 0.05 && last.bytes >= first.bytes) {
      return Math.round((last.bytes - first.bytes) / elapsedSec);
    }
    return 0;
  }
}

async function fetchBoundedJson(
  url: string,
  fetcher: typeof fetch,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal.aborted) throw new DOMException('已取消调取', 'AbortError');
  signal.addEventListener('abort', cancel, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  let response: Response | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let completed = false;
  try {
    const work = fetcher(url, {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'follow',
      signal: controller.signal,
    }).then((res) => {
      if (controller.signal.aborted) void res.body?.cancel().catch(() => {});
      return res;
    });
    response = await abortable(work, controller.signal);
    if (response.status === 429) throw new DownloadError('调取过于频繁，请稍后重试');
    if (!response.ok || response.url !== url || !response.body) {
      throw new DownloadError('无法解析该谱面链接，请检查后重试');
    }
    const declared = response.headers.get('Content-Length');
    if (declared && /^\d+$/.test(declared) && Number(declared) > BEATMAP_METADATA_MAX_BYTES) {
      throw new DownloadError('无法解析该谱面链接，请检查后重试');
    }
    reader = response.body.getReader();
    let loaded = 0;
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    while (true) {
      const next = await abortable(reader.read(), controller.signal);
      if (next.done) break;
      loaded += next.value.byteLength;
      if (loaded > BEATMAP_METADATA_MAX_BYTES) throw new DownloadError('无法解析该谱面链接，请检查后重试');
      chunks.push(next.value.slice());
    }
    const payload: unknown = JSON.parse(await abortable(new Blob(chunks).text(), controller.signal));
    completed = true;
    return payload;
  } catch (err) {
    if (signal.aborted) throw new DOMException('已取消调取', 'AbortError');
    if (timedOut) throw new DownloadError('谱面链接解析超时，请重试');
    if (err instanceof DownloadError) throw err;
    throw new DownloadError('无法解析该谱面链接，请检查后重试');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    if (!completed) controller.abort();
    if (reader) {
      if (!completed) await reader.cancel().catch(() => {});
      reader.releaseLock();
    } else if (response?.body) {
      await response.body.cancel().catch(() => {});
    }
  }
}

async function resolveViaOsuDirect(
  beatmapId: number,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<number> {
  const url = `${OSU_DIRECT_ORIGIN}/api/v2/b/${beatmapId}`;
  const payload = await fetchBoundedJson(url, fetcher, signal, BEATMAP_METADATA_TIMEOUT_MS);
  if (!payload || typeof payload !== 'object') throw new DownloadError('无法解析该谱面链接，请检查后重试');
  const row = payload as { id?: unknown; beatmapset_id?: unknown };
  const setId = row.beatmapset_id;
  if (
    typeof setId !== 'number'
    || !Number.isSafeInteger(setId)
    || setId <= 0
    || (row.id !== undefined && row.id !== beatmapId)
  ) {
    throw new DownloadError('无法解析该谱面链接，请检查后重试');
  }
  return setId;
}

async function resolveViaSayobot(
  beatmapId: number,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<number> {
  const url = `https://api.sayobot.cn/v2/beatmapinfo?K=${beatmapId}&T=1`;
  const payload = await fetchBoundedJson(url, fetcher, signal, BEATMAP_METADATA_TIMEOUT_MS);
  if (!payload || typeof payload !== 'object') throw new DownloadError('无法解析该谱面链接，请检查后重试');
  const info = payload as { status?: unknown; data?: { sid?: unknown; bid_data?: unknown } };
  const setId = info.data?.sid;
  const difficulties = info.data?.bid_data;
  if (
    info.status !== 0
    || typeof setId !== 'number'
    || !Number.isSafeInteger(setId)
    || setId <= 0
    || !Array.isArray(difficulties)
    || difficulties.length > 5_000
    || !difficulties.some(
      (row: unknown) => row !== null && typeof row === 'object' && (row as { bid?: unknown }).bid === beatmapId,
    )
  ) {
    throw new DownloadError('无法解析该谱面链接，请检查后重试');
  }
  return setId;
}

/** 难度链接反查 setId：优先按当前偏好源解析，失败自动切另一源兜底。 */
async function resolveViaCloudRelay(
  beatmapId: number,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<number> {
  const url = `${CLOUD_RELAY_ORIGIN}/api/mirror/beatmaps/${beatmapId}`;
  const payload = await fetchBoundedJson(url, fetcher, signal, BEATMAP_METADATA_TIMEOUT_MS);
  if (!payload || typeof payload !== 'object') throw new DownloadError('无法解析该谱面链接，请检查后重试');
  const row = payload as { beatmapsetId?: unknown };
  const setId = row.beatmapsetId;
  if (typeof setId !== 'number' || !Number.isSafeInteger(setId) || setId <= 0) {
    throw new DownloadError('无法解析该谱面链接，请检查后重试');
  }
  return setId;
}

async function resolveDifficulty(
  target: BeatmapDownloadTarget,
  fetcher: typeof fetch,
  signal: AbortSignal,
  pref: WebBeatmapDownloadSourcePref,
): Promise<BeatmapDownloadTarget> {
  if (target.setId !== null) return target;
  const beatmapId = target.beatmapId!;
  const order = buildWebSourcePlan(pref);
  let lastError: unknown;
  for (const provider of order) {
    if (signal.aborted) throw new DOMException('已取消调取', 'AbortError');
    try {
      const setId = provider === 'cloud_relay'
        ? await resolveViaCloudRelay(beatmapId, fetcher, signal)
        : provider === 'osu_direct'
          ? await resolveViaOsuDirect(beatmapId, fetcher, signal)
          : await resolveViaSayobot(beatmapId, fetcher, signal);
      return parseBeatmapDownloadLink(`https://osu.ppy.sh/beatmapsets/${setId}#osu/${beatmapId}`);
    } catch (err) {
      if (signal.aborted) throw new DOMException('已取消调取', 'AbortError');
      lastError = err;
    }
  }
  if (lastError instanceof DownloadError) throw lastError;
  throw new DownloadError('无法解析该谱面链接，请检查后重试');
}

/** 只读 ZIP 头和末尾目录，不解码包内数据；真正解包另走编辑器的输出预算。 */
async function validateZip(blob: Blob): Promise<void> {
  if (blob.size < 22) throw badArchive();
  const head = new DataView(await blob.slice(0, 4).arrayBuffer());
  if (head.byteLength < 4 || head.getUint32(0, true) !== 0x04034b50) throw badArchive();
  const tailOffset = Math.max(0, blob.size - 65_557);
  const tail = new DataView(await blob.slice(tailOffset).arrayBuffer());
  let end = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50 && i + 22 + tail.getUint16(i + 20, true) === tail.byteLength) {
      end = i;
      break;
    }
  }
  if (end < 0) throw badArchive();
  const count = tail.getUint16(end + 10, true);
  const directorySize = tail.getUint32(end + 12, true);
  const directoryOffset = tail.getUint32(end + 16, true);
  if (tail.getUint16(end + 4, true) !== 0 || tail.getUint16(end + 6, true) !== 0
    || count === 0 || count === 0xffff || tail.getUint16(end + 8, true) !== count || directorySize < 46
    || directoryOffset + directorySize > tailOffset + end) throw badArchive();
  const directoryHead = new DataView(await blob.slice(directoryOffset, directoryOffset + 4).arrayBuffer());
  if (directoryHead.byteLength < 4 || directoryHead.getUint32(0, true) !== 0x02014b50) throw badArchive();
}

interface WebSegment {
  id: number;
  start: number;
  current: number;
  end: number; // inclusive; 可被动态二分缩短
  active: boolean;
  done: boolean;
  retries: number;
}

/** 浏览器端 IDM 动态二分分段调度器（对应 Rust 侧 SegmentScheduler）。 */
class WebSegmentScheduler {
  private readonly segments: WebSegment[] = [];
  private readonly completed = new Map<number, Uint8Array<ArrayBuffer>>();
  private nextId = 0;
  maxWorkers: number;
  private activeWorkers = 0;

  constructor(probeEnd: number, total: number, initialWorkers: number) {
    this.maxWorkers = Math.max(1, initialWorkers);
    const remainingStart = probeEnd + 1;
    if (remainingStart < total) {
      const remaining = total - remainingStart;
      const count = Math.max(1, Math.min(this.maxWorkers, Math.floor(remaining / MIN_SPLIT_REMAINING_BYTES) || 1));
      const chunk = Math.floor(remaining / count);
      let cursor = remainingStart;
      for (let i = 0; i < count; i++) {
        const end = i + 1 === count ? total - 1 : Math.min(total - 1, cursor + chunk - 1);
        this.segments.push({
          id: this.nextId++,
          start: cursor,
          current: cursor,
          end,
          active: false,
          done: false,
          retries: 0,
        });
        cursor = end + 1;
      }
    }
  }

  claimWork(): WebSegment | null {
    if (this.activeWorkers >= this.maxWorkers) return null;
    for (const seg of this.segments) {
      if (!seg.active && !seg.done) {
        seg.active = true;
        this.activeWorkers++;
        return seg;
      }
    }
    // 动态二分：找出当前剩余字节最多的活跃段对半切分
    let victim: WebSegment | null = null;
    let bestRem = 0;
    for (const seg of this.segments) {
      if (!seg.active || seg.done) continue;
      const rem = seg.end - seg.current + 1;
      if (rem >= MIN_SPLIT_REMAINING_BYTES && rem > bestRem) {
        bestRem = rem;
        victim = seg;
      }
    }
    if (!victim) return null;
    const rem = victim.end - victim.current + 1;
    if (rem < MIN_SPLIT_REMAINING_BYTES) return null;
    const rawMid = victim.current + Math.floor(rem / 2);
    const mid = Math.ceil(rawMid / 4096) * 4096;
    if (mid <= victim.current || mid > victim.end) return null;
    const oldEnd = victim.end;
    victim.end = mid - 1;
    const child: WebSegment = {
      id: this.nextId++,
      start: mid,
      current: mid,
      end: oldEnd,
      active: true,
      done: false,
      retries: 0,
    };
    this.segments.push(child);
    this.activeWorkers++;
    return child;
  }

  finish(seg: WebSegment, start: number, bytes: Uint8Array<ArrayBuffer>): void {
    this.activeWorkers = Math.max(0, this.activeWorkers - 1);
    seg.active = false;
    seg.done = true;
    if (bytes.byteLength > 0) {
      this.completed.set(start, bytes);
    }
  }

  requeue(
    seg: WebSegment,
    partialStart: number,
    partialBytes: Uint8Array<ArrayBuffer>,
    nextStart: number,
    throttleDown: boolean,
  ): boolean {
    this.activeWorkers = Math.max(0, this.activeWorkers - 1);
    seg.active = false;
    if (partialBytes.byteLength > 0) {
      this.completed.set(partialStart, partialBytes);
    }
    if (throttleDown && this.maxWorkers > 1) {
      this.maxWorkers = Math.max(1, Math.floor(this.maxWorkers / 2));
    }
    if (nextStart > seg.end) {
      seg.done = true;
      return true;
    }
    if (seg.retries >= MAX_SEGMENT_RETRIES) return false;
    seg.start = nextStart;
    seg.current = nextStart;
    seg.retries++;
    return true;
  }

  assemble(probeBytes: Uint8Array<ArrayBuffer>, expectedTotal: number): Blob {
    const parts: Uint8Array<ArrayBuffer>[] = [probeBytes];
    let cursor = probeBytes.byteLength;
    const starts = [...this.completed.keys()].sort((a, b) => a - b);
    for (const start of starts) {
      const chunk = this.completed.get(start)!;
      if (start !== cursor || chunk.byteLength > expectedTotal - cursor) {
        throw new DownloadError('谱面下载不完整，请重试');
      }
      parts.push(chunk);
      cursor += chunk.byteLength;
    }
    if (cursor !== expectedTotal) {
      throw new DownloadError('谱面下载不完整，请重试');
    }
    return new Blob(parts, { type: 'application/x-osu-beatmap-archive' });
  }
}

async function fetchWithFirstByteTimeout(
  url: string,
  init: RequestInit,
  fetcher: typeof fetch,
  parentSignal: AbortSignal,
  firstByteTimeoutMs: number,
): Promise<Response> {
  if (parentSignal.aborted) throw new DOMException('已取消调取', 'AbortError');
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  parentSignal.addEventListener('abort', onParentAbort, { once: true });
  let firstByteTimedOut = false;
  const timer = firstByteTimeoutMs > 0
    ? setTimeout(() => { firstByteTimedOut = true; controller.abort(); }, firstByteTimeoutMs)
    : null;
  try {
    const work = fetcher(url, { ...init, signal: controller.signal }).then((res) => {
      if (controller.signal.aborted) void res.body?.cancel().catch(() => {});
      return res;
    });
    return await abortable(work, controller.signal);
  } catch (err) {
    if (parentSignal.aborted) throw new DOMException('已取消调取', 'AbortError');
    if (firstByteTimedOut) throw new DownloadError('下载源响应超时');
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
    parentSignal.removeEventListener('abort', onParentAbort);
  }
}

async function readDownloadChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  const read = reader.read();
  if (timeoutMs <= 0) return abortable(read, signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new DownloadError('下载源响应超时')), timeoutMs);
    });
    return await abortable(Promise.race([read, deadline]), signal);
  } finally {
    clearTimeout(timer);
  }
}

async function readStreamWithHeaderCheck(
  response: Response,
  signal: AbortSignal,
  source: WebBeatmapDownloadSource,
  speedTracker: SpeedTracker,
  abortIfTooSlow: boolean,
  onProgress?: (progress: BeatmapDownloadProgress) => void,
  chunkTimeoutMs = BEATMAP_FIRST_BYTE_TIMEOUT_MS,
): Promise<Blob> {
  const declared = response.headers.get('Content-Length');
  const size = declared && /^\d+$/.test(declared) ? Number(declared) : null;
  if (size !== null && size > BEATMAP_DOWNLOAD_MAX_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new DownloadError('谱面包超过 128 MiB', true);
  }
  let total = size !== null && Number.isSafeInteger(size) && size > 0 ? size : null;
  if (!response.body) throw badArchive();
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const header = new Uint8Array(4);
  let headerBytes = 0;
  let loaded = 0;
  let completed = false;
  onProgress?.({ loaded, total, speedBytesPerSec: 0, source });
  try {
    while (true) {
      const next = await readDownloadChunk(reader, signal, chunkTimeoutMs);
      if (next.done) break;
      loaded += next.value.byteLength;
      if (loaded > BEATMAP_DOWNLOAD_MAX_BYTES) throw new DownloadError('谱面包超过 128 MiB', true);
      if (headerBytes < 4) {
        const count = Math.min(4 - headerBytes, next.value.length);
        header.set(next.value.subarray(0, count), headerBytes);
        headerBytes += count;
        if (headerBytes === 4 && new DataView(header.buffer).getUint32(0, true) !== 0x04034b50) throw badArchive();
      }
      if (total !== null && loaded > total) total = null;
      chunks.push(next.value.slice());
      const speed = speedTracker.record(loaded, false);
      if (speed !== null) {
        onProgress?.({ loaded, total, speedBytesPerSec: speed, source });
      }
      if (abortIfTooSlow && speedTracker.isTooSlow(loaded)) {
        throw new DownloadError('当前下载源过慢，请重试', false, true);
      }
    }
    if (signal.aborted) throw new DOMException('已取消调取', 'AbortError');
    if (total !== null && loaded !== total) throw new DownloadError('谱面下载不完整，请重试');
    onProgress?.({ loaded, total, speedBytesPerSec: speedTracker.record(loaded, true) ?? 0, source });
    completed = true;
    return new Blob(chunks, { type: 'application/x-osu-beatmap-archive' });
  } finally {
    if (!completed) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function concatChunks(chunks: Uint8Array<ArrayBuffer>[]): Promise<Uint8Array<ArrayBuffer>> {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

class RestartFullDownload extends Error {}

async function downloadFromMirror(
  source: WebBeatmapDownloadSource,
  setId: number,
  fetcher: typeof fetch,
  signal: AbortSignal,
  firstByteTimeoutMs: number,
  abortIfTooSlow: boolean,
  onProgress?: (progress: BeatmapDownloadProgress) => void,
  allowRange = true,
): Promise<Blob> {
  const entryUrl = source === 'cloud_relay'
    ? cloudRelayDownloadUrl(setId)
    : source === 'osu_direct'
      ? osuDirectDownloadUrl(setId)
      : sayobotDownloadUrl(setId);
  const supportsRange = allowRange && (source === 'osu_direct' || source === 'cloud_relay');
  const init: RequestInit = {
    method: 'GET',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'follow',
    ...(supportsRange ? { headers: { Range: `bytes=0-${PROBE_RANGE_BYTES - 1}` } } : {}),
  };

  const response = await fetchWithFirstByteTimeout(entryUrl, init, fetcher, signal, firstByteTimeoutMs);
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 429) throw new DownloadError('调取过于频繁，请稍后重试');
    if (response.status === 404) throw new DownloadError('未找到可下载的谱面');
    throw new DownloadError('谱面调取失败，请稍后重试');
  }
  if (!trustedResponseUrl(response.url, setId, source)) {
    await response.body?.cancel().catch(() => {});
    throw new DownloadError('下载来源异常', true);
  }

  const speedTracker = new SpeedTracker();
  const rangeInfo = response.status === 206 ? parseContentRange(response.headers.get('Content-Range')) : null;

  if (response.status === 206 && (!rangeInfo || rangeInfo.start !== 0 ||
    (!supportsRange && rangeInfo.end + 1 !== rangeInfo.total))) {
    await response.body?.cancel().catch(() => {});
    throw new DownloadError('谱面首段范围无效');
  }

  // 若服务端返回 206 且为 0 起点的有效分片，进入首段校验 + IDM 动态二分分段模式。
  if (supportsRange && response.status === 206 && rangeInfo && rangeInfo.start === 0) {
    const { end: probeEnd, total } = rangeInfo;
    if (total > BEATMAP_DOWNLOAD_MAX_BYTES) {
      await response.body?.cancel().catch(() => {});
      throw new DownloadError('谱面包超过 128 MiB', true);
    }
    if (total < 22) {
      await response.body?.cancel().catch(() => {});
      throw badArchive();
    }
    if (!response.body) throw badArchive();
    const probeReader = response.body.getReader();
    const probeChunks: Uint8Array<ArrayBuffer>[] = [];
    const header = new Uint8Array(4);
    let headerBytes = 0;
    let probeLoaded = 0;
    let probeCompleted = false;
    onProgress?.({ loaded: 0, total, speedBytesPerSec: 0, source });
    try {
      while (true) {
        const next = await readDownloadChunk(probeReader, signal, firstByteTimeoutMs);
        if (next.done) break;
        probeLoaded += next.value.byteLength;
        if (probeLoaded > probeEnd + 1) throw new DownloadError('谱面首段长度不匹配');
        if (headerBytes < 4) {
          const count = Math.min(4 - headerBytes, next.value.length);
          header.set(next.value.subarray(0, count), headerBytes);
          headerBytes += count;
          if (headerBytes === 4 && new DataView(header.buffer).getUint32(0, true) !== 0x04034b50) throw badArchive();
        }
        probeChunks.push(next.value.slice());
        if (abortIfTooSlow && speedTracker.isTooSlow(probeLoaded)) {
          throw new DownloadError('当前下载源过慢，请重试', false, true);
        }
        const spd = speedTracker.record(probeLoaded, false);
        if (spd !== null) {
          onProgress?.({ loaded: probeLoaded, total, speedBytesPerSec: spd, source });
        }
      }
      probeCompleted = true;
    } finally {
      if (!probeCompleted) await probeReader.cancel().catch(() => {});
      probeReader.releaseLock();
    }

    const probeBytes = await concatChunks(probeChunks);
    if (probeBytes.byteLength !== probeEnd + 1) {
      throw new DownloadError('谱面下载不完整，请重试');
    }
    if (probeEnd + 1 === total) {
      onProgress?.({ loaded: total, total, speedBytesPerSec: speedTracker.record(total, true) ?? 0, source });
      return new Blob([probeBytes], { type: 'application/x-osu-beatmap-archive' });
    }

    const restartFull = () => downloadFromMirror(source, setId, fetcher, signal, firstByteTimeoutMs, abortIfTooSlow, onProgress, false);
    const etag = response.headers.get('ETag');
    if (!etag || !/^"[\x21\x23-\x7e\x80-\xff]*"$/.test(etag)) return restartFull();

    const workers = new AbortController();
    const workerSignal = workers.signal;
    let directUrl = response.url;
    let urlEpoch = 0;
    let refreshCount = 0;
    let refreshInFlight: Promise<boolean> | null = null;

    const refreshDirectUrl = async (seenEpoch: number): Promise<boolean> => {
      if (urlEpoch > seenEpoch) return true;
      if (refreshInFlight) return refreshInFlight;
      if (refreshCount >= MAX_URL_REFRESHES) return false;
      refreshInFlight = (async () => {
        try {
          const res = await fetchWithFirstByteTimeout(
            entryUrl,
            { method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'follow', headers: { Range: 'bytes=0-0', 'If-Range': etag } },
            fetcher,
            workerSignal,
            firstByteTimeoutMs,
          );
          await res.body?.cancel().catch(() => {});
          if (res.status === 412 || res.status === 416) throw new RestartFullDownload();
          if (!res.ok || !trustedResponseUrl(res.url, setId, source)) return false;
          const freshRange = parseContentRange(res.headers.get('Content-Range'));
          if (res.status !== 206 || freshRange?.start !== 0 || freshRange.end !== 0 ||
            freshRange.total !== total || res.headers.get('ETag') !== etag) throw new RestartFullDownload();
          directUrl = res.url;
          urlEpoch++;
          refreshCount++;
          return true;
        } catch (err) {
          if (err instanceof RestartFullDownload || err instanceof TypeError) throw new RestartFullDownload();
          return false;
        } finally {
          refreshInFlight = null;
        }
      })();
      return refreshInFlight;
    };

    const initialWorkers = total < SEGMENTED_MIN_TOTAL_BYTES ? 1 : WEB_DEFAULT_WORKERS;
    const scheduler = new WebSegmentScheduler(probeEnd, total, initialWorkers);
    let totalLoaded = probeBytes.byteLength;

    const runWorker = async () => {
      while (!workerSignal.aborted) {
        const seg = scheduler.claimWork();
        if (!seg) break;
        const segStart = seg.current;
        const initialEnd = seg.end;
        if (segStart > initialEnd) {
          scheduler.finish(seg, segStart, new Uint8Array(0));
          continue;
        }
        const urlSnapshot = directUrl;
        const epochSnapshot = urlEpoch;
        let segRes: Response;
        try {
          segRes = await fetchWithFirstByteTimeout(
            urlSnapshot,
            {
              method: 'GET',
              credentials: 'omit',
              cache: 'no-store',
              redirect: 'follow',
              headers: { Range: `bytes=${segStart}-${initialEnd}`, 'If-Range': etag },
            },
            fetcher,
            workerSignal,
            firstByteTimeoutMs,
          );
        } catch (err) {
          if (workerSignal.aborted) {
            throw new DOMException('已取消调取', 'AbortError');
          }
          if (err instanceof TypeError) throw new RestartFullDownload();
          if (!scheduler.requeue(seg, segStart, new Uint8Array(0), segStart, false)) {
            throw err instanceof Error ? err : new DownloadError('无法连接谱面下载源，请重试');
          }
          continue;
        }

        if (segRes.status === 403 || segRes.status === 401) {
          await segRes.body?.cancel().catch(() => {});
          const refreshed = await refreshDirectUrl(epochSnapshot);
          if (refreshed && scheduler.requeue(seg, segStart, new Uint8Array(0), segStart, false)) {
            continue;
          }
          throw new DownloadError('谱面直链已过期，请重试');
        }

        if (segRes.status === 429 || segRes.status === 503) {
          await segRes.body?.cancel().catch(() => {});
          if (scheduler.requeue(seg, segStart, new Uint8Array(0), segStart, true)) {
            await waitForRangeRetry(workerSignal);
            continue;
          }
          throw new DownloadError('调取过于频繁，请稍后重试');
        }

        if (segRes.status === 200 || segRes.status === 412 || segRes.status === 416 || (segRes.status === 206 && segRes.headers.get('ETag') !== etag)) {
          await segRes.body?.cancel().catch(() => {});
          throw new RestartFullDownload();
        }
        const range = parseContentRange(segRes.headers.get('Content-Range'));
        if (segRes.status !== 206 || !segRes.body || !trustedResponseUrl(segRes.url, setId, source) ||
          !range || range.start !== segStart || range.end !== initialEnd || range.total !== total) {
          await segRes.body?.cancel().catch(() => {});
          if (scheduler.requeue(seg, segStart, new Uint8Array(0), segStart, true)) {
            continue;
          }
          throw new DownloadError('谱面分片响应异常');
        }

        const reader = segRes.body.getReader();
        const segChunks: Uint8Array<ArrayBuffer>[] = [];
        let cursor = segStart;
        let streamFailed = false;
        let readerFinished = false;
        try {
          while (cursor <= seg.end) {
            const next = await readDownloadChunk(reader, workerSignal, firstByteTimeoutMs);
            if (next.done) {
              readerFinished = true;
              break;
            }
            const latestEnd = seg.end;
            if (cursor > latestEnd) break;
            const need = latestEnd - cursor + 1;
            const take = Math.min(next.value.byteLength, need);
            if (take > 0) {
              segChunks.push(take === next.value.byteLength ? next.value.slice() : next.value.slice(0, take));
              cursor += take;
              seg.current = cursor;
              totalLoaded += take;
              const spd = speedTracker.record(totalLoaded, false);
              if (spd !== null) {
                onProgress?.({ loaded: Math.min(totalLoaded, total), total, speedBytesPerSec: spd, source });
              }
              if (abortIfTooSlow && speedTracker.isTooSlow(totalLoaded)) {
                throw new DownloadError('当前下载源过慢，请重试', false, true);
              }
            }
            if (take < next.value.byteLength || cursor > latestEnd) {
              // 该分片已被其他更快完成的连接动态对半接管，立即停止读取余下部分。
              break;
            }
          }
        } catch (err) {
          if (workerSignal.aborted) {
            throw new DOMException('已取消调取', 'AbortError');
          }
          if (err instanceof DownloadError && err.tooSlow) throw err;
          streamFailed = true;
        } finally {
          if (!readerFinished) await reader.cancel().catch(() => {});
          reader.releaseLock();
        }

        const segBytes = await concatChunks(segChunks);
        if (!streamFailed && cursor > seg.end) {
          scheduler.finish(seg, segStart, segBytes);
        } else {
          if (!scheduler.requeue(seg, segStart, segBytes, cursor, false)) {
            throw new DownloadError('谱面分片传输中断');
          }
        }
      }
    };

    const cancelWorkers = () => workers.abort();
    signal.addEventListener('abort', cancelWorkers, { once: true });
    if (signal.aborted) cancelWorkers();
    const jobs = Array.from({ length: initialWorkers }, () => runWorker());
    let restart = false;
    try {
      await Promise.all(jobs);
    } catch (err) {
      if (!(err instanceof RestartFullDownload)) throw err;
      restart = true;
    } finally {
      cancelWorkers();
      signal.removeEventListener('abort', cancelWorkers);
      await Promise.allSettled(jobs);
    }
    if (signal.aborted) throw new DOMException('已取消调取', 'AbortError');
    if (restart) return restartFull();
    const blob = scheduler.assemble(probeBytes, total);
    onProgress?.({ loaded: total, total, speedBytesPerSec: speedTracker.record(total, true) ?? 0, source });
    return blob;
  }

  // 服务器返回 200 OK（或 Sayo 单流）：无缝单流读取，零额外请求。
  return readStreamWithHeaderCheck(response, signal, source, speedTracker, abortIfTooSlow, onProgress, firstByteTimeoutMs);
}

export async function downloadBeatmapArchive(
  target: BeatmapDownloadTarget,
  options: BeatmapDownloadOptions = {},
): Promise<BeatmapArchiveDownload> {
  const parsed = normalizedTarget(target);
  if (options.signal?.aborted) throw new DOMException('已取消调取', 'AbortError');

  // 桌面客户端：未注入自定义 fetcher 且未要求跳过原生路径时，透明委托给 Rust 原生 IDM 分段引擎。
  if (!options.skipNative && !options.fetcher && nativeBeatmapDownloader) {
    return nativeBeatmapDownloader(parsed, {
      signal: options.signal,
      onProgress: options.onProgress,
    });
  }

  const controller = new AbortController();
  let timedOut = false;
  const cancel = () => controller.abort();
  options.signal?.addEventListener('abort', cancel, { once: true });
  const onIdle = () => { timedOut = true; controller.abort(); };
  let timer = setTimeout(onIdle, BEATMAP_DOWNLOAD_TIMEOUT_MS);
  const onProgress = (progress: BeatmapDownloadProgress) => {
    if (progress.loaded > 0) {
      clearTimeout(timer);
      timer = setTimeout(onIdle, BEATMAP_DOWNLOAD_TIMEOUT_MS);
    }
    options.onProgress?.(progress);
  };
  const fetcher = options.fetcher ?? fetch;
  const pref = options.sourcePref ?? readWebBeatmapSourcePref();
  const firstByteTimeoutMs = options.firstByteTimeoutMs ?? BEATMAP_FIRST_BYTE_TIMEOUT_MS;

  try {
    const resolved = await resolveDifficulty(parsed, fetcher, controller.signal, pref);
    const sources = buildWebSourcePlan(pref);

    let lastErr: unknown;
    let slowFallbackFrom: WebBeatmapDownloadSource | null = null;
    for (let i = 0; i < sources.length; i++) {
      const source = sources[i];
      const hasNextFallback = i + 1 < sources.length;
      if (controller.signal.aborted) throw new DOMException('已取消调取', 'AbortError');
      try {
        const blob = await downloadFromMirror(
          source,
          resolved.setId!,
          fetcher,
          controller.signal,
          firstByteTimeoutMs,
          hasNextFallback,
          onProgress,
        );
        await abortable(validateZip(blob), controller.signal);
        const fallbackNotice = slowFallbackFrom
          ? `${beatmapDownloadSourceLabel(slowFallbackFrom)} 速度较慢，已自动切换至 ${beatmapDownloadSourceLabel(source)} 下载`
          : null;
        return {
          blob,
          filename: `${resolved.setId}.osz`,
          url: parsed.url,
          target: resolved,
          source,
          fallbackNotice,
        };
      } catch (err) {
        if (controller.signal.aborted) throw err;
        if (err instanceof DownloadError && err.fatal) throw err;
        if (hasNextFallback && err instanceof DownloadError && err.tooSlow) {
          slowFallbackFrom ??= source;
        }
        lastErr = err;
      }
    }
    if (lastErr instanceof DownloadError) throw lastErr;
    throw new Error('无法连接谱面下载源，请重试');
  } catch (err) {
    if (controller.signal.aborted) {
      if (timedOut) throw new Error('调取超时，请重试');
      throw new DOMException('已取消调取', 'AbortError');
    }
    if (err instanceof DownloadError) throw err;
    throw new Error('无法连接谱面下载源，请重试');
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', cancel);
    controller.abort();
  }
}
