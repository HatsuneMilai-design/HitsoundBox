import { describe, expect, it } from 'vitest';
import {
  buildSliderCurvePoints,
  classifyNewSliderPath,
  decodeSliderAnchors,
  encodeSliderAnchors,
  sliderAnchorPointIndices,
  snapSliderLength,
} from '@/editor/input/sliderConstruction';
import { ControlPoints } from '@/editor/beatmap/controlPoints';
import { segmentControlPoints } from '@/editor/objects/sliderPath';
import type { PathPoint, TimingPointRow } from '@/editor/beatmap/types';

function timingRow(time: number, beatLength: number): TimingPointRow {
  return { time, beatLength, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: beatLength > 0, effects: 0 };
}

describe('创建与锚点编辑共用拍长吸附', () => {
  it.each([[140, 140], [200, 175], [10, 10]])('路径 %d px 吸附为 %d px，短于一格不归零', (distance, expected) => {
    const controlPoints = new ControlPoints([timingRow(1000, 500)]);
    expect(snapSliderLength(distance, 1000, controlPoints, 1.4, 4)).toBeCloseTo(expected);
  });

  it('沿用起点 SV，以尾部所在红线段的节拍吸附', () => {
    const controlPoints = new ControlPoints([timingRow(1000, 500), timingRow(1000, -50), timingRow(1400, 300)]);
    expect(snapSliderLength(300, 1000, controlPoints, 1.4, 4)).toBeCloseTo(266);
  });

  it.each([
    [1398, 1375], [1399, 1400], [1399.2, 1400], [1400 - 1e-10, 1400],
    [1400, 1400], [1400 + 1e-10, 1400], [1474.3, 1475], [1535.71, 1475],
  ])('尾时 %d ms 按分段网格吸附到 %d ms', (actualEnd, expected) => {
    const cp = new ControlPoints([timingRow(1000, 500), timingRow(1000, -50), timingRow(1400, 300)]);
    const length = snapSliderLength((actualEnd - 1000) * 0.56, 1000, cp, 1.4, 4);
    expect(1000 + length / 0.56).toBeCloseTo(expected, 8);
  });

  it('相同 BPM 的新红线也重置网格相位', () => {
    const cp = new ControlPoints([timingRow(1000, 500), timingRow(1400, 500)]);
    expect(snapSliderLength(150, 1000, cp, 1.4, 4)).toBeCloseTo(147);
  });

  it('连续变速和同刻多条红线取尾时生效的最后一条有效红线', () => {
    const cp = new ControlPoints([
      timingRow(1000, 500), timingRow(1200, 400), timingRow(1400, 200), timingRow(1400, 300),
      { ...timingRow(1450, 500), beatLength: NaN }, timingRow(1460, Infinity),
    ]);
    expect(snapSliderLength(150, 1000, cp, 1.4, 4)).toBeCloseTo(133);
  });

  it.each([[2, 133], [1.5, 133], [3, (775 * 0.56) / 3], [1.49, 140], [0, 140], [NaN, 140], [Infinity, 140]])(
    '跨段时按总尾时吸附并将折返段数 %d 取整或回退', (spanCount, expected) => {
      const cp = new ControlPoints([timingRow(1000, 500), timingRow(1000, -50), timingRow(1400, 300)]);
      expect(snapSliderLength(150, 1000, cp, 1.4, 4, { spanCount })).toBeCloseTo(expected, 8);
    },
  );

  it('总尾时仍在起点段时多折返只吸附单程，到达红线时按总长吸附', () => {
    const cp = new ControlPoints([timingRow(1000, 500), timingRow(1400, 300)]);
    expect(snapSliderLength(50, 1000, cp, 1.4, 4, { spanCount: 2 })).toBeCloseTo(35);
    expect(snapSliderLength(56, 1000, cp, 1.4, 4, { spanCount: 2 })).toBeCloseTo(56);
  });

  it('折返总尾时恰在红线上时不因舍入误差提前吸附', () => {
    const cp = new ControlPoints([timingRow(500, 500), timingRow(1700, 300)]);
    for (const distance of [168, 168.000001]) {
      const length = snapSliderLength(distance, 500, cp, 1.4, 4, { spanCount: 2 });
      expect.soft(500 + length * 2 / 0.28).toBeCloseTo(1700, 8);
    }
  });

  it.each([
    { time: 1000, boundary: 1225, minGridStep: true, distances: [30, 31.5], expected: 1225 },
    { time: 1399, boundary: 1400, minGridStep: false, distances: [0.1, 0.14], expected: 1400 },
    { time: 1399.5, boundary: 1400, minGridStep: true, distances: [0.01, 0.08], expected: 1475 },
  ])('从 $time ms 单程吸附后折返跨红线，总尾时稳定在 $expected ms', ({
    time, boundary, minGridStep, distances, expected,
  }) => {
    const cp = new ControlPoints([timingRow(1000, 500), timingRow(boundary, 300)]);
    for (const distance of distances) {
      const length = snapSliderLength(distance, time, cp, 1.4, 4, { spanCount: 2, minGridStep });
      expect.soft(time + length * 2 / 0.28).toBeCloseTo(expected, 8);
    }
  });

  it.each([0, 1_000_000])('从 %d ms 起跨红线时，距下一格略超 1 ms 仍向下吸附', (time) => {
    const cp = new ControlPoints([timingRow(time, 500), timingRow(time + 201, 4000)]);
    const length = snapSliderLength(335.99999986, time, cp, 1.4, 4, { minGridStep: false });
    expect(length / 0.28).toBeCloseTo(201, 8);
  });

  it('尾时距下一格恰好 1 ms 时不受 minGridStep 开关影响', () => {
    const cp = new ControlPoints([timingRow(0, 500), timingRow(201, 4000)]);
    for (const minGridStep of [false, true]) {
      const length = snapSliderLength(336, 0, cp, 1.4, 4, { minGridStep });
      expect.soft(length / 0.28).toBeCloseTo(1201, 8);
    }
  });

  it('minGridStep 下限恰好落在红线上时不多进一格', () => {
    const cp = new ControlPoints([timingRow(0, 500), timingRow(2048, 300)]);
    for (const time of [2047.00000099, 2047.000001]) {
      const length = snapSliderLength(0.01, time, cp, 1.4, 4, { minGridStep: true });
      expect.soft(time + length / 0.28).toBeCloseTo(2048, 8);
    }
  });

  it.each([14, 17.49])('极小拍长下 %d px 未到半格且关闭 minGridStep 时保留原长', (distance) => {
    const cp = new ControlPoints([timingRow(1000, 0.000004)]);
    expect(snapSliderLength(distance, 1000, cp, 1.4, 4, { minGridStep: false })).toBe(distance);
  });

  it('极小拍长下恰好半格时向上吸附', () => {
    const cp = new ControlPoints([timingRow(1000, 0.000004)]);
    expect(snapSliderLength(17.5, 1000, cp, 1.4, 4, { minGridStep: false })).toBeCloseTo(35, 6);
  });

  it('首段向负时间延伸，无红线时使用默认拍长与起点 SV', () => {
    expect(snapSliderLength(50, -500, new ControlPoints([timingRow(0, 500)]), 1.4, 4)).toBeCloseTo(35);
    expect(snapSliderLength(90, 0, new ControlPoints([]), 1.4, 4)).toBeCloseTo(70);
    expect(snapSliderLength(120, 0, new ControlPoints([timingRow(0, -50)]), 1.4, 4)).toBeCloseTo(70);
  });

  it.each([[1395, 1400], [1399, 1400], [1399.5, 1475]])(
    'minGridStep 从 %d ms 起取首个满足下限的合法点 %d ms', (start, expected) => {
      const cp = new ControlPoints([timingRow(1000, 500), timingRow(1400, 300)]);
      const length = snapSliderLength(0.01, start, cp, 1.4, 4, { minGridStep: true });
      expect(start + length / 0.28).toBeCloseTo(expected, 8);
    },
  );

  it('下限可跨越多条密集红线，不能沿用旧段步长', () => {
    const cp = new ControlPoints([timingRow(0, 500), timingRow(1000.2, 400), timingRow(1000.6, 300)]);
    expect(snapSliderLength(0.01, 1000, cp, 1.4, 4, { minGridStep: true })).toBeCloseTo(75.6 * 0.28, 8);
  });

  it('下限恰好落在新段第 49 格时不因浮点误差再多进一格', () => {
    const cp = new ControlPoints([timingRow(0, 500), timingRow(599.5, 2 / 49)]);
    const start = 599.000001;
    const length = snapSliderLength(0.01, start, cp, 1.4, 4, { minGridStep: true });
    expect(start + length / 0.28).toBeCloseTo(600, 8);
  });

  it('非法时间、细分、起点速度和溢出尾时均保留原长', () => {
    const cp = new ControlPoints([timingRow(0, 500)]);
    for (const [time, multiplier, divisor] of [[NaN, 1, 4], [0, 1, 0.5], [0, 1, Infinity], [0, 0, 4], [0, Infinity, 4]]) {
      expect(snapSliderLength(321, time, cp, multiplier, divisor)).toBe(321);
    }
    expect(snapSliderLength(Number.MAX_VALUE, 0, cp, 1, 4, { spanCount: 2 })).toBe(Number.MAX_VALUE);
  });

  it('当前拍细分影响编辑后的长度，不沿用旧长度', () => {
    const controlPoints = new ControlPoints([timingRow(1000, 500)]);
    expect(snapSliderLength(200, 1000, controlPoints, 1.4, 4)).toBeCloseTo(175);
    expect(snapSliderLength(200, 1000, controlPoints, 1.4, 2)).toBeCloseTo(140);
  });

  it('启用 minGridStep 时短于一格会向上吸附到至少一格并保留 1ms 余量与起点 SV', () => {
    const controlPoints = new ControlPoints([timingRow(1000, 500), timingRow(1000, -50), timingRow(1400, 300)]);
    expect(snapSliderLength(10, 1000, controlPoints, 1.4, 4, { minGridStep: true })).toBeCloseTo(70);
    expect(snapSliderLength(139.8, 1000, new ControlPoints([timingRow(1000, 500)]), 1.4, 4, { minGridStep: true })).toBeCloseTo(140);
    expect(snapSliderLength(10, 1000, new ControlPoints([timingRow(1000, 500)]), 1.4, 4, { minGridStep: true })).toBeCloseTo(35);
    expect(snapSliderLength(300, 1000, controlPoints, 1.4, 4, { minGridStep: true })).toBeCloseTo(266);
    expect(snapSliderLength(10, 1030, new ControlPoints([timingRow(1000, 500)]), 1.4, 4, { minGridStep: true })).toBeCloseTo(26.6);
    expect(snapSliderLength(10, -1000, new ControlPoints([timingRow(1000, 500)]), 1.4, 4, { minGridStep: true })).toBeCloseTo(35);
    const bpm175 = new ControlPoints([timingRow(1000, 60000 / 175)]);
    expect(snapSliderLength(10, 7599, bpm175, 1.4, 4, { minGridStep: true }))
      .toBeCloseTo(snapSliderLength(10, 1599, bpm175, 1.4, 4, { minGridStep: true }), 6);
    const bpm140 = new ControlPoints([timingRow(1000, 60000 / 140)]);
    expect(snapSliderLength(63, 2199, bpm140, 1.4, 4, { minGridStep: true }))
      .toBeCloseTo(snapSliderLength(63, 1449, bpm140, 1.4, 4, { minGridStep: true }), 6);
    expect(snapSliderLength(63, 2949, bpm140, 1.4, 4, { minGridStep: true }))
      .toBeCloseTo(snapSliderLength(63, 1449, bpm140, 1.4, 4, { minGridStep: true }), 6);
    const tinyTick = new ControlPoints([timingRow(1000, 0.000004)]);
    expect(snapSliderLength(10, 1000, tinyTick, 1.4, 4, { minGridStep: true })).toBeCloseTo(35, 6);
    expect(snapSliderLength(Number.NaN, 1000, controlPoints, 1.4, 4, { minGridStep: true })).toBeNaN();
  });
});

