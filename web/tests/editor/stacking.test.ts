// stacking 测试。期望值手工推导自
// ppy/osu osu.Game.Rulesets.Osu/Beatmaps/OsuBeatmapProcessor.cs（新旧两套堆叠算法、
// STACK_DISTANCE=3、阈值=(int)preempt×stackLeniency、圈分支 (int) 截断/滑条分支不截断、
// 负堆叠下压、spinner 新算法跳过/旧算法不排除、旧算法 startTime=j.StartTime stable bug）、
// ppy/osu osu.Game.Rulesets.Osu.Tests/StackingTest.cs（两个 edge case 移植）与
// osu.Game.Rulesets.Osu.Tests/Resources/Testing/Beatmaps/old-stacking.osu（19 物件旧算法全量，
// 期望 stackHeight 取自 old-stacking-expected-conversion.json 的位置差并逐对象模拟验证）。
import { describe, expect, it } from 'vitest';
import { ControlPoints } from '@/editor/beatmap/controlPoints';
import type { TimingPointRow } from '@/editor/beatmap/types';
import { approachPreempt, circleScale } from '@/editor/core/difficulty';
import { sliderVelocityAt } from '@/editor/objects/hitObject';
import { computeSliderPath } from '@/editor/objects/sliderPath';
import { applyStacking, STACK_DISTANCE, stackOffset, type StackingSubject } from '@/editor/core/stacking';

function circle(time: number, x = 0, y = 0): StackingSubject {
  return { kind: 'circle', startTime: time, endTime: time, x, y, endX: x, endY: y, stackHeight: 0 };
}

function sliderSubj(startTime: number, endTime: number, x: number, y: number, endX: number, endY: number): StackingSubject {
  return { kind: 'slider', startTime, endTime, x, y, endX, endY, stackHeight: 0 };
}

function spinnerSubj(startTime: number, endTime: number, x = 0, y = 0): StackingSubject {
  return { kind: 'spinner', startTime, endTime, x, y, endX: x, endY: y, stackHeight: 0 };
}

function heights(objs: StackingSubject[]): number[] {
  return objs.map((o) => o.stackHeight);
}

function red(time: number, beatLength: number): TimingPointRow {
  return { time, beatLength, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 0, uninherited: true, effects: 0 };
}

function green(time: number, beatLength: number): TimingPointRow {
  return { time, beatLength, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 0, uninherited: false, effects: 0 };
}

/** AR8 → preempt 750 → 阈值 trunc(750)×0.7 = 525。 */
const NEW = { version: 14, stackLeniency: 0.7, timePreempt: 750 };

describe('常量与偏移', () => {
  it('STACK_DISTANCE = 3', () => {
    expect(STACK_DISTANCE).toBe(3);
  });

  it('stackOffset = stackHeight × scale × −6.4（ppy 单精度乘积，两轴同值）', () => {
    expect(stackOffset(1, 1)).toBe(Math.fround(Math.fround(1) * Math.fround(-6.4)));
    expect(stackOffset(2, 0.5)).toBe(Math.fround(Math.fround(2 * 0.5) * Math.fround(-6.4)));
    expect(stackOffset(-3, circleScale(4))).toBeCloseTo(3 * circleScale(4) * 6.4, 5);
    expect(stackOffset(0, 1)).toBeCloseTo(0, 10);
  });
});

