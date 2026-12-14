// 选区变换（ppy stable 作曲菜单：反选 Ctrl+G / 左右翻转 Ctrl+H / 上下翻转 Ctrl+J /
// 顺时针 90° Ctrl+> / 逆时针 90° Ctrl+< / 旋转… Ctrl+Shift+R / 缩放… Ctrl+Shift+S）。
// 语义对齐 stable：翻转/旋转绕 playfield 中心 (256,192)；缩放百分比同中心并缩放 pixelLength；
// 反选 = 时间区间镜像 + 滑条路径反转（段类型保留、spanCount/pixelLength/节点音效不动）+ New Combo 重排。
import { describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type PathPoint, type Slider } from '@/editor/beatmap/types';
import { TransformObjectsCommand } from '@/editor/playfield/geometryEditing';
import { PLAYFIELD_HEIGHT, PLAYFIELD_WIDTH } from '@/editor/playfield/PlayfieldCanvas';
import {
  buildFlipEntries,
  buildReverseEntries,
  buildRotate90Entries,
  buildRotateEntries,
  buildScaleEntries,
  buildRestoreSpatialEntries,
  snapshotTransformState,
  cloneWithTransformState,
  reverseSliderPoints,
  TRANSFORM_CENTER,
  type ReverseTarget,
} from '@/editor/playfield/selectionTransforms';
import {
  clampNumber,
  commitDelta,
} from '@/editor/playfield/transformPopoverLogic';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';

const circle = (x: number, y: number, time: number) => createCircle({ x, y, time });

const slider = (points: PathPoint[], time: number, spanCount = 1, pixelLength: number | null = null) =>
  createSlider({ x: points[0].x, y: points[0].y, time, curvePoints: points, spanCount, pixelLength });

describe('变换中心', () => {
  it('与 playfield 常量一致（256,192）', () => {
    expect(TRANSFORM_CENTER).toEqual({ x: PLAYFIELD_WIDTH / 2, y: PLAYFIELD_HEIGHT / 2 });
  });
});

describe('toolbar session reset', () => {
  it('restores slider geometry while preserving current time, combo and sample edits', () => {
    const original = slider([{ x: 100, y: 90, type: 'L' }, { x: 200, y: 90 }], 2000, 2, 100);
    const baseline = new Map([[original.id, snapshotTransformState(original)]]);
    const changed = cloneWithTransformState(original, buildScaleEntries([original], 150)[0].after);
    changed.time = 3000;
    changed.newCombo = true;
    changed.hitSample.volume = 42;
    const [entry] = buildRestoreSpatialEntries([changed], baseline);
    expect(entry.after).toMatchObject({ x: 100, y: 90, pixelLength: 100, time: 3000, newCombo: true });
    const restored = cloneWithTransformState(changed, entry.after);
    expect(restored.curvePoints).toEqual(original.curvePoints);
    expect(restored.hitSample.volume).toBe(42);
    expect(restored.spanCount).toBe(2);
  });
  it('reset is one undoable command and repeated reset adds no entries', () => {
    const object = circle(110, 120, 1000);
    const model = new EditorBeatmap(createEmptyBeatmapData());
    model.addObject(object);
    const baseline = new Map([[object.id, snapshotTransformState(object)]]);
    const change = new TransformObjectsCommand('rotate', buildRotateEntries([object], 45));
    change.do(model);
    const rotated = snapshotTransformState(model.getObject(object.id)!);
    const reset = new TransformObjectsCommand('reset', buildRestoreSpatialEntries(model.objects, baseline));
    reset.do(model);
    expect(buildRestoreSpatialEntries(model.objects, baseline)).toEqual([]);
    reset.undo(model);
    expect(snapshotTransformState(model.getObject(object.id)!)).toEqual(rotated);
  });
});

