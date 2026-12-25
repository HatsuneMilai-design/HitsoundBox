// 歌曲播放器：decode（slice 复制防 detach，一次常驻）/ play / pause / stop / seek /
// loop / volume / rate。音频图 = 单例 AudioContext + 主 GainNode(volume) → 主总线
// limiter → destination（防爆音见 audio/outputBus.ts）；每个一次性 source 经自己的
// 包络 gain 进主 gain——停止统一淡出（爆音根因③：pause/seek/rate 重建时裸 stop
// 在非零样本处瞬断 → click/pop，实测 maxDelta=0.5）。source 生命周期由内部
// AudioClock 管理（一次性 source，play/seek/rate 重建）。
// 变速（2026-10-05 time-stretch 接入，2026-11 改为首次非 1× 按需预备）：rate==1 恒纯 BufferSource 直通
// （位精确，且不额外复制整轨 PCM 进 worklet）；首次切到 rate≠1 才创建 signalsmith-stretch worklet
// （变速不变调，见 audio/timeStretch.ts，时钟公式与 BufferSource 路径严格同构）；worklet 不可用/
// 预备中 → 回退 playbackRate 变调路径（调试行 timeStretchMode 可见当前路由）。
// 与 src/lib/audio/audioCache.ts 无关：编辑器音频不入库缓存（本期为合成/导入音频，
// Phase 9 接 .osz）。AudioContext 与 Phase 6 的 sampleCache 共用（getSharedAudioContext）。

import { AudioClock, type AudioSourceHandle } from './audioClock';
import { audioDebug } from './debugAudio';
import { getMasterBus } from './outputBus';
import { TimeStretcher, type StretchFactory, type TimeStretchState } from './timeStretch';
import { decodeAudioDataWithFallback } from '../../lib/audio/wavFallback';
import { normalizeMp3GaplessStart, parseMp3GaplessInfo } from './mp3GaplessTrim';

/** AudioBuffer 的最小面（测试用假实现注入）。 */
export interface AudioBufferLike {
  readonly duration: number;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

export interface AudioParamLike {
  value: number;
  /** 指数趋近（硬停前淡出防爆音用；生产 = AudioParam.setTargetAtTime）。 */
  setTargetAtTime(value: number, startTime: number, timeConstant: number): void;
  /**
   * 线性包络（spinnerspin 300ms 淡入 / 240ms 淡出，lazer VolumeTo；生产 = AudioParam 同名方法）。
   * 可选——旧假实现没有，调用方缺失时回退（见 sampleCache.playLoop）。
   */
  setValueAtTime?(value: number, startTime: number): void;
  linearRampToValueAtTime?(value: number, endTime: number): void;
  cancelScheduledValues?(cancelTime: number): void;
  cancelAndHoldAtTime?(cancelTime: number): void;
}

/** AudioBufferSourceNode 的最小面。 */
export interface BufferSourceLike {
  buffer: AudioBufferLike | null;
  playbackRate: AudioParamLike;
  /** 循环播放（sliderslide 循环声道用；一次性样本不设置）。 */
  loop?: boolean;
  connect(node: unknown): void;
  disconnect(): void;
  start(when: number, offset?: number): void;
  /** when 缺省 = 立即；淡出路径传 currentTime + 停止延迟。 */
  stop(when?: number): void;
  onended: (() => void) | null;
}

export interface GainNodeLike {
  gain: AudioParamLike;
  connect(node: unknown): void;
  /** 断开（stretch 包络 gain 释放用；可选——旧假实现没有）。 */
  disconnect?(): void;
}

/** WaveShaperNode 的最小面（主总线静态限幅器用）。 */
export interface WaveShaperLike {
  curve: Float32Array | null;
  oversample: string;
  connect(node: unknown): void;
}

/** AudioContext 的最小面（node 测试用假实现；生产 = getSharedAudioContext 的真实 context）。 */
export interface AudioContextLike {
  currentTime: number;
  sampleRate?: number;
  state: string;
  destination: unknown;
  /** 输出延迟（秒；可选——老浏览器/假 context 没有；resume 前 Chrome 报 0）。 */
  baseLatency?: number;
  outputLatency?: number;
  resume(): Promise<unknown>;
  createBufferSource(): BufferSourceLike;
  createGain(): GainNodeLike;
  createWaveShaper(): WaveShaperLike;
  decodeAudioData(data: ArrayBuffer): Promise<AudioBufferLike>;
  /** 创建空 buffer（可选；stretch 静音哨兵用。生产 = AudioContext.createBuffer）。 */
  createBuffer?(numberOfChannels: number, length: number, sampleRate: number): AudioBufferLike;
}

export type TrackPlayerState = 'empty' | 'loading' | 'ready' | 'error';

/** source 停止淡出时间常数（setTargetAtTime τ；约 3–5ms 可闻淡出）。 */
export const TRACK_FADE_TIME_CONSTANT_S = 0.002;
/** 淡出不裸停：stop 延迟（淡出完成后再切断）。 */
export const TRACK_STOP_DELAY_S = 0.01;

export interface TrackPlayerOptions {
  /** 注入的音频 context（测试）；缺省 = 惰性创建的单例。 */
  context?: AudioContextLike;
  /** 主时钟时间源（ms）；缺省 = context.currentTime × 1000。 */
  now?: () => number;
  /** 注入 stretch 节点工厂（测试假 worklet 图）；缺省 = signalsmith-stretch 动态加载。 */
  stretchFactory?: StretchFactory;
}

let sharedContext: AudioContextLike | null = null;

/**
 * 单例 AudioContext（惰性创建）。编辑器播放器与 Phase 6 的 sampleCache/hitsound
 * 调度共用同一 context（hitsound 排程直接用 currentTime 对齐时钟）。
 */
export function getSharedAudioContext(): AudioContextLike {
  if (!sharedContext) {
    const w = window as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const Ctor = w.AudioContext ?? w.webkitAudioContext;
    if (!Ctor) throw new Error('当前环境不支持 Web Audio API');
    sharedContext = new Ctor() as unknown as AudioContextLike;
    audioDebug.contextCreated(sharedContext.state);
  }
  audioDebug.contextState(sharedContext.state);
  return sharedContext;
}

export class TrackPlayer {
  /** 编辑器主时钟（EditorClockLike；替换 EditorView 里的演示 EditorClock）。 */
  readonly clock: AudioClock;

