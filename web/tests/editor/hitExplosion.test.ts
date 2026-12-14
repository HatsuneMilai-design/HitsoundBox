// gameplay 命中爆炸（2026-10-06 规格 v5：两层小炸 + 数字渐隐，无独立爆炸件）测试：
// 爆炸窗（240ms）内 hitcircle 与 hitcircleoverlay **一起爆炸消失**：
// 两层同步放大（scale = 1 + 0.4×easeOutQuad(p)，同一缩放，终值 1.4R = CS 物件大小 ×1.4，
// 缓动由快到慢）+ 同步渐隐（alpha = 1−p），白边随色层一起炸开；
// **combo 数字不放大，仅 alpha = 1−p 渐隐**。
// **无独立爆炸件**：白色闪光核心、combo 色薄外环、大爆炸球（0.8R→2R）、黑球均不存在。
// 1. 命中帧（p=0）：两层 r=R α=1 照画 + 数字在；approach 环无；无任何爆炸件。
// 2. 两层小炸时间轴：p=0.25 → 1.175R·α0.75、p=0.5 → 1.3R·α0.5（色层弧、
//    白环弧与线宽同缩放同 alpha；2026-10-06 起白环外圈黑阴影边已移除）；
//    数字 font/位置不变仅渐隐；HIT_FADE 后零绘制。
// 3. editor 模式零改动（白化+700 渐隐语义不变；无爆炸）。
// 4. approach circle 命中帧即消失（gameplay；不变）。
// 5. slider 节点独立：头@time、折返@各自节点时间、尾@endTime 各自起爆（节点圈同构无球版）。
// 2026-10-08 扁平皮肤（playfield/objectSkin.ts）：色层 = 深核心、overlay 环 = combo 色（爆炸窗内线宽同步放大）、
// approach = combo 色细环（按线宽区分）；「无 combo 薄外环」= 除这两种外不再有 combo 色描边。

import { describe, expect, it } from 'vitest';
import { renderedCircleRadius } from '@/editor/playfield/circleSize';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState, type DerivedObject } from '@/editor/playfield/derivedState';
import { stackOffset } from '@/editor/core/stacking';
import {
  drawDerivedObject,
  HIT_FADE,
  type DrawParams,
  type RenderMode,
} from '@/editor/playfield/objectRenderer';
import { circleSkin, rgbCss, SKIN_APPROACH_WIDTH, SKIN_RING_WIDTH } from '@/editor/playfield/objectSkin';
import type { SliderBodyCache } from '@/editor/playfield/sliderBody';

// ---------------------------------------------------------------------------
// 记录式 fake ctx（与 renderMode.test.ts 同款：fill/stroke 时快照样式与 globalAlpha）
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
// 谱面 fixture（同 renderMode.test.ts：单圈 + 折返滑条 @5000，AR/CS 5 → preempt 1200）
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

const COMBO_RGB: [number, number, number] = [255, 192, 192];
/** 色层（深核心）。 */
const COMBO = rgbCss(circleSkin(COMBO_RGB, false).core);
/** editor 过点色层（浅核心）。 */
const WHITE_LAYER = rgbCss(circleSkin(COMBO_RGB, true).core);
const DARK = 'rgb(20,20,24)';
const WHITE = '#ffffff';
const RING = rgbCss(COMBO_RGB);
const PASSED_RING = rgbCss(circleSkin(COMBO_RGB, true).ring);
/** fixture 圆圈半径（CS5）下的环 / approach 线宽。 */
const R0 = makeDerived().derived.circleRadius;
const RING_LW = Math.max(1.5, R0 * SKIN_RING_WIDTH);
const APPROACH_LW = Math.max(1.5, R0 * SKIN_APPROACH_WIDTH);
/** overlay 环（combo 色 / 过点白；爆炸窗内线宽 = 环宽 × 缩放 ≥ 环宽）。 */
const isOverlay = (s: DrawCall) => (s.strokeStyle === RING || s.strokeStyle === PASSED_RING) && (s.lineWidth ?? 0) >= RING_LW - 1e-9;
/** approach 环（combo 色细环）。 */
const isApproach = (s: DrawCall) => s.strokeStyle === RING && Math.abs((s.lineWidth ?? 0) - APPROACH_LW) < 1e-9;
/** 环 / approach 之外的 combo 色描边（= 已移除的 combo 薄外环）。 */
const isExtraComboStroke = (s: DrawCall) => s.strokeStyle === RING && !isOverlay(s) && !isApproach(s);