describe('reverseSliderPoints（滑条路径反转）', () => {
  it('直线两点：尾变头并带上类型', () => {
    const points: PathPoint[] = [
      { x: 128, y: 128, type: 'L' },
      { x: 228, y: 128 },
    ];
    expect(reverseSliderPoints(points)).toEqual([
      { x: 228, y: 128, type: 'L' },
      { x: 128, y: 128 },
    ]);
    // 输入不被修改。
    expect(points[1].type).toBeUndefined();
  });

  it('B 曲线红锚点反转后仍在内部锚点处', () => {
    const points: PathPoint[] = [
      { x: 128, y: 128, type: 'B' },
      { x: 228, y: 128 },
      { x: 228, y: 128 },
      { x: 328, y: 328 },
    ];
    expect(reverseSliderPoints(points)).toEqual([
      { x: 328, y: 328, type: 'B' },
      { x: 228, y: 128 },
      { x: 228, y: 128 },
      { x: 128, y: 128 },
    ]);
  });

  it('混合段类型：段首类型随反转重新分配（新头=旧尾段的类型）', () => {
    const points: PathPoint[] = [
      { x: 0, y: 0, type: 'L' },
      { x: 100, y: 0 },
      { x: 200, y: 0, type: 'B' },
      { x: 200, y: 100 },
      { x: 300, y: 100 },
    ];
    expect(reverseSliderPoints(points)).toEqual([
      { x: 300, y: 100, type: 'B' },
      { x: 200, y: 100 },
      { x: 200, y: 0 },
      { x: 100, y: 0, type: 'L' },
      { x: 0, y: 0 },
    ]);
  });
});

describe('翻转（Ctrl+H / Ctrl+J）', () => {
  it('左右翻转：x → 512−x（圆圈与滑条全部控制点），pixelLength 不变', () => {
    const objects = [
      circle(64, 96, 1000),
      slider(
        [
          { x: 128, y: 128, type: 'L' },
          { x: 228, y: 128 },
        ],
        2000,
        1,
        100,
      ),
    ];
    const entries = buildFlipEntries(objects, 'h');
    expect(entries).toHaveLength(2);
    expect(entries[0].after.x).toBe(512 - 64);
    expect(entries[0].after.y).toBe(96);
    const s = entries[1].after;
    expect(s.curvePoints).toEqual([
      { x: 512 - 128, y: 128, type: 'L' },
      { x: 512 - 228, y: 128 },
    ]);
    expect(s.pixelLength).toBe(100);
  });

  it('上下翻转：y → 384−y', () => {
    const entries = buildFlipEntries([circle(64, 96, 1000)], 'v');
    expect(entries[0].after).toMatchObject({ x: 64, y: 384 - 96 });
  });

  it('转盘不参与空间变换；整轴上的物件无变化时不产生条目', () => {
    expect(buildFlipEntries([createSpinner({ time: 1000, endTime: 2000 })], 'h')).toEqual([]);
    expect(buildFlipEntries([circle(256, 100, 1000)], 'h')).toEqual([]);
    expect(buildFlipEntries([circle(256, 192, 1000)], 'v')).toEqual([]);
  });
});

describe('旋转（Ctrl+> / Ctrl+< / Ctrl+Shift+R）', () => {
  it('顺时针 90°：右边的点转到下边（整数精确）', () => {
    const entries = buildRotate90Entries([circle(320, 192, 1000)], 'cw');
    expect(entries[0].after).toMatchObject({ x: 256, y: 256 });
  });

  it('逆时针 90°：右边的点转到上边', () => {
    const entries = buildRotate90Entries([circle(320, 192, 1000)], 'ccw');
    expect(entries[0].after).toMatchObject({ x: 256, y: 128 });
  });

  it('顺时针 90°：滑条控制点绕中心同角旋转，pixelLength 不变', () => {
    const s = slider(
      [
        { x: 128, y: 128, type: 'L' },
        { x: 228, y: 128 },
      ],
      2000,
      1,
      100,
    );
    const entries = buildRotate90Entries([s], 'cw');
    // (448−y, x−64)
    expect(entries[0].after.curvePoints).toEqual([
      { x: 320, y: 64, type: 'L' },
      { x: 320, y: 164 },
    ]);
    expect(entries[0].after.pixelLength).toBe(100);
  });

  it('任意角度：正数 = 顺时针（对话框语义）', () => {
    const entries = buildRotateEntries([circle(320, 192, 1000)], 90);
    expect(entries[0].after.x).toBeCloseTo(256, 6);
    expect(entries[0].after.y).toBeCloseTo(256, 6);
    const ccw = buildRotateEntries([circle(320, 192, 1000)], -90);
    expect(ccw[0].after.x).toBeCloseTo(256, 6);
    expect(ccw[0].after.y).toBeCloseTo(128, 6);
  });

  it('180° 与缩放 100% 均无变化的物件不产生条目', () => {
    expect(buildRotateEntries([circle(256, 192, 1000)], 180)).toEqual([]);
    expect(buildScaleEntries([circle(256, 192, 1000)], 100)).toEqual([]);
  });
});

