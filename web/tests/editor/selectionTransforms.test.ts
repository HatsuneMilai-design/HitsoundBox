import { describe, expect, it, vi } from 'vitest';
import { ControlPoints } from '@/editor/beatmap/controlPoints';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type PathPoint, type Slider } from '@/editor/beatmap/types';
import { snapSliderLength } from '@/editor/input/sliderConstruction';
import { TransformObjectsCommand } from '@/editor/playfield/geometryEditing';
import { PLAYFIELD_HEIGHT, PLAYFIELD_WIDTH } from '@/editor/playfield/PlayfieldCanvas';
import {
  buildFlipEntries,
  buildReverseEntries,
  buildRotate90Entries,
  buildRotateAroundEntries,
  buildScaleXYEntries,
  buildScaleXYPreserveDurationEntries,
  applyTimingEditsToControlPoints,
  cloneWithTransformState,
  reverseSliderPoints,
  TRANSFORM_CENTER,
  type ReverseTarget,
} from '@/editor/playfield/selectionTransforms';
import { createCircle, createSlider, createSpinner, sliderVelocityAt } from '@/editor/objects/hitObject';
import { computeSliderPath, positionAt, segmentControlPoints } from '@/editor/objects/sliderPath';
import { serializeOsu } from '@/editor/export/osuWriter';
import { parseCurveString, parseOsu } from '@/editor/import/osuParser';

const circle = (x: number, y: number, time: number) => createCircle({ x, y, time });

const slider = (points: PathPoint[], time: number, spanCount = 1, pixelLength: number | null = null) =>
  createSlider({ x: points[0].x, y: points[0].y, time, curvePoints: points, spanCount, pixelLength });

