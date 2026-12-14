// 共用总线、异步 AudioWorklet 路由、故障回退及实际图延迟。
import { describe, expect, it, vi } from 'vitest';
import {
  getMasterBus,
  getMasterBusLatencyMs,
  setMasterBusVolume,
  LIMITER_CURVE_POINTS,
  LIMITER_HEADROOM,
  makeLimiterCurve,
  measureMasterBusLatencyMs,
  type LimiterFactory,
} from '@/editor/audio/outputBus';
import { LIMITER_LATENCY_FRAMES } from '@/editor/audio/peakLimiter';
import type {
  AudioBufferLike,
  AudioContextLike,
  AudioParamLike,
  BufferSourceLike,
  GainNodeLike,
  WaveShaperLike,
} from '@/editor/audio/trackPlayer';

class FakeParam implements AudioParamLike {
  value = 1;
  setTargetAtTime(): void {}
}

class FakeSource implements BufferSourceLike {
  buffer: AudioBufferLike | null = null;
  playbackRate = new FakeParam();
  onended: (() => void) | null = null;
  connect(): void {}
  disconnect(): void {}
  start(): void {}
  stop(): void {}
}

class FakeGain implements GainNodeLike {
  gain = new FakeParam();
  readonly connections = new Set<unknown>();
  disconnectCalls = 0;
  connect(node: unknown): void { this.connections.add(node); }
  disconnect(): void { this.disconnectCalls++; this.connections.clear(); }
}

class FakeShaper implements WaveShaperLike {
  curve: Float32Array | null = null;
  oversample = 'none';
  connectedTo: unknown = null;
  connect(node: unknown): void { this.connectedTo = node; }
}

class FakeLimiter {
  readonly connections = new Set<unknown>();
  onprocessorerror: (() => void) | null = null;
  disconnectCalls = 0;
  connect(node: unknown): void { this.connections.add(node); }
  disconnect(): void { this.disconnectCalls++; this.connections.clear(); }
}

class FakeContext implements AudioContextLike {
  currentTime = 10;
  state = 'running';
  sampleRate = 48000;
  readonly destination = { kind: 'dest' };
  readonly gains: FakeGain[] = [];
  readonly shapers: FakeShaper[] = [];
  resume(): Promise<unknown> { return Promise.resolve(); }
  createBufferSource(): FakeSource { return new FakeSource(); }
  createGain(): FakeGain {
    const gain = new FakeGain(); this.gains.push(gain); return gain;
  }
  createWaveShaper(): FakeShaper {
    const shaper = new FakeShaper(); this.shapers.push(shaper); return shaper;
  }
  decodeAudioData(): Promise<AudioBufferLike> { throw new Error('not used'); }
}

function pendingLimiter() {
  let resolve!: (node: FakeLimiter) => void;
  const promise = new Promise<FakeLimiter>(done => { resolve = done; });
  const factory = vi.fn<LimiterFactory>(() => promise);
  return { factory, resolve };
}

/** WaveShaper 的采样及线性插值，含 pre/post 还原。 */
function curveResponse(curve: Float32Array, x: number): number {
  const normalized = Math.max(-1, Math.min(1, x / LIMITER_HEADROOM));
  const index = (normalized + 1) / 2 * (curve.length - 1);
  const i = Math.floor(index), next = Math.min(i + 1, curve.length - 1);
  return (curve[i] + (curve[next] - curve[i]) * (index - i)) * LIMITER_HEADROOM;
}

