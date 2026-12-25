// audio/trackPlayer.ts 测试：注入假 AudioContext（无 Web Audio 的 node 环境）。
// 覆盖：decode 防 detach 复制、惰性 resume、增益/变速接线、loop 回跳、双 load 竞态、
// 主 gain 经主总线 limiter 输出（防爆音）、source 停止统一淡出路径（不裸停）。

import { describe, expect, it, vi } from 'vitest';
import { getMasterBus } from '@/editor/audio/outputBus';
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
  connectedTo: unknown = null;
  startArgs: { when: number; offset: number } | null = null;
  stopped = false;
  stopArgs: number[] = [];
  disconnected = false;
  onended: (() => void) | null = null;

  connect(node: unknown): void {
    this.connectedTo = node;
  }

  disconnect(): void {
    this.disconnected = true;
  }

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

  connect(node: unknown): void {
    this.connectedTo = node;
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
  resumeCalls = 0;
  decodeCalls: ArrayBuffer[] = [];
  nextBuffer: AudioBufferLike | null = null;
  failDecode = false;

  resume(): Promise<void> {
    this.resumeCalls++;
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

  decodeAudioData(data: ArrayBuffer): Promise<AudioBufferLike> {
    this.decodeCalls.push(data);
    if (this.failDecode) return Promise.reject(new Error('decode failed'));
    return Promise.resolve(this.nextBuffer ?? makeFakeBuffer(60));
  }
}

function setup(bufferDurationSec = 60) {
  const ctx = new FakeAudioContext();
  ctx.nextBuffer = makeFakeBuffer(bufferDurationSec);
  const player = new TrackPlayer({ context: ctx });
  return { ctx, player };
}

describe('TrackPlayer.play 异步恢复', () => {
  function suspended() {
    const { ctx, player } = setup(5);
    player.loadBuffer(ctx.nextBuffer!);
    ctx.state = 'suspended';
    const finish: Array<() => void> = [];
    ctx.resume = () => new Promise<void>(resolve => finish.push(resolve));
    return { ctx, player, finish };
  }

  it('BufferSource 从时钟锚点起播', () => {
    const { ctx, player } = setup(5);
    player.loadBuffer(ctx.nextBuffer!);
    ctx.currentTime = 2;
    player.seek(500);
    player.play();
    expect(ctx.sources[0].startArgs).toEqual({ when: 2, offset: 0.5 });
  });

  it('恢复后按当前位置静默重锚一次', async () => {
    const { ctx, player, finish } = suspended();
    ctx.currentTime = 2;
    player.seek(500);
    player.play();
    expect(finish).toHaveLength(1);
    expect(ctx.sources).toHaveLength(1);
    const serial = player.clock.seekSerial;
    const listener = vi.fn();
    player.clock.subscribe(listener);
    ctx.state = 'running';
    ctx.currentTime = 2.25;
    finish[0]();
    await Promise.resolve();
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.sources[0].stopped).toBe(true);
    expect(ctx.sources[1].startArgs).toEqual({ when: 2.25, offset: 0.75 });
    expect(player.clock.currentTime).toBe(750);
    expect(player.clock.seekSerial).toBe(serial);
    expect(listener).not.toHaveBeenCalled();
  });

  it.each(['pause', 'suspended', 'closed'])('resume 完成时为 %s 不重建', async state => {
    const { ctx, player, finish } = suspended();
    player.play();
    if (state === 'pause') player.pause();
    ctx.state = state === 'pause' ? 'running' : state;
    finish[0]();
    await Promise.resolve();
    expect(ctx.sources).toHaveLength(1);
    expect(player.clock.isPlaying).toBe(state !== 'pause');
  });

  it('resume 被拒绝时保持现有源，不触发重锚', async () => {
    const { ctx, player } = suspended();
    ctx.resume = () => Promise.reject(new Error('resume failed'));
    player.play();
    await Promise.resolve();
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.sources[0].stopped).toBe(false);
  });

  it.each([0, 1])('快速暂停再播放，第 %i 个 resume 先完成也只有新请求可重锚', async first => {
    const { ctx, player, finish } = suspended();
    player.play();
    player.pause();
    player.play();
    expect(finish).toHaveLength(2);
    ctx.state = 'running';
    finish[first]();
    await Promise.resolve();
    expect(ctx.sources).toHaveLength(first === 0 ? 2 : 3);
    finish[1 - first]();
    await Promise.resolve();
    expect(ctx.sources).toHaveLength(3);
    expect(ctx.sources[2].stopped).toBe(false);
  });

  it('旧 resume 完成前已通过时钟暂停并在 running 下再播，不干扰新源', async () => {
    const { ctx, player, finish } = suspended();
    player.play();
    player.clock.pause();
    ctx.state = 'running';
    player.clock.play();
    finish[0]();
    await Promise.resolve();
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.sources[1].stopped).toBe(false);
  });
});

