// 波形：全曲一次性 1ms 桶 min/max peaks（Float32），Timeline 主波形按视口聚合。
// 生产环境把分块峰值计算移入 Web Worker（主线程仅复制声道数组并 Transfer，零卡顿）；
// 无 Worker 环境（Node 单测 / 异常回退）自动走同步计算。

import type { WaveformSource } from '../timeline/lanes';
import type { AudioBufferLike } from './trackPlayer';
import { computeWaveformPeaksFromChannels, type WaveformPeaks } from './waveformPeaks';
import type { WaveformWorkerResponse } from './waveform.worker';

export type { WaveformPeaks } from './waveformPeaks';

/** 全曲 1ms 桶 min/max（跨声道合并）。尾桶无样本 → 0。 */
export function computeWaveformPeaks(buffer: AudioBufferLike): WaveformPeaks {
  const channels: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
  return computeWaveformPeaksFromChannels(channels, buffer.sampleRate, buffer.duration * 1000);
}

/** 编辑器波形源：数据未就绪（未解码/Worker 计算中）时 peaks() 返回 null（Timeline 画占位背景）。 */
export class EditorWaveform implements WaveformSource {
  private data: WaveformPeaks | null = null;
  /**
   * 音频整体前移量（ms，与 AudioClock.audioOffsetMs 同步）：beatmap 时间 t 听到的 =
   * 文件位置 t+offset，故列 j 取文件桶 j+offset——波形随音频前移，网格/物件层不动。
   */
  private offsetMs = 0;
  /** setBuffer 记住的音频（同一 buffer 不重算）。 */
  private buffer: AudioBufferLike | null = null;
  private _revision = 0;
  private jobSerial = 0;
  private worker: Worker | null = null;

  /** 数据 / 偏移变化计数（时间轴空闲跳帧签名用）。 */
  get revision(): number {
    return this._revision;
  }

  private cancelWorker(): void {
    if (!this.worker) return;
    this.worker.terminate();
    this.worker = null;
  }

  setPeaks(data: WaveformPeaks | null): void {
    this.jobSerial++;
    this.cancelWorker();
    this.data = data;
    this.buffer = null;
    this._revision++;
  }

  /**
   * 设音频并算 peaks：同一个 buffer 再传入直接返回（无论就绪或计算中）。
   * 浏览器端放入 Worker 计算（只传声道拷贝，不 detach 正在播放的 AudioBuffer）。
   */
  setBuffer(buffer: AudioBufferLike | null): void {
    if (
      buffer === this.buffer &&
      ((buffer === null && this.data === null) || this.data !== null || this.worker !== null)
    ) {
      return;
    }
    const serial = ++this.jobSerial;
    this.cancelWorker();
    this.buffer = buffer;
    if (!buffer) {
      this.data = null;
      this._revision++;
      return;
    }
    if (typeof Worker === 'undefined') {
      this.data = computeWaveformPeaks(buffer);
      this._revision++;
      return;
    }
    this.data = null;
    this._revision++;
    try {
      const channels: Float32Array[] = [];
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        channels.push(new Float32Array(buffer.getChannelData(c)));
      }
      const rawDurationMs = buffer.duration * 1000;
      const durationMs = Number.isFinite(rawDurationMs) && rawDurationMs > 0 ? rawDurationMs : 0;
      const worker = new Worker(new URL('./waveform.worker.ts', import.meta.url), { type: 'module' });
      this.worker = worker;
      worker.onmessage = ({ data }: MessageEvent<WaveformWorkerResponse>) => {
        if (this.worker === worker) this.worker = null;
        worker.terminate();
        if (serial !== this.jobSerial || !data) return;
        this.data = { min: data.min, max: data.max, durationMs: data.durationMs };
        this._revision++;
      };
      worker.onerror = () => {
        if (this.worker === worker) this.worker = null;
        worker.terminate();
        if (serial !== this.jobSerial) return;
        this.data = computeWaveformPeaks(buffer);
        this._revision++;
      };
      const transfer = channels.map((c) => c.buffer as ArrayBuffer);
      worker.postMessage({ id: serial, channels, sampleRate: buffer.sampleRate, durationMs }, transfer);
    } catch {
      this.cancelWorker();
      if (serial === this.jobSerial) {
        this.data = computeWaveformPeaks(buffer);
        this._revision++;
      }
    }
  }

  dispose(): void {
    this.jobSerial++;
    this.cancelWorker();
    this.buffer = null;
    this.data = null;
  }

  /** 当前 peaks 数据（测试 / 调试用）。 */
  get peaksData(): WaveformPeaks | null {
    return this.data;
  }

  /** 音频偏移（ms；非法值回退 0 = 恒等映射）。不随 setPeaks 重置。 */
  setOffsetMs(ms: number): void {
    this.offsetMs = Number.isFinite(ms) ? ms : 0;
    this._revision++;
  }

  get audioOffsetMs(): number {
    return this.offsetMs;
  }

  get ready(): boolean {
    return this.data !== null;
  }

  get durationMs(): number {
    return this.data?.durationMs ?? 0;
  }

  /**
   * 把 [t0,t1] 聚合为 count 列：每列取与其时间窗重叠的全部 1ms 桶的 min/max。
   * 窗口越出曲目的列 = 0。返回有符号值（−1..1；Timeline 以中线上下绘制）。
   * 音频偏移：列 j 实际取文件窗 [a+offset, b+offset)（波形随音频前移）。
   */
  peaks(t0: number, t1: number, count: number): { min: number[]; max: number[] } | null {
    const data = this.data;
    if (!data || count <= 0 || !(t1 > t0)) return null;

    const min: number[] = new Array(count);
    const max: number[] = new Array(count);
    const dt = (t1 - t0) / count;
    const n = data.min.length;
    const off = this.offsetMs;

    for (let j = 0; j < count; j++) {
      const a = t0 + j * dt + off;
      const b = a + dt;
      // 与 [a,b) 重叠的桶区间 [i0,i1)：桶 k 覆盖 [k,k+1)，重叠 ⟺ k < b 且 k+1 > a。
      const i0 = Math.max(0, Math.min(n, Math.floor(a)));
      const i1 = Math.max(0, Math.min(n, Math.ceil(b)));
      if (i1 <= i0) {
        min[j] = 0;
        max[j] = 0;
        continue;
      }
      let lo = Number.POSITIVE_INFINITY;
      let hi = Number.NEGATIVE_INFINITY;
      for (let i = i0; i < i1; i++) {
        if (data.min[i] < lo) lo = data.min[i];
        if (data.max[i] > hi) hi = data.max[i];
      }
      min[j] = lo;
      max[j] = hi;
    }
    return { min, max };
  }
}
