// hitsound/sampleCache.ts 测试：注入假 AudioContext + 假 fetcher。
// 覆盖：解码一次常驻、inflight 去重、失败清除可重试、prefetch、playSample 接线
// （独立 Gain → 预增益总线 → 主 limiter；不串 TrackPlayer 主音量）、voice 上限
// 淡出淘汰最旧、onended 释放、stopAll 淡出（不裸停）。
// 2026-10-07 循环声道扩展：playLoop 线性淡入（fadeInMs）/ 初始速率（rate）/ setRate /
// stop(fadeOutMs) 线性淡出；AudioParam 无 ramp 方法时回退（旧假实现兼容）。

import { describe, expect, it } from 'vitest';
import { invalidateAudioCache } from '@/lib/audioCache';
import { getMasterBus } from '@/editor/audio/outputBus';
import type {
  AudioBufferLike,
  AudioContextLike,
  BufferSourceLike,
  GainNodeLike,
  WaveShaperLike,
} from '@/editor/audio/trackPlayer';
import {
  SAMPLE_BUS_GAIN,
  SampleCache,
  VOICE_FADE_TIME_CONSTANT_S,
  VOICE_STOP_DELAY_S,
} from '@/editor/hitsound/sampleCache';

class FakeParam {
  value = 1;
  readonly setTargetCalls: { value: number; startTime: number; timeConstant: number }[] = [];
  setTargetAtTime(value: number, startTime: number, timeConstant: number): void {
    this.setTargetCalls.push({ value, startTime, timeConstant });
  }
}

/** 带线性 ramp 的 AudioParam（生产 AudioParam 同款方法；记录调用）。 */
class RampParam extends FakeParam {
  readonly calls: { op: 'set' | 'ramp' | 'cancel'; value?: number; time: number }[] = [];
  private events: { value: number; time: number; ramp: boolean }[] = [];
  setValueAtTime(value: number, time: number): void {
    this.calls.push({ op: 'set', value, time });
    this.events.push({ value, time, ramp: false });
  }
  linearRampToValueAtTime(value: number, time: number): void {
    this.calls.push({ op: 'ramp', value, time });
    this.events.push({ value, time, ramp: true });
  }
  cancelScheduledValues(time: number): void {
    this.calls.push({ op: 'cancel', time });
    this.events = this.events.filter(event => event.time < time);
  }
  valueAt(time: number): number {
    let previous = { value: this.value, time: 0 };
    for (const event of [...this.events].sort((a, b) => a.time - b.time)) {
      if (event.time > time) {
        if (!event.ramp) return previous.value;
        return previous.value + (event.value - previous.value) * (time - previous.time) / (event.time - previous.time);
      }
      previous = event;
    }
    return previous.value;
  }
}

class FakeSource implements BufferSourceLike {
  buffer: AudioBufferLike | null = null;
  playbackRate = new FakeParam();
  connectedTo: unknown = null;
  startArgs: { when: number; offset: number } | null = null;
  stopped = false;
  disconnected = 0;
  stopArgs: number[] = [];
  onended: (() => void) | null = null;
  /** 所属 context（判断 stop 时刻是否已到）。 */
  ctx: { currentTime: number } | null = null;
  connect(node: unknown): void {
    this.connectedTo = node;
  }
  disconnect(): void {
    this.disconnected++;
  }
  start(when: number, offset = 0): void {
    this.startArgs = { when, offset };
  }
  stop(when?: number): void {
    this.stopped = true;
    this.stopArgs.push(when ?? -1);
    // 停止时刻已到（立即停 = 现在 + 停止延迟）才同步触发 onended；预排在未来的停止到点前不结束（同真实浏览器）。
    const now = this.ctx?.currentTime ?? Number.POSITIVE_INFINITY;
    if (when === undefined || when <= now + VOICE_STOP_DELAY_S + 1e-9) this.onended?.();
  }
}

class FakeGain implements GainNodeLike {
  gain: FakeParam = new FakeParam();
  connectedTo: unknown = null;
  disconnected = 0;
  connect(node: unknown): void {
    this.connectedTo = node;
  }
  disconnect(): void {
    this.disconnected++;
  }
}

class FakeShaper implements WaveShaperLike {
  curve: Float32Array | null = null;
  oversample = 'none';
  connectedTo: unknown = null;
  connect(node: unknown): void {
    this.connectedTo = node;
  }
}

class FakeContext implements AudioContextLike {
  currentTime = 10;
  state = 'running';
  readonly destination = { kind: 'dest' };
  readonly sources: FakeSource[] = [];
  readonly gains: FakeGain[] = [];
  readonly shapers: FakeShaper[] = [];
  decodeCalls = 0;
  /** true = gain 参数带 ramp 方法（生产形态）；false = 旧假实现（无 ramp）。 */
  rampParams = false;
  resume(): Promise<unknown> {
    return Promise.resolve();
  }
  createBufferSource(): FakeSource {
    const s = new FakeSource();
    s.ctx = this;
    this.sources.push(s);
    return s;
  }
  createGain(): FakeGain {
    const g = new FakeGain();
    if (this.rampParams) g.gain = new RampParam();
    this.gains.push(g);
    return g;
  }
  createWaveShaper(): FakeShaper {
    const s = new FakeShaper();
    this.shapers.push(s);
    return s;
  }
  decodeAudioData(): Promise<AudioBufferLike> {
    this.decodeCalls++;
    return Promise.resolve({
      duration: 0.5,
      sampleRate: 44100,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(4),
    });
  }
}

