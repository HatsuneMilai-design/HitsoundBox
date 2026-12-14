// hitsound/eventTable.ts 测试。
// 语义基准：ppy/osu LegacyBeatmapDecoder.applySamples（圈/转盘 EndTime+5、滑条本体
// Start+6、节点 Start+i*Duration/spanCount+5 的 SamplePointAt 容差）与
// ConvertHitObjectParser.convertSoundType（hitnormal 恒在、无 Normal 位时 IsLayered 叠层、
// 样本顺序 normal→finish→whistle→clap）、Slider.cs PopulateNodeSamples
// （节点缺省 = 本体样本拷贝、tick = 本体 hitnormal 改名 slidertick）。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type EditorBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import {
  buildHitSoundEvents,
  HitSoundEventTable,
  type HitSoundEvent,
} from '@/editor/hitsound/eventTable';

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

function eventsOf(bm: EditorBeatmap): HitSoundEvent[] {
  return buildHitSoundEvents(bm, new EditorDerivedState(bm));
}

describe('buildHitSoundEvents：圈/转盘', () => {
  it('圈 = 头部一个事件，无 addition 时只有 hitnormal（非叠层）', () => {
    const bm = makeBeatmap((d) => {
      d.hitObjects.push(createCircle({ x: 100, y: 100, time: 1000, id: 'c1' }));
    });
    const events = eventsOf(bm);
    expect(events).toHaveLength(1);
    expect(events[0].time).toBe(1000);
    expect(events[0].objectId).toBe('c1');
    expect(events[0].samples.map((s) => s.name)).toEqual(['hitnormal']);
    expect(events[0].samples[0].bank).toBe('normal');
    expect(events[0].samples[0].layered).toBe(false);
  });

  it('addition 全开：hitnormal 恒在（叠层）+ 顺序 normal→finish→whistle→clap', () => {
    const bm = makeBeatmap((d) => {
      d.hitObjects.push(
        createCircle({
          x: 100,
          y: 100,
          time: 1000,
          hitSound: { whistle: true, finish: true, clap: true },
          hitSample: { normalSet: 'soft', additionSet: 'drum', customIndex: 0, volume: 0 },
        }),
      );
    });
    const [e] = eventsOf(bm);
    expect(e.samples.map((s) => s.name)).toEqual(['hitnormal', 'hitfinish', 'hitwhistle', 'hitclap']);
    expect(e.samples[0]).toMatchObject({ bank: 'soft', layered: true });
    // addition 走 additionSet
    expect(e.samples[1].bank).toBe('drum');
    expect(e.samples[2].bank).toBe('drum');
    expect(e.samples[3].bank).toBe('drum');
    expect(e.samples[1].layered).toBe(false);
  });

  it('转盘 = 结束事件（time = endTime）', () => {
    const bm = makeBeatmap((d) => {
      d.hitObjects.push(createSpinner({ time: 1000, endTime: 1800, id: 'sp1' }));
    });
    const events = eventsOf(bm);
    expect(events).toHaveLength(1);
    expect(events[0].time).toBe(1800);
    expect(events[0].kind).toBe('spinner');
  });

  it('事件表按时间排序', () => {
    const bm = makeBeatmap((d) => {
      d.hitObjects.push(
        createSpinner({ time: 500, endTime: 900 }),
        createCircle({ x: 0, y: 0, time: 300 }),
        createCircle({ x: 0, y: 0, time: 1200 }),
      );
    });
    expect(eventsOf(bm).map((e) => e.time)).toEqual([300, 900, 1200]);
  });
});

