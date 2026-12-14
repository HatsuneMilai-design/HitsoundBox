import { describe, expect, it } from 'vitest';
import type { TimingPointRow } from '@/editor/beatmap/types';
import {
  hitTestTimelineObject,
  kiaiIntervals,
  queryObjectsTouchingWindow,
  queryObjectsInWindow,
  waveformBand,
  LAYOUT,
  type TimelineObjectLike,
} from '@/editor/timeline/lanes';

function row(time: number, effects: number): TimingPointRow {
  return {
    time,
    beatLength: 500,
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 0,
    uninherited: true,
    effects,
  };
}

function obj(time: number, endTime = time): TimelineObjectLike {
  return { time, endTime };
}

describe('kiaiIntervals（kiai 时间段提取）', () => {
  it('effects bit0 开/关切换出区间', () => {
    const rows = [row(1000, 1), row(2000, 0)];
    expect(kiaiIntervals(rows, 0, 3000)).toEqual([{ start: 1000, end: 2000 }]);
  });

  it('kiai 持续到窗口末端', () => {
    const rows = [row(1000, 1)];
    expect(kiaiIntervals(rows, 0, 3000)).toEqual([{ start: 1000, end: 3000 }]);
  });

  it('窗口前已处于 kiai → 区间从 t0 开始', () => {
    const rows = [row(0, 1), row(5000, 0)];
    expect(kiaiIntervals(rows, 1000, 3000)).toEqual([{ start: 1000, end: 3000 }]);
  });

  it('多段 kiai', () => {
    const rows = [row(1000, 1), row(1500, 0), row(2000, 1), row(2500, 0)];
    expect(kiaiIntervals(rows, 0, 3000)).toEqual([
      { start: 1000, end: 1500 },
      { start: 2000, end: 2500 },
    ]);
  });

  it('无 kiai → 空', () => {
    expect(kiaiIntervals([row(0, 8)], 0, 3000)).toEqual([]);
    expect(kiaiIntervals([], 0, 3000)).toEqual([]);
  });

  it('omitFirstBarLine(bit3) 不算 kiai', () => {
    expect(kiaiIntervals([row(500, 8)], 0, 3000)).toEqual([]);
  });
});

describe('queryObjectsInWindow（可见窗二分取子集）', () => {
  const objects = [obj(0), obj(100), obj(200, 500), obj(300), obj(1000), obj(2000)];

  it('只返回与窗口相交的物件（start ≤ t1 且 end ≥ t0）', () => {
    expect(queryObjectsInWindow(objects, 50, 250, 0)).toEqual([obj(100), obj(200, 500)]);
  });

  it('跨越窗口起点的长物件被包含（maxDuration 上界内回溯）', () => {
    expect(queryObjectsInWindow(objects, 400, 600, 300)).toEqual([obj(200, 500)]);
  });

  it('maxDuration 限定回溯范围（传 0 则跨窗长物件被漏掉，调用方须传真实上界）', () => {
    expect(queryObjectsInWindow(objects, 400, 600, 0)).toEqual([]);
    expect(queryObjectsInWindow(objects, 1100, 1900, 500)).toEqual([]);
  });

  it('空窗口/空列表', () => {
    expect(queryObjectsInWindow(objects, 500, 100, 0)).toEqual([]);
    expect(queryObjectsInWindow([], 0, 100, 0)).toEqual([]);
  });
});

