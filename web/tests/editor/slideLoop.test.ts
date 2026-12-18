// hitsound/slideLoop.ts 测试（遗留项 L2 交付：sliderslide 循环声道）。
// 纯逻辑：buildSlideLoopSpecs（bank/volume 继承解析，复用 eventTable 同源规则）、
// activeSlideLoopsAt（[time, endTime) 区间判定）、SlideLoopTracker（活跃集合 diff：
// 进入/离开/跨 seek/多滑条/参数变更）。
// 播放层：SlideLoopPlayer（fake ctx/clock/cache，同 scheduler.test.ts 模式）——
// loop=true source、暂停/seek/scrub 停止（淡出路径）、多滑条各播各的（voice 上限）、
// bank 变更重启、volume 变更就地调增益；previewSlideLoop（1s 循环预览）。
// 2026-10-07 循环声道扩展（ppy CreateSlidingSamples / CreateSpinningSamples）：
// sliderwhistle（本体 whistle → 附加组 bank 叠层循环）、spinnerspin（normal bank，
// bank 取 EndTime+5 控制点，继承音量按时间线变化；autoplay 进度 → 变频曲线）；规格键 = objectId|name。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AudioBufferLike,
  AudioContextLike,
  BufferSourceLike,
  GainNodeLike,
  WaveShaperLike,
} from '@/editor/audio/trackPlayer';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type EditorBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import type { EditorClockLike } from '@/editor/core/editorClock';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { SampleCache, VOICE_STOP_DELAY_S, type LoopHandle } from '@/editor/hitsound/sampleCache';
import { SampleResolver } from '@/editor/hitsound/sampleResolver';
import {
  activeSlideLoopsAt, plannedSlideLoops, SlideLoopIndex,
  AUTOPLAY_SPIN_RAD_PER_MS,
  buildSlideLoopSpecs,
  loopKey,
  previewSlideLoop,
  SlideLoopPlayer,
  stopPreviewSlideLoop,
  SlideLoopTracker,
  sliderLoopSpecs,
  sliderSlideSpec,
  SPINNER_FREQ_BASE,
  SPINNER_FREQ_MAX,
  SPINNER_FREQ_RATIO,
  spinnerSpinRate,
  spinnerSpinSpec,
  spinsRequired,
  type SlideLoopSpec,
} from '@/editor/hitsound/slideLoop';

// ---------------------------------------------------------------------------
// fake 音频图（与 scheduler.test.ts 同款）
// ---------------------------------------------------------------------------

