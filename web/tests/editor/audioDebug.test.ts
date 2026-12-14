// audio/debugAudio.ts（DEV instrumentation）+ 爆音排查回归测试：
// ① 计数契约（start/stop/ended 平衡、不为负、snapshot/reset）；
// ② TrackPlayer 播放全路径 trackSourcesActive 恒 ≤1（play/pause×5、播放中 seek/rate），
//    dispose 停掉活跃 source（StrictMode/卸载不泄漏 → 相位叠加防爆）；
// ③ SampleCache playSample/stopAll/淘汰 计数平衡；
// ④ scheduler 双驱动（rAF + setInterval 交错调用同一实例）排程幂等、游标单调。

import { beforeEach, describe, expect, it } from 'vitest';
import { audioDebug } from '@/editor/audio/debugAudio';
import {
  TrackPlayer,
  type AudioBufferLike,
  type AudioContextLike,
  type BufferSourceLike,
  type GainNodeLike,
  type WaveShaperLike,
} from '@/editor/audio/trackPlayer';
import type { EditorClockLike } from '@/editor/core/editorClock';
import type { HitSoundEvent } from '@/editor/hitsound/eventTable';
import { SampleCache } from '@/editor/hitsound/sampleCache';
import { SampleResolver } from '@/editor/hitsound/sampleResolver';
import { HitSoundScheduler } from '@/editor/hitsound/scheduler';