describe('变换中心', () => {
  it('与 playfield 常量一致（256,192）', () => {
    expect(TRANSFORM_CENTER).toEqual({ x: PLAYFIELD_WIDTH / 2, y: PLAYFIELD_HEIGHT / 2 });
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
      { x: 200, y: 0, type: 'L' },
      { x: 100, y: 0 },
      { x: 0, y: 0 },
    ]);
  });

  it('v14 混合段反转后首段只有一条边，导出重读保留分段和反向几何', () => {
    const curve = 'L|50:0|B|100:0|100:100';
    const { data, warnings } = parseOsu(`osu file format v14\n[HitObjects]\n0,0,1000,2,0,${curve},1,200`);
    expect(warnings).toEqual([]);
    expect(serializeOsu(data)).toContain(curve);
    const object = data.hitObjects[0];
    if (object.kind !== 'slider') throw new Error('缺少原始滑条');
    const options = { formatVersion: 14, expectedDistance: object.pixelLength };
    const before = computeSliderPath(object.curvePoints, options);
    const reversed = reverseSliderPoints(object.curvePoints, { formatVersion: 14, pixelLength: object.pixelLength });
    object.curvePoints = reversed;
    object.x = reversed[0].x;
    object.y = reversed[0].y;

    const parsed = parseOsu(serializeOsu(data));
    expect(parsed.warnings).toEqual([]);
    expect(parsed.data.hitObjects).toHaveLength(1);
    const after = parsed.data.hitObjects[0];
    if (after.kind !== 'slider') throw new Error('缺少反转滑条');
    expect(after.pixelLength).toBe(200);
    expect(segmentControlPoints(after.curvePoints, 14)).toEqual([
      { type: 'B', points: [{ x: 100, y: 100 }, { x: 100, y: 0 }] },
      { type: 'L', points: [{ x: 100, y: 0 }, { x: 50, y: 0 }, { x: 0, y: 0 }] },
    ]);
    expect(computeSliderPath(after.curvePoints, options).path).toEqual([...before.path].reverse());
  });

  const line: PathPoint[] = [{ x: 0, y: 0, type: 'L' }, { x: 100, y: 0 }];
  const corner = [...line, { x: 100, y: 100 }];

  it('60px 直线连续反转两次只保留可见部分', () => {
    const reversed = reverseSliderPoints(line, { pixelLength: 60 });
    expect(reversed).toEqual([{ x: 60, y: 0, type: 'L' }, { x: 0, y: 0 }]);
    expect(reverseSliderPoints(reversed, { pixelLength: 60 })).toEqual([line[0], { x: 60, y: 0 }]);
  });

  it('直线延长至 140px，自动长度沿用原末点', () => {
    expect(reverseSliderPoints(line, { pixelLength: 140 })).toEqual([
      { x: 140, y: 0, type: 'L' }, { x: 0, y: 0 },
    ]);
    const object = slider(line, 1000);
    const [entry] = buildReverseEntries([{ object, endTime: 1500 }]);
    expect(entry.after.pixelLength).toBeNull();
    expect(entry.after.curvePoints).toEqual([{ x: 100, y: 0, type: 'L' }, { x: 0, y: 0 }]);
  });

  it.each([80, 100])('折线在 %dpx 结束时裁除不可见的第二段', (pixelLength) => {
    expect(reverseSliderPoints(corner, { pixelLength })).toEqual([
      { x: pixelLength, y: 0, type: 'L' }, { x: 0, y: 0 },
    ]);
  });

  it('折线截至 120px 保留拐点且不写入临时 L 类型', () => {
    expect(reverseSliderPoints(corner, { pixelLength: 120 })).toEqual([
      { x: 100, y: 20, type: 'L' }, line[1], { x: 0, y: 0 },
    ]);
  });

  const distance = (a: PathPoint, b: PathPoint) => Math.hypot(a.x - b.x, a.y - b.y);

  function expectCentered(a: PathPoint, mid: PathPoint, b: PathPoint) {
    expect(distance(a, mid)).toBeGreaterThan(1);
    expect(Math.abs(distance(a, mid) - distance(mid, b))).toBeLessThan(1);
  }

  const arc: PathPoint[] = [{ x: 0, y: 0, type: 'P' }, { x: 200, y: -50 }, { x: 250, y: 0 }];
  it.each([
    { points: arc, pixelLength: 250 },
    { points: arc, pixelLength: 200 },
    { points: arc, pixelLength: null },
    { points: [arc[0], { x: 25, y: -50 }, { x: 100, y: 75 }], pixelLength: 190 },
  ])('P 弧长度 $pixelLength 的中点和反向可见路径', ({ points, pixelLength }) => {
    const before = computeSliderPath(points, { expectedDistance: pixelLength });
    const reversed = reverseSliderPoints(points, { pixelLength });
    expect(reversed.map(p => p.type)).toEqual(['P', undefined, undefined]);
    expect(reversed[1]).toEqual(positionAt(before, 0.5));
    expectCentered(reversed[0], reversed[1], reversed[2]);
    const after = computeSliderPath(reversed, { expectedDistance: pixelLength });
    expect(Math.abs(after.distance - before.distance)).toBeLessThan(1);
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      expect(distance(positionAt(after, t), positionAt(before, 1 - t))).toBeLessThan(1);
    }
  });

  it.each([
    { mid: { x: 100.009, y: -50.0009 }, end: { x: 200.0089, y: -100 }, formatVersion: 128 },
    { mid: { x: 60, y: -30 }, end: { x: 200, y: -100 }, formatVersion: 14 },
  ])('v$formatVersion 近直线或共线 P 连续反转三次', ({ mid, end, formatVersion }) => {
    let points: PathPoint[] = [arc[0], mid, end];
    const options = { expectedDistance: 190, formatVersion };
    const original = computeSliderPath(points, options);
    for (let i = 0; i < 3; i++) {
      points = reverseSliderPoints(points, { pixelLength: 190, formatVersion });
      expect(points.map(p => p.type)).toEqual(['P', undefined, undefined]);
      if (formatVersion === 14) expect(points[1]).toEqual(mid);
      else expectCentered(points[0], points[1], points[2]);
      const path = computeSliderPath(points, options);
      expect(path.distance).toBeCloseTo(190, 6);
      expect(distance(points[0], positionAt(original, 1 - i % 2))).toBeLessThan(1);
      expect(distance(positionAt(path, 1), positionAt(original, i % 2))).toBeLessThan(1);
    }
  });

  it.each([null, 250, 120])('v14 共线 P 按折线反转，长度 %s', (pixelLength) => {
    const points = parseCurveString('P|200:0|100:0', 0, 0, true);
    const options = { formatVersion: 14, expectedDistance: pixelLength };
    const before = computeSliderPath(points, options);
    const reversed = reverseSliderPoints(points, { formatVersion: 14, pixelLength });
    const after = computeSliderPath(reversed, options);
    expect(after.calculatedDistance).toBe(pixelLength ?? 300);
    expect(after.path).toEqual([...before.path].reverse());
  });

  it('三段 P 连续反转三次后首尾各自居中，长度和端点保持', () => {
    let points: PathPoint[] = [
      arc[0], { x: 100, y: 150 }, { x: 75, y: -50, type: 'P' }, { x: 225, y: -75 },
      { x: 350, y: 50, type: 'P' }, { x: 500, y: -75 }, { x: 350, y: -120 },
    ];
    const original = computeSliderPath(points, { expectedDistance: 1314 });
    for (let i = 0; i < 3; i++) {
      points = reverseSliderPoints(points, { pixelLength: 1314 });
      expect(points.map(p => p.type)).toEqual(['P', undefined, 'P', undefined, 'P', undefined, undefined]);
      const path = computeSliderPath(points, { expectedDistance: 1314 });
      expect(path.distance).toBeCloseTo(1314, 6);
      expect(distance(points[0], positionAt(original, 1 - i % 2))).toBeLessThan(1);
      expect(distance(positionAt(path, 1), positionAt(original, i % 2))).toBeLessThan(1);
    }
    expectCentered(points[0], points[1], points[2]);
    expectCentered(points[4], points[5], points[6]);
  });

  it('P + B 在第一段截短只保留三点圆弧', () => {
    const points: PathPoint[] = [arc[0], arc[1], { ...arc[2], type: 'B' }, { x: 300, y: 60 }, { x: 400, y: 0 }];
    const path = computeSliderPath(points, { expectedDistance: 200 });
    expect(reverseSliderPoints(points, { pixelLength: 200 })).toEqual([
      { ...positionAt(path, 1), type: 'P' }, positionAt(path, 0.5), { x: 0, y: 0 },
    ]);
  });

  const red: PathPoint[] = [
    { x: 0, y: 0, type: 'B' }, { x: 50, y: 0 }, { x: 100, y: 0 },
    { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 100, y: 100 },
  ];
  it.each([null, 175])('stable B 红锚点在长度 %s 时保留并通过 .osu 往返', (pixelLength) => {
    const reversed = reverseSliderPoints(red, { pixelLength, formatVersion: 14 });
    expect(reversed).toEqual([
      { x: 100, y: pixelLength === null ? 100 : 75, type: 'B' },
      red[4], red[3], red[2], red[1], { x: 0, y: 0 },
    ]);
    const data = createEmptyBeatmapData();
    data.hitObjects.push(slider(reversed, 1000, 1, pixelLength));
    const text = serializeOsu(data);
    expect(text).toContain('B|100:50|100:0|100:0|50:0|0:0');
    const parsed = parseOsu(text);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.data.hitObjects[0]).toMatchObject({ kind: 'slider', curvePoints: reversed });
  });

  it('stable B 在第一段截短时删除尾段与孤立红锚点', () => {
    expect(reverseSliderPoints(red, { pixelLength: 75 })).toEqual([
      { x: 75, y: 0, type: 'B' }, red[1], { x: 0, y: 0 },
    ]);
  });

  it('四点 B 截短后仅吸附新头，保留绝对坐标与浮点精度', () => {
    const points: PathPoint[] = [
      { x: 10, y: 20, type: 'B' }, { x: 50, y: 150 }, { x: 160, y: 40 }, { x: 220, y: 160 },
    ];
    const end = positionAt(computeSliderPath(points, { expectedDistance: 123.45 }), 1);
    const object = slider(points, 1000, 1, 123.45);
    const [entry] = buildReverseEntries([{ object, endTime: 1400 }]);
    expect(entry.after).toMatchObject(end);
    expect(entry.after.curvePoints).toEqual([{ ...end, type: 'B' }, points[2], points[1], { x: 10, y: 20 }]);
  });

  it('v14 Catmull 内部重复点不拆段，段末保留截短前的补偿长度', () => {
    const points: PathPoint[] = [{ x: 0, y: 0, type: 'C' }, line[1], line[1], corner[2]];
    const path = computeSliderPath(points, { expectedDistance: 80, formatVersion: 14 });
    expect(path.segmentEndDistances).toEqual([path.calculatedDistance]);
    expect(path.calculatedDistance).toBeGreaterThan(200);
    const object = slider(points, 1000, 1, 80);
    const [entry] = buildReverseEntries([{ object, endTime: 1200 }], 14);
    expect(entry.after.curvePoints).toEqual([
      { ...positionAt(path, 1), type: 'C' }, line[1], line[1], { x: 0, y: 0 },
    ]);
  });

  it('裁除 v14 Catmull 尾段后不把其优化补偿计入保留的折线', () => {
    const points = parseCurveString('L|50:0|C|100:0|200:0|200:0|200:100', 0, 0, true);
    const reversed = reverseSliderPoints(points, { formatVersion: 14, pixelLength: 80 });
    const after = computeSliderPath(reversed, { formatVersion: 14, expectedDistance: 80 });
    expect(after.path).toEqual([{ x: 80, y: 0 }, { x: 50, y: 0 }, { x: 0, y: 0 }]);
  });

  it.each([1e-8, 1e-7])('极短正长度 %s 的反转头点取可见终点', (pixelLength) => {
    const path = computeSliderPath(line, { expectedDistance: pixelLength });
    expect(positionAt(path, 1)).toEqual({ x: 0, y: 0 });
    expect(reverseSliderPoints(line, { pixelLength })).toEqual([line[0], { x: 0, y: 0 }]);
  });

  it('自动长度的重合两点反转保持不变', () => {
    const points = [line[0], { x: 0, y: 0 }];
    expect(reverseSliderPoints(points, { pixelLength: null })).toEqual(points);
  });

  it.each([null, 0])('零长度退化滑条保留坐标和共享边界类型，长度 %s', (pixelLength) => {
    const x = pixelLength === null ? 0 : 100;
    const points: PathPoint[] = [line[0], { x, y: 0, type: 'B' }, { x, y: x, type: 'P' }];
    expect(reverseSliderPoints(points, { pixelLength })).toEqual([
      { x, y: x, type: 'B' }, { x, y: 0, type: 'L' }, { x: 0, y: 0 },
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

describe('旋转（Ctrl+> / Ctrl+<）', () => {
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

  it('绕中心旋转正角为顺时针，180° 无变化物件不产生条目', () => {
    const entries = buildRotateAroundEntries([circle(320, 192, 1000)], TRANSFORM_CENTER, 90);
    expect(entries[0].after.x).toBeCloseTo(256, 6);
    expect(entries[0].after.y).toBeCloseTo(256, 6);
    const ccw = buildRotateAroundEntries([circle(320, 192, 1000)], TRANSFORM_CENTER, -90);
    expect(ccw[0].after.x).toBeCloseTo(256, 6);
    expect(ccw[0].after.y).toBeCloseTo(128, 6);
    expect(buildRotateAroundEntries([circle(256, 192, 1000)], TRANSFORM_CENTER, 180)).toEqual([]);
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
    expect(b.after.x).toBe(428);
    expect(b.after.curvePoints).toEqual([
      { x: 428, y: 128, type: 'L' },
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
    expect(beatmap.getObject(b.id)?.x).toBe(428);
    const reversed = structuredClone(beatmap.objects);
    command.undo(beatmap);
    expect(beatmap.objects).toEqual(original);
    command.do(beatmap);
    expect(beatmap.objects).toEqual(reversed);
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

describe('选区自由变换', () => {
  const pivot = { x: 10, y: 20 };
  const points: PathPoint[] = [{ ...pivot, type: 'L' }, { x: 40, y: 60 }];
  const spin = createSpinner({ time: 1200, endTime: 1600 });

  it('绕指定中心顺时针旋转滑条，跳过转盘、原点和无效角度', () => {
    const s = slider(points, 1000, 2, 75);
    const entries = buildRotateAroundEntries([s, spin, circle(10, 20, 900)], pivot, 90);
    expect(entries).toHaveLength(1);
    expect(entries[0].after).toMatchObject({ ...pivot, time: 1000, pixelLength: 75,
      curvePoints: [points[0], { x: -30, y: 50 }] });
    expect(buildRotateAroundEntries([s], pivot, NaN)).toEqual([]);
  });

  it.each([[2, 2, 150], [-2, 2, 150], [-2, -2, 150], [-2, 1, 75 * Math.hypot(60, 40) / 50]])(
    '缩放 %s × %s 保留长度比例与方向独立，支持撤销和重做', (sx, sy, length) => {
      const model = new EditorBeatmap(createEmptyBeatmapData());
      const s = slider(points, 1000, 2, 75);
      s.hitSound.clap = true;
      s.newCombo = true;
      model.addObject(s);
      const before = structuredClone(s);
      const entries = buildScaleXYEntries([s, spin], pivot, sx, sy, 14);
      expect(entries).toHaveLength(1);
      expect(entries[0].after.pixelLength).toBeCloseTo(length);
      const cmd = new TransformObjectsCommand('缩放', entries);
      cmd.do(model);
      expect(s).toMatchObject({ time: 1000, newCombo: true, hitSound: { clap: true }, spanCount: 2,
        curvePoints: [points[0], { x: 10 + 30 * sx, y: 20 + 40 * sy }] });
      cmd.undo(model);
      expect(s).toEqual(before);
      cmd.do(model);
      expect(s.pixelLength).toBeCloseTo(length);
    });

  it('截短的 L 型折线非等比缩放按可见路径段缩放，不误扩到隐藏段', () => {
    const trimmed = slider(
      [{ x: 100, y: 100, type: 'L' }, { x: 200, y: 100 }, { x: 200, y: 200 }],
      1000,
      1,
      100,
    );
    const [entry] = buildScaleXYEntries([trimmed], { x: 100, y: 100 }, 0.5, 1, 14);
    expect(entry.after.pixelLength).toBeCloseTo(50, 6);
  });

  it('自动长度保持 null，退化路径回退到正长度，无变化或非法比例不提交', () => {
    const s = slider(points, 1000);
    expect(buildScaleXYEntries([s], pivot, 2, -1)[0].after.pixelLength).toBeNull();
    const flat = slider([points[0], { ...pivot }], 1000, 1, 8);
    expect(buildScaleXYEntries([flat], pivot, -0.1, 0.05)[0].after.pixelLength).toBe(1);
    for (const [sx, sy] of [[1, 1], [NaN, 1], [1, Infinity], [0, 1], [1, -0.00001]]) {
      expect(buildScaleXYEntries([s], pivot, sx, sy)).toEqual([]);
    }
  });

  it.each([75, null])('缩放跨红线双程滑条时按最终尾时吸附，原长 %s', (pixelLength) => {
    const s = slider([{ x: 100, y: 100, type: 'L' }, { x: 175, y: 100 }], 1000, 2, pixelLength);
    const cp = new ControlPoints([500, -50, 300].map(beatLength => ({
      time: beatLength === 300 ? 1400 : 1000, beatLength, meter: 4, sampleSet: 'normal' as const,
      sampleIndex: 0, volume: 100, uninherited: beatLength > 0, effects: 0,
    })));
    const [entry] = buildScaleXYEntries([s], pivot, 2, 2, 14, (distance, time, spanCount) =>
      snapSliderLength(distance, time, cp, 1.4, 4, { minGridStep: true, spanCount }));
    expect(entry.after.pixelLength).toBeCloseTo(133);
    expect(s.time + entry.after.pixelLength! * s.spanCount / sliderVelocityAt(s.time, 1.4, cp)).toBeCloseTo(1475);
  });

  it('传入 snapSliderLength 时等比与非等比缩放及自动长度滑条均按各自时间吸附，圆圈时间不变', () => {
    const s1 = slider(points, 1000, 2, 75);
    const s2 = slider(points, 2000, 1, null);
    const c = circle(40, 60, 1500);
    const snap = vi.fn((distance: number, time: number) => (time === 1000 ? Math.floor(distance / 35) * 35 : 70));
    const uniform = buildScaleXYEntries([s1, s2, c], pivot, 2, 2, 14, snap);
    expect(snap).toHaveBeenCalledWith(150, 1000, 2);
    expect(snap).toHaveBeenCalledWith(100, 2000, 1);
    expect(uniform.find((e) => e.id === s1.id)?.after.pixelLength).toBe(140);
    expect(uniform.find((e) => e.id === s2.id)?.after.pixelLength).toBe(70);
    expect(uniform.find((e) => e.id === c.id)?.after.time).toBe(1500);

    snap.mockClear();
    const nonUniform = buildScaleXYEntries([s1], pivot, 2, 1, 14, snap);
    const expectedRaw = 75 * Math.hypot(60, 40) / 50;
    expect(snap).toHaveBeenCalledWith(expect.closeTo(expectedRaw, 6), 1000, 2);
    expect(nonUniform[0].after.pixelLength).toBe(105);

    snap.mockClear();
    expect(buildScaleXYEntries([s1, s2], pivot, 1, 1, 14, snap)).toEqual([]);
    const flipped = buildScaleXYEntries([s1, s2], pivot, -1, 1, 14, snap);
    expect(snap).not.toHaveBeenCalled();
    expect(flipped.find((e) => e.id === s1.id)?.after.pixelLength).toBe(75);
    expect(flipped.find((e) => e.id === s2.id)?.after.pixelLength).toBeNull();
    const horizontalAuto = slider([{ x: 100, y: 100, type: 'L' }, { x: 200, y: 100 }], 1000, 1, null);
    const verticalOnly = buildScaleXYEntries([horizontalAuto], { x: 100, y: 100 }, 1, 2, 14, snap);
    expect(snap).not.toHaveBeenCalled();
    expect(verticalOnly).toEqual([]);
  });

  it('多选非等比缩放时仅平移、自身长度未变的自动长度滑条保持 null 且不误截短', () => {
    const c = circle(100, 100, 900);
    const horizontalAuto = slider([{ x: 100, y: 150, type: 'L' }, { x: 200, y: 150 }], 1000, 1, null);
    const snap = vi.fn((distance: number) => Math.floor(distance / 35) * 35);
    const entries = buildScaleXYEntries([c, horizontalAuto], { x: 100, y: 100 }, 1, 2, 14, snap);
    expect(snap).not.toHaveBeenCalled();
    const sliderEntry = entries.find((e) => e.id === horizontalAuto.id);
    expect(sliderEntry).toBeDefined();
    expect(sliderEntry?.after.y).toBe(200);
    expect(sliderEntry?.after.pixelLength).toBeNull();
    expect(computeSliderPath(sliderEntry!.after.curvePoints!, { formatVersion: 14 }).distance).toBeCloseTo(100, 6);
  });

  it.each([99.9995, 100.0005])('显式近自然长度 %d 仅平移时不误吸附', (pixelLength) => {
    const c = circle(100, 50, 900);
    const horizontal = slider([{ x: 100, y: 100, type: 'L' }, { x: 200, y: 100 }], 1000, 1, pixelLength);
    const snap = vi.fn((distance: number) => Math.floor(distance / 35) * 35);
    const entries = buildScaleXYEntries([c, horizontal], { x: 100, y: 50 }, 1, 2, 14, snap);
    expect(snap).not.toHaveBeenCalled();
    const sliderEntry = entries.find((e) => e.id === horizontal.id);
    expect(sliderEntry?.after.y).toBe(150);
    expect(sliderEntry?.after.pixelLength).toBe(pixelLength);
  });

  it.each([2.1, 0.2])('P 型圆弧在非等比缩放 sx=%d 下自动长度与显式自然长度吸附结果一致', (sx) => {
    const arcPoints: PathPoint[] = [{ x: 100, y: 100, type: 'P' }, { x: 150, y: 150 }, { x: 200, y: 100 }];
    const naturalLen = computeSliderPath(arcPoints, { formatVersion: 14 }).calculatedDistance;
    const autoSlider = slider(arcPoints, 1000, 1, null);
    const explicitSlider = slider(arcPoints, 1000, 1, naturalLen);
    const snap = (distance: number) => Math.floor(distance / 35) * 35 || 35;
    const [autoEntry] = buildScaleXYEntries([autoSlider], { x: 100, y: 100 }, sx, 1, 14, snap);
    const [explicitEntry] = buildScaleXYEntries([explicitSlider], { x: 100, y: 100 }, sx, 1, 14, snap);
    expect(explicitEntry.after.pixelLength).toBeCloseTo(autoEntry.after.pixelLength!, 6);
    const autoDist = computeSliderPath(autoEntry.after.curvePoints!, {
      expectedDistance: autoEntry.after.pixelLength!, formatVersion: 14,
    }).distance;
    const explicitDist = computeSliderPath(explicitEntry.after.curvePoints!, {
      expectedDistance: explicitEntry.after.pixelLength!, formatVersion: 14,
    }).distance;
    expect(explicitDist).toBeCloseTo(autoDist, 6);
  });
});

describe('Ctrl 缩放与滑条时值', () => {
  const pivot = { x: 0, y: 100 };
  const straight = (time = 1000, length: number | null = 100) =>
    slider([{ x: 100, y: 100, type: 'L' }, { x: 200, y: 100 }], time, 1, length);
  const row = (time: number, beatLength: number) => ({
    time, beatLength, meter: 3, sampleSet: 'soft' as const, sampleIndex: 7, volume: 63,
    uninherited: beatLength > 0, effects: 9,
  });
  const scale = (objects: (Slider | ReturnType<typeof circle>)[], sx: number, sy = 1,
    controlPoints = new ControlPoints([row(0, 500)]), sliderMultiplier = 1, allObjects = objects) =>
    buildScaleXYPreserveDurationEntries(objects, pivot, sx, sy, {
      formatVersion: 14, controlPoints, sliderMultiplier, general: createEmptyBeatmapData().general, allObjects,
    });
  const duration = (s: Slider, cp: ControlPoints, multiplier = 1) =>
    computeSliderPath(s.curvePoints, { expectedDistance: s.pixelLength, formatVersion: 14 }).distance /
      sliderVelocityAt(s.time, multiplier, cp);
  const times = (result: ReturnType<typeof scale>) =>
    result.timingEdits.map(edit => edit.kind === 'add' ? edit.row.time : edit.after.time).sort((a, b) => a - b);

  it.each([0.37129, 1.51789, 2.43])('非整数倍率 %s 保持多段时值且长度跟随指针', sx => {
    const cp = new ControlPoints([row(0, 437.8321), row(900, -77.123456)]);
    const s = straight(1000.9);
    s.spanCount = 5;
    const result = scale([s], sx, 1, cp, 1.4);
    const after = cloneWithTransformState(s, result.entries[0].after);
    const changed = applyTimingEditsToControlPoints(cp, result.timingEdits);
    const span = duration(s, cp, 1.4);
    expect(after.pixelLength).toBeCloseTo(100 * sx, 4);
    expect(duration(after, changed, 1.4)).toBeCloseTo(span, 10);
    expect(duration(after, changed, 1.4) * 5).toBeCloseTo(span * 5, 9);
    const tail = Math.round(s.time + 5 * span);
    expect(times(result)).toEqual([1000, tail]);
    expect(changed.svAt(tail)).toBeCloseTo(cp.svAt(tail), 12);
    for (const time of [1000, tail]) {
      expect(changed.winnerRowAt(time)).toMatchObject({
        time, meter: 3, sampleSet: 'soft', sampleIndex: 7, volume: 63, effects: 1, uninherited: false,
      });
    }
    expect(cp.rows).toHaveLength(2);
  });

  it.each([[-20, 10], [-0.01, 0.1], [12, 10], [0.03, 0.1]])('单选与编组 %s 保留翻转、支点或编组头部', (sx, limit) => {
    const s = straight();
    const cp = new ControlPoints([row(0, 500)]);
    for (const group of [false, true]) {
      const result = scale(group ? [s, circle(10, 20, 1500)] : [s], sx, 1, cp);
      const after = cloneWithTransformState(s, result.entries[0].after);
      const next = applyTimingEditsToControlPoints(cp, result.timingEdits);
      expect(next.svAt(1000)).toBe(limit);
      expect(after.pixelLength).toBeCloseTo(100 * limit, 8);
      expect(after.x).toBeCloseTo(100 * (group ? sx : Math.sign(sx) * limit), 4);
      expect(after.curvePoints[0].x).toBe(after.x);
      expect(after.curvePoints[1].x - after.x).toBeCloseTo(Math.sign(sx) * 100 * limit, 4);
      expect(duration(after, next)).toBeCloseTo(duration(s, cp), 9);
      if (group) expect(result.entries[1].after.x).toBeCloseTo(10 * sx);
    }
  });

  it('截短折线只缩放可见段，自动长度转为显式长度，翻转及无效长度不写绿线', () => {
    const trimmed = straight();
    trimmed.curvePoints.push({ x: 200, y: 300 });
    expect(scale([trimmed], 0.5, 4).entries[0].after.pixelLength).toBeCloseTo(50);
    const auto = straight(1000, null);
    expect(scale([auto], 2).entries[0].after.pixelLength).toBeCloseTo(200);
    for (const s of [trimmed, auto]) {
      expect(scale([s], -1, 1).timingEdits).toEqual([]);
      expect(scale([s], 1, 3).timingEdits).toEqual([]);
    }
    for (const length of [0, 1e-7, NaN, Infinity]) {
      expect(scale([straight(1000, length)], 2, 2).timingEdits).toEqual([]);
    }
  });

  it('同刻仅更新最后一条绿线，保留字段、顺序和原数据；无 id 时也匹配最后一行', () => {
    const cp = new ControlPoints([row(1000, 500), row(1000, -100), row(1000, -100)]);
    const before = structuredClone(cp.rows);
    const result = scale([straight()], 2, 1, cp);
    expect(result.timingEdits[0]).toEqual({ kind: 'update', before: before[2], after: { ...before[2], beatLength: -50 } });
    const next = applyTimingEditsToControlPoints(cp, result.timingEdits);
    expect(next.rows.slice(0, 2)).toEqual(before.slice(0, 2));
    expect(next.rows[0]).not.toBe(cp.rows[0]);
    expect(next.svAt(1000)).toBe(2);
    const fallback = applyTimingEditsToControlPoints(cp, [{ kind: 'update', before: row(1000, -100), after: row(1000, -25) }]);
    expect(fallback.rows[2]).toEqual({ ...before[2], beatLength: -25 });
    expect(cp.rows).toEqual(before);
  });

  it('红线同刻新增绿线，连续缩放不叠加头尾行，到达边界后不重复编辑', () => {
    let cp = new ControlPoints([row(1000, 500)]);
    let s = straight();
    for (const factor of [2, 0.5, 10]) {
      const result = scale([s], factor, 1, cp);
      cp = applyTimingEditsToControlPoints(cp, result.timingEdits);
      s = cloneWithTransformState(s, result.entries[0].after);
      expect(cp.rows.map(r => r.time)).toEqual([1000, 1000, 1500]);
      expect(cp.rows[0].uninherited).toBe(true);
      expect(duration(s, cp)).toBeCloseTo(500, 9);
    }
    expect(scale([s], 2, 1, cp).timingEdits).toEqual([]);
  });

  it('同刻不同方向共用最后一个目标 SV 时，两条都保持时值', () => {
    const a = straight();
    const b = slider([{ x: 100, y: 100, type: 'L' }, { x: 100, y: 200 }], 1000, 2, 100);
    const cp = new ControlPoints([row(0, 500)]);
    const result = scale([a, b], 2, 3, cp);
    const next = applyTimingEditsToControlPoints(cp, result.timingEdits);
    expect(times(result)).toEqual([1000, 2000]);
    expect(next.svAt(1000)).toBeCloseTo(3);
    for (const [i, original] of [a, b].entries()) {
      const changed = cloneWithTransformState(original, result.entries[i].after);
      expect(duration(changed, next)).toBeCloseTo(duration(original, cp), 9);
      expect(computeSliderPath(changed.curvePoints).distance).toBeCloseTo(changed.pixelLength!, 4);
    }
  });

  it.each([[-10, 2], [-1000, 0.5]])('已到 SV 边界 %s 时继续向外拖动不创建空历史', (beat, factor) => {
    const cp = new ControlPoints([row(0, 500), row(1000, beat)]);
    const s = straight(1000, null);
    expect(scale([s], factor, 1, cp)).toEqual({ entries: [], timingEdits: [] });
    const flipped = scale([s], -factor, 1, cp);
    expect(flipped.timingEdits).toEqual([]);
    expect(flipped.entries[0].after).toMatchObject({ x: -100, pixelLength: null });
  });

  it('同头且沿未缩放轴的滑条仍跟随共享 SV 保持时值', () => {
    const a = straight();
    const b = slider([{ x: 0, y: 100, type: 'L' }, { x: 0, y: 200 }], 1000);
    const cp = new ControlPoints([row(0, 500)]);
    const result = scale([a, b], 2, 1, cp);
    expect(times(result)).toEqual([1000, 1500]);
    const changed = result.entries.find(entry => entry.id === b.id);
    expect(changed).toBeDefined();
    const next = applyTimingEditsToControlPoints(cp, result.timingEdits);
    expect(duration(cloneWithTransformState(b, changed!.after), next)).toBeCloseTo(500, 9);
  });

  it.each([0.01, 18])('非等比双轴翻转 %s 钳位时斜线无飞点且离轴支点固定', factor => {
    const s = slider([{ x: 30, y: 140, type: 'L' }, { x: 60, y: 180 }], 1000, 3, 50);
    const cp = new ControlPoints([row(0, 430)]);
    const result = scale([s], -factor, -factor * 2, cp, 1.4);
    const next = applyTimingEditsToControlPoints(cp, result.timingEdits);
    const after = cloneWithTransformState(s, result.entries[0].after);
    expect(after.x).toBeLessThan(0);
    expect(after.y).toBeLessThan(100);
    expect(after.curvePoints[1].x).toBeCloseTo(after.x * 2, 8);
    expect(after.curvePoints[1].y).toBeCloseTo(after.y * 2 - 100, 8);
    expect(computeSliderPath(after.curvePoints).distance).toBeCloseTo(factor > 1 ? 500 : 5, 6);
    expect(duration(after, next, 1.4)).toBeCloseTo(duration(s, cp, 1.4), 9);
  });

  it.each([1, 2])('纵向缩放 %s 且横向 SV 落在同一 float32 精度区间时不增加绿线', sy => {
    const cp = new ControlPoints([row(0, 500)]);
    const result = scale([straight()], 1.00000002, sy, cp);
    expect(result.timingEdits).toEqual([]);
    expect(result.entries[0].after.pixelLength).toBe(100);
  });

  it('多次改变非整数 SV 不改变尾时或积累绿线', () => {
    let cp = new ControlPoints([row(0, 463.350782), row(1000, -73.883)]);
    let s = straight(1000.75);
    const span = duration(s, cp, 1.4);
    for (let i = 0; i < 60; i++) {
      const result = scale([s], i % 2 === 0 ? 1.37 : 1 / 1.37, 1, cp, 1.4);
      cp = applyTimingEditsToControlPoints(cp, result.timingEdits);
      s = cloneWithTransformState(s, result.entries[0].after);
      expect(duration(s, cp, 1.4)).toBeCloseTo(span, 9);
      expect(cp.rows.map(r => r.time)).toEqual([0, 1000, Math.round(s.time + span)]);
    }
  });

  it('同刻头去重，相邻尾头共用一个时间点，尾线不覆盖下一个头', () => {
    const a = straight(), b = straight(1500);
    expect(times(scale([a, straight()], 2))).toEqual([1000, 1500]);
    expect(times(scale([b, a], 2))).toEqual([1000, 1500, 2000]);
    expect(times(scale([a, straight(1300)], 2))).toEqual([1000, 1300, 1800]);
    expect(times(scale([a, straight(1700)], 2))).toEqual([1000, 1700, 2200]);
    expect(times(scale([straight(1000, 0.01)], 2))).toEqual([1000]);
  });

  it.each([row(1250, 500), row(1500, -50), row(1500, 400)])('原有时间点 $time 阻止尾部补线', point => {
    expect(times(scale([straight()], 2, 1, new ControlPoints([row(0, 500), point])))).toEqual([1000]);
  });

  it('有后继时间点时提前保护交错滑条并保持尾后半开区间', () => {
    const a = straight();
    const cp = new ControlPoints([row(0, 500), row(1800, 400)]);
    for (const time of [1499, 1500, 1799, 1800]) {
      const result = scale([a], 2, 1, cp, 1, [a, circle(0, 0, 1600), straight(time)]);
      expect(times(result)).toEqual(time < 1800 ? [1000, Math.min(time, 1500)] : [1000]);
    }
  });

  it.each([
    [100, 270, 5, 4, 1, 10],
    [150, 412, 0.2, 0.5, 0.05, 0.1],
    [100, 270, 1, 4, 1, null],
  ] as const)('截短 P 弧初始 SV %s/%s/%s 非等比缩放不延长直线尾段', (height, length, sv, sx, sy, limit) => {
    const s = slider([{ x: 0, y: 0, type: 'P' }, { x: 50, y: height }, { x: 100, y: 0 }], 1000, 1, length);
    const cp = new ControlPoints([row(0, 500), row(900, -100 / sv)]);
    for (const group of [false, true]) {
      const result = scale(group ? [s, circle(300, 200, 2000)] : [s], sx, sy, cp, 1.4);
      const after = cloneWithTransformState(s, result.entries[0].after);
      const next = applyTimingEditsToControlPoints(cp, result.timingEdits);
      if (limit !== null) {
        expect(next.svAt(s.time)).toBe(limit);
        expect(after.pixelLength).toBeCloseTo(length * limit / sv, 8);
      } else {
        expect(next.svAt(s.time)).toBeGreaterThan(1);
        expect(next.svAt(s.time)).toBeLessThan(10);
      }
      if (group) expect(after.y).toBeCloseTo(pivot.y + (s.y - pivot.y) * sy, 8);
      expect(after.curvePoints[0]).toMatchObject({ x: after.x, y: after.y, type: 'P' });
      const natural = computeSliderPath(after.curvePoints, { formatVersion: 14 }).calculatedDistance;
      expect(natural).toBeCloseTo(after.pixelLength!, 6);
      expect(duration(after, next, 1.4)).toBeCloseTo(duration(s, cp, 1.4), 9);
    }
  });

  it.each([
    [1000.5, -100, 1000.75],
    [1000.5, 400, 1000.75],
    [1000.75, -50, 1000.75],
    [1000.8, -100, 1000],
  ])('小数时间点 %s / %s 仅在覆盖整毫秒头线时改用真实起点', (time, beat, head) => {
    const cp = new ControlPoints([row(0, 500), row(time, beat)]);
    const s = straight(1000.75);
    const result = scale([s], 2, 1, cp, 1.4);
    const changed = cloneWithTransformState(s, result.entries[0].after);
    const next = applyTimingEditsToControlPoints(cp, result.timingEdits);
    expect(times(result)[0]).toBe(head);
    expect(next.svAt(s.time)).toBeCloseTo(2 * cp.svAt(s.time), 10);
    expect(duration(changed, next, 1.4)).toBeCloseTo(duration(s, cp, 1.4), 9);
    if (time === s.time) expect(result.timingEdits[0].kind).toBe('update');
    else expect(next.getTimingPointById(cp.rows[1].id!)).toEqual(cp.rows[1]);
  });

  it.each([true, false])('交错滑条选中状态 %s 按最早未变速起点恢复，保留后续时值', selected => {
    const a = straight();
    const b = slider([{ x: 100, y: 100, type: 'L' }, { x: 100, y: 200 }], 1200, 1, 100);
    const c = straight(1250);
    for (const rows of [[], [row(1300, -50)], [row(1500, 400)]]) {
      const cp = new ControlPoints([row(0, 500), ...rows]);
      const result = scale(selected ? [a, b] : [a], 2, 1, cp, 1.4, [c, a, b]);
      const next = applyTimingEditsToControlPoints(cp, result.timingEdits);
      expect(times(result)).toEqual([1000, 1200]);
      for (const original of [a, b, c]) {
        const entry = result.entries.find(e => e.id === original.id);
        const changed = entry ? cloneWithTransformState(original, entry.after) : original;
        expect(duration(changed, next, 1.4)).toBeCloseTo(duration(original, cp, 1.4), 9);
      }
    }
  });

  it('同毫秒交错时仅为未获得头线保护的滑条精确恢复 SV', () => {
    const a = straight();
    const b = slider([{ x: 100, y: 100, type: 'L' }, { x: 100, y: 200 }], 1000.75, 1, 100);
    const cp = new ControlPoints([row(0, 500)]);
    for (const selected of [false, true]) {
      const result = scale(selected ? [a, b] : [a], 2, 1, cp, 1.4, [a, b]);
      const next = applyTimingEditsToControlPoints(cp, result.timingEdits);
      expect(times(result)).toEqual([1000, selected ? 1357 : 1000.75]);
      expect(next.svAt(a.time)).toBeCloseTo(2, 10);
      expect(next.svAt(b.time)).toBeCloseTo(selected ? 2 : 1, 10);
      const entry = result.entries.find(e => e.id === b.id);
      const changed = entry ? cloneWithTransformState(b, entry.after) : b;
      expect(duration(changed, next, 1.4)).toBeCloseTo(duration(b, cp, 1.4), 9);
    }
  });

  it('交错区间优先服从已有和计划中的时间点', () => {
    const a = straight(), b = straight(1200), c = straight(1300);
    for (const t of [1100, 1200]) {
      const cp = new ControlPoints([row(0, 500), row(t, -50)]);
      expect(times(scale([a], 2, 1, cp, 1.4, [a, b]))).toEqual([1000]);
    }
    const cp = new ControlPoints([row(0, 500)]);
    expect(times(scale([a, c], 2, 1, cp, 1.4, [c, b, a]))).toEqual([1000, 1200, 1300, 1657]);
    expect(times(scale([a, b], 2, 1, cp, 1.4, [c, b, a]))).toEqual([1000, 1200, 1300]);
  });

  it.each([
    [2, 1, 2],
    [2, 2, 2],
    [0.05, 0.05, 0.1],
    [-0.05, 1, 0.1],
    [15, 15, 10],
  ])('末点重合按实际距离缩放 %s × %s，目标 SV 为 %s', (sx, sy, sv) => {
    const s = straight(1000, 150);
    s.curvePoints.push({ x: 200, y: 100 });
    const cp = new ControlPoints([row(0, 500)]);
    expect(duration(s, cp, 1.4)).toBeCloseTo(100 / 0.28, 9);
    for (const grouped of [false, true]) {
      const result = scale(grouped ? [s, circle(300, 300, 1300)] : [s], sx, sy, cp, 1.4);
      const after = cloneWithTransformState(s, result.entries[0].after);
      const next = applyTimingEditsToControlPoints(cp, result.timingEdits);
      expect(next.svAt(s.time)).toBeCloseTo(sv, 10);
      expect(after.pixelLength).toBeCloseTo(100 * sv, 9);
      expect(after.curvePoints[1].x - after.x).toBeCloseTo(Math.sign(sx) * 100 * sv, 8);
      expect(duration(after, next, 1.4)).toBeCloseTo(duration(s, cp, 1.4), 9);
      expect(times(result)).toEqual([1000, 1357]);
    }
  });

  it('重合末点非整数缩放保留半毫秒尾时，普通延长滑条不移动末端控制点', () => {
    const cp = new ControlPoints([row(0, 430)]);
    for (const duplicate of [false, true]) {
      const s = slider([{ x: 100, y: 100, type: 'L' }, { x: 205, y: 100 }], 1000, 1, 150);
      if (duplicate) s.curvePoints.push({ x: 205, y: 100 });
      const result = scale([s], 1.5, 1, cp, 1.4);
      const next = applyTimingEditsToControlPoints(cp, result.timingEdits);
      const after = cloneWithTransformState(s, result.entries[0].after);
      const endTime = s.time + duration(after, next, 1.4);
      if (duplicate) {
        expect(Math.round(endTime)).toBe(1323);
        expect(endTime).toBeCloseTo(1322.5, 9);
        expect(after.curvePoints[1]).toEqual(after.curvePoints[2]);
        expect(after.curvePoints[1].x - after.x).toBeCloseTo(after.pixelLength!, 9);
      } else {
        expect(after.curvePoints[1].x - after.x).toBeCloseTo(157.5, 9);
        expect(after.pixelLength).toBeGreaterThan(157.5);
      }
      expect(endTime).toBeCloseTo(s.time + duration(s, cp, 1.4), 9);
    }
  });

  it.each([400, 430])('下限 0.1x 用调整后拍长比计算精确长度，红线 %s', red => {
    const cp = new ControlPoints([row(0, red)]);
    expect(scale([straight()], 0.05, 1, cp, 1.4).entries[0].after.pixelLength).toBe(10);
  });

  it('同批新增后按 id 更新绿线，不改写原行和输入对象', () => {
    const cp = new ControlPoints([row(0, 500), row(1000, -100)]);
    const added = { ...row(1000, -100), id: 'new-green' };
    const updated = { ...added, beatLength: -25 };
    const next = applyTimingEditsToControlPoints(cp, [
      { kind: 'add', row: added },
      { kind: 'update', before: added, after: updated },
    ]);
    expect(next.getTimingPointById(added.id)).toEqual(updated);
    expect(next.svAt(1000)).toBe(4);
    expect(next.rows.slice(0, 2)).toEqual(cp.rows);
    expect(cp.svAt(1000)).toBe(1);
    expect(added.beatLength).toBe(-100);
  });
});
