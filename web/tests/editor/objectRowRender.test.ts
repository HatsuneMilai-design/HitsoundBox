// timeline/objectRowRender.ts 测试（记录式 fake ctx，同 renderMode.test.ts 模式）：
// 原皮肤节点与 spinner 保持；滑条身子复用游玩区材质，本站蓝/红高亮保持。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type HitObject, type TimingPointRow } from '@/editor/beatmap/types';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { circleSkin, rgbCss } from '@/editor/playfield/objectSkin';
import { drawTimelineObjectRow, type ObjectRowDrawParams } from '@/editor/timeline/objectRowRender';
import { SliderBodyCache } from '@/editor/playfield/sliderBody';
import { defaultBodyRadius } from '@/editor/playfield/defaultSliderBody';
import { SKIN_VISUAL_SCALE } from '@/editor/playfield/objectSkin';

const bodyGet = vi.spyOn(SliderBodyCache.prototype, 'get');
beforeEach(() => bodyGet.mockReset().mockReturnValue({ canvas: {} as HTMLCanvasElement, minX: -15, minY: -15, width: 100, height: 30 }));
afterEach(() => bodyGet.mockClear());

/** 物件显示色（默认四色；fixture 写的谱面 [Colours] 不用于显示）的深核心 / 环色。 */
const coreOf = (bm: EditorBeatmap, obj: HitObject) => rgbCss(circleSkin(bm.comboColourOf(obj)!, false).core);
const ringOf = (bm: EditorBeatmap, obj: HitObject) => rgbCss(bm.comboColourOf(obj)!);

interface DrawCall {
  m: string;
  args: number[];
  fillStyle?: string | CanvasGradient;
  strokeStyle?: string | CanvasGradient;
  lineWidth?: number;
  globalAlpha?: number;
  font?: string;
}

function makeRecordingCtx() {
  const calls: DrawCall[] = [];
  const gradients: { kind: string; points: number[]; stops: { offset: number; colour: string }[] }[] = [];
  const makeGradient = (kind: string, points: number[]) => {
    const gradient = { kind, points, stops: [] as { offset: number; colour: string }[] };
    gradients.push(gradient);
    return { addColorStop: (offset: number, colour: string) => gradient.stops.push({ offset, colour }) } as unknown as CanvasGradient;
  };
  const ctx = {
    fillStyle: '' as string | CanvasGradient,
    strokeStyle: '' as string | CanvasGradient,
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: '' as string,
    textBaseline: '' as string,
    beginPath: () => calls.push({ m: 'beginPath', args: [] }),
    arc: (...args: number[]) => calls.push({ m: 'arc', args }),
    rect: (...args: number[]) => calls.push({ m: 'rect', args }),
    roundRect: (...args: number[]) => calls.push({ m: 'roundRect', args }),
    fillRect: (...args: number[]) => calls.push({ m: 'fillRect', args, fillStyle: ctx.fillStyle, globalAlpha: ctx.globalAlpha }),
    strokeRect: (...args: number[]) => calls.push({ m: 'strokeRect', args, strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth }),
    moveTo: (...args: number[]) => calls.push({ m: 'moveTo', args }),
    lineTo: (...args: number[]) => calls.push({ m: 'lineTo', args }),
    closePath: () => calls.push({ m: 'closePath', args: [] }),
    fill: () => calls.push({ m: 'fill', args: [], fillStyle: ctx.fillStyle, globalAlpha: ctx.globalAlpha }),
    stroke: () => calls.push({ m: 'stroke', args: [], strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth }),
    fillText: (...args: (string | number)[]) => calls.push({ m: 'fillText', args: args as number[], fillStyle: ctx.fillStyle, font: ctx.font }),
    setLineDash: (...args: number[][]) => calls.push({ m: 'setLineDash', args: args[0] as unknown as number[] }),
    save: () => calls.push({ m: 'save', args: [] }),
    restore: () => calls.push({ m: 'restore', args: [] }),
    translate: (...args: number[]) => calls.push({ m: 'translate', args }),
    drawImage: (_image: unknown, ...args: number[]) => calls.push({ m: 'drawImage', args }),
    createLinearGradient: (...points: number[]) => makeGradient('linear', points),
    createRadialGradient: (...points: number[]) => makeGradient('radial', points),
  };
  return { ctx, calls, gradients, get bodyGradients() { return gradients.filter(g => g.kind === 'linear' && g.points[1] === g.points[3]); } };
}

