// sliderEvents 测试。期望值手工推导自
// ppy/osu osu.Game/Rulesets/Objects/SliderEventGenerator.cs（事件序列、TAIL_LENIENCY=-36、
// max_length=100000、minDistanceFromEnd=velocity×10、reversed span 反转、legacyLastTick 偶数 span 反转）
// 与 ppy/osu osu.Game.Rulesets.Osu/Objects/Slider.cs ApplyDefaultsToSelf
// （TickDistance = Velocity × 红线 beatLength 原值 / SliderTickRate，故意保留浮点误差）。
import { describe, expect, it } from 'vitest';
import { ControlPoints } from '@/editor/beatmap/controlPoints';
import type { TimingPointRow } from '@/editor/beatmap/types';
import { createSlider } from '@/editor/objects/hitObject';
import {
  generateSliderEvents,
  generateSliderEventsFor,
  sliderTickDistance,
  TAIL_LENIENCY,
  type SliderEvent,
} from '@/editor/objects/sliderEvents';

function red(time: number, beatLength: number): TimingPointRow {
  return { time, beatLength, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 0, uninherited: true, effects: 0 };
}

function green(time: number, beatLength: number): TimingPointRow {
  return { time, beatLength, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 0, uninherited: false, effects: 0 };
}

/** 摘出 (type, time) 序列便于整体比对。 */
function seq(events: SliderEvent[]): [string, number][] {
  return events.map((e) => [e.type, e.time]);
}

describe('generateSliderEvents 主 fixture（2 span 折返）', () => {
  // 红线 500ms@0、SM=1 → velocity=0.2；tickRate=1 → tickDistance=100；
  // 路径长 350、spanCount=2、start=1000 → spanDuration=1750、总长 3500。
  const events = generateSliderEvents(1000, 1750, 0.2, 100, 350, 2);

  it('事件序列与 ppy 完全一致（含顺序）', () => {
    expect(seq(events)).toEqual([
      ['head', 1000],
      ['tick', 1500], // span0 d=100
      ['tick', 2000], // span0 d=200
      ['tick', 2500], // span0 d=300
      ['repeat', 2750],
      ['tick', 3000], // span1 reversed，列表反转后按时间升序
      ['tick', 3500],
      ['tick', 4000],
      ['legacyLastTick', 4464], // max(1000+3500/2, 4500-36)
      ['tail', 4500],
    ]);
  });

  it('head / tail / repeat 字段', () => {
    const head = events[0];
    expect(head).toMatchObject({ type: 'head', time: 1000, spanIndex: 0, spanStartTime: 1000, pathProgress: 0 });

    const repeat = events[4];
    expect(repeat).toMatchObject({ type: 'repeat', time: 2750, spanIndex: 0, spanStartTime: 1000, pathProgress: 1 });

    const tail = events[9];
    // spanCount=2 为偶数 → tail 回到路径起点
    expect(tail).toMatchObject({ type: 'tail', time: 4500, spanIndex: 1, spanStartTime: 2750, pathProgress: 0 });
  });

  it('span0 tick 的 pathProgress 与 spanStartTime', () => {
    expect(events[1]).toMatchObject({ spanIndex: 0, spanStartTime: 1000 });
    expect(events[1].pathProgress).toBeCloseTo(2 / 7, 10);
    expect(events[2].pathProgress).toBeCloseTo(4 / 7, 10);
    expect(events[3].pathProgress).toBeCloseTo(6 / 7, 10);
  });

  it('reversed span：tick 从路径起点生成后反转列表（pathProgress 不反转）', () => {
    // span1 spanStartTime=2750；timeProgress=1-pathProgress → 时间 4000/3500/3000，反转后升序
    expect(events[5]).toMatchObject({ type: 'tick', time: 3000, spanIndex: 1, spanStartTime: 2750 });
    expect(events[5].pathProgress).toBeCloseTo(6 / 7, 10);
    expect(events[6].pathProgress).toBeCloseTo(4 / 7, 10);
    expect(events[7].pathProgress).toBeCloseTo(2 / 7, 10);
  });

  it('legacyLastTick：max(start+duration/2, end−36)，偶数 span progress 反转', () => {
    const llt = events[8];
    expect(llt).toMatchObject({ type: 'legacyLastTick', time: 4464, spanIndex: 1, spanStartTime: 2750 });
    // (4464−2750)/1750 = 0.979428…，spanCount=2 偶数 → 1−p = 36/1750
    expect(llt.pathProgress).toBeCloseTo(36 / 1750, 10);
  });

  it('TAIL_LENIENCY 常量 = -36', () => {
    expect(TAIL_LENIENCY).toBe(-36);
  });
});