describe('stable 滑条控制点编码', () => {
  it('新建只在整体三点无红点时用圆弧，不逐段套三点圆弧', () => {
    const anchors = [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 200, y: 0 }];
    expect(classifyNewSliderPath(anchors)).toBe('P');
    expect(classifyNewSliderPath(anchors.map((anchor) => ({ ...anchor, y: 0 })))).toBe('L');
    expect(classifyNewSliderPath([anchors[0], { ...anchors[1], red: true }, anchors[2]])).toBe('B');
    expect(classifyNewSliderPath([...anchors, { x: 300, y: 200 }])).toBe('B');
  });

  it('重复点按一个可见红锚点解码，保留原始索引供移动整组', () => {
    const points: PathPoint[] = [{ x: 0, y: 0, type: 'B' }, { x: 100, y: 100 }, { x: 100, y: 100 }, { x: 200, y: 0 }];
    expect(sliderAnchorPointIndices(points)).toEqual([[0], [1, 2], [3]]);
    const anchors = decodeSliderAnchors(points);
    expect(anchors).toEqual([{ x: 0, y: 0 }, { x: 100, y: 100, red: true }, { x: 200, y: 0 }]);
    expect(encodeSliderAnchors(anchors, 'B')).toEqual(points);
    expect(segmentControlPoints(points, 14).map((segment) => segment.type)).toEqual(['B', 'B']);
  });

  it('保留已有 B 类型，即使编辑后只剩三个可见点', () => {
    const anchors = [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 200, y: 0 }];
    expect(encodeSliderAnchors(anchors, 'B')[0].type).toBe('B');
  });

  it('legacy Catmull 内部重复点不误当红点或从曲线删掉', () => {
    const points: PathPoint[] = [{ x: 0, y: 0, type: 'C' }, { x: 100, y: 100 }, { x: 100, y: 100 }, { x: 200, y: 0 }];
    expect(sliderAnchorPointIndices(points)).toEqual([[0], [1], [2], [3]]);
    const anchors = decodeSliderAnchors(points);
    expect(anchors.some((anchor) => anchor.red)).toBe(false);
    expect(encodeSliderAnchors(anchors, 'C')).toEqual(points);
  });

  it('显式混合段保留各段原始索引，不合并有类型的同位置点', () => {
    const points: PathPoint[] = [{ x: 0, y: 0, type: 'L' }, { x: 100, y: 0 }, { x: 100, y: 0, type: 'B' }, { x: 200, y: 100 }];
    expect(sliderAnchorPointIndices(points)).toEqual([[0], [1], [2], [3]]);
    expect(decodeSliderAnchors(points)[2].red).toBe(true);
  });

  it('端点红标不写重复点，游标离开末点后才生成红点后续曲段', () => {
    const anchors = [{ x: 0, y: 0 }, { x: 100, y: 100, red: true }];
    expect(buildSliderCurvePoints(anchors, { x: 100, y: 100 })).toEqual([
      { x: 0, y: 0, type: 'L' }, { x: 100, y: 100 },
    ]);
    const extended = buildSliderCurvePoints(anchors, { x: 200, y: 0 });
    expect(extended).toEqual([{ x: 0, y: 0, type: 'B' }, { x: 100, y: 100 }, { x: 100, y: 100 }, { x: 200, y: 0 }]);
    expect(anchors).toEqual([{ x: 0, y: 0 }, { x: 100, y: 100, red: true }]);
  });
});
