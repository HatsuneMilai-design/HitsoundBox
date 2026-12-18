// hitsound/scheduler.ts 测试：注入假 AudioContext + 假时钟 + 真 SampleCache（假 fetcher）。
// 覆盖：lookahead 窗口排程与 when 换算、幂等（同区间不重复）、seek/pause 静音清游标、
// rate 联动换算、缺失样本跳过、代际失效（异步 decode 落地前 reset 不播放）。

import { describe, expect, it } from 'vitest';
import type {
  AudioBufferLike,
  AudioContextLike,
  BufferSourceLike,
  GainNodeLike,
  WaveShaperLike,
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
  startArgs: { when: number; offset: number } | null = null;
  stopped = false;
  onended: (() => void) | null = null;
  connect(): void {}
  disconnect(): void {}
  start(when: number, offset = 0): void {
    this.startArgs = { when, offset };
  }
  stop(): void {
    this.stopped = true;
    this.onended?.();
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
      duration: 0.5,
      sampleRate: 44100,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(4),
    });
  }
}

class FakeClock implements EditorClockLike {
  isPlaying = false;
  currentTime = 0;
  seekSerial = 0;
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
    this.seekSerial++;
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

function event(time: number, name = 'hitnormal'): HitSoundEvent {
  return {
    time,
    objectId: `o${time}`,
    kind: 'circle',
    samples: [{ name: name as 'hitnormal', bank: 'normal', customIndex: 0, volume: 100, layered: false }],
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
it('文件表解析到新ObjectURL时，事件规格相同也撤回旧未来voice', async () => {
  const ctx = new FakeContext(), clock = new FakeClock(), cache = new SampleCache({ context: ctx, fetcher: async () => new ArrayBuffer(8) });
  let url = 'blob:first';
  const resolver = new SampleResolver({ getSampleFile: () => ({ kind: 'embedded', filename: 'normal-hitnormal.wav' }), getEmbeddedUrl: () => url });
  const scheduler = new HitSoundScheduler({ context: ctx, clock, cache, resolver });
  const events = [event(200)]; events[0].samples[0].customIndex = 1;
  scheduler.setEvents(events); clock.seek(100); clock.play(); scheduler.update(); await flush();
  const old = ctx.sources[0]; url = 'blob:replacement'; scheduler.setEvents(events); expect(old.stopped).toBe(true);
  scheduler.update(); await flush(); expect(ctx.sources).toHaveLength(2); scheduler.dispose();
});
it('播放中换表取消旧未来voice及迟到解码，已出声voice自然放完', async () => {
  const { ctx, clock, scheduler } = setup();
  scheduler.setEvents([event(100), event(300)]); clock.seek(100); clock.play(); scheduler.update(); await flush();
  const old = [...ctx.sources]; expect(old).toHaveLength(2);
  scheduler.setEvents([event(300, 'hitclap')]);
  expect(old[0].stopped).toBe(false); expect(old[1].stopped).toBe(true);
  scheduler.update(); await flush(); expect(ctx.sources).toHaveLength(3); scheduler.dispose();
});

function setup(opts: { rate?: () => number; lookaheadMs?: number } = {}) {
  const ctx = new FakeContext();
  const clock = new FakeClock();
  const cache = new SampleCache({ context: ctx, fetcher: () => Promise.resolve(new ArrayBuffer(8)) });
  const resolver = new SampleResolver();
  const scheduler = new HitSoundScheduler({
    clock,
    cache,
    resolver,
    context: ctx,
    playbackRate: opts.rate,
    lookaheadMs: opts.lookaheadMs,
  });
  return { ctx, clock, cache, resolver, scheduler };
}

describe('HitSoundScheduler：lookahead 排程', () => {
  it('播放中把未来 250ms 窗口内事件排到 ctx 时间线（when 换算正确）', async () => {
    const { ctx, clock, scheduler } = setup();
    scheduler.setEvents([event(1000), event(1200), event(1300)]);
    clock.seek(1000);
    clock.play();
    scheduler.update();
    await flush();
    // 窗口 (1000, 1250]：1000/1200 命中，1300 不命中。
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.sources[0].startArgs?.when).toBeCloseTo(10); // 1000ms 即当前
    expect(ctx.sources[1].startArgs?.when).toBeCloseTo(10.2); // +200ms
    expect(scheduler.scheduledTotal).toBe(2);
  });

  it('同区间重复 update 不重复排程；时钟推进后窗口前移', async () => {
    const { ctx, clock, scheduler } = setup();
    scheduler.setEvents([event(1000), event(1300)]);
    clock.seek(900);
    clock.play();
    scheduler.update();
    scheduler.update();
    await flush();
    expect(ctx.sources).toHaveLength(1); // 只有 1000

    clock.currentTime = 1200; // 播放推进（无事件，模拟 rAF 逐帧采样）
    scheduler.update();
    await flush();
    expect(ctx.sources).toHaveLength(2); // 1300 进入 (1200, 1450]
  });

  it('暂停时不排程', async () => {
    const { ctx, clock, scheduler } = setup();
    scheduler.setEvents([event(1000)]);
    clock.seek(900); // 未 play
    scheduler.update();
    await flush();
    expect(ctx.sources).toHaveLength(0);
  });

  it('rate 联动：when = ctxNow + (event − now)/rate', async () => {
    const { ctx, clock, scheduler } = setup({ rate: () => 2 });
    scheduler.setEvents([event(1200)]);
    clock.seek(1000);
    clock.play();
    scheduler.update();
    await flush();
    expect(ctx.sources[0].startArgs?.when).toBeCloseTo(10.1); // 200ms / 2
  });
});

describe('HitSoundScheduler：暂停 / seek 时已开始的音效放完（2026-10-08，ppy PausableSkinnableSound）', () => {
  it('pause：已开始出声的 voice 不停，未来已排程的停', async () => {
    const { ctx, clock, scheduler } = setup();
    scheduler.setEvents([event(1000), event(1150)]);
    clock.seek(950);
    clock.play();
    scheduler.update();
    await flush();
    expect(ctx.sources).toHaveLength(2); // 1000 → when 10.05、1150 → when 10.2
    ctx.currentTime = 10.1; // 1000 那个已开始出声
    clock.pause();
    expect(ctx.sources[0].stopped).toBe(false);
    expect(ctx.sources[1].stopped).toBe(true);
  });

  it('seek：同样只取消未开始的', async () => {
    const { ctx, clock, scheduler } = setup();
    scheduler.setEvents([event(1000), event(1150)]);
    clock.seek(950);
    clock.play();
    scheduler.update();
    await flush();
    ctx.currentTime = 10.1;
    clock.seek(5000);
    expect(ctx.sources[0].stopped).toBe(false);
    expect(ctx.sources[1].stopped).toBe(true);
  });

  it('dispose（组件卸载）仍全部静音', async () => {
    const { ctx, clock, scheduler } = setup();
    scheduler.setEvents([event(1000)]);
    clock.seek(950);
    clock.play();
    scheduler.update();
    await flush();
    ctx.currentTime = 10.1;
    scheduler.dispose();
    expect(ctx.sources[0].stopped).toBe(true);
  });
});

describe('HitSoundScheduler：seek/暂停静音', () => {
  it('seek 清空已排程 voice（stop）并重锚游标', async () => {
    const { ctx, clock, scheduler } = setup();
    scheduler.setEvents([event(1000), event(2000)]);
    clock.seek(900);
    clock.play();
    scheduler.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.sources[0].stopped).toBe(false);

    clock.seek(1990); // seek 事件 → reset
    expect(ctx.sources[0].stopped).toBe(true);
    scheduler.update();
    await flush();
    expect(ctx.sources).toHaveLength(2); // 2000 从新游标排程
    expect(ctx.sources[1].stopped).toBe(false);
  });

  it('pause → 已排程 voice 停止，resume 后从当前位置继续排', async () => {
    const { ctx, clock, scheduler } = setup();
    scheduler.setEvents([event(1000), event(1100)]);
    clock.seek(900);
    clock.play();
    scheduler.update();
    await flush();
    clock.pause();
    expect(ctx.sources.every((s) => s.stopped)).toBe(true);

    // 恢复播放（仍在 900..）：pause 期间未来得及播放的事件重新排程。
    clock.seek(950);
    clock.play();
    scheduler.update();
    await flush();
    expect(ctx.sources).toHaveLength(4);
    expect(ctx.sources[2].stopped).toBe(false);
  });

  it('事件恰在当前时刻：pause 后立即 resume/update 不重复排同一 voice', async () => {
    const { ctx, clock, scheduler } = setup();
    scheduler.setEvents([event(1000)]);
    clock.seek(1000);
    clock.play();
    scheduler.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);
    const first = ctx.sources[0];
    expect(first.stopped).toBe(false);

    clock.pause();
    clock.play();
    scheduler.update();
    await flush();
    expect(ctx.sources).toHaveLength(1); // 已开始的同一事件不再排第二层
    expect(first.stopped).toBe(false);
    expect(scheduler.duplicateScheduled).toBe(0);
  });

  it('暂停期间换表：恢复播放时回退 1ms，当前时刻的新事件仍能排程', async () => {
    const { ctx, clock, scheduler } = setup();
    clock.seek(1000);
    clock.play();
    scheduler.update(); // 空表
    await flush();
    clock.pause();

    scheduler.setEvents([event(1000)]);
    clock.play();
    scheduler.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.sources[0].startArgs?.when).toBeCloseTo(10);
  });

