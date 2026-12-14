// hitsound/sampleIndexOps.ts 测试（2026-10-08 自定义音效重做 阶段 4）：
// applySampleIndex —— 给选中物件应用序号 N：生效序号已是 N 跳过；物件自身行尾序号（非滑条）
// 先清 0；查询时刻胜者行是绿线 → 改该行（含物件后 1–6ms 的线）；否则插一条绿线（继承当前 SV / 音量 / 音效组 / kiai，
// 只改序号）；「从此处起都改」（用户定）不插恢复线；整批一步撤销。
// applyDraggedSample —— 拖入浮窗「同时应用到选中物件」：按子音效设组 / 开对应音效 + 应用序号。

import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type HitObject, type Slider, type TimingPointRow } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { applyDraggedSample, applySampleIndex } from '@/editor/hitsound/sampleIndexOps';

function red(time: number, partial: Partial<TimingPointRow> = {}): TimingPointRow {
  return { time, beatLength: 500, meter: 4, sampleSet: 'soft', sampleIndex: 0, volume: 70, uninherited: true, effects: 0, ...partial };
}
function green(time: number, partial: Partial<TimingPointRow> = {}): TimingPointRow {
  return { time, beatLength: -50, meter: 4, sampleSet: 'drum', sampleIndex: 0, volume: 60, uninherited: false, effects: 1, ...partial };
}

function setup(rows: TimingPointRow[], objects: HitObject[]) {
  const data = createEmptyBeatmapData();
  data.timingPoints = rows;
  data.hitObjects = objects;
  const bm = new EditorBeatmap(data);
  return { bm, history: new EditorHistory(bm) };
}

const circle = (id: string, time: number, customIndex = 0) =>
  createCircle({ id, x: 0, y: 0, time, hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex, volume: 0, normalSetInherit: true, additionSetInherit: true } });

const idxAt = (bm: EditorBeatmap, t: number) => bm.controlPoints.samplePointAt(t + 5).sampleIndex;

