/**
 * peaksCache — decode each audio file at most once, ever.
 *
 * Waveform peaks (+ duration + normalization gain) are persisted in the
 * shared IndexedDB cache (`peaks` store, LRU ~200). Once cached, WaveSurfer
 * renders from peaks via its MediaElement backend and never touches
 * decodeAudioData again for that file.
 */
import type { IDBPDatabase } from 'idb';
import { cacheDb, onAudioCacheInvalidate, readCacheRecord } from '../audioCache';
import { measureChannels, normalizeGain } from './analysis';
import { decodeAudioDataWithFallback } from './wavFallback';

const STORE = 'peaks';
const CAP = 200;
const LIBRARY_TTL_MS = 60 * 60 * 1000;

/** 与 audioCache 一致：仅公开静态采样持久化到 IDB；普通/私有库峰值仅存当前会话内存并随失效清理。 */
const isStaticPeaksUrl = (url: string) => url.startsWith('/samples/');
function canonicalUrl(url: string): string {
  if (typeof window === 'undefined' || !window.location?.href) return url;
  const target = new URL(url, window.location.href);
  return target.origin === window.location.origin ? target.pathname + target.search : target.href;
}
const memoryPeaks = new Map<string, PeaksRecord>();
const seededStaticUrls = new Set<string>();
let persistedPeaksIndex: Map<string, number> | null = null;
let persistedPeaksSeed: Promise<void> | null = null;

export function invalidatePeaksCache(prefix?: string): void {
  for (const key of memoryPeaks.keys()) {
    if (prefix === undefined || key.startsWith(prefix)) {
      memoryPeaks.delete(key);
    }
  }
  if (prefix === undefined) {
    seededStaticUrls.clear();
  } else {
    for (const key of seededStaticUrls) {
      if (key.startsWith(prefix)) seededStaticUrls.delete(key);
    }
  }
}
if (typeof onAudioCacheInvalidate === 'function') {
  onAudioCacheInvalidate(invalidatePeaksCache);
}

/** Match WaveSurfer's own decode defaults so normGain is identical to before. */
const PEAKS_SAMPLE_RATE = 8000;
/** Per-channel buckets; 2ch × 4000 = 8000 total (ws exportPeaks maxLength). */
const PEAK_BUCKETS = 4000;
const PRECISION = 10_000;

export interface PeaksRecord {
  peaks: number[][];
  duration: number;
  normGain: number;
  ts: number;
}

export async function getPeaks(rawUrl: string): Promise<PeaksRecord | undefined> {
  const url = canonicalUrl(rawUrl);
  if (!isStaticPeaksUrl(url)) {
    const mem = memoryPeaks.get(url);
    if (mem) {
      if (Date.now() - mem.ts < LIBRARY_TTL_MS && mem.peaks?.length && mem.duration > 0) {
        memoryPeaks.delete(url);
        memoryPeaks.set(url, mem);
        return mem;
      }
      memoryPeaks.delete(url);
    }
    return undefined;
  }
  try {
    const hit = await readCacheRecord<PeaksRecord>(STORE, url);
    if (hit?.peaks?.length && hit.duration > 0) return hit;
  } catch {
    /* miss */
  }
  return undefined;
}

async function seedPersistedPeaksIndex(d: IDBPDatabase): Promise<void> {
  if (persistedPeaksIndex) return;
  if (!persistedPeaksSeed) {
    persistedPeaksSeed = (async () => {
      const keys = (await d.getAllKeys(STORE)).map(String);
      const next = new Map<string, number>();
      if (keys.length > 0) {
        const tx = d.transaction(STORE, 'readonly');
        const records = await Promise.all(keys.map(async (k) => ({ k, rec: (await tx.store.get(k)) as PeaksRecord | undefined })));
        await tx.done;
        for (const item of records) next.set(item.k, item.rec?.ts ?? 0);
      }
      persistedPeaksIndex = next;
    })().finally(() => {
      persistedPeaksSeed = null;
    });
  }
  await persistedPeaksSeed;
}