describe('缩放（Ctrl+Shift+S）', () => {
  it('百分比缩放：位置与 pixelLength 同比例，spanCount 不动', () => {
    const s = slider(
      [
        { x: 256 + 64, y: 192, type: 'L' },
        { x: 256 + 128, y: 192 },
      ],
      2000,
      2,
      100,
    );
    const entries = buildScaleEntries([s], 200);
    expect(entries[0].after.x).toBe(256 + 128);
    expect(entries[0].after.curvePoints?.[1]).toMatchObject({ x: 256 + 256, y: 192 });
    expect(entries[0].after.pixelLength).toBe(200);
  });

  it('pixelLength 为 null（自动长度）保持 null', () => {
    const s = slider(
      [
        { x: 100, y: 100, type: 'L' },
        { x: 200, y: 100 },
      ],
      2000,
    );
    expect(s.pixelLength).toBeNull();
    const entries = buildScaleEntries([s], 50);
    expect(entries[0].after.pixelLength).toBeNull();
  });

  it('小于 1% 或非有限数不产生条目', () => {
    expect(buildScaleEntries([circle(300, 200, 1000)], 0)).toEqual([]);
    expect(buildScaleEntries([circle(300, 200, 1000)], Number.NaN)).toEqual([]);
  });
});

describe('反选（Ctrl+G）', () => {
  const targets = (): ReverseTarget[] => {
    const a = circle(64, 64, 1000);
    const b = createSlider({
      x: 128,
      y: 128,
      time: 2000,
      spanCount: 2,
      pixelLength: 300,
      curvePoints: [
        { x: 128, y: 128, type: 'L' },
        { x: 228, y: 128 },
      ],
    });
    const c = createCircle({ x: 96, y: 96, time: 3000, newCombo: true, comboOffset: 2 });
    const d = createSpinner({ time: 4000, endTime: 4600 });
    const endTime = new Map([
      [a.id, 1000],
      [b.id, 2600],
      [c.id, 3000],
      [d.id, 4600],
    ]);
    return [a, b, c, d].map((object) => ({ object, endTime: endTime.get(object.id)! }));
  };

  it('时间镜像：新区间 [minStart, maxEnd]，物件时长不变', () => {
    const entries = buildReverseEntries(targets());
    const byId = new Map(entries.map((e) => [e.id, e.after]));
    // minStart=1000 maxEnd=4600：a→4600, b→3000, c→2600, d→1000。
    const list = [...byId.values()].sort((p, q) => p.time - q.time);
    expect(list.map((s) => s.time)).toEqual([1000, 2600, 3000, 4600]);
  });

  it('滑条路径反转，spanCount/pixelLength/节点音效不动，头落在新时间', () => {
    const entries = buildReverseEntries(targets());
    const b = entries.find((e) => e.before.curvePoints)!;
    expect(b.after.time).toBe(3000);
    expect(b.after.curvePoints).toEqual([
      { x: 228, y: 128, type: 'L' },
      { x: 128, y: 128 },
    ]);
    expect(b.after.pixelLength).toBe(300);
  });

  it('New Combo 重排：新第一物件开启，其余关闭', () => {
    const entries = buildReverseEntries(targets());
    const first = entries.find((e) => e.after.time === 1000)!;
    expect(first.after.newCombo).toBe(true);
    for (const e of entries) {
      if (e !== first) expect(e.after.newCombo).toBe(false);
    }
  });

  it('单一物件反选：时间不变，NC 落到它自己（stable 行为）', () => {
    const only = circle(64, 64, 1000);
    const entries = buildReverseEntries([{ object: only, endTime: 1000 }]);
    expect(entries).toHaveLength(1);
    expect(entries[0].after.time).toBe(1000);
    expect(entries[0].after.newCombo).toBe(true);
  });

  it('反选 spinner：保持原时长，time 不晚于 endTime；do/undo 正确写回模型 endTime', () => {
    const beatmap = new EditorBeatmap(createEmptyBeatmapData());
    const spinner = createSpinner({ time: 4000, endTime: 4600 });
    const dot = createCircle({ x: 64, y: 64, time: 1000 });
    beatmap.addObject(spinner);
    beatmap.addObject(dot);
    const original = structuredClone(beatmap.objects);

    const entries = buildReverseEntries([
      { object: dot, endTime: 1000 },
      { object: spinner, endTime: 4600 },
    ]);
    const spinnerState = entries.find((entry) => entry.id === spinner.id)!.after;
    expect(spinnerState.endTime! - spinnerState.time).toBe(600);
    expect(spinnerState).toMatchObject({ time: 1000, endTime: 1600 });
    expect(spinnerState.time).toBeLessThanOrEqual(spinnerState.endTime!);

    const command = new TransformObjectsCommand('反选', entries);
    command.do(beatmap);
    expect(beatmap.getObject(spinner.id)).toMatchObject({ time: 1000, endTime: 1600 });
    command.undo(beatmap);
    expect(beatmap.getObject(spinner.id)).toMatchObject({ time: 4000, endTime: 4600 });
    expect(beatmap.objects).toEqual(original);
  });

  it('反选后时间取整：slider endTime 的浮点运算结果 round 到整数毫秒（stable 时间语义）', () => {
    const a = circle(64, 64, 1000);
    const b = createSlider({
      x: 128,
      y: 128,
      time: 2000,
      spanCount: 1,
      pixelLength: 300,
      curvePoints: [
        { x: 128, y: 128, type: 'L' },
        { x: 228, y: 128 },
      ],
    });
    // b 的 endTime 含 SV 计算的浮点结果（1000/3）。
    const entries = buildReverseEntries([
      { object: a, endTime: 1000 },
      { object: b, endTime: 2000 + 1000 / 3 },
    ]);
    for (const e of entries) {
      expect(Number.isInteger(e.after.time)).toBe(true);
    }
    // minStart=1000, maxEnd≈2333.33：a → 1000+(2333.33−1000)=2333.33 → 2333。
    expect(entries.find((e) => e.before.time === 1000)!.after.time).toBe(2333);
  });
});

