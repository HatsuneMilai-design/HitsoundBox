// 可闻时钟（2026-10-08，修「网页里物件比音频快几十 ms」）：画面层（游玩区 / 时间轴 / 整曲预览 / 时间显示 /
// 编辑交互）跟随「耳朵此刻听到的位置」；音频与音效排程仍走原始时钟（二者同一条 Web Audio 输出通道、
// 延迟相同，天然对齐，不受本时钟影响）。
//
// 根因：原始时钟由 ctx.currentTime（渲染头）推导，人耳听到的要晚一个输出延迟——浏览器输出管线
// baseLatency + outputLatency（本机 Chrome 实测 ~60ms，蓝牙耳机可达 150ms+）+ 主总线 4× 过采样
// WaveShaper 的图内延迟（~4ms）。画面直接读渲染头 → 物件整体领先听到的音乐。
// ppy 侧同类机制：FramedBeatmapClock 的平台偏移（Windows +15ms，「newer BASS versions don't match
// stable」经验值）+ Universal offset / Offset Wizard（「Each player's optimal universal offset value
// differs due to variations in their systems」，按设备手动校准）。桌面 BASS 延迟只有几 ms 且不可查询；
// 浏览器能实时上报 / 实测，故这里自动测、实时跟随（换输出设备立即生效），不需要手动校准。
//
// 规则（仅播放中生效；暂停中 ≡ 原始时钟，编辑位置精确）：
// - 起播 / seek：已送进声卡的是旧内容或静音 → 画面先停在起点，约一个延迟后声音出来再跟随（不回跳）。
// - 变速：声卡里还有一个延迟长度的旧速率内容 → 画面先按旧速率走完这段，再按新速率跟随（连续）。
// - 稳态：画面 = 原始时钟 − 延迟 × rate（延迟是墙钟量，换算成谱面毫秒要乘播放速率）。
// - 暂停：停在当时看到 / 听到的位置（原始时钟回拨到可闻位置，不前跳；暂停前已送进声卡的
//   ~一个延迟长度的音频会在续播时重放一次）。

import type { ClockListener, EditorClockLike } from '../core/editorClock';

/** 可闻时钟包装的原始时钟（AudioClock 满足）。 */
export interface HeardClockSource extends EditorClockLike {
  readonly playbackRate: number;
  setRate(rate: number): void;
}

/** 平滑跳转时长（ms；lazer EditorClock transform_time）。 */
export const SMOOTH_SEEK_MS = 300;
/** 超过此距离直接跳（ms；lazer smooth_seek_max_proximity）。 */
export const SMOOTH_SEEK_MAX_PROXIMITY_MS = 5000;
/** 动画结束后继续报告「动画中」的宽限（ms）：让跟随画面的时间轴最后一帧对齐到精确目标。 */
const SMOOTH_SEEK_FOLLOW_GRACE_MS = 64;

function outQuint(t: number): number {
  return 1 - Math.pow(1 - t, 5);
}

/** 最近一次时钟事件时的状态（之后的画面位置由原始时钟进度推算）。 */
interface Segment {
  /** 事件时的原始时钟位置。 */
  raw: number;
  /** 事件时的画面位置。 */
  visual: number;
  /** 事件后声卡里仍在出声的内容的速率（起播 / seek = 0：静音或旧内容，画面停住；变速 = 旧速率）。 */
  holdRate: number;
}

export class HeardClock implements EditorClockLike {
  private readonly source: HeardClockSource;
  private readonly latencyMs: () => number;
  private segment: Segment | null = null;
  /** setRate 期间暂存的连续性状态（源时钟事件回调里取用）。 */
  private pendingSegment: Omit<Segment, 'raw'> | null = null;
  private readonly now: () => number;
  /** 平滑跳转动画：原始时钟已定位，画面相对可闻位置的偏移逐渐归零。 */
  private seekAnim: { from: number; to: number; start: number } | null = null;
  /** 平滑 seek / 变速的源事件不取消正在进行的画面过渡。 */
  private preserveSeekAnimation = false;
  private smoothSeekSerial = 0;

  constructor(source: HeardClockSource, latencyMs: () => number, now: () => number = () => performance.now()) {
    this.source = source;
    this.latencyMs = latencyMs;
    this.now = now;
    // 构造时订阅：先于所有消费方注册，事件到达时状态已更新。
    source.subscribe(this.onSourceEvent);
  }

  get isPlaying(): boolean {
    return this.source.isPlaying;
  }

  get playbackRate(): number {
    return this.source.playbackRate;
  }

  /**
   * 跳转目标时间：暂停时为动画终点；播放时为持续推进的可闻位置。
   * 连续滚轮按它累加，快速连滚不会因动画中间值而少走。
   */
  get targetTime(): number {
    return this.seekAnim && !this.source.isPlaying ? this.seekAnim.to : this.accurateTime;
  }

