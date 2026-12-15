// 协同直播观众端内存资产缓存：保留当前观看谱面的原始音频、背景与内嵌样本 Blob，
// 供「导出 .osz」与「保存（本机/云端）」读取，避免观众导出/保存时因未入 IndexedDB 而缺失资源。

import { samplePathKey } from '../import/fileNames';
import type { ProjectAssetStore } from '../persistence/localStore';
import { mimeTypeForMediaName } from './liveMirror';

type OnSaveSample = (filename: string, blob: Blob, prevVersion: number, nextVersion: number) => void;

export interface LiveViewerNamedBlob {
  filename: string;
  blob: Blob;
}

export interface LiveViewerAssetsSnapshot {
  audio: LiveViewerNamedBlob | null;
  background: LiveViewerNamedBlob | null;
  listEmbeddedSamples?: () => LiveViewerNamedBlob[];
  isRemovedEmbeddedSample?: (filename: string) => boolean;
  getExactEmbeddedSample?: (filename: string) => Blob | null;
  getEmbeddedSample: (filename: string) => Blob | null;
}

function findSample(samples: ReadonlyMap<string, LiveViewerNamedBlob>, filename: string): Blob | null {
  const key = samplePathKey(filename);
  const exact = samples.get(key);
  if (exact || key.includes('/')) return exact?.blob ?? null;
  // Older viewer requests may contain only a leaf. Never choose between two different files.
  let found: Blob | null = null;
  for (const [path, sample] of samples) {
    if (!path.endsWith(`/${key}`)) continue;
    if (found) return null;
    found = sample.blob;
  }
  return found;
}

export class LiveViewerAssetStore {
  private audio: LiveViewerNamedBlob | null = null;
  private background: LiveViewerNamedBlob | null = null;
  // Undo can remove a file before its queued IndexedDB deletion has settled.
  private readonly removedEmbeddedSamples = new Set<string>();
  private readonly embeddedSamples = new Map<string, LiveViewerNamedBlob & { replacing?: boolean }>();

  clear(): void {
    this.audio = null;
    this.background = null;
    this.embeddedSamples.clear();
    this.removedEmbeddedSamples.clear();
  }

  resetForSnapshot(opts?: {
    preserveAudio?: boolean;
    preserveBackground?: boolean;
    preserveEmbeddedSamples?: boolean;
  }): void {
    if (!opts?.preserveAudio) this.audio = null;
    if (!opts?.preserveBackground) this.background = null;
    if (!opts?.preserveEmbeddedSamples) {
      this.embeddedSamples.clear();
      this.removedEmbeddedSamples.clear();
    }
  }

  setAudio(filename: string, bytes: ArrayBuffer): void {
    this.audio = {
      filename,
      blob: new Blob([bytes.slice()], { type: mimeTypeForMediaName(filename) }),
    };
  }

  setBackground(filename: string | null | undefined, blob: Blob | null): void {
    if (!blob) {
      this.background = null;
      return;
    }
    const cleanName = filename?.trim() || 'background.jpg';
    this.background = { filename: cleanName, blob };
  }

  setEmbeddedSample(filename: string, blob: Blob | null): void {
    const key = samplePathKey(filename);
    if (!blob) {
      this.embeddedSamples.delete(key);
      this.removedEmbeddedSamples.add(key);
      return;
    }
    this.removedEmbeddedSamples.delete(key);
    this.embeddedSamples.set(key, { filename, blob });
  }

  // null suppresses a deleted file, undefined leaves the stored version in use.
  hostSampleOverride(filename: string): LiveViewerNamedBlob | null | undefined {
    const key = samplePathKey(filename);
    if (this.removedEmbeddedSamples.has(key)) return null;
    const entry = this.embeddedSamples.get(key);
    return entry && !entry.replacing ? { filename: entry.filename, blob: entry.blob } : undefined;
  }

  deleteEmbeddedSample(filename: string, expected?: Blob): void {
    const key = samplePathKey(filename);
    if (expected && this.embeddedSamples.get(key)?.blob !== expected) return;
    this.removedEmbeddedSamples.delete(key);
    this.embeddedSamples.delete(key);
  }

  // A concurrent explicit save must not enqueue the old fallback behind a
  // local replacement/deletion. Keep it available for retry if the write fails.
  async writeLocalSample(assetStore: ProjectAssetStore, projectId: string, filename: string, blob: Blob | null) {
    const key = samplePathKey(filename);
    const previous = this.embeddedSamples.get(key);
    const pending = previous && { ...previous, replacing: true };
    if (pending) this.embeddedSamples.set(key, pending);
    try {
      if (blob) await assetStore.saveEmbeddedSample(projectId, filename, blob);
      else await assetStore.deleteEmbeddedSample(projectId, filename);
      if (pending && this.embeddedSamples.get(key) === pending) this.embeddedSamples.delete(key);
    } finally {
      if (pending) pending.replacing = false;
    }
  }

  getAudio(): LiveViewerNamedBlob | null {
    return this.audio;
  }

  getBackground(): LiveViewerNamedBlob | null {
    return this.background;
  }