class FakeParam {
  value = 1;
  targetCalls: { value: number; startTime?: number }[] = [];
  setTargetAtTime(value: number, startTime?: number): void {
    this.targetCalls.push({ value, startTime });
    this.value = value;
  }
}
class FakeSource implements BufferSourceLike {
  buffer: AudioBufferLike | null = null;
  playbackRate = new FakeParam();
  loop = false;
  startArgs: { when: number; offset: number } | null = null;
  stopped = false;
  stopWhen: number | null = null;
  onended: (() => void) | null = null;
  /** 所属 context（判断 stop 时刻是否已到）。 */
  ctx: { currentTime: number } | null = null;
  connect(): void {}
  disconnect(): void {}
  start(when: number, offset = 0): void {
    this.startArgs = { when, offset };
  }
  stop(when?: number): void {
    this.stopped = true;
    this.stopWhen = when ?? null;
    // 停止时刻已到（立即停 = 现在 + 停止延迟）才同步触发 onended；预排在未来的停止到点前不结束（同真实浏览器）。
    const now = this.ctx?.currentTime ?? Number.POSITIVE_INFINITY;
    if (when === undefined || when <= now + VOICE_STOP_DELAY_S + 1e-9) this.onended?.();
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
  readonly gains: FakeGain[] = [];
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
    this.gains.push(g);
    return g;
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

const flush = () => new Promise((r) => setTimeout(r, 0));

// ---------------------------------------------------------------------------
// 谱面构造（红绿线 + 直滑条；spanDuration = 200/0.28 ≈ 714.29ms）
// ---------------------------------------------------------------------------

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

function makeBeatmap(edit?: (data: EditorBeatmapData) => void): EditorBeatmap {
  const data = createEmptyBeatmapData();
  data.difficulty = { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 };
  data.timingPoints = [redLine({ time: 0 })];
  edit?.(data);
  return new EditorBeatmap(data);
}

function addSlider(data: EditorBeatmapData, id: string, time: number, spanCount = 1): void {
  data.hitObjects.push(
    createSlider({
      id,
      x: 100,
      y: 100,
      time,
      spanCount,
      curvePoints: [
        { x: 100, y: 100, type: 'L' },
        { x: 300, y: 100 },
      ],
      pixelLength: 200,
    }),
  );
}

function spec(partial: Partial<SlideLoopSpec> & { objectId: string }): SlideLoopSpec {
  return { name: 'sliderslide', startTime: 1000, endTime: 2000, bank: 'normal', volume: 80, ...partial };
}

// ---------------------------------------------------------------------------
// 纯逻辑：规格生成（bank/volume 继承解析）
// ---------------------------------------------------------------------------

describe('buildSlideLoopSpecs / sliderSlideSpec：继承解析', () => {
  it('滑条 → 一条 spec：[time, endTime)，bank/volume 取本体继承后有效值', () => {
    const bm = makeBeatmap((d) => addSlider(d, 's1', 2000));
    const derived = new EditorDerivedState(bm);
    const specs = buildSlideLoopSpecs(bm, derived);
    expect(specs).toHaveLength(1);
    expect(specs[0].objectId).toBe('s1');
    expect(specs[0].startTime).toBe(2000);
    const d = derived.objects[0];
    expect(specs[0].endTime).toBeCloseTo(d.endTime, 6);
    expect(specs[0].endTime).toBeGreaterThan(2000);
    // 默认 hitSample 全继承 → 控制点 bank=normal、volume=100。
    expect(specs[0].bank).toBe('normal');
    expect(specs[0].volume).toBe(100);
  });

  it('圈/转盘不生成 spec', () => {
    const bm = makeBeatmap((d) => {
      d.hitObjects.push(createCircle({ id: 'c1', x: 100, y: 100, time: 1000 }));
    });
    const derived = new EditorDerivedState(bm);
    expect(buildSlideLoopSpecs(bm, derived)).toHaveLength(0);
    expect(sliderSlideSpec(bm, derived.objects[0])).toBeNull();
  });

  it('物件显式 bank（normalSet 非继承）→ 用物件 bank；继承 → 用控制点 bank', () => {
    const bm = makeBeatmap((d) => {
      d.timingPoints = [redLine({ time: 0, sampleSet: 'drum' })];
      addSlider(d, 's1', 2000); // 继承 → drum
      const explicit = createSlider({
        id: 's2',
        x: 100,
        y: 300,
        time: 4000,
        curvePoints: [
          { x: 100, y: 300, type: 'L' },
          { x: 300, y: 300 },
        ],
        pixelLength: 200,
        hitSample: { normalSet: 'soft', additionSet: 'normal', customIndex: 0, volume: 0 },
      });
      d.hitObjects.push(explicit);
    });
    const derived = new EditorDerivedState(bm);
    const specs = buildSlideLoopSpecs(bm, derived);
    expect(specs.find((s) => s.objectId === 's1')?.bank).toBe('drum');
    expect(specs.find((s) => s.objectId === 's2')?.bank).toBe('soft');
  });

  it('volume：滑条只取控制点 volume（ppy banksOnly：行尾 volume 不读，2026-10-08）', () => {
    const bm = makeBeatmap((d) => {
      d.timingPoints = [redLine({ time: 0, volume: 55 })];
      addSlider(d, 's1', 2000);
      const loud = createSlider({
        id: 's2',
        x: 100,
        y: 300,
        time: 4000,
        curvePoints: [
          { x: 100, y: 300, type: 'L' },
          { x: 300, y: 300 },
        ],
        pixelLength: 200,
        hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 70 },
      });
      d.hitObjects.push(loud);
    });
    const derived = new EditorDerivedState(bm);
    const specs = buildSlideLoopSpecs(bm, derived);
    expect(specs.find((s) => s.objectId === 's1')?.volume).toBe(55);
    expect(specs.find((s) => s.objectId === 's2')?.volume).toBe(55); // 行尾 volume 70 不参与
  });

  it('多折返滑条同样只有一条 spec（区间为整条 [time, endTime)）', () => {
    const bm = makeBeatmap((d) => addSlider(d, 's1', 2000, 3));
    const derived = new EditorDerivedState(bm);
    const specs = buildSlideLoopSpecs(bm, derived);
    expect(specs).toHaveLength(1);
    expect(specs[0].endTime).toBeCloseTo(derived.objects[0].endTime, 6);
  });
});

// ---------------------------------------------------------------------------
// 纯逻辑：活跃区间判定
// ---------------------------------------------------------------------------

describe('activeSlideLoopsAt：区间判定', () => {
  const s1 = spec({ objectId: 'a', startTime: 1000, endTime: 2000 });
  const s2 = spec({ objectId: 'b', startTime: 1500, endTime: 2500 });

  it('起点含、终点不含（尾端交给 tail 节点音）', () => {
    expect(activeSlideLoopsAt([s1], 999)).toHaveLength(0);
    expect(activeSlideLoopsAt([s1], 1000)).toHaveLength(1);
    expect(activeSlideLoopsAt([s1], 1999.9)).toHaveLength(1);
    expect(activeSlideLoopsAt([s1], 2000)).toHaveLength(0);
    expect(activeSlideLoopsAt([s1], 3000)).toHaveLength(0);
  });

  it('多滑条叠加：重叠区间内两条都活跃', () => {
    expect(activeSlideLoopsAt([s1, s2], 1600).map((s) => s.objectId)).toEqual(['a', 'b']);
    expect(activeSlideLoopsAt([s1, s2], 2100).map((s) => s.objectId)).toEqual(['b']);
  });
});

// ---------------------------------------------------------------------------
// 纯逻辑：活跃集合 diff（进入/离开/跨 seek/参数变更）
// ---------------------------------------------------------------------------

describe('SlideLoopTracker：活跃 diff', () => {
  it('进入 → started；保持 → 空 diff；离开 → stopped', () => {
    const t = new SlideLoopTracker();
    const a = spec({ objectId: 'a' });

    let diff = t.update([a]);
    expect(diff.started.map((s) => s.objectId)).toEqual(['a']);
    expect(diff.stopped).toHaveLength(0);
    expect(diff.changed).toHaveLength(0);

    diff = t.update([a]);
    expect(diff.started).toHaveLength(0);
    expect(diff.stopped).toHaveLength(0);
    expect(diff.changed).toHaveLength(0);

    diff = t.update([]);
    expect(diff.started).toHaveLength(0);
    expect(diff.stopped.map((s) => s.objectId)).toEqual(['a']);
    expect(t.active).toHaveLength(0);
  });

  it('跨 seek：a → b 一次性切换（a stopped + b started，无中间帧）', () => {
    const t = new SlideLoopTracker();
    const a = spec({ objectId: 'a', startTime: 1000, endTime: 2000 });
    const b = spec({ objectId: 'b', startTime: 5000, endTime: 6000 });
    t.update([a]);
    const diff = t.update([b]); // seek 从 1500 跳到 5500
    expect(diff.stopped.map((s) => s.objectId)).toEqual(['a']);
    expect(diff.started.map((s) => s.objectId)).toEqual(['b']);
  });

  it('多滑条：只停离开的，保留仍活跃的（不产生误 diff）', () => {
    const t = new SlideLoopTracker();
    const a = spec({ objectId: 'a' });
    const b = spec({ objectId: 'b' });
    t.update([a, b]);
    const diff = t.update([a]);
    expect(diff.stopped.map((s) => s.objectId)).toEqual(['b']);
    expect(diff.started).toHaveLength(0);
    expect(diff.changed).toHaveLength(0);
  });

  it('参数变更：volume 变 → changed（prev/next），不变 started/stopped', () => {
    const t = new SlideLoopTracker();
    const a = spec({ objectId: 'a', volume: 60 });
    t.update([a]);
    const diff = t.update([spec({ objectId: 'a', volume: 90 })]);
    expect(diff.started).toHaveLength(0);
    expect(diff.stopped).toHaveLength(0);
    expect(diff.changed).toHaveLength(1);
    expect(diff.changed[0].prev.volume).toBe(60);
    expect(diff.changed[0].next.volume).toBe(90);
  });

  it('参数变更：bank 变 → changed（播放层据此重启循环）', () => {
    const t = new SlideLoopTracker();
    t.update([spec({ objectId: 'a', bank: 'normal' })]);
    const diff = t.update([spec({ objectId: 'a', bank: 'drum' })]);
    expect(diff.changed).toHaveLength(1);
    expect(diff.changed[0].next.bank).toBe('drum');
  });

  it('reset 清空活跃集合；之后同一目标重新 started', () => {
    const t = new SlideLoopTracker();
    const a = spec({ objectId: 'a' });
    t.update([a]);
    t.reset();
    expect(t.active).toHaveLength(0);
    const diff = t.update([a]);
    expect(diff.started.map((s) => s.objectId)).toEqual(['a']);
  });
});

// ---------------------------------------------------------------------------
// 播放层：SlideLoopPlayer（fake 音频图）
// ---------------------------------------------------------------------------

function setup(opts: { maxVoices?: number; sampleFiles?: Record<string, { kind: 'embedded'; filename: string }> } = {}) {
  const ctx = new FakeContext();
  const clock = new FakeClock();
  const fetched: string[] = [];
  const cache = new SampleCache({
    context: ctx,
    fetcher: (url) => {
      fetched.push(url);
      return Promise.resolve(new ArrayBuffer(8));
    },
    maxVoices: opts.maxVoices,
  });
  const resolver = new SampleResolver({ getSampleFile: key => opts.sampleFiles?.[key], getEmbeddedUrl: name => `blob:${name}` });
  const player = new SlideLoopPlayer({ clock, cache, resolver });
  return { ctx, clock, cache, resolver, player, fetched };
}

describe('SlideLoopPlayer：循环声道', () => {
  it('滑条身子与Whistle继承当前控制点序号，忽略滑条行尾自定义序号', () => {
    const bm = makeBeatmap(data => {
      data.timingPoints.push(redLine({ time: 1500, beatLength: -100, uninherited: false, sampleIndex: 2 }));
      for (const time of [1600, 2200]) {
        addSlider(data, `s${time}`, time);
        const slider = data.hitObjects.at(-1)!;
        slider.hitSample.customIndex = 9;
        slider.hitSound.whistle = true;
      }
    });
    const specs = buildSlideLoopSpecs(bm, new EditorDerivedState(bm));
    expect(specs.map(s => [s.name, s.customIndex])).toEqual([
      ['sliderslide', 2], ['sliderwhistle', 2], ['sliderslide', 2], ['sliderwhistle', 2],
    ]);
  });

  it('循环声预取与实际起播使用本序号自定义文件', async () => {
    const { player, clock, ctx, fetched } = setup({ sampleFiles: {
      'normal-sliderslide2': { kind: 'embedded', filename: 'slide2.wav' },
      'soft-sliderwhistle2': { kind: 'embedded', filename: 'whistle2.wav' },
    } });
    player.setSliders([
      spec({ objectId: 'a', customIndex: 2 }),
      spec({ objectId: 'a', name: 'sliderwhistle', bank: 'soft', customIndex: 2 }),
    ]);
    await flush();
    expect(fetched.sort()).toEqual(['blob:slide2.wav', 'blob:whistle2.wav']);
    clock.seek(1000); clock.play(); player.update(); await flush();
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.sources.every(source => source.loop)).toBe(true);
    expect(fetched).toHaveLength(2);
    player.dispose();
  });

  it('本序号循环文件缺失时默认，即使1号有文件也不借用', async () => {
    const { player, clock, ctx, fetched } = setup({ sampleFiles: {
      'normal-sliderslide': { kind: 'embedded', filename: 'slide1.wav' },
    } });
    player.setSliders([spec({ objectId: 'a', customIndex: 2 })]);
    clock.seek(1000); clock.play(); player.update(); await flush();
    expect(fetched).toHaveLength(1);
    expect(fetched[0]).toContain('/normal/sliderslide.wav');
    expect(ctx.sources).toHaveLength(1);
    player.dispose();
  });

  it('当前循环的序号更改会停止旧文件并换成新文件，bank未变也生效', async () => {
    const { player, clock, ctx, fetched } = setup({ sampleFiles: {
      'normal-sliderslide2': { kind: 'embedded', filename: 'slide2.wav' },
      'normal-sliderslide3': { kind: 'embedded', filename: 'slide3.wav' },
    } });
    player.setSliders([spec({ objectId: 'a', customIndex: 2 })]);
    clock.seek(1000); clock.play(); player.update(); await flush();
    player.setSliders([spec({ objectId: 'a', customIndex: 3 })]);
    player.update(); await flush();
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.sources[0].stopped).toBe(true);
    expect(fetched).toEqual(['blob:slide2.wav', 'blob:slide3.wav']);
    player.dispose();
  });

