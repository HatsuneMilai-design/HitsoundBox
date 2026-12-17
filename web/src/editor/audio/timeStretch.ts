// 变速不变调（time-stretch）：signalsmith-stretch（WASM/AudioWorklet）封装。
// 链路：stretch node（常驻，持有整轨 buffer 副本）→ 共享包络 gain → 歌曲主 gain
// （→ 主总线限幅 → destination），与 BufferSource 路径在「包络 gain」处对齐。
//
// 时钟语义与 BufferSource 路径严格同构（AudioClock 公式零改动）：
//   node.start(when=ctx.currentTime, offset=输入位置s, rate) 把
//   「context 时刻 T 的节点输出 = 输入位置 X、以 rate 推进」写进 worklet 时间表；
//   worklet 每个渲染块按 outputTime = currentTime + 自身输出延迟 重锚输入位置
//   （节点自补偿算法延迟），故 positionMs = anchor + (ctxNow − anchorCtx) × rate
//   逐块精确成立、零漂移。seek/变速/暂停 = 重锚（同一 node 上重排 schedule，
//   STFT seek 自带短交叉淡化 = 「换档无缝」；停止仍走包络淡出 + 延迟停用，不裸停）。
//
// 自然播完检测：stretch node 没有 ended 事件 → 静音哨兵（0.25s 静音 loop 小 buffer
// 的 BufferSource，start(now) + stop(轨尾 ctx 时刻) → onended，渲染线程驱动，
// 与 BufferSource.onended 同精度），复用 AudioClock 既有 ended 语义（loop/自动暂停不动）。
//
// 路由（在 TrackPlayer.createSource）：rate==1 不走这里（纯 BufferSource 直通，
// 位精确、零音频修改）；rate≠1 且本 stretcher ready → stretch 句柄；
// worklet 不可用/加载失败/预备中 → 调用方回退 playbackRate 变调路径。
// 单测注入假 factory/假 node 图（无需 AudioWorklet 环境）。

import type { AudioSourceHandle } from './audioClock';
import { audioDebug } from './debugAudio';
import {
  TRACK_FADE_TIME_CONSTANT_S,
  TRACK_STOP_DELAY_S,
  type AudioBufferLike,
  type AudioContextLike,
  type GainNodeLike,
} from './trackPlayer';

export type TimeStretchState = 'idle' | 'preparing' | 'ready' | 'failed';
export type TimeStretchMode = 'off' | 'stretch' | 'fallback';

/** stretch worklet 节点的最小面（生产 = signalsmith-stretch 的 StretchNode；测试注入假实现）。 */
export interface StretchNodeLike {
  connect(node: unknown): void;
  disconnect(): void;
  /** start(when, offset, duration, rate)：when=输出锚点 ctx 时刻（秒），offset=输入位置（秒）。 */
  start(when: number, offset: number, duration: undefined, rate: number): unknown;
  /**
   * stop(when)：lib 1.3.2 的 schedule 只读 outputTime，传入的 when 被忽略 → 实际只做
   * 「现在停止」（输出静默）。另 stop(未来T) 会以 currentTime 为基准误删 active 段，
   * schedule({outputTime:未来T}) 又会立刻把时间表截到未来段（探针实测两种形式都全程静默）。
   * 故本封装不向库排任何未来变更：JS 侧先淡出，再由 setTimeout 到期调用 stop(ctx.currentTime)。
   */
  stop(when: number): unknown;
  /** 喂整轨 PCM（每声道一条等长 Float32Array）。 */
  addBuffers(buffers: Float32Array[]): Promise<unknown>;
  /** 丢弃全部输入 buffer（释放用）。 */
  dropBuffers(): Promise<unknown>;
}

/** 节点工厂（注入点；生产 = signalsmith-stretch 动态加载，见 defaultStretchFactory）。 */
export type StretchFactory = (context: AudioContextLike, channels: number) => Promise<StretchNodeLike>;

/**
 * 生产 factory：动态 import signalsmith-stretch（不进首包）；环境无 AudioWorklet
 * （老浏览器/node）直接失败 → 调用方回退变调路径。
 */
export const defaultStretchFactory: StretchFactory = async (context, channels) => {
  const probe = context as unknown as { audioWorklet?: unknown };
  if (typeof AudioWorkletNode === 'undefined' || !probe.audioWorklet) {
    throw new Error('当前环境不支持 AudioWorklet（变速不变调不可用，回退变调）');
  }
  const mod = await import('signalsmith-stretch');
  const create = mod.default as unknown as (ctx: unknown, options: unknown) => Promise<StretchNodeLike>;
  return create(context, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [channels],
  });
};

