// 详细时间轴物件行渲染（2026-10-07 用户定，纯函数可单测）：
// 物件样式复刻 Playfield（2026-10-08 扁平皮肤，见 playfield/objectSkin.ts）——圆圈 = 深核心 +
// combo 色环 + 白色 combo 数字（circle/滑条头；spinner 无数字）；滑条身子复用游玩区直线路径材质 +
// 头/折返/尾节点圈（折返与尾圈固定用 hitcircle，不因隐藏滑条尾的 sliderendcircle 而不可见；折返圈内置白色右向箭头，时间轴统一向右）；
// spinner = 默认皮肤窄深色轨道 / 自定义皮肤复用滑条身子材质 + 头尾圈（选中只有尾圈带蓝虚线环）。
// 选中复刻 Playfield：circle/spinner 一个蓝虚线环；滑条全节点蓝虚线环 + 色带蓝描边；
// 聚焦部位（整选后二次点/Tab）= 红环（该节点不画蓝虚线）/ 色带红描边（身子聚焦）。
// 行内无重叠命中问题，故不做 Playfield 的「过点让位」——时间轴上环始终随选中显示。

import type { HitObject } from '../beatmap/types';
import type { DerivedObject } from '../playfield/derivedState';
import { NUMBER_FONT_SCALE, type BitmapNumberFont } from '../playfield/numberFont';
import { FOCUS_RED_RIM, SELECTION_BLUE } from '../playfield/objectRenderer';
import { circleSkin, rgbCss, SKIN_VISUAL_SCALE } from '../playfield/objectSkin';
import type { CustomSkinRenderer } from '../skin/skinRenderer';
import { drawTimelineSliderBody, type TimelineSliderBodyStyle } from './timelineSliderBody';

export interface ObjectRowDrawParams extends TimelineSliderBodyStyle {
  skin?: CustomSkinRenderer | null;
  ctx: CanvasRenderingContext2D;
  /** 时间 → 行内 x。 */
  toX: (t: number) => number;
  /** 物件行中线 y。 */
  laneCy: number;
  /** 圆圈半径（由行高决定）。 */
  radius: number;
  comboColourOf(obj: HitObject): [number, number, number] | undefined;
  /** combo 数字（circle 与滑条头；spinner 无 → undefined）。 */
  comboNumberOf(obj: HitObject): number | undefined;
  isSelected(id: string): boolean;
  /** 部位聚焦：节点集合（各自红环）或身子（色带红描边）。 */
  focusedPart?: { objectId: string; kind: 'nodes'; nodeIndices: number[] } | { objectId: string; kind: 'body' } | null;
  /** combo 数字位图字体（缺省 fillText 回退）。 */
  numberFont?: BitmapNumberFont | null;
}

const FALLBACK_COLOUR: [number, number, number] = [255, 102, 171]; // 默认 Combo1（与 combo.ts 一致）