  private context: AudioContextLike | null;
  private gain: GainNodeLike | null = null;
  private buffer: AudioBufferLike | null = null;
  private loadToken = 0;
  private resumeToken = 0;
  private state: TrackPlayerState = 'empty';
  private loopEnabled = false;
  private loopStartMs = 0;
  private volume = 1;
  private duckMultiplier = 1;
  private readonly listeners = new Set<() => void>();
  /** 变速不变调（rate≠1 时路由；装载后异步预备，未就绪回退变调）。 */
  private stretcher: TimeStretcher | null = null;
  private stretchIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly stretchFactory: StretchFactory | undefined;
  private readonly unsubClock: () => void;

  constructor(options: TrackPlayerOptions = {}) {
    this.context = options.context ?? null;
    this.stretchFactory = options.stretchFactory;
    audioDebug.trackPlayerCreated();
    this.clock = new AudioClock({
      now: options.now ?? (() => (this.context ? this.context.currentTime * 1000 : 0)),
      createSource: (rate) => this.createSource(rate),
      getTrackLength: () => this.durationMs,
      onEnded: () => this.handleTrackEnded(),
    });
    // EditorView 通过 HeardClock.setRate 直接调 clock.setRate，不会经由 TrackPlayer.setRate；
    // 监听时钟事件确保任何入口切到非 1× 都能按需预备 TimeStretcher。
    this.unsubClock = this.clock.subscribe(() => {
      // HeardClock 也能直接暂停时钟，使上一轮播放的异步恢复失效。
      if (!this.clock.isPlaying) this.resumeToken++;
      if (this.clock.playbackRate !== 1) {
        this.clearStretchIdleTimer();
        if (this.buffer && !this.stretcher) this.prepareStretch(this.buffer);
      } else if (this.stretcher && this.stretchIdleTimer === null) {
        this.stretchIdleTimer = setTimeout(() => {
          this.stretchIdleTimer = null;
          if (this.clock.playbackRate === 1) this.disposeStretcher();
        }, 30_000);
      }
    });
  }

