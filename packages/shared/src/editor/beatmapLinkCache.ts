import type { BeatmapArchiveDownload, BeatmapDownloadProgress, BeatmapDownloadTarget } from '../lib/beatmapDownload';

export type BeatmapLinkPhase = 'idle' | 'downloading' | 'ready' | 'importing' | 'loaded' | 'error';
export type BeatmapLinkImportResult = 'loaded' | 'cancelled' | 'failed';
export interface BeatmapLinkImportContext { signal: AbortSignal; isCurrent: () => boolean; beatmapId: number | null; setId?: number | null }
export interface BeatmapLinkSnapshot {
  phase: BeatmapLinkPhase;
  url: string;
  archive: BeatmapArchiveDownload | null;
  progress: BeatmapDownloadProgress;
  error: string | null;
}
interface CacheDeps {
  download: (target: BeatmapDownloadTarget, options: { signal: AbortSignal; onProgress: (progress: BeatmapDownloadProgress) => void }) => Promise<BeatmapArchiveDownload>;
  onDownloaded?: (url: string) => void;
  onFallbackNotice?: (notice: string) => void;
}

/** 页面内单份暂存；工程资产归编辑器持久化，不由这个控制器删除。 */
export class BeatmapLinkCache {
  private snapshot: BeatmapLinkSnapshot = { phase: 'idle', url: '', archive: null, progress: { loaded: 0, total: null }, error: null };
  private generation = 0;
  private abort: AbortController | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly deps: CacheDeps;
  constructor(deps: CacheDeps) { this.deps = deps; }
  getSnapshot = (): BeatmapLinkSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<BeatmapLinkSnapshot>) { this.snapshot = { ...this.snapshot, ...patch }; this.listeners.forEach((f) => f()); }
  clear = () => { this.generation++; this.abort?.abort(); this.abort = null; this.update({ phase: 'idle', url: '', archive: null, progress: { loaded: 0, total: null }, error: null }); };

  async download(target: BeatmapDownloadTarget): Promise<boolean> {
    if (['downloading', 'ready', 'importing', 'loaded'].includes(this.snapshot.phase) && this.snapshot.url === target.url) return false;
    this.clear(); const generation = this.generation; const controller = new AbortController(); this.abort = controller;
    const current = () => generation === this.generation && !controller.signal.aborted;
    this.update({ phase: 'downloading', url: target.url });
    try {
      const archive = await this.deps.download(target, { signal: controller.signal, onProgress: (progress) => { if (current()) this.update({ progress }); } });
      if (!current()) return false;
      this.update({ phase: 'ready', archive });
      if (archive.fallbackNotice) this.deps.onFallbackNotice?.(archive.fallbackNotice);
      this.deps.onDownloaded?.(archive.url);
      return true;
    } catch (error) {
      if (current()) this.update({ phase: 'error', error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }

  async load(importArchive: (file: File, context: BeatmapLinkImportContext) => Promise<BeatmapLinkImportResult>): Promise<BeatmapLinkImportResult> {
    const archive = this.snapshot.archive;
    if (this.snapshot.phase !== 'ready' || !archive || !this.abort) return 'cancelled';
    const generation = this.generation; const signal = this.abort.signal;
    const isCurrent = () => generation === this.generation && !signal.aborted;
    this.update({ phase: 'importing', error: null });
    try {
      const file = new File([archive.blob], archive.filename, { type: 'application/x-osu-beatmap-archive' });
      const result = await importArchive(file, { signal, isCurrent, beatmapId: archive.target.beatmapId, setId: archive.target.setId });
      if (!isCurrent()) return 'cancelled';
      this.update(result === 'loaded' ? { phase: 'loaded', archive: null } : { phase: 'ready', error: result === 'failed' ? '导入失败，可重试' : null });
      return result;
    } catch (error) {
      if (!isCurrent()) return 'cancelled';
      this.update({ phase: 'ready', error: error instanceof Error ? error.message : String(error) });
      return 'failed';
    }
  }
}
