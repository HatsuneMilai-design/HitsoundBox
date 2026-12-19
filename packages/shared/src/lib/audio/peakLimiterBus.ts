// 共用前瞻限幅总线（编辑器主总线与音效工坊独立上下文共同使用，零 editor/ 反向依赖）。
import { LIMITER_LATENCY_FRAMES } from './peakLimiter';
import processorUrl from './peakLimiterProcessor.ts?worker&url';

/** 不支持／未能加载 AudioWorklet 时的有界兼容链，正常播放不经过它。 */
export const LIMITER_THRESHOLD = 0.9;
export const LIMITER_KNEE = 0.05;
export const LIMITER_HEADROOM = 8;
export const LIMITER_CURVE_POINTS = 8193;

export interface LimiterGainNodeLike {
  gain: { value: number };
  connect(node: unknown): void;
  disconnect?(): void;
}

export interface LimiterWaveShaperLike {
  curve: Float32Array | null;
  oversample: string;
  connect(node: unknown): void;
}

export interface LimiterContextLike {
  sampleRate?: number;
  destination: unknown;
  createGain(): LimiterGainNodeLike;
  createWaveShaper(): LimiterWaveShaperLike;
}

export interface LimiterNodeLike {
  connect(node: unknown): void;
  disconnect(): void;
  onprocessorerror: (() => void) | null;
}

export type LimiterFactory = (context: LimiterContextLike) => Promise<LimiterNodeLike>;

export interface LimiterBus {
  readonly input: LimiterGainNodeLike;
  /** 仅兼容回退使用；保留引用供图检查。 */
  readonly shaper: LimiterWaveShaperLike;
  readonly ready: Promise<void>;
  readonly mode: 'fallback' | 'lookahead';
  readonly latencyMs: number;
}

/** 回退曲线不加过采样重建滤波，输出严格不超过 0.95。 */
export function makeLimiterCurve(): Float32Array {
  const curve = new Float32Array(LIMITER_CURVE_POINTS);
  for (let i = 0; i < curve.length; i++) {
    const x = LIMITER_HEADROOM * (-1 + 2 * i / (curve.length - 1));
    const a = Math.abs(x);
    const y = a <= LIMITER_THRESHOLD ? a : LIMITER_THRESHOLD + LIMITER_KNEE * Math.tanh((a - LIMITER_THRESHOLD) / LIMITER_KNEE);
    curve[i] = Math.sign(x) * y / LIMITER_HEADROOM;
  }
  return curve;
}

export const defaultLimiterFactory: LimiterFactory = async context => {
  const ctx = context as unknown as BaseAudioContext;
  if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') throw new Error('AudioWorklet unavailable');
  await ctx.audioWorklet.addModule(processorUrl);
  return new AudioWorkletNode(ctx, 'hitsoundbox-peak-limiter', {
    numberOfInputs: 1, numberOfOutputs: 1,
    channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers',
    outputChannelCount: [2],
  }) as unknown as LimiterNodeLike;
};

/** 独立前瞻限幅总线（工坊等独立 AudioContext 复用；不注册到编辑器全局主音量）。 */
export function createStandalonePeakLimiterBus(
  context: LimiterContextLike,
  factory: LimiterFactory = defaultLimiterFactory,
): LimiterBus {
  const input = context.createGain();
  const pre = context.createGain(); pre.gain.value = 1 / LIMITER_HEADROOM;
  const shaper = context.createWaveShaper(); shaper.curve = makeLimiterCurve(); shaper.oversample = 'none';
  const post = context.createGain(); post.gain.value = LIMITER_HEADROOM;
  input.connect(pre); pre.connect(shaper); shaper.connect(post); post.connect(context.destination);
  let mode: LimiterBus['mode'] = 'fallback';
  const ready = factory(context).then(node => {
    if (typeof input.disconnect !== 'function') {
      try { node.disconnect(); } catch { /* ignore */ }
      return;
    }
    node.connect(context.destination);
    input.disconnect();
    input.connect(node);
    mode = 'lookahead';
    node.onprocessorerror = () => {
      if (mode !== 'lookahead') return;
      mode = 'fallback';
      try { node.disconnect(); } catch { /* ignore */ }
      try { input.disconnect?.(); } catch { /* ignore */ }
      try { input.connect(pre); } catch { /* ignore */ }
    };
  }).catch(() => { /* 老浏览器／加载失败继续走有界回退，不中断原编辑流程。 */ });
  return {
    input,
    shaper,
    ready,
    get mode() { return mode; },
    get latencyMs() { return mode === 'lookahead' ? LIMITER_LATENCY_FRAMES * 1000 / (context.sampleRate ?? 48000) : 0; },
  };
}