/** 物件 stackOffset（fake ctx 不应用变换：弧坐标为局部值，偏移由 translate 调用携带）。 */
function offsetOf(d: DerivedObject, derived: EditorDerivedState): number {
  return stackOffset(d.stackHeight, derived.circleScale);
}

/** 断言存在携带 stackOffset 的 translate（drawDerivedObject 的物件级平移）。 */
function expectOffsetTranslate(rec: Rec, off: number): void {
  expect(
    rec.calls.some((ca) => ca.m === 'translate' && Math.abs(ca.args[0] - off) < 1e-6 && Math.abs(ca.args[1] - off) < 1e-6),
  ).toBe(true);
}

/** 找 fill 对应的弧：fill 调用前最近的 arc。 */
function arcOfFill(rec: Rec, fill: DrawCall): { x: number; y: number; r: number } {
  const idx = rec.calls.indexOf(fill);
  for (let i = idx - 1; i >= 0; i--) {
    if (rec.calls[i].m === 'arc') {
      const a = rec.calls[i].args;
      return { x: a[0], y: a[1], r: a[2] };
    }
  }
  throw new Error('fill without preceding arc');
}

function radiusOfFill(rec: Rec, fill: DrawCall): number {
  return arcOfFill(rec, fill).r;
}

/** 大爆炸球（0.8R→2R、α=0.9×(1−p) 线性）检测：存在该 alpha 特征的 COMBO fill 即 true。 */
function hasBigBall(rec: Rec, p: number): boolean {
  return fills(rec).some((f) => f.fillStyle === COMBO && Math.abs(f.globalAlpha! - 0.9 * (1 - p)) < 1e-6);
}

const easeOutQuad = (p: number) => 1 - (1 - p) * (1 - p);

// ---------------------------------------------------------------------------
// 0. 常量
// ---------------------------------------------------------------------------

describe('HIT_FADE 常量', () => {
  it('= 240ms', () => {
    expect(HIT_FADE).toBe(240);
  });
});

// ---------------------------------------------------------------------------
// 1. 命中帧本体消失 + combo 色爆炸球出现（circle）
// ---------------------------------------------------------------------------

