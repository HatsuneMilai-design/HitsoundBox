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

  it('按该滑条起点的SV计算拍距，尾部经过后续红线也不借它的拍长', () => {
    const controlPoints = new ControlPoints([timingRow(1000, 500), timingRow(1000, -50), timingRow(1400, 300)]);
    expect(snapSliderLength(300, 1000, controlPoints, 1.4, 4)).toBeCloseTo(280);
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
    expect(snapSliderLength(300, 1000, controlPoints, 1.4, 4, { minGridStep: true })).toBeCloseTo(280);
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
