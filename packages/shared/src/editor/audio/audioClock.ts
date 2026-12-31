// AudioContext 主时钟（EDITOR_MIGRATION_PLAN §I）。
// 主时钟公式：positionMs = anchorOffset + (now() − anchorNow) × rate − audioOffsetMs，
// now() 注入（生产 = audioCtx.currentTime × 1000，测试 = 假时钟）。永不累加 rAF。
// play/seek/rate 变更 = 停旧 source、新建 source 并按同一时刻起播与重锚。
// 与 core/EditorClock 同构（EditorClockLike），EditorView 里替换实例化点即可。
// 音频偏移（audioOffsetMs，2026-10-07）：beatmap 时间 = 音频位置 − offset，
// 补偿播放端输出延迟（ppy「Audio offset」语义；默认 0 = 与原行为逐位一致）。

import type { ClockListener, EditorClockLike } from '../core/editorClock';
import { audioDebug } from './debugAudio';

export const MIN_PLAYBACK_RATE = 0.25;
export const MAX_PLAYBACK_RATE = 2;
export const TRACK_FADE_TIME_CONSTANT_S = 0.002;
export const TRACK_STOP_DELAY_S = 0.01;

/** 一次性音源句柄（AudioBufferSourceNode 的最小面；stop 必须静默——不触发 onEnded）。 */
export interface AudioSourceHandle {
  /** 在音频时钟 whenMs 时刻从轨道 offsetMs 处开始播放。 */
  start(offsetMs: number, whenMs?: number): void;
  /** 立即停止（手动 stop/seek/重建用；不得触发 setOnEnded 的回调）。 */
  stop(): void;
  /** 自然播完回调（同时只有一个活动源；stop 前由时钟摘除）。 */
  setOnEnded(listener: (() => void) | null): void;
}

export interface AudioClockOptions {
  /** 主时钟时间（ms，单调）。生产 = audioCtx.currentTime × 1000。 */
  now(): number;
  /**
   * 以给定速率创建新的一次性 source（已接好 buffer 与输出）。
   * 返回 null = 无轨可播 → 时钟静默走字（等价演示时钟）。
   */
  createSource(rate: number): AudioSourceHandle | null;
  /** 轨长（ms）；0 / 非有限值 = 无轨（不 clamp、不自动暂停）。 */
  getTrackLength(): number;
  /** 自然播完（时钟已自动暂停在轨尾之后）触发；loop 策略由调用方实现。 */
  onEnded?: () => void;
}

export class AudioClock implements EditorClockLike {
  private playing = false;
  private ended = false;
  /** 锚点：anchorNow 时刻对应的音频位置（ms）。 */
  private anchorOffset = 0;
  private anchorNow = 0;
  private pausedAt = 0;
  private rate = 1;
  /**
   * 音频偏移（ms）：beatmap 时间 = 音频位置 − offset。>0 = 网格/排程整体等音频
   * （补偿播放端输出延迟——Chrome shared mode 相对低延迟环境的固定延迟；
   * ppy「Audio offset」语义：不改音频数据、不改谱面数据，只平移时钟映射）。
   */
  private audioOffset = 0;
  /** 真正的 seek 代际（play/pause/setRate 不递增）；排程器据此区分 pause/resume 与跳转。 */
  private seekSerialValue = 0;
  private source: AudioSourceHandle | null = null;
  private readonly listeners = new Set<ClockListener>();
  private readonly options: AudioClockOptions;