  it('播放头进入滑条区间 → 启动 loop=true 的循环源（音量按继承值）', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 2000, volume: 70 })]);
    clock.seek(600);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(0); // 600：起点 1000 尚在 250ms 前瞻窗口外（2026-10-08 前瞻排程）

    clock.currentTime = 1200; // 播放推进进入区间（sobe：逐帧重算）
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.sources[0].loop).toBe(true);
    expect(player.activeLoops).toBe(1);
    // 增益链：voice gain = volume/100（0.7）。
    const voiceGain = ctx.gains.find((g) => g.gain.value === 0.7);
    expect(voiceGain).toBeDefined();
  });

  it('播放头离开区间 → 循环停（淡出路径：setTargetAtTime(0) + 延迟 stop）', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 2000 })]);
    clock.seek(1000);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);

    clock.currentTime = 2100;
    player.update();
    await flush();
    expect(ctx.sources[0].stopped).toBe(true);
    expect(player.activeLoops).toBe(0);
    // 停止走既有淡出路径（防爆音修复成果复用）。
    const faded = ctx.gains.some((g) => g.gain.targetCalls.some((c) => c.value === 0));
    expect(faded).toBe(true);
  });

  it('pause → 循环停；scrub（暂停中 seek）不启动；恢复播放 → 区间内重启', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 2000 })]);
    clock.seek(1000);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);

    clock.pause();
    expect(ctx.sources[0].stopped).toBe(true);
    expect(player.activeLoops).toBe(0);

    // scrub：暂停中 seek 到区间内 → update 不启动（时钟未播）。
    clock.seek(1500);
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);

    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.sources[1].loop).toBe(true);
    expect(player.activeLoops).toBe(1);
  });

  it('播放中 seek（clock 事件）→ 旧循环停；落点在区间内 → 立即重启', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([
      spec({ objectId: 'a', startTime: 1000, endTime: 2000 }),
      spec({ objectId: 'b', startTime: 5000, endTime: 6000 }),
    ]);
    clock.seek(1000);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);

    clock.seek(5500); // seek 事件 → reset → 下一帧按新位置重算
    expect(ctx.sources[0].stopped).toBe(true);
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.sources[1].stopped).toBe(false);
    expect(player.activeLoops).toBe(1);
  });

  it('sobe 逐帧重算：即使错过 clock 事件（直接改 currentTime），diff 也收敛', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 2000 })]);
    clock.seek(1000);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);

    clock.currentTime = 5000; // 无事件的跳转（测试模拟；生产由 clock 事件兜底）
    player.update();
    await flush();
    expect(ctx.sources[0].stopped).toBe(true);
    expect(player.activeLoops).toBe(0);
  });

  it('多条滑条叠加：各播各的（两条 loop 源）', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([
      spec({ objectId: 'a', startTime: 1000, endTime: 3000 }),
      spec({ objectId: 'b', startTime: 1500, endTime: 2500 }),
    ]);
    clock.seek(1600);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.sources.every((s) => s.loop)).toBe(true);
    expect(player.activeLoops).toBe(2);

    clock.currentTime = 2600; // b 离开，a 仍在
    player.update();
    await flush();
    expect(player.activeLoops).toBe(1);
  });

  it('voice 上限约束：maxVoices=1 时叠加滑条只保留一条活跃', async () => {
    const { cache, clock, player } = setup({ maxVoices: 1 });
    player.setSliders([
      spec({ objectId: 'a', startTime: 1000, endTime: 3000 }),
      spec({ objectId: 'b', startTime: 1000, endTime: 3000 }),
    ]);
    clock.seek(1000);
    clock.play();
    player.update();
    await flush();
    expect(cache.activeVoices).toBeLessThanOrEqual(1);
  });

  it('bank 变更（编辑 SampleSet）→ 旧循环停、按新 bank 重启', async () => {
    const { ctx, clock, player, fetched } = setup();
    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 3000, bank: 'normal' })]);
    clock.seek(1000);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);
    expect(fetched).toContain('/samples/official/v2/normal/sliderslide.wav');

    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 3000, bank: 'drum' })]);
    player.update();
    await flush();
    expect(ctx.sources[0].stopped).toBe(true);
    expect(ctx.sources).toHaveLength(2);
    expect(fetched).toContain('/samples/official/v2/drum/sliderslide.wav');
    expect(player.activeLoops).toBe(1);
  });

  it('volume 变更（拖音量）→ 不重启，就地调增益', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 3000, volume: 50 })]);
    clock.seek(1000);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);
    const voiceGain = ctx.gains.find((g) => g.gain.value === 0.5);
    expect(voiceGain).toBeDefined();

    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 3000, volume: 90 })]);
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(1); // 未重启
    expect(voiceGain!.gain.value).toBeCloseTo(0.9);
  });

  it('样本解析失败（resolver null）→ 不启动不抛错', async () => {
    const { ctx, clock, resolver, player } = setup();
    resolver.resolveAll = () => [];
    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 2000 })]);
    clock.seek(1000);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(0);
    expect(player.activeLoops).toBe(0);
  });

  it('dispose：停全部循环并不再响应', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 3000 })]);
    clock.seek(1000);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);

    player.dispose();
    expect(ctx.sources[0].stopped).toBe(true);
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 身子行试听：1s 循环预览
// ---------------------------------------------------------------------------

