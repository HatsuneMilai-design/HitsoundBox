// Playfield 双渲染模式（gameplay/editor，2026-10-05 规格；2026-10-06 两模式动画统一 v2）测试：
// 1. editorAlphaAt：t < time 走 gameplay 同款 fadeIn 斜坡（可见起点 = time − preempt）；
//    t ≥ endTime 立即渐隐——alpha = clamp01(1 − (t−endTime)/preempt)，无保持平台。
// 2. alphaAt 回归：gameplay 淡入/淡出曲线不变。
// 3. drawDerivedObject 模式分支：editor 远距不画、到达前 approach 与 gameplay 同式、
//    击打区间内画滚动球（两模式统一 editor 款：0.9R 实心纯白——2026-10-08 扁平皮肤，深色轨道上的白旋钮；位置按时间推进）；
//    gameplay 行为不变（approach/ball 仍在、远距不画）。
// 4. drawPlayfieldDecorations（记录式 fake ctx）：两模式统一 editor 装饰（2026-10-06 起）——
//    选中蓝虚线环 #4da3ff r×1.2 dash[6,4] + hover 白环 r×1.15
//    （呼吸金环 rgba(255,220,80) 已删除；gameplay 旧白色选中圈 r+5 已移除；
//    滑条控制点红点 r=4 #ff5f5f 已删除）。
// 5. derivedState.visibleAt 模式分支：editor = time−preempt 起 + endTime 后 preempt 窗剔除
//    （倒序），gameplay 维持 preempt 窗。
// 6. 官方默认 combo 四色（lazer 默认皮肤）；TOOL_RAIL_MODE_TOGGLE 数据模型（默认 editor）。

import { describe, expect, it } from 'vitest';
import { renderedCircleRadius } from '@/editor/playfield/circleSize';
import { DEFAULT_COMBO_COLOURS } from '@/editor/beatmap/combo';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import {
  alphaAt,
  drawDerivedObject,
  drawPlayfieldDecorations,
  drawSliderNodeFocusHighlight,
  editorAlphaAt,
  type DrawParams,
  type RenderMode,
} from '@/editor/playfield/objectRenderer';
import { type SliderBodyCache } from '@/editor/playfield/sliderBody';
import { TOOL_RAIL_MODE_TOGGLE } from '@/editor/toolbarLayout';

// ---------------------------------------------------------------------------
// 记录式 fake ctx（fill/stroke 时快照样式与 globalAlpha；setLineDash 记录）
// ---------------------------------------------------------------------------

interface DrawCall {
  m: string;
  args: number[];
  globalAlpha?: number;
  fillStyle?: string;
  strokeStyle?: string;
  lineWidth?: number;
}

function makeRecordingCtx() {
  const calls: DrawCall[] = [];
  const ctx = {
    calls,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: '',
    lineJoin: '',
    font: '',
    textAlign: '',
    textBaseline: '',
    beginPath: () => calls.push({ m: 'beginPath', args: [] }),
    closePath: () => calls.push({ m: 'closePath', args: [] }),
    arc: (...args: number[]) => calls.push({ m: 'arc', args }),
    fill: () => calls.push({ m: 'fill', args: [], globalAlpha: ctx.globalAlpha, fillStyle: ctx.fillStyle }),
    stroke: () =>
      calls.push({ m: 'stroke', args: [], globalAlpha: ctx.globalAlpha, strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth }),
    fillText: (...args: number[]) => calls.push({ m: 'fillText', args }),
    drawImage: (...args: number[]) => calls.push({ m: 'drawImage', args }),
    moveTo: (...args: number[]) => calls.push({ m: 'moveTo', args }),
    lineTo: (...args: number[]) => calls.push({ m: 'lineTo', args }),
    rect: (...args: number[]) => calls.push({ m: 'rect', args }),
    clip: (...args: string[]) => calls.push({ m: 'clip', args: args as unknown as number[] }),
    save: () => calls.push({ m: 'save', args: [] }),
    restore: () => calls.push({ m: 'restore', args: [] }),
    translate: (...args: number[]) => calls.push({ m: 'translate', args }),
    rotate: (...args: number[]) => calls.push({ m: 'rotate', args }),
    scale: (...args: number[]) => calls.push({ m: 'scale', args }),
    setLineDash: (...args: number[][]) => calls.push({ m: 'setLineDash', args: args[0] as unknown as number[] }),
  };
  return ctx;
}

type Rec = ReturnType<typeof makeRecordingCtx>;

const arcs = (rec: Rec) => rec.calls.filter((c) => c.m === 'arc').map((c) => ({ x: c.args[0], y: c.args[1], r: c.args[2] }));
const strokes = (rec: Rec) => rec.calls.filter((c) => c.m === 'stroke');
const fills = (rec: Rec) => rec.calls.filter((c) => c.m === 'fill');