describe('失效内嵌URL缓存回收', () => {
  it('忘记已撤销URL释放缓存引用，但不停止已经出声的voice', async () => {
    const { cache, ctx, fetches } = setup(); const buffer = await cache.get('blob:old');
    const source = cache.playSample(buffer) as FakeSource;
    cache.forget('blob:old');
    expect(cache.cachedCount).toBe(0); expect(source.stopped).toBe(false); expect(cache.activeVoices).toBe(1);
    await cache.get('blob:old'); expect(fetches).toHaveLength(2); expect(ctx.decodeCalls).toBe(2);
  });
  it('在途结果晚到不会重新放回已忘记的URL，其余公共音效缓存保持', async () => {
    const ctx = new FakeContext(); let resolve!: (value: ArrayBuffer) => void;
    const pending = new Promise<ArrayBuffer>(r => { resolve = r; });
    const cache = new SampleCache({ context: ctx, fetcher: url => url.startsWith('blob:') ? pending : Promise.resolve(new ArrayBuffer(8)) });
    await cache.get('/samples/public.wav'); const old = cache.get('blob:old'); cache.forget('blob:old');
    resolve(new ArrayBuffer(8)); await old; expect(cache.cachedCount).toBe(1);
    await cache.get('/samples/public.wav'); expect(cache.fetchedCount).toBe(2);
  });
});

function fakeBuffer(): AudioBufferLike {
  return { duration: 0.5, sampleRate: 44100, numberOfChannels: 1, getChannelData: () => new Float32Array(4) };
}

function setup(maxVoices = 32) {
  const ctx = new FakeContext();
  const fetches: string[] = [];
  const cache = new SampleCache({
    context: ctx,
    maxVoices,
    fetcher: (url) => {
      fetches.push(url);
      return Promise.resolve(new ArrayBuffer(8));
    },
  });
  return { ctx, cache, fetches };
}

describe('SampleCache.get：解码缓存', () => {
  it('同一 URL 只 fetch+decode 一次，之后常驻', async () => {
    const { ctx, cache, fetches } = setup();
    const a = await cache.get('/a.wav');
    const b = await cache.get('/a.wav');
    expect(fetches).toEqual(['/a.wav']);
    expect(ctx.decodeCalls).toBe(1);
    expect(b).toBe(a);
  });

  it('inflight 去重：并发 get 只发一次请求', async () => {
    const { cache, fetches } = setup();
    const [a, b] = await Promise.all([cache.get('/a.wav'), cache.get('/a.wav')]);
    expect(fetches).toEqual(['/a.wav']);
    expect(a).toBe(b);
  });

  it('fetch 失败 → 缓存清除，重试可行', async () => {
    const ctx = new FakeContext();
    let fail = true;
    const cache = new SampleCache({
      context: ctx,
      fetcher: () => (fail ? Promise.reject(new Error('404')) : Promise.resolve(new ArrayBuffer(8))),
    });
    await expect(cache.get('/x.wav')).rejects.toThrow('404');
    fail = false;
    await expect(cache.get('/x.wav')).resolves.toBeTruthy();
  });

  it('prefetch 预热；失败静默（缺失样本由 resolver 清单负责）', async () => {
    const { cache, fetches } = setup();
    cache.prefetch('/p.wav');
    await cache.get('/p.wav');
    expect(fetches).toEqual(['/p.wav']);
  });
});