describe('buildHitSoundEvents：控制点继承与 +5ms 容差', () => {
  it('物件 volume=0 → 继承控制点 volume；显式 volume 优先', () => {
    const bm = makeBeatmap((d) => {
      d.timingPoints.push(redLine({ time: 500, volume: 60, uninherited: false, beatLength: -100 }));
      d.hitObjects.push(
        createCircle({ x: 0, y: 0, time: 1000, id: 'inherit' }),
        createCircle({
          x: 0,
          y: 0,
          time: 1200,
          id: 'explicit',
          hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 80 },
        }),
      );
    });
    const events = eventsOf(bm);
    expect(events.find((e) => e.objectId === 'inherit')!.samples[0].volume).toBe(60);
    expect(events.find((e) => e.objectId === 'explicit')!.samples[0].volume).toBe(80);
  });

  it('红绿线音量写成 0（老图）：物件不写音量时按 stable 最低 5% 播放，不当成 100%；物件显式音量照旧优先（2026-10-09 用户反馈）', () => {
    const bm = makeBeatmap((d) => {
      d.general.sampleVolume = 100;
      d.timingPoints.push(redLine({ time: 500, volume: 0, uninherited: false, beatLength: -100 }));
      d.hitObjects.push(
        createCircle({ x: 0, y: 0, time: 1000, id: 'inherit' }),
        createCircle({
          x: 0,
          y: 0,
          time: 1200,
          id: 'explicit',
          hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 40 },
        }),
      );
    });
    const events = eventsOf(bm);
    expect(events.find((e) => e.objectId === 'inherit')!.samples[0].volume).toBe(5);
    expect(events.find((e) => e.objectId === 'explicit')!.samples[0].volume).toBe(40);
  });

  it('+5ms 容差：控制点落在 EndTime+5 之内即生效（圈 EndTime=time）', () => {
    const bm = makeBeatmap((d) => {
      // 圈 time=1000 → 查询点 1005：1005 处的绿线（volume 45）恰好在边界上生效。
      d.timingPoints.push(redLine({ time: 1005, volume: 45, uninherited: false, beatLength: -100 }));
      d.hitObjects.push(
        createCircle({ x: 0, y: 0, time: 1000, id: 'boundary' }),
        createCircle({ x: 0, y: 0, time: 999, id: 'before' }), // 999+5=1004 < 1005
      );
    });
    const events = eventsOf(bm);
    expect(events.find((e) => e.objectId === 'boundary')!.samples[0].volume).toBe(45);
    expect(events.find((e) => e.objectId === 'before')!.samples[0].volume).toBe(100);
  });

  it('customIndex=0 → 继承控制点 sampleIndex；显式 ≥2 透传', () => {
    const bm = makeBeatmap((d) => {
      d.timingPoints.push(redLine({ time: 500, sampleIndex: 2, uninherited: false, beatLength: -100 }));
      d.hitObjects.push(
        createCircle({ x: 0, y: 0, time: 1000, id: 'inherit' }),
        createCircle({
          x: 0,
          y: 0,
          time: 1200,
          id: 'explicit',
          hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 3, volume: 0 },
        }),
      );
    });
    const events = eventsOf(bm);
    expect(events.find((e) => e.objectId === 'inherit')!.samples[0].customIndex).toBe(2);
    expect(events.find((e) => e.objectId === 'explicit')!.samples[0].customIndex).toBe(3);
  });

  it('无控制点 → General 默认（sampleSet/sampleVolume）', () => {
    const data = createEmptyBeatmapData();
    data.general.sampleSet = 'soft';
    data.general.sampleVolume = 70;
    data.hitObjects.push(createCircle({ x: 0, y: 0, time: 100 }));
    const bm = new EditorBeatmap(data);
    const [e] = eventsOf(bm);
    // bank 走物件显式 normalSet（模型恒显式）；volume 继承 general.sampleVolume。
    expect(e.samples[0].volume).toBe(70);
  });

  it('sampleRef 透传到每个样本', () => {
    const bm = makeBeatmap((d) => {
      d.hitObjects.push(
        createCircle({
          x: 0,
          y: 0,
          time: 100,
          hitSound: { whistle: true, finish: false, clap: false },
          hitSample: {
            normalSet: 'normal',
            additionSet: 'normal',
            customIndex: 0,
            volume: 0,
            sampleRef: { kind: 'library', entryKey: '/community/7|a/b.wav' },
          },
        }),
      );
    });
    const [e] = eventsOf(bm);
    for (const s of e.samples) expect(s.sampleRef?.entryKey).toBe('/community/7|a/b.wav');
  });
});

