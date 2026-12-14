// 滑条节点独立计时与折返箭头动画（2026-10-06 规格）测试：
// A. 节点时间：head = slider.time、repeat i = time + i×spanDuration、tail = endTime。
// A1. editor：每个节点圈到各自节点时间才白化 + 立即渐隐（头/折返 =
//     clamp01(1 − (t−nodeTime)/preempt)；尾 = clamp01(1 − (t−endTime)/240)——endTime+240
//     恰好消失），未到自己节点的圈保持 combo 色不变色不渐隐；body 与 gameplay 同曲线
//     （sliderBodyAlphaAt，[time−preempt, endTime+240] 可见——尾爆炸窗结束点淡出至 0，
//     两模式逐帧一致）；tick 不随 body（2026-10-08 起按 ppy DrawableSliderTick 逐个出现 /
//     球心经过即消失，见 sliderTick.test.ts）；球 [time, endTime] 不变。
// A2. gameplay：每个节点圈在各自节奏点各自起爆——爆炸窗（240ms）内
//     hitcircle 与 overlay 两层同步放大（scale = 1+0.4×easeOutQuad(p)，终值 1.4R = CS 物件
//     大小 ×1.4、由快到慢）+ 同步渐隐（alpha = 1−p）一起爆炸消失（白边随色层炸开）；
//     combo 数字不放大仅渐隐；**无独立爆炸件**（白闪核心/combo 薄外环/大球均不存在）；
//     body 不受影响。
// B. 箭头使用Arrow150、300ms自身呼吸和独立Hit爆炸，不被圈700/240裁剪。

import { describe, expect, it } from 'vitest';
import { renderedCircleRadius } from '@/editor/playfield/circleSize';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import {
  drawDerivedObject,
  EDITOR_FADE_MS,
  HIT_FADE,
  type DrawParams,
  type RenderMode,
} from '@/editor/playfield/objectRenderer';
import { circleSkin, rgbCss, SKIN_APPROACH_WIDTH, SKIN_RING_WIDTH } from '@/editor/playfield/objectSkin';
import type { SliderBodyCache } from '@/editor/playfield/sliderBody';

// ---------------------------------------------------------------------------
// 记录式 fake ctx（fill/stroke 快照样式与 globalAlpha；moveTo/rotate 记参）
// ---------------------------------------------------------------------------

interface DrawCall {
  m: string;
  args: number[];
  globalAlpha?: number;
  fillStyle?: string;
  strokeStyle?: string;
  lineWidth?: number;
  blend?: string;
}