describe('TransformObjectsCommand（一步撤销）', () => {
  function fixture() {
    const beatmap = new EditorBeatmap(createEmptyBeatmapData());
    const a = createCircle({ x: 64, y: 96, time: 1000 });
    const b = createSlider({
      x: 128,
      y: 128,
      time: 2000,
      spanCount: 2,
      pixelLength: 300,
      curvePoints: [
        { x: 128, y: 128, type: 'L' },
        { x: 228, y: 128 },
      ],
    });
    beatmap.addObject(a);
    beatmap.addObject(b);
    return { beatmap, a, b };
  }

  it('左右翻转 do 生效，undo 完整还原（含滑条路径与选择排序）', () => {
    const { beatmap, a, b } = fixture();
    const original = structuredClone(beatmap.objects);
    const entries = buildFlipEntries([a, b], 'h');
    const command = new TransformObjectsCommand('左右翻转', entries);
    command.do(beatmap);
    expect(beatmap.getObject(a.id)).toMatchObject({ x: 448, y: 96 });
    const sb = beatmap.getObject(b.id) as Slider;
    expect(sb.curvePoints[0]).toMatchObject({ x: 384, y: 128, type: 'L' });
    expect(sb.pixelLength).toBe(300);
    command.undo(beatmap);
    expect(beatmap.objects).toEqual(original);
  });

  it('反选 do 按时间重排物件顺序、NC 重排且 comboOffset 保留，undo 完整还原', () => {
    const { beatmap, a, b } = fixture();
    a.comboOffset = 2;
    const original = structuredClone(beatmap.objects);
    const derivedLike = [
      { object: a, endTime: 1000 },
      { object: b, endTime: 2600 },
    ];
    const entries = buildReverseEntries(derivedLike);
    const command = new TransformObjectsCommand('反选', entries);
    command.do(beatmap);
    expect(beatmap.objects.map((o) => o.id)).toEqual([b.id, a.id]);
    expect(beatmap.objects.map((o) => o.time)).toEqual([1000, 2600]);
    expect(beatmap.getObject(b.id)?.newCombo).toBe(true);
    expect(beatmap.getObject(a.id)?.newCombo).toBe(false);
    expect(beatmap.getObject(a.id)?.comboOffset).toBe(2);
    command.undo(beatmap);
    expect(beatmap.objects).toEqual(original);
  });

  it('反选后 undo 恢复同起始时间物件的原顺序（circle 1000 + spinner 1000–2000）', () => {
    const beatmap = new EditorBeatmap(createEmptyBeatmapData());
    const a = createCircle({ x: 64, y: 64, time: 1000 });
    const b = createSpinner({ time: 1000, endTime: 2000 });
    beatmap.addObject(a);
    beatmap.addObject(b);
    const original = structuredClone(beatmap.objects);

    const entries = buildReverseEntries([
      { object: a, endTime: 1000 },
      { object: b, endTime: 2000 },
    ]);
    const command = new TransformObjectsCommand('反选', entries);
    command.do(beatmap);
    expect(beatmap.objects.map((o) => o.id)).toEqual([b.id, a.id]);
    expect(beatmap.objects.map((o) => o.time)).toEqual([1000, 2000]);

    command.undo(beatmap);
    expect(beatmap.objects.map((o) => o.id)).toEqual([a.id, b.id]);
    expect(beatmap.objects).toEqual(original);
  });

  it('do/undo 各只调用一次 applyTransformStates，不再逐物件调用 setObjectTime', () => {
    const { beatmap, a, b } = fixture();
    const applySpy = vi.spyOn(beatmap, 'applyTransformStates');
    const timeSpy = vi.spyOn(beatmap, 'setObjectTime');
    const command = new TransformObjectsCommand('左右翻转', buildFlipEntries([a, b], 'h'));

    command.do(beatmap);
    expect(applySpy).toHaveBeenCalledTimes(1);
    command.undo(beatmap);
    expect(applySpy).toHaveBeenCalledTimes(2);
    expect(timeSpy).not.toHaveBeenCalled();

    applySpy.mockRestore();
    timeSpy.mockRestore();
  });

  it('cloneWithTransformState 生成完整预览物件（原物件不被改）', () => {
    const { a } = fixture();
    const entries = buildFlipEntries([a], 'h');
    const preview = cloneWithTransformState(a, entries[0].after);
    expect(preview).toMatchObject({ id: a.id, x: 448, y: 96, kind: 'circle' });
    expect(a.x).toBe(64);
    expect(preview).not.toBe(a);
  });
});