  it('播放中 seek 后同帧换表：目标时刻事件仍排程', async () => {
    const { ctx, clock, scheduler } = setup();
    scheduler.setEvents([event(2000)]);
    clock.seek(1000); clock.play(); scheduler.update(); await flush();
    clock.seek(2000);
    scheduler.setEvents([event(2000, 'hitclap')]);
    scheduler.update(); await flush();
    expect(ctx.sources.some(s => s.startArgs?.when === 10 && !s.stopped)).toBe(true);
  });

  it('暂停在事件上修改音效后恢复：已有事件不重复叠音', async () => {
    const { ctx, clock, scheduler } = setup();
    scheduler.setEvents([event(1000)]);
    clock.seek(1000); clock.play(); scheduler.update(); await flush();
    expect(ctx.sources).toHaveLength(1);
    const first = ctx.sources[0];
    clock.pause();
    scheduler.setEvents([event(1000, 'hitclap')]); // 表变化，但当前时刻已有事件
    clock.play(); scheduler.update(); await flush();
    expect(ctx.sources).toHaveLength(1);
    expect(first.stopped).toBe(false);
  });

  it('暂停中 seek 到事件时刻后恢复：仍能播目标事件', async () => {
    const { ctx, clock, scheduler } = setup();
    scheduler.setEvents([event(1000)]);
    clock.seek(900);
    clock.play();
    scheduler.update();
    await flush();
    expect(ctx.sources).toHaveLength(1); // 1000 已提前排程（尚未出声）

    clock.pause(); // 取消未出声 voice
    clock.seek(1000); // 暂停中 scrub 到目标事件
    clock.play();
    scheduler.update();
    await flush();
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.sources[1].stopped).toBe(false);
    expect(ctx.sources[1].startArgs?.when).toBeCloseTo(10); // seek 目标时刻的事件仍排程
  });

  it('播放中 seek 后立即 pause/play：目标时刻事件仍排程', async () => {
    const { ctx, clock, scheduler } = setup();
    scheduler.setEvents([event(2000)]);
    clock.seek(1000); clock.play(); scheduler.update(); await flush();
    clock.seek(2000); // 播放中 seek
    clock.pause();    // 下一次 update 前立即暂停
    clock.play();
    scheduler.update(); await flush();
    expect(ctx.sources.some(s => s.startArgs?.when === 10 && !s.stopped)).toBe(true);
    expect(scheduler.duplicateScheduled).toBe(0);
  });

  it('代际失效：reset 后才完成的 decode 不播放', async () => {
    const ctx = new FakeContext();
    const clock = new FakeClock();
    let releaseDecode: ((b: AudioBufferLike) => void) | null = null;
    const cache = new SampleCache({
      context: ctx,
      fetcher: () => Promise.resolve(new ArrayBuffer(8)),
    });
    ctx.decodeAudioData = () =>
      new Promise((resolve) => {
        releaseDecode = resolve;
      });
    const scheduler = new HitSoundScheduler({ clock, cache, resolver: new SampleResolver(), context: ctx });
    scheduler.setEvents([event(1000)]);
    clock.seek(900);
    clock.play();
    scheduler.update();
    await flush(); // fetcher 落地 → decodeAudioData 已调用（pending）
    expect(releaseDecode).not.toBeNull();
    expect(scheduler.scheduledTotal).toBe(0);

    clock.pause(); // reset：代际 +1
    releaseDecode!({
      duration: 0.5,
      sampleRate: 44100,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(4),
    });
    await flush();
    expect(ctx.sources).toHaveLength(0);
    expect(scheduler.scheduledTotal).toBe(0);
  });
});