function makeRecordingCtx() {
  const calls: DrawCall[] = [];
  const ctx = {
    calls,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    createLinearGradient: () => ({ addColorStop: () => {} }),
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
    drawImage: (...args: number[]) => calls.push({ m: 'drawImage', args, globalAlpha: ctx.globalAlpha, blend: ctx.globalCompositeOperation }),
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
const rotates = (rec: Rec) => rec.calls.filter((c) => c.m === 'rotate');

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

/** 指定位置的全部 fill（{style, alpha, r}，按调用序）。 */
function fillsAt(rec: Rec, x: number, y: number): { style: string; alpha: number; r: number }[] {
  return fills(rec)
    .map((f) => ({ f, a: arcBefore(rec, f) }))
    .filter(({ a }) => Math.abs(a.x - x) < 1e-6 && Math.abs(a.y - y) < 1e-6)
    .map(({ f, a }) => ({ style: f.fillStyle!, alpha: f.globalAlpha!, r: a.r }));
}

// ---------------------------------------------------------------------------
// 谱面 fixture：L 形 3-span 滑条 @5000（AR/CS 5 → preempt 1200 / fadeIn 400）
// 路径 (100,100)→(300,100)→(300,200)，pixelLength 300，velocity 0.28 → spanDuration ≈ 1071.428571
// 节点：head 5000@(100,100)、r1 6071.428571@(300,200)、r2 7142.857143@(100,100)、tail 8214.285714@(300,200)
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

function makeDerived(spanCount = 3) {
  const data = createEmptyBeatmapData();
  data.difficulty = { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 };
  data.timingPoints = [redLine({ time: 0 })];
  const slider = createSlider({
    id: 's1',
    x: 100,
    y: 100,
    time: 5000,
    spanCount,
    curvePoints: [
      { x: 100, y: 100, type: 'L' },
      { x: 300, y: 100 },
      { x: 300, y: 200 },
    ],
    pixelLength: 300,
  });
  data.hitObjects.push(slider);
  const bm = new EditorBeatmap(data);
  const derived = new EditorDerivedState(bm);
  return { bm, derived, dSlider: derived.objects[0] };
}

const fakeBodyCache = {
  get: () => ({ canvas: {} as HTMLCanvasElement, minX: 0, minY: 0, width: 10, height: 10 }),
  invalidate: () => {},
} as unknown as SliderBodyCache;

function makeParams(
  rec: Rec,
  derived: EditorDerivedState,
  time: number,
  mode: RenderMode,
  beatAt?: (t: number) => { time: number; beatLength: number },
): DrawParams {
  return {
    ctx: rec as unknown as CanvasRenderingContext2D,
    time,
    mode,
    preempt: derived.preempt,
    fadeIn: derived.fadeIn,
    radius: derived.circleRadius,
    scale: derived.circleScale,
    bodyCache: fakeBodyCache,
    reverseArrowAtlas: {} as CanvasImageSource,
    comboColourOf: () => [255, 192, 192],
    comboNumberOf: () => 1,
    beatAt,
  };
}

// 2026-10-08 扁平皮肤（playfield/objectSkin.ts）：色层 = 深核心、overlay 环 = combo 色、approach = combo 色细环
// （按线宽区分）；editor 过点 = 浅核心 + 白环。
const COMBO_RGB: [number, number, number] = [255, 192, 192];
/** 色层（深核心）。 */
const COMBO = rgbCss(circleSkin(COMBO_RGB, false).core);
/** editor 过点色层（浅核心）。 */
const WHITE_LAYER = rgbCss(circleSkin(COMBO_RGB, true).core);
const RING = rgbCss(COMBO_RGB);
const PASSED_RING = rgbCss(circleSkin(COMBO_RGB, true).ring);
const R0 = makeDerived().derived.circleRadius;
const RING_LW = Math.max(1.5, R0 * SKIN_RING_WIDTH);
const APPROACH_LW = Math.max(1.5, R0 * SKIN_APPROACH_WIDTH);
/** overlay 环（combo 色 / 过点白；爆炸窗内线宽 = 环宽 × 缩放 ≥ 环宽）。 */
const isOverlay = (s: DrawCall) => (s.strokeStyle === RING || s.strokeStyle === PASSED_RING) && (s.lineWidth ?? 0) >= RING_LW - 1e-9;
/** approach 环（combo 色细环）。 */
const isApproach = (s: DrawCall) => s.strokeStyle === RING && Math.abs((s.lineWidth ?? 0) - APPROACH_LW) < 1e-9;
/** 环 / approach 之外的 combo 色描边（= 已移除的 combo 薄外环）。 */
const isExtraComboStroke = (s: DrawCall) => s.strokeStyle === RING && !isOverlay(s) && !isApproach(s);

const SPAN = 300 / 0.28; // ≈ 1071.428571
const R1 = { x: 300, y: 200, time: 5000 + SPAN };
const R2 = { x: 100, y: 100, time: 5000 + 2 * SPAN };
const TAIL = { x: 300, y: 200, time: 5000 + 3 * SPAN };

describe('尾圈动画跟随球的最终落点', () => {
  const cases = [
    { spanCount: 1, x: 300, y: 200 },
    { spanCount: 2, x: 100, y: 100 },
    { spanCount: 3, x: 300, y: 200 },
    { spanCount: 4, x: 100, y: 100 },
  ];

  for (const mode of ['editor', 'gameplay'] as const) {
    it.each(cases)(`${mode}：$spanCount 段，尾圈在 ($x,$y) 独立到点并消失`, ({ spanCount, x, y }) => {
      const { derived, dSlider } = makeDerived(spanCount);
      const R = renderedCircleRadius(derived.circleRadius);
      const fade = mode === 'editor' ? EDITOR_FADE_MS : HIT_FADE;
      // 每段 > 700ms，结束前所有旧头／折返动画均已消失，剩下的节点必须是尾圈。
      for (const dt of [-1, 0, fade / 2, fade, fade + 1]) {
        const rec = makeRecordingCtx();
        drawDerivedObject(makeParams(rec, derived, dSlider.endTime + dt, mode), dSlider);
        const layerScale = mode === 'gameplay' && dt >= 0 && dt < fade
          ? 1 + 0.4 * (1 - (1 - dt / fade) ** 2)
          : 1;
        const tailFills = fillsAt(rec, x, y).filter((f) => Math.abs(f.r - R * layerScale) < 1e-6);
        const expectedAlpha = dt < 0 ? 1 : Math.max(0, 1 - dt / fade);
        if (expectedAlpha === 0) {
          expect(tailFills).toHaveLength(0);
          expect(strokes(rec).filter(isOverlay)).toHaveLength(0);
        } else {
          expect(tailFills).toHaveLength(1);
          expect(tailFills[0].style).toBe(mode === 'editor' && dt >= 0 ? WHITE_LAYER : COMBO);
          expect(tailFills[0].alpha).toBeCloseTo(expectedAlpha, 9);
          const rings = strokes(rec).filter(isOverlay);
          expect(rings).toHaveLength(1);
          expect(arcBefore(rec, rings[0])).toEqual(expect.objectContaining({ x, y }));
          expect(rings[0].globalAlpha).toBeCloseTo(expectedAlpha, 9);
          expect(rings[0].lineWidth).toBeCloseTo(RING_LW * layerScale, 9);
          // 另一端不应留下尾圈动画。
          const other = x === 100 ? { x: 300, y: 200 } : { x: 100, y: 100 };
          expect(fillsAt(rec, other.x, other.y).filter((f) => f.r >= R - 1e-6)).toHaveLength(0);
        }
        if (dt === 0) {
          const ball = fills(rec).find((f) => f.fillStyle === '#ffffff');
          expect(ball).toBeDefined();
          const ballPos = arcBefore(rec, ball!);
          expect(ballPos.x).toBeCloseTo(x, 9);
          expect(ballPos.y).toBeCloseTo(y, 9);
        }
      }
    });
  }
});

/** Actual DefaultReverseArrow glyph draws, excluding the body cache. */
const arrowDraws = (rec: Rec) => rec.calls.filter(c => c.m === 'drawImage' && c.args.length === 9);
const arrowSize = (rec: Rec) => {
  const glyph = arrowDraws(rec)[0];
  expect(glyph).toBeDefined();
  return glyph.args[8];
};
const arrowFill = (rec: Rec) => arrowDraws(rec)[0];

describe('节点时间计算（各 span）', () => {
  it('repeat i = time + i×spanDuration；tail = endTime = time + spanCount×spanDuration', () => {
    const { dSlider } = makeDerived();
    const repeats = dSlider.events!.filter((e) => e.type === 'repeat');
    expect(repeats).toHaveLength(2); // spanCount 3 → 2 个折返
    expect(repeats[0].time).toBeCloseTo(R1.time, 6);
    expect(repeats[1].time).toBeCloseTo(R2.time, 6);
    expect(dSlider.endTime).toBeCloseTo(TAIL.time, 6);
    expect(dSlider.spanDuration).toBeCloseTo(SPAN, 6);
  });
});

// ---------------------------------------------------------------------------
// 1. editor：各节点圈独立白化/渐隐
// ---------------------------------------------------------------------------

describe('editor：节点圈各自时间独立白化 + 700ms 渐隐（EDITOR_FADE_MS）', () => {
  const drawAt = (t: number) => {
    const { derived, dSlider } = makeDerived();
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, t, 'editor'), dSlider);
    return rec;
  };

  it('t=5350（dd_head=350）：头白 α=0.5；折返/尾仍 combo 不变色不渐隐', () => {
    const rec = drawAt(5350);
    // 头（100,100）：白 α=0.5；同位 r2：combo α=1。
    const atHead = fillsAt(rec, 100, 100);
    expect(atHead.some((f) => f.style === WHITE_LAYER && Math.abs(f.alpha - 0.5) < 1e-6)).toBe(true);
    expect(atHead.some((f) => f.style === COMBO && Math.abs(f.alpha - 1) < 1e-6)).toBe(true);
    // 折返/尾（300,200）：两个 combo α=1，无白。
    const atEnd = fillsAt(rec, 300, 200);
    expect(atEnd.filter((f) => f.style === COMBO)).toHaveLength(2);
    expect(atEnd.every((f) => Math.abs(f.alpha - 1) < 1e-6)).toBe(true);
    expect(atEnd.some((f) => f.style === WHITE_LAYER)).toBe(false);
  });

  it('节点时间前 1ms 不变色：t=r1−1 折返仍 combo', () => {
    const rec = drawAt(R1.time - 1);
    expect(fillsAt(rec, 300, 200).some((f) => f.style === WHITE_LAYER)).toBe(false);
    expect(fillsAt(rec, 300, 200).filter((f) => f.style === COMBO)).toHaveLength(2);
  });

  it('t=6300：头已消失（dd>700）；r1 白 α≈0.673 渐隐中；尾仍 combo', () => {
    const rec = drawAt(6300);
    const atHead = fillsAt(rec, 100, 100);
    expect(atHead.some((f) => f.style === WHITE_LAYER)).toBe(false); // 头圈已无（r2 未到节点仍 combo）
    expect(atHead.some((f) => f.style === COMBO && Math.abs(f.alpha - 1) < 1e-6)).toBe(true);
    const aR1 = 1 - (6300 - R1.time) / 700;
    const atEnd = fillsAt(rec, 300, 200);
    expect(atEnd.some((f) => f.style === WHITE_LAYER && Math.abs(f.alpha - aR1) < 1e-6)).toBe(true);
    expect(atEnd.some((f) => f.style === COMBO && Math.abs(f.alpha - 1) < 1e-6)).toBe(true); // 尾未变色
  });

  it('t=endTime：尾到点转白 α=1；r1/r2 均已按 700 曲线消失', () => {
    const rec = drawAt(TAIL.time);
    const atHead = fillsAt(rec, 100, 100);
    expect(atHead.some((f) => f.style === WHITE_LAYER)).toBe(false); // r2 已消失（dd=1071>700）
    expect(atHead.some((f) => f.style === COMBO)).toBe(false);
    const atEnd = fillsAt(rec, 300, 200);
    expect(atEnd.filter((f) => f.style === WHITE_LAYER && Math.abs(f.alpha - 1) < 1e-6)).toHaveLength(1); // 仅尾（r1 已消失）
    expect(atEnd.some((f) => f.style === COMBO)).toBe(false);
  });

  it('t=endTime+350：尾白 α=0.5（700 渐隐中点；body 已按 240 先消失）；t=endTime+700：尾圈恰好消失', () => {
    const recMid = drawAt(TAIL.time + 350);
    const atEnd = fillsAt(recMid, 300, 200);
    expect(atEnd.some((f) => f.style === WHITE_LAYER && Math.abs(f.alpha - 0.5) < 1e-6)).toBe(true);
    expect(recMid.calls.some((c) => c.m === 'drawImage')).toBe(false); // body 240 先走一步
    // 700 端点：尾圈消失（节点圈全无）。
    const recDone = drawAt(TAIL.time + EDITOR_FADE_MS);
    expect(fillsAt(recDone, 300, 200)).toHaveLength(0);
    expect(fillsAt(recDone, 100, 100)).toHaveLength(0);
    expect(strokes(recDone)).toHaveLength(0);
  });

  it('折返/尾不画 approach（全程只有头部一个 approach 环）', () => {
    const rec = drawAt(5350);
    expect(strokes(rec).filter((s) => isApproach(s))).toHaveLength(1);
  });

  it('头回弹环随头节点渐隐：t=5350 环 α = 0.9×0.5', () => {
    const rec = drawAt(5350);
    const approach = strokes(rec).find((s) => isApproach(s));
    expect(approach).toBeDefined();
    expect(approach!.globalAlpha).toBeCloseTo(0.9 * 0.5, 10);
  });
});