  get playerState(): TrackPlayerState {
    return this.state;
  }

  get durationMs(): number {
    return this.buffer ? this.buffer.duration * 1000 : 0;
  }

  get audioBuffer(): AudioBufferLike | null {
    return this.buffer;
  }

  /** Phase 6 用：sampleCache 拿同一 AudioContext 解码/播放 hitsound。 */
  get audioContext(): AudioContextLike | null {
    return this.context;
  }

  get isLooping(): boolean {
    return this.loopEnabled;
  }

  get loopStart(): number {
    return this.loopStartMs;
  }

  get volumeLevel(): number {
    return this.volume;
  }

  get playbackRate(): number {
    return this.clock.playbackRate;
  }

  /** stretch worklet 状态（调试行/探针页观测用）。 */
  get timeStretchState(): TimeStretchState {
    return this.stretcher?.getState() ?? 'idle';
  }

  /** 仅准备解码结果；异步完成前后都不替换当前音轨、播放状态或时钟。 */
  async prepareAudio(data: ArrayBuffer): Promise<AudioBufferLike> {
    const ctx = this.ensureContext();
    const mp3Info = parseMp3GaplessInfo(data);
    const [rawBuffer] = await Promise.all([
      decodeAudioDataWithFallback(ctx, data, { allowSilentEmpty: false }),
      getMasterBus(ctx).ready,
    ]);
    return normalizeMp3GaplessStart(ctx, mp3Info, rawBuffer);
  }

  /**
   * 解码并装载（ArrayBuffer）。slice(0) 复制防 detach；解码一次常驻。
   * 并发 load：后到者生效（token 守卫）。
   */
  async load(data: ArrayBuffer): Promise<void> {
    const token = ++this.loadToken;
    this.clock.pause();
    // 同步拆除旧 stretch：解码期间旧节点仍 ready，不能继续复用旧 buffer。
    this.disposeStretcher();
    this.buffer = null;
    this.setState('loading');
    const ctx = this.ensureContext();
    const mp3Info = parseMp3GaplessInfo(data);

    let buffer: AudioBufferLike;
    try {
      // slice(0) 复制防 detach；仅对非 Chromium MP3 解码起点偏差做自动对齐。
      const [rawBuffer] = await Promise.all([
        decodeAudioDataWithFallback(ctx, data, { allowSilentEmpty: false }),
        getMasterBus(ctx).ready,
      ]);
      if (token !== this.loadToken) return;
      buffer = await normalizeMp3GaplessStart(ctx, mp3Info, rawBuffer);
    } catch (err) {
      if (token === this.loadToken) this.setState('error');
      throw err;
    }
    if (token !== this.loadToken) return;
    this.buffer = buffer;
    this.clock.seek(0);
    this.setState('ready');
    if (this.clock.playbackRate !== 1 && !this.stretcher) this.prepareStretch(buffer);
  }

  /** 直接装载已解码 buffer（合成演示轨等；跳过 decode）。 */
  loadBuffer(buffer: AudioBufferLike): void {
    ++this.loadToken;
    this.clock.pause();
    // 同 load：换轨起点即释放旧 stretch，准备阶段不复用旧 buffer。
    this.disposeStretcher();
    this.ensureContext();
    this.buffer = buffer;
    this.clock.seek(0);
    this.setState('ready');
    if (this.clock.playbackRate !== 1 && !this.stretcher) this.prepareStretch(buffer);
  }

  unload(): void {
    ++this.loadToken;
    this.clock.pause();
    this.clock.seek(0);
    this.buffer = null;
    this.disposeStretcher();
    this.setState('empty');
  }

  play(): void {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
      const token = ++this.resumeToken;
      void ctx.resume().then(() => {
        if (token === this.resumeToken && this.context === ctx && this.clock.isPlaying && ctx.state === 'running') {
          this.clock.reanchorSource();
        }
      }).catch(() => {});
    }
    if (this.buffer && this.clock.playbackRate !== 1 && !this.stretcher) this.prepareStretch(this.buffer);
    this.clock.play();
  }

  pause(): void {
    this.clock.pause();
  }