type Rec = ReturnType<typeof makeRecordingCtx>;

const arcs = (rec: Rec) => rec.calls.filter((c) => c.m === 'arc').map((c) => ({ x: c.args[0], y: c.args[1], r: c.args[2] }));
const strokes = (rec: Rec) => rec.calls.filter((c) => c.m === 'stroke');
const fills = (rec: Rec) => rec.calls.filter((c) => c.m === 'fill');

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
  data.colours.combo = [[255, 96, 96, 255]]; // 谱面自带颜色：2026-10-08 起不用于显示
  const circle = createCircle({ id: 'c1', x: 100, y: 100, time: 1000 });
  const slider = createSlider({
    id: 's1',
    x: 200,
    y: 100,
    time: 2000,
    spanCount: 2,
    curvePoints: [
      { x: 200, y: 100, type: 'L' },
      { x: 300, y: 100 },
    ],
    pixelLength: 100,
  });
  const spinner = createSpinner({ id: 'p1', time: 4000, endTime: 4500 });
  data.hitObjects.push(circle, slider, spinner);
  const bm = new EditorBeatmap(data);
  const derived = new EditorDerivedState(bm);
  const [dCircle, dSlider, dSpinner] = derived.objects;
  return { bm, derived, dCircle, dSlider, dSpinner };
}

const R = 14;
const CY = 50;

function makeParams(
  rec: Rec,
  bm: EditorBeatmap,
  selected: readonly string[] = [],
  focusedPart: ObjectRowDrawParams['focusedPart'] = null,
): ObjectRowDrawParams {
  const sel = new Set(selected);
  return {
    ctx: rec.ctx as unknown as CanvasRenderingContext2D,
    toX: (t) => t / 10, // 1px = 10ms
    laneCy: CY,
    radius: R,
    comboColourOf: (obj) => bm.comboColourOf(obj),
    comboNumberOf: (obj) => {
      const info = bm.comboInfoOf(obj);
      return info ? info.indexInCurrentCombo + 1 : undefined;
    },
    isSelected: (id) => sel.has(id),
    focusedPart,
  };
}

describe('物件行：circle（Playfield 风：深核心 + combo 色环 + combo 数字）', () => {
  it('深核心填充弧 + combo 色环 + 居中数字；位置 = toX(time)', () => {
    const { bm, dCircle } = makeDerived();
    const rec = makeRecordingCtx();
    drawTimelineObjectRow(makeParams(rec, bm), [dCircle]);

    // 核心填充弧（fixture combo1 = rgb(255,96,96)）。
    const arc = arcs(rec).find((a) => Math.abs(a.x - 100) < 1e-6 && Math.abs(a.r - R) < 1e-6);
    expect(arc).toBeDefined();
    expect(fills(rec).some((f) => f.fillStyle === coreOf(bm, dCircle.object))).toBe(true);
    // combo 色环。
    expect(strokes(rec).some((s) => s.strokeStyle === ringOf(bm, dCircle.object))).toBe(true);
    // 数字 1 居中（x=100, y≈laneCy）。
    const text = rec.calls.find((c) => c.m === 'fillText');
    expect(text).toBeDefined();
    expect(text!.args[0]).toBe('1');
    expect(Math.abs((text!.args[1] as number) - 100)).toBeLessThan(1e-6);
    expect(Math.abs((text!.args[2] as number) - (CY + R * 0.04))).toBeLessThan(1e-6);
  });
});

