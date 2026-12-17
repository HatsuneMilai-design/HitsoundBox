// audio/timeStretch.ts + trackPlayer.ts stretch 路由测试（注入假 worklet 节点/假图）。
// 覆盖：① 路由（rate=1 直通 / rate≠1 走 stretch / 未就绪回退 playbackRate）；
// ② 时钟映射不变性（anchor/positionMs 公式与纯 BufferSource 路径一致）；
// ③ 停止仍走既有淡出链（env setTarget(0,τ) + node.stop(t+10ms)，不裸停）；
// ④ 哨兵 onended 自然播完检测（loop 回跳）；⑤ prep 完成后 fallback→stretch 无缝升级；
// ⑥ prepare 竞态丢弃、dispose 释放（dropBuffers/disconnect）。

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { audioDebug } from '@/editor/audio/debugAudio';
import { TimeStretcher, type StretchNodeLike } from '@/editor/audio/timeStretch';
import {
  TRACK_FADE_TIME_CONSTANT_S,
  TRACK_STOP_DELAY_S,
  TrackPlayer,
  type AudioBufferLike,
  type AudioContextLike,
  type BufferSourceLike,
  type GainNodeLike,
  type WaveShaperLike,
} from '@/editor/audio/trackPlayer';

class FakeParam {
  value = 1;
  readonly setTargetCalls: { value: number; startTime: number; timeConstant: number }[] = [];
  setTargetAtTime(value: number, startTime: number, timeConstant: number): void {
    this.setTargetCalls.push({ value, startTime, timeConstant });
  }
}

class FakeBufferSource implements BufferSourceLike {
  buffer: AudioBufferLike | null = null;
  playbackRate = new FakeParam();
  loop?: boolean;
  connectedTo: unknown = null;
  startArgs: { when: number; offset: number } | null = null;
  stopped = false;
  stopArgs: number[] = [];
  onended: (() => void) | null = null;

  connect(node: unknown): void {
    this.connectedTo = node;
  }

  disconnect(): void {}

  start(when: number, offset = 0): void {
    this.startArgs = { when, offset };
  }

  stop(when?: number): void {
    this.stopped = true;
    this.stopArgs.push(when ?? -1);
  }
}

class FakeGain implements GainNodeLike {
  gain = new FakeParam();
  connectedTo: unknown = null;
  disconnected = false;

  connect(node: unknown): void {
    this.connectedTo = node;
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

class FakeShaper implements WaveShaperLike {
  curve: Float32Array | null = null;
  oversample = 'none';
  connect(): void {}
}

function makeFakeBuffer(durationSec: number, sampleRate = 44100, channels = 2): AudioBufferLike {
  const len = Math.max(1, Math.round(durationSec * sampleRate));
  const data = Array.from({ length: channels }, () => new Float32Array(len));
  return {
    duration: durationSec,
    sampleRate,
    numberOfChannels: channels,
    getChannelData: (c) => data[c],
  };
}

class FakeAudioContext implements AudioContextLike {
  currentTime = 0;
  state = 'running';
  readonly destination = { kind: 'destination' };
  readonly sources: FakeBufferSource[] = [];
  readonly gains: FakeGain[] = [];
  readonly shapers: FakeShaper[] = [];
  readonly createdBuffers: AudioBufferLike[] = [];
  nextBuffer: AudioBufferLike | null = null;
  decodeDeferred: Promise<AudioBufferLike> | null = null;

  resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }

  createBufferSource(): FakeBufferSource {
    const s = new FakeBufferSource();
    this.sources.push(s);
    return s;
  }

  createGain(): FakeGain {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }

  createWaveShaper(): FakeShaper {
    const s = new FakeShaper();
    this.shapers.push(s);
    return s;
  }

  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike {
    const buf = makeFakeBuffer(length / sampleRate, sampleRate, channels);
    this.createdBuffers.push(buf);
    return buf;
  }

  decodeAudioData(): Promise<AudioBufferLike> {
    return this.decodeDeferred ?? Promise.resolve(this.nextBuffer ?? makeFakeBuffer(60));
  }
}

/** 假 stretch worklet 节点：记录全部调度/喂数据/释放调用。 */
class FakeStretchNode implements StretchNodeLike {
  connectedTo: unknown = null;
  disconnected = false;
  readonly startCalls: { when: number; offset: number; duration: undefined; rate: number }[] = [];
  readonly stopCalls: number[] = [];
  readonly addBuffersCalls: Float32Array[][] = [];
  dropBuffersCalls = 0;