// ---------------------------------------------------------------------------
// 2. body：两模式同曲线（alphaAt），endTime 后 700ms 淡出逐帧一致
// ---------------------------------------------------------------------------

describe('body：editor 与 gameplay 逐帧一致（[endTime, endTime+240] 淡出至 0）', () => {
  const bodyAlphaAt = (t: number, mode: RenderMode): number | null => {
    const { derived, dSlider } = makeDerived();
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, t, mode), dSlider);
    const di = rec.calls.find((c) => c.m === 'drawImage');
    return di ? (di.globalAlpha ?? 1) : null;
  };

  const frames = [
    { t: 4000, a: 0.5 }, // 淡入半程（fadeIn 斜坡）
    { t: 4600, a: 1 },
    { t: TAIL.time - 1, a: 1 },
    { t: TAIL.time, a: 1 }, // 尾爆起点 = 淡出起点
    { t: TAIL.time + 120, a: 0.5 }, // 240ms 淡出中点
    { t: TAIL.time + 240, a: null }, // 尾爆炸窗结束点 → 不画
  ];

  it.each(frames)('t=$t：body alpha = $a（editor == gameplay）', ({ t, a }) => {
    expect(bodyAlphaAt(t, 'editor')).toBe(bodyAlphaAt(t, 'gameplay'));
    expect(bodyAlphaAt(t, 'editor')).toBe(a);
    expect(bodyAlphaAt(t, 'gameplay')).toBe(a);
  });

  it('tick 不再随 body（2026-10-08 ppy DrawableSliderTick）：body 淡入时 tick 未到自己的出现时刻；endTime 后全部 tick 已被球经过消失', () => {
    const tickFills = (t: number) => {
      const { derived, dSlider } = makeDerived();
      const rec = makeRecordingCtx();
      drawDerivedObject(makeParams(rec, derived, t, 'editor'), dSlider);
      return fills(rec).filter((f) => /^rgba\(\d+,\d+,\d+,0\.3\)$/.test(f.fillStyle ?? ''));
    };
    expect(tickFills(4000)).toHaveLength(0); // body 淡入半程；首个 tick（5500）要到 ~4458 才出现
    expect(tickFills(5200).length).toBeGreaterThan(0);
    expect(tickFills(TAIL.time + 120)).toHaveLength(0); // 末个 tick（≈8143）的 150ms 消失动画早已结束
  });
});