describe('物件行：slider（色带 + 节点圈 + 折返箭头）', () => {
  it('圆头渐变时长身子+原头/折返/尾3节点；箭头时刻和仅头编号保持', () => {
    const { bm, dSlider } = makeDerived();
    const rec = makeRecordingCtx();
    drawTimelineObjectRow(makeParams(rec, bm), [dSlider]);

    // Shared straight path keeps its original endpoints; no rectangular body.
    const end = 200 + 2 * dSlider.spanDuration / 10;
    expect(rec.calls.some(c => c.m === 'strokeRect')).toBe(false);
    expect(rec.calls.filter(c => c.m === 'fillRect')).toHaveLength(0);
    expect(bodyGet).toHaveBeenCalledWith('s1', [{ x: 0, y: 0 }, { x: end - 200, y: 0 }], R / 1.02 / defaultBodyRadius(1) * SKIN_VISUAL_SCALE, bm.comboColourOf(dSlider.object), undefined, undefined, 'default', undefined);
    expect(rec.calls.filter(c => c.m === 'drawImage')).toHaveLength(1);

    // 3 节点圈（头 200 / 折返 200+sd/10 / 尾 200+2sd/10）。
    const nodeArcs = arcs(rec).filter((a) => Math.abs(a.r - R) < 1e-6);
    expect(nodeArcs).toHaveLength(3);
    expect(Math.abs(nodeArcs[0].x - 200)).toBeLessThan(1e-6);
    const sd10 = dSlider.spanDuration / 10;
    expect(Math.abs(nodeArcs[1].x - (200 + sd10))).toBeLessThan(1e-3);
    expect(Math.abs(nodeArcs[2].x - (200 + 2 * sd10))).toBeLessThan(1e-3);

    // 折返箭头：折返圈位置一条白色填充折线（▶ 右向——最右顶点 = 尖端在圆心右侧）。
    const arrowFill = fills(rec).find((f) => f.fillStyle === 'rgba(255,255,255,0.95)');
    expect(arrowFill).toBeDefined();
    // 箭头多边形顶点（折返圈 arc 之后的 moveTo/lineTo 序列）：尖端 maxX − cx >  shaft 左缘 |minX − cx|。
    const repeatX = 200 + sd10;
    const repeatArcIdx = rec.calls.findIndex(
      (c, i) => i > 0 && c.m === 'arc' && Math.abs(c.args[0] - repeatX) < 1e-3,
    );
    expect(repeatArcIdx).toBeGreaterThan(0);
    const verts = rec.calls
      .slice(repeatArcIdx)
      .filter((c) => c.m === 'moveTo' || c.m === 'lineTo')
      .map((c) => c.args[0]);
    const dxs = verts.map((x) => x - repeatX);
    expect(Math.max(...dxs)).toBeGreaterThan(Math.abs(Math.min(...dxs))); // 尖端在右 = ▶
    // 仅头有数字（fillText 只出现一次；fixture 中滑条是第 2 个 combo → '2'）。
    const texts = rec.calls.filter((c) => c.m === 'fillText');
    expect(texts).toHaveLength(1);
    expect(texts[0].args[0]).toBe('2');
  });
});