describe('SampleCache.playSample', () => {
  it('source → 独立 gain → 预增益总线 → 主 limiter → destination；volume/100 写入 gain；when 传给 start', () => {
    const { ctx, cache } = setup();
    const buf = fakeBuffer();
    cache.playSample(buf, { volume: 40, when: 12.5 });
    expect(ctx.sources).toHaveLength(1);
    // gains[0]=样本总线预增益，gains[1..3]=主总线 input/pre/post（均惰性），gains[4]=本 voice 独立 gain。
    expect(ctx.gains).toHaveLength(5);
    const bus = ctx.gains[0];
    const voiceGain = ctx.gains[4];
    expect(ctx.sources[0].connectedTo).toBe(voiceGain);
    expect(voiceGain.gain.value).toBeCloseTo(0.4);
    expect(voiceGain.connectedTo).toBe(bus);
    // 预增益 0.8 留 headroom；总线进主 limiter（压缩器在链中）。
    expect(bus.gain.value).toBeCloseTo(SAMPLE_BUS_GAIN);
    expect(SAMPLE_BUS_GAIN).toBeCloseTo(0.8);
    const master = getMasterBus(ctx);
    expect(bus.connectedTo).toBe(master.input);
    expect(ctx.shapers).toHaveLength(1);
    expect(ctx.sources[0].startArgs).toEqual({ when: 12.5, offset: 0 });
    expect(cache.activeVoices).toBe(1);
  });

  it('缺省 when = 当前 ctx 时间；缺省 volume = 100', () => {
    const { ctx, cache } = setup();
    cache.playSample(fakeBuffer());
    expect(ctx.sources[0].startArgs?.when).toBe(10);
    expect(ctx.gains[4].gain.value).toBe(1);
  });

  it('voice 上限：超出淘汰最旧——淡出后延迟 stop（不裸停防爆音）', () => {
    const { ctx, cache } = setup(2);
    cache.playSample(fakeBuffer());
    cache.playSample(fakeBuffer());
    cache.playSample(fakeBuffer());
    expect(cache.activeVoices).toBe(2);
    expect(ctx.sources[0].stopped).toBe(true);
    expect(ctx.sources[1].stopped).toBe(false);
    expect(ctx.sources[2].stopped).toBe(false);
    // 淘汰走 fade 路径：gain 指数淡出（τ=2ms）+ stop 延迟 10ms。
    const evictedVoiceGain = ctx.gains[4]; // 第一个 voice 的独立 gain
    expect(evictedVoiceGain.gain.setTargetCalls).toEqual([
      { value: 0, startTime: ctx.currentTime, timeConstant: VOICE_FADE_TIME_CONSTANT_S },
    ]);
    expect(VOICE_FADE_TIME_CONSTANT_S).toBeCloseTo(0.002);
    expect(ctx.sources[0].stopArgs).toEqual([ctx.currentTime + VOICE_STOP_DELAY_S]);
    expect(VOICE_STOP_DELAY_S).toBeCloseTo(0.01);
  });

  it('onended 自然释放 voice', () => {
    const { ctx, cache } = setup();
    cache.playSample(fakeBuffer());
    expect(cache.activeVoices).toBe(1);
    ctx.sources[0].onended?.();
    expect(cache.activeVoices).toBe(0);
  });

  it('stopAll 停掉全部 voice（统一淡出路径，不裸停）', () => {
    const { ctx, cache } = setup();
    cache.playSample(fakeBuffer());
    cache.playSample(fakeBuffer());
    cache.stopAll();
    expect(cache.activeVoices).toBe(0);
    expect(ctx.sources.every((s) => s.stopped)).toBe(true);
    // 每个 voice 都走 fade：setTargetAtTime(0, now, τ) + stop(now + 10ms)。
    for (let i = 0; i < 2; i++) {
      expect(ctx.gains[4 + i].gain.setTargetCalls).toEqual([
        { value: 0, startTime: ctx.currentTime, timeConstant: VOICE_FADE_TIME_CONSTANT_S },
      ]);
      expect(ctx.sources[i].stopArgs).toEqual([ctx.currentTime + VOICE_STOP_DELAY_S]);
    }
  });
});

describe('SampleCache.stopSample：指定单次 voice', () => {
  it('只淡出指定样本并返回切断时刻，其余单次与循环 voice 保持播放', () => {
    const { ctx, cache } = setup();
    const selected = cache.playSample(fakeBuffer());
    cache.playSample(fakeBuffer(), { when: 11 });
    const loop = cache.playLoop(fakeBuffer());
    expect(cache.stopSample(selected)).toBe(10 + VOICE_STOP_DELAY_S);
    expect(ctx.sources.map(s => s.stopArgs)).toEqual([[10 + VOICE_STOP_DELAY_S], [], []]);
    expect(ctx.gains[4].gain.setTargetCalls).toEqual([
      { value: 0, startTime: 10, timeConstant: VOICE_FADE_TIME_CONSTANT_S },
    ]);
    expect(loop.ended).toBe(false);
    expect(cache.activeVoices).toBe(2);
  });

  it('未开始样本立即取消，10ms 窗口内也不会短暂起播', () => {
    const { ctx, cache } = setup();
    const source = cache.playSample(fakeBuffer(), { when: 10.005 });
    expect(cache.stopSample(source)).toBe(10);
    expect(ctx.sources[0].stopArgs).toEqual([10]);
    expect(ctx.sources[0].stopArgs[0]).toBeLessThan(ctx.sources[0].startArgs!.when);
    expect(cache.activeVoices).toBe(0);
  });

  it('重复停止保留淡出截止时间，自然结束及陌生 source 返回当前时刻且不触及其他 voice', () => {
    const { ctx, cache } = setup();
    const stopped = cache.playSample(fakeBuffer());
    const ended = cache.playSample(fakeBuffer());
    ctx.sources[1].onended?.();
    cache.stopSample(stopped);
    expect(cache.stopSample(stopped)).toBe(10 + VOICE_STOP_DELAY_S);
    expect(cache.stopSample(ended)).toBe(10);
    expect(cache.stopSample(new FakeSource())).toBe(10);
    expect(ctx.sources.map(s => s.stopArgs)).toEqual([[10 + VOICE_STOP_DELAY_S], []]);
    expect(cache.activeVoices).toBe(0);
    ctx.currentTime = 11;
    expect(cache.stopSample(stopped)).toBe(11);
  });

  it('传入循环 source 不会停止它，循环生命周期仍由句柄控制', () => {
    const { ctx, cache } = setup();
    const loop = cache.playLoop(fakeBuffer());
    expect(cache.stopSample(ctx.sources[0])).toBe(10);
    expect(ctx.sources[0].stopArgs).toEqual([]);
    expect(loop.ended).toBe(false);
    expect(cache.activeVoices).toBe(1);
    loop.stop();
    expect(loop.ended).toBe(true);
  });
});