// ---------------------------------------------------------------------------
// 谱面 fixture
// ---------------------------------------------------------------------------

function redLine(partial: Partial<TimingPointRow> = {}): TimingPointRow {
  return {
    time: 0,
    beatLength: 500,
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 100,
    uninherited: true,
    effects: 0,
    ...partial,
  };
}

/** 单圈（100,100 @5000）+ 折返滑条（(100,100)→(300,100) @5000，2 span）。 */
function makeDerived() {
  const data = createEmptyBeatmapData();
  data.difficulty = { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 };
  data.timingPoints = [redLine({ time: 0 })];
  const circle = createCircle({ id: 'c1', x: 100, y: 100, time: 5000 });
  const slider = createSlider({
    id: 's1',
    x: 100,
    y: 100,
    time: 5000,
    spanCount: 2,
    curvePoints: [
      { x: 100, y: 100, type: 'L' },
      { x: 300, y: 100 },
    ],
    pixelLength: 200,
  });
  data.hitObjects.push(circle, slider);
  const bm = new EditorBeatmap(data);
  const derived = new EditorDerivedState(bm);
  return { bm, derived, dCircle: derived.objects[0], dSlider: derived.objects[1] };
}

const fakeBodyCache = {
  get: () => ({ canvas: {} as HTMLCanvasElement, minX: 0, minY: 0, width: 10, height: 10 }),
  invalidate: () => {},
} as unknown as SliderBodyCache;

function makeParams(rec: Rec, derived: EditorDerivedState, time: number, mode: RenderMode): DrawParams {
  return {
    ctx: rec as unknown as CanvasRenderingContext2D,
    time,
    mode,
    preempt: derived.preempt,
    fadeIn: derived.fadeIn,
    radius: derived.circleRadius,
    scale: derived.circleScale,
    bodyCache: fakeBodyCache,
    comboColourOf: () => [255, 192, 192],
    comboNumberOf: () => 1,
  };
}

const noSel = { isSelected: () => false };

// ---------------------------------------------------------------------------
// 1. editorAlphaAt 分段
// ---------------------------------------------------------------------------

describe('editorAlphaAt：到达前 = gameplay 淡入斜坡；t ≥ endTime 起 700ms 渐隐（preempt=1200，fadeIn=400）', () => {
  const W = 1200;
  const F = 400;

  it('t < time：fadeIn 斜坡（可见起点 = time − preempt，与 gameplay 同式）', () => {
    expect(editorAlphaAt(3799, 5000, 5000, W, F)).toBe(0); // 出现前
    expect(editorAlphaAt(3800, 5000, 5000, W, F)).toBe(0); // 可见起点
    expect(editorAlphaAt(4000, 5000, 5000, W, F)).toBeCloseTo(0.5, 10); // 淡入半程
    expect(editorAlphaAt(4200, 5000, 5000, W, F)).toBe(1); // 淡入完成
    expect(editorAlphaAt(4999, 5000, 5000, W, F)).toBe(1);
  });

  it('t ≥ endTime 起 700ms 渐隐：alpha = clamp01(1 − (t−endTime)/700)（EDITOR_FADE_MS）', () => {
    expect(editorAlphaAt(5000, 5000, 5000, W, F)).toBe(1); // 到达帧 = 1（渐隐起点）
    expect(editorAlphaAt(5001, 5000, 5000, W, F)).toBeCloseTo(1 - 1 / 700, 10); // 次毫秒即降
    expect(editorAlphaAt(5175, 5000, 5000, W, F)).toBeCloseTo(0.75, 10); // dd=175
  });

  it('渐隐中点 dd = 350 → 0.5；dd = 700 → 0', () => {
    expect(editorAlphaAt(5350, 5000, 5000, W, F)).toBeCloseTo(0.5, 10);
    expect(editorAlphaAt(5699, 5000, 5000, W, F)).toBeCloseTo(1 / 700, 10);
    expect(editorAlphaAt(5700, 5000, 5000, W, F)).toBe(0);
    expect(editorAlphaAt(99999, 5000, 5000, W, F)).toBe(0);
  });

  it('滑条：击打区间 [time, endTime) 内保持 1，endTime 起 700ms 渐隐', () => {
    // time=5000, endTime=6000
    expect(editorAlphaAt(5500, 5000, 6000, W, F)).toBe(1); // 区间内
    expect(editorAlphaAt(5999, 5000, 6000, W, F)).toBe(1);
    expect(editorAlphaAt(6000, 5000, 6000, W, F)).toBe(1); // 渐隐起点
    expect(editorAlphaAt(6350, 5000, 6000, W, F)).toBeCloseTo(0.5, 10); // dd=350
    expect(editorAlphaAt(6700, 5000, 6000, W, F)).toBe(0); // dd=700
    expect(editorAlphaAt(7300, 5000, 6000, W, F)).toBe(0);
    // 到达前：fadeIn 斜坡（不变）
    expect(editorAlphaAt(4000, 5000, 6000, W, F)).toBeCloseTo(0.5, 10);
  });
});