  constructor(options: AudioClockOptions) {
    this.options = options;
    audioDebug.audioClockCreated();
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  get playbackRate(): number {
    return this.rate;
  }

  get audioOffsetMs(): number {
    return this.audioOffset;
  }

  get seekSerial(): number {
    return this.seekSerialValue;
  }

  /** 有效轨长：0 / 非有限 → 无界（无轨自由走字）。 */
  get trackLength(): number {
    const len = this.options.getTrackLength();
    return Number.isFinite(len) && len > 0 ? len : Number.POSITIVE_INFINITY;
  }

  get currentTime(): number {
    if (!this.playing) return this.clamp(this.pausedAt);
    return this.clamp(this.anchorOffset + (this.options.now() - this.anchorNow) * this.rate - this.audioOffset);
  }

  /** 设置音频偏移（ms）。播放中原位重锚（beatmap 时间连续、音源跳到新音频位置）；暂停中只改映射。 */
  setAudioOffset(ms: number): void {
    if (!Number.isFinite(ms) || ms === this.audioOffset) return;
    const pos = this.currentTime;
    this.audioOffset = ms;
    if (this.playing) {
      this.stopSource();
      this.startSource(pos + this.audioOffset);
    } else {
      this.pausedAt = pos;
    }
    this.emit();
  }

  play(): void {
    if (this.playing) return;
    if (this.ended) {
      // 结束后重播 = 从轨尾撤回到 0，视作一次 seek（排程器需回退游标补目标事件）。
      this.pausedAt = 0;
      this.ended = false;
      this.seekSerialValue++;
    }
    this.startSource(this.clamp(this.pausedAt) + this.audioOffset);
    this.playing = true;
    this.emit();
  }

  pause(): void {
    if (!this.playing) return;
    this.pausedAt = this.currentTime;
    this.stopSource();
    this.playing = false;
    this.emit();
  }

  /** 仅重建播放源，保留可闻时钟的连续段和排程器的 seek 代际。 */
  reanchorSource(): void {
    if (!this.playing) return;
    const pos = this.currentTime;
    this.stopSource();
    this.startSource(pos + this.audioOffset);
  }

  seek(time: number): void {
    this.ended = false;
    this.seekSerialValue++;
    const t = this.clamp(time);
    if (this.playing) {
      // 无缝重建：停旧 source，新 source 从目标位置启动并重锚。
      this.stopSource();
      this.startSource(t + this.audioOffset);
    } else {
      this.pausedAt = t;
    }
    this.emit();
  }

  /** 变速（clamp [0.25, 2]；音调由 source 层决定——stretch 不变调/回退变调）。播放中原位重锚。 */
  setRate(rate: number): void {
    if (!Number.isFinite(rate)) return;
    const next = Math.min(MAX_PLAYBACK_RATE, Math.max(MIN_PLAYBACK_RATE, rate));
    if (next === this.rate) return;
    audioDebug.playbackRateSet(next);
    if (this.playing) {
      const pos = this.currentTime;
      this.stopSource();
      this.rate = next;
      this.startSource(pos + this.audioOffset);
    } else {
      this.rate = next;
    }
    this.emit();
  }

  subscribe(listener: ClockListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private clamp(t: number): number {
    // beatmap 下界 = −offset（音频位置 = beatmap + offset 不可为负；0−offset 避免 −0）
    return Math.min(this.trackLength, Math.max(0 - this.audioOffset, t));
  }

  /** 从音频位置 audioPosMs 起播并重锚（beatmap 时间 = 音频位置 − audioOffset）。 */
  private startSource(audioPosMs: number): void {
    const pos = Math.max(0, audioPosMs);
    this.source = this.options.createSource(this.rate);
    const startNow = this.options.now();
    this.anchorOffset = pos;
    this.anchorNow = startNow;
    if (this.source) {
      this.source.setOnEnded(this.handleSourceEnded);
      this.source.start(pos, startNow);
      // start 期间若发生阻塞，Web Audio 对已过期的调度时间按立即起播处理。
      const afterNow = this.options.now();
      if (afterNow > startNow) this.anchorNow = afterNow;
    }
  }

  private stopSource(): void {
    if (!this.source) return;
    this.source.setOnEnded(null);
    this.source.stop();
    this.source = null;
  }

  /** 自然播完（手动 stop 不会走到这里——stop 前已摘除回调）。 */
  private readonly handleSourceEnded = (): void => {
    if (!this.playing) return;
    this.pausedAt = this.currentTime; // clamp → 轨尾
    this.ended = true;
    this.source = null;
    this.playing = false;
    this.emit();
    this.options.onEnded?.();
  };

  private emit(): void {
    for (const l of this.listeners) l();
  }
}