describe('applySampleIndex', () => {
  it('查询时刻胜者是物件前的绿线 → 不反向修改，在物件时刻插新绿线；一步撤销', () => {
    const { bm, history } = setup([red(0), green(500)], [circle('c1', 1000)]);
    const r = applySampleIndex(history, bm, [bm.getObject('c1')!], 3);
    expect(r).toMatchObject({ inserted: 1, updated: 0 });
    const earlier = bm.controlPoints.rows.find((x) => x.time === 500)!;
    expect(earlier).toMatchObject({ uninherited: false, beatLength: -50, sampleSet: 'drum', volume: 60, effects: 1, sampleIndex: 0 });
    expect(bm.controlPoints.rows.find((x) => x.time === 1000)).toMatchObject({
      uninherited: false,
      beatLength: -50,
      sampleSet: 'drum',
      volume: 60,
      effects: 1,
      sampleIndex: 3,
    });
    expect(idxAt(bm, 1000)).toBe(3);
    history.undo();
    expect(bm.controlPoints.rows.some((x) => x.time === 1000)).toBe(false);
    expect(bm.controlPoints.rows.find((x) => x.time === 500)?.sampleIndex).toBe(0);
  });

  it('C-1：只作用于目标物件，不把物件前的绿线改成新序号（A 保持 0、B 变 3）', () => {
    const { bm, history } = setup([red(0), green(500)], [circle('a', 600), circle('b', 1000)]);
    const r = applySampleIndex(history, bm, [bm.getObject('b')!], 3);
    expect(r).toMatchObject({ inserted: 1, updated: 0, cleared: 0 });
    expect(idxAt(bm, 600)).toBe(0);
    expect(idxAt(bm, 1000)).toBe(3);
    expect(bm.controlPoints.rows.find((x) => x.time === 500)?.sampleIndex).toBe(0);
    expect(bm.controlPoints.rows.find((x) => x.time === 1000)).toMatchObject({ uninherited: false, sampleIndex: 3 });
    history.undo();
    expect(idxAt(bm, 600)).toBe(0);
    expect(idxAt(bm, 1000)).toBe(0);
  });

  it('当前是红线：新绿线 SV = 1（beatLength -100），继承红线音效组 / 音量', () => {
    const { bm, history } = setup([red(0)], [circle('c1', 1000)]);
    applySampleIndex(history, bm, [bm.getObject('c1')!], 2);
    expect(bm.controlPoints.rows.find((x) => x.time === 1000)).toMatchObject({ uninherited: false, beatLength: -100, sampleSet: 'soft', volume: 70, sampleIndex: 2 });
  });

  it('物件时刻正好有绿线 → 改该绿线的序号，不新增', () => {
    const { bm, history } = setup([red(0), green(1000)], [circle('c1', 1000)]);
    const r = applySampleIndex(history, bm, [bm.getObject('c1')!], 4);
    expect(r).toMatchObject({ inserted: 0, updated: 1 });
    expect(bm.controlPoints.rows.filter((x) => x.time === 1000)).toHaveLength(1);
    expect(idxAt(bm, 1000)).toBe(4);
  });

  it('物件后 1–6ms 的绿线：目标时刻插新绿线，不反向改更早物件', () => {
    const { bm, history } = setup([red(0), green(1002, { sampleIndex: 1 })], [circle('c1', 1000)]);
    const r = applySampleIndex(history, bm, [bm.getObject('c1')!], 2);
    expect(r).toMatchObject({ inserted: 1, updated: 0, cleared: 0 });
    expect(bm.controlPoints.rows.find((x) => x.time === 1002)).toMatchObject({ uninherited: false, sampleIndex: 1 });
    expect(bm.controlPoints.rows.find((x) => x.time === 1005)).toMatchObject({ uninherited: false, sampleIndex: 2 });
    expect(bm.controlPoints.samplePointAt(1005).sampleIndex).toBe(2);
  });

  it('物件后 1–6ms 的红线胜出：在查询时刻插绿线，查询实际生效', () => {
    const { bm, history } = setup([red(0), red(1001, { sampleSet: 'normal' })], [circle('c1', 1000)]);
    const r = applySampleIndex(history, bm, [bm.getObject('c1')!], 2);
    expect(r).toMatchObject({ inserted: 1, updated: 0, cleared: 0 });
    expect(bm.controlPoints.rows.filter((x) => x.time === 1000)).toHaveLength(0);
    expect(bm.controlPoints.rows.find((x) => x.time === 1005)).toMatchObject({
      uninherited: false,
      beatLength: -100,
      sampleSet: 'normal',
      sampleIndex: 2,
    });
    expect(bm.controlPoints.samplePointAt(1005).sampleIndex).toBe(2);
  });

  it('物件时刻只有红线 → 同刻插绿线（绿线覆盖样本属性）', () => {
    const { bm, history } = setup([red(0), red(1000, { sampleSet: 'normal' })], [circle('c1', 1000)]);
    applySampleIndex(history, bm, [bm.getObject('c1')!], 2);
    expect(bm.controlPoints.rows.filter((x) => x.time === 1000)).toHaveLength(2);
    expect(bm.controlPoints.samplePointAt(1005)).toMatchObject({ sampleIndex: 2, sampleSet: 'normal' });
  });

  it('生效序号已是 N → 不出命令、不产生撤销步', () => {
    const { bm, history } = setup([red(0, { sampleIndex: 2 })], [circle('c1', 1000)]);
    const r = applySampleIndex(history, bm, [bm.getObject('c1')!], 2);
    expect(r).toMatchObject({ inserted: 0, updated: 0, cleared: 0 });
    expect(history.canUndo).toBe(false);
  });

  it('「从此处起都改」：多选只在第一个需要处插一条；后面被已有线改回的物件再插', () => {
    const { bm, history } = setup(
      [red(0), green(3000, { sampleIndex: 0 })],
      [circle('a', 1000), circle('b', 2000), circle('c', 4000)],
    );
    const objs = ['c', 'a', 'b'].map((id) => bm.getObject(id)!); // 顺序无关
    const r = applySampleIndex(history, bm, objs, 5);
    // a 处插一条（b 被它覆盖、不再插）；@3000 的绿线在 c 之前 → 不改它，在 c 处再插一条。
    expect(r.inserted).toBe(2);
    expect(r.updated).toBe(0);
    expect(idxAt(bm, 1000)).toBe(5);
    expect(idxAt(bm, 2000)).toBe(5);
    expect(idxAt(bm, 4000)).toBe(5);
    expect(bm.controlPoints.rows.find((x) => x.time === 3000)?.sampleIndex).toBe(0);
    history.undo();
    expect(idxAt(bm, 1000)).toBe(0);
    expect(idxAt(bm, 4000)).toBe(0);
  });

  it('非滑条物件自身有行尾序号 → 清 0 让绿线生效', () => {
    const { bm, history } = setup([red(0)], [circle('c1', 1000, 7)]);
    const r = applySampleIndex(history, bm, [bm.getObject('c1')!], 2);
    expect(r.cleared).toBe(1);
    expect(bm.getObject('c1')!.hitSample.customIndex).toBe(0);
    expect(idxAt(bm, 1000)).toBe(2);
  });

  it('滑条：绿线插在滑条开头（本体 Start+6、各节点都生效）；转盘按结束点查询', () => {
    const slider = createSlider({
      id: 's1',
      x: 0,
      y: 0,
      time: 1000,
      curvePoints: [
        { x: 0, y: 0, type: 'L' },
        { x: 100, y: 0 },
      ],
      pixelLength: 100,
    }) as Slider;
    const spinner = createSpinner({ id: 'sp', time: 5000, endTime: 6000 });
    const { bm, history } = setup([red(0)], [slider, spinner]);
    applySampleIndex(history, bm, [bm.getObject('s1')!, bm.getObject('sp')!], 3);
    expect(bm.controlPoints.samplePointAt(1005).sampleIndex).toBe(3);
    expect(bm.controlPoints.samplePointAt(1006).sampleIndex).toBe(3);
    expect(bm.controlPoints.samplePointAt(6005).sampleIndex).toBe(3);
    expect(bm.controlPoints.rows.filter((x) => !x.uninherited)).toHaveLength(1); // 转盘被滑条处的线覆盖
  });

  it('滑条查询点改为 time+5：头节点 +5 与本体 +6 都生效', () => {
    const slider = createSlider({
      id: 's1',
      x: 0,
      y: 0,
      time: 1000,
      curvePoints: [
        { x: 0, y: 0, type: 'L' },
        { x: 100, y: 0 },
      ],
      pixelLength: 100,
    }) as Slider;
    const { bm, history } = setup([red(0), green(1002, { sampleIndex: 1 })], [slider]);
    applySampleIndex(history, bm, [bm.getObject('s1')!], 3);
    expect(bm.controlPoints.rows.find((x) => x.time === 1002)).toMatchObject({ uninherited: false, sampleIndex: 1 });
    expect(bm.controlPoints.samplePointAt(1005).sampleIndex).toBe(3);
    expect(bm.controlPoints.samplePointAt(1006).sampleIndex).toBe(3);
  });

  it('滑条 +5 / 转盘 endTime+5 的偏移红线胜出：在各自查询时刻插绿线', () => {
    const slider = createSlider({
      id: 's1',
      x: 0,
      y: 0,
      time: 1000,
      curvePoints: [
        { x: 0, y: 0, type: 'L' },
        { x: 100, y: 0 },
      ],
      pixelLength: 100,
    }) as Slider;
    const spinner = createSpinner({ id: 'sp', time: 5000, endTime: 6000 });
    const { bm, history } = setup([red(0), red(1002), red(6002)], [slider, spinner]);
    const r = applySampleIndex(history, bm, [bm.getObject('s1')!, bm.getObject('sp')!], 3);
    expect(r).toMatchObject({ inserted: 2, updated: 0, cleared: 0 });
    expect(bm.controlPoints.rows.filter((x) => x.time === 1000 || x.time === 5000)).toHaveLength(0);
    expect(bm.controlPoints.rows.find((x) => x.time === 1005)).toMatchObject({ uninherited: false, sampleIndex: 3 });
    expect(bm.controlPoints.rows.find((x) => x.time === 6005)).toMatchObject({ uninherited: false, sampleIndex: 3 });
    expect(bm.controlPoints.samplePointAt(1005).sampleIndex).toBe(3);
    expect(bm.controlPoints.samplePointAt(1006).sampleIndex).toBe(3);
    expect(bm.controlPoints.samplePointAt(6005).sampleIndex).toBe(3);
  });

  it('滑条 +5 / 转盘 endTime+5 的偏移绿线：目标时刻插新绿线', () => {
    const slider = createSlider({
      id: 's1',
      x: 0,
      y: 0,
      time: 1000,
      curvePoints: [
        { x: 0, y: 0, type: 'L' },
        { x: 100, y: 0 },
      ],
      pixelLength: 100,
    }) as Slider;
    const spinner = createSpinner({ id: 'sp', time: 5000, endTime: 6000 });
    const { bm, history } = setup(
      [red(0), green(1002, { sampleIndex: 1 }), green(6002, { sampleIndex: 1 })],
      [slider, spinner],
    );
    const r = applySampleIndex(history, bm, [bm.getObject('s1')!, bm.getObject('sp')!], 3);
    expect(r).toMatchObject({ inserted: 2, updated: 0, cleared: 0 });
    expect(bm.controlPoints.rows.find((x) => x.time === 1002)?.sampleIndex).toBe(1);
    expect(bm.controlPoints.rows.find((x) => x.time === 6002)?.sampleIndex).toBe(1);
    expect(bm.controlPoints.samplePointAt(1005).sampleIndex).toBe(3);
    expect(bm.controlPoints.samplePointAt(1006).sampleIndex).toBe(3);
    expect(bm.controlPoints.samplePointAt(6005).sampleIndex).toBe(3);
  });

  it('滑条 +6 有旧绿线时，头 +5 与本体 +6 都覆盖', () => {
    const slider = createSlider({ id: 's1', x: 0, y: 0, time: 1000,
      curvePoints: [{ x: 0, y: 0, type: 'L' }, { x: 100, y: 0 }], pixelLength: 100 }) as Slider;
    const { bm, history } = setup([red(0), green(1006, { sampleIndex: 1 })], [slider]);
    applySampleIndex(history, bm, [bm.getObject('s1')!], 3);
    expect(bm.controlPoints.samplePointAt(1005).sampleIndex).toBe(3);
    expect(bm.controlPoints.samplePointAt(1006).sampleIndex).toBe(3);
  });

  it('重复应用序号不会在目标时刻堆积重复绿线', () => {
    const { bm, history } = setup([red(0), green(1002, { sampleIndex: 1 })], [circle('c1', 1000)]);
    applySampleIndex(history, bm, [bm.getObject('c1')!], 2);
    applySampleIndex(history, bm, [bm.getObject('c1')!], 3);
    expect(bm.controlPoints.rows.filter((x) => x.time === 1005)).toHaveLength(1);
    expect(bm.controlPoints.rows.find((x) => x.time === 1005)?.sampleIndex).toBe(3);
    expect(bm.controlPoints.samplePointAt(1005).sampleIndex).toBe(3);
  });
});

