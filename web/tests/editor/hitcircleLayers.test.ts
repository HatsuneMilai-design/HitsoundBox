// 圆圈两层结构与两模式动画统一（2026-10-06 规格）测试：
// 1. 两层结构绘制顺序与样式（ppy CirclePiece）：hitcircle 色层（combo 色实心，可改色）
//    最底 → 连击数字 → hitcircleoverlay（纯白圆环，不可改色，
//    overlayAboveNumber = 白环压数字；2026-10-06 起外圈黑色阴影边已移除，两模式统一）。
//    物件/滑条头/折返/尾所有圆圈统一同构。
// 2. 两模式「到达前」逐帧等价：editor 与 gameplay 同样的 fadeIn 斜坡淡入 +
//    同样的 approach circle 缩圈（4R→1R）；editor 可见起点 = time − preempt。
// 3. editor「到达后」：hitcircle 色层纯白（overlay 白边不变、数字保留）、
//    approach 环回弹（1R → 1.1R，100ms easeOutQuad，≤1.2R）、随物件 editor 渐隐淡出。
// 4. gameplay 命中爆炸球 = 物件 combo 色（回归：rgb(20,20,24) 黑球不再）。
// 2026-10-08 扁平皮肤（playfield/objectSkin.ts）：色层 = 深核心（深底混少量 combo 色）、overlay 环 = combo 色
// （线宽 SKIN_RING_WIDTH×R）、数字白；approach 环同为 combo 色（线宽 SKIN_APPROACH_WIDTH×R，按线宽与环区分）；
// editor 过点 = 浅核心 + 白环 + 深数字。结构 / 顺序 / 时间语义不变。

import { describe, expect, it } from 'vitest';
import { renderedCircleRadius } from '@/editor/playfield/circleSize';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import {
  APPROACH_BOUNCE_MS,
  APPROACH_BOUNCE_TARGET,
  drawDerivedObject,
  type DrawParams,
  type RenderMode,
} from '@/editor/playfield/objectRenderer';
import { circleSkin, rgbCss, SKIN_APPROACH_WIDTH, SKIN_RING_WIDTH } from '@/editor/playfield/objectSkin';
import type { SliderBodyCache } from '@/editor/playfield/sliderBody';

// ---------------------------------------------------------------------------
// 记录式 fake ctx（fill/stroke 时快照样式与 globalAlpha）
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

const strokes = (rec: Rec) => rec.calls.filter((c) => c.m === 'stroke');
const fills = (rec: Rec) => rec.calls.filter((c) => c.m === 'fill');

/** fill/stroke 对应的弧（调用前最近的 arc）。 */
function arcBefore(rec: Rec, call: DrawCall): { x: number; y: number; r: number } {
  const idx = rec.calls.indexOf(call);
  for (let i = idx - 1; i >= 0; i--) {
    if (rec.calls[i].m === 'arc') {
      const a = rec.calls[i].args;
      return { x: a[0], y: a[1], r: a[2] };
    }
  }
  throw new Error(`${call.m} without preceding arc`);
}

// ---------------------------------------------------------------------------
// 谱面 fixture（单圈 + 折返滑条 @5000，AR/CS 5 → preempt 1200 / fadeIn 400）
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
const RING = rgbCss(COMBO_RGB);
const PASSED_RING = rgbCss(circleSkin(COMBO_RGB, true).ring);
const ringLw = (r: number) => Math.max(1.5, r * SKIN_RING_WIDTH);
const approachLw = (r: number) => Math.max(1.5, r * SKIN_APPROACH_WIDTH);
/** fixture 圆圈半径（CS5）。 */
const R0 = makeDerived().derived.circleRadius;
/** overlay 环（combo 色 / 过点白，线宽 = 环宽）。 */
const isOverlay = (s: DrawCall) => (s.strokeStyle === RING || s.strokeStyle === PASSED_RING) && Math.abs((s.lineWidth ?? 0) - ringLw(R0)) < 1e-9;
/** approach 环（combo 色，线宽 = approach 宽）。 */
const isApproach = (s: DrawCall) => s.strokeStyle === RING && Math.abs((s.lineWidth ?? 0) - approachLw(R0)) < 1e-9;
const SHADOW_RE = /^rgba\(0,0,0,([\d.]+)\)$/;
const DARK_BALL = 'rgb(20,20,24)';