  connect(node: unknown): void {
    this.connectedTo = node;
  }

  disconnect(): void {
    this.disconnected = true;
  }

  start(when: number, offset: number, duration: undefined, rate: number): void {
    this.startCalls.push({ when, offset, duration, rate });
  }

  stop(when: number): void {
    this.stopCalls.push(when);
  }

  addBuffers(buffers: Float32Array[]): Promise<number> {
    this.addBuffersCalls.push(buffers);
    return Promise.resolve(0);
  }

  dropBuffers(): Promise<unknown> {
    this.dropBuffersCalls++;
    return Promise.resolve({});
  }
}

/** 可控 factory：每个 node 预登记；可挂起（deferred）模拟加载中。 */
function makeFactory() {
  const nodes: FakeStretchNode[] = [];
  const calls: { channels: number }[] = [];
  let defer = false;
  const pending: { node: FakeStretchNode; resolve: (n: FakeStretchNode) => void }[] = [];
  const factory = (_ctx: AudioContextLike, channels: number): Promise<StretchNodeLike> => {
    calls.push({ channels });
    const node = new FakeStretchNode();
    nodes.push(node);
    if (defer) {
      return new Promise((resolve) => pending.push({ node, resolve: resolve as (n: FakeStretchNode) => void }));
    }
    return Promise.resolve(node);
  };
  return {
    factory,
    nodes,
    calls,
    setDefer(v: boolean) {
      defer = v;
    },
    releaseAll() {
      while (pending.length) {
        const p = pending.shift()!;
        p.resolve(p.node); // 每个 factory 调用解出它自己的 node（模拟真实异步完成）
      }
    },
    failNext() {
      // 下一次调用直接 reject
      return (_ctx: AudioContextLike, channels: number): Promise<StretchNodeLike> => {
        calls.push({ channels });
        return Promise.reject(new Error('worklet load failed'));
      };
    },
  };
}

function setup(bufferDurationSec = 60, opts?: { defer?: boolean; failFactory?: boolean }) {
  const ctx = new FakeAudioContext();
  ctx.nextBuffer = makeFakeBuffer(bufferDurationSec);
  const f = makeFactory();
  if (opts?.defer) f.setDefer(true);
  const player = new TrackPlayer({
    context: ctx,
    stretchFactory: opts?.failFactory ? f.failNext() : f.factory,
  });
  return { ctx, player, f };
}

const flush = async (times = 5) => {
  for (let i = 0; i < times; i++) await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => audioDebug.reset());

describe('TimeStretcher.prepare：节点生命周期', () => {
  it.each([[2500, 2.5], [500, 1], [NaN, 1], [Infinity, 1], [undefined, 1]] as const)(
    'whenMs=%s 时节点、淡入和哨兵共用同一起点 %ss', async (whenMs, t) => {
      const ctx = new FakeAudioContext();
      const f = makeFactory();
      const ts = new TimeStretcher({ context: ctx, output: new FakeGain(), factory: f.factory });
      await ts.prepare(makeFakeBuffer(5));
      ctx.currentTime = 1;
      ts.createHandle(0.5, 5000)!.start(1000, whenMs);
      expect(f.nodes[0].startCalls[0]).toMatchObject({ when: t, offset: 1, rate: 0.5 });
      expect(ctx.gains[0].gain.setTargetCalls).toContainEqual({
        value: 1, startTime: t, timeConstant: TRACK_FADE_TIME_CONSTANT_S,
      });
      expect(ctx.sources[0].startArgs?.when).toBe(t);
      expect(ctx.sources[0].stopArgs).toEqual([t + 8]);
      ts.dispose();
    },
  );

  it('ready：factory 收到声道数（≤2），addBuffers 喂整轨每声道等长数据，链 = node → 包络 gain → 主 gain', async () => {
    const ctx = new FakeAudioContext();
    const mainGain = new FakeGain();
    const f = makeFactory();
    const ts = new TimeStretcher({ context: ctx, output: mainGain, factory: f.factory });
    const buffer = makeFakeBuffer(120, 44100, 2);
    const ok = await ts.prepare(buffer);

    expect(ok).toBe(true);
    expect(ts.state).toBe('ready');
    expect(f.calls).toEqual([{ channels: 2 }]);
    const node = f.nodes[0];
    expect(node.addBuffersCalls).toHaveLength(1);
    expect(node.addBuffersCalls[0]).toHaveLength(2);
    expect(node.addBuffersCalls[0][0]).toBe(buffer.getChannelData(0));
    expect(node.addBuffersCalls[0][1]).toBe(buffer.getChannelData(1));
    // node → env（新建 gain）→ 主 gain
    expect(node.connectedTo).toBe(ctx.gains[0]);
    expect(ctx.gains[0].connectedTo).toBe(mainGain);
  });

  it('单声道轨：channels=1、只喂一路', async () => {
    const ctx = new FakeAudioContext();
    const f = makeFactory();
    const ts = new TimeStretcher({ context: ctx, output: new FakeGain(), factory: f.factory });
    await ts.prepare(makeFakeBuffer(10, 44100, 1));
    expect(f.calls).toEqual([{ channels: 1 }]);
    expect(f.nodes[0].addBuffersCalls[0]).toHaveLength(1);
  });

  it('factory 失败 → failed，createHandle 返回 null（调用方回退）', async () => {
    const ctx = new FakeAudioContext();
    const f = makeFactory();
    const ts = new TimeStretcher({ context: ctx, output: new FakeGain(), factory: f.failNext() });
    const ok = await ts.prepare(makeFakeBuffer(10));
    expect(ok).toBe(false);
    expect(ts.state).toBe('failed');
    expect(ts.createHandle(0.5, 10000)).toBeNull();
  });

  it('竞态：慢的旧 prepare 完成时被丢弃（dropBuffers + disconnect），新 prepare 生效', async () => {
    const ctx = new FakeAudioContext();
    const f = makeFactory();
    f.setDefer(true);
    const ts = new TimeStretcher({ context: ctx, output: new FakeGain(), factory: f.factory });
    const p1 = ts.prepare(makeFakeBuffer(10));
    const p2 = ts.prepare(makeFakeBuffer(20));
    f.releaseAll(); // 两个 factory promise 全部放行（p1 的 node 先建）
    const [ok1, ok2] = await Promise.all([p1, p2]);
    // 后到者（p2）生效；p1 无论先后完成都必须作废
    expect(ok2).toBe(true);
    expect(ok1).toBe(false);
    expect(ts.state).toBe('ready');
    const stale = f.nodes[0];
    expect(stale.dropBuffersCalls).toBeGreaterThanOrEqual(1);
    expect(stale.disconnected).toBe(true);
    // 生效节点（p2 的）未被误释放
    const active = f.nodes[1];
    expect(active.disconnected).toBe(false);
    expect(active.dropBuffersCalls).toBe(0);
    expect(active.addBuffersCalls).toHaveLength(1);
  });

  it('dispose：dropBuffers + 断开 node/包络 gain，state 回 idle', async () => {
    const ctx = new FakeAudioContext();
    const f = makeFactory();
    const ts = new TimeStretcher({ context: ctx, output: new FakeGain(), factory: f.factory });
    await ts.prepare(makeFakeBuffer(10));
    const node = f.nodes[0];
    const env = ctx.gains[0];
    ts.dispose();
    expect(ts.state).toBe('idle');
    expect(node.dropBuffersCalls).toBe(1);
    expect(node.disconnected).toBe(true);
    expect(env.disconnected).toBe(true);
    expect(ts.createHandle(0.5, 10000)).toBeNull();
  });
});

describe('TrackPlayer stretch 路由', () => {
  it('rate=1 直通：纯 BufferSource（playbackRate=1、零音频修改），mode=off，且不提前初始化 stretch', async () => {
    const { ctx, player, f } = setup();
    await player.load(new ArrayBuffer(8));
    await flush();
    expect(player.timeStretchState).toBe('idle');
    expect(f.nodes).toHaveLength(0);
    player.play();
    const musicSrc = ctx.sources[0];
    expect(musicSrc.playbackRate.value).toBe(1);
    expect(audioDebug.snapshot().timeStretchMode).toBe('off');
  });

  it('rate≠1 且 stretch 就绪：按需初始化后走 stretch 句柄（node.start 带 offset/rate），不建音乐 BufferSource，mode=stretch', async () => {
    const { ctx, player, f } = setup();
    await player.load(new ArrayBuffer(8));
    await flush();
    expect(player.timeStretchState).toBe('idle');

    player.seek(1234);
    player.setRate(0.5);
    await flush();
    expect(player.timeStretchState).toBe('ready');
    player.play();

    expect(audioDebug.snapshot().timeStretchMode).toBe('stretch');
    const node = f.nodes[0];
    expect(node.startCalls).toHaveLength(1);
    expect(node.startCalls[0]).toEqual({ when: 0, offset: 1.234, duration: undefined, rate: 0.5 });
    // 链：node → 包络 gain → 主 gain → 主总线
    const env = ctx.gains.find((g) => g.connectedTo === ctx.gains[0]);
    expect(node.connectedTo).toBe(env);
    // 唯一的 BufferSource = 静音哨兵（loop + stop 在轨尾时刻），音乐不经 playbackRate
    expect(ctx.sources).toHaveLength(1);
    const sentinel = ctx.sources[0];
    expect(sentinel.loop).toBe(true);
    expect(sentinel.buffer).toBe(ctx.createdBuffers[0]);
    // remaining = (60000-1234)/1000/0.5 ≈ 117.532s
    expect(sentinel.stopArgs[0]).toBeCloseTo(117.532, 2);
    // 起始阶段不排任何未来变更（lib 未来调度有 bug；轨尾停用挂哨兵回调）
    expect(node.stopCalls).toEqual([]);
  });

  it('load 开始即释放旧 stretch 节点：解码期间不复用旧节点，完成后创建新节点', async () => {
    const { ctx, player, f } = setup();
    await player.load(new ArrayBuffer(8));
    player.setRate(0.5);
    await flush();
    expect(player.timeStretchState).toBe('ready');
    player.play();
    const oldNode = f.nodes[0];
    expect(oldNode.startCalls).toHaveLength(1);

    let resolveDecode!: (buffer: AudioBufferLike) => void;
    ctx.decodeDeferred = new Promise((resolve) => { resolveDecode = resolve; });
    const loading = player.load(new ArrayBuffer(8));

    // load() 同步起点就拆除旧 stretcher；解码尚未完成。
    expect(oldNode.disconnected).toBe(true);
    expect(oldNode.dropBuffersCalls).toBe(1);
    player.play(); // 解码期间按播放：无 buffer，且不得再启动旧节点
    expect(f.nodes).toHaveLength(1);
    expect(oldNode.startCalls).toHaveLength(1);

    resolveDecode(makeFakeBuffer(30));
    await loading;
    await flush();

    expect(f.nodes).toHaveLength(2);
    const newNode = f.nodes[1];
    expect(newNode.disconnected).toBe(false);
    expect(newNode.addBuffersCalls).toHaveLength(1);
    expect(player.timeStretchState).toBe('ready');
    // 解码期间已按播放 → prepare 完成后自动用新节点接管（位置重建）。
    const startsAfterLoad = newNode.startCalls.length;
    expect(startsAfterLoad).toBeGreaterThanOrEqual(1);

    player.pause();
    player.setRate(0.5);
    player.play();
    expect(newNode.startCalls).toHaveLength(startsAfterLoad + 1); // 新播放只走新节点
    expect(oldNode.startCalls).toHaveLength(1);
  });

  it('stretch 未就绪（preparing）：rate≠1 回退 playbackRate 变调，mode=fallback', async () => {
    const { ctx, player } = setup(60, { defer: true });
    await player.load(new ArrayBuffer(8));
    // 不 flush：factory 挂起中 → preparing
    player.setRate(0.5);
    player.play();
    expect(audioDebug.snapshot().timeStretchMode).toBe('fallback');
    const musicSrc = ctx.sources[0];
    expect(musicSrc.buffer).toBe(player.audioBuffer);
    expect(musicSrc.playbackRate.value).toBe(0.5);
  });

  it('worklet 加载失败 → failed：恒走 fallback（变调），不再重试', async () => {
    const { ctx, player } = setup(60, { failFactory: true });
    await player.load(new ArrayBuffer(8));
    player.setRate(0.75);
    await flush();
    expect(player.timeStretchState).toBe('failed');
    player.play();
    expect(audioDebug.snapshot().timeStretchMode).toBe('fallback');
    expect(ctx.sources[0].playbackRate.value).toBe(0.75);
  });

  it.each(['pause', 'rate=1'])('预备完成前已 %s，不升级或发出额外时钟事件', async action => {
    const { ctx, player, f } = setup(5, { defer: true });
    await player.load(new ArrayBuffer(8));
    player.setRate(0.5);
    player.play();
    if (action === 'pause') player.pause();
    else player.setRate(1);
    const count = ctx.sources.length;
    const listener = vi.fn();
    player.clock.subscribe(listener);
    f.releaseAll();
    await flush();
    expect(player.timeStretchState).toBe('ready');
    expect(f.nodes[0].startCalls).toHaveLength(0);
    expect(ctx.sources).toHaveLength(count);
    expect(listener).not.toHaveBeenCalled();
  });

  it('预备完成时正以 fallback 播放 → 原位重建升级为 stretch（位置连续）', async () => {
    const { ctx, player, f } = setup(60, { defer: true });
    await player.load(new ArrayBuffer(8));
    player.setRate(0.5);
    player.play();
    ctx.currentTime = 2; // 位置 1000ms（rate 0.5）
    expect(audioDebug.snapshot().timeStretchMode).toBe('fallback');
    const listener = vi.fn();
    player.clock.subscribe(listener);
    const serial = player.clock.seekSerial;

    f.releaseAll();
    await flush();

    expect(player.clock.seekSerial).toBe(serial);
    expect(listener).not.toHaveBeenCalled();
    expect(player.timeStretchState).toBe('ready');
    expect(audioDebug.snapshot().timeStretchMode).toBe('stretch');
    // 重建 = 旧源淡出停 + node.start 于当前位置 1000ms
    const node = f.nodes[0];
    expect(node.startCalls).toHaveLength(1);
    expect(node.startCalls[0].offset).toBeCloseTo(1, 3);
    expect(node.startCalls[0].when).toBe(2);
    expect(node.startCalls[0].rate).toBe(0.5);
    // 位置连续：再推进 1s × 0.5
    ctx.currentTime = 3;
    expect(player.clock.currentTime).toBe(1500);
  });
});

describe('stretch 句柄：时钟映射不变性 + 停止/播完路径', () => {
  async function playStretched(rate = 0.5, bufferDurationSec = 60) {
    const s = setup(bufferDurationSec);
    await s.player.load(new ArrayBuffer(8));
    s.player.setRate(rate);
    await flush();
    s.player.play();
    return s;
  }

  it('时钟公式与 BufferSource 路径一致：positionMs = anchor + Δctx × rate', async () => {
    const { ctx, player } = await playStretched(0.5);
    expect(player.clock.currentTime).toBe(0);
    ctx.currentTime = 2;
    expect(player.clock.currentTime).toBe(1000); // 2s × 0.5
    ctx.currentTime = 4.5;
    expect(player.clock.currentTime).toBe(2250);
  });

  it('播放中变速：原位重锚（stop 淡出 + node.start 于当前位置新 rate），位置连续', async () => {
    const { ctx, player, f } = await playStretched(0.5);
    ctx.currentTime = 2; // 位置 1000ms
    player.setRate(0.25);
    const node = f.nodes[0];
    expect(node.startCalls).toHaveLength(2);
    expect(node.startCalls[1]).toEqual({ when: 2, offset: 1, duration: undefined, rate: 0.25 });
    // 旧句柄先淡出；新句柄 start 清掉旧停止 timer（否则 10ms 后会误停同一 node）。
    const env = ctx.gains.find((g) => g.connectedTo === ctx.gains[0])!;
    expect(env.gain.setTargetCalls).toContainEqual({ value: 0, startTime: 2, timeConstant: TRACK_FADE_TIME_CONSTANT_S });
    expect(env.gain.setTargetCalls).toContainEqual({ value: 1, startTime: 2, timeConstant: TRACK_FADE_TIME_CONSTANT_S });
    await new Promise((r) => setTimeout(r, TRACK_STOP_DELAY_S * 1000 + 10));
    expect(node.stopCalls).toEqual([]);
    // 位置连续
    ctx.currentTime = 4;
    expect(player.clock.currentTime).toBe(1500); // 1000 + 2s × 0.25
    // 计数：同时活跃恒 1
    expect(audioDebug.snapshot().trackSourcesActive).toBe(1);
  });

  it('播放中 seek：旧句柄淡出停，node.start 于目标位置，时钟正确', async () => {
    const { ctx, player, f } = await playStretched(0.5);
    ctx.currentTime = 1;
    player.seek(30000);
    const node = f.nodes[0];
    expect(node.startCalls).toHaveLength(2);
    expect(node.startCalls[1].offset).toBeCloseTo(30, 3);
    expect(node.startCalls[1].rate).toBe(0.5);
    expect(player.clock.currentTime).toBe(30000);
    ctx.currentTime = 3;
    expect(player.clock.currentTime).toBe(31000); // 30000 + 2s × 0.5
  });

  it('pause：env 立即指数淡出；node.stop 由 JS 延迟 >10ms 后即时调用（不裸停）', async () => {
    const { ctx, player, f } = await playStretched(0.5);
    ctx.currentTime = 1.5;
    player.pause();
    const env = ctx.gains.find((g) => g.connectedTo === ctx.gains[0])!;
    expect(env.gain.setTargetCalls).toContainEqual({
      value: 0,
      startTime: 1.5,
      timeConstant: TRACK_FADE_TIME_CONSTANT_S,
    });
    const node = f.nodes[0];
    expect(node.stopCalls).toEqual([]); // 不是库侧未来 stop：调用 stop 当下不排节点停止
    await new Promise((r) => setTimeout(r, TRACK_STOP_DELAY_S * 1000 + 10));
    expect(node.stopCalls).toContain(1.5); // JS timer 到期后以当前 ctx 时刻即时停止
    // 哨兵 = 该句柄唯一 BufferSource，被 stop 且 onended 摘除
    const sentinel = ctx.sources[ctx.sources.length - 1];
    expect(sentinel.stopped).toBe(true);
    expect(sentinel.onended).toBeNull();
    expect(audioDebug.snapshot().trackSourcesActive).toBe(0);
  });

  it('自然播完（哨兵 onended）：时钟停在轨尾；loop 开 → 跳回 loopStart 以同 rate 续播', async () => {
    const { ctx, player, f } = setup(10); // 10s 轨
    await player.load(new ArrayBuffer(8));
    player.setLoop(true, 2000);
    player.setRate(0.5);
    await flush();
    player.seek(9000);
    player.play();
    ctx.currentTime = 2; // 位置 clamp 到 10000
    const sentinel = ctx.sources[ctx.sources.length - 1];
    // 哨兵预约停止时刻 = (10000-9000)/1000/0.5 = 2s
    expect(sentinel.stopArgs[0]).toBeCloseTo(2, 3);
    sentinel.onended?.(); // 哨兵到点 = 自然播完
    expect(player.clock.isPlaying).toBe(true);
    expect(player.clock.currentTime).toBe(2000);
    const node = f.nodes[0];
    // 哨兵回调同时即时停用旧节点（CPU 卫生），随后 loop 续播重新 start
    expect(node.stopCalls).toContain(2);
    const last = node.startCalls[node.startCalls.length - 1];
    expect(last.offset).toBeCloseTo(2, 3);
    expect(last.rate).toBe(0.5);
    expect(audioDebug.snapshot().trackSourcesActive).toBe(1);
  });

  it('rate 1 → 0.5 → 1 往返：路由随档切换（plain↔stretch），active 恒 ≤1', async () => {
    const { ctx, player, f } = setup();
    await player.load(new ArrayBuffer(8));
    await flush();
    player.play(); // rate 1 → plain
    expect(audioDebug.snapshot().timeStretchMode).toBe('off');
    player.setRate(0.5);
    await flush();
    expect(audioDebug.snapshot().timeStretchMode).toBe('stretch');
    expect(audioDebug.snapshot().trackSourcesActive).toBe(1);
    player.setRate(1);
    expect(audioDebug.snapshot().timeStretchMode).toBe('off');
    expect(audioDebug.snapshot().trackSourcesActive).toBe(1);
    const musicSrc = ctx.sources[ctx.sources.length - 1];
    expect(musicSrc.buffer).toBe(player.audioBuffer);
    expect(musicSrc.playbackRate.value).toBe(1);
    expect(f.nodes[0].startCalls).toHaveLength(1); // 只有 0.5 那一档走了 stretch
  });

  it('unload：stretch 节点释放（dropBuffers/disconnect），state=idle', async () => {
    const { player, f } = await playStretched(0.5);
    const node = f.nodes[0];
    player.unload();
    expect(player.timeStretchState).toBe('idle');
    expect(node.dropBuffersCalls).toBe(1);
    expect(node.disconnected).toBe(true);
  });

  it('dispose：播放中卸载停句柄 + 释放节点，active 回 0', async () => {
    const { player, f } = await playStretched(0.5);
    player.dispose();
    expect(audioDebug.snapshot().trackSourcesActive).toBe(0);
    expect(f.nodes[0].disconnected).toBe(true);
  });

  it('releaseAudioNodes 后保留 buffer 重挂再播：自动重建 stretch 并恢复不变调', async () => {
    const { player, f } = await playStretched(0.5);
    const firstNode = f.nodes[0];
    player.releaseAudioNodes();
    expect(player.timeStretchState).toBe('idle');
    expect(firstNode.disconnected).toBe(true);

    // 未重新 load，直接继续播放 → 应惰性重建 stretch 并在就绪后无缝切换
    player.play();
    await flush();
    expect(player.timeStretchState).toBe('ready');
    expect(f.nodes).toHaveLength(2);
    expect(audioDebug.snapshot().timeStretchMode).toBe('stretch');
    expect(f.nodes[1].startCalls.length).toBeGreaterThanOrEqual(1);
    expect(f.nodes[1].startCalls.at(-1)?.rate).toBe(0.5);
  });

  it('直接调用 player.clock.setRate（暂停与播放中）也能按需触发 stretch 预备并升级', async () => {
    const { player, f } = setup();
    await player.load(new ArrayBuffer(8));
    expect(player.timeStretchState).toBe('idle');

    // 暂停中直接通过 clock.setRate 变速（EditorView 路径）
    player.clock.setRate(0.75);
    await flush();
    expect(player.timeStretchState).toBe('ready');
    expect(f.nodes).toHaveLength(1);
    player.dispose();

    // 播放中从 1× 直接通过 clock.setRate 变速并无缝切到 stretch
    const s2 = setup();
    await s2.player.load(new ArrayBuffer(8));
    s2.player.play();
    expect(s2.player.timeStretchState).toBe('idle');
    s2.player.clock.setRate(0.75);
    await flush();
    expect(s2.player.timeStretchState).toBe('ready');
    expect(audioDebug.snapshot().timeStretchMode).toBe('stretch');
    expect(s2.f.nodes[0].startCalls.at(-1)?.rate).toBe(0.75);
    s2.player.dispose();
  });
});