describe('previewSlideLoop：1s 循环预览', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    stopPreviewSlideLoop();
    vi.useRealTimers();
  });

  it('启动 loop 源并在 1s 后淡出停止', async () => {
    const ctx = new FakeContext();
    const cache = new SampleCache({ context: ctx, fetcher: () => Promise.resolve(new ArrayBuffer(8)) });
    previewSlideLoop(cache, '/samples/official/v2/soft/sliderslide.wav', 60);
    await vi.advanceTimersByTimeAsync(0);
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.sources[0].loop).toBe(true);
    expect(ctx.sources[0].stopped).toBe(false);

    await vi.advanceTimersByTimeAsync(1000);
    expect(ctx.sources[0].stopped).toBe(true);
    // 停止同样走淡出路径。
    expect(ctx.gains.some((g) => g.gain.targetCalls.some((c) => c.value === 0))).toBe(true);
  });

  it('spinnerspin 预览：fadeInMs 透传 + rateAt 按经过时间逐 20ms 变频（预览 = 该转盘前 N 秒的 autoplay 变频）', async () => {
    const ctx = new FakeContext();
    const cache = new SampleCache({ context: ctx, fetcher: () => Promise.resolve(new ArrayBuffer(8)) });
    const spy = vi.spyOn(cache, 'playLoop');
    previewSlideLoop(cache, '/samples/official/v2/spinner/spinnerspin.wav', 60, 1000, {
      fadeInMs: 300,
      rateAt: (elapsed) => 0.5 + elapsed / 1000,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(spy.mock.calls[0][1]).toEqual(expect.objectContaining({ volume: 60, fadeInMs: 300, rate: 0.5 }));
    expect(ctx.sources[0].playbackRate.value).toBeCloseTo(0.5);
    await vi.advanceTimersByTimeAsync(500);
    expect(ctx.sources[0].playbackRate.value).toBeCloseTo(1.0, 1);
    await vi.advanceTimersByTimeAsync(500);
    expect(ctx.sources[0].stopped).toBe(true);
    const rateAfterStop = ctx.sources[0].playbackRate.value;
    await vi.advanceTimersByTimeAsync(200);
    expect(ctx.sources[0].playbackRate.value).toBe(rateAfterStop); // 停止后不再变频（interval 已清）
  });

  it('连续两次试听：新的先停旧句柄，只保留一个活动 loop', async () => {
    const ctx = new FakeContext();
    const cache = new SampleCache({ context: ctx, fetcher: () => Promise.resolve(new ArrayBuffer(8)) });
    const handles: LoopHandle[] = [];
    const stops: ReturnType<typeof vi.fn>[] = [];
    vi.spyOn(cache, 'playLoop').mockImplementation(() => {
      const stop = vi.fn();
      const handle: LoopHandle = {
        ended: false,
        setVolume: vi.fn(),
        setVolumeSchedule: vi.fn(),
        setRate: vi.fn(),
        stop,
        stopAt: vi.fn(),
      };
      handles.push(handle);
      stops.push(stop);
      return handle;
    });

    previewSlideLoop(cache, '/first.wav', 60);
    await vi.advanceTimersByTimeAsync(0);
    expect(handles).toHaveLength(1);

    previewSlideLoop(cache, '/second.wav', 60);
    expect(stops[0]).toHaveBeenCalledTimes(1); // 新试听同步停旧 loop
    await vi.advanceTimersByTimeAsync(0);
    expect(handles).toHaveLength(2);
    expect(stops[0]).toHaveBeenCalledTimes(1);
    expect(stops[1]).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    expect(stops[1]).toHaveBeenCalledTimes(1);
  });

  it('旧 cache.get 晚到：第二次试听等待期间第一次完成也不起播', async () => {
    const ctx = new FakeContext();
    let releaseFirst = () => {};
    let releaseSecond = () => {};
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
    const cache = new SampleCache({
      context: ctx,
      fetcher: (url) => (url === '/first.wav' ? firstGate : secondGate).then(() => new ArrayBuffer(8)),
    });
    const play = vi.spyOn(cache, 'playLoop');

    previewSlideLoop(cache, '/first.wav', 60);
    previewSlideLoop(cache, '/second.wav', 60);
    releaseFirst();
    await vi.advanceTimersByTimeAsync(0);
    expect(play).not.toHaveBeenCalled();

    releaseSecond();
    await vi.advanceTimersByTimeAsync(0);
    expect(play).toHaveBeenCalledTimes(1);
    expect(ctx.sources).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
  });

  it('自定义预览时长', async () => {
    const ctx = new FakeContext();
    const cache = new SampleCache({ context: ctx, fetcher: () => Promise.resolve(new ArrayBuffer(8)) });
    previewSlideLoop(cache, '/samples/official/v2/soft/sliderslide.wav', 60, 300);
    await vi.advanceTimersByTimeAsync(0);
    expect(ctx.sources).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(300);
    expect(ctx.sources[0].stopped).toBe(true);
  });

  it('转盘一秒试听按相对时间切换音量，预览结束之后的绿线不排程', async () => {
    const ctx = new FakeContext();
    const cache = new SampleCache({ context: ctx, fetcher: () => Promise.resolve(new ArrayBuffer(8)) });
    const schedule = vi.fn();
    vi.spyOn(cache, 'playLoop').mockReturnValue({ ended: false, setVolume: vi.fn(), setVolumeSchedule: schedule, setRate: vi.fn(), stop: vi.fn(), stopAt: vi.fn() });
    previewSlideLoop(cache, '/spin.wav', 30, 1000, {
      fadeInMs: 300,
      volumeChanges: [{ time: 200, volume: 80 }, { time: 1000, volume: 15 }],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(schedule).toHaveBeenCalledWith([{ volume: 30, when: 10 }, { volume: 80, when: 10.2 }]);
    await vi.advanceTimersByTimeAsync(1000);
  });
});

// ---------------------------------------------------------------------------
// 2026-10-07 循环声道扩展：sliderwhistle / spinnerspin（纯逻辑）
// ---------------------------------------------------------------------------

function bodyWhistleSlider(
  id: string,
  time: number,
  hitSample?: Partial<{ normalSet: 'normal' | 'soft' | 'drum'; additionSet: 'normal' | 'soft' | 'drum'; volume: number; normalSetInherit: boolean; additionSetInherit: boolean }>,
) {
  const s = createSlider({
    id,
    x: 100,
    y: 100,
    time,
    curvePoints: [
      { x: 100, y: 100, type: 'L' },
      { x: 300, y: 100 },
    ],
    pixelLength: 200,
    hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 0, ...hitSample },
  });
  s.hitSound = { whistle: true, finish: false, clap: false };
  return s;
}

describe('sliderLoopSpecs：sliderslide + sliderwhistle（ppy CreateSlidingSamples）', () => {
  it('本体无 whistle → 只有 sliderslide（与旧行为一致）', () => {
    const bm = makeBeatmap((d) => addSlider(d, 's1', 2000));
    const derived = new EditorDerivedState(bm);
    const specs = sliderLoopSpecs(bm, derived.objects[0]);
    expect(specs.map((s) => s.name)).toEqual(['sliderslide']);
    expect(specs[0]).toEqual(sliderSlideSpec(bm, derived.objects[0]));
  });

  it('本体 whistle → 叠加 sliderwhistle：bank = 有效附加组 bank，音量/区间同 sliderslide', () => {
    const bm = makeBeatmap((d) => {
      d.hitObjects.push(bodyWhistleSlider('s1', 2000, { normalSet: 'drum', additionSet: 'soft', volume: 60 }));
    });
    const derived = new EditorDerivedState(bm);
    const specs = sliderLoopSpecs(bm, derived.objects[0]);
    expect(specs.map((s) => s.name)).toEqual(['sliderslide', 'sliderwhistle']);
    const [slide, whistle] = specs;
    expect(slide.bank).toBe('drum');
    expect(whistle.bank).toBe('soft');
    // 音量同 sliderslide = 控制点（行尾 volume 60 不读，ppy banksOnly，2026-10-08）。
    expect(whistle.volume).toBe(slide.volume);
    expect(whistle.volume).toBe(100);
    expect(whistle.startTime).toBe(slide.startTime);
    expect(whistle.endTime).toBe(slide.endTime);
    expect(whistle.objectId).toBe('s1');
  });

  it('附加组 Auto（additionSetInherit）→ sliderwhistle 跟随有效 normal bank', () => {
    const bm = makeBeatmap((d) => {
      d.timingPoints = [redLine({ time: 0, sampleSet: 'drum' })];
      d.hitObjects.push(
        bodyWhistleSlider('s1', 2000, { normalSet: 'soft', additionSet: 'normal', additionSetInherit: true }),
        bodyWhistleSlider('s2', 5000, { normalSetInherit: true, additionSetInherit: true }),
      );
    });
    const derived = new EditorDerivedState(bm);
    const w1 = sliderLoopSpecs(bm, derived.objects[0]).find((s) => s.name === 'sliderwhistle');
    const w2 = sliderLoopSpecs(bm, derived.objects[1]).find((s) => s.name === 'sliderwhistle');
    expect(w1?.bank).toBe('soft');
    expect(w2?.bank).toBe('drum'); // 两侧都继承 → 控制点 bank
  });

  it('只有节点（edgeSounds）开 whistle、本体没开 → 不生成 sliderwhistle', () => {
    const bm = makeBeatmap((d) => {
      addSlider(d, 's1', 2000);
      const s = d.hitObjects[0] as ReturnType<typeof createSlider>;
      s.edgeSounds = s.edgeSounds.map(() => ({ whistle: true, finish: false, clap: false }));
    });
    const derived = new EditorDerivedState(bm);
    expect(sliderLoopSpecs(bm, derived.objects[0]).map((s) => s.name)).toEqual(['sliderslide']);
  });

  it('本体 finish/clap 不产生循环（ppy 身子只有 slide/whistle 两种循环）', () => {
    const bm = makeBeatmap((d) => {
      addSlider(d, 's1', 2000);
      d.hitObjects[0].hitSound = { whistle: false, finish: true, clap: true };
    });
    const derived = new EditorDerivedState(bm);
    expect(sliderLoopSpecs(bm, derived.objects[0]).map((s) => s.name)).toEqual(['sliderslide']);
  });

  it('buildSlideLoopSpecs 汇总滑条全部循环 + 转盘 spinnerspin（按 startTime 升序）', () => {
    const bm = makeBeatmap((d) => {
      d.hitObjects.push(bodyWhistleSlider('s1', 2000));
      d.hitObjects.push(createSpinner({ id: 'sp', time: 5000, endTime: 7000 }));
      d.hitObjects.push(createCircle({ id: 'c1', x: 100, y: 100, time: 8000 }));
    });
    const derived = new EditorDerivedState(bm);
    const specs = buildSlideLoopSpecs(bm, derived);
    expect(specs.map((s) => loopKey(s))).toEqual(['s1|sliderslide', 's1|sliderwhistle', 'sp|spinnerspin']);
  });
});

describe('spinnerSpinSpec：spinnerspin（ppy CreateSpinningSamples）', () => {
  it('区间 [time, endTime)；bank沿用尾部规则，音量从起点继承并在中途绿线切换', () => {
    const bm = makeBeatmap((d) => {
      d.timingPoints = [
        redLine({ time: 0, sampleSet: 'normal', volume: 40 }),
        redLine({ time: 6000, beatLength: -100, uninherited: false, sampleSet: 'soft', volume: 70 }),
      ];
      d.hitObjects.push(createSpinner({ id: 'sp', time: 5000, endTime: 7000 }));
    });
    const derived = new EditorDerivedState(bm);
    const sp = spinnerSpinSpec(bm, derived.objects[0]);
    expect(sp).not.toBeNull();
    expect(sp!.name).toBe('spinnerspin');
    expect(sp!.startTime).toBe(5000);
    expect(sp!.endTime).toBe(7000);
    expect(sp!.bank).toBe('soft'); // EndTime+5 处的绿线
    expect(sp!.volume).toBe(40);
    expect(sp!.volumeChanges).toEqual([{ time: 6000, volume: 70 }]);
  });

  it('物件显式 normalSet/volume 优先', () => {
    const bm = makeBeatmap((d) => {
      const sp = createSpinner({ id: 'sp', time: 5000, endTime: 7000 });
      sp.hitSample = { normalSet: 'drum', additionSet: 'drum', customIndex: 0, volume: 35 };
      d.hitObjects.push(sp);
    });
    const derived = new EditorDerivedState(bm);
    const sp = spinnerSpinSpec(bm, derived.objects[0])!;
    expect(sp.bank).toBe('drum');
    expect(sp.volume).toBe(35);
  });

  it('SpinsRequired = (int)(CLEAR_RPM(OD)/60 × 秒 + 0.0001)，写入 spec', () => {
    // OD5 → 150rpm = 2.5rps；2s → 5 圈。OD0 → 90rpm = 1.5rps；OD10 → 225rpm = 3.75rps。
    expect(spinsRequired(5, 2000)).toBe(5);
    expect(spinsRequired(0, 2000)).toBe(3);
    expect(spinsRequired(10, 2000)).toBe(7);
    expect(spinsRequired(5, 399)).toBe(0);
    const bm = makeBeatmap((d) => d.hitObjects.push(createSpinner({ id: 'sp', time: 5000, endTime: 7000 })));
    const derived = new EditorDerivedState(bm);
    expect(spinnerSpinSpec(bm, derived.objects[0])!.spinsRequired).toBe(5);
  });

  it('SpinsRequired = 0（autoplay 不转 → lazer 不发 spinnerspin）→ 不生成', () => {
    const bm = makeBeatmap((d) => d.hitObjects.push(createSpinner({ id: 'sp', time: 5000, endTime: 5300 })));
    const derived = new EditorDerivedState(bm);
    expect(spinnerSpinSpec(bm, derived.objects[0])).toBeNull();
    expect(buildSlideLoopSpecs(bm, derived)).toHaveLength(0);
  });

  it('非转盘 → null', () => {
    const bm = makeBeatmap((d) => addSlider(d, 's1', 2000));
    const derived = new EditorDerivedState(bm);
    expect(spinnerSpinSpec(bm, derived.objects[0])).toBeNull();
  });
});

describe('循环音量跨控制点：只影响控制点之后的区间', () => {
  const green = (time: number, volume: number) => redLine({ time, volume, beatLength: -100, uninherited: false });

  function volumeMap(kind: 'spinner' | 'slider', points: TimingPointRow[], explicitVolume = 0) {
    const bm = makeBeatmap(data => {
      data.timingPoints = points;
      if (kind === 'spinner') data.hitObjects.push(createSpinner({ id: 'sp', time: 1000, endTime: 4000 }));
      else addSlider(data, 'sl', 1000, 6);
      data.hitObjects[0].hitSample.volume = explicitVolume;
      data.hitObjects[0].hitSound.whistle = true;
    });
    const derived = new EditorDerivedState(bm);
    const specs = buildSlideLoopSpecs(bm, derived);
    derived.dispose();
    return specs;
  }

  it.each(['spinner', 'slider'] as const)('%s 的中途绿线不覆盖起始音量，多条绿线连续继承', kind => {
    const specs = volumeMap(kind, [redLine({ volume: 30 }), green(2000, 80), green(2500, 80), green(3000, 15)]);
    for (const s of specs) {
      expect(s.volume).toBe(30);
      expect(s.volumeChanges).toEqual([{ time: 2000, volume: 80 }, { time: 3000, volume: 15 }]);
    }
  });

  it.each(['spinner', 'slider'] as const)('%s 音量严格在绿线时刻改变，起点后 1ms 的绿线不提前套用', kind => {
    const [s] = volumeMap(kind, [redLine({ volume: 30 }), green(1000, 40), green(1001, 80)]);
    expect(s.volume).toBe(40);
    expect(s.volumeChanges).toEqual([{ time: 1001, volume: 80 }]);
  });

  it('终点及终点后的绿线不影响转盘循环；显式转盘音量继续优先', () => {
    const points = [redLine({ volume: 30 }), green(2000, 80), green(4000, 10), green(4004, 100)];
    expect(volumeMap('spinner', points)[0]).toMatchObject({ volume: 30, volumeChanges: [{ time: 2000, volume: 80 }] });
    const [explicit] = volumeMap('spinner', points, 45);
    expect(explicit.volume).toBe(45);
    expect(explicit.volumeChanges ?? []).toEqual([]);
  });

  it('滑条行尾音量仍忽略，slide 与 whistle 共用控制点音量', () => {
    const specs = volumeMap('slider', [redLine({ volume: 30 }), green(2000, 80)], 45);
    expect(specs.map(s => s.name)).toEqual(['sliderslide', 'sliderwhistle']);
    for (const s of specs) expect(s).toMatchObject({ volume: 30, volumeChanges: [{ time: 2000, volume: 80 }] });
  });

  it('同刻红绿线按既有胜者规则合并，红线音量及最低有效音量也参与', () => {
    const [s] = volumeMap('spinner', [redLine({ volume: 30 }), green(2000, 80), redLine({ time: 2000, volume: 60 }), redLine({ time: 2500, volume: 20 }), green(3000, 0)]);
    expect(s.volumeChanges).toEqual([{ time: 2000, volume: 80 }, { time: 2500, volume: 20 }, { time: 3000, volume: 5 }]);
  });

  it('无控制点沿用 general 默认音量', () => {
    const [s] = volumeMap('spinner', []);
    expect(s.volume).toBe(100);
    expect(s.volumeChanges ?? []).toEqual([]);
  });

  function automatedPlayer(rate = 1, delayed = false) {
    const ctx = new FakeContext();
    const clock = new FakeClock();
    let release = () => {};
    const gate = delayed ? new Promise<void>(resolve => { release = resolve; }) : Promise.resolve();
    const cache = new SampleCache({ context: ctx, fetcher: async () => { await gate; return new ArrayBuffer(8); } });
    const handles: { setVolumeSchedule: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[] = [];
    const play = vi.spyOn(cache, 'playLoop').mockImplementation(() => {
      const handle = { ended: false, setVolume: vi.fn(), setVolumeSchedule: vi.fn(), setRate: vi.fn(), stop: vi.fn(), stopAt: vi.fn() };
      handles.push(handle);
      return handle;
    });
    const player = new SlideLoopPlayer({ clock, cache, resolver: new SampleResolver(), playbackRate: () => rate });
    const s = spec({ objectId: 'a', startTime: 1000, endTime: 4000, volume: 30, volumeChanges: [{ time: 2000, volume: 80 }, { time: 3000, volume: 15 }] });
    player.setSliders([s]);
    return { ctx, clock, player, play, handles, s, release };
  }

  it.each([0.5, 1, 2])('音量事件按 %s 倍速精确排程，不等待逐帧跨线或提前生效', async rate => {
    const { clock, player, handles } = automatedPlayer(rate);
    clock.seek(900); clock.play(); player.update(); await flush();
    expect(handles[0].setVolumeSchedule).toHaveBeenCalledWith([
      { volume: 30, when: 10 + 0.1 / rate }, { volume: 80, when: 10 + 1.1 / rate }, { volume: 15, when: 10 + 2.1 / rate },
    ]);
    clock.currentTime = 2200; player.update();
    expect(handles).toHaveLength(1);
    expect(handles[0].setVolumeSchedule).toHaveBeenCalledTimes(1);
    player.dispose();
  });

  it('seek 到中段使用当时音量，回跳／暂停再播放不会沿用旧时间表', async () => {
    const { clock, player, handles } = automatedPlayer();
    clock.seek(2500); clock.play(); player.update(); await flush();
    expect(handles[0].setVolumeSchedule).toHaveBeenLastCalledWith([{ volume: 80, when: 10 }, { volume: 15, when: 10.5 }]);
    clock.pause(); clock.seek(1500); clock.play(); player.update(); await flush();
    expect(handles[0].stop).toHaveBeenCalledOnce();
    expect(handles[1].setVolumeSchedule).toHaveBeenLastCalledWith([{ volume: 30, when: 10 }, { volume: 80, when: 10.5 }, { volume: 15, when: 11.5 }]);
    player.dispose();
  });

  it('播放中改未来绿线和删除绿线就地替换自动化，音源不重启', async () => {
    const { clock, player, handles, s } = automatedPlayer();
    clock.seek(1500); clock.play(); player.update(); await flush();
    player.setSliders([{ ...s, volumeChanges: [{ time: 2000, volume: 60 }] }]); player.update(); await flush();
    expect(handles).toHaveLength(1);
    expect(handles[0].setVolumeSchedule).toHaveBeenLastCalledWith([{ volume: 30, when: 10 }, { volume: 60, when: 10.5 }]);
    player.setSliders([{ ...s, volumeChanges: [] }]); player.update(); await flush();
    expect(handles[0].setVolumeSchedule).toHaveBeenLastCalledWith([{ volume: 30, when: 10 }]);
    expect(handles[0].stop).not.toHaveBeenCalled();
    player.dispose();
  });

  it('延迟解码跨过绿线后用新的当前音量起播', async () => {
    const { ctx, clock, player, handles, play, release } = automatedPlayer(1, true);
    clock.seek(900); clock.play(); player.update();
    clock.currentTime = 2500; ctx.currentTime = 11.6; release(); await flush(); await flush();
    expect(play.mock.calls[0][1]?.volume).toBe(80);
    expect(handles[0].setVolumeSchedule).toHaveBeenLastCalledWith([{ volume: 80, when: 11.6 }, { volume: 15, when: 12.1 }]);
    player.dispose();
  });

  it('解码期间改绿线后仍能起播一次，使用最新时间表', async () => {
    const { clock, player, handles, s, release } = automatedPlayer(1, true);
    clock.seek(1500); clock.play(); player.update();
    player.setSliders([{ ...s, volumeChanges: [{ time: 2000, volume: 60 }] }]); player.update(); player.update();
    release(); await flush(); await flush();
    expect(handles).toHaveLength(1);
    expect(handles[0].setVolumeSchedule).toHaveBeenLastCalledWith([{ volume: 30, when: 10 }, { volume: 60, when: 10.5 }]);
    player.dispose();
  });

  it('解码完成时已经越过物件终点不补播', async () => {
    const { clock, player, play, release } = automatedPlayer(1, true);
    clock.seek(1500); clock.play(); player.update();
    clock.currentTime = 4500; release(); await flush(); await flush();
    expect(play).not.toHaveBeenCalled();
    player.dispose();
  });

  it('循环被声音上限淘汰后不逐帧重启', async () => {
    const { clock, ctx, player } = setup({ maxVoices: 1 });
    player.setSliders([spec({ objectId: 'a' }), spec({ objectId: 'b' })]);
    clock.seek(1200); clock.play(); player.update(); await flush();
    expect(ctx.sources).toHaveLength(2);
    for (let i = 0; i < 3; i++) { player.update(); await flush(); }
    expect(ctx.sources).toHaveLength(2);
    clock.currentTime = 2500; player.update();
    clock.currentTime = 1200; player.update(); await flush();
    expect(ctx.sources).toHaveLength(4);
    player.dispose();
  });
});

describe('spinnerSpinRate：autoplay 进度 → lazer 变频曲线', () => {
  const sp = spec({ objectId: 'sp', name: 'spinnerspin', startTime: 5000, endTime: 7000, spinsRequired: 5 });
  const msPerSpin = (2 * Math.PI) / AUTOPLAY_SPIN_RAD_PER_MS;

  it('常量 = lazer DrawableSpinner（20000/44100、40000/44100、100000/44100；0.05 rad/ms ≈ 477rpm）', () => {
    expect(SPINNER_FREQ_BASE).toBeCloseTo(20000 / 44100, 9);
    expect(SPINNER_FREQ_RATIO).toBeCloseTo(40000 / 44100, 9);
    expect(SPINNER_FREQ_MAX).toBeCloseTo(100000 / 44100, 9);
    expect(AUTOPLAY_SPIN_RAD_PER_MS).toBe(0.05);
    expect((AUTOPLAY_SPIN_RAD_PER_MS / (2 * Math.PI)) * 60000).toBeCloseTo(477.46, 1);
  });

  it('起点 = base；转满 SpinsRequired（进度 1）= base + ratio；进度超过后继续升高直到上限', () => {
    expect(spinnerSpinRate(sp, 5000)).toBeCloseTo(SPINNER_FREQ_BASE, 9);
    expect(spinnerSpinRate(sp, 5000 + 5 * msPerSpin)).toBeCloseTo(SPINNER_FREQ_BASE + SPINNER_FREQ_RATIO, 6);
    expect(spinnerSpinRate(sp, 5000 + 2.5 * msPerSpin)).toBeCloseTo(SPINNER_FREQ_BASE + 0.5 * SPINNER_FREQ_RATIO, 6);
    // 进度 2 → base + 2·ratio = 100000/44100 = 上限；之后封顶。
    expect(spinnerSpinRate(sp, 5000 + 10 * msPerSpin)).toBeCloseTo(SPINNER_FREQ_MAX, 6);
    expect(spinnerSpinRate(sp, 6999)).toBeCloseTo(SPINNER_FREQ_MAX, 6);
  });

  it('播放头在起点之前 → base（不出现负进度）；非 spinnerspin → 1（不变调）', () => {
    expect(spinnerSpinRate(sp, 4000)).toBeCloseTo(SPINNER_FREQ_BASE, 9);
    expect(spinnerSpinRate(spec({ objectId: 's', name: 'sliderslide' }), 1500)).toBe(1);
  });
});

describe('loopKey / tracker：同一物件多条循环各自独立', () => {
  it('slide 与 whistle 同 objectId 不同键；去掉 whistle 只停 whistle', () => {
    const t = new SlideLoopTracker();
    const slide = spec({ objectId: 'a', name: 'sliderslide' });
    const whistle = spec({ objectId: 'a', name: 'sliderwhistle' });
    expect(loopKey(slide)).not.toBe(loopKey(whistle));
    let diff = t.update([slide, whistle]);
    expect(diff.started.map(loopKey)).toEqual(['a|sliderslide', 'a|sliderwhistle']);
    diff = t.update([slide]);
    expect(diff.stopped.map(loopKey)).toEqual(['a|sliderwhistle']);
    expect(diff.started).toHaveLength(0);
  });
});

describe('SlideLoopPlayer：sliderwhistle / spinnerspin 发声', () => {
  it('同一滑条 slide + whistle → 两条 loop 源，各取自己的样本', async () => {
    const { ctx, clock, player, fetched } = setup();
    player.setSliders([
      spec({ objectId: 'a', name: 'sliderslide', bank: 'normal' }),
      spec({ objectId: 'a', name: 'sliderwhistle', bank: 'soft' }),
    ]);
    clock.seek(1200);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.sources.every((s) => s.loop)).toBe(true);
    expect(player.activeLoops).toBe(2);
    expect(fetched).toContain('/samples/official/v2/normal/sliderslide.wav');
    expect(fetched).toContain('/samples/official/v2/soft/sliderwhistle.wav');
  });

  it('spinnerspin → 官方无 bank 前缀样本 spinner/spinnerspin.wav（ppy LookupNames 回退 Gameplay/{Name}）', async () => {
    const { ctx, clock, player, fetched } = setup();
    player.setSliders([spec({ objectId: 'sp', name: 'spinnerspin', startTime: 5000, endTime: 7000, spinsRequired: 5 })]);
    clock.seek(5100);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);
    expect(fetched).toContain('/samples/official/v2/spinner/spinnerspin.wav');
  });
});

