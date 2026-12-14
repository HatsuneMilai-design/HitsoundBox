// 叠层（同一音效多层叠加）排查回归测试：scheduler 重复排程侦测（duplicateScheduled）
// 逐场景实测——连续播放（rate 0.5/1/1.5/2）/ 变速切换 / 滚轮 seek / scrub / loop 回绕 /
// 播放中编辑重建 / marathon 密段 / 无事件回跳保险。期望：任何场景同一事件不被排程两次。
//
// 根因（2026-10-06 定位）：update() 的「时钟回跳保险」把游标与未缩放的 lookaheadMs 比较，
// 而 horizon 用的是 lookaheadMs×rate——rate>1 时阈值虚高 250×(rate−1)ms，每帧误触回退
// （旧 voice 不停、代际不升）→ 同一事件按同一 when 重复 start → 多层叠加。
// 修复：保险阈值改用缩放后的 lookahead，且触发时执行完整 reset 语义（停 voice+代际失效）。
// 2026-10-08：reset 只取消未出声的 voice（when > 当时 ctx 时间），已出声的放完（用户要求「音效不随暂停停止」，
// ppy PausableSkinnableSound 同规则）——「旧 voice 全停」断言相应改为「未出声的停、已出声的不停」。

import { describe, expect, it } from 'vitest';
import type {
  AudioBufferLike,
  AudioContextLike,
  BufferSourceLike,
  GainNodeLike,
  WaveShaperLike,
} from '@/editor/audio/trackPlayer';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import type { EditorClockLike } from '@/editor/core/editorClock';
import { SetSliderSpanCountCommand } from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';
import { buildHitSoundEvents, type HitSoundEvent } from '@/editor/hitsound/eventTable';
import { SampleCache } from '@/editor/hitsound/sampleCache';
import { SampleResolver } from '@/editor/hitsound/sampleResolver';
import { HitSoundScheduler } from '@/editor/hitsound/scheduler';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';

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

/** 假时钟：与 AudioClock 同语义——事件（play/pause/seek）emit；advance 模拟 rAF 逐帧采样（无事件）。 */
class FakeClock implements EditorClockLike {
  isPlaying = false;
  currentTime = 0;
  seekSerial = 0;
  rate = 1;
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
    this.currentTime = Math.max(0, t);
    this.seekSerial++;
    this.emit();
  }
  /** 变速（AudioClock.setRate 同语义：发事件；排程侧经 playbackRate getter 读取）。 */
  setRate(r: number): void {
    this.rate = r;
    this.emit();
  }
  /** 播放推进（谱面 ms = realMs × rate；无事件，等价 rAF 采样主时钟公式）。 */
  advance(realMs: number): void {
    if (this.isPlaying) this.currentTime += realMs * this.rate;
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
    samples: [{ name: name as 'hitnormal', bank: 'normal', customIndex: 0, volume: 100, layered: false, via: 'explicit' }],
  };
}

/** 每 100ms 一个圈事件：[from, to]。 */
function denseEvents(from: number, to: number, step = 100): HitSoundEvent[] {
  const out: HitSoundEvent[] = [];
  for (let t = from; t <= to; t += step) out.push(event(t));
  return out;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const ctx = new FakeContext();
  const clock = new FakeClock();
  const cache = new SampleCache({ context: ctx, fetcher: () => Promise.resolve(new ArrayBuffer(8)) });
  const scheduler = new HitSoundScheduler({
    clock,
    cache,
    resolver: new SampleResolver(),
    context: ctx,
    playbackRate: () => clock.rate,
  });
  return { ctx, clock, cache, scheduler };
}

interface DriveEnv {
  ctx: FakeContext;
  clock: FakeClock;
  scheduler: HitSoundScheduler;
}

/** EditorView 双驱动仿真：rAF 每帧 update + 每 100ms setInterval 同帧紧随 update。
 *  每帧后 drain 微任务（真实浏览器帧间 promise 链落地；同步空转会被人造 stale 丢弃）。 */