describe('transformPopoverLogic（悬浮胶囊增量提交，2026-10-14）', () => {
  const cd = (c: [number, number], d: [number, number]) => {
    const r = commitDelta({ rotate: c[0], scale: c[1] }, { rotate: d[0], scale: d[1] });
    return r ? [r.rotateDelta, r.scalePercent] : null;
  };

  it('rotate 取相对上次提交的增量', () => {
    expect(cd([0, 100], [45, 100])).toEqual([45, 100]);
    expect(cd([45, 100], [60, 100])).toEqual([15, 100]);
    expect(cd([0, 100], [-30, 100])).toEqual([-30, 100]);
    expect(cd([45, 100], [45, 100])).toBeNull();
  });

  it('scale 换算成相对上次提交的百分比（可大于 100）', () => {
    expect(cd([0, 100], [0, 50])).toEqual([0, 50]);
    expect(cd([0, 50], [0, 75])).toEqual([0, 150]);
    expect(cd([0, 50], [0, 25])).toEqual([0, 50]);
    expect(cd([0, 50], [0, 50])).toBeNull();
  });

  it('rotate 与 scale 同时有净变化才返回非 null', () => {
    expect(cd([10, 50], [30, 25])).toEqual([20, 50]);
    expect(commitDelta({ rotate: 0, scale: 100 }, { rotate: 0, scale: 100 })).toBeNull();
  });

  it('clampNumber 边界与非有限值', () => {
    expect(clampNumber(45, -180, 180)).toBe(45);
    expect(clampNumber(999, -180, 180)).toBe(180);
    expect(clampNumber(-999, -180, 180)).toBe(-180);
    expect(clampNumber(Number.NaN, 10, 400)).toBe(10);
    expect(clampNumber(Number.POSITIVE_INFINITY, 10, 400)).toBe(10);
  });
});
