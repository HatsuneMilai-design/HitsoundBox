// 协同直播观众端内存资产缓存：保留当前观看谱面的原始音频、背景与内嵌样本 Blob，
// 供「导出 .osz」与「保存（本机/云端）」读取，避免观众导出/保存时因未入 IndexedDB 而缺失资源。

import { samplePathKey } from '../import/fileNames';
import type { ProjectAssetStore } from '../persistence/localStore';
import { mimeTypeForMediaName } from './liveMirror';

export interface LiveViewerNamedBlob {
  filename: string;
  blob: Blob;
}

export interface LiveViewerAssetsSnapshot {
  audio: LiveViewerNamedBlob | null;
  background: LiveViewerNamedBlob | null;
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
  private readonly embeddedSamples = new Map<string, LiveViewerNamedBlob>();

  clear(): void {
    this.audio = null;
    this.background = null;
    this.embeddedSamples.clear();
  }

  resetForSnapshot(opts?: {
    preserveAudio?: boolean;
    preserveBackground?: boolean;
    preserveEmbeddedSamples?: boolean;
  }): void {
    if (!opts?.preserveAudio) this.audio = null;
    if (!opts?.preserveBackground) this.background = null;
    if (!opts?.preserveEmbeddedSamples) this.embeddedSamples.clear();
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

  setEmbeddedSample(filename: string, blob: Blob): void {
    const key = samplePathKey(filename);
    this.embeddedSamples.set(key, { filename, blob });
  }

  getAudio(): LiveViewerNamedBlob | null {
    return this.audio;
  }

  getBackground(): LiveViewerNamedBlob | null {
    return this.background;
  }

  getEmbeddedSample(filename: string): Blob | null {
    return findSample(this.embeddedSamples, filename);
  }

  snapshot(): LiveViewerAssetsSnapshot {
    const audio = this.audio ? { ...this.audio } : null;
    const background = this.background ? { ...this.background } : null;
    const samples = new Map(this.embeddedSamples);
    return {
      audio,
      background,
      getEmbeddedSample: (filename: string) => findSample(samples, filename),
    };
  }

  /** 将当前直播观众内存资产写入本地 ProjectAssetStore，供显式保存（本机 + 云端）使用。 */
  async persistToAssetStore(assetStore: ProjectAssetStore, projectId: string): Promise<void> {
    const audio = this.audio;
    const background = this.background;
    const samples = [...this.embeddedSamples.values()];
    const writes: Promise<void>[] = [];
    if (audio) {
      writes.push(assetStore.saveAudio(projectId, audio.filename, audio.blob));
    }
    if (background) {
      writes.push(assetStore.saveBackground(projectId, background.filename, background.blob));
      writes.push(assetStore.saveBackgroundFile(projectId, background.filename, background.blob));
    }
    for (const sample of samples) {
      writes.push(assetStore.saveEmbeddedSample(projectId, sample.filename, sample.blob));
    }
    if (writes.length === 0) return;
    const settled = await Promise.allSettled(writes);
    const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  }
}