// ---------------------------------------------------------------------------
// 3. gameplay alphaAt 回归（不变）
// ---------------------------------------------------------------------------

describe('alphaAt：gameplay 淡入/淡出回归（不变）', () => {
  const W = 1200;
  const F = 800;

  it('preempt 前 → 0；fadeIn 内线性淡入；击打后 700ms 淡出', () => {
    expect(alphaAt(3799, 5000, 5000, W, F)).toBe(0); // 出现前
    expect(alphaAt(4200, 5000, 5000, W, F)).toBeCloseTo(0.5, 10); // 淡入半程
    expect(alphaAt(5000, 5000, 5000, W, F)).toBe(1);
    expect(alphaAt(5350, 5000, 5000, W, F)).toBeCloseTo(0.5, 10); // 淡出半程
    expect(alphaAt(5700, 5000, 5000, W, F)).toBe(0); // 淡出结束
  });
});

// ---------------------------------------------------------------------------
// 4. drawDerivedObject 模式分支
// ---------------------------------------------------------------------------

describe('drawDerivedObject：editor 模式', () => {
  it('远距物件不画（alpha → 0 提前返回），gameplay 同刻亦不画', () => {
    const { derived, dCircle } = makeDerived();
    const recE = makeRecordingCtx();
    drawDerivedObject(makeParams(recE, derived, 50000, 'editor'), dCircle);
    expect(fills(recE)).toHaveLength(0);
    expect(strokes(recE)).toHaveLength(0);

    const recG = makeRecordingCtx();
    drawDerivedObject(makeParams(recG, derived, 50000, 'gameplay'), dCircle);
    expect(fills(recG)).toHaveLength(0);
    expect(strokes(recG)).toHaveLength(0);
  });

  it('editor 模式到达后物件 700ms 渐隐（dd=350 → 0.5）', () => {
    const { derived, dCircle } = makeDerived();
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 5350, 'editor'), dCircle); // dd=350 → 渐隐中点
    expect(fills(rec).length).toBeGreaterThan(0);
    expect(fills(rec)[0].globalAlpha).toBeCloseTo(0.5, 10);
  });

  it('editor 模式 preempt 窗内画 approach circle（与 gameplay 同式 4R→1R）', () => {
    const { derived, dCircle } = makeDerived();
    const radius = derived.circleRadius;
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 4000, 'editor'), dCircle);
    // sinceAppear=200 → r = R·(1+3·(1−200/1200)) = 3.5R（两模式统一缩圈）。
    expect(arcs(rec).some((a) => Math.abs(a.r - renderedCircleRadius(radius) * 3.5) < 1e-6)).toBe(true);
  });

  it('editor 模式保留0.9R白球，并在其外绘制lazer跟随圈', () => {
    const { derived, dSlider } = makeDerived();
    const radius = derived.circleRadius;
    const mid = (dSlider.object.time + dSlider.endTime) / 2;
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, mid, 'editor'), dSlider);
    expect(fills(rec).some((f) => f.fillStyle === '#ffffff')).toBe(true); // 球（实心纯白）
    expect(arcs(rec).some((a) => Math.abs(a.r - radius * 0.9) < 1e-6)).toBe(true); // 球径 = body 半径 0.9R
    expect(arcs(rec).some((a) => a.r > radius * 2)).toBe(true); // Argon 跟随圈
    expect(strokes(rec).some((s) => s.strokeStyle === 'rgba(11,11,17,0.85)')).toBe(false); // 无描边
  });
});