const shadowStrokes = (rec: Rec) => strokes(rec).filter((s) => s.strokeStyle && SHADOW_RE.test(s.strokeStyle));

// ---------------------------------------------------------------------------
// 0. 回弹参数常量
// ---------------------------------------------------------------------------

describe('approach 回弹参数常量', () => {
  it('目标 1.1R（比圆圈稍大，≤1.2R 上限内）、过渡 100ms', () => {
    expect(APPROACH_BOUNCE_TARGET).toBe(1.1);
    expect(APPROACH_BOUNCE_TARGET).toBeLessThanOrEqual(1.2);
    expect(APPROACH_BOUNCE_MS).toBe(100);
  });
});

// ---------------------------------------------------------------------------
// 1. 两层结构：绘制顺序与样式（circle；两模式到达前一致，此处用 gameplay 断言）
// ---------------------------------------------------------------------------

describe('hitcircle 两层结构（circle，t = time−1）', () => {
  const { derived, dCircle } = makeDerived();
  const R = renderedCircleRadius(derived.circleRadius);
  const rec = makeRecordingCtx();
  drawDerivedObject(makeParams(rec, derived, 4999, 'gameplay'), dCircle);

  const comboFill = fills(rec).find((f) => f.fillStyle === COMBO && Math.abs(arcBefore(rec, f).r - R) < 1e-6)!;
  const shadows = shadowStrokes(rec).filter((s) => {
    const a = arcBefore(rec, s);
    return Math.abs(a.x - 100) < 1e-6 && Math.abs(a.y - 100) < 1e-6;
  });
  const overlay = strokes(rec).find(isOverlay)!;
  const iFillText = rec.calls.findIndex((c) => c.m === 'fillText');

  it('绘制顺序（ppy CirclePiece）：hitcircle 色层 → 数字 → 白环（白环压数字）', () => {
    expect(comboFill).toBeDefined();
    expect(shadows.length).toBe(0); // 2026-10-06：外圈黑色阴影边已移除
    expect(overlay).toBeDefined();
    expect(iFillText).toBeGreaterThanOrEqual(0);
    const iFill = rec.calls.indexOf(comboFill);
    const iOverlay = rec.calls.indexOf(overlay);
    expect(iFill).toBeLessThan(iFillText); // 色层最下
    expect(iFillText).toBeLessThan(iOverlay); // 数字先于白环（ppy：overlayAboveNumber——白环压数字）
  });

  it('overlay 环：combo 色、线宽 max(1.5, SKIN_RING_WIDTH×R)、弧 r = R − lw/2', () => {
    const lw = ringLw(derived.circleRadius);
    expect(overlay.strokeStyle).toBe(RING);
    expect(overlay.lineWidth).toBeCloseTo(lw, 10);
    const a = arcBefore(rec, overlay);
    expect(a.r).toBeCloseTo(R - lw / 2, 6);
    expect(a.x).toBeCloseTo(100, 6);
    expect(a.y).toBeCloseTo(100, 6);
  });

  it('数字在两层结构之下（fillText 于白环之前，ppy overlayAboveNumber）', () => {
    expect(iFillText).toBeLessThan(rec.calls.indexOf(overlay));
  });
});

// ---------------------------------------------------------------------------
// 2. 滑条头/折返/尾同样两层结构
// ---------------------------------------------------------------------------