export interface TimeStretcherOptions {
  context: AudioContextLike;
  /** 输出汇入点（歌曲主 gain）。 */
  output: GainNodeLike;
  factory?: StretchFactory;
}

/** 哨兵静音 buffer：每 context 一条 0.25s 单声道（loop 播放，stop(轨尾) 触发 onended）。 */
const sentinelBuffers = new WeakMap<AudioContextLike, AudioBufferLike | null>();

function getSentinelBuffer(ctx: AudioContextLike): AudioBufferLike | null {
  let buf = sentinelBuffers.get(ctx);
  if (buf === undefined) {
    // createBuffer 为可选面（生产 AudioContext 必有；缺失 = 放弃哨兵，仅影响 ended 检测）。
    buf = typeof ctx.createBuffer === 'function' ? ctx.createBuffer(1, 11025, 44100) : null;
    sentinelBuffers.set(ctx, buf);
  }
  return buf;
}

function ignoreAsyncRejection(result: unknown): void {
  if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
    void Promise.resolve(result).catch(() => {});
  }
}

function releaseNode(node: StretchNodeLike | null, env: GainNodeLike | null): void {
  if (node) {
    try {
      ignoreAsyncRejection(node.stop(0));
    } catch {
      // 已停止
    }
    try {
      ignoreAsyncRejection(node.dropBuffers());
    } catch {
      // 释放失败无害
    }
    try {
      node.disconnect();
    } catch {
      // 已断开
    }
  }
  try {
    env?.disconnect?.();
  } catch {
    // 已断开
  }
}

/**
 * 一轨一个 stretch 节点（随 buffer 重备）。play/pause/seek/rate = 在同一 node 上
 * 重排 schedule；节点输出经共享包络 gain 进歌曲主 gain（与 BufferSource 路径汇合点一致）。
 */
export class TimeStretcher {
  private state: TimeStretchState = 'idle';
  private node: StretchNodeLike | null = null;
  private env: GainNodeLike | null = null;
  /** prepare 竞态守卫（同 TrackPlayer.loadToken 模式）。 */
  private token = 0;
  /** 停止淡出后的延迟停用 timer（跨句柄共享：新 start 必须清掉旧 timer）。 */
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly options: TimeStretcherOptions;

  constructor(options: TimeStretcherOptions) {
    this.options = options;
  }

  getState(): TimeStretchState {
    return this.state;
  }