describe('SampleCache.playLoop：淡入 / 速率 / 淡出（2026-10-07 spinnerspin）', () => {
  function voiceGainOf(ctx: FakeContext): FakeGain {
    // gains[0] = 样本预增益总线（惰性创建），其后为 voice gain。
    return ctx.gains[ctx.gains.length - 1];
  }

  it('缺省：立即全音量、速率不动（sliderslide 原行为不变）', () => {
    const { ctx, cache } = setup();
    ctx.rampParams = true;
    cache.playLoop(fakeBuffer(), { volume: 80 });
    const g = voiceGainOf(ctx).gain as RampParam;
    expect(g.value).toBe(1);
    expect((ctx.sources[0].connectedTo as FakeGain).gain.value).toBeCloseTo(0.8);
    expect(g.calls).toHaveLength(0);
    expect(ctx.sources[0].playbackRate.value).toBe(1);
  });

  it('rate → 起播即设 playbackRate；setRate 就地改（变调）', () => {
    const { ctx, cache } = setup();
    const h = cache.playLoop(fakeBuffer(), { volume: 100, rate: 0.45 });
    expect(ctx.sources[0].playbackRate.value).toBeCloseTo(0.45);
    h.setRate(1.3);
    expect(ctx.sources[0].playbackRate.value).toBeCloseTo(1.3);
  });

  it('fadeInMs → 0 起线性 ramp 到目标音量（lazer VolumeTo(1, 300)）', () => {
    const { ctx, cache } = setup();
    ctx.rampParams = true;
    cache.playLoop(fakeBuffer(), { volume: 60, fadeInMs: 300 });
    const g = voiceGainOf(ctx).gain as RampParam;
    expect(g.calls).toEqual([
      { op: 'set', value: 0, time: 10 },
      { op: 'ramp', value: 1, time: 10.3 },
    ]);
  });

  it('fadeInMs 但 AudioParam 无 ramp 方法 → 回退为立即目标音量（不抛错）', () => {
    const { ctx, cache } = setup();
    cache.playLoop(fakeBuffer(), { volume: 60, fadeInMs: 300 });
    expect(voiceGainOf(ctx).gain.value).toBe(1);
    expect((ctx.sources[0].connectedTo as FakeGain).gain.value).toBeCloseTo(0.6);
  });

  it('stop(fadeOutMs) → 线性淡到 0 并在淡出结束后（+停止延迟）切断（lazer VolumeTo(0, 240)）', () => {
    const { ctx, cache } = setup();
    ctx.rampParams = true;
    const h = cache.playLoop(fakeBuffer(), { volume: 100 });
    const g = voiceGainOf(ctx).gain as RampParam;
    h.stop(240);
    expect(g.calls).toEqual([
      { op: 'cancel', time: 10 },
      { op: 'set', value: 1, time: 10 },
      { op: 'ramp', value: 0, time: 10.24 },
    ]);
    expect(ctx.sources[0].stopArgs).toEqual([10 + 0.24 + VOICE_STOP_DELAY_S]);
    expect(h.ended).toBe(true);
    expect(cache.activeVoices).toBe(0);
  });

  it('stop(fadeOutMs) 无 ramp 方法 → setTargetAtTime 近似（τ = 时长/5）', () => {
    const { ctx, cache } = setup();
    const h = cache.playLoop(fakeBuffer(), { volume: 100 });
    h.stop(240);
    const g = voiceGainOf(ctx).gain;
    expect(g.setTargetCalls).toEqual([{ value: 0, startTime: 10, timeConstant: 0.048 }]);
    expect(ctx.sources[0].stopArgs).toEqual([10 + 0.24 + VOICE_STOP_DELAY_S]);
  });

  it('stop() 无参 → 既有快速淡出路径不变（τ=2ms + 10ms 延迟）', () => {
    const { ctx, cache } = setup();
    ctx.rampParams = true;
    const h = cache.playLoop(fakeBuffer(), { volume: 100 });
    h.stop();
    const g = voiceGainOf(ctx).gain as RampParam;
    expect(g.setTargetCalls).toEqual([{ value: 0, startTime: 10, timeConstant: VOICE_FADE_TIME_CONSTANT_S }]);
    expect(g.calls).toEqual([{ op: 'cancel', time: 10 }, { op: 'set', value: 1, time: 10 }]);
    expect(ctx.sources[0].stopArgs).toEqual([10 + VOICE_STOP_DELAY_S]);
  });
});

