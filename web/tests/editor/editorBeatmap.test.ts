import { describe, expect, it } from 'vitest';
import type { HitCircle, HitObject, Slider, Spinner, TimingPointRow } from '@/editor/beatmap/types';
import { ControlPoints } from '@/editor/beatmap/controlPoints';
import {
  createCircle,
  createSlider,
  createSpinner,
  endTimeOf,
  sliderDuration,
  sliderSpanDuration,
  sliderVelocityAt,
} from '@/editor/objects/hitObject';
import { DEFAULT_COMBO_COLOURS } from '@/editor/beatmap/combo';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';

function row(time: number, beatLength: number, overrides: Partial<TimingPointRow> = {}): TimingPointRow {
  return {
    time,
    beatLength,
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 0,
    uninherited: beatLength > 0,
    effects: 0,
    ...overrides,
  };
}

function makeBeatmap(): EditorBeatmap {
  return new EditorBeatmap(createEmptyBeatmapData());
}

describe('slider 速度与时长（路径长度由入参注入，几何属 Phase 3）', () => {
  // 120BPM 红线 @0，SV0.5 绿线 @1000，SM=1.4
  const cps = new ControlPoints([row(0, 500), row(1000, -200)]);

  it('无绿线时 velocity = 100 × SM / redBeatLength', () => {
    expect(sliderVelocityAt(500, 1.4, cps)).toBeCloseTo(0.28, 10);
  });

  it('SV0.5 → adjustedBeatLength = red × 2 → velocity 减半', () => {
    expect(sliderVelocityAt(1500, 1.4, cps)).toBeCloseTo(0.14, 10);
  });

  it('SV2 → adjustedBeatLength = red × 0.5 → velocity 加倍', () => {
    const c = new ControlPoints([row(0, 500), row(0, -50)]);
    expect(sliderVelocityAt(0, 1.4, c)).toBeCloseTo(0.56, 10);
  });

  it('SV clamp 走 float 精度调整路径（绿线 -5 → SV 10 → adjusted = red × 0.1）', () => {
    const c = new ControlPoints([row(0, 500), row(0, -5)]);
    expect(sliderVelocityAt(0, 1.4, c)).toBeCloseTo(2.8, 10);
  });

  it('duration = spanCount × pathLength / velocity；spanDuration = duration / spanCount', () => {
    const c = new ControlPoints([row(0, 500), row(0, -50)]);
    const s = createSlider({ x: 0, y: 0, time: 0, spanCount: 2 });
    expect(sliderDuration(s, 280, 1.4, c)).toBeCloseTo(1000, 6);
    expect(sliderSpanDuration(s, 280, 1.4, c)).toBeCloseTo(500, 6);
  });
});

describe('endTimeOf', () => {
  it('circle 的 endTime = time', () => {
    expect(endTimeOf(createCircle({ x: 0, y: 0, time: 123 }))).toBe(123);
  });

  it('spinner 的 endTime 取自身字段', () => {
    expect(endTimeOf(createSpinner({ time: 100, endTime: 800 }))).toBe(800);
  });

  it('slider 的 endTime 由注入的时长提供者给出', () => {
    const s = createSlider({ x: 0, y: 0, time: 100, spanCount: 2 });
    expect(endTimeOf(s, () => 1000)).toBe(1100);
  });

  it('slider 没有时长提供者时抛错（不允许静默给错值）', () => {
    const s = createSlider({ x: 0, y: 0, time: 100 });
    expect(() => endTimeOf(s)).toThrow();
  });
});