describe('buildHitSoundEvents：滑条节点与 tick', () => {
  // 红线 500ms、SM 1.4 → velocity 0.28px/ms；pixelLength 280 → spanDuration 1000ms；
  // tickDistance = 0.28×500/1 = 140px → 每 span 一个 tick（progress 0.5）。
  function sliderBeatmap(): EditorBeatmap {
    return makeBeatmap((d) => {
      d.hitObjects.push(
        createSlider({
          x: 100,
          y: 100,
          time: 1000,
          id: 's1',
          spanCount: 2,
          curvePoints: [
            { x: 100, y: 100, type: 'L' },
            { x: 380, y: 100 },
          ],
          pixelLength: 280,
          hitSound: { whistle: true, finish: false, clap: false },
          hitSample: { normalSet: 'soft', additionSet: 'drum', customIndex: 0, volume: 0 },
          edgeSounds: [
            { whistle: true, finish: false, clap: false },
            { whistle: false, finish: true, clap: false },
            { whistle: false, finish: false, clap: true },
          ],
          edgeSets: [
            { normalSet: 'soft', additionSet: 'drum' },
            { normalSet: 'drum', additionSet: 'soft' },
            { normalSet: 'normal', additionSet: 'normal' },
          ],
        }),
      );
    });
  }

  it('节点事件 = head/repeat/tail（时间 1000/2000/3000），逐节点 edgeSounds + edgeSets', () => {
    const events = eventsOf(sliderBeatmap()).filter((e) => e.kind === 'slider-node');
    expect(events.map((e) => [e.nodeIndex, e.time])).toEqual([
      [0, 1000],
      [1, 2000],
      [2, 3000],
    ]);
    // head：edgeSounds[0] whistle + edgeSets[0]（normal hitnormal / drum whistle）
    expect(events[0].samples.map((s) => [s.name, s.bank])).toEqual([
      ['hitnormal', 'soft'],
      ['hitwhistle', 'drum'],
    ]);
    // repeat1：finish
    expect(events[1].samples.map((s) => [s.name, s.bank])).toEqual([
      ['hitnormal', 'drum'],
      ['hitfinish', 'soft'],
    ]);
    // tail：clap
    expect(events[2].samples.map((s) => [s.name, s.bank])).toEqual([
      ['hitnormal', 'normal'],
      ['hitclap', 'normal'],
    ]);
  });

  it('tick 事件 = 本体 hitnormal 改名 slidertick（bank/volume 随本体），每 span 一个', () => {
    const events = eventsOf(sliderBeatmap()).filter((e) => e.kind === 'slider-tick');
    expect(events.map((e) => e.time)).toEqual([1500, 2500]);
    for (const e of events) {
      expect(e.samples).toHaveLength(1);
      expect(e.samples[0].name).toBe('slidertick');
      expect(e.samples[0].bank).toBe('soft'); // 本体 normalSet
    }
  });

  it('滑条本体继承取 Start+6：绿线落在 (Start+5, Start+6] 只影响本体不影响圈语义', () => {
    const bm = makeBeatmap((d) => {
      // 绿线在 1006：本体查询点 Start+6=1006 命中（volume 33）；
      // 节点 0 查询点 Start+5=1005 不命中（保持 100）。
      d.timingPoints.push(redLine({ time: 1006, volume: 33, uninherited: false, beatLength: -100 }));
      d.hitObjects.push(
        createSlider({
          x: 100,
          y: 100,
          time: 1000,
          id: 's1',
          curvePoints: [
            { x: 100, y: 100, type: 'L' },
            { x: 380, y: 100 },
          ],
          pixelLength: 280,
        }),
      );
    });
    const events = eventsOf(bm);
    const tick = events.find((e) => e.kind === 'slider-tick')!;
    const head = events.find((e) => e.kind === 'slider-node' && e.nodeIndex === 0)!;
    expect(tick.samples[0].volume).toBe(33);
    expect(head.samples[0].volume).toBe(100);
  });

  it('节点 volume 继承取节点时间 +5', () => {
    const bm = makeBeatmap((d) => {
      // 绿线在 2005：repeat1（2000）查询点 2005 命中；tail（3000）也命中（之后的最近点）。
      d.timingPoints.push(redLine({ time: 2005, volume: 55, uninherited: false, beatLength: -100 }));
      d.hitObjects.push(
        createSlider({
          x: 100,
          y: 100,
          time: 1000,
          id: 's1',
          spanCount: 2,
          curvePoints: [
            { x: 100, y: 100, type: 'L' },
            { x: 380, y: 100 },
          ],
          pixelLength: 280,
        }),
      );
    });
    const nodes = eventsOf(bm).filter((e) => e.kind === 'slider-node');
    expect(nodes[0].samples[0].volume).toBe(100); // head @1000 → 1005 前
    expect(nodes[1].samples[0].volume).toBe(55); // repeat1 @2000 → +5 命中
    expect(nodes[2].samples[0].volume).toBe(55); // tail @3000 → 之后最近仍是该点
  });

  it('edgeSets 缺省跟随本体 hitSample bank（ppy PopulateNodeSamples：节点缺省=本体拷贝）', () => {
    const bm = makeBeatmap((d) => {
      d.hitObjects.push(
        createSlider({
          x: 100,
          y: 100,
          time: 1000,
          id: 's1',
          curvePoints: [
            { x: 100, y: 100, type: 'L' },
            { x: 380, y: 100 },
          ],
          pixelLength: 280,
          hitSample: { normalSet: 'soft', additionSet: 'drum', customIndex: 0, volume: 0 },
          // edgeSets 缺省
        }),
      );
    });
    const head = eventsOf(bm).find((e) => e.kind === 'slider-node' && e.nodeIndex === 0)!;
    expect(head.samples[0].bank).toBe('soft');
  });
});