async function runFrames(env: DriveEnv, realMs: number, fps = 60): Promise<void> {
  const frame = 1000 / fps;
  let t = 0;
  let nextInterval = 100;
  while (t < realMs - 1e-9) {
    t += frame;
    env.clock.advance(frame);
    env.ctx.currentTime += frame / 1000;
    env.scheduler.update(); // rAF
    if (t >= nextInterval) {
      env.scheduler.update(); // 100ms 兜底 interval
      nextInterval += 100;
    }
    await flush(); // 帧间微任务/宏任务落地（真实 rAF 节拍）
  }
}

/** 窗口内应排程事件数（游标区间 (from, to]）。 */
function inWindow(events: readonly HitSoundEvent[], from: number, to: number): number {
  return events.filter((e) => e.time > from && e.time <= to).length;
}

describe('叠层排查：连续播放不操作（双驱动）', () => {
  it('rate=1：同一事件不重复排程（对照组）', async () => {
    const env = setup();
    const events = denseEvents(1000, 5000);
    env.scheduler.setEvents(events);
    env.clock.seek(950);
    env.clock.play();
    await runFrames(env, 1000); // 推进 1000 谱面 ms；末帧 horizon = 1950+250
    await flush();
    expect(env.scheduler.duplicateScheduled).toBe(0);
    expect(env.ctx.sources).toHaveLength(inWindow(events, 950, 2200));
    expect(env.scheduler.scheduledTotal).toBe(env.ctx.sources.length);
  });

  it('rate=0.5：慢速不重复排程', async () => {
    const env = setup();
    const events = denseEvents(1000, 5000);
    env.scheduler.setEvents(events);
    env.clock.setRate(0.5);
    env.clock.seek(950);
    env.clock.play();
    await runFrames(env, 1000); // 推进 500 谱面 ms；末帧 horizon = 1450+125
    await flush();
    expect(env.scheduler.duplicateScheduled).toBe(0);
    expect(env.ctx.sources).toHaveLength(inWindow(events, 950, 1575));
  });

  it('rate=1.5：加速播放同一事件不重复排程（根因场景）', async () => {
    const env = setup();
    const events = denseEvents(1000, 5000);
    env.scheduler.setEvents(events);
    env.clock.setRate(1.5);
    env.clock.seek(950);
    env.clock.play();
    await runFrames(env, 1000); // 推进 1500 谱面 ms；末帧 horizon = 2450+375
    await flush();
    expect(env.scheduler.duplicateScheduled).toBe(0);
    expect(env.ctx.sources).toHaveLength(inWindow(events, 950, 2825));
    expect(env.scheduler.scheduledTotal).toBe(env.ctx.sources.length);
  });

  it('rate=2：倍速播放同一事件不重复排程（根因场景）', async () => {
    const env = setup();
    const events = denseEvents(1000, 5000);
    env.scheduler.setEvents(events);
    env.clock.setRate(2);
    env.clock.seek(950);
    env.clock.play();
    await runFrames(env, 1000); // 推进 2000 谱面 ms；末帧 horizon = 2950+500
    await flush();
    expect(env.scheduler.duplicateScheduled).toBe(0);
    expect(env.ctx.sources).toHaveLength(inWindow(events, 950, 3450));
    expect(env.scheduler.scheduledTotal).toBe(env.ctx.sources.length);
  });
});

/** 时钟事件那一刻（ctxNow）还没出声的 voice 被取消，已出声的放完。 */
function expectOnlyPendingStopped(sources: FakeSource[], ctxNow: number): void {
  for (const src of sources) expect(src.stopped).toBe(src.startArgs!.when > ctxNow);
}

