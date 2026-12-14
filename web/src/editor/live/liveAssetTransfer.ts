// 协同直播资源上传编排、重试与 WebRTC P2P 二进制分片编解码工具（纯逻辑，零 DOM 依赖）。

import { LiveApiError, sha256Blob } from './liveApi';
import {
  LIVE_BATCH_ITEM_MAX_BYTES,
  LIVE_BATCH_MAX_BYTES,
  LIVE_BATCH_MAX_ITEMS,
} from './protocol';

export type LiveAssetRole = 'audio' | 'background' | 'sample' | 'difficulty' | 'backgroundFile';

export interface LiveAssetCandidate {
  role: LiveAssetRole;
  diffId?: string;
  filename: string;
  blob: Blob;
}

export interface LiveUploadTask extends LiveAssetCandidate {
  sha256: string;
}

export interface LiveUploadGroup {
  sha256: string;
  blob: Blob;
  tasks: LiveUploadTask[];
}

export type LiveUploadUnit =
  | { kind: 'single'; group: LiveUploadGroup }
  | { kind: 'batch'; groups: LiveUploadGroup[] };

export const LIVE_UPLOAD_CONCURRENCY = 4;
export const LIVE_DOWNLOAD_CONCURRENCY = 4;
export const LIVE_HASH_CONCURRENCY = 4;
export const P2P_ASSET_CHUNK_BYTES = 16_384;
export const P2P_MAX_CONCURRENT_STREAMS = 4;
export const P2P_IDLE_TIMEOUT_MS = 8_000;

/** 限流并行计算候选资源的 SHA-256，保持原始顺序。 */
export async function hashCandidatesBounded(
  candidates: readonly LiveAssetCandidate[],
  signal?: AbortSignal,
  concurrency = LIVE_HASH_CONCURRENCY,
): Promise<LiveUploadTask[]> {
  if (candidates.length === 0) return [];
  const results = new Array<LiveUploadTask>(candidates.length);
  let nextIdx = 0;
  const workerCount = Math.min(concurrency, candidates.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIdx < candidates.length) {
        if (signal?.aborted) return;
        const idx = nextIdx++;
        const item = candidates[idx];
        const sha256 = await sha256Blob(item.blob);
        if (signal?.aborted) return;
        results[idx] = { ...item, sha256 };
      }
    }),
  );
  return signal?.aborted ? [] : results;
}

function packSmallGroups(groups: readonly LiveUploadGroup[]): LiveUploadUnit[] {
  const units: LiveUploadUnit[] = [];
  let batch: LiveUploadGroup[] = [];
  let batchBytes = 0;

  const flush = () => {
    if (batch.length === 0) return;
    if (batch.length === 1) {
      units.push({ kind: 'single', group: batch[0] });
    } else {
      units.push({ kind: 'batch', groups: batch });
    }
    batch = [];
    batchBytes = 0;
  };

  for (const group of groups) {
    const size = group.blob.size;
    if (size > LIVE_BATCH_ITEM_MAX_BYTES) {
      units.push({ kind: 'single', group });
      continue;
    }
    if (batch.length >= LIVE_BATCH_MAX_ITEMS || batchBytes + size > LIVE_BATCH_MAX_BYTES) {
      flush();
    }
    batch.push(group);
    batchBytes += size;
  }
  flush();
  return units;
}

/**
 * 将待上传任务按唯一 SHA-256 去重分组并编排为上传单元：
 * 1. 主音频最先（单文件直传，占并发槽 1 立即可起跑）；
 * 2. 背景与内嵌自定义音效紧随其后（<=512KiB 自动打包为 batch，与主音频并发上传，避免卡在 0/N）；
 * 3. 谱面集其余难度与其余背景殿后（同样小文件打包、大文件直传）。
 */
export function buildLiveUploadUnits(tasks: readonly LiveUploadTask[]): LiveUploadUnit[] {
  const groupBySha = new Map<string, LiveUploadGroup>();
  const orderedGroups: LiveUploadGroup[] = [];
  for (const task of tasks) {
    let g = groupBySha.get(task.sha256);
    if (!g) {
      g = { sha256: task.sha256, blob: task.blob, tasks: [] };
      groupBySha.set(task.sha256, g);
      orderedGroups.push(g);
    }
    g.tasks.push(task);
  }

  const audioGroups: LiveUploadGroup[] = [];
  const coreGroups: LiveUploadGroup[] = [];
  const secondaryGroups: LiveUploadGroup[] = [];

  for (const g of orderedGroups) {
    const hasAudio = g.tasks.some((t) => t.role === 'audio');
    const hasCore = g.tasks.some((t) => t.role === 'background' || t.role === 'sample');
    if (hasAudio) audioGroups.push(g);
    else if (hasCore) coreGroups.push(g);
    else secondaryGroups.push(g);
  }

  return [
    ...audioGroups.map((group): LiveUploadUnit => ({ kind: 'single', group })),
    ...packSmallGroups(coreGroups),
    ...packSmallGroups(secondaryGroups),
  ];
}

function isRetryableUploadError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') return false;
  if (err instanceof LiveApiError) {
    return err.status === 429 || err.status >= 500;
  }
  return true;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function runWithTransientRetry<T>(
  fn: () => Promise<T>,
  signal?: AbortSignal,
  maxRetries = 2,
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (signal?.aborted || attempt >= maxRetries || !isRetryableUploadError(err)) {
        throw err;
      }
      const delayMs = attempt === 0 ? 400 : 1000;
      attempt++;
      await sleepAbortable(delayMs, signal);
    }
  }
}

export function encodeP2pAssetChunk(reqId: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(4 + payload.byteLength));
  new DataView(out.buffer).setUint32(0, reqId >>> 0, false);
  out.set(payload, 4);
  return out;
}

export function decodeP2pAssetChunk(buf: ArrayBuffer): { reqId: number; payload: Uint8Array } | null {
  if (buf.byteLength < 4) return null;
  const reqId = new DataView(buf).getUint32(0, false);
  return { reqId, payload: new Uint8Array(buf, 4) };
}