  /** 平滑跳转动画进行中（含结束后的短暂跟随宽限；时间轴据此逐帧跟随画面时钟）。 */
  get seekAnimating(): boolean {
    if (!this.seekAnim) return false;
    if (this.now() - this.seekAnim.start < SMOOTH_SEEK_MS + SMOOTH_SEEK_FOLLOW_GRACE_MS) return true;
    this.seekAnim = null;
    return false;
  }

  /** 平滑跳转请求计数（每次 seekSmoothly +1）：时间轴据此在动画期间一帧都没有时补一帧落到目标（followClock）。 */
  get seekSerial(): number {
    return this.smoothSeekSerial;
  }

  get currentTime(): number {
    const accurate = this.accurateTime;
    if (this.seekAnim) {
      const p = (this.now() - this.seekAnim.start) / SMOOTH_SEEK_MS;
      if (p < 1) return accurate + (this.seekAnim.from - this.seekAnim.to) * (1 - outQuint(Math.max(0, p)));
    }
    return accurate;
  }

  /** 不含跳转动画的可闻位置；播放中的跳转目标继续随它推进。 */
  private get accurateTime(): number {
    const raw = this.source.currentTime;
    if (!this.source.isPlaying || !this.segment) return raw;
    const rate = this.source.playbackRate;
    const lagWall = Math.max(0, this.latencyMs());
    const s = this.segment;
    // 事件后经过的墙钟时间（由原始时钟进度反推）。
    const wall = rate > 0 ? (raw - s.raw) / rate : 0;
    if (wall < lagWall) return s.visual + wall * s.holdRate;
    return raw - lagWall * rate;
  }

  play(): void {
    this.source.play();
  }

  /** 暂停在当前画面位置，包含前后两个方向的跳转动画。 */
  pause(): void {
    if (!this.source.isPlaying) {
      this.source.pause();
      return;
    }
    const visual = this.currentTime;
    this.source.pause();
    if (visual !== this.source.currentTime) this.source.seek(visual);
  }

  seek(time: number): void {
    this.source.seek(time);
  }

  /**
   * 原始时钟立即定位，播放状态不变；画面以 300ms OutQuint 消除新旧位置差。
   * 播放中的目标按原速率和可闻延迟继续推进；连续滚轮从当前画面重新过渡。超过 5000ms 直接跳。
   */
  seekSmoothly(time: number): void {
    this.smoothSeekSerial++;
    const from = this.currentTime;
    if (Math.abs(time - from) > SMOOTH_SEEK_MAX_PROXIMITY_MS) {
      this.seek(time);
      return;
    }
    this.preserveSeekAnimation = true;
    try {
      this.source.seek(time);
    } finally {
      this.preserveSeekAnimation = false;
    }
    this.seekAnim = { from, to: this.accurateTime, start: this.now() };
  }

  /** 变速（画面连续：先按旧速率走完声卡里的旧内容）。 */
  setRate(rate: number): void {
    if (this.source.isPlaying) {
      this.pendingSegment = { visual: this.accurateTime, holdRate: this.source.playbackRate };
    }
    this.preserveSeekAnimation = true;
    try {
      this.source.setRate(rate);
    } finally {
      this.pendingSegment = null;
      this.preserveSeekAnimation = false;
    }
  }

  subscribe(listener: ClockListener): () => void {
    return this.source.subscribe(listener);
  }

  private readonly onSourceEvent = (): void => {
    // 普通 seek / 播放 / 暂停等结束过渡；平滑跳转和变速保留画面的连续性。
    if (!this.preserveSeekAnimation) this.seekAnim = null;
    if (!this.source.isPlaying) {
      this.segment = null;
      return;
    }
    const raw = this.source.currentTime;
    this.segment = this.pendingSegment ? { raw, ...this.pendingSegment } : { raw, visual: raw, holdRate: 0 };
  };
}

// ---------------------------------------------------------------------------
// 输出延迟测量
// ---------------------------------------------------------------------------

/** OutputLatencyTracker 需要的 AudioContext 最小面。 */
export interface OutputTimingContext {
  currentTime: number;
  sampleRate?: number;
  baseLatency?: number;
  outputLatency?: number;
  getOutputTimestamp?: () => { contextTime?: number; performanceTime?: number };
}

export interface OutputLatencyTrackerOptions {
  /** 已知图的实时延迟（主总线切换时立即生效）。 */
  graphLatencyMs?: () => number;
  /** performance.now()（测试注入）。 */
  now?: () => number;
  /** 图内延迟测量（主总线等；按采样率异步测一次）。缺省 = 0。 */
  measureGraphLatencyMs?: (sampleRate: number) => Promise<number>;
}

/** 实测采样间隔（ms）：getOutputTimestamp 按音频回调粒度更新，没必要每帧取。 */
const SAMPLE_INTERVAL_MS = 50;
/** 实测值 EMA 系数（20Hz 采样 → 时间常数 ~0.5s，滤掉单次 ±几 ms 的抖动）。 */
const EMA_ALPHA = 0.1;
/** 合理的可闻滞后上限（ms）；超出视为测量异常。 */
const MAX_PLAUSIBLE_LAG_MS = 1000;
const SPIKE_THRESHOLD_MS = 40;
const SPIKE_CONFIRM_COUNT = 3;
// 秒转毫秒的浮点误差不应把刚好落在阈值上的采样判为越界。
const TIMING_EPSILON_MS = 1e-6;