describe('EditorBeatmap 物件有序性', () => {
  it('按 time 稳定有序插入（等时保持插入序）', () => {
    const bm = makeBeatmap();
    const a = createCircle({ x: 0, y: 0, time: 200 });
    const b = createCircle({ x: 0, y: 0, time: 100 });
    const c = createCircle({ x: 0, y: 0, time: 200 });
    bm.addObject(a);
    bm.addObject(b);
    bm.addObject(c);
    expect(bm.objects.map((o) => o.id)).toEqual([b.id, a.id, c.id]);
  });

  it('setObjectTime 后重新排序', () => {
    const bm = makeBeatmap();
    const a = createCircle({ x: 0, y: 0, time: 100 });
    const b = createCircle({ x: 0, y: 0, time: 300 });
    bm.addObject(a);
    bm.addObject(b);
    bm.setObjectTime(a.id, 500);
    expect(bm.objects.map((o) => o.id)).toEqual([b.id, a.id]);
  });

  it('removeObject 后物件消失', () => {
    const bm = makeBeatmap();
    const a = createCircle({ x: 0, y: 0, time: 100 });
    bm.addObject(a);
    expect(bm.removeObject(a.id)?.id).toBe(a.id);
    expect(bm.objects).toHaveLength(0);
    expect(bm.removeObject('不存在')).toBeUndefined();
  });
});

describe('combo 重算（ppy UpdateComboInformation 语义）', () => {
  // c1(0) c2(100) sp(200,newCombo) c3(400) c4(500,newCombo,offset2)
  function makeComboMap(): {
    bm: EditorBeatmap;
    c1: HitCircle;
    c2: HitCircle;
    sp: Spinner;
    c3: HitCircle;
    c4: HitCircle;
  } {
    const bm = makeBeatmap();
    const c1 = createCircle({ x: 0, y: 0, time: 0 });
    const c2 = createCircle({ x: 0, y: 0, time: 100 });
    const sp = createSpinner({ time: 200, endTime: 300, newCombo: true });
    const c3 = createCircle({ x: 0, y: 0, time: 400 });
    const c4 = createCircle({ x: 0, y: 0, time: 500, newCombo: true, comboOffset: 2 });
    for (const o of [c1, c2, sp, c3, c4]) bm.addObject(o);
    return { bm, c1, c2, sp, c3, c4 };
  }

  it('首个物件强制开启新 combo（comboIndex 从 1 起）', () => {
    const { bm, c1 } = makeComboMap();
    expect(bm.comboInfoOf(c1)).toMatchObject({ comboIndex: 1, comboIndexWithOffsets: 1, indexInCurrentCombo: 0 });
  });

  it('同 combo 内序号递增、comboIndex 不变', () => {
    const { bm, c2 } = makeComboMap();
    expect(bm.comboInfoOf(c2)).toMatchObject({ comboIndex: 1, indexInCurrentCombo: 1 });
  });

  it('spinner 即使标记 newCombo 也不开启新 combo', () => {
    const { bm, sp } = makeComboMap();
    expect(bm.comboInfoOf(sp)).toMatchObject({ comboIndex: 1, indexInCurrentCombo: 2 });
  });

  it('紧跟 spinner 的物件强制开启新 combo，且 spinner 被标记 lastInCombo', () => {
    const { bm, sp, c3 } = makeComboMap();
    expect(bm.comboInfoOf(c3)).toMatchObject({ comboIndex: 2, comboIndexWithOffsets: 2, indexInCurrentCombo: 0 });
    expect(bm.comboInfoOf(sp)?.lastInCombo).toBe(true);
  });

  it('newCombo 时 comboIndex++、comboIndexWithOffsets += comboOffset+1，前一物件标记 lastInCombo', () => {
    const { bm, c3, c4 } = makeComboMap();
    expect(bm.comboInfoOf(c4)).toMatchObject({ comboIndex: 3, comboIndexWithOffsets: 5, indexInCurrentCombo: 0 });
    expect(bm.comboInfoOf(c3)?.lastInCombo).toBe(true);
  });

  it('取消 newCombo 后重算：comboIndex 回落、前一物件 lastInCombo 清除', () => {
    const { bm, c3, c4 } = makeComboMap();
    bm.setNewCombo(c4.id, false);
    expect(bm.comboInfoOf(c4)).toMatchObject({ comboIndex: 2, indexInCurrentCombo: 1 });
    expect(bm.comboInfoOf(c3)?.lastInCombo).toBe(false);
  });

  it('combo 颜色 = comboIndexWithOffsets % 颜色数（默认 4 色）', () => {
    const { bm, c4 } = makeComboMap();
    expect(bm.comboColourOf(c4)).toEqual(DEFAULT_COMBO_COLOURS[5 % 4]);
  });

  it('谱面自带 [Colours] 不用于显示（2026-10-08 用户定：屏蔽谱面物件颜色），数据原样保留', () => {
    const { bm, c4 } = makeComboMap();
    bm.data.colours.combo = [
      [1, 2, 3],
      [4, 5, 6],
    ];
    expect(bm.comboColourOf(c4)).toEqual(DEFAULT_COMBO_COLOURS[5 % 4]);
    expect(bm.data.colours.combo).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]); // 导出照样写回
  });

  it('删除中间物件后 combo 重算', () => {
    const { bm, c2, c3 } = makeComboMap();
    bm.removeObject(c2.id);
    // spinner 仍是 combo1 的第二个物件（iic=1）
    expect(bm.comboInfoOf(c3)).toMatchObject({ comboIndex: 2 });
  });
});