describe('SlideLoopPlayer：spinnerspin 变频 / 淡入 / 自然结束淡出（lazer DrawableSpinner）', () => {
  const msPerSpin = (2 * Math.PI) / AUTOPLAY_SPIN_RAD_PER_MS;
  const spin = () => spec({ objectId: 'sp', name: 'spinnerspin', startTime: 5000, endTime: 7000, spinsRequired: 5 });

  it('起播速率 = 当前进度的频率；逐帧 update 跟随 autoplay 进度升高', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spin()]);
    clock.seek(5000);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.sources[0].playbackRate.value).toBeCloseTo(SPINNER_FREQ_BASE, 6);

    clock.currentTime = 5000 + 5 * msPerSpin; // 转满 SpinsRequired
    player.update();
    expect(ctx.sources[0].playbackRate.value).toBeCloseTo(SPINNER_FREQ_BASE + SPINNER_FREQ_RATIO, 6);

    clock.currentTime = 6900; // 进度 > 2 → 封顶
    player.update();
    expect(ctx.sources[0].playbackRate.value).toBeCloseTo(SPINNER_FREQ_MAX, 6);
    expect(ctx.sources).toHaveLength(1); // 只改速率、不重启
  });

  it('spinnerspin 起播带 300ms 淡入（lazer VolumeTo(1, 300)）；滑条循环不淡入', async () => {
    const { cache, clock, player } = setup();
    const spy = vi.spyOn(cache, 'playLoop');
    player.setSliders([spin(), spec({ objectId: 'a', name: 'sliderslide', startTime: 4000, endTime: 6000, volume: 70 })]);
    clock.seek(5100);
    clock.play();
    player.update();
    await flush();
    const opts = spy.mock.calls.map((c) => c[1]);
    expect(opts).toContainEqual(expect.objectContaining({ volume: 80, fadeInMs: 300 }));
    expect(opts).toContainEqual(expect.objectContaining({ volume: 70, fadeInMs: 0 }));
  });

  it('中途 seek 进转盘 → 起播速率按落点进度（不从 base 重来）', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spin()]);
    clock.seek(5000 + 2.5 * msPerSpin);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources[0].playbackRate.value).toBeCloseTo(SPINNER_FREQ_BASE + 0.5 * SPINNER_FREQ_RATIO, 6);
  });

  it('滑条循环速率恒 1（不受变频逻辑影响）', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spec({ objectId: 'a', name: 'sliderslide', startTime: 1000, endTime: 3000 })]);
    clock.seek(1000);
    clock.play();
    player.update();
    await flush();
    clock.currentTime = 2500;
    player.update();
    expect(ctx.sources[0].playbackRate.value).toBe(1);
  });

  it('播过 endTime 自然结束 → 240ms 淡出后切断；seek/暂停 → 仍走快速淡出', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spin()]);
    clock.seek(6500);
    clock.play();
    player.update();
    await flush();
    clock.currentTime = 7010; // 自然越过 endTime
    player.update();
    expect(ctx.sources[0].stopped).toBe(true);
    expect(ctx.sources[0].stopWhen).toBeCloseTo(ctx.currentTime + 0.24 + VOICE_STOP_DELAY_S, 9);

    // 再次进入后 seek（clock 事件 → reset）→ 快速淡出。
    clock.seek(6000);
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(2);
    clock.seek(1000);
    expect(ctx.sources[1].stopped).toBe(true);
    expect(ctx.sources[1].stopWhen).toBeCloseTo(ctx.currentTime + VOICE_STOP_DELAY_S, 9);
  });

  it('滑条自然结束仍是快速停止（lazer slidingSample.Stop() 无淡出）', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spec({ objectId: 'a', name: 'sliderslide', startTime: 1000, endTime: 2000 })]);
    clock.seek(1500);
    clock.play();
    player.update();
    await flush();
    clock.currentTime = 2010;
    player.update();
    expect(ctx.sources[0].stopWhen).toBeCloseTo(ctx.currentTime + VOICE_STOP_DELAY_S, 9);
  });
});