describe('不支持 AudioWorklet 时的有界回退曲线', () => {
  const curve = makeLimiterCurve();

  it('奇对称、单调、有限，0 点为零', () => {
    expect(curve).toHaveLength(LIMITER_CURVE_POINTS);
    expect(curve[(curve.length - 1) / 2]).toBe(0);
    for (let i = 0; i < curve.length; i++) {
      expect(Number.isFinite(curve[i])).toBe(true);
      expect(curve[i]).toBeCloseTo(-curve[curve.length - 1 - i], 9);
      if (i) expect(curve[i]).toBeGreaterThanOrEqual(curve[i - 1]);
    }
  });

  it('低于 0.8 的信号保持相对增益，不增加静音／安静信号音量', () => {
    for (const input of [-0.8, -0.4, -0.01, 0, 0.01, 0.4, 0.8]) {
      expect(curveResponse(curve, input)).toBeCloseTo(input, 6);
    }
  });

  it('叠加或超出 headroom 的极值输出均不超过 0.95，不允许旧的 1.05 峰值', () => {
    for (const input of [-1000, -32, -8, -4.1, -1.6, -1, 1, 1.6, 4.1, 8, 32, 1000]) {
      expect(Math.abs(curveResponse(curve, input))).toBeLessThanOrEqual(0.95);
    }
  });
});

describe('getMasterBus 共用输出路由', () => {
  it('初始化期间使用无过采样回退链，已知图内延迟为零', () => {
    const ctx = new FakeContext(), pending = pendingLimiter();
    const bus = getMasterBus(ctx, pending.factory);
    expect(ctx.gains).toHaveLength(3);
    expect(ctx.shapers).toHaveLength(1);
    const [input, pre, post] = ctx.gains;
    expect(bus.input).toBe(input);
    expect(bus.shaper).toBe(ctx.shapers[0]);
    expect(input.connections).toEqual(new Set([pre]));
    expect(pre.connections).toEqual(new Set([bus.shaper]));
    expect(ctx.shapers[0].connectedTo).toBe(post);
    expect(post.connections).toEqual(new Set([ctx.destination]));
    expect(pre.gain.value).toBe(1 / LIMITER_HEADROOM);
    expect(post.gain.value).toBe(LIMITER_HEADROOM);
    expect(bus.shaper.curve).toEqual(makeLimiterCurve());
    expect(bus.shaper.oversample).toBe('none');
    expect(bus.mode).toBe('fallback');
    expect(bus.latencyMs).toBe(0);
  });

  it('同一 context 共用一次加载和 ready，完成后只走 worklet，不与回退并联', async () => {
    const ctx = new FakeContext(), pending = pendingLimiter(), node = new FakeLimiter();
    const bus = getMasterBus(ctx, pending.factory);
    expect(getMasterBus(ctx, pending.factory)).toBe(bus);
    expect(getMasterBus(ctx).ready).toBe(bus.ready);
    expect(pending.factory).toHaveBeenCalledExactlyOnceWith(ctx);
    expect(ctx.shapers).toHaveLength(1);
    pending.resolve(node);
    await bus.ready;
    expect(bus.mode).toBe('lookahead');
    expect(ctx.gains[0].disconnectCalls).toBe(1);
    expect(ctx.gains[0].connections).toEqual(new Set([node]));
    expect(ctx.gains[0].connections.has(ctx.gains[1])).toBe(false);
    expect(node.connections).toEqual(new Set([ctx.destination]));
    expect(bus.latencyMs).toBeCloseTo(LIMITER_LATENCY_FRAMES * 1000 / 48000, 9);
    expect(getMasterBusLatencyMs(ctx)).toBe(bus.latencyMs);
  });

  it('不同 context 各自加载，固定帧延迟按实际采样率换算', async () => {
    const first = new FakeContext(), second = new FakeContext(); second.sampleRate = 44100;
    const factory = vi.fn<LimiterFactory>(async () => new FakeLimiter());
    const a = getMasterBus(first, factory), b = getMasterBus(second, factory);
    await Promise.all([a.ready, b.ready]);
    expect(a).not.toBe(b);
    expect(factory).toHaveBeenCalledTimes(2);
    expect(a.latencyMs).toBeCloseTo(256 * 1000 / 48000, 9);
    expect(b.latencyMs).toBeCloseTo(256 * 1000 / 44100, 9);
  });

  it('加载失败时 ready 正常完成，保留有界回退及零图延迟', async () => {
    const ctx = new FakeContext();
    const bus = getMasterBus(ctx, async () => { throw new Error('worklet load failed'); });
    await expect(bus.ready).resolves.toBeUndefined();
    expect(bus.mode).toBe('fallback');
    expect(getMasterBusLatencyMs(ctx)).toBe(0);
    expect(ctx.gains[0].connections).toEqual(new Set([ctx.gains[1]]));
    expect(ctx.gains[0].disconnectCalls).toBe(0);
  });

  it('处理器异常切回安全链，断开旧节点并立即恢复零图延迟', async () => {
    const ctx = new FakeContext(), node = new FakeLimiter();
    const bus = getMasterBus(ctx, async () => node);
    await bus.ready;
    expect(bus.latencyMs).toBeGreaterThan(0);
    expect(node.onprocessorerror).toBeTypeOf('function');
    node.onprocessorerror!();
    expect(bus.mode).toBe('fallback');
    expect(getMasterBusLatencyMs(ctx)).toBe(0);
    expect(node.connections.size).toBe(0);
    expect(node.disconnectCalls).toBe(1);
    expect(ctx.gains[0].disconnectCalls).toBe(2);
    expect(ctx.gains[0].connections).toEqual(new Set([ctx.gains[1]]));
    expect(ctx.gains[0].connections.has(node)).toBe(false);
  });
});