describe('EditorBeatmap 事件订阅', () => {
  it('addObject 发出 objects-added 与 combo-recalculated', () => {
    const bm = makeBeatmap();
    const seen: string[] = [];
    bm.subscribe((e) => seen.push(e.type));
    bm.addObject(createCircle({ x: 0, y: 0, time: 0 }));
    expect(seen).toEqual(['objects-added', 'combo-recalculated']);
  });

  it('removeObject 发出 objects-removed；setObjectPosition 发出 objects-updated', () => {
    const bm = makeBeatmap();
    const a = createCircle({ x: 0, y: 0, time: 0 });
    bm.addObject(a);
    const seen: string[] = [];
    bm.subscribe((e) => seen.push(e.type));
    bm.setObjectPosition(a.id, 10, 20);
    bm.removeObject(a.id);
    expect(seen).toEqual(['objects-updated', 'objects-removed', 'combo-recalculated']);
  });

  it('控制点变更发出 control-points-changed', () => {
    const bm = makeBeatmap();
    const seen: string[] = [];
    bm.subscribe((e) => seen.push(e.type));
    bm.addTimingPoint(row(0, 500));
    expect(seen).toEqual(['control-points-changed']);
  });

  it('难度与元数据修改分别发出 difficulty-changed / metadata-changed', () => {
    const bm = makeBeatmap();
    const seen: string[] = [];
    bm.subscribe((e) => seen.push(e.type));
    bm.setDifficultyField('od', 8);
    bm.setMetadataField('title', '新标题');
    expect(seen).toEqual(['difficulty-changed', 'metadata-changed']);
    expect(bm.data.metadata.title).toBe('新标题');
  });

  it('退订后不再收到事件', () => {
    const bm = makeBeatmap();
    const seen: string[] = [];
    const off = bm.subscribe((e) => seen.push(e.type));
    off();
    bm.addObject(createCircle({ x: 0, y: 0, time: 0 }));
    expect(seen).toHaveLength(0);
  });
});

describe('难度字段修改应用解码 clamp', () => {
  it('od 超出 [0,10] 被 clamp', () => {
    const bm = makeBeatmap();
    bm.setDifficultyField('od', 12);
    expect(bm.data.difficulty.od).toBe(10);
    bm.setDifficultyField('od', -2);
    expect(bm.data.difficulty.od).toBe(0);
  });

  it('sliderMultiplier clamp 到 [0.4,3.6]，tickRate 到 [0.5,8]', () => {
    const bm = makeBeatmap();
    bm.setDifficultyField('sliderMultiplier', 9);
    expect(bm.data.difficulty.sliderMultiplier).toBe(3.6);
    bm.setDifficultyField('sliderTickRate', 0.1);
    expect(bm.data.difficulty.sliderTickRate).toBe(0.5);
  });
});