describe('SampleCache.setBusVolume（2026-10-08 音效音量 = 样本总线增益 × 0.8 headroom）', () => {
  it('总线未建：先记下，建总线时按音效音量创建；已建：立即生效；钳到 0–1', async () => {
    const { ctx, cache } = setup();
    cache.setBusVolume(0.5);
    const buf = await cache.get('/a.wav');
    cache.playSample(buf, { volume: 100 });
    const bus = ctx.gains.find(gain => gain.connectedTo === getMasterBus(ctx).input)!;
    expect(bus.gain.value).toBeCloseTo(SAMPLE_BUS_GAIN * 0.5);
    cache.setBusVolume(0.25);
    expect(bus.gain.value).toBeCloseTo(SAMPLE_BUS_GAIN * 0.25);
    cache.setBusVolume(-2);
    expect(bus.gain.value).toBe(0);
  });
});

describe('cancelPending（2026-10-08 用户要求：音效不随暂停停止；ppy PausableSkinnableSound 同规则）', () => {
  it('只取消还没开始的单次 voice（开始时刻在 ctx.currentTime 之后）；已开始的放完', () => {
    const { ctx, cache } = setup();
    cache.playSample(fakeBuffer(), { when: ctx.currentTime - 0.05 }); // 已开始
    cache.playSample(fakeBuffer(), { when: ctx.currentTime }); // 恰好此刻开始 = 已开始
    cache.playSample(fakeBuffer(), { when: ctx.currentTime + 0.08 }); // 未来（lookahead 已排程）
    cache.cancelPending();
    expect(ctx.sources.map((s) => s.stopped)).toEqual([false, false, true]);
    expect(cache.activeVoices).toBe(2); // 放完后由 onended 释放
    ctx.sources[0].onended?.();
    expect(cache.activeVoices).toBe(1);
  });

  it('循环 voice 不受影响（由循环声道自己按时钟事件停止）', () => {
    const { ctx, cache } = setup();
    const loop = cache.playLoop(fakeBuffer());
    cache.cancelPending();
    expect(loop.ended).toBe(false);
    expect(ctx.sources[0].stopped).toBe(false);
  });

  it('未来 voice 立即取消，即使距开始不足 10ms 也不会短暂出声', () => {
    const { ctx, cache } = setup();
    cache.playSample(fakeBuffer(), { when: ctx.currentTime + 0.005 });
    cache.cancelPending();
    expect(ctx.sources[0].stopArgs).toEqual([ctx.currentTime]);
    expect(ctx.sources[0].stopArgs[0]).toBeLessThan(ctx.sources[0].startArgs!.when);
  });
});

describe('循环音精确起止（2026-10-08：循环声道前瞻排程）', () => {
  const lastGain = (ctx: FakeContext) => ctx.gains[ctx.gains.length - 1];

  it('playLoop({ when }) → source 按指定 context 时刻开始；when 早于现在 → 立即', () => {
    const { ctx, cache } = setup();
    cache.playLoop(fakeBuffer(), { when: ctx.currentTime + 0.12 });
    cache.playLoop(fakeBuffer(), { when: ctx.currentTime - 1 });
    expect(ctx.sources[0].startArgs?.when).toBeCloseTo(10.12, 9);
    expect(ctx.sources[1].startArgs?.when).toBe(ctx.currentTime);
  });

  it('淡入从开始时刻算起（spinnerspin 300ms）', () => {
    const { ctx, cache } = setup();
    ctx.rampParams = true;
    cache.playLoop(fakeBuffer(), { when: 10.2, fadeInMs: 300, volume: 50 });
    const g = lastGain(ctx).gain as RampParam;
    expect(g.calls).toEqual([
      { op: 'set', value: 0, time: 10.2 },
      { op: 'ramp', value: 1, time: 10.5 },
    ]);
  });

  it('stopAt(未来) → 在该时刻起淡出并切断；voice 保留到真正结束（计入上限、ended 仍为 false）', () => {
    const { ctx, cache } = setup();
    const h = cache.playLoop(fakeBuffer());
    h.stopAt(10.3);
    expect(lastGain(ctx).gain.setTargetCalls).toEqual([{ value: 0, startTime: 10.3, timeConstant: VOICE_FADE_TIME_CONSTANT_S }]);
    expect(ctx.sources[0].stopArgs).toEqual([10.3 + VOICE_STOP_DELAY_S]);
    expect(h.ended).toBe(false);
    expect(cache.activeVoices).toBe(1);
    ctx.sources[0].onended?.(); // 到点真正结束
    expect(h.ended).toBe(true);
    expect(cache.activeVoices).toBe(0);
  });

  it('stopAt 带线性淡出（spinnerspin 自然结束 240ms）：从该时刻开始 ramp 到 0', () => {
    const { ctx, cache } = setup();
    ctx.rampParams = true;
    const h = cache.playLoop(fakeBuffer(), { volume: 100 });
    h.stopAt(11, 240);
    const g = lastGain(ctx).gain as RampParam;
    expect(g.calls.slice(-3)).toEqual([
      { op: 'cancel', time: 11 },
      { op: 'set', value: 1, time: 11 },
      { op: 'ramp', value: 0, time: 11.24 },
    ]);
    expect(ctx.sources[0].stopArgs).toEqual([11 + 0.24 + VOICE_STOP_DELAY_S]);
  });

  it('预排停止后再 stop()（暂停 / seek）→ 立即停，覆盖预排', () => {
    const { ctx, cache } = setup();
    const h = cache.playLoop(fakeBuffer());
    h.stopAt(12);
    h.stop();
    expect(ctx.sources[0].stopArgs).toEqual([12 + VOICE_STOP_DELAY_S, ctx.currentTime + VOICE_STOP_DELAY_S]);
    expect(h.ended).toBe(true);
    expect(cache.activeVoices).toBe(0);
  });

  it('stopAt(过去或现在) = 立即 stop', () => {
    const { ctx, cache } = setup();
    const h = cache.playLoop(fakeBuffer());
    h.stopAt(ctx.currentTime - 0.5);
    expect(ctx.sources[0].stopArgs).toEqual([ctx.currentTime + VOICE_STOP_DELAY_S]);
    expect(h.ended).toBe(true);
  });
});