  /** stop = seek 0 + pause。 */
  stop(): void {
    this.clock.pause();
    this.clock.seek(0);
  }

  seek(ms: number): void {
    this.clock.seek(ms);
  }

  setLoop(enabled: boolean, loopStartMs = 0): void {
    this.loopEnabled = enabled;
    this.loopStartMs = Math.max(0, loopStartMs);
    const duration = this.durationMs;
    if (duration > 0) this.loopStartMs = Math.min(this.loopStartMs, duration);
    this.emit();
  }

  setVolume(v: number): void {
    const next = Math.min(1, Math.max(0, v));
    // 值不变不通知（2026-10-08）：订阅方（EditorView 波形）每次通知都可能做重活。
    if (next === this.volume) return;
    this.volume = next;
    audioDebug.trackGainSet(this.volume);
    this.applyGain(0);
    this.emit();
  }

  /** 试听音效避让倍率（0–1，独立于用户音量，不动音量条与持久化）。 */
  setDuckMultiplier(multiplier: number, rampMs = 0): void {
    const next = Number.isFinite(multiplier) ? Math.min(1, Math.max(0, multiplier)) : 1;
    if (next === this.duckMultiplier) return;
    this.duckMultiplier = next;
    this.applyGain(rampMs);
  }

  private applyGain(rampMs: number): void {
    if (!this.gain) return;
    const target = this.volume * this.duckMultiplier;
    const param = this.gain.gain;
    const canRamp = rampMs > 0 && !!this.context && !!param.cancelScheduledValues && !!param.setValueAtTime && !!param.linearRampToValueAtTime;
    if (canRamp) {
      const now = this.context!.currentTime;
      const hold = (param as { cancelAndHoldAtTime?: (t: number) => void }).cancelAndHoldAtTime;
      if (typeof hold === 'function') {
        hold.call(param, now);
      } else {
        const cur = Number.isFinite(param.value) ? param.value : target;
        param.cancelScheduledValues!(now);
        param.setValueAtTime!(cur, now);
      }
      param.linearRampToValueAtTime!(target, now + rampMs / 1000);
    } else {
      if (this.context && param.cancelScheduledValues) param.cancelScheduledValues(this.context.currentTime);
      param.value = target;
    }
  }

  /** 变速（0.25–2；rate≠1 按需走 time-stretch 不变调，worklet 不可用或预备中时回退变调）。 */
  setRate(rate: number): void {
    this.clock.setRate(rate);
  }

  /**
   * 音频偏移（ms，ppy「Audio offset」语义）：beatmap 时间 = 音频位置 − offset。
   * >0 = 网格/排程整体等音频（补偿播放端输出延迟）；不改音频数据、不改谱面数据。
   */
  setAudioOffset(ms: number): void {
    this.clock.setAudioOffset(ms);
  }

  /** 装载/卸载/loop/volume 变化订阅（时钟事件走 clock.subscribe）。 */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * 卸载暂停（StrictMode 安全）：断开主 gain 节点并释放 WASM TimeStretcher，
   * 不清空订阅与已解码 buffer；若组件重挂再次播放，ensureContext() 会惰性重连。
   */
  releaseAudioNodes(): void {
    this.clock.pause();
    this.disposeStretcher();
    if (this.gain) {
      try { this.gain.disconnect?.(); } catch { /* ignore */ }
      this.gain = null;
    }
  }

  /** 组件卸载：停播 + 释放 buffer 与图节点。共享 context 不关闭（Phase 6 复用）。 */
  dispose(): void {
    ++this.loadToken;
    this.unsubClock();
    this.releaseAudioNodes();
    this.buffer = null;
    this.listeners.clear();
    audioDebug.trackPlayerDisposed();
  }

  /**
   * buffer 装载后异步预备 stretch 链（建 worklet 节点 + 喂整轨）。
   * 预备完成时正以非 1 速率播放（此前回退变调）→ 原位重建，无缝切到不变调。
   */
  private prepareStretch(buffer: AudioBufferLike): void {
    this.clearStretchIdleTimer();
    const ctx = this.ensureContext();
    const gain = this.gain;
    if (!gain) return;
    if (!this.stretcher) {
      this.stretcher = new TimeStretcher({ context: ctx, output: gain, factory: this.stretchFactory });
    }
    const token = this.loadToken;
    void this.stretcher.prepare(buffer).then((ok) => {
      if (!ok || token !== this.loadToken) return;
      if (this.clock.isPlaying && this.clock.playbackRate !== 1) {
        this.clock.reanchorSource();
      }
    });
  }