describe('queryObjectsTouchingWindow（框接触可见物件外缘即选中）', () => {
  const objects = [obj(0), obj(100), obj(200, 500), obj(300), obj(1000), obj(2000)];

  it('圆圈时间点还在框外，圆形边缘已经接触就选中；左右边界均包含', () => {
    expect(queryObjectsTouchingWindow(objects, 40, 71.99, 300, 28)).toEqual([]);
    expect(queryObjectsTouchingWindow(objects, 40, 72, 300, 28)).toEqual([obj(100)]);
    expect(queryObjectsTouchingWindow(objects, 128, 140, 300, 28)).toEqual([obj(100)]);
    expect(queryObjectsTouchingWindow(objects, 128.01, 140, 300, 28)).toEqual([]);
  });

  it('长滑条／转盘的头圈、身体或尾圈任一部分相交，不再检查时间中点', () => {
    expect(queryObjectsTouchingWindow(objects, 150, 172, 300, 28)).toEqual([obj(200, 500)]);
    expect(queryObjectsTouchingWindow(objects, 400, 420, 300, 28)).toEqual([obj(200, 500)]);
    expect(queryObjectsTouchingWindow(objects, 528, 540, 300, 28)).toEqual([obj(200, 500)]);
    expect(queryObjectsTouchingWindow(objects, 528.01, 540, 300, 28)).toEqual([]);
  });

  it('零半径时仍按起止区间相交，而非中点', () => {
    expect(queryObjectsTouchingWindow(objects, 0, 210, 300, 0)).toEqual([obj(0), obj(100), obj(200, 500)]);
  });

  it('跨窗长物件和原先离屏的物件不漏选', () => {
    expect(queryObjectsTouchingWindow(objects, 400, 600, 300, 28)).toEqual([obj(200, 500)]);
    expect(queryObjectsTouchingWindow(objects, -500, 2028, 300, 28)).toEqual(objects);
  });

  it('无效范围不因扩展半径变成有效；零宽范围可接触圆边', () => {
    expect(queryObjectsTouchingWindow(objects, 110, 100, 300, 28)).toEqual([]);
    expect(queryObjectsTouchingWindow(objects, 72, 72, 300, 28)).toEqual([obj(100)]);
    expect(queryObjectsTouchingWindow([], 0, 100, 0, 28)).toEqual([]);
  });
});

describe('hitTestTimelineObject（时间轴物件拾取）', () => {
  const objects = [obj(100), obj(300), obj(500, 900)];

  it('命中点物件（容差内）', () => {
    expect(hitTestTimelineObject(objects, 102, 5)).toEqual(obj(100));
  });

  it('命中有 duration 物件的躯体', () => {
    expect(hitTestTimelineObject(objects, 700, 5)).toEqual(obj(500, 900));
  });

  it('未命中返回 null', () => {
    expect(hitTestTimelineObject(objects, 200, 5)).toBeNull();
    expect(hitTestTimelineObject(objects, 950, 5)).toBeNull();
  });

  it('重叠时取头部时间最接近者', () => {
    const overlapped = [obj(100, 400), obj(120, 500)];
    expect(hitTestTimelineObject(overlapped, 118, 5)).toEqual(obj(120, 500));
    expect(hitTestTimelineObject(overlapped, 102, 5)).toEqual(obj(100, 400));
  });

  it('头部等距时取靠后者（绘制在上层）', () => {
    const stacked = [obj(100), obj(100)];
    expect(hitTestTimelineObject(stacked, 100, 5)).toBe(stacked[1]);
  });
});

describe('waveformBand（波形区间：红绿线标签道与物件轨之间，2026-10-08）', () => {
  it('默认 124px：波形画在 32–88px，不再被顶部标签道（32px）盖住', () => {
    expect(LAYOUT.controlRowHeight).toBe(32);
    expect(LAYOUT.objectRowHeight).toBe(36);
    expect(waveformBand(124)).toEqual({ top: 32, bottom: 88, mid: 60, half: 28 });
  });

  it('拖到带波形最小高度 92px：留 24px 波形', () => {
    expect(waveformBand(92)).toEqual({ top: 32, bottom: 56, mid: 44, half: 12 });
  });

  it('紧凑高度（关波形，68px）或更矮：区间为空，不画', () => {
    expect(waveformBand(68).half).toBe(0);
    expect(waveformBand(40)).toEqual({ top: 32, bottom: 32, mid: 32, half: 0 });
  });
});