describe('hitcircle 两层结构（slider 头/折返/尾，t = time−1，gameplay）', () => {
  const { derived, dSlider } = makeDerived();
  const R = renderedCircleRadius(derived.circleRadius);
  const rec = makeRecordingCtx();
  drawDerivedObject(makeParams(rec, derived, 4999, 'gameplay'), dSlider);
  const overlayLw = ringLw(derived.circleRadius);

  /** 三个圆圈槽位：两段滑条头/尾同位 (100,100)，折返在 (300,100)。 */
  const slots = [
    { name: '头/尾圈', x: 100, y: 100, count: 2 },
    { name: '折返圈', x: 300, y: 100, count: 1 },
  ];

  it.each(slots)('$name：combo 色层 + 淡阴影 + 白环（$count 组）', ({ x, y, count }) => {
    const comboFills = fills(rec).filter((f) => {
      if (f.fillStyle !== COMBO) return false;
      const a = arcBefore(rec, f);
      return Math.abs(a.x - x) < 1e-6 && Math.abs(a.y - y) < 1e-6 && Math.abs(a.r - R) < 1e-6;
    });
    expect(comboFills).toHaveLength(count);

    const slotShadows = shadowStrokes(rec).filter((s) => {
      const a = arcBefore(rec, s);
      return Math.abs(a.x - x) < 1e-6 && Math.abs(a.y - y) < 1e-6 && a.r > R && a.r <= R * 1.2;
    });
    expect(slotShadows).toHaveLength(0); // 2026-10-06：外圈黑色阴影边已移除

    const overlays = strokes(rec).filter((s) => {
      if (!isOverlay(s)) return false;
      const a = arcBefore(rec, s);
      return Math.abs(a.x - x) < 1e-6 && Math.abs(a.y - y) < 1e-6 && Math.abs(a.r - (R - overlayLw / 2)) < 1e-6;
    });
    expect(overlays).toHaveLength(count);
  });

  it('头圈带数字，尾/折返无数字', () => {
    expect(rec.calls.filter((c) => c.m === 'fillText')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 3. 两模式「到达前」逐帧等价（fadeIn 斜坡 + approach 缩圈完全相同）
// ---------------------------------------------------------------------------

describe('两模式到达前逐帧等价（time−preempt ≤ t < time）', () => {
  // 3800 = time−preempt（可见起点）；4000 = fadeIn 半程；4200 = fadeIn 完成；4999 = 到达前 1ms。
  const frames = [3800, 4000, 4200, 4999];

  /** 归一化 translate（2026-10-07 起 editor 去堆叠：物件级平移两模式本就不同——
   *  editor=(0,0) / gameplay=stackOffset；平移语义由 hitExplosion 的去堆叠用例专测，
   *  这里只比对绘制内容）。 */
  const normalizeTranslate = (calls: { m: string; args: unknown[] }[]) =>
    calls.map((c) => (c.m === 'translate' ? { ...c, args: [0, 0] } : c));

  it.each(frames)('t=%i：circle editor 与 gameplay 绘制调用完全一致（除物件级堆叠平移）', (t) => {
    const { derived, dCircle } = makeDerived();
    const recG = makeRecordingCtx();
    drawDerivedObject(makeParams(recG, derived, t, 'gameplay'), dCircle);
    const recE = makeRecordingCtx();
    drawDerivedObject(makeParams(recE, derived, t, 'editor'), dCircle);
    expect(normalizeTranslate(recE.calls)).toEqual(normalizeTranslate(recG.calls));
  });

  it.each(frames)('t=%i：slider editor 与 gameplay 绘制内容完全一致（元素级；editor 内部分层顺序异于 gameplay）', (t) => {
    const { derived, dSlider } = makeDerived();
    const recG = makeRecordingCtx();
    drawDerivedObject(makeParams(recG, derived, t, 'gameplay'), dSlider);
    const recE = makeRecordingCtx();
    drawDerivedObject(makeParams(recE, derived, t, 'editor'), dSlider);
    // 到达前「显示完全相同」= 视觉元素多重集合相等（editor 的箭头/夹心分层与
    // gameplay 的交错顺序不同，但绘制的每个调用一一对应）。
    const key = (c: (typeof recG.calls)[number]) => JSON.stringify(c);
    const sorted = (calls: typeof recG.calls) => calls.map(key).sort();
    expect(sorted(recE.calls)).toEqual(sorted(recG.calls));
  });

  it('editor 到达前画 approach circle（缩圈 4R→1R 与 gameplay 同式）', () => {
    const { derived, dCircle } = makeDerived();
    const R = renderedCircleRadius(derived.circleRadius);
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 4000, 'editor'), dCircle);
    // sinceAppear = 200 → scale = 1 + 3×(1−200/1200) = 3.5 → r = 3.5R。
    const approach = strokes(rec).find((s) => isApproach(s));
    expect(approach).toBeDefined();
    expect(arcBefore(rec, approach!).r).toBeCloseTo(R * 3.5, 6);
  });
});

// ---------------------------------------------------------------------------
// 4. editor「到达后」：色层变白 + 环回弹 + 随渐隐消失
// ---------------------------------------------------------------------------

describe('editor 到达后（circle）：hitcircle 色层纯白、数字保留、overlay 不变', () => {
  it.each([5000, 5060, 5120])('t=%i：纯白填充 + 无 combo 填充 + 白环照画（无黑阴影） + 数字保留', (t) => {
    const { derived, dCircle } = makeDerived();
    const R = renderedCircleRadius(derived.circleRadius);
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, t, 'editor'), dCircle);

    const whiteFill = fills(rec).find((f) => f.fillStyle === WHITE_LAYER);
    expect(whiteFill).toBeDefined();
    expect(Math.abs(arcBefore(rec, whiteFill!).r - R)).toBeLessThan(1e-6);
    expect(fills(rec).some((f) => f.fillStyle === COMBO)).toBe(false);
    expect(strokes(rec).some((s) => isOverlay(s) && s.strokeStyle === PASSED_RING)).toBe(true); // 过点：环变白
    expect(shadowStrokes(rec).length).toBe(0); // 黑阴影边已移除
    expect(rec.calls.some((c) => c.m === 'fillText')).toBe(true); // 数字保留（白底深字仍清晰）
  });
});

describe('editor 到达后（circle）：approach 环回弹', () => {
  const easeOutQuad = (p: number) => 1 - (1 - p) * (1 - p);

  const approachRadiusAt = (t: number): { r: number; alpha: number } => {
    const { derived, dCircle } = makeDerived();
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, t, 'editor'), dCircle);
    const approach = strokes(rec).find((s) => isApproach(s));
    expect(approach).toBeDefined();
    return { r: arcBefore(rec, approach!).r, alpha: approach!.globalAlpha! };
  };

  it('t = time：环在 1R（= overlay 白边位置），α = 0.9', () => {
    const { derived } = makeDerived();
    const R = renderedCircleRadius(derived.circleRadius);
    const { r, alpha } = approachRadiusAt(5000);
    expect(r).toBeCloseTo(R, 6);
    expect(alpha).toBeCloseTo(0.9, 10);
  });

  it('t = time+50（回弹半程）：r = R×(1 + 0.1×easeOutQuad(0.5)) = 1.075R', () => {
    const { derived } = makeDerived();
    const R = renderedCircleRadius(derived.circleRadius);
    expect(approachRadiusAt(5050).r).toBeCloseTo(R * (1 + (APPROACH_BOUNCE_TARGET - 1) * easeOutQuad(0.5)), 6);
  });

  it('t = time+100 起稳定在 1.1R（easeOut 收尾，不超 1.2R）', () => {
    const { derived } = makeDerived();
    const R = renderedCircleRadius(derived.circleRadius);
    expect(approachRadiusAt(5100).r).toBeCloseTo(R * APPROACH_BOUNCE_TARGET, 6);
    expect(approachRadiusAt(5500).r).toBeCloseTo(R * APPROACH_BOUNCE_TARGET, 6);
    expect(R * APPROACH_BOUNCE_TARGET).toBeLessThanOrEqual(R * 1.2);
  });

  it('回弹单调不减（time → +50 → +100）', () => {
    const r0 = approachRadiusAt(5000).r;
    const r1 = approachRadiusAt(5050).r;
    const r2 = approachRadiusAt(5100).r;
    expect(r1).toBeGreaterThan(r0);
    expect(r2).toBeGreaterThan(r1);
  });

  it('随物件 editor 700ms 渐隐淡出：dd = 350 时环 α = 0.9×0.5', () => {
    // circle endTime = 5000；t = 5350 → dd = 350 → editorAlpha = 1 − 350/700 = 0.5。
    const { alpha } = approachRadiusAt(5350);
    expect(alpha).toBeCloseTo(0.9 * 0.5, 10);
  });

  it('dd ≥ 700：随物件一起消失（零绘制）', () => {
    const { derived, dCircle } = makeDerived();
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 5700, 'editor'), dCircle);
    expect(rec.calls).toHaveLength(0);
  });
});