// ---------------------------------------------------------------------------
// 2026-10-08：预取 + 前瞻精确排程（修「初次加载谱面时滑条身子音晚到」；与 hitsound 排程器同模型）
// ---------------------------------------------------------------------------

describe('SlideLoopPlayer：预取 + 前瞻精确排程', () => {
  it('setSliders 立即预取附近循环样本（首个滑条到来前已解码，不再临场下载）', async () => {
    const { player, fetched, resolver } = setup();
    player.setSliders([
      spec({ objectId: 'a' }),
      spec({ objectId: 'a', name: 'sliderwhistle', bank: 'soft' }),
      spec({ objectId: 'b', bank: 'drum', startTime: 3000, endTime: 4000 }),
      spec({ objectId: 'later', bank: 'soft', startTime: 60000, endTime: 61000 }),
    ]);
    await flush();
    expect(new Set(fetched)).toEqual(
      new Set([
        resolver.resolve('normal', 'sliderslide', 0),
        resolver.resolve('soft', 'sliderwhistle', 0),
        resolver.resolve('drum', 'sliderslide', 0),
      ]),
    );
  });

  it('起点在前瞻窗口（250ms）外 → 还不排程', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 2000 })]);
    clock.seek(600);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(0);
  });

  it('起点进入前瞻窗口 → 提前排程，循环在起点的精确 context 时刻开始（不再晚一帧）', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 2000 })]);
    clock.seek(900);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.sources[0].loop).toBe(true);
    expect(ctx.sources[0].startArgs?.when).toBeCloseTo(10.1, 9); // ctx 10s + 100ms
    expect(ctx.sources[0].stopped).toBe(false);
  });

  it('变速：起点换算按播放速率（rate 2 → 100 谱面 ms = 50ms）', async () => {
    const { ctx, clock, cache, resolver } = setup();
    const player = new SlideLoopPlayer({ clock, cache, resolver, playbackRate: () => 2 });
    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 2000 })]);
    clock.seek(900);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources[0].startArgs?.when).toBeCloseTo(10.05, 9);
  });

  it('终点进入前瞻窗口 → 预排停止于终点精确时刻（快速淡出）', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 2000 })]);
    clock.seek(1500);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources[0].stopped).toBe(false);
    clock.currentTime = 1850;
    ctx.currentTime = 10.35;
    player.update();
    expect(ctx.sources[0].stopWhen).toBeCloseTo(10.5 + VOICE_STOP_DELAY_S, 9);
  });

  it('比一帧还短的滑条：起止落在同一前瞻窗口 → 开始与停止都精确排程', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 1030 })]);
    clock.seek(900);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.sources[0].startArgs?.when).toBeCloseTo(10.1, 9);
    expect(ctx.sources[0].stopWhen).toBeCloseTo(10.13 + VOICE_STOP_DELAY_S, 9);
  });

  it('预排停止后暂停（时钟事件）→ 立即停，覆盖预排', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 2000 })]);
    clock.seek(1900);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources[0].stopWhen).toBeCloseTo(10.1 + VOICE_STOP_DELAY_S, 9);
    clock.pause();
    expect(ctx.sources[0].stopWhen).toBeCloseTo(ctx.currentTime + VOICE_STOP_DELAY_S, 9);
  });

  it('转盘自然结束：预排于 endTime 的 240ms 淡出（lazer fade_out_duration）', async () => {
    const { ctx, clock, player } = setup();
    player.setSliders([spec({ objectId: 'sp', name: 'spinnerspin', startTime: 5000, endTime: 7000, spinsRequired: 5 })]);
    clock.seek(6900);
    clock.play();
    player.update();
    await flush();
    expect(ctx.sources[0].stopWhen).toBeCloseTo(10.1 + 0.24 + VOICE_STOP_DELAY_S, 9);
  });

  it('样本还没解码完就到了起点 → 解码好立即开始（不丢），预排的停止照常', async () => {
    const ctx = new FakeContext();
    const clock = new FakeClock();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const cache = new SampleCache({ context: ctx, fetcher: async () => (await gate, new ArrayBuffer(8)) });
    const player = new SlideLoopPlayer({ clock, cache, resolver: new SampleResolver() });
    player.setSliders([spec({ objectId: 'a', startTime: 1000, endTime: 2000 })]);
    clock.seek(950);
    clock.play();
    player.update();
    ctx.currentTime = 10.2; // 解码拖到起点之后
    release();
    await flush();
    await flush();
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.sources[0].startArgs?.when).toBe(10.2);
  });
});

it('indexes overlapping long and short loops across seeks and half-open endpoints', () => {
  const specs: SlideLoopSpec[] = Array.from({ length: 1025 }, (_, i) => ({
    objectId: String(i), name: 'sliderslide', bank: 'normal', volume: 100,
    startTime: Math.floor(i / 2) * 10, endTime: Math.floor(i / 2) * 10 + (i % 47 === 0 ? 3000 : 8),
  }));
  const index = new SlideLoopIndex(specs);
  for (const start of [-10, 0, 8, 4096, 10000, 150, 1000, 12]) {
    for (const width of [2, 250]) expect(index.intersecting(start, start + width)).toEqual(plannedSlideLoops(specs, start, start + width));
  }
});