describe('HitSoundEventTable：订阅重建 + 防抖', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('编辑后 150ms 防抖重建；连续编辑只重建一次', () => {
    const bm = makeBeatmap((d) => {
      d.hitObjects.push(createCircle({ x: 0, y: 0, time: 100 }));
    });
    const derived = new EditorDerivedState(bm);
    const table = new HitSoundEventTable(bm, derived);
    expect(table.events).toHaveLength(1);

    let notified = 0;
    table.subscribe(() => notified++);

    bm.addObject(createCircle({ x: 0, y: 0, time: 200 }));
    bm.addObject(createCircle({ x: 0, y: 0, time: 300 }));
    // 防抖窗口内：未重建
    expect(table.events).toHaveLength(1);
    vi.advanceTimersByTime(149);
    expect(table.events).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(table.events).toHaveLength(3);
    expect(notified).toBe(1);
    table.dispose();
  });

  it('flush() 立即重建；dispose 后不再响应', () => {
    const bm = makeBeatmap();
    const derived = new EditorDerivedState(bm);
    const table = new HitSoundEventTable(bm, derived);
    bm.addObject(createCircle({ x: 0, y: 0, time: 200 }));
    table.flush();
    expect(table.events).toHaveLength(1);

    table.dispose();
    bm.addObject(createCircle({ x: 0, y: 0, time: 400 }));
    vi.advanceTimersByTime(500);
    expect(table.events).toHaveLength(1);
  });
});