describe('drawDerivedObject：editor 模式 slider ball 滚动（2026-10-06 规格）', () => {
  /** ball（editor 球 r=0.9R）弧心。 */
  function ballPos(rec: Rec, radius: number): { x: number; y: number } {
    const a = arcs(rec).find((ar) => Math.abs(ar.r - radius * 0.9) < 1e-6);
    expect(a).toBeDefined();
    return { x: a!.x, y: a!.y };
  }

  it('球位置按时间推进：首 span 前进（x 增大），折返后次 span 回程（x 减小）', () => {
    const { derived, dSlider } = makeDerived();
    const radius = derived.circleRadius;
    // spanDuration = 200/0.28 ≈ 714.29ms；time=5000，首 span [time, time+spanDuration)，次 span 折返。
    const t0 = dSlider.object.time;
    const span = dSlider.spanDuration;
    const at = (t: number) => {
      const rec = makeRecordingCtx();
      drawDerivedObject(makeParams(rec, derived, t, 'editor'), dSlider);
      return ballPos(rec, radius);
    };
    const p0 = at(t0); // span 起点
    const p1 = at(t0 + span / 2); // 首 span 中段
    const p2 = at(t0 + span); // 折返点（路径末端）
    const p3 = at(t0 + span * 1.5); // 次 span 中段（回程）
    expect(p0.x).toBeCloseTo(100, 6);
    expect(p1.x).toBeCloseTo(200, 6);
    expect(p1.x).toBeGreaterThan(p0.x);
    expect(p2.x).toBeCloseTo(300, 6);
    expect(p3.x).toBeCloseTo(200, 6);
    expect(p3.x).toBeLessThan(p2.x);
    // follow circle 为 gameplay 专有（editor 不画，见 gameplay 回归节）。
  });

  it('endTime 后球立即消失（物件仍在 700 渐隐）', () => {
    const { derived, dSlider } = makeDerived();
    const radius = derived.circleRadius;
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, dSlider.endTime + 1, 'editor'), dSlider);
    expect(arcs(rec).some((a) => Math.abs(a.r - radius * 0.9) < 1e-6 && a.r < radius)).toBe(false);
    expect(fills(rec).some((f) => f.fillStyle === '#ffffff')).toBe(false);
    // 物件本体仍在（endTime 起 700 渐隐，alpha ≈ 1）。
    expect(fills(rec).length).toBeGreaterThan(0);
  });
});

