// 协同直播观众端内存资产缓存：保留当前观看谱面的原始音频、背景与内嵌样本 Blob，
// 供「导出 .osz」与「保存（本机/云端）」读取，避免观众导出/保存时因未入 IndexedDB 而缺失资源。

import type { EditorBeatmapData } from '../beatmap/types';
import { collectEmbeddedFilenames } from '../hitsound/compositeSamples';
import type { LiveAssetManifest } from './protocol';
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
  // Keep verification tied to the exact bytes delivered, never infer it from the current name.
  private readonly verified = new WeakMap<Blob | ArrayBuffer, string>();
  private expected = new Map<string, string>();
  private hostBackground?: string;
  // Undo can remove a file before its queued IndexedDB deletion has settled.
  private readonly removedEmbeddedSamples = new Set<string>();
  private readonly embeddedSamples = new Map<string, LiveViewerNamedBlob & { replacing?: boolean }>();

  clear(): void {
    this.expected.clear();
    this.hostBackground = undefined;
    this.audio = null;
    this.background = null;
    this.embeddedSamples.clear();
    this.removedEmbeddedSamples.clear();
  }

  resetForSnapshot(opts?: {
    bindViewerAssets?: (store: LiveViewerAssetStore) => void;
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
    opts?.bindViewerAssets?.(this);
  }

  rememberVerified(bytes: Blob | ArrayBuffer, sha256: string): void {
    this.verified.set(bytes, sha256);
  }

  private matches(blob: Blob | undefined | null, expected?: string): boolean {
    return !!blob?.size && (!expected || this.verified.get(blob) === expected);
  }

  /** A single operation can replace a binding without a new snapshot or manifest frame. */
  setExpectedSample(filename: string, sha256?: string): void {
    const key = samplePathKey(filename);
    const id = 'sample:' + key;
    if (sha256) this.expected.set(id, sha256);
    else this.expected.delete(id);
    const entry = this.embeddedSamples.get(key);
    if (entry && (!sha256 || !this.matches(entry.blob, sha256))) this.setEmbeddedSample(filename, null);
  }

  setManifest(manifest: LiveAssetManifest, hostBackground = this.hostBackground): void {
    this.hostBackground = hostBackground;
    const next = new Map<string, string>();
    const audio = manifest.audio?.sha256 ?? manifest.mirrorHashes?.audio;
    if (audio) next.set('audio', audio);
    const bg = manifest.background?.filename ?? hostBackground ?? this.background?.filename;
    const background = manifest.background?.sha256 ?? manifest.mirrorHashes?.background;
    if (background) next.set('background:' + samplePathKey(bg ?? ''), background);
    for (const ref of Object.values(manifest.backgroundFiles ?? {})) {
      next.set('background:' + samplePathKey(ref.filename), ref.sha256);
    }
    for (const [key, sha] of Object.entries(manifest.mirrorHashes ?? {})) {
      if (key.startsWith('sample:')) next.set('sample:' + samplePathKey(key.slice(7)), sha);
    }
    for (const ref of Object.values(manifest.embeddedSamples)) {
      next.set('sample:' + samplePathKey(ref.filename), ref.sha256);
    }
    const stale = (key: string, blob: Blob) => {
      const sha = next.get(key);
      return sha ? !this.matches(blob, sha) : this.expected.has(key);
    };
    if (this.audio && stale('audio', this.audio.blob)) this.audio = null;
    if (this.background && stale('background:' + samplePathKey(this.background.filename), this.background.blob)) {
      this.background = null;
    }
    for (const [key, sample] of this.embeddedSamples) {
      if (stale('sample:' + key, sample.blob)) this.setEmbeddedSample(key, null);
    }
    this.expected = next;
  }

  setAudio(filename: string, bytes: ArrayBuffer, sha256 = this.verified.get(bytes)): void {
    const expected = this.expected.get('audio');
    if (expected && sha256 !== expected) return;
    this.audio = {
      filename,
      blob: new Blob([bytes.slice()], { type: mimeTypeForMediaName(filename) }),
    };
    if (sha256) this.rememberVerified(this.audio.blob, sha256);
  }

  setBackground(filename: string | null | undefined, blob: Blob | null, sha256?: string): void {
    if (!blob) {
      this.background = null;
      return;
    }
    const cleanName = filename?.trim() || 'background.jpg';
    const expected = this.expected.get('background:' + samplePathKey(cleanName));
    if (expected && (sha256 ?? this.verified.get(blob)) !== expected) return;
    if (sha256) this.rememberVerified(blob, sha256);
    this.background = { filename: cleanName, blob };
  }

  setEmbeddedSample(filename: string, blob: Blob | null, sha256?: string): void {
    const key = samplePathKey(filename);
    if (!blob) {
      this.embeddedSamples.delete(key);
      this.removedEmbeddedSamples.add(key);
      return;
    }
    // Explicit remote deliveries must match. Optimistic local previews precede publish().
    const expected = this.expected.get('sample:' + key);
    if (sha256 && expected && sha256 !== expected) return;
    if (sha256) this.rememberVerified(blob, sha256);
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

  getMissingAssets(manifest: LiveAssetManifest | null, beatmap: EditorBeatmapData): string[] {
    if (manifest) this.setManifest(manifest, this.hostBackground ?? beatmap.events.background);
    const missing: string[] = [];
    const audio = manifest?.audio?.filename || beatmap.general.audioFilename;
    if (audio && (!this.audio || samplePathKey(audio) !== samplePathKey(this.audio.filename) ||
        !this.matches(this.audio.blob, this.expected.get('audio')))) {
      missing.push('音频 ' + audio);
    }
    const bg = beatmap.events.background;
    if (bg && (!this.background || samplePathKey(bg) !== samplePathKey(this.background.filename) ||
        !this.matches(this.background.blob, this.expected.get('background:' + samplePathKey(bg))))) {
      missing.push('背景 ' + bg);
    }
    const names = Object.values(beatmap.sampleFiles).flatMap(collectEmbeddedFilenames);
    for (const obj of beatmap.hitObjects) {
      if (obj.hitSample.rawFilename) names.push(obj.hitSample.rawFilename);
    }
    for (const id of this.expected.keys()) if (id.startsWith('sample:')) names.push(id.slice(7));
    for (const name of new Set(names.map(samplePathKey))) {
      const sha = this.expected.get('sample:' + name);
      const blob = sha ? this.getExactEmbeddedSample(name) : this.getEmbeddedSample(name);
      if (!this.matches(blob, sha)) missing.push('样本 ' + name);
    }
    return missing;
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