class FakeParam {
  value = 1;
  setTargetAtTime(): void {}
}
class FakeSource implements BufferSourceLike {
  buffer: AudioBufferLike | null = null;
  playbackRate = new FakeParam();
  started = false;
  stopped = false;
  onended: (() => void) | null = null;
  connect(): void {}
  disconnect(): void {}
  start(): void {
    this.started = true;
  }
  stop(): void {
    this.stopped = true;
  }
}
class FakeGain implements GainNodeLike {
  gain = new FakeParam();
  connect(): void {}
}
class FakeShaper implements WaveShaperLike {
  curve: Float32Array | null = null;
  oversample = 'none';
  connect(): void {}
}
class FakeContext implements AudioContextLike {
  currentTime = 10;
  state = 'running';
  readonly destination = {};
  readonly sources: FakeSource[] = [];
  resume(): Promise<unknown> {
    return Promise.resolve();
  }
  createBufferSource(): FakeSource {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
  createGain(): FakeGain {
    return new FakeGain();
  }
  createWaveShaper(): FakeShaper {
    return new FakeShaper();
  }
  decodeAudioData(): Promise<AudioBufferLike> {
    return Promise.resolve({
      duration: 60,
      sampleRate: 44100,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(4),
    });
  }
}
class FakeClock implements EditorClockLike {
  isPlaying = false;
  currentTime = 0;
  private readonly listeners = new Set<() => void>();
  play(): void {
    this.isPlaying = true;
    this.emit();
  }
  pause(): void {
    this.isPlaying = false;
    this.emit();
  }
  seek(t: number): void {
    this.currentTime = t;
    this.emit();
  }
  subscribe(l: () => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  emit(): void {
    for (const l of this.listeners) l();
  }
}

function makePlayer() {
  const ctx = new FakeContext();
  const player = new TrackPlayer({ context: ctx });
  player.loadBuffer({ duration: 60, sampleRate: 44100, numberOfChannels: 1, getChannelData: () => new Float32Array(4) });
  return { ctx, player };
}

function event(time: number): HitSoundEvent {
  return {
    time,
    objectId: `o${time}`,
    kind: 'circle',
    samples: [{ name: 'hitnormal', bank: 'normal', customIndex: 0, volume: 100, layered: false }],
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => audioDebug.reset());

describe('audioDebug 计数契约', () => {
  it('start/stop 平衡、不为负、snapshot/reset 正确', () => {
    audioDebug.trackSourceStarted();
    audioDebug.trackSourceStarted();
    expect(audioDebug.snapshot().trackSourcesActive).toBe(2);
    audioDebug.trackSourceStopped();
    audioDebug.trackSourceStopped();
    audioDebug.trackSourceStopped(); // 多余 stop 钳到 0
    expect(audioDebug.snapshot().trackSourcesActive).toBe(0);
    expect(audioDebug.snapshot().trackSourcesStarted).toBe(2);
    audioDebug.reset();
    expect(audioDebug.snapshot().trackSourcesStarted).toBe(0);
  });
});

describe('TrackPlayer：活跃 source 计数（播放各路径恒 ≤1）', () => {
  it('play → active=1；pause → 0；快速 Play-Pause×5 不累积', () => {
    const { player } = makePlayer();
    for (let i = 0; i < 5; i++) {
      player.play();
      expect(audioDebug.snapshot().trackSourcesActive).toBe(1);
      player.pause();
      expect(audioDebug.snapshot().trackSourcesActive).toBe(0);
    }
    expect(audioDebug.snapshot().trackSourcesStarted).toBe(5);
  });

  it('播放中 seek / setRate：旧源停新源起，active 恒为 1', () => {
    const { ctx, player } = makePlayer();
    player.play();
    player.seek(5000);
    expect(audioDebug.snapshot().trackSourcesActive).toBe(1);
    player.setRate(1.5);
    expect(audioDebug.snapshot().trackSourcesActive).toBe(1);
    player.seek(10000);
    expect(audioDebug.snapshot().trackSourcesActive).toBe(1);
    expect(ctx.sources).toHaveLength(4); // play + seek + rate + seek
    expect(ctx.sources.filter((s) => s.stopped)).toHaveLength(3);
    player.pause();
    expect(audioDebug.snapshot().trackSourcesActive).toBe(0);
  });

  it('dispose：播放中卸载停掉活跃 source（StrictMode/卸载不泄漏）', () => {
    const { ctx, player } = makePlayer();
    player.play();
    expect(audioDebug.snapshot().trackSourcesActive).toBe(1);
    player.dispose();
    expect(audioDebug.snapshot().trackSourcesActive).toBe(0);
    expect(audioDebug.snapshot().trackPlayersAlive).toBe(0);
    expect(ctx.sources[0].stopped).toBe(true);
  });

  it('自然播完：onended 回收计数（active 回 0）', () => {
    const { ctx, player } = makePlayer();
    player.play();
    expect(audioDebug.snapshot().trackSourcesActive).toBe(1);
    ctx.sources[0].onended?.(); // 模拟自然结束
    expect(audioDebug.snapshot().trackSourcesActive).toBe(0);
  });
});

describe('SampleCache：voice 计数平衡', () => {
  it('playSample/stopAll/自然结束 计数不泄漏', () => {
    const ctx = new FakeContext();
    const cache = new SampleCache({ context: ctx, fetcher: () => Promise.resolve(new ArrayBuffer(8)) });
    const buf: AudioBufferLike = { duration: 0.5, sampleRate: 44100, numberOfChannels: 1, getChannelData: () => new Float32Array(4) };
    cache.playSample(buf);
    cache.playSample(buf);
    expect(audioDebug.snapshot().sampleSourcesActive).toBe(2);
    ctx.sources[0].onended?.(); // 自然结束一个
    expect(audioDebug.snapshot().sampleSourcesActive).toBe(1);
    cache.stopAll();
    expect(audioDebug.snapshot().sampleSourcesActive).toBe(0);
  });
});

describe('HitSoundScheduler：rAF + setInterval 双驱动幂等', () => {
  it('两个驱动源交错 update 同一实例：事件不重复排程、游标单调', async () => {
    const ctx = new FakeContext();
    const clock = new FakeClock();
    const cache = new SampleCache({ context: ctx, fetcher: () => Promise.resolve(new ArrayBuffer(8)) });
    const scheduler = new HitSoundScheduler({ clock, cache, resolver: new SampleResolver(), context: ctx });
    scheduler.setEvents([event(1000), event(1100), event(1200), event(1300)]);
    clock.seek(950);
    clock.play();

    // rAF 驱动与 100ms interval 驱动交错（同区间反复调用 = EditorView 现状）。
    scheduler.update(); // rAF
    scheduler.update(); // interval
    scheduler.update(); // rAF 下一帧
    await flush();
    expect(ctx.sources).toHaveLength(3); // (950, 1200] 窗口内 3 事件各排一次
    expect(scheduler.scheduledTotal).toBe(3);

    const cursorAfterFirst = audioDebug.snapshot().schedulerCursor;
    clock.currentTime = 1100; // 播放推进，双驱动继续交错（1300 进入窗口）
    scheduler.update();
    scheduler.update();
    scheduler.update();
    await flush();
    expect(ctx.sources).toHaveLength(4); // 1300 排入，无重复
    expect(audioDebug.snapshot().schedulerCursor).toBeGreaterThanOrEqual(cursorAfterFirst);
  });
});
