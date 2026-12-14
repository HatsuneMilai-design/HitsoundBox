// 插值时钟（2026-10-08，修「播放时时间轴定位线 / 细分线有残影」）：画面层专用，平滑音频时钟的阶梯跳动。
//
// 根因：AudioContext.currentTime 按音频回调成块更新（Chrome / Windows 实测每跳 10.67ms = 512 采样），画面每帧
// （16.67ms）读到的推进忽大忽小（实测 6.7–21.6ms）→ 时间轴内容一顿一顿，竖线（播放头 / 细分线）出现残影。
// ppy 同一问题同一解法：osu-framework InterpolatingFramedClock（lazer FramedBeatmapClock 注释：「on windows
// there's generally only 5-10ms reporting intervals」），本类逐条对照其语义：
// - 播放中按高精度计时器连续推进（墙钟 × rate），再以 DriftRecoveryHalfLife（50ms）连续阻尼拉向源时钟；
// - 与源偏差 > AllowableErrorMilliseconds（1000/60×2 ≈ 33.3ms，× rate）→ 直接对齐源（停止插值）；
// - 读数不倒退（对齐时除外）；源未播放 → 读数 ≡ 源；源时钟事件（seek / play / pause / 变速）→ 立即对齐。
// 层级同 lazer（音频轨 → 插值 → 偏移）：本类包原始 AudioClock，可闻时钟（heardClock.ts）建在它之上；
// 音效 / 循环声道排程仍直接读原始 AudioClock（与音乐采样级对齐，不受插值影响）。

import type { ClockListener } from '../core/editorClock';
import type { HeardClockSource } from './heardClock';

/** osu-framework InterpolatingFramedClock.AllowableErrorMilliseconds（两帧 @60fps）。 */
export const ALLOWABLE_ERROR_MS = (1000 / 60) * 2;
/** osu-framework InterpolatingFramedClock.DriftRecoveryHalfLife（ms）。 */
export const DRIFT_RECOVERY_HALF_LIFE_MS = 50;

export class InterpolatingClock implements HeardClockSource {
  private readonly source: HeardClockSource;
  private readonly now: () => number;
  private interpolating = false;
  /** 上次读数。 */
  private current = 0;
  /** 上次读数时的墙钟（ms）。 */
  private lastReal = 0;

  constructor(source: HeardClockSource, now: () => number = () => performance.now()) {
    this.source = source;
    this.now = now;
    this.current = source.currentTime;
    this.lastReal = now();
    // 构造时订阅：先于所有消费方注册，事件到达时插值状态已复位（消费方读到的就是源的准确值）。
    source.subscribe(this.onSourceEvent);
  }

  get isPlaying(): boolean {
    return this.source.isPlaying;
  }

  get playbackRate(): number {
    return this.source.playbackRate;
  }

  get currentTime(): number {
    const src = this.source.currentTime;
    const real = this.now();
    if (!this.source.isPlaying) {
      this.interpolating = false;
      this.current = src;
      this.lastReal = real;
      return src;
    }
    const elapsed = Math.max(0, real - this.lastReal);
    this.lastReal = real;
    const last = this.current;
    const rate = this.source.playbackRate;
    let t = src;
    if (this.interpolating) {
      // 连续推进 + DampContinuously(current, target, halfLife, elapsed) 拉向源。
      const advanced = last + elapsed * rate;
      t = src + (advanced - src) * Math.pow(2, -elapsed / DRIFT_RECOVERY_HALF_LIFE_MS);
      if (Math.abs(src - t) > ALLOWABLE_ERROR_MS * Math.max(Math.abs(rate), 0.0001)) {
        // 偏差过大（源大跳变）→ 直接对齐源。
        this.interpolating = false;
        this.current = src;
        return src;
      }
      t = Math.max(last, t); // 不倒退
    } else {
      this.interpolating = true;
    }
    this.current = t;
    return t;
  }

  play(): void {
    this.source.play();
  }

  pause(): void {
    this.source.pause();
  }

  seek(time: number): void {
    this.source.seek(time);
  }

  setRate(rate: number): void {
    this.source.setRate(rate);
  }

  subscribe(listener: ClockListener): () => void {
    return this.source.subscribe(listener);
  }

  private readonly onSourceEvent = (): void => {
    this.interpolating = false;
    this.current = this.source.currentTime;
    this.lastReal = this.now();
  };
}