describe('generateSliderEvents 边界', () => {
  it('spanCount=1：无 repeat，tail pathProgress=1，legacyLastTick 不反转', () => {
    // 路径长 350、velocity 0.2 → spanDuration 1750、end=2750
    const events = generateSliderEvents(1000, 1750, 0.2, 100, 350, 1);
    expect(seq(events)).toEqual([
      ['head', 1000],
      ['tick', 1500],
      ['tick', 2000],
      ['tick', 2500],
      ['legacyLastTick', 2714], // max(1000+875, 2750−36)
      ['tail', 2750],
    ]);
    const llt = events[4];
    // (2714−1000)/1750 = 0.9794…，spanCount=1 奇数不反转
    expect(llt.pathProgress).toBeCloseTo(1714 / 1750, 10);
    expect(events[5]).toMatchObject({ type: 'tail', spanIndex: 0, pathProgress: 1 });
  });

  it('tickDistance=0：不生成 tick', () => {
    const events = generateSliderEvents(1000, 1750, 0.2, 0, 350, 1);
    expect(events.filter((e) => e.type === 'tick')).toHaveLength(0);
  });

  it('tickDistance ≥ length：clamp 到 length 后首个候选即落入端点 exclusion → 无 tick', () => {
    // clamp(400, 0, 350)=350；d=350 ≤ 350 进入循环但 350 ≥ 350−2 → break
    const events = generateSliderEvents(1000, 1750, 0.2, 400, 350, 1);
    expect(events.filter((e) => e.type === 'tick')).toHaveLength(0);
  });

  it('minDistanceFromEnd = velocity×10：距路径末端不足 2px 的 tick 被排除', () => {
    // length=102、tickDistance=100、velocity=0.2 → minDistanceFromEnd=2
    // d=100 ≤ 102 但 100 ≥ 102−2=100 → break → 无 tick
    expect(generateSliderEvents(0, 510, 0.2, 100, 102, 1).filter((e) => e.type === 'tick')).toHaveLength(0);
    // length=103 → 100 < 101 → 恰好 1 个 tick
    const withTick = generateSliderEvents(0, 515, 0.2, 100, 103, 1).filter((e) => e.type === 'tick');
    expect(withTick).toHaveLength(1);
    expect(withTick[0].pathProgress).toBeCloseTo(100 / 103, 10);
  });

  it('max_length=100000：超出部分不生成 tick，pathProgress 分母用截断后长度', () => {
    const events = generateSliderEvents(0, 750000, 0.2, 100, 150000, 1);
    const ticks = events.filter((e) => e.type === 'tick');
    // d=100…99900（d ≥ 100000−2 时 break）→ 999 个
    expect(ticks).toHaveLength(999);
    expect(ticks[ticks.length - 1].pathProgress).toBeCloseTo(0.999, 10);
  });

  it('短滑条（duration=60ms）：legacyLastTick 取 start+duration/2 分支', () => {
    // duration=60 → max(start+30, start+60−36=start+24) = start+30
    const events = generateSliderEvents(1000, 60, 0.2, 100, 12, 1);
    const llt = events.find((e) => e.type === 'legacyLastTick')!;
    expect(llt.time).toBe(1030);
    // (1030−1000)/60 = 0.5，奇数 span 不反转
    expect(llt.pathProgress).toBeCloseTo(0.5, 10);
  });

  it('3 span：两个 repeat，pathProgress 交替 1/0，tail 在路径末端', () => {
    const events = generateSliderEvents(1000, 1750, 0.2, 100, 350, 3);
    const repeats = events.filter((e) => e.type === 'repeat');
    expect(repeats.map((r) => [r.time, r.pathProgress])).toEqual([
      [2750, 1],
      [4500, 0],
    ]);
    const tail = events[events.length - 1];
    expect(tail).toMatchObject({ type: 'tail', time: 6250, spanIndex: 2, spanStartTime: 4500, pathProgress: 1 });
    // spanCount=3 奇数 → legacyLastTick progress 不反转：(6214−4500)/1750
    const llt = events[events.length - 2];
    expect(llt.type).toBe('legacyLastTick');
    expect(llt.time).toBe(6214);
    expect(llt.pathProgress).toBeCloseTo(1714 / 1750, 10);
  });
});