describe('TrackPlayer.load / unload', () => {
  it('带21ms偏移自然结束后首次重播从头开始；手动seek仍按目标播放', async () => {
    const { ctx, player } = setup(1); await player.load(new ArrayBuffer(1)); player.setAudioOffset(21);
    player.play(); ctx.currentTime = .979; ctx.sources.at(-1)!.onended?.();
    expect(player.clock.currentTime).toBe(979); player.play();
    expect(ctx.sources.at(-1)!.startArgs?.offset).toBe(.021);
    player.pause(); player.clock.seek(300); player.play();
    expect(ctx.sources.at(-1)!.startArgs?.offset).toBe(.321); player.dispose();
  });
  it('load：decodeAudioData 收到的是 slice 副本（防 detach），解码一次常驻', async () => {
    const { ctx, player } = setup(120);
    const original = new ArrayBuffer(1024);
    await player.load(original);

    expect(ctx.decodeCalls).toHaveLength(1);
    expect(ctx.decodeCalls[0]).not.toBe(original); // slice(0) 复制
    expect(ctx.decodeCalls[0].byteLength).toBe(1024);
    expect(player.playerState).toBe('ready');
    expect(player.durationMs).toBeCloseTo(120000);
    expect(player.audioBuffer).not.toBeNull();
  });

  it('decode 失败 → error 状态并向上抛', async () => {
    const { ctx, player } = setup();
    ctx.failDecode = true;
    await expect(player.load(new ArrayBuffer(8))).rejects.toThrow('decode failed');
    expect(player.playerState).toBe('error');
  });

  it('loadBuffer：合成音频直接装载（跳过 decode）', () => {
    const { ctx, player } = setup();
    player.loadBuffer(makeFakeBuffer(30));
    expect(player.playerState).toBe('ready');
    expect(player.durationMs).toBeCloseTo(30000);
    expect(ctx.decodeCalls).toHaveLength(0);
  });

  it('prepareAudio：准备新音轨只复制解码，保留旧播放/音量/循环/时钟，交由调用者同步安装', async () => {
    const { ctx, player } = setup(); const oldBuffer = makeFakeBuffer(90); const nextBuffer = makeFakeBuffer(30);
    player.loadBuffer(oldBuffer); player.seek(1234); player.setVolume(0.6); player.setLoop(true, 100); player.play();
    const time = player.clock.currentTime; const sources = ctx.sources.length; const original = new ArrayBuffer(16);
    let resolve!: (value: AudioBufferLike) => void;
    ctx.decodeAudioData = (data) => { ctx.decodeCalls.push(data); return new Promise((done) => { resolve = done; }); };
    const prepared = player.prepareAudio(original);
    expect(ctx.decodeCalls[0]).not.toBe(original); expect(ctx.decodeCalls[0].byteLength).toBe(16);
    expect(player.audioBuffer).toBe(oldBuffer); expect(player.playerState).toBe('ready'); expect(player.clock.isPlaying).toBe(true);
    resolve(nextBuffer); expect(await prepared).toBe(nextBuffer);
    expect(player.audioBuffer).toBe(oldBuffer); expect(player.clock.currentTime).toBe(time); expect(player.clock.isPlaying).toBe(true);
    expect(ctx.sources).toHaveLength(sources); expect(player.volumeLevel).toBe(0.6); expect(player.isLooping).toBe(true); expect(player.loopStart).toBe(100);
    player.loadBuffer(nextBuffer); expect(player.audioBuffer).toBe(nextBuffer); expect(player.clock.isPlaying).toBe(false); expect(player.clock.currentTime).toBe(0);
  });

  it('prepareAudio 失败不清空旧音轨、不暂停或切换播放器错误态', async () => {
    const { ctx, player } = setup(); const oldBuffer = makeFakeBuffer(90); player.loadBuffer(oldBuffer); player.play(); ctx.failDecode = true;
    await expect(player.prepareAudio(new ArrayBuffer(8))).rejects.toThrow('decode failed');
    expect(player.audioBuffer).toBe(oldBuffer); expect(player.playerState).toBe('ready'); expect(player.clock.isPlaying).toBe(true);
  });

  it('unload：释放 buffer 回到 empty，时钟暂停归零', async () => {
    const { player } = setup();
    await player.load(new ArrayBuffer(8));
    player.seek(5000);
    player.play();
    player.unload();
    expect(player.playerState).toBe('empty');
    expect(player.audioBuffer).toBeNull();
    expect(player.clock.isPlaying).toBe(false);
    expect(player.clock.currentTime).toBe(0);
  });

  it('双 load 竞态：先发起的慢 decode 被丢弃', async () => {
    const ctx = new FakeAudioContext();
    const player = new TrackPlayer({ context: ctx });
    const slow = makeFakeBuffer(10);
    const fast = makeFakeBuffer(20);
    let resolveSlow: ((b: AudioBufferLike) => void) | null = null;
    ctx.decodeAudioData = (data: ArrayBuffer) => {
      ctx.decodeCalls.push(data);
      if (ctx.decodeCalls.length === 1) {
        return new Promise((resolve) => {
          resolveSlow = resolve;
        });
      }
      return Promise.resolve(fast);
    };

    const p1 = player.load(new ArrayBuffer(8));
    const p2 = player.load(new ArrayBuffer(8));
    await p2;
    resolveSlow!(slow);
    await p1;
    expect(player.playerState).toBe('ready');
    expect(player.durationMs).toBeCloseTo(20000); // 后者生效
  });
});