describe('循环音量分段自动化与独立淡入淡出', () => {
  const volumeParam = (ctx: FakeContext) => (ctx.sources[0].connectedTo as FakeGain).gain as RampParam;
  const envelopeParam = (ctx: FakeContext) => ctx.gains[ctx.gains.length - 1].gain as RampParam;

  it('未来音量按精确时刻切换，绿线前继续原值，并允许 0 音量', () => {
    const { ctx, cache } = setup();
    ctx.rampParams = true;
    const loop = cache.playLoop(fakeBuffer(), { volume: 80 });
    loop.setVolumeSchedule([{ when: 10, volume: 80 }, { when: 10.05, volume: 0 }, { when: 10.1, volume: 25 }]);
    const volume = volumeParam(ctx);
    expect(volume.valueAt(10.049)).toBeCloseTo(0.8);
    expect(volume.valueAt(10.05)).toBe(0);
    expect(volume.valueAt(10.099)).toBe(0);
    expect(volume.valueAt(10.1)).toBeCloseTo(0.25);
    expect(volume.calls).toEqual([
      { op: 'cancel', time: 10 },
      { op: 'set', time: 10, value: 0.8 },
      { op: 'set', time: 10.05, value: 0 },
      { op: 'set', time: 10.1, value: 0.25 },
    ]);
  });

  it('更新取消未来旧值；即时 setVolume 也覆盖尚未执行的自动化', () => {
    const { ctx, cache } = setup();
    ctx.rampParams = true;
    const loop = cache.playLoop(fakeBuffer(), { volume: 80 });
    loop.setVolumeSchedule([{ when: 10, volume: 80 }, { when: 11, volume: 0 }]);
    ctx.currentTime = 10.5;
    loop.setVolumeSchedule([{ when: 10.5, volume: 60 }, { when: 12, volume: 20 }]);
    expect(volumeParam(ctx).valueAt(11)).toBeCloseTo(0.6);
    expect(volumeParam(ctx).valueAt(12)).toBeCloseTo(0.2);
    ctx.currentTime = 10.6;
    loop.setVolume(35);
    expect(volumeParam(ctx).valueAt(10.6)).toBeCloseTo(0.35);
    expect(volumeParam(ctx).valueAt(12)).toBeCloseTo(0.35);
  });

  it('改音量不覆盖 300ms 淡入，也不取消已预排的 240ms 淡出与停止', () => {
    const { ctx, cache } = setup();
    ctx.rampParams = true;
    const loop = cache.playLoop(fakeBuffer(), { volume: 60, fadeInMs: 300 });
    const envelope = envelopeParam(ctx);
    expect(envelope.valueAt(10.15)).toBeCloseTo(0.5);
    loop.stopAt(11, 240);
    const envelopeCalls = [...envelope.calls];
    loop.setVolumeSchedule([{ when: 10, volume: 60 }, { when: 10.1, volume: 20 }]);
    ctx.currentTime = 10.2;
    loop.setVolume(80);
    expect(envelope.calls).toEqual(envelopeCalls);
    expect(envelope.valueAt(10.15)).toBeCloseTo(0.5);
    expect(envelope.valueAt(10.5)).toBeCloseTo(1);
    expect(envelope.valueAt(11.12)).toBeCloseTo(0.5);
    expect(ctx.sources[0].stopArgs).toEqual([11.25]);
  });

  it('暂停快速停止取消未来淡入与淡出事件，音量层不受影响', () => {
    const { ctx, cache } = setup();
    ctx.rampParams = true;
    const loop = cache.playLoop(fakeBuffer(), { volume: 60, fadeInMs: 300 });
    loop.stopAt(11, 240);
    ctx.currentTime = 10.1;
    loop.stop();
    const envelope = envelopeParam(ctx);
    expect(envelope.calls).toContainEqual({ op: 'cancel', time: 10.1 });
    expect(envelope.setTargetCalls.at(-1)).toEqual({ value: 0, startTime: 10.1, timeConstant: VOICE_FADE_TIME_CONSTANT_S });
    expect(ctx.sources[0].stopArgs.at(-1)).toBeCloseTo(10.11);
    expect(volumeParam(ctx).value).toBeCloseTo(0.6);
    expect(loop.ended).toBe(true);
  });

  it('淡入中预排淡出，缺少 cancelAndHoldAtTime 时保留停止前的渐强曲线', () => {
    const { ctx, cache } = setup();
    ctx.rampParams = true;
    const loop = cache.playLoop(fakeBuffer(), { volume: 60, fadeInMs: 300 });
    loop.stopAt(10.15, 240);
    const envelope = envelopeParam(ctx);
    expect(envelope.valueAt(10.075)).toBeCloseTo(0.25);
    expect(envelope.valueAt(10.15)).toBeCloseTo(0.5);
    expect(envelope.valueAt(10.27)).toBeCloseTo(0.25);
    expect(ctx.sources[0].stopArgs[0]).toBeCloseTo(10.4);
  });

  it('支持 cancelAndHoldAtTime 时，预排与暂停都按各自的时刻持有包络值', () => {
    const { ctx, cache } = setup();
    ctx.rampParams = true;
    const loop = cache.playLoop(fakeBuffer(), { volume: 60, fadeInMs: 300 });
    const envelope = envelopeParam(ctx);
    const holds: number[] = [];
    Object.assign(envelope, { cancelAndHoldAtTime: (when: number) => holds.push(when) });
    loop.stopAt(11, 240);
    // cancelAndHoldAtTime 在已有自动化之外不会保证生成新 ramp 起点。
    // 显式锚定自然结束时刻，防止淡出从淡入终点提前开始。
    expect(envelope.calls.slice(-2)).toEqual([
      { op: 'set', value: 1, time: 11 },
      { op: 'ramp', value: 0, time: 11.24 },
    ]);
    expect(envelope.valueAt(10.5)).toBeCloseTo(1);
    expect(envelope.valueAt(11.12)).toBeCloseTo(0.5);
    loop.setVolumeSchedule([{ when: 10.2, volume: 0 }]);
    ctx.currentTime = 10.1;
    loop.stop();
    expect(holds).toEqual([11, 10.1]);
    expect(envelope.calls.some(call => call.op === 'cancel')).toBe(false);
    expect(ctx.sources[0].stopArgs.at(-1)).toBeCloseTo(10.11);
  });

  it('淘汰循环 voice 时取消未来包络，已淘汰句柄不能重新排音量', () => {
    const { ctx, cache } = setup(1);
    ctx.rampParams = true;
    const loop = cache.playLoop(fakeBuffer(), { volume: 60, fadeInMs: 300 });
    const envelope = envelopeParam(ctx);
    const volume = volumeParam(ctx);
    loop.stopAt(11, 240);
    ctx.currentTime = 10.1;
    cache.playSample(fakeBuffer());
    expect(envelope.calls).toContainEqual({ op: 'cancel', time: 10.1 });
    expect(ctx.sources[0].stopArgs.at(-1)).toBeCloseTo(10.11);
    loop.setVolumeSchedule([{ when: 10.1, volume: 0 }]);
    expect(volume.calls).toEqual([]);
    expect(loop.ended).toBe(true);
  });

  it('原生 decodeAudioData 拒绝 IMA-ADPCM 或 44B 静音 WAV 时自动回退解码并缓存', async () => {
    const makeSilentWav = () => {
      const buf = new ArrayBuffer(44);
      const bytes = new Uint8Array(buf);
      const view = new DataView(buf);
      bytes.set([0x52, 0x49, 0x46, 0x46], 0);
      view.setUint32(4, 36, true);
      bytes.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 2, true);
      view.setUint32(24, 44100, true);
      view.setUint32(28, 176400, true);
      view.setUint16(32, 4, true);
      view.setUint16(34, 16, true);
      bytes.set([0x64, 0x61, 0x74, 0x61], 36);
      view.setUint32(40, 0, true);
      return buf;
    };

    const makeImaWav = () => {
      const buf = new ArrayBuffer(56);
      const bytes = new Uint8Array(buf);
      const view = new DataView(buf);
      bytes.set([0x52, 0x49, 0x46, 0x46], 0);
      view.setUint32(4, 48, true);
      bytes.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
      view.setUint32(16, 20, true);
      view.setUint16(20, 0x0011, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, 44100, true);
      view.setUint32(28, 44100 * 8, true);
      view.setUint16(32, 8, true);
      view.setUint16(34, 4, true);
      view.setUint16(36, 2, true);
      view.setUint16(38, 9, true);
      bytes.set([0x64, 0x61, 0x74, 0x61], 40);
      view.setUint32(44, 8, true);
      view.setInt16(48, 3276, true);
      return buf;
    };

    const ctx = new FakeContext();
    ctx.decodeAudioData = () => Promise.reject(new Error('EncodingError'));
    Object.assign(ctx, {
      createBuffer(ch: number, len: number, sr: number): AudioBufferLike {
        const data = Array.from({ length: ch }, () => new Float32Array(len));
        return { duration: len / sr, sampleRate: sr, numberOfChannels: ch, getChannelData: (c) => data[c] };
      },
    });
    const fetches: string[] = [];
    const cache = new SampleCache({
      context: ctx,
      fetcher: async (url) => {
        fetches.push(url);
        return url.includes('silent') ? makeSilentWav() : makeImaWav();
      },
    });

    const ima = await cache.get('blob:ima');
    expect(ima.numberOfChannels).toBe(1);
    expect(ima.getChannelData(0)[0]).toBeCloseTo(3276 / 32768, 5);
    await cache.get('blob:ima');
    expect(fetches).toEqual(['blob:ima']);

    const silent = await cache.get('blob:silent');
    expect(silent.numberOfChannels).toBe(2);
    expect(silent.getChannelData(0).length).toBe(128);
    expect(silent.getChannelData(0).every((v) => v === 0)).toBe(true);
    await cache.get('blob:silent');
    expect(fetches).toEqual(['blob:ima', 'blob:silent']);
  });
});