describe('HitSoundScheduler：缺失样本与换表', () => {
  it('resolver 缺失 → 跳过排程并计入缺失清单', async () => {
    const { ctx, clock, resolver, scheduler } = setup();
    const ev = event(1000);
    ev.samples[0].name = 'hitflourish' as 'hitnormal'; // 官方清单外
    scheduler.setEvents([ev]);
    clock.seek(900);
    clock.play();
    scheduler.update();
    await flush();
    expect(ctx.sources).toHaveLength(0);
    expect(resolver.missing.length).toBeGreaterThan(0);
  });

  it('setEvents 触发展望内 URL 预取（decode 提前发生）', async () => {
    const { clock, scheduler } = setup();
    scheduler.setEvents([event(1000), event(2000)]);
    await flush();
    // 预取已入缓存：播放排程时 get() 立即有结果。
    clock.seek(900);
    clock.play();
    scheduler.update();
    await flush();
    expect(scheduler.scheduledTotal).toBe(1);
  });
});

it('暂停只预取附近，重复换表不取数，跳转后改为预热目标附近', async () => {
  const { clock, cache, scheduler } = setup();
  const events = Array.from({ length: 256 }, (_, i) => {
    const e = event(i * 500);
    e.samples[0].sampleRef = { entryKey: '/community/1|' + i + '.wav' };
    return e;
  });
  scheduler.setEvents(events);
  expect(cache.fetchedCount).toBe(4);
  await flush();
  expect(cache.fetchedCount).toBe(11);
  scheduler.setEvents([...events]);
  await flush();
  expect(cache.fetchedCount).toBe(11);
  clock.seek(125000);
  await flush();
  expect(cache.fetchedCount).toBe(17);
  scheduler.dispose();
  cache.disconnectBus();
});