describe('EditorBeatmap 与控制点联动', () => {
  it('addTimingPoint 后查询立即可见；removeTimingPoint 后回落', () => {
    const bm = makeBeatmap();
    const r = row(0, 500);
    bm.addTimingPoint(r);
    expect(bm.controlPoints.timingPointAt(100).beatLength).toBe(500);
    bm.removeTimingPoint(r);
    expect(bm.controlPoints.timingPointAt(100).beatLength).toBe(1000);
  });

  it('updateTimingPoint 替换行内容', () => {
    const bm = makeBeatmap();
    const before = row(0, 500);
    const after = row(0, 250);
    bm.addTimingPoint(before);
    bm.updateTimingPoint(before, after);
    expect(bm.controlPoints.timingPointAt(0).beatLength).toBe(250);
  });

  it('setHitSound / setHitSample 修改物件并发出 objects-updated', () => {
    const bm = makeBeatmap();
    const a: HitObject = createCircle({ x: 0, y: 0, time: 0 });
    bm.addObject(a);
    const seen: string[] = [];
    bm.subscribe((e) => seen.push(e.type));
    bm.setHitSound(a.id, { whistle: true, finish: false, clap: true });
    bm.setHitSample(a.id, { normalSet: 'soft', additionSet: 'drum', customIndex: 2, volume: 80 });
    expect(a.hitSound).toEqual({ whistle: true, finish: false, clap: true });
    expect(a.hitSample.volume).toBe(80);
    expect(seen).toEqual(['objects-updated', 'objects-updated']);
  });
});

describe('slider 物件工厂', () => {
  it('edgeSounds / edgeSets 默认给 spanCount+1 项', () => {
    const s: Slider = createSlider({ x: 0, y: 0, time: 0, spanCount: 3 });
    expect(s.edgeSounds).toHaveLength(4);
    expect(s.edgeSets).toHaveLength(4);
    expect(s.pixelLength).toBeNull();
  });
});

describe('replaceData（Phase 8 导入/恢复整体替换）', () => {
  it('就地替换全部内容并保持数组身份；派生订阅收到事件', () => {
    const bm = makeBeatmap();
    const objectsRef = bm.data.hitObjects;
    const timingRef = bm.data.timingPoints;
    let events = 0;
    bm.subscribe(() => events++);

    const next = createEmptyBeatmapData();
    next.metadata.title = 'NEW';
    next.hitObjects.push(createCircle({ x: 1, y: 2, time: 500 }), createCircle({ x: 3, y: 4, time: 100 }));
    next.timingPoints.push(row(0, 400), row(1000, -200));
    bm.replaceData(next);

    expect(bm.data.hitObjects).toBe(objectsRef); // 数组身份不变
    expect(bm.data.timingPoints).toBe(timingRef);
    expect(bm.objects.map((o) => o.time)).toEqual([100, 500]); // 时间排序
    expect(bm.data.metadata.title).toBe('NEW');
    expect(bm.controlPoints.timingPointAt(0).beatLength).toBe(400);
    expect(bm.controlPoints.svAt(1000)).toBe(0.5);
    expect(events).toBeGreaterThan(0);
  });

  it('combo 在替换后重算（首物件强制 NC 由解析保证；此处按模型值）', () => {
    const bm = makeBeatmap();
    const next = createEmptyBeatmapData();
    const a = createCircle({ x: 0, y: 0, time: 0, newCombo: true });
    const b = createCircle({ x: 10, y: 10, time: 100 });
    next.hitObjects.push(a, b);
    bm.replaceData(next);
    expect(bm.comboInfoOf(a)?.indexInCurrentCombo).toBe(0);
    expect(bm.comboInfoOf(b)?.indexInCurrentCombo).toBe(1);
  });
});