describe('editor 到达后（slider）：节点圈按各自节点时间白化（头先，折返/尾未到仍 combo）', () => {
  it('t = time：仅头圈纯白；尾/折返仍 combo；头环回弹 r = R；body 照画', () => {
    const { derived, dSlider } = makeDerived();
    const R = renderedCircleRadius(derived.circleRadius);
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 5000, 'editor'), dSlider);

    expect(fills(rec).filter((f) => f.fillStyle === WHITE_LAYER)).toHaveLength(1); // 仅头圈
    expect(fills(rec).filter((f) => f.fillStyle === COMBO)).toHaveLength(2); // 尾 + 折返未到节点时间
    expect(rec.calls.some((c) => c.m === 'drawImage')).toBe(true); // body 位图不变
    expect(rec.calls.some((c) => c.m === 'fillText')).toBe(true); // 头圈数字随白化渐隐（头 = 普通圆圈物件）

    const approach = strokes(rec).find((s) => isApproach(s));
    expect(approach).toBeDefined();
    const a = arcBefore(rec, approach!);
    expect(a.x).toBeCloseTo(100, 6); // 回弹环在头圈命中点
    expect(a.y).toBeCloseTo(100, 6);
    expect(a.r).toBeCloseTo(R, 6);
  });
});

// ---------------------------------------------------------------------------
// 5. gameplay 命中爆炸：球 = combo 色（回归：黑球不再）
// ---------------------------------------------------------------------------