describe('sliderTickDistance（Slider.cs ApplyDefaultsToSelf 语义）', () => {
  it('= velocity × 红线 beatLength 原值 / tickRate（不用调整后 beatLength）', () => {
    // 红线 500 + 绿线 SV=2 → velocity=0.4，但 scoringDistance 用红线原值 500 → 200
    const cps = new ControlPoints([red(0, 500), green(0, -50)]);
    expect(sliderTickDistance(0, 1, 1, cps)).toBe(200);
  });

  it('故意保留浮点误差：88bpm SM=2 时 scoringDistance ≠ 200', () => {
    const bl = 60000 / 88; // 681.8181818181819
    const cps = new ControlPoints([red(0, bl)]);
    const td = sliderTickDistance(0, 2, 1, cps);
    // velocity=0.29333…，velocity×beatLength = 200.00000000000003（ppy WARNING 注释的刻意行为）
    expect(td).toBe(200.00000000000003);
    expect(td).not.toBe(200);
  });

  it('tickRate 放大 tick 间距', () => {
    const cps = new ControlPoints([red(0, 500)]);
    expect(sliderTickDistance(0, 1, 2, cps)).toBe(50);
  });
});

describe('generateSliderEventsFor（Slider + ControlPoints 便捷包装）', () => {
  it('与手工参数调用一致：spanDuration = pathDistance / velocity', () => {
    const cps = new ControlPoints([red(0, 500)]);
    const slider = createSlider({
      x: 0,
      y: 0,
      time: 1000,
      spanCount: 2,
      curvePoints: [
        { x: 0, y: 0, type: 'L' },
        { x: 350, y: 0 },
      ],
    });
    // velocity=0.2 → spanDuration=350/0.2=1750，tickDistance=100
    const events = generateSliderEventsFor(slider, 350, { controlPoints: cps, sliderMultiplier: 1, sliderTickRate: 1 });
    expect(seq(events)).toEqual(seq(generateSliderEvents(1000, 1750, 0.2, 100, 350, 2)));
  });

  it('绿线 SV 影响 velocity 从而影响 spanDuration', () => {
    const cps = new ControlPoints([red(0, 500), green(0, -50)]); // SV=2 → velocity=0.4
    const slider = createSlider({ x: 0, y: 0, time: 1000, spanCount: 1, curvePoints: [{ x: 0, y: 0, type: 'L' }, { x: 200, y: 0 }] });
    const events = generateSliderEventsFor(slider, 200, { controlPoints: cps, sliderMultiplier: 1, sliderTickRate: 1 });
    // spanDuration = 200/0.4 = 500；tickDistance = 0.4×500/1 = 200 ≥ length → 无 tick
    const tail = events[events.length - 1];
    expect(tail).toMatchObject({ type: 'tail', time: 1500 });
    expect(events.filter((e) => e.type === 'tick')).toHaveLength(0);
  });
});