describe('drawDerivedObject：gameplay 模式回归（现状不变）', () => {
  it('preempt 窗内画 approach circle（r = R·(1+3p)）', () => {
    const { derived, dCircle } = makeDerived();
    const radius = derived.circleRadius;
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 4000, 'gameplay'), dCircle);
    // p = (5000−4000)/1200 = 0.833… → r = R·(1+3·0.833) = 3.5R
    expect(arcs(rec).some((a) => Math.abs(a.r - renderedCircleRadius(radius) * 3.5) < 1e-6)).toBe(true);
  });

  it('gameplay 模式同样保留白球并绘制lazer跟随圈', () => {
    const { derived, dSlider } = makeDerived();
    const radius = derived.circleRadius;
    const mid = (dSlider.object.time + dSlider.endTime) / 2;
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, mid, 'gameplay'), dSlider);
    expect(arcs(rec).some((a) => Math.abs(a.r - radius * 0.9) < 1e-6)).toBe(true); // 球 = body 半径 0.9R
    expect(fills(rec).some((f) => f.fillStyle === '#ffffff')).toBe(true); // 实心纯白
    expect(arcs(rec).some((a) => a.r > radius * 2)).toBe(true); // Argon 跟随圈
    expect(arcs(rec).some((a) => Math.abs(a.r - radius * 0.5) < 1e-6)).toBe(false); // 旧 0.5R 球不再
    expect(strokes(rec).some((s) => s.strokeStyle === 'rgba(11,11,17,0.85)')).toBe(false); // 无深描边
  });

  it('mode 缺省 = gameplay（旧调用点行为不变）', () => {
    const { derived, dCircle } = makeDerived();
    const rec = makeRecordingCtx();
    const p = makeParams(rec, derived, 4000, 'gameplay');
    delete (p as { mode?: RenderMode }).mode;
    drawDerivedObject(p, dCircle);
    expect(arcs(rec).some((a) => Math.abs(a.r - renderedCircleRadius(derived.circleRadius) * 3.5) < 1e-6)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 5. drawPlayfieldDecorations：两模式统一 editor 装饰（2026-10-06 起）
// ---------------------------------------------------------------------------

describe('drawPlayfieldDecorations：editor 模式装饰', () => {
  it('选中物件：蓝色虚线环 #4da3ff、r×1.2、dash [6,4]、线宽 2（且无白色选中圈）', () => {
    const { derived, dCircle } = makeDerived();
    const radius = derived.circleRadius;
    const rec = makeRecordingCtx();
    drawPlayfieldDecorations(makeParams(rec, derived, 50000, 'editor'), [dCircle], {
      isSelected: () => true,
    });

    const dashCalls = rec.calls.filter((c) => c.m === 'setLineDash');
    expect(dashCalls.some((c) => c.args[0] === 6 && c.args[1] === 4)).toBe(true);
    expect(dashCalls.some((c) => c.args.length === 0)).toBe(true); // 用完复位
    expect(strokes(rec).some((s) => s.strokeStyle === '#4da3ff' && s.lineWidth === 2)).toBe(true);
    // editor 模式去堆叠（2026-10-07）：位置 = 原始坐标（fixture 中 c1 虽被同刻滑条压一层，编辑器不再错位）。
    expect(arcs(rec).some((a) => Math.abs(a.r - radius * 1.2) < 1e-6 && Math.abs(a.x - 100) < 1e-6)).toBe(true);
    // 白色选中圈（r+5, rgba(255,255,255,0.95)）不出现。
    expect(strokes(rec).some((s) => s.strokeStyle === 'rgba(255,255,255,0.95)')).toBe(false);
  });

  it('选中滑条（t=4999，无节点过点）：头/折返/尾 3 个节点各一个蓝虚线环', () => {
    const { derived, dSlider } = makeDerived();
    const radius = derived.circleRadius;
    const rec = makeRecordingCtx();
    drawPlayfieldDecorations(makeParams(rec, derived, 4999, 'editor'), [dSlider], {
      isSelected: () => true,
    });

    // 3 个节点（头(100,100)/折返(300,100)/尾(100,100)）各一个蓝虚线环。
    const rings = arcs(rec).filter((a) => Math.abs(a.r - radius * 1.2) < 1e-6);
    expect(rings).toHaveLength(3);
    expect(rings.filter((a) => Math.abs(a.x - 100) < 1e-6)).toHaveLength(2);
    expect(rings.filter((a) => Math.abs(a.x - 300) < 1e-6)).toHaveLength(1);
    expect(strokes(rec).some((s) => s.strokeStyle === '#4da3ff' && s.lineWidth === 2)).toBe(true);
  });

  it('选中滑条：已过节奏点的节点保留环（2026-10-07 v2 用户定——3 环全显）', () => {
    const { derived, dSlider } = makeDerived();
    const radius = derived.circleRadius;
    const rec = makeRecordingCtx();
    // t = 头点后 1ms：头已过——环仍保留（命中层让位与显示解耦，见 sliderParts）。
    drawPlayfieldDecorations(makeParams(rec, derived, 5001, 'editor'), [dSlider], {
      isSelected: () => true,
    });
    const rings = arcs(rec).filter((a) => Math.abs(a.r - radius * 1.2) < 1e-6);
    expect(rings).toHaveLength(3);
    expect(rings.filter((a) => Math.abs(a.x - 100) < 1e-6)).toHaveLength(2); // 头+尾（同位）
    expect(rings.some((a) => Math.abs(a.x - 300) < 1e-6)).toBe(true); // 折返
  });

  it('聚焦节点让位：focusedNode 的节点不画蓝虚线（由红环接管），其余节点照画', () => {
    const { derived, dSlider } = makeDerived();
    const radius = derived.circleRadius;
    const rec = makeRecordingCtx();
    drawPlayfieldDecorations(makeParams(rec, derived, 4999, 'editor'), [dSlider], {
      isSelected: () => true,
      focusedNode: { objectId: dSlider.object.id, nodeIndices: [1] },
    });
    const rings = arcs(rec).filter((a) => Math.abs(a.r - radius * 1.2) < 1e-6);
    expect(rings).toHaveLength(2); // 头 + 尾（折返聚焦让位）
    expect(rings.every((a) => Math.abs(a.x - 300) > 1e-6)).toBe(true);
  });

  it('hover 白环已删除（2026-10-07）：未选中物件 hover 也无任何装饰调用', () => {
    const { derived, dCircle } = makeDerived();
    const rec = makeRecordingCtx();
    drawPlayfieldDecorations(makeParams(rec, derived, 50000, 'editor'), [dCircle], {
      isSelected: () => false,
    });
    expect(rec.calls).toHaveLength(0);
  });

  it('呼吸金环已删除：active 时刻（未选中）无任何装饰调用', () => {
    const { derived, dCircle } = makeDerived();
    // 物件 @5000，t=5000 = 原 active 窗正中——旧版此时画 rgba(255,220,80) 呼吸环。
    const rec = makeRecordingCtx();
    drawPlayfieldDecorations(makeParams(rec, derived, 5000, 'editor'), [dCircle], noSel);
    expect(rec.calls).toHaveLength(0);
  });

  it('未选中：无任何绘制调用', () => {
    const { derived, dCircle } = makeDerived();
    const rec = makeRecordingCtx();
    drawPlayfieldDecorations(makeParams(rec, derived, 50000, 'editor'), [dCircle], noSel);
    expect(rec.calls).toHaveLength(0);
  });
});

describe('drawPlayfieldDecorations：gameplay 模式（与 editor 统一装饰）', () => {
  it('选中物件：circle 1 环 + 滑条 3 节点环（蓝虚线 r×1.2 dash [6,4]）；不画控制点红点/旧白圈', () => {
    const { derived, dCircle, dSlider } = makeDerived();
    const radius = derived.circleRadius;
    const rec = makeRecordingCtx();
    drawPlayfieldDecorations(makeParams(rec, derived, 5000, 'gameplay'), [dCircle, dSlider], {
      isSelected: () => true,
    });
    expect(rec.calls.some((c) => c.m === 'setLineDash' && c.args[0] === 6 && c.args[1] === 4)).toBe(true);
    expect(strokes(rec).some((s) => s.strokeStyle === '#4da3ff' && s.lineWidth === 2)).toBe(true);
    // circle 1 环 + slider 3 节点环（t=5000 无节点过点）= 4 个 r×1.2 环。
    expect(arcs(rec).filter((a) => Math.abs(a.r - radius * 1.2) < 1e-6)).toHaveLength(4);
    // 控制点红点不再出现（2026-10-06 起节点显示已删除）。
    expect(fills(rec).some((f) => f.fillStyle === '#ff5f5f')).toBe(false);
    // 旧 gameplay 白色选中圈（r+5, rgba(255,255,255,0.95)）不再出现。
    expect(strokes(rec).some((s) => s.strokeStyle === 'rgba(255,255,255,0.95)')).toBe(false);
    expect(arcs(rec).some((a) => Math.abs(a.r - (radius + 5)) < 1e-6)).toBe(false);
  });

  it('未选中：无任何绘制调用', () => {
    const { derived, dCircle } = makeDerived();
    const rec = makeRecordingCtx();
    drawPlayfieldDecorations(makeParams(rec, derived, 5000, 'gameplay'), [dCircle], noSel);
    expect(rec.calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 5b. 滑条身 rim 直接变色（2026-10-07 重设计：裁切覆盖高亮带已删——
// 整选 = 蓝 rim / 身子聚焦 = 红 rim，经 bodyRimStyleOf + bodyCache rim 变体）
// ---------------------------------------------------------------------------

describe('滑条身 rim 变色（bodyRimStyleOf → bodyCache rim 变体）', () => {
  /** 记录 bodyCache.get 参数的伪缓存（返回 null = 无 sprite，只验传参）。 */
  function recordingCache() {
    const calls: unknown[][] = [];
    const cache = {
      get: (...args: unknown[]) => {
        calls.push(args);
        return null;
      },
      invalidate: () => {},
    } as unknown as SliderBodyCache;
    return { calls, cache };
  }

  it('bodyRimStyleOf 提供 rim 色 → bodyCache.get 第 5 参数透传（整选蓝 rim）', () => {
    const { derived, dSlider } = makeDerived();
    const rec = makeRecordingCtx();
    const { calls, cache } = recordingCache();
    const params = {
      ...makeParams(rec, derived, 4999, 'editor'),
      bodyCache: cache,
      bodyRimStyleOf: () => 'rgba(77,163,255,0.95)',
    };
    drawDerivedObject(params, dSlider);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe(dSlider.object.id);
    expect(calls[0][4]).toBe('rgba(77,163,255,0.95)');
  });

  it('无 bodyRimStyleOf → 第 5 参数为 undefined（默认白 rim，旧行为不变）', () => {
    const { derived, dSlider } = makeDerived();
    const rec = makeRecordingCtx();
    const { calls, cache } = recordingCache();
    const params = { ...makeParams(rec, derived, 4999, 'editor'), bodyCache: cache };
    drawDerivedObject(params, dSlider);
    expect(calls).toHaveLength(1);
    expect(calls[0][4]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 5c. drawSliderNodeFocusHighlight：节点红色聚焦环（2026-10-07 粉→红；过点不画）
// ---------------------------------------------------------------------------

describe('drawSliderNodeFocusHighlight：节点红色聚焦环', () => {
  it('指定节点画红环 rgba(255,68,68,0.95)、r+8、线宽 max(2,R×0.1)，位置 = 节点原始坐标（editor 去堆叠）', () => {
    const { derived, dSlider } = makeDerived();
    const radius = derived.circleRadius;
    const rec = makeRecordingCtx();
    drawSliderNodeFocusHighlight(makeParams(rec, derived, 5000, 'editor'), dSlider, 1); // 折返节点 (300,100)

    const stroke = strokes(rec)[0];
    expect(stroke).toBeDefined();
    expect(stroke.strokeStyle).toBe('rgba(255,68,68,0.95)');
    expect(stroke.lineWidth).toBeCloseTo(Math.max(2, radius * 0.1), 6);
    const ring = arcs(rec).find((a) => Math.abs(a.r - (radius + 8)) < 1e-6);
    expect(ring).toBeDefined();
    expect(Math.abs(ring!.x - 300)).toBeLessThan(1e-6);
    expect(Math.abs(ring!.y - 100)).toBeLessThan(1e-6);
  });

  it('已过该节点节奏点 → 红环保留显示（2026-10-07 v2 用户定）', () => {
    const { derived, dSlider } = makeDerived();
    const radius = derived.circleRadius;
    const rec = makeRecordingCtx();
    // t = 折返点后 1ms：节点 1（折返）已过——红环仍画（显示与命中解耦）。
    drawSliderNodeFocusHighlight(makeParams(rec, derived, 5000 + dSlider.spanDuration + 1, 'editor'), dSlider, 1);
    const ring = arcs(rec).find((a) => Math.abs(a.r - (radius + 8)) < 1e-6);
    expect(ring).toBeDefined();
    expect(strokes(rec).some((s) => s.strokeStyle === 'rgba(255,68,68,0.95)')).toBe(true);
  });

  it('越界节点下标：无任何绘制调用', () => {
    const { derived, dSlider } = makeDerived();
    const rec = makeRecordingCtx();
    drawSliderNodeFocusHighlight(makeParams(rec, derived, 5000, 'editor'), dSlider, 99);
    expect(rec.calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 5d. 物件完全消失后的选中高亮常驻（2026-10-07 用户定，v2 修正）：
// 节点选中/聚焦环在物件完全消失（出可见窗）后长时间保留，直到点空白取消或改选；
// **身 rim 高亮（整选蓝/身子聚焦红）跟随 body 一起消失，不画任何残留轮廓**——
// 音效操作作用于「最后选中」不受可见性影响。
// ---------------------------------------------------------------------------

describe('drawPlayfieldDecorations：物件完全消失后的高亮常驻', () => {
  /** 返回可用 sprite 的记录式缓存（记录 get 传参）。 */
  function recordingSpriteCache() {
    const calls: unknown[][] = [];
    const sprite = { canvas: {} as HTMLCanvasElement, minX: 0, minY: 0, width: 10, height: 10 };
    const cache = {
      get: (...args: unknown[]) => {
        calls.push(args);
        return sprite;
      },
      invalidate: () => {},
    } as unknown as SliderBodyCache;
    return { calls, cache };
  }

  it('选中滑条完全消失（t > endTime+700）后：3 节点蓝虚线环仍画；身 rim 高亮随身子消失（不查缓存、不贴图）', () => {
    const { derived, dSlider } = makeDerived();
    const radius = derived.circleRadius;
    const rec = makeRecordingCtx();
    const { calls, cache } = recordingSpriteCache();
    // dSlider endTime ≈ 6428.57，t=7200 已出可见窗（endTime+700 ≈ 7128.57）。
    const params = {
      ...makeParams(rec, derived, 7200, 'editor'),
      bodyCache: cache,
      bodyRimStyleOf: () => 'rgba(77,163,255,0.95)',
    };
    drawPlayfieldDecorations(params, [dSlider], { isSelected: () => true });

    const rings = arcs(rec).filter((a) => Math.abs(a.r - radius * 1.2) < 1e-6);
    expect(rings).toHaveLength(3); // 头/折返/尾全显
    expect(calls).toHaveLength(0); // 身 rim 高亮随 body 消失：无 rim-only 残留
    expect(rec.calls.some((c) => c.m === 'drawImage')).toBe(false);
  });

  it('gameplay 模式同样：节点环保留、身高亮随身子消失（t > endTime+700）', () => {
    const { derived, dSlider } = makeDerived();
    const radius = derived.circleRadius;
    const rec = makeRecordingCtx();
    const { calls, cache } = recordingSpriteCache();
    const params = {
      ...makeParams(rec, derived, 7200, 'gameplay'),
      bodyCache: cache,
      bodyRimStyleOf: () => 'rgba(255,68,68,0.95)', // 身子聚焦红
    };
    drawPlayfieldDecorations(params, [dSlider], { isSelected: () => true });
    expect(arcs(rec).filter((a) => Math.abs(a.r - radius * 1.2) < 1e-6)).toHaveLength(3);
    expect(calls).toHaveLength(0);
    expect(rec.calls.some((c) => c.m === 'drawImage')).toBe(false);
  });

  it('物件存活中（body 可见）：装饰层不碰 body（rim 变色由物件本体负责）', () => {
    const { derived, dSlider } = makeDerived();
    const rec = makeRecordingCtx();
    const { calls, cache } = recordingSpriteCache();
    drawPlayfieldDecorations({ ...makeParams(rec, derived, 5100, 'editor'), bodyCache: cache }, [dSlider], {
      isSelected: () => true,
    });
    expect(calls).toHaveLength(0);
    expect(rec.calls.some((c) => c.m === 'drawImage')).toBe(false);
  });

  it('物件尚未到达（t < time−preempt）：节点环照画、不查缓存不贴图', () => {
    const { derived, dSlider } = makeDerived();
    const radius = derived.circleRadius;
    const rec = makeRecordingCtx();
    const { calls, cache } = recordingSpriteCache();
    drawPlayfieldDecorations({ ...makeParams(rec, derived, 0, 'editor'), bodyCache: cache }, [dSlider], {
      isSelected: () => true,
    });
    expect(arcs(rec).filter((a) => Math.abs(a.r - radius * 1.2) < 1e-6)).toHaveLength(3);
    expect(calls).toHaveLength(0);
    expect(rec.calls.some((c) => c.m === 'drawImage')).toBe(false);
  });

  it('circle 完全消失后：蓝虚线环保留（非滑条不查缓存）', () => {
    const { derived, dCircle } = makeDerived();
    const radius = derived.circleRadius;
    const rec = makeRecordingCtx();
    const { calls, cache } = recordingSpriteCache();
    drawPlayfieldDecorations({ ...makeParams(rec, derived, 6000, 'editor'), bodyCache: cache }, [dCircle], {
      isSelected: () => true,
    });
    expect(arcs(rec).some((a) => Math.abs(a.r - radius * 1.2) < 1e-6 && Math.abs(a.x - 100) < 1e-6)).toBe(true);
    expect(calls).toHaveLength(0);
    expect(rec.calls.some((c) => c.m === 'drawImage')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 6. visibleAt 模式分支
// ---------------------------------------------------------------------------

describe('EditorDerivedState.visibleAt：模式分支', () => {
  it('editor = time−preempt 起 + endTime 后 700 窗（倒序）；gameplay = preempt 窗（不变）', () => {
    const { derived } = makeDerived(); // 物件 @5000，preempt=1200 → editor 起点 3800
    expect(derived.visibleAt(0, 'gameplay')).toHaveLength(0);
    expect(derived.visibleAt(3799, 'editor')).toHaveLength(0); // 可见起点之前 → 剔除
    const near = derived.visibleAt(3800, 'editor'); // 可见起点 → 全入窗
    expect(near).toHaveLength(2);
    // 返回顺序为时间倒序（早物件后画 = 早物件压晚物件，osu! 哲学）。
    expect(near[0].object.time).toBeGreaterThanOrEqual(near[1].object.time);
    // 到达后窗口统一 endTime+700（EDITOR_FADE_MS；尾圈 700ms 渐隐为最晚组件）：
    // t=5700 → circle dd=700 恰在窗内（alpha 已 0，剔除靠 >）；t=5701 → circle 出窗、滑条仍在。
    expect(derived.visibleAt(5700, 'editor')).toHaveLength(2);
    expect(derived.visibleAt(5701, 'editor')).toHaveLength(1);
    expect(derived.visibleAt(7128, 'editor')).toHaveLength(1); // 滑条 dd≈699.4 仍入窗
    expect(derived.visibleAt(7129, 'editor')).toHaveLength(0); // 滑条出窗
    expect(derived.visibleAt(0)).toHaveLength(0); // 缺省 = gameplay
  });
});

// ---------------------------------------------------------------------------
// 7. 官方默认四色 + 工具栏数据模型
// ---------------------------------------------------------------------------

describe('默认 combo 四色（2026-10-08 扁平皮肤：站点色系；谱面自带 [Colours] 不用于显示）', () => {
  it('DEFAULT_COMBO_COLOURS = 粉 #ff66ab / 翡翠 #34d399 / 紫 #a78bfa / 琥珀 #ffc44d（避开选中蓝 #4da3ff）', () => {
    expect(DEFAULT_COMBO_COLOURS).toEqual([
      [255, 102, 171],
      [52, 211, 153],
      [167, 139, 250],
      [255, 196, 77],
    ]);
  });
});

describe('TOOL_RAIL_MODE_TOGGLE：渲染模式切换数据模型', () => {
  it('id/双语标签/默认 editor 常显', () => {
    expect(TOOL_RAIL_MODE_TOGGLE.id).toBe('view.render-mode');
    expect(TOOL_RAIL_MODE_TOGGLE.labels.gameplay).toBe('游玩');
    expect(TOOL_RAIL_MODE_TOGGLE.labels.editor).toBe('编辑');
    expect(TOOL_RAIL_MODE_TOGGLE.defaultMode).toBe('editor');
  });
});