describe('gameplay 命中爆炸：大爆炸球整体移除（黑球/combo 大球均不再）', () => {
  it('t = time：无 0.8R→2R 大球（无 α=0.9 COMBO fill），无任何 rgb(20,20,24)', () => {
    const { derived, dCircle } = makeDerived();
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 5000, 'gameplay'), dCircle);

    expect(fills(rec).some((f) => f.fillStyle === COMBO && Math.abs(f.globalAlpha! - 0.9) < 1e-6)).toBe(false);
    expect(rec.calls.some((c) => c.fillStyle === DARK_BALL)).toBe(false);
  });

  it('整个爆炸窗（240ms）逐帧扫描：黑球 rgb(20,20,24) 不再出现', () => {
    const { derived, dCircle, dSlider } = makeDerived();
    for (const t of [5000, 5048, 5060, 5096, 5120, 5180, 5239]) {
      const recC = makeRecordingCtx();
      drawDerivedObject(makeParams(recC, derived, t, 'gameplay'), dCircle);
      expect(recC.calls.some((c) => c.fillStyle === DARK_BALL)).toBe(false);
      const recS = makeRecordingCtx();
      drawDerivedObject(makeParams(recS, derived, t, 'gameplay'), dSlider);
      expect(recS.calls.some((c) => c.fillStyle === DARK_BALL)).toBe(false);
    }
  });

  it('无独立爆炸件：白闪核心与 combo 薄外环均不存在', () => {
    const { derived, dCircle } = makeDerived();
    const R = derived.circleRadius;
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 5000, 'gameplay'), dCircle);
    expect(fills(rec).some((f) => f.fillStyle === '#ffffff' && Math.abs(arcBefore(rec, f).r - R * 0.35) < 1e-6)).toBe(false);
    // 环 / approach 之外不再有 combo 色描边（无 combo 薄外环）。
    expect(strokes(rec).some((s) => s.strokeStyle === RING && !isOverlay(s) && !isApproach(s))).toBe(false);
  });
});