describe('buildHitSoundEvents：inherit 标记（Phase 8 .osu 0=inherit 语义）', () => {
  it('normalSetInherit：bank 取控制点 sampleSet（ppy BankSpecified=false → SampleBank）', () => {
    const bm = makeBeatmap((d) => {
      d.general.sampleSet = 'drum';
      d.timingPoints = [redLine({ time: 0, sampleSet: 'soft' })];
      d.hitObjects.push(
        createCircle({
          x: 100,
          y: 100,
          time: 1000,
          hitSound: { whistle: true, finish: false, clap: false },
          hitSample: {
            normalSet: 'normal',
            additionSet: 'normal',
            customIndex: 0,
            volume: 0,
            normalSetInherit: true,
            additionSetInherit: true,
          },
        }),
      );
    });
    const ev = eventsOf(bm)[0];
    // 控制点（soft）决定 normal 与 additions bank（全继承）。
    expect(ev.samples[0].bank).toBe('soft');
    expect(ev.samples[1].bank).toBe('soft');
  });

  it('additionSetInherit + 显式 normalSet：additions 跟随 normalSet（ppy EditorAutoBank）', () => {
    const bm = makeBeatmap((d) => {
      d.timingPoints = [redLine({ time: 0, sampleSet: 'soft' })];
      d.hitObjects.push(
        createCircle({
          x: 100,
          y: 100,
          time: 1000,
          hitSound: { whistle: true, finish: false, clap: false },
          hitSample: {
            normalSet: 'drum',
            additionSet: 'normal',
            customIndex: 0,
            volume: 0,
            additionSetInherit: true,
          },
        }),
      );
    });
    const ev = eventsOf(bm)[0];
    expect(ev.samples[0].bank).toBe('drum'); // hitnormal 显式
    expect(ev.samples[1].bank).toBe('drum'); // whistle 跟随 normalSet
  });

  it('滑条节点 edgeSets inherit：节点 bank 取控制点；显式节点不受控制点影响', () => {
    const bm = makeBeatmap((d) => {
      d.timingPoints = [redLine({ time: 0, sampleSet: 'drum' })];
      d.hitObjects.push(
        createSlider({
          x: 100,
          y: 100,
          time: 1000,
          curvePoints: [
            { x: 100, y: 100, type: 'L' },
            { x: 300, y: 100 },
          ],
          spanCount: 1,
          pixelLength: 200,
          edgeSets: [
            { normalSet: 'normal', additionSet: 'normal', normalSetInherit: true, additionSetInherit: true },
            { normalSet: 'soft', additionSet: 'normal', additionSetInherit: true },
          ],
        }),
      );
    });
    const events = eventsOf(bm).filter((e) => e.kind === 'slider-node');
    expect(events[0].samples[0].bank).toBe('drum'); // 节点 0 全继承 → 控制点
    expect(events[1].samples[0].bank).toBe('soft'); // 节点 1 显式
    expect(events[1].samples[1]?.bank).toBeUndefined(); // 无 addition flags
  });
});

// 2026-10-08 ppy 对齐：ConvertHitObjectParser 对滑条行尾 split[10] 用 banksOnly=true——
// 只读 normal/addition bank；customIndex / volume / filename 不读（节点 SampleBankInfo
// 克隆自它，同样为 0/空）→ 滑条节点与 tick 的音量、自定义槽只来自红/绿线，文件名不生效。
// 圈/转盘读完整行尾（不受影响）。
describe('ppy 对齐：滑条行尾只读 bank（banksOnly）', () => {
  const REF = { kind: 'library' as const, entryKey: 'https://cdn|hitsounds/kick.wav' };
  const EXTRAS = { customIndex: 3, volume: 80, rawFilename: 'custom.wav', sampleRef: REF };

  function bm() {
    return makeBeatmap((d) => {
      d.timingPoints = [redLine({ time: 0, volume: 60, sampleIndex: 0 })];
      d.hitObjects.push(
        createSlider({
          x: 100,
          y: 100,
          time: 1000,
          id: 's1',
          spanCount: 2,
          curvePoints: [
            { x: 100, y: 100, type: 'L' },
            { x: 380, y: 100 },
          ],
          pixelLength: 280,
          hitSample: { normalSet: 'soft', additionSet: 'drum', ...EXTRAS },
        }),
        createCircle({ x: 0, y: 0, time: 5000, id: 'c1', hitSample: { normalSet: 'soft', additionSet: 'drum', ...EXTRAS } }),
      );
    });
  }

  it('滑条节点 / tick：音量与自定义槽取红/绿线，文件名与音效库绑定不参与；bank 照读', () => {
    const events = eventsOf(bm()).filter((e) => e.objectId === 's1');
    expect(events.length).toBeGreaterThan(3); // 3 节点 + tick
    for (const e of events) {
      for (const s of e.samples) {
        expect(s.volume).toBe(60);
        expect(s.customIndex).toBe(0);
        expect(s.sampleRef).toBeUndefined();
        expect(s.rawFilename).toBeUndefined();
      }
    }
    const head = events.find((e) => e.kind === 'slider-node' && e.nodeIndex === 0)!;
    expect(head.samples[0].bank).toBe('soft');
  });

  it('圈不受影响：行尾音量 / 自定义槽 / 文件名照常生效', () => {
    const c = eventsOf(bm()).find((e) => e.objectId === 'c1')!;
    expect(c.samples[0].volume).toBe(80);
    expect(c.samples[0].customIndex).toBe(3);
    expect(c.samples[0].sampleRef).toEqual(REF);
    expect(c.samples[0].rawFilename).toBe('custom.wav');
  });
});