describe('TrackPlayer 播放接线（假音频图断言）', () => {
  it('play：source → 包络 gain → 主 gain → 主总线限幅器 → destination；offset 秒换算', async () => {
    const { ctx, player } = setup();
    await player.load(new ArrayBuffer(8));
    player.seek(1234);
    player.play();

    // gains[0]=主音量 gain，gains[1..3]=主总线 input/pre/post（惰性），gains[4]=本 source 包络 gain。
    expect(ctx.gains).toHaveLength(5);
    const [mainGain, busInput, pre, post, envGain] = ctx.gains;
    expect(busInput).toBe(getMasterBus(ctx).input);
    expect(busInput.connectedTo).toBe(pre);
    expect(pre.connectedTo).toBe(ctx.shapers[0]);
    expect(ctx.shapers[0].connectedTo).toBe(post);
    expect(post.connectedTo).toBe(ctx.destination);
    expect(mainGain.connectedTo).toBe(busInput);
    const src = ctx.sources[0];
    expect(src.buffer).toBe(player.audioBuffer);
    expect(src.connectedTo).toBe(envGain);
    expect(envGain.connectedTo).toBe(mainGain);
    expect(src.startArgs).toEqual({ when: 0, offset: 1.234 });
    expect(src.playbackRate.value).toBe(1);
  });

  it('AudioContext suspended → play 前 resume（用户手势语义）', async () => {
    const { ctx, player } = setup();
    await player.load(new ArrayBuffer(8));
    ctx.state = 'suspended';
    player.play();
    expect(ctx.resumeCalls).toBe(1);
  });

  it('stop = 暂停 + 回 0', async () => {
    const { ctx, player } = setup();
    await player.load(new ArrayBuffer(8));
    player.play();
    ctx.currentTime = 3; // +3000ms
    player.stop();
    expect(player.clock.isPlaying).toBe(false);
    expect(player.clock.currentTime).toBe(0);
  });

  it('时钟随 AudioContext.currentTime 走（ms = s × 1000）', async () => {
    const { ctx, player } = setup();
    await player.load(new ArrayBuffer(8));
    player.play();
    ctx.currentTime = 1.5;
    expect(player.clock.currentTime).toBe(1500);
  });

  it('volume：写入 gain（clamp 0..1），之后再建的图也用该值', async () => {
    const { ctx, player } = setup();
    await player.load(new ArrayBuffer(8));
    player.setVolume(2);
    expect(ctx.gains[0].gain.value).toBe(1);
    player.setVolume(0.3);
    expect(ctx.gains[0].gain.value).toBe(0.3);
    expect(player.volumeLevel).toBe(0.3);
  });

  it('volume：值不变不通知订阅方（2026-10-08 调音量卡顿：订阅方会整首重算波形）', async () => {
    const { player } = setup();
    await player.load(new ArrayBuffer(8));
    player.setVolume(0.5);
    let n = 0;
    player.subscribe(() => n++);
    player.setVolume(0.5);
    player.setVolume(0.5);
    expect(n).toBe(0);
    player.setVolume(0.4);
    expect(n).toBe(1);
  });

  it('rate：播放中变速重建 source（新 playbackRate、offset 连续），旧 source 淡出停止', async () => {
    const { ctx, player } = setup();
    await player.load(new ArrayBuffer(8));
    player.play();
    ctx.currentTime = 2; // 位置 2000ms
    player.setRate(0.5);
    expect(player.playbackRate).toBe(0.5);
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.sources[0].stopped).toBe(true);
    // 旧 source 不裸停：包络 gain 指数淡出（τ=2ms）+ stop 延迟 10ms。
    expect(ctx.gains[4].gain.setTargetCalls).toEqual([
      { value: 0, startTime: 2, timeConstant: TRACK_FADE_TIME_CONSTANT_S },
    ]);
    expect(TRACK_FADE_TIME_CONSTANT_S).toBeCloseTo(0.002);
    expect(ctx.sources[0].stopArgs).toEqual([2 + TRACK_STOP_DELAY_S]);
    expect(TRACK_STOP_DELAY_S).toBeCloseTo(0.01);
    expect(ctx.sources[1].playbackRate.value).toBe(0.5);
    expect(ctx.sources[1].startArgs?.offset).toBeCloseTo(2);

    ctx.currentTime = 3; // 又过 1s × 0.5
    expect(player.clock.currentTime).toBe(2500);
  });

  it('pause：当前 source 经包络淡出后延迟 stop（不裸停防爆音）', async () => {
    const { ctx, player } = setup();
    await player.load(new ArrayBuffer(8));
    player.play();
    ctx.currentTime = 1.5;
    player.pause();
    expect(ctx.sources[0].stopped).toBe(true);
    expect(ctx.gains[4].gain.setTargetCalls).toEqual([
      { value: 0, startTime: 1.5, timeConstant: TRACK_FADE_TIME_CONSTANT_S },
    ]);
    expect(ctx.sources[0].stopArgs).toEqual([1.5 + TRACK_STOP_DELAY_S]);
  });

  it('loop：到尾跳回 loopStart 继续播；关 loop → 停在末尾', async () => {
    const { ctx, player } = setup(10); // 10s 轨
    await player.load(new ArrayBuffer(8));
    player.setLoop(true, 2000);
    expect(player.isLooping).toBe(true);
    expect(player.loopStartMs).toBe(2000);

    player.seek(9000);
    player.play();
    ctx.currentTime = 2; // 位置 clamp 到 10000
    expect(player.clock.currentTime).toBe(10000);
    ctx.sources[ctx.sources.length - 1].onended?.(); // 自然播完
    expect(player.clock.isPlaying).toBe(true);
    expect(player.clock.currentTime).toBe(2000);
    // 新 source 从 loopStart 起
    expect(ctx.sources[ctx.sources.length - 1].startArgs?.offset).toBeCloseTo(2);

    player.setLoop(false);
    player.seek(9500);
    ctx.currentTime = 3; // 越过末尾
    ctx.sources[ctx.sources.length - 1].onended?.();
    expect(player.clock.isPlaying).toBe(false);
    expect(player.clock.currentTime).toBe(10000);
  });

  it('loopStart clamp 到 [0, duration]', async () => {
    const { player } = setup(10);
    await player.load(new ArrayBuffer(8));
    player.setLoop(true, 999999);
    expect(player.loopStartMs).toBe(10000);
  });

  it('subscribe：load/unload 状态变化通知', async () => {
    const { player } = setup();
    const seen: string[] = [];
    player.subscribe(() => seen.push(player.playerState));
    await player.load(new ArrayBuffer(8));
    player.unload();
    expect(seen).toEqual(['loading', 'ready', 'empty']);
  });

  it('play：iOS WebKit interrupted 状态同样触发 resume 并重新锚定 source', async () => {
    const { ctx, player } = setup();
    await player.load(new ArrayBuffer(8));
    ctx.state = 'interrupted';
    player.play();
    expect(ctx.resumeCalls).toBe(1);
    await Promise.resolve();
    expect(ctx.state).toBe('running');
    expect(player.clock.isPlaying).toBe(true);
  });
});