  listEmbeddedSamples(): LiveViewerNamedBlob[] {
    return [...this.embeddedSamples.values()]
      .filter(entry => !entry.replacing)
      .map(({ filename, blob }) => ({ filename, blob }));
  }

  getExactEmbeddedSample(filename: string): Blob | null {
    return this.embeddedSamples.get(samplePathKey(filename))?.blob ?? null;
  }

  getEmbeddedSample(filename: string): Blob | null {
    return findSample(this.embeddedSamples, filename);
  }

  snapshot(): LiveViewerAssetsSnapshot {
    const audio = this.audio ? { ...this.audio } : null;
    const background = this.background ? { ...this.background } : null;
    const samples = new Map([...this.embeddedSamples].filter(([, entry]) => !entry.replacing));
    const removed = new Set(this.removedEmbeddedSamples);
    return {
      audio,
      background,
      listEmbeddedSamples: () => [...samples.values()].map(({ filename, blob }) => ({ filename, blob })),
      isRemovedEmbeddedSample: filename => removed.has(samplePathKey(filename)),
      getExactEmbeddedSample: (filename: string) => samples.get(samplePathKey(filename))?.blob ?? null,
      getEmbeddedSample: (filename: string) => findSample(samples, filename),
    };
  }

  /** 将当前直播观众内存资产写入本地 ProjectAssetStore，供显式保存（本机 + 云端）使用。 */
  async persistToAssetStore(
    assetStore: ProjectAssetStore, projectId: string, onSaveSample?: OnSaveSample,
  ): Promise<void> {
    const audio = this.audio;
    const background = this.background;
    const writes: Promise<unknown>[] = [this.persistEmbeddedSamplesToAssetStore(assetStore, projectId, onSaveSample)];
    if (audio) {
      writes.push(assetStore.saveAudio(projectId, audio.filename, audio.blob));
    }
    if (background) {
      writes.push(assetStore.saveBackground(projectId, background.filename, background.blob));
      writes.push(assetStore.saveBackgroundFile(projectId, background.filename, background.blob));
    }
    await settleWrites(writes);
  }

  async persistEmbeddedSamplesToAssetStore(
    assetStore: ProjectAssetStore, projectId: string, onSaveSample?: OnSaveSample,
  ): Promise<() => void> {
    const persisted = this.listEmbeddedSamples();
    await settleWrites(persisted.map(async ({ filename, blob }) => {
      const prevVersion = assetStore.embeddedVersion(projectId, filename);
      const save = assetStore.saveEmbeddedSample(projectId, filename, blob);
      onSaveSample?.(filename, blob, prevVersion, assetStore.embeddedVersion(projectId, filename));
      await save;
    }));
    // The explicit save owns eviction only after its snapshot commits.
    return () => {
      for (const { filename, blob } of persisted) this.deleteEmbeddedSample(filename, blob);
    };
  }
}

export async function collectHostEmbeddedSamples(
  assetStore: ProjectAssetStore, pid: string | null, liveViewerAssets: LiveViewerAssetStore,
  isCurrent: () => boolean = () => true,
  referencedNames?: Iterable<string>,
): Promise<LiveViewerNamedBlob[]> {
  const preferredByKey = new Map<string, string>();
  for (const name of referencedNames ?? []) {
    const key = samplePathKey(name);
    if (!preferredByKey.has(key)) preferredByKey.set(key, name);
  }
  const samples = new Map<string, LiveViewerNamedBlob>();
  // A concurrent save may evict a fallback after the disk listing misses it.
  const initialFallback = liveViewerAssets.listEmbeddedSamples();
  for (const entry of initialFallback) samples.set(samplePathKey(entry.filename), entry);
  if (pid) {
    const names = await assetStore.listEmbeddedSamples(pid).catch(() => []);
    if (!isCurrent()) return [];
    let orderedNames = names;
    if (preferredByKey.size) {
      const remaining = new Set(names);
      const preferred = [...preferredByKey.values()].filter(name => remaining.delete(name));
      orderedNames = [...preferred, ...remaining];
    }
    for (const filename of orderedNames) {
      const key = samplePathKey(filename);
      const override = liveViewerAssets.hostSampleOverride(filename);
      if (override !== undefined) {
        if (override) samples.set(key, override);
        else samples.delete(key);
        continue;
      }
      if (samples.has(key)) continue;
      const blob = await assetStore.loadEmbeddedSample(pid, filename).catch(() => null);
      if (!isCurrent()) return [];
      if (blob) samples.set(key, { filename, blob });
    }
  }
  for (const [key, entry] of samples) {
    if (liveViewerAssets.hostSampleOverride(entry.filename) === null) samples.delete(key);
  }
  // A failed or pending host write can leave an older copy at the same path in IndexedDB.
  for (const entry of liveViewerAssets.listEmbeddedSamples()) {
    samples.set(samplePathKey(entry.filename), entry);
  }
  return [...samples.values()];
}

async function settleWrites(writes: Promise<unknown>[]): Promise<void> {
  const settled = await Promise.allSettled(writes);
  const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) throw failed.reason;
}