describe('新算法（version ≥ 6）', () => {
  it('三圈同点基础堆叠 [2,1,0]', () => {
    const objs = [circle(0, 100, 100), circle(200, 100, 100), circle(400, 100, 100)];
    applyStacking(objs, NEW);
    expect(heights(objs)).toEqual([2, 1, 0]);
  });

  it('交织双堆 [1,1,0,0]（ppy 注释中的 interwound 情形）', () => {
    const objs = [circle(0, 0, 0), circle(100, 100, 0), circle(200, 0, 0), circle(300, 100, 0)];
    applyStacking(objs, NEW);
    expect(heights(objs)).toEqual([1, 1, 0, 0]);
  });

  it('圈落在滑条尾 → 负堆叠下压；远处物件不受影响', () => {
    const objs = [
      sliderSubj(0, 500, 0, 0, 100, 0),
      circle(200, 100, 0), // 距滑条尾 0 → -1
      circle(300, 200, 200), // 远 → 0
    ];
    applyStacking(objs, NEW);
    expect(heights(objs)).toEqual([0, -1, 0]);
  });

  it('滑条首尾相接（slider 分支）：[1,0]', () => {
    const objs = [sliderSubj(0, 500, 0, 0, 100, 0), sliderSubj(200, 700, 100, 0, 200, 0)];
    applyStacking(objs, NEW);
    expect(heights(objs)).toEqual([1, 0]);
  });

  it('slider 分支用 StartTime 差（不看 EndTime）：start 间隔超阈值即断开', () => {
    // S1 endTime=5000 远大于阈值，但 S2.start−S1.start=600 > 525 → 不堆
    const objs = [sliderSubj(0, 5000, 0, 0, 100, 0), sliderSubj(600, 5600, 100, 0, 200, 0)];
    applyStacking(objs, NEW);
    expect(heights(objs)).toEqual([0, 0]);
  });

  it('spinner 不参与新算法堆叠（既不堆人也不被堆）', () => {
    const objs = [circle(0), spinnerSubj(100, 600), circle(200)];
    applyStacking(objs, NEW);
    expect(heights(objs)).toEqual([1, 0, 0]);
  });

  it('边界：gap == threshold 堆叠，gap == threshold+1 不堆', () => {
    const stacked = [circle(0), circle(525)];
    applyStacking(stacked, NEW);
    expect(heights(stacked)).toEqual([1, 0]);

    const notStacked = [circle(0), circle(526)];
    applyStacking(notStacked, NEW);
    expect(heights(notStacked)).toEqual([0, 0]);
  });

  it('圈分支对时间做 (int) 截断：525.9 截断为 525 仍可堆', () => {
    const objs = [circle(0), circle(525.9)];
    applyStacking(objs, NEW);
    expect(heights(objs)).toEqual([1, 0]);
  });

  it('slider 分支不截断：525.9 > 525 不堆（与圈分支对照）', () => {
    const objs = [sliderSubj(0, 500, 0, 0, 100, 0), sliderSubj(525.9, 1025.9, 100, 0, 200, 0)];
    applyStacking(objs, NEW);
    expect(heights(objs)).toEqual([0, 0]);
  });

  it('范围内 stackHeight 先清 0 再重算', () => {
    const objs = [circle(0), circle(200), circle(400)];
    objs[0].stackHeight = 99;
    objs[1].stackHeight = -7;
    applyStacking(objs, NEW);
    expect(heights(objs)).toEqual([2, 1, 0]);
  });

  it('部分范围更新：n < extendedStartIndex 的先前物件被清 0 并重新入栈', () => {
    const objs = [circle(0), circle(100), circle(200), circle(300), circle(400)];
    objs.forEach((o) => (o.stackHeight = 99));
    applyStacking(objs, NEW, 2, 4);
    expect(heights(objs)).toEqual([4, 3, 2, 1, 0]);
  });

  it('部分范围更新：forward extendedEnd 扩展到范围外被堆叠的物件', () => {
    const objs = [circle(0), circle(100), circle(200), circle(300)];
    objs.forEach((o) => (o.stackHeight = 50));
    applyStacking(objs, NEW, 0, 1);
    expect(heights(objs)).toEqual([3, 2, 1, 0]);
  });
});