/** Playfield 风圆圈：深核心 + combo 色环 + 可选白色 combo 数字（位图 sprite / fillText 回退）。 */
export function drawRowCircle(
  ctx: CanvasRenderingContext2D,
  x: number,
  cy: number,
  radius: number,
  colour: [number, number, number],
  number: number | undefined,
  numberFont: BitmapNumberFont | null | undefined,
  customSkin?: CustomSkinRenderer | null,
  role = 'hitcircle',
): void {
  const skin = circleSkin(colour, false);
  // Timeline radius already describes its layout, independent of playfield CS/default padding.
  const textureRadius = radius * SKIN_VISUAL_SCALE;
  const specific = role !== 'hitcircle' && customSkin?.has(role);
  const base = specific ? role : 'hitcircle';
  if (!customSkin?.draw(ctx, base, x, cy, textureRadius, colour)) {
    ctx.fillStyle = rgbCss(skin.core);
    ctx.beginPath();
    ctx.arc(x, cy, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  const drawOverlay = () => {
    if (customSkin?.draw(ctx, `${base}overlay`, x, cy, textureRadius)) return;
    if (specific) return;
    const ring = Math.max(2, radius * 0.18);
    ctx.strokeStyle = rgbCss(skin.ring);
    ctx.lineWidth = ring;
    ctx.beginPath();
    ctx.arc(x, cy, radius - ring / 2, 0, Math.PI * 2);
    ctx.stroke();
  };
  if (!customSkin || !customSkin.config.overlayAboveNumber) drawOverlay();

  if (number !== undefined) {
    if (customSkin?.drawNumber(ctx, number, x, cy, textureRadius)) {
      // Imported digit artwork keeps its original colours.
    } else if (numberFont) {
      numberFont.drawNumber(ctx, number, x, cy, radius * NUMBER_FONT_SCALE, '#ffffff');
    } else {
      ctx.fillStyle = '#ffffff';
      ctx.font = `bold ${Math.round(radius * NUMBER_FONT_SCALE)}px "Trebuchet MS", "Segoe UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(number), x, cy + radius * 0.04);
    }
  }
  if (customSkin?.config.overlayAboveNumber) drawOverlay();
}

/** 折返圈内置白色右向箭头（时间轴统一向右；带弱白发光描边，同 Playfield 箭头观感）。 */
function drawRowArrow(ctx: CanvasRenderingContext2D, x: number, cy: number, radius: number, skin?: CustomSkinRenderer | null): void {
  if (skin?.draw(ctx, 'reversearrow', x, cy, radius * SKIN_VISUAL_SCALE)) return;
  const s = radius * 0.62;
  const w = s * 0.52;
  ctx.beginPath();
  ctx.moveTo(x - s * 0.6, cy - w * 0.5);
  ctx.lineTo(x + s * 0.1, cy - w * 0.5);
  ctx.lineTo(x + s * 0.1, cy - w);
  ctx.lineTo(x + s * 0.75, cy);
  ctx.lineTo(x + s * 0.1, cy + w);
  ctx.lineTo(x + s * 0.1, cy + w * 0.5);
  ctx.lineTo(x - s * 0.6, cy + w * 0.5);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255,255,255,0.95)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = Math.max(1, radius * 0.08);
  ctx.stroke();
}

/** 蓝虚线选中环（与 Playfield 同款：#4da3ff、r×1.2、dash [6,4]、线宽 2）。 */
function strokeSelectionRing(ctx: CanvasRenderingContext2D, x: number, cy: number, radius: number): void {
  ctx.beginPath();
  ctx.arc(x, cy, radius * 1.2, 0, Math.PI * 2);
  ctx.setLineDash([6, 4]);
  ctx.strokeStyle = SELECTION_BLUE;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.setLineDash([]);
}

/** 聚焦部位红环（与 Playfield 同色；实线、比蓝环略大）。 */
function strokeFocusRing(ctx: CanvasRenderingContext2D, x: number, cy: number, radius: number): void {
  ctx.beginPath();
  ctx.arc(x, cy, radius + 3, 0, Math.PI * 2);
  ctx.strokeStyle = FOCUS_RED_RIM;
  ctx.lineWidth = Math.max(2, radius * 0.16);
  ctx.stroke();
}

/** spinner 原时长色带：填充 + 可选描边。滑条时长身子独立绘制。 */
function drawRowBand(
  ctx: CanvasRenderingContext2D,
  x0: number,
  x1: number,
  laneCy: number,
  halfHeight: number,
  fillStyle: string,
  alpha: number,
  borderStyle: string | null,
): void {
  const w = Math.max(2, x1 - x0);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = fillStyle;
  ctx.fillRect(x0, laneCy - halfHeight, w, halfHeight * 2);
  ctx.globalAlpha = 1;
  if (borderStyle) {
    ctx.strokeStyle = borderStyle;
    ctx.lineWidth = 2;
    ctx.strokeRect(x0, laneCy - halfHeight, w, halfHeight * 2);
  }
}

/** 绘制物件行（调用方先经 queryObjectsInWindow 取窗口物件；升序 = 晚物件压早物件）。 */
export function drawTimelineObjectRow(p: ObjectRowDrawParams, objects: readonly DerivedObject[]): void {
  const { ctx, toX, laneCy, radius } = p;
  for (const d of objects) {
    const obj = d.object;
    const colour = p.comboColourOf(obj) ?? FALLBACK_COLOUR;
    const selected = p.isSelected(obj.id);
    const focused = p.focusedPart && p.focusedPart.objectId === obj.id ? p.focusedPart : null;
    const x0 = toX(obj.time);
    const x1 = toX(d.endTime);

    if (obj.kind === 'circle') {
      drawRowCircle(ctx, x0, laneCy, radius, colour, p.comboNumberOf(obj), p.numberFont, p.skin);
      if (selected) strokeSelectionRing(ctx, x0, laneCy, radius);
      continue;
    }

    if (obj.kind === 'spinner') {
      // 自定义皮肤复用滑条身子材质（与滑条同样式）；默认皮肤保持窄深色轨道。
      // 头尾两个圈（spinner 无 combo 数字；2026-10-10 用户定：头尾都有圈，选中只在尾圈画蓝虚线环）。
      if (p.skin) {
        drawTimelineSliderBody(ctx, obj.id, x0, x1, laneCy, radius, colour, p, selected ? SELECTION_BLUE : null);
      } else {
        drawRowBand(ctx, x0, x1, laneCy, radius * 0.62, rgbCss(circleSkin(colour, false).core), 1, selected ? SELECTION_BLUE : rgbCss(colour));
      }
      drawRowCircle(ctx, x1, laneCy, radius, colour, undefined, undefined, p.skin);
      drawRowCircle(ctx, x0, laneCy, radius, colour, undefined, undefined, p.skin);
      if (selected) strokeSelectionRing(ctx, x1, laneCy, radius);
      continue;
    }

    // Shared playfield material on a straight time path; row nodes stay intact.
    const bandBorder = selected ? (focused?.kind === 'body' ? FOCUS_RED_RIM : SELECTION_BLUE) : null;
    drawTimelineSliderBody(ctx, obj.id, x0, x1, laneCy, radius, colour, p, bandBorder);
    for (let i = 0; i <= obj.spanCount; i++) {
      const x = toX(obj.time + i * d.spanDuration);
      // 时间轴折返与尾圈固定走 hitcircle（+ hitcircleoverlay），不使用 sliderendcircle，
      // 确保游玩隐藏滑条尾的自定义皮肤（如 1x1 透明 sliderendcircle）在时间轴上仍可见滑条尾圆圈。
      const role = i === 0 ? 'sliderstartcircle' : 'hitcircle';
      drawRowCircle(ctx, x, laneCy, radius, colour, i === 0 ? p.comboNumberOf(obj) : undefined, p.numberFont, p.skin, role);
      if (i > 0 && i < obj.spanCount) drawRowArrow(ctx, x, laneCy, radius, p.skin);
      if (selected && focused?.kind === 'nodes' && focused.nodeIndices.includes(i)) strokeFocusRing(ctx, x, laneCy, radius);
      else if (selected) strokeSelectionRing(ctx, x, laneCy, radius);
    }
  }
}