describe('叠层排查：变速切换 / seek / scrub / loop', () => {
  it('播放中 1→2 变速：切换后同一事件不重复排程', async () => {
    const env = setup();
    const events = denseEvents(1000, 5000);
    env.scheduler.setEvents(events);
    env.clock.seek(950);
    env.clock.play();
    await runFrames(env, 500); // rate=1 推进至 1450
    const leg1Count = env.ctx.sources.length;
    const switchNow = env.clock.currentTime;
    const ctxAtSwitch = env.ctx.currentTime;
    env.clock.setRate(2); // AudioClock.setRate 发事件 → reset（取消未出声的旧 voice）
    await runFrames(env, 500); // rate=2 推进至 2450
    await flush();
    expect(env.scheduler.duplicateScheduled).toBe(0);
    // 旧 voice：未出声的停、已出声的放完；切换后新窗口事件各排一次（重叠区合法重排）。
    expectOnlyPendingStopped(env.ctx.sources.slice(0, leg1Count), ctxAtSwitch);
    const live = env.ctx.sources.slice(leg1Count).filter((s) => !s.stopped);
    const horizon = env.clock.currentTime + 250 * 2;
    expect(live).toHaveLength(events.filter((e) => e.time > switchNow && e.time <= horizon).length);
  });

  it('播放中 2→1 变速：切换后同一事件不重复排程', async () => {
    const env = setup();
    const events = denseEvents(1000, 5000);
    env.scheduler.setEvents(events);
    env.clock.setRate(2);
    env.clock.seek(950);
    env.clock.play();
    await runFrames(env, 500); // 推进至 1950
    const leg1Count = env.ctx.sources.length;
    const switchNow = env.clock.currentTime;
    const ctxAtSwitch = env.ctx.currentTime;
    env.clock.setRate(1);
    await runFrames(env, 500); // 推进至 2450
    await flush();
    expect(env.scheduler.duplicateScheduled).toBe(0);
    expectOnlyPendingStopped(env.ctx.sources.slice(0, leg1Count), ctxAtSwitch);
    const live = env.ctx.sources.slice(leg1Count).filter((s) => !s.stopped);
    const horizon = env.clock.currentTime + 250;
    expect(live).toHaveLength(events.filter((e) => e.time > switchNow && e.time <= horizon).length);
  });

  it('播放中滚轮 seek：旧 voice 停止、新位置不重复排程', async () => {
    const env = setup();
    const events = denseEvents(1000, 5000);
    env.scheduler.setEvents(events);
    env.clock.seek(950);
    env.clock.play();
    await runFrames(env, 300); // (950, 1500] → 6 事件
    await flush();
    const firstLeg = env.ctx.sources.length;
    expect(firstLeg).toBe(6);

    const ctxAtSeek = env.ctx.currentTime;
    env.clock.seek(1800); // 滚轮 seek（发事件 → reset）
    await runFrames(env, 300); // (1799, 2350] → 6 事件
    await flush();
    expect(env.scheduler.duplicateScheduled).toBe(0);
    expect(env.ctx.sources).toHaveLength(12);
    expectOnlyPendingStopped(env.ctx.sources.slice(0, firstLeg), ctxAtSeek); // 未出声的旧 voice 停
  });

  it('scrub（pause→连续 seek→play）：恢复后重排不算叠层', async () => {
    const env = setup();
    const events = denseEvents(1000, 5000);
    env.scheduler.setEvents(events);
    env.clock.seek(950);
    env.clock.play();
    await runFrames(env, 300); // (950, 1500] → 6
    await flush();

    env.clock.pause(); // scrub 开始（reset）
    env.clock.seek(1200);
    env.clock.seek(1150);
    env.clock.seek(1300);
    env.clock.play(); // 松手恢复（reset）
    await runFrames(env, 300); // (1299, 1850] → 6（1300..1800 合法重排）
    await flush();
    expect(env.scheduler.duplicateScheduled).toBe(0); // 合法重排不误报
    expect(env.ctx.sources).toHaveLength(12);
  });

  it('loop 回绕：同一事件新一轮重排不算叠层（侦测不误报）', async () => {
    const env = setup();
    const events = denseEvents(1000, 5000);
    env.scheduler.setEvents(events);
    env.clock.seek(950);
    env.clock.play();
    await runFrames(env, 1000); // (950, 2200] → 13
    await flush();

    // 自然播完 → handleTrackEnded：seek(loopStart) + play（均发事件 → reset 停旧 voice）。
    env.clock.seek(950);
    env.clock.play();
    await runFrames(env, 500); // (949, 1700] → 8（1000..1700 新一轮合法重排）
    await flush();
    expect(env.scheduler.duplicateScheduled).toBe(0);
    expect(env.ctx.sources).toHaveLength(21);
  });
});

