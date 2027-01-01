// 游玩区物件绘制：全部为 f(currentTime) 的纯绘制函数（给定时刻 → 画面）。
// 时间语义对照 ppy DrawableOsuHitObject / DrawableHitCircle（SuppressHitAnimations 编辑器语义）。
// 2026-10-06 圆圈两层结构与两模式动画统一（规格；历经多轮修订，以本注释为准）：
// - 所有圆圈（物件/滑条头/折返/尾）= 两层结构：hitcircle 色层 + hitcircleoverlay 环，
//   绘制顺序 = 色层 → 数字 → 环（ppy overlayAboveNumber）。
//   **2026-10-08 扁平皮肤（颜色 / 线宽见 objectSkin.ts）**：色层 = 深核心、环 = combo 色、数字白；
//   editor 过点 = 浅核心 + 白环 + 深数字；approach circle = combo 色细环；滚动球 = 0.9R 实心纯白；
//   滑条身 = 深核心 + combo 色边；spinner = 深核心盘 + combo 色外环 + 白进度弧。
// - 到达节奏点之前两模式显示完全相同：同样的 fadeIn 斜坡淡入 + 同样的 approach circle
//   缩圈（preempt 内 4R→1R，alpha 在 min(2×fadeIn, preempt) 内升到 0.9）；
//   可见窗两模式统一 [time−preempt, endTime+700]；时间倒序绘制 = 早物件压晚物件
//   （osu! 哲学；滑条内节点圈同序：晚节点先画、早节点在上）。
// - gameplay 到达后：每个节点圈（头@time、折返 i@time+i×spanDuration、尾@endTime）在
//   各自节奏点起爆——**两层小炸**（scale = 1+HIT_LAYER_SCALE(0.15)×easeOutQuad(p)，终值
//   1.15R）+ 渐隐（alpha = 1−p）+ 数字纯渐隐（不放大）；**无独立爆炸件**（白色闪光核心、
//   combo 色薄外环、combo 色大爆炸球 0.8R→2R 均已移除）；HIT_FADE=240ms。
// - editor 到达后：节点独立计时——各节点圈到各自节点时间才白化 + EDITOR_FADE_MS(700)
//   统一渐隐（圆圈/spinner/头/折返/尾全 700）；body 两模式同曲线
//   （sliderBodyAlphaAt：[time−preempt, endTime+240]）；tick 两模式同 ppy DrawableSliderTick
//   （逐个出现、球心经过即放大淡出，见 sliderTick.ts）；editor 滑条内层级（自底向上）：
//   节点圈继续独立白化；折返箭头使用lazer自己的150ms淡入、300ms呼吸与min(300,span)命中动画。
//   Legacy箭头在头base之上、头overlay/数字之下；Default箭头保留repeat层。球（0.9R、实心纯白、
//   白球无描边；2026-11-07 增加 lazer Argon 跟随圈，位于白球之下）；头 approach 环回弹（1R 经 100ms easeOutQuad 到 1.1R，≤1.2R）
//   随头节点渐隐；滚动球两模式统一。
// - 折返箭头（两模式）：按RepeatIndex身份计算预见窗，不按两端距离推测哪边是头侧。
//   两模式均采用正常Hit分支的爆炸；不是lazer编辑器默认“显示命中标记”的隐藏箭头分支。
// 模式装饰（选中蓝虚线环/聚焦红环/身 rim 高亮，两模式统一）由 drawPlayfieldDecorations
// 绘制（「当前时间命中」呼吸金环、滑条控制点红点、hover 白环均已按规格删除）。

import type { HitObject } from '../beatmap/types';
import { stackOffset } from '../core/stacking';
import { positionAt, type Vec2 } from '../objects/sliderPath';
import type { DerivedObject } from './derivedState';
import { NUMBER_FONT_SCALE, type BitmapNumberFont } from './numberFont';
import { circleSkin, rgbCss, SKIN_APPROACH_WIDTH, SKIN_RING_WIDTH, SKIN_VISUAL_SCALE } from './objectSkin';
import { renderedCircleRadius } from './circleSize';
import type { SliderBodyCache } from './sliderBody';
import type { LegacyBodyRasterOptions } from './legacySliderBody';
import { SLIDER_BODY_RADIUS_FACTOR } from './sliderBody';
import { sliderNodePositions } from './sliderParts';
import { sliderTickPreempt, sliderTickStateAt, TICK_RADIUS_FACTOR } from './sliderTick';
import { sliderFollowCircleStateAt, sliderPathProgressAt } from './sliderFollowCircle';
import { sliderRepeatStateAt, type LegacyRepeatMemory, type SliderRepeatState } from './sliderRepeat';
import { defaultReverseArrowAtlas, DEFAULT_ARROW_GLYPH } from './defaultReverseArrow';
import { repeatDimmingAt, repeatTextureRegion } from './repeatDimming';
import type { CustomSkinRenderer } from '../skin/skinRenderer';
import { drawCircleOffscreenHighlight, type SliderHighlightEndpoint } from './offscreenHighlight';

/** 渲染模式：gameplay = 游玩动画（现状）；editor = 编辑器常显。 */
export type RenderMode = 'gameplay' | 'editor';