// ---------------------------------------------------------------------------
// 3. gameplay：每节点各自爆炸（无大球）；两层同步缩放渐隐；节点圈早在上
// ---------------------------------------------------------------------------

describe('gameplay：节点各自爆炸（无大球）+ 两层同步缩放渐隐', () => {
  const drawAt = (t: number) => {
    const { derived, dSlider } = makeDerived();
    const R = renderedCircleRadius(derived.circleRadius);
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, t, 'gameplay'), dSlider);
    return { rec, R };
  };

  /** 大爆炸球（0.8R→2R、α=0.9×(1−p) 线性）检测：存在该 alpha 特征的 COMBO fill 即 true。 */
  const hasBigBall = (rec: Rec, p: number) =>
    fills(rec).some((f) => f.fillStyle === COMBO && Math.abs(f.globalAlpha! - 0.9 * (1 - p)) < 1e-6);

  it('t=time：头起爆（两层 r=R α=1 仍在）；无白闪无 combo 环无大球；其余节点 combo 未动', () => {
    const { rec, R } = drawAt(5000);
    const atHead = fillsAt(rec, 100, 100);
    expect(atHead.some((f) => f.style === COMBO && Math.abs(f.r - R) < 1e-6 && Math.abs(f.alpha - 1) < 1e-6)).toBe(true);
    expect(strokes(rec).some((s) => isOverlay(s) && Math.abs(s.globalAlpha! - 1) < 1e-6)).toBe(true);
    expect(rec.calls.some((c) => c.m === 'fillText')).toBe(true);
    // 无独立爆炸件：无白闪核心（r=0.35R #ffffff）、无 combo 薄外环（combo stroke α=0.8）。
    expect(fills(rec).some((f) => f.fillStyle === '#ffffff' && Math.abs(arcBefore(rec, f).r - R * 0.35) < 1e-6)).toBe(false);
    expect(strokes(rec).some(isExtraComboStroke)).toBe(false);
    expect(hasBigBall(rec, 0)).toBe(false);
  });

  it('t=time+120（p=0.5）：头圈两层同步缩放渐隐（r=1.3R、α=0.5 同参）；无大球', () => {
    const { rec, R } = drawAt(5120);
    const S = 1.3;
    const atHead = fillsAt(rec, 100, 100);
    expect(atHead.some((f) => f.style === COMBO && Math.abs(f.r - R * S) < 1e-6 && Math.abs(f.alpha - 0.5) < 1e-6)).toBe(true);
    const lw0 = RING_LW;
    // 头圈与 r2 圈同位 (100,100)——存在缩放的一支即可。
    expect(strokes(rec).some((s) => isOverlay(s) && Math.abs(s.lineWidth! - lw0 * S) < 1e-6 && Math.abs(s.globalAlpha! - 0.5) < 1e-6)).toBe(true);
    expect(hasBigBall(rec, 0.5)).toBe(false);
  });

  it('t=time+240：头圈消失（同位 r2 combo 仍在，仅一个 r=R combo fill）', () => {
    const { rec, R } = drawAt(5000 + HIT_FADE);
    const atHead = fillsAt(rec, 100, 100).filter((f) => Math.abs(f.r - R) < 1e-6);
    expect(atHead).toHaveLength(1); // 只剩 r2（combo）
    expect(atHead[0].style).toBe(COMBO);
  });

  it('t=r1.time：折返 1 起爆（两层在）；无白闪无 combo 环无大球；尾仍 combo', () => {
    const { rec, R } = drawAt(R1.time);
    const atEnd = fillsAt(rec, 300, 200);
    expect(atEnd.some((f) => f.style === COMBO && Math.abs(f.r - R) < 1e-6 && Math.abs(f.alpha - 1) < 1e-6)).toBe(true);
    expect(fills(rec).some((f) => f.fillStyle === '#ffffff' && Math.abs(arcBefore(rec, f).r - R * 0.35) < 1e-6)).toBe(false);
    expect(strokes(rec).some(isExtraComboStroke)).toBe(false);
    expect(hasBigBall(rec, 0)).toBe(false);
  });

  it('t=r2.time：折返 2 起爆（两层在）；无大球', () => {
    const { rec } = drawAt(R2.time);
    expect(fillsAt(rec, 100, 100).some((f) => f.style === COMBO && Math.abs(f.alpha - 1) < 1e-6)).toBe(true);
    expect(hasBigBall(rec, 0)).toBe(false);
  });

  it('t=endTime：尾也起爆（两层在）；body 不受影响（drawImage α=1）；无大球', () => {
    const { rec } = drawAt(TAIL.time);
    expect(fillsAt(rec, 300, 200).some((f) => f.style === COMBO && Math.abs(f.alpha - 1) < 1e-6)).toBe(true);
    const di = rec.calls.find((c) => c.m === 'drawImage');
    expect(di).toBeDefined();
    expect(di!.globalAlpha ?? 1).toBeCloseTo(1, 10);
    expect(hasBigBall(rec, 0)).toBe(false);
  });

  it('t=endTime+240：尾圈与 body 同步消失（尾爆炸窗结束点，零绘制）', () => {
    const { rec } = drawAt(TAIL.time + HIT_FADE);
    expect(fillsAt(rec, 300, 200)).toHaveLength(0);
    expect(rec.calls.some((c) => c.m === 'drawImage')).toBe(false);
    expect(rec.calls.some((c) => c.m === 'arc')).toBe(false);
  });

  it('节点圈时间层级：晚节点先画、早节点在上（尾 → r2 → r1 调用序）', () => {
    // t=5600 gameplay：头爆已结束；尾/r2/r1 圈都在（combo）。
    // 应为 尾（最晚，最下）先画 → r2 → r1（最早者最后画 = 最上）。
    const { rec, R } = drawAt(5600);
    const combos = fills(rec).filter((f) => f.fillStyle === COMBO);
    const atEnd = combos.filter((f) => {
      const a = arcBefore(rec, f);
      return Math.abs(a.x - 300) < 1e-6 && Math.abs(a.y - 200) < 1e-6 && Math.abs(a.r - R) < 1e-6;
    });
    expect(atEnd.length).toBe(2); // 尾 + r1（同位 (300,200)）
    const idxs = atEnd.map((f) => rec.calls.indexOf(f));
    // r2（100,100）在两者之间：尾 → r2 → r1。
    const r2 = combos.find((f) => {
      const a = arcBefore(rec, f);
      return Math.abs(a.x - 100) < 1e-6 && Math.abs(a.y - 100) < 1e-6 && Math.abs(a.r - R) < 1e-6;
    })!;
    const iR2 = rec.calls.indexOf(r2);
    expect(idxs[0]).toBeLessThan(iR2); // 尾先画
    expect(iR2).toBeLessThan(idxs[1]); // r1 最后画（最上）
  });
});