describe('叠层排查：播放中编辑（事件表重建）', () => {
  it('播放中 setEvents 重建（同内容）：游标不回退、无重复排程', async () => {
    const env = setup();
    const events = denseEvents(1000, 5000);
    env.scheduler.setEvents(events);
    env.clock.seek(950);
    env.clock.play();
    await runFrames(env, 200); // (950, 1400] → 5
    await flush();

    env.scheduler.setEvents(denseEvents(1000, 5000)); // 150ms 防抖重建（同内容换表）
    await runFrames(env, 300); // (1400, 1700] → 3
    await flush();
    expect(env.scheduler.duplicateScheduled).toBe(0);
    expect(env.ctx.sources).toHaveLength(8);
  });

  it('播放中编辑音效：撤回旧未来排程，以新样本重排而不叠层', async () => {
    const env = setup();
    const events = denseEvents(1000, 5000);
    env.scheduler.setEvents(events);
    env.clock.seek(950);
    env.clock.play();
    await runFrames(env, 200); // (950, 1400] → 5（含 1200）
    await flush();

    // 给尚未出声的1200事件追加whistle：撤回旧voice后重排。
    const edited = denseEvents(1000, 5000).map((e) =>
      e.time === 1200
        ? {
            ...e,
            samples: [
              ...e.samples,
              { name: 'hitwhistle' as const, bank: 'normal' as const, customIndex: 0, volume: 100, layered: false, via: 'explicit' as const },
            ],
          }
        : e,
    );
    env.scheduler.setEvents(edited);
    await runFrames(env, 300);
    await flush();
    expect(env.scheduler.duplicateScheduled).toBe(0);
    expect(env.ctx.sources).toHaveLength(12); // 旧5份 + 新未来7份（含新增whistle）
    expect(env.ctx.sources.slice(0, 2).every(source => !source.stopped)).toBe(true); // 已响的1000/1100放完
    expect(env.ctx.sources.slice(2, 5).every(source => source.stopped)).toBe(true); // 撤回1200/1300/1400
    expect(env.ctx.sources.filter(source => !source.stopped)).toHaveLength(9);
  });

  it('播放中重建 + rate=2：换表与保险不叠加致重', async () => {
    const env = setup();
    const events = denseEvents(1000, 5000);
    env.scheduler.setEvents(events);
    env.clock.setRate(2);
    env.clock.seek(950);
    env.clock.play();
    await runFrames(env, 300); // 推进 600 谱面 ms
    env.scheduler.setEvents(denseEvents(1000, 5000)); // 播放中重建
    await runFrames(env, 300); // 推进至 2150；末帧 horizon 2650
    await flush();
    expect(env.scheduler.duplicateScheduled).toBe(0);
    expect(env.ctx.sources).toHaveLength(inWindow(events, 950, 2650));
  });
});