  /**
   * 建节点 + 喂整轨（异步；幂等，重备先释放旧节点）。
   * resolve true = ready；false = 失败或已被更新的 prepare/dispose 取代。
   */
  async prepare(buffer: AudioBufferLike): Promise<boolean> {
    const token = ++this.token;
    this.teardown();
    this.setState('preparing');
    let node: StretchNodeLike | null = null;
    let env: GainNodeLike | null = null;
    try {
      const factory = this.options.factory ?? defaultStretchFactory;
      const channels = Math.max(1, Math.min(2, buffer.numberOfChannels || 1));
      node = await factory(this.options.context, channels);
      if (token !== this.token) {
        releaseNode(node, null);
        return false;
      }
      env = this.options.context.createGain();
      node.connect(env);
      env.connect(this.options.output);
      const data: Float32Array[] = [];
      for (let c = 0; c < channels; c++) data.push(buffer.getChannelData(c));
      await node.addBuffers(data);
      if (token !== this.token) {
        releaseNode(node, env);
        return false;
      }
      this.node = node;
      this.env = env;
      this.setState('ready');
      return true;
    } catch (err) {
      releaseNode(node, env);
      if (token === this.token) {
        this.setState('failed');
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[TimeStretcher] 变速不变调初始化失败，已回退变调播放:', err);
        }
      }
      return false;
    }
  }

  /**
   * ready 时创建一次性播放句柄（AudioClock 语义 start/stop/setOnEnded）；
   * 未 ready → null（调用方回退 playbackRate 变调路径）。
   * 句柄捕获当前 node/env：时钟保证同一时刻至多一个活跃句柄（stop 先于新 start）。
   */
  createHandle(rate: number, durationMs: number): AudioSourceHandle | null {
    const node = this.node;
    const env = this.env;
    if (this.state !== 'ready' || !node || !env) return null;
    const ctx = this.options.context;
    const output = this.options.output;
    let sentinel: ReturnType<AudioContextLike['createBufferSource']> | null = null;
    let ended: (() => void) | null = null;
    return {
      start: (offsetMs, whenMs) => {
        const t = typeof whenMs === 'number' && Number.isFinite(whenMs)
          ? Math.max(ctx.currentTime, whenMs / 1000) : ctx.currentTime;
        const offsetS = Math.max(0, offsetMs) / 1000;
        // 新播放取消上一次 stop 的延迟停用（seek/变速/快速 pause→play 复用同一 node）。
        this.clearStopTimer();
        // 时间表锚点：context 时刻 t 的节点输出 = 输入 offsetS，以 rate 推进。
        // （worklet 每渲染块按同一公式重锚输入位置 → 与主时钟逐块对齐。）
        try {
          ignoreAsyncRejection(node.start(t, offsetS, undefined, rate));
        } catch {
          // 节点已释放
        }
        // 包络 gain 拉回 1（上次停止的淡出可能未走完；短淡入防爆音）。
        env.gain.setTargetAtTime(1, t, TRACK_FADE_TIME_CONSTANT_S);
        // 轨尾检测 = 静音哨兵（stop(轨尾时刻) → onended，渲染线程驱动、与
        // BufferSource.onended 同精度）；节点侧停用挂在哨兵回调上（lib 排未来变更
        // 有 bug，见接口注释——不预排，全部即时调度）。
        const remainingS = (durationMs - Math.max(0, offsetMs)) / 1000 / rate;
        if (Number.isFinite(remainingS)) {
          const sentinelBuffer = getSentinelBuffer(ctx);
          if (sentinelBuffer) {
            const s = ctx.createBufferSource();
            s.buffer = sentinelBuffer;
            s.loop = true;
            s.connect(output); // 静音混流，保证渲染线程拉动
            s.onended = () => {
              // 自然播完：取消可能待执行的停止 timer，节点即时停用（CPU 卫生；loop 续播会随后重新 start）。
              this.clearStopTimer();
              try {
                ignoreAsyncRejection(node.stop(ctx.currentTime));
              } catch {
                // 已停止
              }
              audioDebug.trackSourceStopped();
              ended?.();
            };
            s.start(t);
            try {
              s.stop(t + Math.max(0, remainingS));
            } catch {
              // 已停止
            }
            sentinel = s;
          }
        }
        audioDebug.trackSourceStarted();
      },
      stop: () => {
        if (sentinel) {
          sentinel.onended = null;
          try {
            sentinel.stop();
          } catch {
            // 已停止
          }
          sentinel = null;
        }
        // 与 BufferSource 路径同链：包络指数淡出（τ≈2ms）+ JS 侧延迟停用（不裸停防爆音）。
        // 库的 stop(when) 忽略 when（实际立即停），未来停止只能由这里用 timer 保证。
        const t = ctx.currentTime;
        env.gain.setTargetAtTime(0, t, TRACK_FADE_TIME_CONSTANT_S);
        this.scheduleStop(node);
        audioDebug.trackSourceStopped();
      },
      setOnEnded: (fn) => {
        ended = fn;
      },
    };
  }

  /** 释放节点（unload/dispose/重备前）。 */
  dispose(): void {
    ++this.token;
    this.teardown();
    this.setState('idle');
  }

  private teardown(): void {
    this.clearStopTimer();
    const node = this.node;
    const env = this.env;
    this.node = null;
    this.env = null;
    releaseNode(node, env);
  }

  /** 延迟停用（库只支持即时 stop）：到期时以当时 ctx 时刻调用，重复 stop 只保留一个 timer。 */
  private scheduleStop(node: StretchNodeLike): void {
    this.clearStopTimer();
    const ctx = this.options.context;
    this.stopTimer = setTimeout(() => {
      this.stopTimer = null;
      try {
        ignoreAsyncRejection(node.stop(ctx.currentTime));
      } catch {
        // 已停止
      }
    }, TRACK_STOP_DELAY_S * 1000);
  }

  private clearStopTimer(): void {
    if (this.stopTimer === null) return;
    clearTimeout(this.stopTimer);
    this.stopTimer = null;
  }

  private setState(state: TimeStretchState): void {
    this.state = state;
    audioDebug.timeStretchStateSet(state);
  }
}