export async function putPeaks(rawUrl: string, rec: Omit<PeaksRecord, 'ts'>): Promise<void> {
  const url = canonicalUrl(rawUrl);
  const entry: PeaksRecord = { ...rec, ts: Date.now() };
  if (!isStaticPeaksUrl(url)) {
    memoryPeaks.delete(url);
    memoryPeaks.set(url, entry);
    while (memoryPeaks.size > CAP) memoryPeaks.delete(memoryPeaks.keys().next().value!);
    return;
  }
  try {
    const d = await cacheDb();
    await seedPersistedPeaksIndex(d);
    await d.put(STORE, entry, url);
    const index = persistedPeaksIndex!;
    index.set(url, entry.ts);
    if (index.size > CAP) {
      const evict = [...index.entries()]
        .sort((a, b) => a[1] - b[1])
        .slice(0, index.size - CAP)
        .map(([k]) => k);
      const tx = d.transaction(STORE, 'readwrite');
      for (const k of evict) await tx.store.delete(k);
      await tx.done;
      for (const k of evict) index.delete(k);
    }
  } catch {
    /* persistence is best-effort */
  }
}

export interface PeaksAudioBuffer {
  readonly duration: number;
  readonly numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

/**
 * Extract signed max-abs waveform peaks + normGain from an already-decoded AudioBuffer.
 * Allows audition decoders to populate peaksCache without a second 8 kHz decode pass.
 */
export function extractPeaksFromBuffer(
  audio: PeaksAudioBuffer,
  precomputedNormGain?: number,
): Omit<PeaksRecord, 'ts'> {
  const channels: Float32Array[] = [];
  for (let c = 0; c < audio.numberOfChannels; c++) channels.push(audio.getChannelData(c));
  const peaks = channels.map((data) => {
    const out: number[] = new Array(PEAK_BUCKETS);
    if (data.length === 0) {
      out.fill(0);
      return out;
    }
    for (let i = 0; i < PEAK_BUCKETS; i++) {
      const start = Math.min(data.length - 1, Math.floor((i * data.length) / PEAK_BUCKETS));
      const end = Math.min(data.length, Math.max(start + 1, Math.floor(((i + 1) * data.length) / PEAK_BUCKETS)));
      let max = 0;
      for (let j = start; j < end; j++) {
        const sample = data[j];
        if (Math.abs(sample) > Math.abs(max)) max = sample;
      }
      out[i] = Math.round(max * PRECISION) / PRECISION;
    }
    return out;
  });
  const validNormGain =
    typeof precomputedNormGain === 'number' &&
    Number.isFinite(precomputedNormGain) &&
    precomputedNormGain >= 0 &&
    precomputedNormGain <= 1
      ? precomputedNormGain
      : normalizeGain(measureChannels(channels).peak);
  return {
    peaks,
    duration: audio.duration,
    normGain: validNormGain,
  };
}

/** Populate peaksCache from a decoded audition buffer (skips duplicate work when already warm). */
export function seedPeaksFromBuffer(
  rawUrl: string,
  buffer: PeaksAudioBuffer,
  precomputedNormGain?: number,
): void {
  if (!Number.isFinite(buffer.duration) || buffer.duration <= 0 || buffer.numberOfChannels < 1) return;
  const url = canonicalUrl(rawUrl);
  if (!isStaticPeaksUrl(url)) {
    const mem = memoryPeaks.get(url);
    if (mem && Date.now() - mem.ts < LIBRARY_TTL_MS && mem.peaks?.length && mem.duration > 0) return;
    void putPeaks(url, extractPeaksFromBuffer(buffer, precomputedNormGain));
    return;
  }
  if (seededStaticUrls.has(url)) return;
  seededStaticUrls.add(url);
  void putPeaks(url, extractPeaksFromBuffer(buffer, precomputedNormGain));
}

/**
 * One-time decode at 8 kHz → per-channel signed max-abs peaks + normGain.
 * Same algorithm as WaveSurfer's exportPeaks so cached rendering matches
 * a fresh decode pixel-for-pixel.
 */
export async function decodePeaks(
  blob: Blob,
): Promise<Omit<PeaksRecord, 'ts'>> {
  const buf = await blob.arrayBuffer();
  const ctx = new OfflineAudioContext(1, 1, PEAKS_SAMPLE_RATE);
  const audio = await decodeAudioDataWithFallback(ctx, buf, { allowSilentEmpty: false });
  return extractPeaksFromBuffer(audio);
}