  private clearStretchIdleTimer(): void {
    if (this.stretchIdleTimer !== null) {
      clearTimeout(this.stretchIdleTimer);
      this.stretchIdleTimer = null;
    }
  }

  private disposeStretcher(): void {
    this.clearStretchIdleTimer();
    this.stretcher?.dispose();
    this.stretcher = null;
  }

  private ensureContext(): AudioContextLike {
    if (!this.context) this.context = getSharedAudioContext();
    if (!this.gain) {
      this.gain = this.context.createGain();
      this.gain.gain.value = this.volume * this.duckMultiplier;
      // 主 gain → 主总线 limiter（与 hitsound 共用，叠加总量受限防爆音）。
      this.gain.connect(getMasterBus(this.context).input);
    }
    return this.context;
  }

  private createSource(rate: number): AudioSourceHandle | null {
    if (!this.buffer) return null;
    const ctx = this.ensureContext();
    const gain = this.gain;
    if (!gain) return null;
    // 变速路由：rate≠1 优先 stretch（不变调）；未就绪/不可用 → 回退 playbackRate 变调。
    // rate==1 恒走纯 BufferSource 直通（位精确、零音频修改）。
    if (rate !== 1) {
      if (!this.stretcher) this.prepareStretch(this.buffer);
      const stretchHandle = this.stretcher?.createHandle(rate, this.durationMs) ?? null;
      if (stretchHandle) {
        audioDebug.timeStretchRoute('stretch');
        return stretchHandle;
      }
      audioDebug.timeStretchRoute('fallback');
    } else {
      audioDebug.timeStretchRoute('off');
    }
    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = rate;
    // 每源包络 gain：停止时对它淡出。主 gain 跨源复用不能淡（否则新源起始无声）。
    const env = ctx.createGain();
    src.connect(env);
    env.connect(gain);
    let cleanedUp = false;
    let cleanupTimer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      if (cleanupTimer !== null) {
        clearTimeout(cleanupTimer);
        cleanupTimer = null;
      }
      try { (src as { disconnect?: () => void }).disconnect?.(); } catch { /* 已断开 */ }
      try { (env as { disconnect?: () => void }).disconnect?.(); } catch { /* 已断开 */ }
    };
    src.onended = cleanup;
    return {
      start: (offsetMs, whenMs) => {
        const whenS = typeof whenMs === 'number' && Number.isFinite(whenMs) ? Math.max(0, whenMs / 1000) : 0;
        src.start(whenS, Math.max(0, offsetMs) / 1000);
        audioDebug.trackSourceStarted();
      },
      stop: () => {
        src.onended = cleanup;
        audioDebug.trackSourceStopped();
        // 淡出停止（防爆音）：3–5ms 指数淡出后延迟切断并断开一次性包络节点，不截断淡出尾音。
        const t = ctx.currentTime;
        env.gain.setTargetAtTime(0, t, TRACK_FADE_TIME_CONSTANT_S);
        try {
          src.stop(t + TRACK_STOP_DELAY_S);
        } catch {
          cleanup();
          return;
        }
        // 兜底定时器：防止部分环境下 onended 未触发导致节点长期挂在主总线。
        if (cleanupTimer === null) {
          cleanupTimer = setTimeout(cleanup, Math.ceil((TRACK_STOP_DELAY_S + 0.05) * 1000));
        }
      },
      setOnEnded: (fn) => {
        src.onended = fn
          ? () => {
              audioDebug.trackSourceStopped();
              cleanup();
              fn();
            }
          : cleanup;
      },
    };
  }

  /** 自然播完（时钟已自动暂停在轨尾）：loop 开 → 跳回 loopStart 续播。 */
  private handleTrackEnded(): void {
    if (!this.loopEnabled) return;
    this.clock.seek(this.loopStartMs);
    this.clock.play();
  }

  private setState(state: TrackPlayerState): void {
    this.state = state;
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}