describe('叠层排查：密段与保险路径', () => {
  it('marathon 密段（25ms 一事件）rate=2：无重复排程', async () => {
    const env = setup();
    const events = denseEvents(1000, 4000, 25); // 121 事件
    env.scheduler.setEvents(events);
    env.clock.setRate(2);
    env.clock.seek(950);
    env.clock.play();
    await runFrames(env, 1500); // 推进 3000 谱面 ms；末帧 horizon 4450 → 全覆盖
    await flush();
    expect(env.scheduler.duplicateScheduled).toBe(0);
    expect(env.ctx.sources).toHaveLength(121);
    expect(env.scheduler.scheduledTotal).toBe(121);
  });

  it('无事件回跳（假设的事件丢失路径）：保险执行完整 reset——停旧 voice、不叠层', async () => {
    const env = setup();
    const events = denseEvents(1000, 5000);
    env.scheduler.setEvents(events);
    env.clock.seek(950);
    env.clock.play();
    await runFrames(env, 300); // (950, 1500] → 6
    await flush();
    expect(env.ctx.sources).toHaveLength(6);

    // 模拟「时钟回跳但事件丢失」的假想路径（真实 AudioClock 不存在；保险防御）。
    env.clock.currentTime = 800; // 不 emit，直改
    const ctxAtJump = env.ctx.currentTime;
    await runFrames(env, 300); // 保险触发 → reset → (799, 1350] → 4（1000..1300 合法重排）
    await flush();
    expect(env.scheduler.duplicateScheduled).toBe(0);
    expect(env.ctx.sources).toHaveLength(10);
    // 保险在回跳后第一帧触发（ctx 已前进一帧）：未出声的旧 voice 停，已出声的放完。
    const stoppedOld = env.ctx.sources.slice(0, 6).filter((src) => src.stopped);
    expect(stoppedOld.every((src) => src.startArgs!.when > ctxAtJump)).toBe(true);
    expect(env.ctx.sources.slice(0, 6).filter((src) => src.startArgs!.when <= ctxAtJump).every((src) => !src.stopped)).toBe(true);
  });
});

// ---- 嫌疑 #4：事件表重复条目（同 objectId 同时间两条 → 同一音效排两次）----

function redLine(partial: Partial<TimingPointRow> = {}): TimingPointRow {
  return {
    time: 0,
    beatLength: 500,
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 100,
    uninherited: true,
    effects: 0,
    ...partial,
  };
}

function makeBeatmapWithSlider(): EditorBeatmap {
  const data = createEmptyBeatmapData();
  data.difficulty = { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 };
  data.timingPoints = [redLine({ time: 0 })];
  data.hitObjects.push(
    createCircle({ x: 100, y: 100, time: 500, id: 'c1' }),
    createSlider({
      x: 0,
      y: 0,
      time: 1000,
      id: 's1',
      spanCount: 3,
      curvePoints: [
        { x: 0, y: 0, type: 'L' },
        { x: 300, y: 0 },
      ],
    }),
    createSpinner({ time: 6000, endTime: 7000, id: 'sp1' }),
  );
  return new EditorBeatmap(data);
}

/** 事件唯一键：同物件同时间同种类同节点同样本名 = 重复条目。 */
function eventKeys(events: readonly HitSoundEvent[]): string[] {
  const keys: string[] = [];
  for (const e of events) {
    for (const s of e.samples) keys.push(`${e.objectId}|${e.time}|${e.kind}|${e.nodeIndex ?? ''}|${s.name}`);
  }
  return keys;
}

function expectNoDuplicateEvents(bm: EditorBeatmap): void {
  const events = buildHitSoundEvents(bm, new EditorDerivedState(bm));
  const keys = eventKeys(events);
  expect(keys.length, '事件表存在重复条目（同 objectId/time/kind/node/sample 两条以上）').toBe(new Set(keys).size);
}

describe('叠层排查：事件表源头无重复条目（spanCount 变更/undo 后亦然）', () => {
  it('滑条节点/tick/圈/转盘混合表无重复键', () => {
    expectNoDuplicateEvents(makeBeatmapWithSlider());
  });

  it('SetSliderSpanCountCommand 3→1 与 undo 后事件表仍无重复键', () => {
    const bm = makeBeatmapWithSlider();
    const history = new EditorHistory(bm);
    history.execute(new SetSliderSpanCountCommand('s1', 3, 1));
    expectNoDuplicateEvents(bm);
    history.undo();
    expectNoDuplicateEvents(bm);
  });
});