describe('命中帧（t = time，gameplay，circle）：两层 α=1 仍在（不瞬消）+ combo 色爆炸在上', () => {
  const { derived, dCircle } = makeDerived();
  const R = renderedCircleRadius(derived.circleRadius);
  const off = offsetOf(dCircle, derived);
  const rec = makeRecordingCtx();
  drawDerivedObject(makeParams(rec, derived, 5000, 'gameplay'), dCircle);

  it('本体两层照画：r=R combo fill α=1、fillText 在、白 overlay 环 α=1；仅 approach 环消失', () => {
    expect(fills(rec).some((f) => f.fillStyle === COMBO && Math.abs(radiusOfFill(rec, f) - R) < 1e-6 && Math.abs(f.globalAlpha! - 1) < 1e-6)).toBe(true);
    expect(rec.calls.some((ca) => ca.m === 'fillText')).toBe(true);
    expect(strokes(rec).some((s) => isOverlay(s) && Math.abs(s.globalAlpha! - 1) < 1e-6)).toBe(true);
    expect(strokes(rec).some((s) => isApproach(s))).toBe(false);
  });

  it('大爆炸球整体移除：无 0.8R→2R combo 球', () => {
    expect(hasBigBall(rec, 0)).toBe(false);
    expectOffsetTranslate(rec, off);
  });

  it('回归：黑球 rgb(20,20,24) 不再出现', () => {
    expect(rec.calls.some((c) => c.fillStyle === DARK)).toBe(false);
  });

  it('无独立爆炸件：无白色闪光核心（#ffffff fill）、无 combo 色薄外环（combo stroke）', () => {
    expect(fills(rec).some((f) => f.fillStyle === WHITE)).toBe(false);
    expect(strokes(rec).some(isExtraComboStroke)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 2. 命中前对照（t = time−1）
// ---------------------------------------------------------------------------

describe('命中前（t = time−1，gameplay，circle）：本体 + approach 仍在，无爆炸', () => {
  it('本体/数字/overlay/approach 全在；无爆炸球', () => {
    const { derived, dCircle } = makeDerived();
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 4999, 'gameplay'), dCircle);
    expect(fills(rec).some((f) => f.fillStyle === COMBO)).toBe(true);
    expect(rec.calls.some((ca) => ca.m === 'fillText')).toBe(true);
    expect(strokes(rec).some((s) => isOverlay(s))).toBe(true);
    expect(strokes(rec).some((s) => isApproach(s))).toBe(true);
    expect(hasBigBall(rec, 0)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 4. 白色闪光核心：α 快速衰减，前 40% 后消失
// ---------------------------------------------------------------------------

describe('白色闪光核心 / combo 薄外环：已移除', () => {
  it('t=5048（p=0.2）与 t=5060（p=0.25）：无 #ffffff 白闪 fill、无 combo 色薄外环 stroke', () => {
    const { derived, dCircle } = makeDerived();
    for (const t of [5048, 5060]) {
      const rec = makeRecordingCtx();
      drawDerivedObject(makeParams(rec, derived, t, 'gameplay'), dCircle);
      expect(fills(rec).some((f) => f.fillStyle === WHITE)).toBe(false);
      expect(strokes(rec).some(isExtraComboStroke)).toBe(false);
    }
  });

  it('t=5096（p=0.4）：无白闪；两层缩放渐隐仍在；无大球', () => {
    const { derived, dCircle } = makeDerived();
    const R = renderedCircleRadius(derived.circleRadius);
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 5096, 'gameplay'), dCircle);
    expect(fills(rec).some((f) => f.fillStyle === WHITE)).toBe(false);
    expect(hasBigBall(rec, 0.4)).toBe(false);
    // 两层仍在（p=0.4 → 1+0.4×easeOutQuad(0.4) = 1.256R、α=0.6）。
    expect(fills(rec).some((f) => f.fillStyle === COMBO && Math.abs(radiusOfFill(rec, f) - R * 1.256) < 1e-6 && Math.abs(f.globalAlpha! - 0.6) < 1e-6)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 5b. 两层小炸（放大 scale = 1+0.4×easeOutQuad(p)（终值 1.4R = CS 物件大小 ×1.4、由快到慢）
//     + 渐隐 alpha = 1−p；数字只渐隐；无独立爆炸件）
// ---------------------------------------------------------------------------

describe('两层小炸（放大+渐隐同参；数字纯渐隐；无独立爆炸件）', () => {
  it('t=time+120（p=0.5）：色层弧 r=1.3R、白环弧/线宽同缩放、无黑阴影弧，alpha 同 = 0.5', () => {
    const { derived, dCircle } = makeDerived();
    const R = renderedCircleRadius(derived.circleRadius);
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 5120, 'gameplay'), dCircle);
    const S = 1.3; // 1 + 0.4×easeOutQuad(0.5) = 1+0.4×0.75

    // 色层：r = 1.3R，α = 0.5。
    expect(fills(rec).some((f) => f.fillStyle === COMBO && Math.abs(radiusOfFill(rec, f) - R * S) < 1e-6 && Math.abs(f.globalAlpha! - 0.5) < 1e-6)).toBe(true);
    // 白环 overlay：弧 r = (R − lw/2)×S，线宽 = lw×S，α = 0.5（与色层同参）。
    const lw0 = Math.max(1.5, derived.circleRadius * SKIN_RING_WIDTH);
    const overlay = strokes(rec).find((s) => isOverlay(s));
    expect(overlay).toBeDefined();
    expect(overlay!.lineWidth).toBeCloseTo(lw0 * S, 6);
    expect(arcOfFill(rec, overlay!).r).toBeCloseTo((R - lw0 / 2) * S, 6);
    expect(overlay!.globalAlpha).toBeCloseTo(0.5, 10);
    // 黑阴影边已移除：无任何 rgba(0,0,0,…) 描边。
    expect(strokes(rec).some((s) => /^rgba\(0,0,0,/.test(s.strokeStyle!))).toBe(false);
  });

  it('t=time+60（p=0.25）：两层 r=1.175R、α=0.75；t=time+239 仍微亮（α>0）', () => {
    const { derived, dCircle } = makeDerived();
    const R = renderedCircleRadius(derived.circleRadius);
    const recA = makeRecordingCtx();
    drawDerivedObject(makeParams(recA, derived, 5060, 'gameplay'), dCircle);
    // p=0.25 → easeOutQuad=0.4375 → scale=1.175
    expect(fills(recA).some((f) => f.fillStyle === COMBO && Math.abs(radiusOfFill(recA, f) - R * 1.175) < 1e-6 && Math.abs(f.globalAlpha! - 0.75) < 1e-6)).toBe(true);
    const recB = makeRecordingCtx();
    drawDerivedObject(makeParams(recB, derived, 5000 + HIT_FADE - 1, 'gameplay'), dCircle);
    const body = fills(recB).filter((f) => f.fillStyle === COMBO && Math.abs(radiusOfFill(recB, f) - R * (1 + 0.4 * easeOutQuad((HIT_FADE - 1) / HIT_FADE))) < 1e-4);
    expect(body).toHaveLength(1);
    expect(body[0].globalAlpha).toBeGreaterThan(0);
  });

  it('数字不放大：font 字号与绘制位置不变（仅 alpha 渐隐，65ms 独立时长）', () => {
    const { derived, dCircle } = makeDerived();
    const R = derived.circleRadius;
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 5032, 'gameplay'), dCircle); // dt=32（65ms 数字渐隐窗内）
    // font 使用基准半径（未缩放）。
    expect(rec.font).toBe(`bold ${Math.round(R * 0.7)}px "Trebuchet MS", "Segoe UI", sans-serif`);
    const ft = rec.calls.find((c) => c.m === 'fillText');
    expect(ft).toBeDefined();
    expect(ft!.args[1]).toBeCloseTo(100, 6); // x 原位
    expect(ft!.args[2]).toBeCloseTo(100 + R * 0.04, 6); // y 原位（基准半径偏移）
  });

  it('无独立爆炸件：p=0.25/p=0.5 帧均无白闪、无 combo 环、无大球', () => {
    const { derived, dCircle } = makeDerived();
    for (const [t, p] of [
      [5060, 0.25],
      [5120, 0.5],
    ] as const) {
      const rec = makeRecordingCtx();
      drawDerivedObject(makeParams(rec, derived, t, 'gameplay'), dCircle);
      expect(fills(rec).some((f) => f.fillStyle === WHITE)).toBe(false);
      expect(strokes(rec).some(isExtraComboStroke)).toBe(false);
      expect(hasBigBall(rec, p)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// 6. HIT_FADE 后零绘制
// ---------------------------------------------------------------------------

describe('HIT_FADE(240ms) 边界', () => {
  it('t = time+239 仍播（两层 α>0）；t = time+240 起零绘制（arc/fill/stroke/fillText 全无）', () => {
    const { derived, dCircle } = makeDerived();
    const recIn = makeRecordingCtx();
    drawDerivedObject(makeParams(recIn, derived, 5000 + HIT_FADE - 1, 'gameplay'), dCircle);
    expect(hasBigBall(recIn, (HIT_FADE - 1) / HIT_FADE)).toBe(false);
    expect(fills(recIn).some((f) => f.fillStyle === COMBO && f.globalAlpha! > 0)).toBe(true);

    const recOut = makeRecordingCtx();
    drawDerivedObject(makeParams(recOut, derived, 5000 + HIT_FADE, 'gameplay'), dCircle);
    expect(arcs(recOut)).toHaveLength(0);
    expect(fills(recOut)).toHaveLength(0);
    expect(strokes(recOut)).toHaveLength(0);
    expect(recOut.calls.some((c) => c.m === 'fillText')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 7. editor 模式到达后（2026-10-06 规格）：色层纯白、无爆炸、approach 环回弹
// ---------------------------------------------------------------------------

describe('editor 模式到达后（命中帧与命中后）', () => {
  it.each([5000, 5060, 5120])('t=%i：纯白色层 + 数字/overlay 照画，无爆炸三件，approach 环回弹在', (t) => {
    const { derived, dCircle } = makeDerived();
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, t, 'editor'), dCircle);
    expect(fills(rec).some((f) => f.fillStyle === WHITE_LAYER)).toBe(true); // 色层纯白
    expect(fills(rec).some((f) => f.fillStyle === COMBO)).toBe(false); // combo 色层不再
    expect(rec.calls.some((ca) => ca.m === 'fillText')).toBe(true);
    expect(strokes(rec).some((s) => isOverlay(s))).toBe(true);
    // 无爆炸：无白闪核心、无 combo 环、无黑球。
    expect(fills(rec).some((f) => f.fillStyle === WHITE)).toBe(false);
    expect(strokes(rec).some(isExtraComboStroke)).toBe(false);
    expect(rec.calls.some((c) => c.fillStyle === DARK)).toBe(false);
    // approach 环回弹（editor 到达后仍在）。
    expect(strokes(rec).some((s) => isApproach(s))).toBe(true);
  });
});

describe('editor 模式去堆叠（2026-10-07 用户定）：物件级平移 = (0,0)，gameplay 维持 ppy 堆叠', () => {
  it('editor：translate 携带 (0,0)（fixture 的 c1 有 stackHeight，不再错位）', () => {
    const { derived, dCircle } = makeDerived();
    expect(dCircle.stackHeight).not.toBe(0); // fixture 前提：该物件确有堆叠层
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 4999, 'editor'), dCircle);
    expectOffsetTranslate(rec, 0);
  });

  it('gameplay：translate 仍携带 ppy stackOffset（对照组）', () => {
    const { derived, dCircle } = makeDerived();
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 4999, 'gameplay'), dCircle);
    expectOffsetTranslate(rec, offsetOf(dCircle, derived));
  });
});

// ---------------------------------------------------------------------------
// 8. approach circle 命中帧即消失（gameplay）
// ---------------------------------------------------------------------------

describe('approach circle：命中帧即消失（gameplay，无 50ms 尾淡）', () => {
  it('t = time 与 t = time+25 均无 approach（rgba(255,255,255,0.9) stroke）', () => {
    const { derived, dCircle } = makeDerived();
    for (const t of [5000, 5025]) {
      const rec = makeRecordingCtx();
      drawDerivedObject(makeParams(rec, derived, t, 'gameplay'), dCircle);
      expect(strokes(rec).some((s) => isApproach(s))).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// 9. slider：头/折返/尾节点各自起爆（两层小炸 + 数字渐隐，无独立爆炸件）
// ---------------------------------------------------------------------------

describe('slider 节点独立爆炸（gameplay：头/折返/尾各自起爆，无独立爆炸件）', () => {
  it('t = time：头起爆（两层 r=R α=1 + 数字在）；无白闪无 combo 环无大球；尾/折返 combo 未动', () => {
    const { derived, dSlider } = makeDerived();
    const R = renderedCircleRadius(derived.circleRadius);
    const off = offsetOf(dSlider, derived);
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 5000, 'gameplay'), dSlider);

    expect(hasBigBall(rec, 0)).toBe(false);
    expectOffsetTranslate(rec, off);
    expect(rec.calls.some((c) => c.fillStyle === DARK)).toBe(false); // 黑球不再

    // 头圈两层不瞬消：r=R combo fill α=1、数字在；无白闪无 combo 环。
    expect(fills(rec).some((f) => f.fillStyle === COMBO && Math.abs(radiusOfFill(rec, f) - R) < 1e-6 && Math.abs(f.globalAlpha! - 1) < 1e-6)).toBe(true);
    expect(rec.calls.some((ca) => ca.m === 'fillText')).toBe(true);
    expect(fills(rec).some((f) => f.fillStyle === WHITE && Math.abs(radiusOfFill(rec, f) - R * 0.35) < 1e-4)).toBe(false);
    expect(strokes(rec).some(isExtraComboStroke)).toBe(false);
    // 尾/折返圈 combo α=1 未动。
    expect(fills(rec).filter((f) => f.fillStyle === COMBO && Math.abs(radiusOfFill(rec, f) - R) < 1e-6)).toHaveLength(3);
  });

  it('t = time−1：头圈本体（数字）仍在、无爆炸件无大球', () => {
    const { derived, dSlider } = makeDerived();
    const R = derived.circleRadius;
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 4999, 'gameplay'), dSlider);
    expect(rec.calls.some((ca) => ca.m === 'fillText')).toBe(true);
    expect(hasBigBall(rec, 0)).toBe(false);
    expect(fills(rec).some((f) => f.fillStyle === WHITE && Math.abs(radiusOfFill(rec, f) - R * 0.35) < 1e-4)).toBe(false);
  });

  it('折返节点时间到：折返圈自己起爆（两层在）；无白闪无 combo 环无大球；头圈已消失', () => {
    const { derived, dSlider } = makeDerived();
    const R = renderedCircleRadius(derived.circleRadius);
    const repeat = dSlider.events!.find((e) => e.type === 'repeat')!;
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, repeat.time, 'gameplay'), dSlider);
    expect(fills(rec).some((f) => f.fillStyle === COMBO && Math.abs(radiusOfFill(rec, f) - R) < 1e-6)).toBe(true);
    expect(fills(rec).some((f) => f.fillStyle === WHITE && Math.abs(radiusOfFill(rec, f) - R * 0.35) < 1e-4)).toBe(false);
    expect(strokes(rec).some(isExtraComboStroke)).toBe(false);
    expect(hasBigBall(rec, 0)).toBe(false);
  });

  it('折返爆炸窗内（t=repeat+120，p=0.5）：折返圈两层同步缩放渐隐（r=1.3R、α=0.5 同参）；无大球', () => {
    const { derived, dSlider } = makeDerived();
    const R = renderedCircleRadius(derived.circleRadius);
    const repeat = dSlider.events!.find((e) => e.type === 'repeat')!;
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, repeat.time + HIT_FADE / 2, 'gameplay'), dSlider);
    const S = 1.3;
    // 折返圈色层 r=1.3R、α=0.5 at (300,100)。
    expect(fills(rec).some((f) => {
      if (f.fillStyle !== COMBO) return false;
      const a = arcOfFill(rec, f);
      return Math.abs(a.x - 300) < 1e-6 && Math.abs(a.y - 100) < 1e-6 && Math.abs(a.r - R * S) < 1e-6 && Math.abs(f.globalAlpha! - 0.5) < 1e-6;
    })).toBe(true);
    // 白环同缩放同 alpha（折返点在 (300,100)，两段滑条尾圈在起点 (100,100)）。
    const lw0 = Math.max(1.5, derived.circleRadius * SKIN_RING_WIDTH);
    const overlays = strokes(rec).filter((s) => {
      if (!isOverlay(s)) return false;
      const a = arcOfFill(rec, s);
      return Math.abs(a.x - 300) < 1e-6 && Math.abs(a.y - 100) < 1e-6;
    });
    expect(overlays.some((s) => Math.abs(s.lineWidth! - lw0 * S) < 1e-6 && Math.abs(arcOfFill(rec, s).r - (R - lw0 / 2) * S) < 1e-6 && Math.abs(s.globalAlpha! - 0.5) < 1e-6)).toBe(true);
    expect(hasBigBall(rec, 0.5)).toBe(false);
  });

  it('尾节点时间到：尾圈自己起爆（两层在）；body 不受影响；无白闪无 combo 环无大球', () => {
    const { derived, dSlider } = makeDerived();
    const R = renderedCircleRadius(derived.circleRadius);
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, dSlider.endTime, 'gameplay'), dSlider);
    // 两段滑条尾圈回到起点 (100,100)，与球的最终落点及尾节点位置一致。
    expect(fills(rec).some((f) => {
      const a = arcOfFill(rec, f);
      return f.fillStyle === COMBO && Math.abs(a.x - 100) < 1e-6 && Math.abs(a.y - 100) < 1e-6 && Math.abs(a.r - R) < 1e-6;
    })).toBe(true);
    expect(fills(rec).some((f) => f.fillStyle === WHITE && Math.abs(radiusOfFill(rec, f) - R * 0.35) < 1e-4)).toBe(false);
    expect(strokes(rec).some(isExtraComboStroke)).toBe(false);
    expect(rec.calls.some((c) => c.m === 'drawImage')).toBe(true);
    expect(hasBigBall(rec, 0)).toBe(false);
  });

  it('editor 模式 t = time：头圈白化、尾/折返仍 combo（节点独立计时）、无爆炸件', () => {
    const { derived, dSlider } = makeDerived();
    const R = derived.circleRadius;
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 5000, 'editor'), dSlider);
    expect(fills(rec).filter((f) => f.fillStyle === WHITE_LAYER)).toHaveLength(1); // 仅头
    expect(fills(rec).filter((f) => f.fillStyle === COMBO)).toHaveLength(2); // 尾 + 折返
    expect(rec.calls.some((ca) => ca.m === 'fillText')).toBe(true); // 头圈数字随白化渐隐（头 = 普通圆圈物件）
    expect(hasBigBall(rec, 0)).toBe(false);
    expect(fills(rec).some((f) => f.fillStyle === WHITE && Math.abs(radiusOfFill(rec, f) - R * 0.35) < 1e-4)).toBe(false);
  });
});