describe('StackingTest edge case 移植', () => {
  it('edge case 1：5 根同时结束的滑条 + 末尾圈，前 5 个物件 stackHeight 全 0', () => {
    // AR9.2 → preempt = trunc(1200 − 750×0.8399999999999999) = trunc(570.0000000000001) = 570
    const preempt = approachPreempt(9.2);
    expect(preempt).toBe(570);

    const cps = new ControlPoints([
      red(217871, 6400),
      green(217871, -800),
      green(218071, -787.5),
      green(218271, -775),
      green(218471, -762.5),
      green(218671, -750),
    ]);

    // 5 根 L 滑条 pixelLength=25，SV 补偿使 endTime 全部 ≈ 230671；末尾一个圈。
    const rawSliders: [number, [number, number]][] = [
      [217871, [318, 158]],
      [218071, [335, 170]],
      [218271, [338, 192]],
      [218471, [325, 209]],
      [218671, [304, 212]],
    ];
    const objs: StackingSubject[] = rawSliders.map(([time, end]) => {
      const path = computeSliderPath([{ x: 311, y: 185, type: 'L' }, { x: end[0], y: end[1] }], { expectedDistance: 25 });
      const velocity = sliderVelocityAt(time, 1, cps);
      const last = path.path[path.path.length - 1];
      return sliderSubj(time, time + path.distance / velocity, 311, 185, last.x, last.y);
    });
    objs.push(circle(240271, 311, 185));

    applyStacking(objs, { version: 14, stackLeniency: 0.2, timePreempt: preempt });
    expect(heights(objs).slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
  });

  it('edge case 2：AR9.3 → preempt=554（浮点陷阱），三圈全 0；preempt=555 对照会堆', () => {
    // (9.3−5)/5 = 0.8600000000000001 → 1200−750×0.86… = 554.999… → trunc 554
    const preempt = approachPreempt(9.3);
    expect(preempt).toBe(554);

    const mk = () => [circle(84226, 427, 124), circle(84337, 427, 124), circle(84449, 427, 124)];

    // 阈值 554×0.2 = 110.8：间隔 111/112 都超窗
    const a = mk();
    applyStacking(a, { version: 14, stackLeniency: 0.2, timePreempt: preempt });
    expect(heights(a)).toEqual([0, 0, 0]);

    // 对照：preempt=555 → 阈值 111.0 → 间隔 111 恰可堆
    const b = mk();
    applyStacking(b, { version: 14, stackLeniency: 0.2, timePreempt: 555 });
    expect(heights(b)).toEqual([1, 0, 0]);
  });
});

describe('旧算法（version < 6）', () => {
  const OLD = { version: 5, stackLeniency: 0.7, timePreempt: 750 };

  it('三圈同点基础堆叠 [2,1,0]', () => {
    const objs = [circle(0, 100, 100), circle(200, 100, 100), circle(400, 100, 100)];
    applyStacking(objs, OLD);
    expect(heights(objs)).toEqual([2, 1, 0]);
  });

  it('滑条尾负堆叠 [0,-1,-2]（sliderStack 递增下压）', () => {
    const objs = [
      sliderSubj(0, 1000, 0, 0, 100, 0),
      circle(100, 100, 0),
      circle(200, 100, 0),
    ];
    applyStacking(objs, OLD);
    expect(heights(objs)).toEqual([0, -1, -2]);
  });

  it('spinner 在旧算法中不排除（stable quirk）：可被堆叠；新算法对照全 0', () => {
    const mk = () => [spinnerSubj(0, 1000), circle(100)];
    const oldObjs = mk();
    applyStacking(oldObjs, OLD);
    expect(heights(oldObjs)).toEqual([1, 0]);

    const newObjs = mk();
    applyStacking(newObjs, NEW);
    expect(heights(newObjs)).toEqual([0, 0]);
  });

  it('stable bug：内层用 j.StartTime（而非 EndTime）更新窗口', () => {
    // S(0,0)→(100,0) t=0 end=1000；S2 圈位同点 t=900 end=1700；C 同点 t=1600。
    // 若用 EndTime 更新：1600−525=1075 ≤ 1700 → S 会堆到 2；bug 语义用 StartTime：1075 > 900 → 断开。
    const objs = [
      sliderSubj(0, 1000, 0, 0, 100, 0),
      sliderSubj(900, 1700, 0, 0, 50, 0),
      circle(1600, 0, 0),
    ];
    applyStacking(objs, OLD);
    expect(heights(objs)).toEqual([1, 1, 0]);
  });

  it('old-stacking.osu 19 物件全量（ppy 期望转换结果）', () => {
    // v3、AR8 → preempt 750、StackLeniency 缺省 0.7 → 阈值 525；SM1.5；红线 352.941176470588@48。
    const cps = new ControlPoints([red(48, 352.941176470588)]);
    const SM = 1.5;

    const realSlider = (x: number, y: number, time: number, end: [number, number], pixelLength: number): StackingSubject => {
      const path = computeSliderPath([{ x, y, type: 'L' }, { x: end[0], y: end[1] }], { expectedDistance: pixelLength });
      const velocity = sliderVelocityAt(time, SM, cps);
      const last = path.path[path.path.length - 1];
      return sliderSubj(time, time + path.distance / velocity, x, y, last.x, last.y);
    };

    const objs: StackingSubject[] = [
      circle(32165, 32, 320),
      circle(32517, 256, 192),
      circle(32605, 256, 192),
      circle(32693, 256, 192),
      circle(32781, 256, 192),
      circle(33248, 49, 86),
      circle(33307, 49, 86),
      circle(33383, 49, 86),
      realSlider(49, 86, 33459, [421, 85], 350),
      circle(34341, 398, 85),
      circle(34400, 398, 85),
      circle(34459, 398, 85),
      realSlider(163, 138, 34989, [196, 138], 25),
      realSlider(163, 138, 35106, [196, 138], 25),
      realSlider(163, 138, 35224, [196, 138], 25),
      realSlider(166, 76, 35695, [327, 75], 150),
      realSlider(315, 75, 36106, [158, 76], 150),
      realSlider(166, 76, 36518, [327, 75], 150),
      realSlider(315, 75, 36929, [158, 76], 150),
    ];

    applyStacking(objs, { version: 3, stackLeniency: 0.7, timePreempt: approachPreempt(8) });
    expect(heights(objs)).toEqual([0, 3, 2, 1, 0, 3, 2, 1, 0, -1, -2, -3, 2, 1, 0, 1, 0, -1, -3]);
  });
});