describe('setMasterBusVolume 作用于共用输入', () => {
  it('已有／新建总线都采用当前主音量，钳到 0–1；异常数值静音', () => {
    const ctx = new FakeContext(), pending = pendingLimiter();
    const bus = getMasterBus(ctx, pending.factory);
    try {
      expect(bus.input.gain.value).toBe(1);
      setMasterBusVolume(0.4);
      expect(bus.input.gain.value).toBe(0.4);
      const next = getMasterBus(new FakeContext(), pending.factory);
      expect(next.input.gain.value).toBe(0.4);
      setMasterBusVolume(3); expect(bus.input.gain.value).toBe(1);
      setMasterBusVolume(-1); expect(bus.input.gain.value).toBe(0);
      setMasterBusVolume(NaN); expect(bus.input.gain.value).toBe(0);
    } finally { setMasterBusVolume(1); }
  });
});

describe('measureMasterBusLatencyMs 根据实际渲染结果测延迟', () => {
  function fakeOffline(delayFrames: number) {
    const log: { oversample?: string; curve?: Float32Array | null; gains: number[] } = { gains: [] };
    let impulseAt = -1;
    const factory = (length: number) => ({
      destination: {},
      createBuffer: (_channels: number, size: number) => {
        const data = new Float32Array(size);
        return { getChannelData: () => data, data };
      },
      createBufferSource: () => {
        const source = {
          buffer: null as { data: Float32Array } | null,
          connect: () => {},
          start: () => { impulseAt = source.buffer!.data.findIndex(value => value !== 0); },
        };
        return source;
      },
      createGain: () => {
        const gain = { gain: { value: 1 }, connect: () => log.gains.push(gain.gain.value) };
        return gain;
      },
      createWaveShaper: () => {
        const shaper = {
          curve: null as Float32Array | null, oversample: 'none',
          connect: () => { log.oversample = shaper.oversample; log.curve = shaper.curve; },
        };
        return shaper;
      },
      startRendering: async () => {
        const output = new Float32Array(length); output[impulseAt + delayFrames] = 0.5;
        return { getChannelData: () => output };
      },
    });
    return { factory, log };
  }

  it('无 worklet 的离线工厂使用无过采样回退，不再套用旧的 4ms', async () => {
    const { factory, log } = fakeOffline(0);
    expect(await measureMasterBusLatencyMs(48000, factory as never)).toBe(0);
    expect(log.oversample).toBe('none');
    expect(log.curve).toEqual(makeLimiterCurve());
    expect(log.gains).toContain(1 / LIMITER_HEADROOM);
    expect(log.gains).toContain(LIMITER_HEADROOM);
  });

  it('读脉冲实际峰值偏移，毫秒换算不使用硬编码延迟', async () => {
    const { factory } = fakeOffline(37);
    expect(await measureMasterBusLatencyMs(44100, factory as never)).toBeCloseTo(37 * 1000 / 44100, 9);
  });

  it('无 OfflineAudioContext 时返回零', async () => {
    expect(await measureMasterBusLatencyMs(48000, () => null)).toBe(0);
  });
});