/**
 * 输出延迟（ms，墙钟）：getOutputTimestamp 实测「渲染头 − 正在出声的 context 时间」（EMA 平滑）优先；
 * 不可用 / 未就绪 / 不合理 → 浏览器上报 baseLatency + outputLatency；再加图内延迟（主总线）。
 */
export class OutputLatencyTracker {
  private readonly getContext: () => OutputTimingContext | null;
  private readonly now: () => number;
  private readonly measureGraphLatencyMs?: (sampleRate: number) => Promise<number>;
  private readonly graphLatencyMs?: () => number;
  private ema: number | null = null;
  private readonly spikes: number[] = [];
  private previousDeviation = false;
  private lastContext: OutputTimingContext | null = null;
  private lastSampleAt = Number.NEGATIVE_INFINITY;
  private graphMs = 0;
  private graphRequested = false;

  constructor(getContext: () => OutputTimingContext | null, options: OutputLatencyTrackerOptions = {}) {
    this.getContext = getContext;
    this.now = options.now ?? (() => performance.now());
    this.measureGraphLatencyMs = options.measureGraphLatencyMs;
    this.graphLatencyMs = options.graphLatencyMs;
  }

  /** 当前输出延迟估计（ms）；按需节流采样。 */
  read(): number {
    const ctx = this.getContext();
    if (ctx !== this.lastContext) {
      this.lastContext = ctx;
      this.resetSamples();
      this.lastSampleAt = Number.NEGATIVE_INFINITY;
      this.graphMs = 0;
      this.graphRequested = false;
    }
    if (!ctx) return 0;
    this.requestGraphLatency(ctx);
    const t = this.now();
    if (t - this.lastSampleAt >= SAMPLE_INTERVAL_MS) {
      this.lastSampleAt = t;
      this.sample(ctx, t);
    }
    return (this.ema ?? reportedLatencyMs(ctx)) + (this.graphLatencyMs?.() ?? this.graphMs);
  }

  private resetSamples(): void {
    this.ema = null;
    this.spikes.length = 0;
    this.previousDeviation = false;
  }

  private sample(ctx: OutputTimingContext, nowMs: number): void {
    const ts = ctx.getOutputTimestamp?.();
    const contextTime = ts?.contextTime ?? 0;
    const performanceTime = ts?.performanceTime ?? 0;
    if (!(contextTime > 0) || !(performanceTime > 0)) {
      this.resetSamples();
      return;
    }
    const heardContextTime = contextTime + (nowMs - performanceTime) / 1000;
    const lag = (ctx.currentTime - heardContextTime) * 1000;
    if (!Number.isFinite(lag) || lag <= 0 || lag > MAX_PLAUSIBLE_LAG_MS) {
      this.resetSamples();
      return;
    }
    const reported = reportedLatencyMs(ctx);
    if (reported > 0 && Math.abs(lag - reported) > Math.max(120, reported * 1.5) + TIMING_EPSILON_MS) {
      // 首次偏离保留已有估计；连续两次失真则改用浏览器上报值。
      this.spikes.length = 0;
      if (this.previousDeviation) this.ema = null;
      this.previousDeviation = true;
      return;
    }
    this.previousDeviation = false;

    const threshold = SPIKE_THRESHOLD_MS + TIMING_EPSILON_MS;
    if (this.ema !== null && Math.abs(lag - this.ema) > threshold) {
      // 只保留与新样本两两相差不超过阈值的连续后缀。反向尖峰必然相差超过两倍阈值。
      while (this.spikes.some(value => Math.abs(value - lag) > threshold)) this.spikes.shift();
      this.spikes.push(lag);
      if (this.spikes.length < SPIKE_CONFIRM_COUNT) return;
      this.ema = this.spikes.reduce((sum, value) => sum + value, 0) / SPIKE_CONFIRM_COUNT;
      this.spikes.length = 0;
      return;
    }
    this.spikes.length = 0;
    this.ema = this.ema === null ? lag : this.ema + EMA_ALPHA * (lag - this.ema);
  }

  private requestGraphLatency(ctx: OutputTimingContext): void {
    if (this.graphRequested || !this.measureGraphLatencyMs) return;
    this.graphRequested = true;
    void this.measureGraphLatencyMs(ctx.sampleRate ?? 48000)
      .then((ms) => {
        if (this.lastContext === ctx && Number.isFinite(ms) && ms > 0 && ms < 100) this.graphMs = ms;
      })
      .catch(() => {});
  }
}

/** 浏览器上报的输出延迟（base + output，秒 → 毫秒；缺失 / 非法 / 负值按 0）。 */
function reportedLatencyMs(ctx: OutputTimingContext): number {
  const valid = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  return (valid(ctx.baseLatency) + valid(ctx.outputLatency)) * 1000;
}
