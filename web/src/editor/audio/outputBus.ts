// 歌曲、音效、循环和试听共用同一个输出限幅器。
// 多层相加后做逐样本 tanh 会制造谐波／互调，旧曲线还允许输出超过 1。
// 正常路径改为立体声联动前瞻增益：保留波形，只在过载时整体平滑衰减。
import {
  createStandalonePeakLimiterBus,
  defaultLimiterFactory,
  LIMITER_CURVE_POINTS,
  LIMITER_HEADROOM,
  LIMITER_KNEE,
  LIMITER_THRESHOLD,
  makeLimiterCurve,
  type LimiterBus,
  type LimiterContextLike,
  type LimiterFactory,
} from '@/lib/audio/peakLimiterBus';
import type { AudioContextLike, GainNodeLike, WaveShaperLike } from './trackPlayer';
import { registerMasterVolumeBus } from '@shared/lib/audio/masterBusVolume';
import { audioDebug } from './debugAudio';

export {
  createStandalonePeakLimiterBus,
  LIMITER_CURVE_POINTS,
  LIMITER_HEADROOM,
  LIMITER_KNEE,
  LIMITER_THRESHOLD,
  makeLimiterCurve,
  type LimiterFactory,
};

export interface MasterBus extends LimiterBus {
  readonly input: GainNodeLike;
  readonly shaper: WaveShaperLike;
}

const buses = new WeakMap<AudioContextLike, MasterBus>();
export { setMasterBusVolume } from '@shared/lib/audio/masterBusVolume';

/** 每个 context 一个总线；解码入口等待 ready，避免第一下声音走临时回退。 */
export function getMasterBus(context: AudioContextLike, factory: LimiterFactory = defaultLimiterFactory): MasterBus {
  let bus = buses.get(context);
  if (!bus) {
    bus = createStandalonePeakLimiterBus(context as unknown as LimiterContextLike, factory) as MasterBus;
    registerMasterVolumeBus(bus);
    buses.set(context, bus);
    audioDebug.masterBusCreated();
  }
  return bus;
}

/** 读当前实际路由，初始化完成或处理器失败后，画面时钟立即采用对应延迟。 */
export function getMasterBusLatencyMs(context: AudioContextLike): number {
  return getMasterBus(context).latencyMs;
}

export interface OfflineBusContextLike extends Pick<AudioContextLike, 'createGain' | 'createWaveShaper' | 'destination'> {
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): { getChannelData(channel: number): Float32Array };
  createBufferSource(): { buffer: unknown; connect(node: unknown): void; start(when?: number): void };
  startRendering(): Promise<{ getChannelData(channel: number): Float32Array }>;
}

function defaultOfflineFactory(length: number, sampleRate: number): OfflineBusContextLike | null {
  const Ctor = globalThis.OfflineAudioContext;
  return Ctor ? new Ctor(1, length, sampleRate) as unknown as OfflineBusContextLike : null;
}

/** 离线脉冲复刻生产同一条链，用于验证图内实际延迟；不增加 live bus。 */
export async function measureMasterBusLatencyMs(
  sampleRate: number,
  createOffline: (length: number, sampleRate: number) => OfflineBusContextLike | null = defaultOfflineFactory,
): Promise<number> {
  const length = Math.round(sampleRate * .25), ctx = createOffline(length, sampleRate);
  if (!ctx) return 0;
  const impulseAt = Math.round(sampleRate * .05), buffer = ctx.createBuffer(1, length, sampleRate);
  buffer.getChannelData(0)[impulseAt] = .5;
  const bus = createStandalonePeakLimiterBus(ctx as unknown as LimiterContextLike, defaultLimiterFactory);
  await bus.ready;
  const src = ctx.createBufferSource(); src.buffer = buffer; src.connect(bus.input); src.start(0);
  const out = (await ctx.startRendering()).getChannelData(0);
  let peak = 0, at = -1;
  for (let i = 0; i < out.length; i++) if (Math.abs(out[i]) > peak) { peak = Math.abs(out[i]); at = i; }
  return at > impulseAt ? (at - impulseAt) * 1000 / sampleRate : 0;
}