export interface DrawParams {
  bodyRasterOptions?: LegacyBodyRasterOptions;
  /** Optional preloaded default glyph atlas; otherwise use the shared browser resource. */
  reverseArrowAtlas?: CanvasImageSource | null;
  skin?: CustomSkinRenderer | null;
  ctx: CanvasRenderingContext2D;
  time: number;
  preempt: number;
  fadeIn: number;
  /** 圆圈半径（osu!px）。 */
  radius: number;
  /** circleScale（堆叠偏移用）。 */
  scale: number;
  bodyCache: SliderBodyCache;
  comboColourOf(obj: HitObject): [number, number, number] | undefined;
  comboNumberOf(obj: HitObject): number | undefined;
  /** 渲染模式；缺省 gameplay（旧调用点行为不变）。 */
  mode?: RenderMode;
  /**
   * 兼容原渲染调用方的拍点查询；折返箭头动画不再取拍点，按自身300ms循环。
   */
  beatAt?: (time: number) => { time: number; beatLength: number };
  /**
   * 滑条身 rim 描边色覆盖（2026-10-07 选中高亮：整选 = 蓝 / 身子聚焦 = 红，直接变色，
   * 不叠层）；返回 null/undefined = 默认白 rim。
   */
  bodyRimStyleOf?: (obj: HitObject) => string | null | undefined;
  /**
   * combo 数字位图字体：存在 → 图集 sprite 绘制；
   * null/缺省 → fillText 回退（Trebuchet）。
   */
  numberFont?: BitmapNumberFont | null;
  /**
   * 选中蓝虚线环的绘制方法（2026-10-11 全选卡顿）：缺省 = 矢量描边（strokeSelectionRing）；
   * PlayfieldCanvas 注入预渲染精灵盖章（selectionRingSprite，对齐 lazer 每物件一个 RingPiece 四边形），
   * 全选 645 物件 889 环每帧 13ms → 3ms、像素一致。
   */
  drawSelectionRing?: (ctx: CanvasRenderingContext2D, x: number, y: number, radius: number) => void;
  /** Returns true when a hitobject crosses ppy's 4:3 gameplay screen bounds. */
  isOffscreen?: (obj: HitObject) => boolean;
  /** Renders a unified semi-transparent red silhouette over an offscreen slider without double-blending. */
  drawSliderOffscreenHighlight?: (
    ctx: CanvasRenderingContext2D,
    path: readonly Vec2[],
    visualRadius: number,
    hasSkin: boolean,
    alpha: number,
    endpoints: readonly SliderHighlightEndpoint[],
  ) => void;
  /** 整体不透明度系数（放置预览等复用当前皮肤渲染时用；缺省 1）。 */
  alphaScale?: number;
  /** 隐藏缩圈（放置预览用；缺省 false）。 */
  suppressApproachCircle?: boolean;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

const FALLBACK_COLOUR: [number, number, number] = [255, 102, 171]; // 默认 Combo1（与 combo.ts 一致）

/** 命中粒子爆炸时长（gameplay）：命中帧起 240ms。 */
export const HIT_FADE = 240;
/** gameplay 爆炸中 combo 数字的渐隐时长（ms；独立于两层 240ms 缩放渐隐——2026-10-06 用户定）。 */
export const NUMBER_FADE_MS = 65;
/** 爆炸窗内 hitcircle/overlay 两层同步放大量（scale = 1 + 0.4×easeOutQuad(p)，
 *  终值 1.4R = 当前 CS 物件大小 ×1.4（2026-10-06 用户定）；缓动由快到慢；数字不放大）。
 *  命中爆炸已精简 = 两层小炸 + 数字渐隐，无独立爆炸件（白闪核心/combo 薄外环/大球不再）。 */
export const HIT_LAYER_SCALE = 0.4;
/** editor 模式物件渐隐时长：圆圈/spinner/滑条头/折返/尾统一 700ms（从各自节奏点开始）。 */
export const EDITOR_FADE_MS = 700;

/** approach 环回弹目标半径倍数（editor 到达后；比圆圈稍大，≤1.2R 上限内取 1.1R）。 */
export const APPROACH_BOUNCE_TARGET = 1.1;
/** approach 环回弹过渡时长（ms，easeOutQuad）。 */
export const APPROACH_BOUNCE_MS = 100;

/** DefaultReverseArrow's 0.35 * OBJECT_DIMENSIONS = 0.7 * judgement radius box. */
export const ARROW_SIZE_FACTOR = 0.7;

/** editor 模式到达节奏点后的过点标记色（circleSkin 据此切换为浅核心 + 白环 + 深数字）。 */
const EDITOR_PASSED_WHITE: [number, number, number] = [255, 255, 255];

function easeOutQuad(p: number): number {
  return 1 - (1 - p) * (1 - p);
}

function modeOf(p: DrawParams): RenderMode {
  return p.mode ?? 'gameplay';
}

/** 物件本体 alpha（gameplay）：fadeIn 淡入 → 1 → endTime 后 700ms 淡出。 */
export function alphaAt(time: number, startTime: number, endTime: number, preempt: number, fadeIn: number): number {
  if (time < startTime) return clamp01((time - (startTime - preempt)) / fadeIn);
  return clamp01(1 - (time - endTime) / 700);
}

/**
 * 滑条 body/tick alpha（两模式统一，2026-10-06 层级语义）：fadeIn 斜坡 → 1 →
 * [endTime, endTime+HIT_FADE(240)] 内淡出至 0（随尾圈爆炸窗结束同步消失）。
 * 圆圈物件的 700ms 淡出（alphaAt）不变——这条曲线只服务滑条 body/tick。
 */
export function sliderBodyAlphaAt(time: number, startTime: number, endTime: number, preempt: number, fadeIn: number): number {
  if (time < startTime) return clamp01((time - (startTime - preempt)) / fadeIn);
  return clamp01(1 - (time - endTime) / HIT_FADE);
}

/**
 * 物件本体 alpha（editor 模式）：
 * - t < time（到达前）：与 gameplay 完全相同的 fadeIn 斜坡（可见起点 = time − preempt）；
 * - t ≥ endTime 起 EDITOR_FADE_MS(700) 渐隐：alpha = clamp01(1 − (t − endTime)/700)
 *   （击打区间 [time, endTime) 内自然为 1；圆圈/spinner/滑条节点统一 700——
 *   滑条 body 例外，走 sliderBodyAlphaAt 的 240）。
 */
export function editorAlphaAt(time: number, startTime: number, endTime: number, preempt: number, fadeIn: number): number {
  if (time < startTime) return clamp01((time - (startTime - preempt)) / fadeIn);
  return clamp01(1 - (time - endTime) / EDITOR_FADE_MS);
}

/**
 * approach circle（两模式统一到达前；editor 到达后回弹）：
 * - t < startTime（两模式完全相同）：preempt 内 scale 4→1，alpha 在
 *   min(2×fadeIn, preempt) 内升到 0.9；
 * - t ≥ startTime：gameplay 命中帧即消失；editor 经 APPROACH_BOUNCE_MS(100ms)
 *   easeOutQuad 回弹到 APPROACH_BOUNCE_TARGET(1.1R)，随后随物件 editor 渐隐
 *   （objAlpha）一起淡出消失。
 */
function drawApproachCircle(
  p: DrawParams,
  x: number,
  y: number,
  startTime: number,
  objAlpha: number,
  combo: [number, number, number],
): void {
  if (p.suppressApproachCircle) return;
  const t = p.time;
  const sinceAppear = t - (startTime - p.preempt);
  if (sinceAppear < 0) return;

  let scale: number;
  let alpha: number;
  if (t < startTime) {
    scale = 1 + 3 * (1 - clamp01(sinceAppear / p.preempt));
    alpha = clamp01(sinceAppear / Math.min(2 * p.fadeIn, p.preempt)) * 0.9;
  } else {
    if (modeOf(p) !== 'editor') return; // gameplay：命中帧即消失
    const b = easeOutQuad(clamp01((t - startTime) / APPROACH_BOUNCE_MS));
    scale = 1 + (APPROACH_BOUNCE_TARGET - 1) * b;
    alpha = objAlpha * 0.9;
  }
  if (alpha <= 0) return;

  const { ctx } = p;
  ctx.globalAlpha = alpha;
  if (p.skin?.draw(ctx, 'approachcircle', x, y, p.radius, combo, scale)) {
    ctx.globalAlpha = 1;
    return;
  }
  ctx.strokeStyle = rgbCss(combo);
  ctx.lineWidth = Math.max(1.5, p.radius * SKIN_APPROACH_WIDTH);
  ctx.beginPath();
  ctx.arc(x, y, renderedCircleRadius(p.radius, !!p.skin) * scale, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;
}

/**
 * hitcircleoverlay（上层）：圆环（2026-10-06 去掉外圈黑色阴影边；2026-10-08 扁平皮肤：环色 = combo 色，
 * editor 过点 = 白，线宽 SKIN_RING_WIDTH×R）。默认环外缘略大于现有条身半径；
 * 自定义皮肤保留原R。只调整外径，原线宽、颜色与数字尺寸保持。
 * layerScale：爆炸窗内与色层同步放大（半径与线宽等比；默认 1 = 不缩放）。
 */
function strokeHitcircleOverlay(p: DrawParams, x: number, y: number, ring: [number, number, number], layerScale = 1): void {
  const { ctx, radius } = p;
  const r = renderedCircleRadius(radius, !!p.skin) * layerScale;

  ctx.strokeStyle = rgbCss(ring);
  ctx.lineWidth = Math.max(1.5, radius * layerScale * SKIN_RING_WIDTH);
  ctx.beginPath();
  ctx.arc(x, y, r - ctx.lineWidth / 2, 0, Math.PI * 2);
  ctx.stroke();
}

/** editor 模式到达节奏点后 = 过点标记（EDITOR_PASSED_WHITE → 浅核心白环皮肤）；其余情形 = 物件 combo 色。 */
function circleLayerColour(p: DrawParams, startTime: number, combo: [number, number, number]): [number, number, number] {
  return modeOf(p) === 'editor' && p.time >= startTime ? EDITOR_PASSED_WHITE : combo;
}

/**
 * 圆圈本体两层结构（ppy LegacyMainCirclePiece 对齐）：hitcircle 色层（可改色实心）→
 * **连击数字** → hitcircleoverlay（白环 + 阴影；ppy overlayAboveNumber——白环压数字，
 * 阴影随 overlay 在数字之上）。
 * layerScale：爆炸窗内两层（色层/阴影/白环）同步放大用；**数字始终不放大**
 * （font 字号与绘制位置用基准半径）。
 */
function drawHitCircleBody(
  p: DrawParams,
  x: number,
  y: number,
  colour: [number, number, number],
  comboNumber: number | undefined,
  alpha: number,
  layerScale = 1,
  numberAlpha?: number,
  role = 'hitcircle',
  layers: 'all' | 'base' | 'overlay' = 'all',
): void {
  const { ctx, radius } = p;
  const skin = circleSkin(colour, colour === EDITOR_PASSED_WHITE);
  ctx.globalAlpha = alpha;

  // 下层：hitcircle 色层（combo 色 / editor 到达后纯白；爆炸窗内随 layerScale 放大）。
  const specific = role !== 'hitcircle' && p.skin?.has(role);
  const base = specific ? role : 'hitcircle';
  if (layers !== 'overlay' && !p.skin?.draw(ctx, base, x, y, radius, colour, layerScale)) {
    ctx.fillStyle = rgbCss(skin.core);
    ctx.beginPath();
    ctx.arc(x, y, renderedCircleRadius(radius, !!p.skin) * layerScale, 0, Math.PI * 2);
    ctx.fill();
  }
  if (layers === 'base') { ctx.globalAlpha = 1; return; }
  const drawOverlay = () => {
    if (p.skin?.draw(ctx, `${base}overlay`, x, y, radius, undefined, layerScale)) return;
    // A specific slider endpoint without its own overlay intentionally has no overlay.
    if (!specific) strokeHitcircleOverlay(p, x, y, skin.ring, layerScale);
  };
  if (p.skin && !p.skin.config.overlayAboveNumber) drawOverlay();

  // 连击数字（ppy：数字先于 overlay——被白环/阴影压在下；
  // gameplay 爆炸时数字渐隐独立为 65ms，经 numberAlpha 传入）。
  // combo 位图字体存在时走 sprite（数字不放大，字号/位置用基准半径），否则 fillText 回退。
  if (comboNumber !== undefined && (numberAlpha === undefined || numberAlpha > 0)) {
    ctx.globalAlpha = numberAlpha ?? alpha;
    if (p.skin?.drawNumber(ctx, comboNumber, x, y, radius)) {
      ctx.globalAlpha = alpha;
    } else if (p.numberFont) {
      ctx.globalAlpha = numberAlpha ?? alpha;
      p.numberFont.drawNumber(ctx, comboNumber, x, y, radius * NUMBER_FONT_SCALE, skin.number);
      ctx.globalAlpha = alpha;
    } else {
      if (numberAlpha !== undefined) ctx.globalAlpha = numberAlpha;
      ctx.fillStyle = skin.number;
      ctx.font = `bold ${Math.round(radius * NUMBER_FONT_SCALE)}px "Trebuchet MS", "Segoe UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(comboNumber), x, y + radius * 0.04);
      if (numberAlpha !== undefined) ctx.globalAlpha = alpha;
    }
  }

  // 上层：hitcircleoverlay（环；随色层同步放大）。
  if (!p.skin || p.skin.config.overlayAboveNumber) drawOverlay();

  ctx.globalAlpha = 1;
}

/** 端点圈（尾/折返）：整半径两层结构，无数字（自定义皮肤按 ppy SliderTailHitCircle 共用 sliderendcircle，缺省回退 hitcircle）。 */
function drawEndpointCircle(p: DrawParams, x: number, y: number, colour: [number, number, number], alpha: number, layerScale = 1, role = 'sliderendcircle'): void {
  const { ctx, radius } = p;
  const skin = circleSkin(colour, colour === EDITOR_PASSED_WHITE);
  ctx.globalAlpha = alpha;

  const specific = role !== 'hitcircle' && p.skin?.has(role);
  const base = specific ? role : 'hitcircle';
  if (!p.skin?.draw(ctx, base, x, y, radius, colour, layerScale)) {
    ctx.fillStyle = rgbCss(skin.core);
    ctx.beginPath();
    ctx.arc(x, y, renderedCircleRadius(radius, !!p.skin) * layerScale, 0, Math.PI * 2);
    ctx.fill();
  }
  if (!p.skin?.draw(ctx, `${base}overlay`, x, y, radius, undefined, layerScale) && !specific) {
    strokeHitcircleOverlay(p, x, y, skin.ring, layerScale);
  }

  ctx.globalAlpha = 1;
}

/** Lazer's independent Arrow150 / 300ms pulse / Hit state, with legacy overlay proxy. */
function drawReverseArrow(p: DrawParams, pos: Vec2, dir: Vec2, state: SliderRepeatState, legacy: boolean, linearBrightness: number): void {
  if (state.alpha <= 0) return;
  const { ctx, radius } = p;
  const atlas = p.reverseArrowAtlas ?? defaultReverseArrowAtlas();
  if (!legacy && !atlas) return;
  ctx.save();
  ctx.globalAlpha = state.alpha;
  ctx.translate(pos.x, pos.y);
  ctx.rotate(Math.atan2(dir.y, dir.x) + state.rotation);
  if (legacy) {
    ctx.globalCompositeOperation = 'source-over';
    p.skin!.draw(ctx, 'reversearrow', 0, 0, radius, undefined, state.scale, linearBrightness);
  } else {
    ctx.globalCompositeOperation = 'lighter';
    const height = radius / SKIN_VISUAL_SCALE * ARROW_SIZE_FACTOR * state.scale;
    const width = height * DEFAULT_ARROW_GLYPH.width / DEFAULT_ARROW_GLYPH.height;
    const texture = repeatTextureRegion(atlas!, linearBrightness, DEFAULT_ARROW_GLYPH);
    ctx.drawImage(texture.image, texture.x, texture.y,
      texture.width, texture.height, -width / 2, -height / 2, width, height);
  }
  ctx.restore();
  ctx.globalAlpha = 1;
}

interface RepeatMemories { signature: string; skin: CustomSkinRenderer | null | undefined; path: object; nodes: Map<number, LegacyRepeatMemory> }
// As in the legacy component, old-version hit rotation retains its last idle angle.
// Weak keys release old canvases and unloaded beatmap objects without a global cache.
const legacyRepeatMemories = new WeakMap<CanvasRenderingContext2D, WeakMap<HitObject, RepeatMemories>>();
function repeatMemory(p: DrawParams, d: DerivedObject, index: number): LegacyRepeatMemory {
  let canvas = legacyRepeatMemories.get(p.ctx);
  if (!canvas) { canvas = new WeakMap(); legacyRepeatMemories.set(p.ctx, canvas); }
  const signature = `${d.time}/${d.endTime}/${d.object.kind === 'slider' ? d.object.spanCount : 0}/${p.skin?.config.legacyVersion}`;
  let entry = canvas.get(d.object);
  if (!entry || entry.signature !== signature || entry.skin !== p.skin || entry.path !== d.path) {
    entry = { signature, skin: p.skin, path: d.path!, nodes: new Map() }; canvas.set(d.object, entry);
  }
  let memory = entry.nodes.get(index);
  if (!memory) { memory = { rotation: 0 }; entry.nodes.set(index, memory); }
  return memory;
}

/** Argon 尺寸／渐变边框；用户指定内部完全透明，只绘制外圈。 */
function drawSliderFollowCircle(p: DrawParams, pos: Vec2, colour: [number, number, number], state: { alpha: number; scale: number }): void {
  if (state.alpha <= 0) return;
  const { ctx } = p;
  if (p.skin?.has('sliderfollowcircle')) {
    ctx.save();
    ctx.globalAlpha = state.alpha;
    p.skin.draw(ctx, 'sliderfollowcircle', pos.x, pos.y, p.radius, undefined, state.scale / 2.4);
    ctx.restore();
    return;
  }
  const outerRadius = p.radius * state.scale;
  const borderWidth = outerRadius * (4 / 64);
  // osu-framework Darken(0.5) 是 RGB / 1.5，不是乘 0.5。
  const gradient = ctx.createLinearGradient?.(pos.x, pos.y - outerRadius, pos.x, pos.y + outerRadius);
  gradient?.addColorStop(0, rgbCss(colour));
  gradient?.addColorStop(1, rgbCss(colour.map(value => value / 1.5) as [number, number, number]));
  const paint = gradient ?? rgbCss(colour);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = state.alpha;
  ctx.strokeStyle = paint;
  ctx.lineWidth = borderWidth;
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, outerRadius - borderWidth / 2, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawSlider(p: DrawParams, d: DerivedObject, alpha: number): void {
  const { ctx, time } = p;
  const slider = d.object;
  if (slider.kind !== 'slider' || !d.path || !d.events) return;

  const combo = p.comboColourOf(slider) ?? FALLBACK_COLOUR;
  const path = d.path;
  // body/tick alpha 两模式同曲线（sliderBodyAlphaAt：[time−preempt, endTime+240]，
  // 尾爆炸窗结束点淡出至 0；editor 与 gameplay 逐帧一致；与节点圈各自渐隐独立）。
  const bodyAlpha = sliderBodyAlphaAt(time, slider.time, d.endTime, p.preempt, p.fadeIn) * (p.alphaScale ?? 1);

  /**
   * 节点圈状态（节点独立计时，2026-10-06 规格）：
   * - editor：各自节点时间起白化（EDITOR_PASSED_WHITE）+ EDITOR_FADE_MS(700) 渐隐
   *   （min(物件 editorAlpha, clamp01(1 − (t−nodeTime)/700))，圆圈/头/折返/尾统一 700）；
   *   未到节点时间 = combo 色。
   * - gameplay：dt < 0 → combo/bodyAlpha/scale 1；0 ≤ dt < HIT_FADE → 两层小炸
   *   （layerScale = 1 + 0.15×easeOutQuad(p) 放大 + alpha = 1−p 渐隐，白边随色层炸开；
   *   数字不放大）。**命中爆炸已精简 = 两层小炸 + 数字渐隐，无独立爆炸件**
   *   （白闪核心/combo 薄外环/大球均不再存在）；dt ≥ HIT_FADE → 不再画。
   */
  const nodeState = (nodeTime: number): { alpha: number; colour: [number, number, number]; layerScale: number } => {
    if (modeOf(p) === 'editor') {
      const a = Math.min(alpha, clamp01(1 - (time - nodeTime) / EDITOR_FADE_MS));
      return { alpha: a, colour: time >= nodeTime ? EDITOR_PASSED_WHITE : combo, layerScale: 1 };
    }
    const dt = time - nodeTime;
    if (dt >= HIT_FADE) return { alpha: 0, colour: combo, layerScale: 1 };
    if (dt >= 0) {
      return { alpha: clamp01(1 - dt / HIT_FADE), colour: combo, layerScale: 1 + HIT_LAYER_SCALE * easeOutQuad(dt / HIT_FADE) };
    }
    return { alpha: bodyAlpha, colour: combo, layerScale: 1 };
  };

  // 1. body: no custom skin uses the current ppy default/Argon material;
  // imported skins use the separate Legacy shadow/border/translucent profile.
  // Both are cached and remain in the same bottom layer and timing slot.
  // rim 描边色可由 bodyRimStyleOf 覆盖（2026-10-07 选中高亮：整选蓝 / 身子聚焦红，直接变色）。
  const rimStyle = p.bodyRimStyleOf?.(slider) ?? (p.skin?.config.sliderBorder ? rgbCss(p.skin.config.sliderBorder) : undefined);
  const trackStyle = p.skin?.config.sliderTrackOverride ? rgbCss(p.skin.config.sliderTrackOverride) : undefined;
  const sprite = bodyAlpha > 0
    ? p.bodyRasterOptions
      ? p.bodyCache.get(slider.id, path.path, p.radius, combo, rimStyle, trackStyle, p.skin ? 'legacy' : 'default', p.bodyRasterOptions)
      : p.bodyCache.get(slider.id, path.path, p.radius, combo, rimStyle, trackStyle, p.skin ? 'legacy' : 'default')
    : null;
  if (sprite) {
    ctx.globalAlpha = bodyAlpha;
    ctx.drawImage(sprite.canvas, sprite.minX, sprite.minY, sprite.width, sprite.height);
    ctx.globalAlpha = 1;
  }

  const head = positionAt(path, 0);
  // 尾圈跟随最后一段的实际落点；偶数段返回起点，与尾节点命中／球轨迹一致。
  const tail = positionAt(path, slider.spanCount % 2);
  const spanDuration = d.spanDuration;
  const legacyArrow = p.skin?.has('reversearrow') === true;
  const directionAt = (atEnd: boolean): Vec2 => {
    const pos = positionAt(path, atEnd ? 1 : 0);
    for (let i = atEnd ? path.path.length - 1 : 0; i >= 0 && i < path.path.length; i += atEnd ? -1 : 1) {
      const next = path.path[i];
      if (Math.abs(next.x - pos.x) <= .001 && Math.abs(next.y - pos.y) <= .001) continue;
      return { x: next.x - pos.x, y: next.y - pos.y };
    }
    return { x: 0, y: 0 };
  };
  const headDirection = directionAt(false), endDirection = directionAt(true);
  // Official repeat identity, never geometric overlap: first is END, next HEAD.
  // The full, non-snaking body has fixed endpoint tangents, so the official
  // rotation interpolation has a constant target throughout each node's life.
  const repeats = d.events
    .filter((e) => e.type === 'repeat')
    .map(e => {
      const atEnd = e.spanIndex % 2 === 0;
      const state = sliderRepeatStateAt({ time, sliderTime: slider.time, repeatTime: e.time,
        repeatIndex: e.spanIndex, spanDuration, preempt: p.preempt, style: legacyArrow ? 'legacy' : 'default',
        legacyVersion: p.skin?.config.legacyVersion, snakingIn: false,
        memory: legacyArrow && (p.skin?.config.legacyVersion ?? 2.7) <= 1 ? repeatMemory(p, d, e.spanIndex) : undefined });
      return { time: e.time, repeatIndex: e.spanIndex, pos: positionAt(path, atEnd ? 1 : 0), dir: atEnd ? endDirection : headDirection, state };
    });
  const drawArrows = () => {
    for (const r of repeats) drawReverseArrow(p, r.pos, r.dir,
      { ...r.state, alpha: r.state.alpha * (time < d.endTime ? 1 : clamp01(1 - (time - d.endTime) / HIT_FADE)) }, legacyArrow, repeatDimmingAt(time, slider.time));
  };

  /**
   * tick（2026-10-08 逐条对照 ppy DrawableSliderTick，两模式相同——lazer 编辑器也由 autoplay 判定）：
   * 每个 tick 按自己的 TimePreempt 出现（淡入 + 0.5→1 回弹），球心经过（= tick 时间）起 150ms
   * 放大 ×1.5 + 淡出后消失；折返 span 的 tick 各自重新出现。外观 = 白边圆（边宽 = 直径/4）+
   * combo 色 0.3 填充。滑条整体在 endTime 后 240ms 淡出（DrawableSlider），tick 一并乘上。
   * ppy 层级：在尾圈之后、折返圈之前画。
   */
  const events = d.events;
  const sliderFadeOut = time < d.endTime ? 1 : clamp01(1 - (time - d.endTime) / HIT_FADE);
  const drawTicks = () => {
    if (sliderFadeOut <= 0) return;
    for (const e of events) {
      if (e.type !== 'tick') continue;
      const state = sliderTickStateAt(time, e.time, sliderTickPreempt(e.time, e.spanStartTime, e.spanIndex, p.preempt));
      if (!state || state.alpha <= 0) continue;
      const pos = positionAt(path, e.pathProgress);
      const r = p.radius * TICK_RADIUS_FACTOR * state.scale;
      ctx.globalAlpha = state.alpha * sliderFadeOut;
      if (p.skin?.draw(ctx, 'sliderscorepoint', pos.x, pos.y, p.radius, undefined, state.scale)) continue;
      ctx.fillStyle = `rgba(${combo[0]},${combo[1]},${combo[2]},0.3)`;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = r / 2;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, r * 0.75, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  };

  const drawBall = () => {
    if (time < slider.time) return;
    const ballPos = positionAt(path, sliderPathProgressAt(time, slider.time, d.endTime, slider.spanCount));
    const follow = sliderFollowCircleStateAt(time, slider.time, d.endTime, events);
    if (follow) drawSliderFollowCircle(p, ballPos, combo, {
      ...follow,
      // lazer 普通播放继承父滑条淡出；编辑器 SuppressHitAnimations 保持父层不淡出。
      alpha: follow.alpha * (modeOf(p) === 'gameplay' ? sliderFadeOut : 1),
    });
    // 圈的结束动画留在最后落点；白球仍只在滑条进行中出现。
    if (time > d.endTime) return;
    // 两模式继续使用 0.9R 实心白球，跟随圈在其下方，轨迹与折返共用同一计算。
    ctx.globalAlpha = 1;
    const ballFrames = p.skin?.sliderBallFrames() ?? [];
    if (p.skin && ballFrames.length > 0) {
      if (p.skin.has('sliderb-nd')) {
        p.skin.draw(ctx, 'sliderb-nd', ballPos.x, ballPos.y, p.radius, [5, 5, 5]);
      }
      const SIXTY_FRAME_TIME = 1000 / 60;
      const velocity = d.spanDuration > 0 && path.distance > 0 ? path.distance / d.spanDuration : 0;
      const frameDelay = velocity > 0 ? Math.max((0.15 / velocity) * SIXTY_FRAME_TIME, SIXTY_FRAME_TIME) : SIXTY_FRAME_TIME;
      const frameIndex = Math.floor(Math.max(0, time - slider.time) / frameDelay + 1e-9) % ballFrames.length;
      const ballKey = ballFrames[frameIndex];
      const spanCount = Math.max(1, slider.spanCount);
      const spanIndex = Math.min(spanCount - 1, Math.max(0, Math.floor((time - slider.time) / Math.max(1e-6, d.spanDuration))));
      const reversing = spanIndex % 2 === 1;
      const progress = sliderPathProgressAt(time, slider.time, d.endTime, spanCount);
      const eps = path.distance > 0 ? Math.min(0.01, 0.1 / path.distance) : 0.001;
      const p0 = reversing ? Math.min(1, Math.max(eps, progress)) : Math.max(0, Math.min(1 - eps, progress));
      const p1 = positionAt(path, p0);
      const p2 = positionAt(path, reversing ? Math.max(0, p0 - eps) : Math.min(1, p0 + eps));
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const angle = Math.hypot(dx, dy) >= 1e-4 ? Math.atan2(dy, dx) : 0;
      ctx.save();
      ctx.translate(ballPos.x, ballPos.y);
      ctx.rotate(angle);
      p.skin.draw(ctx, ballKey, 0, 0, p.radius, p.skin.config.sliderBallTint ? combo : p.skin.config.sliderBallColour);
      ctx.restore();
      if (p.skin.has('sliderb-spec')) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        p.skin.draw(ctx, 'sliderb-spec', ballPos.x, ballPos.y, p.radius);
        ctx.restore();
      }
      return;
    }
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(ballPos.x, ballPos.y, p.radius * SLIDER_BODY_RADIUS_FACTOR, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  };

  // ppy SliderEndCircle（DrawableSliderRepeat / DrawableSliderTail 共用）：
  // 仅当自定义皮肤提供圆圈贴图时，按 RepeatIndex > 0 的 TimePreempt = 2×SpanDuration 延迟显示后续端点圈，
  // 避免半透明贴图在头圈或前一次折返圈下叠画；默认皮肤（含无圈贴图的皮肤）保持原行为不变。
  const useLegacyEndPreempt = Boolean(p.skin && (p.skin.has('sliderendcircle') || p.skin.has('hitcircle') || p.skin.has('hitcircleoverlay')));
  const endCircleVisible = (repeatIndex: number, nodeTime: number) =>
    !useLegacyEndPreempt || repeatIndex === 0 || time >= nodeTime - 2 * spanDuration;
  const tailVisible = endCircleVisible(slider.spanCount - 1, d.endTime);
  const offscreen = p.isOffscreen?.(slider) === true;
  const farEnd = positionAt(path, 1);
  const tailIsAtStart = slider.spanCount % 2 === 0;
  const drawOffscreenSlider = (
    headAlpha: number,
    tailAlpha: number,
    repeatAlphas: readonly { atEnd: boolean; alpha: number }[],
  ) => {
    if (!offscreen) return;
    let startMaxAlpha = headAlpha;
    let endMaxAlpha = 0;
    if (tailVisible && tailAlpha > 0) {
      if (tailIsAtStart) startMaxAlpha = Math.max(startMaxAlpha, tailAlpha);
      else endMaxAlpha = Math.max(endMaxAlpha, tailAlpha);
    }
    for (const r of repeatAlphas) {
      if (!(r.alpha > 0)) continue;
      if (r.atEnd) endMaxAlpha = Math.max(endMaxAlpha, r.alpha);
      else startMaxAlpha = Math.max(startMaxAlpha, r.alpha);
    }
    if (bodyAlpha > 0) {
      p.drawSliderOffscreenHighlight?.(ctx, path.path, p.radius, !!p.skin, bodyAlpha, [
        { x: head.x, y: head.y, visible: startMaxAlpha > 0 },
        { x: farEnd.x, y: farEnd.y, visible: endMaxAlpha > 0 },
      ]);
      return;
    }
    const nodeR = renderedCircleRadius(p.radius, !!p.skin);
    if (startMaxAlpha > 0) drawCircleOffscreenHighlight(ctx, head.x, head.y, nodeR, startMaxAlpha);
    if (endMaxAlpha > 0) drawCircleOffscreenHighlight(ctx, farEnd.x, farEnd.y, nodeR, endMaxAlpha);
  };

  if (modeOf(p) === 'editor') {
    // editor 滑条内层级（自底向上；ppy DrawableSlider 对齐 + 我们 editor 的白化动画层）：
    // body → 未到达的尾圈（tail proxied under repeats/ticks）→ tick 点 → 未到达的折返圈（降序）
    // → Default箭头 → 白化节点与头base → Legacy箭头proxy → 头overlay/数字
    // → 白化渐隐节点圈（按节点时间：晚者先画在下、早者后画在上）
    // → 未到达的头圈（最早节点，最上）→ 球。
    const headState = nodeState(slider.time);
    const tailState = nodeState(d.endTime);
    const repeatStates = repeats.map((r) => ({ ...r, circleState: nodeState(r.time) }));
    /** 未到达（各自节点时间前）的节点圈保持 combo 色；已到 → 白化渐隐（白化层）。 */
    const unarrived = (s: { alpha: number }, nodeTime: number) => time < nodeTime && s.alpha > 0;
    const whited = (s: { alpha: number }, nodeTime: number) => time >= nodeTime && s.alpha > 0;

    // 2. 未到达的尾圈（先于折返与 tick——尾节点最晚、在最下）。
    if (tailVisible && unarrived(tailState, d.endTime)) drawEndpointCircle(p, tail.x, tail.y, tailState.colour, tailState.alpha, 1, 'sliderendcircle');

    // 3. tick 点（ppy：在尾圈之上、折返圈之下）。
    drawTicks();

    // 4. 未到达的折返圈（按节点时间降序：晚者先画；与尾圈共用 sliderendcircle 查找链）。
    const unarrivedRepeats = repeatStates.filter((r) => endCircleVisible(r.repeatIndex, r.time) && unarrived(r.circleState, r.time));
    for (const r of [...unarrivedRepeats].sort((a, b) => b.time - a.time)) {
      drawEndpointCircle(p, r.pos.x, r.pos.y, r.circleState.colour, r.circleState.alpha, 1, 'sliderendcircle');
    }

    // Default arrows stay in repeatContainer, below the head. Legacy arrows are
    // proxies in OverlayElementContainer and are drawn after the head base.
    if (!legacyArrow) drawArrows();

    // 6. 白化渐隐节点圈（尾/折返/头混合按节点时间降序：晚者先画在下、早者后画在上）。
    const whitedNodes: { time: number; draw: () => void }[] = [];
    if (tailVisible && whited(tailState, d.endTime)) whitedNodes.push({ time: d.endTime, draw: () => drawEndpointCircle(p, tail.x, tail.y, tailState.colour, tailState.alpha, 1, 'sliderendcircle') });
    for (const r of repeatStates) {
      if (endCircleVisible(r.repeatIndex, r.time) && whited(r.circleState, r.time)) {
        whitedNodes.push({ time: r.time, draw: () => drawEndpointCircle(p, r.pos.x, r.pos.y, r.circleState.colour, r.circleState.alpha, 1, 'sliderendcircle') });
      }
    }
    const headWhited = whited(headState, slider.time);
    if (headWhited) {
      whitedNodes.push({
        time: slider.time,
        draw: () => {
          // 数字跟头圈当普通圆圈物件处理：随白化渐隐一起缓慢消失（700ms）。
          drawHitCircleBody(p, head.x, head.y, headState.colour, p.comboNumberOf(slider), headState.alpha, 1, undefined, 'sliderstartcircle', legacyArrow ? 'base' : 'all');
        },
      });
    }
    whitedNodes.sort((a, b) => b.time - a.time);
    for (const n of whitedNodes) n.draw();

    // 7. 未到达的头圈（最早节点，在尾/折返圈、箭头与白化层之上、球之下）。
    if (!headWhited && headState.alpha > 0) {
      drawHitCircleBody(p, head.x, head.y, headState.colour, p.comboNumberOf(slider), headState.alpha, 1, undefined, 'sliderstartcircle', legacyArrow ? 'base' : 'all');
    }
    drawApproachCircle(p, head.x, head.y, slider.time, headState.alpha, combo); // 回弹随头节点渐隐
    if (legacyArrow) {
      drawArrows();
      if (headState.alpha > 0) drawHitCircleBody(p, head.x, head.y, headState.colour,
        p.comboNumberOf(slider), headState.alpha, 1, undefined, 'sliderstartcircle', 'overlay');
    }
    drawOffscreenSlider(
      headState.alpha,
      tailState.alpha,
      repeatStates.map((r) => ({
        atEnd: r.repeatIndex % 2 === 0,
        alpha: endCircleVisible(r.repeatIndex, r.time) ? r.circleState.alpha : 0,
      })),
    );

    // 8. 球（两模式统一样式，最上）。
    drawBall();
    return;
  }

  // gameplay 滑条内层级（ppy DrawableSlider 对齐：tail proxied under repeats/ticks；
  // 节点圈晚者先画在下、早者后画在上；箭头贴折返圈；球最上；
  // 命中爆炸已精简 = 两层小炸 + 数字渐隐，无独立爆炸件）：
  // body → 尾圈（最晚）→ tick 点 → 折返圈（降序，圈→箭头）→ 头圈（最早，最上）→ 球。
  // 2. 尾圈节点。
  const ts = nodeState(d.endTime);
  if (tailVisible && ts.alpha > 0) drawEndpointCircle(p, tail.x, tail.y, ts.colour, ts.alpha, ts.layerScale, 'sliderendcircle');

  // 3. tick 点（ppy：在尾圈之上、折返圈之下）。
  drawTicks();

  // 4. 折返节点（按节点时间降序：晚者先画；与尾圈共用 sliderendcircle 查找链）。
  for (const r of [...repeats].sort((a, b) => b.time - a.time)) {
    if (!endCircleVisible(r.repeatIndex, r.time)) continue;
    const rs = nodeState(r.time);
    if (rs.alpha > 0) drawEndpointCircle(p, r.pos.x, r.pos.y, rs.colour, rs.alpha, rs.layerScale, 'sliderendcircle');
  }
  if (!legacyArrow) drawArrows();

  // 5. 头圈节点（最早节点，最上；含数字与 approach circle；爆炸窗内两层同步缩放渐隐）。
  // 数字 alpha：到达前跟随 fadeIn 渐显（hs.alpha；2026-10-06 修复——原公式在 t<time 时
  // 恒为 1 导致数字提前全亮）；到达后 = 65ms 渐隐（NUMBER_FADE_MS，独立于两层 240ms）。
  const hs = nodeState(slider.time);
  const numAlpha = p.time < slider.time ? hs.alpha : clamp01(1 - (p.time - slider.time) / NUMBER_FADE_MS);
  if (hs.alpha > 0) drawHitCircleBody(p, head.x, head.y, hs.colour, p.comboNumberOf(slider), hs.alpha, hs.layerScale, numAlpha, 'sliderstartcircle', legacyArrow ? 'base' : 'all');
  drawApproachCircle(p, head.x, head.y, slider.time, hs.alpha, combo);
  if (legacyArrow) {
    drawArrows();
    if (hs.alpha > 0) drawHitCircleBody(p, head.x, head.y, hs.colour, p.comboNumberOf(slider), hs.alpha,
      hs.layerScale, numAlpha, 'sliderstartcircle', 'overlay');
  }
  drawOffscreenSlider(
    hs.alpha,
    ts.alpha,
    repeats.map((r) => ({
      atEnd: r.repeatIndex % 2 === 0,
      alpha: endCircleVisible(r.repeatIndex, r.time) ? nodeState(r.time).alpha : 0,
    })),
  );

  // 6. 滚动球（两模式统一样式，最上；轨迹不变）。
  drawBall();
}

function drawSpinner(p: DrawParams, d: DerivedObject, alpha: number): void {
  const { ctx, time } = p;
  const spinner = d.object;
  if (spinner.kind !== 'spinner') return;

  const x = 256;
  const y = 192;
  const r = p.radius * 2.2;
  // 扁平皮肤：深核心盘 + combo 色外环（与圆圈同宽）+ 白色进度弧 / 圆心。
  const skin = circleSkin(p.comboColourOf(spinner) ?? FALLBACK_COLOUR, false);
  const ringWidth = Math.max(1.5, p.radius * SKIN_RING_WIDTH);

  ctx.globalAlpha = alpha;
  ctx.fillStyle = rgbCss(skin.core);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = rgbCss(skin.ring);
  ctx.lineWidth = ringWidth;
  ctx.beginPath();
  ctx.arc(x, y, r - ringWidth / 2, 0, Math.PI * 2);
  ctx.stroke();

  // 进度弧。
  const progress = clamp01((time - spinner.time) / Math.max(1, spinner.endTime - spinner.time));
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(2, p.radius * 0.14);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(x, y, r * 0.72, -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2);
  ctx.stroke();
  ctx.lineCap = 'butt';

  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(x, y, p.radius * 0.18, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
}

/** 绘制单个物件（含透明度曲线；editor 模式 = 到达前 gameplay 同款 / 到达后白化 + endTime 起立即渐隐）。
 *  堆叠：editor 模式无错位（2026-10-07 用户定，原始坐标直绘）；gameplay 维持 ppy stackOffset。 */
function modeStackOffset(p: DrawParams, d: DerivedObject): number {
  return modeOf(p) === 'editor' ? 0 : stackOffset(d.stackHeight, p.scale);
}

export function drawDerivedObject(p: DrawParams, d: DerivedObject): void {
  const obj = d.object;
  // 转盘（spinner）消失时间两模式统一继承 HIT_FADE(240ms)：到达前斜坡与其他物件一致，
  // endTime 起 clamp01(1 − (t−endTime)/240) 渐隐。
  const baseAlpha =
    obj.kind === 'spinner'
      ? p.time < obj.time
        ? clamp01((p.time - (obj.time - p.preempt)) / p.fadeIn)
        : clamp01(1 - (p.time - d.endTime) / HIT_FADE)
      : modeOf(p) === 'editor'
        ? editorAlphaAt(p.time, obj.time, d.endTime, p.preempt, p.fadeIn)
        : alphaAt(p.time, obj.time, d.endTime, p.preempt, p.fadeIn);
  const alpha = baseAlpha * (p.alphaScale ?? 1);
  if (alpha <= 0) return;

  const offset = modeStackOffset(p, d);
  const { ctx } = p;
  ctx.save();
  ctx.translate(offset, offset);

  if (obj.kind === 'circle') {
    const combo = p.comboColourOf(obj) ?? FALLBACK_COLOUR;
    const offscreen = p.isOffscreen?.(obj) === true;
    if (modeOf(p) === 'gameplay' && p.time >= obj.time) {
      // 爆炸窗内：hitcircle 与 overlay 两层同步爆炸（scale = 1+0.15×easeOutQuad(p) 放大
      // + alpha = 1−p 渐隐，白边随色层炸开；数字不放大仅渐隐——无独立爆炸件）；窗后不画
      // （editor 模式无此分支）。
      const dt = p.time - obj.time;
      if (dt < HIT_FADE) {
        const hitAlpha = clamp01(1 - dt / HIT_FADE);
        const hitScale = 1 + HIT_LAYER_SCALE * easeOutQuad(dt / HIT_FADE);
        drawHitCircleBody(p, obj.x, obj.y, combo, p.comboNumberOf(obj), hitAlpha, hitScale, clamp01(1 - dt / NUMBER_FADE_MS));
        if (offscreen) drawCircleOffscreenHighlight(ctx, obj.x, obj.y, renderedCircleRadius(p.radius, !!p.skin) * hitScale, hitAlpha);
      }
    } else {
      drawHitCircleBody(p, obj.x, obj.y, circleLayerColour(p, obj.time, combo), p.comboNumberOf(obj), alpha);
      if (offscreen) drawCircleOffscreenHighlight(ctx, obj.x, obj.y, renderedCircleRadius(p.radius, !!p.skin), alpha);
    }
    drawApproachCircle(p, obj.x, obj.y, obj.time, alpha, combo);
  } else if (obj.kind === 'slider') {
    const options = p.bodyRasterOptions, clip = options?.clip;
    // Raster coordinates are local to the translated object, while the root
    // viewport was computed before stacking. Preserve its exact sample origin.
    const bodyParams = offset !== 0 && clip ? { ...p, bodyRasterOptions: { ...options,
      clip: { minX: clip.minX - offset, minY: clip.minY - offset, maxX: clip.maxX - offset, maxY: clip.maxY - offset } } } : p;
    drawSlider(bodyParams, d, alpha);
  } else {
    drawSpinner(p, d, alpha);
  }

  ctx.restore();
}

// ---------------------------------------------------------------------------
// 模式装饰（2026-10-05 双渲染模式；2026-10-06 起两模式统一）
// ---------------------------------------------------------------------------
// 模式装饰（2026-10-07 重设计，两模式统一；偏移同物件本体——editor 无堆叠错位）：
// - 选中：circle/spinner = 蓝虚线环；slider = 全部节点（头/折返/尾）蓝虚线环
//   + 身 rim 直接变蓝（bodyRimStyleOf，非叠层）；
// - 聚焦部位（整选后二次点击 / Tab）：节点红环 / 身 rim 红；
// - 已过各自节奏点的节点：环保留显示；点选与圆圈同一规则——完全消失前都可选（2026-10-11，见 sliderParts.hitTestObjectPart）；
// - **物件完全消失（出可见窗）后：节点选中/聚焦环长时间常驻**（装饰层收全量派生物件，
//   直到点空白取消或改选其他物件）；**身 rim 高亮（蓝/红）跟随 body 一起消失，不画残留
//   轮廓**（2026-10-07 v2 用户定）；完全消失的部位同步不可再点选——见 sliderParts；
// - hover 白环、粉色高亮环、body 裁切覆盖高亮带已全部删除。
// ---------------------------------------------------------------------------

/** 选中蓝（与蓝虚线环同色；身 rim 整选变色用）。 */
export const SELECTION_BLUE = '#4da3ff';
/** 身 rim 整选变色（RGBA 形态，body sprite 描边色）。 */
export const SELECTION_BLUE_RIM = 'rgba(77,163,255,0.95)';
/** 聚焦部位红（节点红环 / 身 rim 聚焦变色）。 */
export const FOCUS_RED_RIM = 'rgba(255,68,68,0.95)';

export interface PlayfieldDecorationInput {
  /** 选中判定（物件 id）。 */
  isSelected(id: string): boolean;
  /** 部位聚焦节点集合（这些节点改画红环、不画蓝虚线；body 聚焦不影响节点环）。 */
  focusedNode?: { objectId: string; nodeIndices: number[] } | null;
}

export interface EditorOverlayState {
  selected: boolean;
  /** 跳过画蓝虚线的节点下标集合（聚焦节点，改由 drawSliderNodeFocusHighlight 画红环）。 */
  skipNodeIndices?: readonly number[] | null;
}

/** 蓝虚线选中环（#4da3ff、r×1.2、dash [6,4]、线宽 2）。 */
/** 选中环规格（矢量与精灵共用）：半径 = 物件半径 × 1.2、线宽 2、虚线 [6, 4]（osu!px）。 */
export const SELECTION_RING = { radiusFactor: 1.2, lineWidth: 2, dash: [6, 4] as const };

export function strokeSelectionRing(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number): void {
  ctx.beginPath();
  ctx.arc(x, y, radius * SELECTION_RING.radiusFactor, 0, Math.PI * 2);
  ctx.setLineDash([...SELECTION_RING.dash]);
  ctx.strokeStyle = SELECTION_BLUE;
  ctx.lineWidth = SELECTION_RING.lineWidth;
  ctx.stroke();
  ctx.setLineDash([]);
}

/**
 * 单物件装饰（两模式统一；全 alpha 绘制，不随物件距离渐变变暗）：
 * - circle/spinner：物件位置一个蓝虚线环；
 * - slider：全部节点（头/折返/尾）各一个蓝虚线环——skipNodeIndices（聚焦节点）不画；
 *   **已过节奏点/完全消失后均保留显示**（2026-10-07 用户定；点选与圆圈同一规则、完全消失后才让位，
 *   见 sliderParts.hitTestObjectPart）；身 rim 变色由 drawSlider 经 bodyRimStyleOf 处理
 *   （rim 高亮随 body 一起消失，不画残留轮廓）。
 */
export function drawEditorOverlay(p: DrawParams, d: DerivedObject, state: EditorOverlayState): void {
  const { ctx, radius } = p;
  const obj = d.object;
  if (!state.selected) return;
  const offset = modeStackOffset(p, d);
  const ring = p.drawSelectionRing ?? strokeSelectionRing;

  if (obj.kind !== 'slider') {
    const cx = obj.kind === 'spinner' ? 256 : obj.x + offset;
    const cy = obj.kind === 'spinner' ? 192 : obj.y + offset;
    ring(ctx, cx, cy, radius);
    return;
  }

  const positions = sliderNodePositions(d);
  for (let i = 0; i < positions.length; i++) {
    if (state.skipNodeIndices?.includes(i)) continue;
    ring(ctx, positions[i].x + offset, positions[i].y + offset, radius);
  }
}

/**
 * 节点部位聚焦高亮（直点部位编辑，两模式统一）：圈外**红色**高亮环
 * （FOCUS_RED_RIM、r+8、线宽 max(2, R×0.1)；偏移同物件本体——editor 无堆叠错位）。
 * **已过节奏点也保留显示**（2026-10-07 v2 用户定）。越界节点下标不画。
 */
export function drawSliderNodeFocusHighlight(p: DrawParams, d: DerivedObject, nodeIndex: number): void {
  const { ctx, radius } = p;
  const pos = sliderNodePositions(d)[nodeIndex];
  if (!pos) return;
  const off = modeStackOffset(p, d);
  ctx.strokeStyle = FOCUS_RED_RIM;
  ctx.lineWidth = Math.max(2, radius * 0.1);
  ctx.beginPath();
  ctx.arc(pos.x + off, pos.y + off, radius + 8, 0, Math.PI * 2);
  ctx.stroke();
}

/**
 * 模式装饰总入口（PlayfieldCanvas 每帧在物件绘制后调用）：
 * 选中物件的装饰（蓝虚线环/滑条全节点环；聚焦节点让位给红环）。
 * objects = **全量派生物件**（不仅可见窗）——节点选中/聚焦环在物件完全消失（出可见窗）
 * 后长时间保留（2026-10-07 用户定，直到点空白取消或改选）；isSelected 在此过滤。
 * **身 rim 高亮不常驻**：整选蓝/身子聚焦红的 rim 变色只随存活 body sprite 走
 * （bodyRimStyleOf），跟随 body 一起消失，不画任何残留轮廓（2026-10-07 v2 用户定）。
 */
export function drawPlayfieldDecorations(
  p: DrawParams,
  objects: readonly DerivedObject[],
  input: PlayfieldDecorationInput,
): void {
  for (const d of objects) {
    if (!input.isSelected(d.object.id)) continue;
    const skip = input.focusedNode?.objectId === d.object.id ? input.focusedNode.nodeIndices : null;
    drawEditorOverlay(p, d, { selected: true, skipNodeIndices: skip });
  }
}
