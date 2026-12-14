import { getPlatformAdapter, type Waveform } from '../../platform/adapter';
interface Sink {
  preview(record: Waveform): Promise<void>;
  load(blob: Blob, record: Waveform): Promise<void>;
}

/** 浏览仅读峰值；显式试听才取完整音频。预览不能在播放准备完成后覆盖音源。 */
export class LazySoundAudio {
  private readonly url: string;
  private readonly sink: Sink;
  private disposed = false;
  private audioRequested = false;
  private peaks: Promise<Waveform | undefined> | null = null;
  private previewJob: Promise<void> | null = null;
  private audioJob: Promise<Waveform | null> | null = null;

  constructor(url: string, sink: Sink) {
    this.url = url;
    this.sink = sink;
  }
  private cachedPeaks(): Promise<Waveform | undefined> {
    return this.peaks ??= getPlatformAdapter().getPeaks(this.url).catch(() => undefined);
  }
  preview(): Promise<void> {
    return this.previewJob ??= this.cachedPeaks().then(async (record) => {
      if (record && !this.disposed && !this.audioRequested) await this.sink.preview(record);
    });
  }
  load(): Promise<Waveform | null> {
    if (this.audioJob) return this.audioJob;
    this.audioRequested = true;
    const job = (async () => {
      // Start both reads at the explicit play; a cache lookup must not wait for the download.
      const adapter = getPlatformAdapter();
      const [blob, cached] = await Promise.all([adapter.getAudioBlob(this.url), this.cachedPeaks()]);
      if (this.disposed) return null;
      const record = cached ?? await adapter.decodePeaks(blob);
      if (this.disposed) return null;
      if (!cached) void adapter.putPeaks(this.url, record);
      // 等待已开始的峰值绘制，确保最后一次load始终携带真正音源。
      await this.previewJob?.catch(() => {});
      if (this.disposed) return null;
      await this.sink.load(blob, record);
      return this.disposed ? null : record;
    })();
    this.audioJob = job;
    void job.catch(() => {
      if (this.audioJob === job) {
        this.audioJob = null;
        this.audioRequested = false;
      }
    });
    return job;
  }
  dispose(): void {
    this.disposed = true;
  }
}