describe('音效库换号、替换与预取', () => {
  it('精确失效，阻止晚到的旧解码与正在排程的旧样本，保留工程和静态音效', async () => {
    const { cache } = setup();
    const old = await cache.get('/community/1/a.wav');
    const other = await cache.get('/community/11/b.wav');
    const local = await cache.get('blob:project');
    const stable = await cache.get('/samples/public.wav');
    const voice = cache.playSample(old, { when: 12 }) as FakeSource;
    const pending = cache.get('/community/1/pending.wav');
    invalidateAudioCache('/community/1/');
    await expect(pending).rejects.toThrow('失效');
    expect(voice.stopped).toBe(true);
    expect(await cache.get('/community/1/a.wav')).not.toBe(old);
    expect(await cache.get('/community/11/b.wav')).toBe(other);
    invalidateAudioCache();
    expect(await cache.get('/community/11/b.wav')).not.toBe(other);
    expect(await cache.get('blob:project')).toBe(local);
    expect(await cache.get('/samples/public.wav')).toBe(stable);
    cache.disconnectBus();
  });
  it('最多四个后台请求，播放可优先获取，取消后不再补取旧队列', async () => {
    let release!: (bytes: ArrayBuffer) => void;
    const gate = new Promise<ArrayBuffer>(r => { release = r; });
    const cache = new SampleCache({ context: new FakeContext(), fetcher: () => gate });
    for (let i = 0; i < 256; i++) cache.prefetch('/community/1/' + i);
    expect(cache.fetchedCount).toBe(4);
    const playing = cache.get('/community/1/8');
    expect(cache.fetchedCount).toBe(5);
    invalidateAudioCache();
    release(new ArrayBuffer(8));
    await expect(playing).rejects.toThrow('失效');
    await new Promise(r => setTimeout(r, 0));
    expect(cache.fetchedCount).toBe(5);
    expect(cache.cachedCount).toBe(0);
    cache.disconnectBus();
  });

  it('主动停止（cancelPending / stopSample / stopAll / loop.stop）断开 source 与 gain 节点避免图泄漏', () => {
    const { ctx, cache } = setup();
    // 1) 未起播的排程 voice（startAt > now）：cancelPending 立即断开
    const pendingSource = cache.playSample(fakeBuffer(), { when: ctx.currentTime + 2 }) as FakeSource;
    const pendingGain = pendingSource.connectedTo as FakeGain;
    cache.cancelPending();
    expect(pendingSource.disconnected).toBeGreaterThanOrEqual(1);
    expect(pendingGain.disconnected).toBeGreaterThanOrEqual(1);

    // 2) 正在播放的一次性 voice：stopSample 淡出后在 onended 断开
    const activeSource = cache.playSample(fakeBuffer()) as FakeSource;
    const activeGain = activeSource.connectedTo as FakeGain;
    cache.stopSample(activeSource);
    expect(activeSource.disconnected).toBeGreaterThanOrEqual(1);
    expect(activeGain.disconnected).toBeGreaterThanOrEqual(1);

    // 3) 循环 voice：loop.stop() 淡出后同时断开 source、volumeGain 与 envelopeGain
    const loop = cache.playLoop(fakeBuffer());
    const loopSource = ctx.sources.at(-1)!;
    const volumeGain = loopSource.connectedTo as FakeGain;
    const envGain = volumeGain.connectedTo as FakeGain;
    loop.stop();
    expect(loopSource.disconnected).toBeGreaterThanOrEqual(1);
    expect(volumeGain.disconnected).toBeGreaterThanOrEqual(1);
    expect(envGain.disconnected).toBeGreaterThanOrEqual(1);
  });
});
