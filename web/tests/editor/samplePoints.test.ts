// hitsound/samplePoints.ts：Ctrl+Shift+←/→ 样本点跳转（2026-10-08，逐条对照 lazer
// Editor.seekSamplePoint）。样本点 = 每个物件起点；滑条再加「主样本点」（第一段中点 = 身子）与
// 每个折返 / 尾；跳转结果带聚焦部位（lazer 在该点弹音效浮窗，这里 = 选中该物件并聚焦该部位）。

import { describe, expect, it } from 'vitest';
import type { HitObject } from '@/editor/beatmap/types';
import { findSamplePoint, type SamplePointObject } from '@/editor/hitsound/samplePoints';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';

function wrap(object: HitObject, endTime: number): SamplePointObject {
  return { object, time: object.time, endTime };
}

// 圈 1000；滑条 2000–3000（spanCount 2：头 2000 / 身子 2250 / 折返 2500 / 尾 3000）；转盘 4000–5000。
const circle = createCircle({ id: 'c', x: 0, y: 0, time: 1000 });
const slider = createSlider({ id: 's', x: 0, y: 0, time: 2000, spanCount: 2 });
const spinner = createSpinner({ id: 'p', time: 4000, endTime: 5000 });
const objects = [wrap(circle, 1000), wrap(slider, 3000), wrap(spinner, 5000)];

const next = (t: number) => findSamplePoint(objects, t, 1);
const prev = (t: number) => findSamplePoint(objects, t, -1);

describe('findSamplePoint：向后（→）', () => {
  it('依次走过 圈 → 滑条头 → 身子 → 折返 → 尾 → 转盘起点，之后为 null', () => {
    expect(next(0)).toEqual({ time: 1000, objectId: 'c', focus: null });
    expect(next(1000)).toEqual({ time: 2000, objectId: 's', focus: { kind: 'nodes', nodeIndices: [0] } });
    expect(next(2000)).toEqual({ time: 2250, objectId: 's', focus: { kind: 'body' } });
    expect(next(2250)).toEqual({ time: 2500, objectId: 's', focus: { kind: 'nodes', nodeIndices: [1] } });
    expect(next(2500)).toEqual({ time: 3000, objectId: 's', focus: { kind: 'nodes', nodeIndices: [2] } });
    expect(next(3000)).toEqual({ time: 4000, objectId: 'p', focus: null });
    expect(next(4000)).toBeNull();
  });

  it('播放头在滑条中间 → 该滑条的下一个样本点', () => {
    expect(next(2100)).toEqual({ time: 2250, objectId: 's', focus: { kind: 'body' } });
    expect(next(2700)).toEqual({ time: 3000, objectId: 's', focus: { kind: 'nodes', nodeIndices: [2] } });
  });
});

describe('findSamplePoint：向前（←）', () => {
  it('依次走过 转盘起点 → 滑条尾 → 折返 → 身子 → 头 → 圈，之后为 null', () => {
    expect(prev(6000)).toEqual({ time: 4000, objectId: 'p', focus: null }); // lazer：非滑条取 StartTime
    expect(prev(4000)).toEqual({ time: 3000, objectId: 's', focus: { kind: 'nodes', nodeIndices: [2] } }); // 滑条取 EndTime = 尾
    expect(prev(3000)).toEqual({ time: 2500, objectId: 's', focus: { kind: 'nodes', nodeIndices: [1] } });
    expect(prev(2500)).toEqual({ time: 2250, objectId: 's', focus: { kind: 'body' } });
    expect(prev(2250)).toEqual({ time: 2000, objectId: 's', focus: { kind: 'nodes', nodeIndices: [0] } });
    expect(prev(2000)).toEqual({ time: 1000, objectId: 'c', focus: null });
    expect(prev(1000)).toBeNull();
  });

  it('播放头在滑条中间 → 该滑条的上一个样本点', () => {
    expect(prev(2400)).toEqual({ time: 2250, objectId: 's', focus: { kind: 'body' } });
  });
});

describe('findSamplePoint：容差与边界', () => {
  it('播放头离样本点 <1ms（seek 取整误差）视为就在该点，不原地打转', () => {
    expect(next(2249.9996)).toEqual({ time: 2500, objectId: 's', focus: { kind: 'nodes', nodeIndices: [1] } });
    expect(prev(2250.0004)).toEqual({ time: 2000, objectId: 's', focus: { kind: 'nodes', nodeIndices: [0] } });
  });

  it('单段滑条：头 / 身子（中点）/ 尾', () => {
    const one = createSlider({ id: 's1', x: 0, y: 0, time: 0, spanCount: 1 });
    const list = [wrap(one, 400)];
    expect(findSamplePoint(list, -10, 1)).toEqual({ time: 0, objectId: 's1', focus: { kind: 'nodes', nodeIndices: [0] } });
    expect(findSamplePoint(list, 0, 1)).toEqual({ time: 200, objectId: 's1', focus: { kind: 'body' } });
    expect(findSamplePoint(list, 200, 1)).toEqual({ time: 400, objectId: 's1', focus: { kind: 'nodes', nodeIndices: [1] } });
    expect(findSamplePoint(list, 400, 1)).toBeNull();
  });

  it('空谱面 → null', () => {
    expect(findSamplePoint([], 0, 1)).toBeNull();
    expect(findSamplePoint([], 0, -1)).toBeNull();
  });
});