// ---------------------------------------------------------------------------
// 5. visibleAt：editor 全物件窗口统一 endTime + EDITOR_FADE_MS(700)
// ---------------------------------------------------------------------------

describe('EditorDerivedState.visibleAt：editor 窗口统一 700', () => {
  it('L 形 fixture：窗口 = endTime+700（尾圈 700 渐隐为最晚组件）', () => {
    const { derived } = makeDerived();
    expect(derived.visibleAt(TAIL.time + EDITOR_FADE_MS, 'editor')).toHaveLength(1); // dd=700 边界仍入窗
    expect(derived.visibleAt(TAIL.time + EDITOR_FADE_MS + 1, 'editor')).toHaveLength(0);
  });

  it('短 span fixture 同样 = endTime+700（折返 700 渐隐不超窗）', () => {
    // slider (100,100)→(300,100) spanCount 2：endTime ≈ 6428.5714 → 窗口尾 = 7128.5714。
    const data = createEmptyBeatmapData();
    data.difficulty = { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 };
    data.timingPoints = [redLine({ time: 0 })];
    data.hitObjects.push(
      createSlider({
        id: 's2',
        x: 100,
        y: 100,
        time: 5000,
        spanCount: 2,
        curvePoints: [
          { x: 100, y: 100, type: 'L' },
          { x: 300, y: 100 },
        ],
        pixelLength: 200,
      }),
    );
    const derived = new EditorDerivedState(new EditorBeatmap(data));
    expect(derived.visibleAt(7128, 'editor')).toHaveLength(1); // dd≈699.43 仍入窗
    expect(derived.visibleAt(7129, 'editor')).toHaveLength(0);
    // body 消失点（endTime+240 = 6668.57）之后仍入窗（尾圈/折返圈 700 渐隐驱动）。
    expect(derived.visibleAt(6669, 'editor')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 6. editor 滑条内层级（自底向上：body → 尾 → 折返圈 → 箭头 → 白化层（晚先画）
//    → 未到达头圈（头部返程箭头夹两层间） → 球（最上，占满 body 半径）
// ---------------------------------------------------------------------------

/** 短 span fixture（pixelLength 50 → span ≈ 178.57 < 700，节点白化窗重叠）。 */
function makeShortDerived() {
  const data = createEmptyBeatmapData();
  data.difficulty = { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 };
  data.timingPoints = [redLine({ time: 0 })];
  data.hitObjects.push(
    createSlider({
      id: 's3',
      x: 100,
      y: 100,
      time: 5000,
      spanCount: 3,
      curvePoints: [
        { x: 100, y: 100, type: 'L' },
        { x: 300, y: 100 },
      ],
      pixelLength: 50,
    }),
  );
  const bm = new EditorBeatmap(data);
  const derived = new EditorDerivedState(bm);
  return { derived, dSlider: derived.objects[0] };
}
// 节点：head 5000@(100,100)、r1 5178.57@(150,100)（路径末端）、r2 5357.14@(100,100)、tail 5535.71@(150,100)

/** 短 span fixture 绘制（文件级，供层级/箭头 describe 共用）。 */
function drawShort(t: number, mode: RenderMode = 'editor') {
  const { derived, dSlider } = makeShortDerived();
  const R = derived.circleRadius;
  const rec = makeRecordingCtx();
  drawDerivedObject(makeParams(rec, derived, t, mode), dSlider);
  return { rec, R };
}

describe('editor 滑条内层级与球样式', () => {
  it('白球保留0.9R和无深描边样式，外部增加Argon跟随圈', () => {
    const { rec, R } = drawShort(5100); // 球在 span 1 中段
    const ball = fills(rec).find((f) => {
      const a = arcBefore(rec, f);
      return Math.abs(a.r - R * 0.9) < 1e-6 && f.fillStyle === '#ffffff';
    });
    expect(ball).toBeDefined();
    // 无黑边/无描边：不存在球的深色描边 stroke（gameplay 球描边色）。
    expect(strokes(rec).some((s) => s.strokeStyle === 'rgba(11,11,17,0.85)')).toBe(false);
    expect(rec.calls.some((c) => c.m === 'arc' && c.args[2] > R * 1.8)).toBe(true);
  });

  it('球最上：球 fill 调用序在所有节点圈/箭头绘制之后', () => {
    const { rec } = drawShort(5300);
    const ball = fills(rec).find((f) => f.fillStyle === '#ffffff')!;
    const iBall = rec.calls.indexOf(ball);
    const iLastOther = Math.max(
      ...rec.calls
        .map((c, i) => ({ c, i }))
        .filter(({ c }) => (c.m === 'fill' && c.fillStyle !== '#ffffff') || c.m === 'stroke' || c.m === 'moveTo')
        .map(({ i }) => i),
    );
    expect(iBall).toBeGreaterThan(iLastOther);
  });

  it('白化层时间层级：早节点在上（头白 fill 在 r1 白 fill 之后画）', () => {
    // t=5300：头白 α=1−300/700≈0.571（(100,100)）、r1 白 α=1−121.43/700≈0.827（(150,100)）。
    const { rec, R } = drawShort(5300);
    const whites = fills(rec).filter((f) => f.fillStyle === WHITE_LAYER && Math.abs(arcBefore(rec, f).r - renderedCircleRadius(R)) < 1e-6);
    expect(whites.length).toBe(2);
    const iHead = rec.calls.indexOf(whites.find((f) => {
      const a = arcBefore(rec, f);
      return Math.abs(a.x - 100) < 1e-6 && Math.abs(a.y - 100) < 1e-6;
    })!);
    const iR1 = rec.calls.indexOf(whites.find((f) => {
      const a = arcBefore(rec, f);
      return Math.abs(a.x - 150) < 1e-6 && Math.abs(a.y - 100) < 1e-6;
    })!);
    expect(iHead).toBeGreaterThan(iR1); // 头（早节点）后画 = 在上
    // 各自 700 渐隐中点邻域 alpha。
    expect(whites.find((f) => Math.abs(arcBefore(rec, f).x - 100) < 1e-6)!.globalAlpha).toBeCloseTo(1 - 300 / 700, 6);
    expect(whites.find((f) => Math.abs(arcBefore(rec, f).x - 150) < 1e-6)!.globalAlpha).toBeCloseTo(1 - (5300 - (5000 + 50 / 0.28)) / 700, 6);
  });

  it('头部返程箭头与其他折返箭头同层：在头圈色层之前画（被头圈压盖，ppy 对齐）', () => {
    // t=5300：头圈白化在画（(100,100)）；r2（5357.14，位于路径起点 = 头位）箭头未到达。
    // ppy DrawableSlider：reversearrow 全在折返标记层、头圈之下——箭头先画、被头圈色层盖住。
    const { rec, R } = drawShort(5300);
    const headFill = fills(rec).find((f) => {
      const a = arcBefore(rec, f);
      return f.fillStyle === WHITE_LAYER && Math.abs(a.x - 100) < 1e-6 && Math.abs(a.y - 100) < 1e-6 && Math.abs(a.r - renderedCircleRadius(R)) < 1e-6;
    })!;
    const iFill = rec.calls.indexOf(headFill);
    const arrowTranslate = rec.calls.find((c) => c.m === 'translate' && Math.abs(c.args[0] - 100) < 1e-6 && Math.abs(c.args[1] - 100) < 1e-6)!;
    expect(arrowTranslate).toBeDefined();
    const iArrow = rec.calls.indexOf(arrowTranslate);
    expect(iArrow).toBeLessThan(iFill); // 箭头在头圈色层之前 = 被压盖
  });

  it('editor短段箭头到点独立起爆，M=min(300,D)后消失', () => {
    const { dSlider } = makeShortDerived(), repeats = dSlider.events!.filter(e => e.type === 'repeat');
    const duration = repeats[1].time - repeats[0].time;
    expect(arrowDraws(drawShort(repeats[0].time).rec)).toHaveLength(2);
    expect(arrowDraws(drawShort(repeats[1].time).rec)).toHaveLength(1);
    expect(arrowDraws(drawShort(repeats[1].time + duration + .001).rec)).toHaveLength(0);
  });

  it('editor 层级：未到达尾圈在 tick 点之前（ppy：tail proxied under repeats/ticks）', () => {
    // L 形 fixture t=5600：尾（8214）未到达 → 尾圈 combo at (300,200)（slot 2）在
    // tick 弧（外半径 R/8 的小圆，slot 3）之前画（同位 r1 圈在其后折返槽位，find 命中先画的尾圈）。
    const { derived, dSlider } = makeDerived();
    const R = renderedCircleRadius(derived.circleRadius);
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 5600, 'editor'), dSlider);
    const tailFill = fills(rec).find((f) => {
      const a = arcBefore(rec, f);
      return f.fillStyle === COMBO && Math.abs(a.x - 300) < 1e-6 && Math.abs(a.y - 200) < 1e-6 && Math.abs(a.r - R) < 1e-6;
    })!;
    const firstTick = rec.calls.findIndex((c) => c.m === 'arc' && c.args[2] < derived.circleRadius * 0.3);
    expect(tailFill).toBeDefined();
    expect(firstTick).toBeGreaterThanOrEqual(0);
    expect(rec.calls.indexOf(tailFill)).toBeLessThan(firstTick);
  });

  it('头部返程箭头与头圈解耦：头圈消失后仍绘制至自己节点时间（ppy 对齐）', () => {
    // L 形 fixture：头圈 700 渐隐消失于 5700；t=6070 时 r1(6071)/r2(7142) 箭头均未到
    // 自己节点时间——两支都画（不再随头圈宿主消失）。
    const { derived, dSlider } = makeDerived();
    const rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, 6070, 'editor'), dSlider);
    expect(rotates(rec)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// 4. 官方DefaultReverseArrow：Arrow150 / 300ms呼吸 / 独立Hit爆炸
// ---------------------------------------------------------------------------
describe('DefaultReverseArrow actual glyph and lifecycle', () => {
  const ORIGIN = 5000 - 1200;
  const drawAt = (time: number, mode: RenderMode = 'gameplay', beatAt?: DrawParams['beatAt']) => {
    const { derived, dSlider } = makeDerived(), rec = makeRecordingCtx();
    drawDerivedObject(makeParams(rec, derived, time, mode, beatAt), dSlider);
    return { rec, R: derived.circleRadius };
  };
  it('精确FontAwesome图集矩形、Additive及49:81宽高比', () => {
    const { rec } = drawAt(5000), glyph = arrowFill(rec)!;
    expect(glyph.args.slice(1, 5)).toEqual([742, 696, 49, 81]);
    expect(glyph.args[7] / glyph.args[8]).toBeCloseTo(49 / 81, 10);
    expect(glyph.blend).toBe('lighter');
    expect(strokes(rec).some(s => s.strokeStyle === 'rgba(255,255,255,0.35)')).toBe(false);
  });
  it('Arrow150不乘物件400ms淡入，两模式75ms为0.5、150ms为1', () => {
    for (const mode of ['editor', 'gameplay'] as const) {
      expect(arrowFill(drawAt(ORIGIN + 75, mode).rec)!.globalAlpha).toBeCloseTo(.5, 10);
      expect(arrowFill(drawAt(ORIGIN + 150, mode).rec)!.globalAlpha).toBeCloseTo(1, 10);
    }
  });
  it('自身300ms呼吸，不使用180ms的2→1收缩', () => {
    for (const [after, factor] of [[1, 1 + .3 * (1 - (34 / 35) ** 2)], [35, 1.3], [160, 1.075], [285, 1], [299, 1.0009408], [300, 1]]) {
      const { rec, R } = drawAt(ORIGIN + after);
      expect(arrowSize(rec)).toBeCloseTo(R / .92 * .7 * factor, 8);
    }
  });
  it('呼吸不受beatAt的BPM与拍点原点影响', () => {
    const ordinary = drawAt(ORIGIN + 160);
    const changed = drawAt(ORIGIN + 160, 'gameplay', () => ({ time: 1000, beatLength: 400 }));
    expect(arrowSize(changed.rec)).toBeCloseTo(arrowSize(ordinary.rec), 10);
  });
  it.each(['editor', 'gameplay'] as const)('%s：Hit从J的scale1起，150ms α=.25/scale1.375、240ms仍可见', mode => {
    const { dSlider } = makeDerived(), judgement = dSlider.events!.find(e => e.type === 'repeat')!.time;
    const glyphAt = (time: number) => {
      const rec = drawAt(time, mode).rec;
      return arrowDraws(rec).find(glyph => {
        const before = rec.calls.slice(0, rec.calls.indexOf(glyph));
        const pos = before.filter(call => call.m === 'translate').at(-1)!;
        return Math.abs(pos.args[0] - R1.x) < .001 && Math.abs(pos.args[1] - R1.y) < .001;
      })!;
    };
    const baseHeight = R0 / .92 * .7;
    expect(glyphAt(judgement).args[8]).toBeCloseTo(baseHeight, 8);
    expect(glyphAt(judgement + 150).globalAlpha).toBeCloseTo(.25, 9);
    expect(glyphAt(judgement + 150).args[8]).toBeCloseTo(baseHeight * 1.375, 8);
    expect(glyphAt(judgement + 240).globalAlpha).toBeCloseTo(.04, 9);
    expect(arrowDraws(drawAt(judgement + 300, mode).rec)).toHaveLength(1);
  });
  it('圈仍700ms白化，短段箭头已按自己的D爆炸结束', () => {
    const { dSlider } = makeShortDerived(), repeat = dSlider.events!.find(e => e.type === 'repeat')!;
    const { rec, R } = drawShort(repeat.time + 200);
    const circle = fillsAt(rec, 150, 100).find(f => f.style === WHITE_LAYER && Math.abs(f.r - renderedCircleRadius(R)) < 1e-6);
    expect(circle).toBeDefined(); expect(circle!.alpha).toBeCloseTo(1 - 200 / 700, 9);
    expect(arrowDraws(rec)).toHaveLength(1);
  });
});