describe('物件行：选中复刻（蓝虚线环 / 聚焦红环 / 色带描边）', () => {
  it('选中 circle：蓝虚线环 #4da3ff r×1.2 dash[6,4] 线宽 2', () => {
    const { bm, dCircle } = makeDerived();
    const rec = makeRecordingCtx();
    drawTimelineObjectRow(makeParams(rec, bm, [dCircle.object.id]), [dCircle]);

    const ring = arcs(rec).find((a) => Math.abs(a.r - R * 1.2) < 1e-6);
    expect(ring).toBeDefined();
    expect(rec.calls.some((c) => c.m === 'setLineDash' && c.args[0] === 6 && c.args[1] === 4)).toBe(true);
    expect(strokes(rec).some((s) => s.strokeStyle === '#4da3ff' && s.lineWidth === 2)).toBe(true);
  });

  it('选中 slider：3 节点蓝虚线环 + 色带蓝描边', () => {
    const { bm, dSlider } = makeDerived();
    const rec = makeRecordingCtx();
    drawTimelineObjectRow(makeParams(rec, bm, [dSlider.object.id]), [dSlider]);

    const rings = arcs(rec).filter((a) => Math.abs(a.r - R * 1.2) < 1e-6);
    expect(rings).toHaveLength(3);
    expect(bodyGet.mock.calls[0][4]).toBe('#4da3ff');
  });

  it('聚焦节点：该节点红实线环（不画蓝虚线），其余节点蓝虚线', () => {
    const { bm, dSlider } = makeDerived();
    const rec = makeRecordingCtx();
    drawTimelineObjectRow(
      makeParams(rec, bm, [dSlider.object.id], { objectId: dSlider.object.id, kind: 'nodes', nodeIndices: [1] }),
      [dSlider],
    );

    // 红环 r = R+3 在折返位置（x = 200 + sd/10）。
    const redRing = arcs(rec).find((a) => Math.abs(a.r - (R + 3)) < 1e-6);
    expect(redRing).toBeDefined();
    expect(Math.abs(redRing!.x - (200 + dSlider.spanDuration / 10))).toBeLessThan(1e-3);
    expect(strokes(rec).some((s) => s.strokeStyle === 'rgba(255,68,68,0.95)')).toBe(true);
    // 蓝虚线只剩头/尾 2 个。
    expect(arcs(rec).filter((a) => Math.abs(a.r - R * 1.2) < 1e-6)).toHaveLength(2);
  });

  it('身子聚焦：色带红描边（节点仍蓝虚线）', () => {
    const { bm, dSlider } = makeDerived();
    const rec = makeRecordingCtx();
    drawTimelineObjectRow(
      makeParams(rec, bm, [dSlider.object.id], { objectId: dSlider.object.id, kind: 'body' }),
      [dSlider],
    );
    expect(bodyGet.mock.calls[0][4]).toBe('rgba(255,68,68,0.95)');
    expect(arcs(rec).filter((a) => Math.abs(a.r - R * 1.2) < 1e-6)).toHaveLength(3);
  });
});

describe('物件行：spinner（窄深色轨道 + 头尾圈）', () => {
  it('深色时长轨道 + Playfield 风圆圈（无数字）；选中 → 圈环 + 轨道边变蓝', () => {
    const { bm, dSpinner } = makeDerived();
    const rec = makeRecordingCtx();
    drawTimelineObjectRow(makeParams(rec, bm, [dSpinner.object.id]), [dSpinner]);

    const band = rec.calls.find((c) => c.m === 'fillRect');
    expect(band).toBeDefined();
    expect(band!.fillStyle).toBe(coreOf(bm, dSpinner.object));
    expect(Math.abs(band!.args[0] - 400)).toBeLessThan(1e-6);
    expect(rec.calls.some((c) => c.m === 'fillText')).toBe(false);
    expect(arcs(rec).some((a) => Math.abs(a.r - R * 1.2) < 1e-6)).toBe(true);
    expect(rec.calls.find((c) => c.m === 'strokeRect')?.strokeStyle).toBe('#4da3ff');
  });

  it('头尾各一个圆圈（2026-10-10 用户定）；选中时只有尾圈带蓝虚线环', () => {
    const { bm, dSpinner } = makeDerived();
    const body = (rec: ReturnType<typeof makeRecordingCtx>) => arcs(rec).filter((a) => Math.abs(a.r - R) < 1e-6 || a.r < R);
    const plain = makeRecordingCtx();
    drawTimelineObjectRow(makeParams(plain, bm, []), [dSpinner]);
    const xs = new Set(body(plain).map((a) => Math.round(a.x)));
    expect(xs.has(400)).toBe(true);
    expect(xs.has(450)).toBe(true);
    expect(arcs(plain).some((a) => Math.abs(a.r - R * 1.2) < 1e-6)).toBe(false);

    const sel = makeRecordingCtx();
    drawTimelineObjectRow(makeParams(sel, bm, [dSpinner.object.id]), [dSpinner]);
    const rings = arcs(sel).filter((a) => Math.abs(a.r - R * 1.2) < 1e-6);
    expect(rings).toHaveLength(1);
    expect(Math.round(rings[0].x)).toBe(450);
  });
});