describe('applyDraggedSample：拖入浮窗「同时应用到选中物件」', () => {
  it('hitclap → 附加组设为该组、开 clap、应用序号', () => {
    const { bm, history } = setup([red(0)], [circle('c1', 1000)]);
    applyDraggedSample(history, bm, [bm.getObject('c1')!], 'drum', 'hitclap', 2);
    const o = bm.getObject('c1')!;
    expect(o.hitSound.clap).toBe(true);
    expect(o.hitSample.additionSet).toBe('drum');
    expect(o.hitSample.additionSetInherit).toBeUndefined();
    expect(idxAt(bm, 1000)).toBe(2);
    history.undo(); // 一步撤销全部
    expect(bm.getObject('c1')!.hitSound.clap).toBe(false);
    expect(idxAt(bm, 1000)).toBe(0);
  });

  it('hitnormal → SampleSet（normal 侧）设为该组', () => {
    const { bm, history } = setup([red(0)], [circle('c1', 1000)]);
    applyDraggedSample(history, bm, [bm.getObject('c1')!], 'soft', 'hitnormal', 1);
    expect(bm.getObject('c1')!.hitSample).toMatchObject({ normalSet: 'soft' });
    expect(bm.getObject('c1')!.hitSample.normalSetInherit).toBeUndefined();
  });

  it('滑条专属音效（sliderslide）只作用于滑条；sliderwhistle 开滑条本体 whistle', () => {
    const slider = createSlider({
      id: 's1',
      x: 0,
      y: 0,
      time: 2000,
      curvePoints: [
        { x: 0, y: 0, type: 'L' },
        { x: 100, y: 0 },
      ],
      pixelLength: 100,
    });
    const { bm, history } = setup([red(0)], [circle('c1', 1000), slider]);
    const objs = [bm.getObject('c1')!, bm.getObject('s1')!];
    applyDraggedSample(history, bm, objs, 'soft', 'sliderslide', 2);
    expect(bm.getObject('c1')!.hitSample.normalSetInherit).toBe(true); // 圈不动
    expect((bm.getObject('s1') as Slider).hitSample.normalSet).toBe('soft');
    applyDraggedSample(history, bm, objs, 'drum', 'sliderwhistle', 2);
    expect((bm.getObject('s1') as Slider).hitSound.whistle).toBe(true);
    expect((bm.getObject('s1') as Slider).hitSample.additionSet).toBe('drum');
    expect(bm.getObject('c1')!.hitSound.whistle).toBe(false);
  });
});

it('reuses the tail index even when the head has a different index', () => {
  const slider = createSlider({ time: 1000, x: 0, y: 0 });
  const { bm, history } = setup([red(0), green(1400, { sampleIndex: 3 })], [slider]);
  expect(applySampleIndex(history, bm, [slider], 3, new Map([[slider.id, [1500]]]))).toMatchObject({ inserted: 0, updated: 0 });
  expect(history.canUndo).toBe(false);
});
