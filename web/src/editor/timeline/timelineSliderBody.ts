import type { Vec2 } from '../objects/sliderPath';
import { CIRCLE_BODY_RATIO } from '../playfield/circleSize';
import { defaultBodyRadius } from '../playfield/defaultSliderBody';
import { LEGACY_BODY_MAX_PIXELS, LEGACY_BODY_MAX_SIDE, type LegacyBodyRasterOptions } from '../playfield/legacySliderBody';
import { rgbCss, SKIN_VISUAL_SCALE } from '../playfield/objectSkin';
import { SliderBodyCache, SLIDER_BODY_CACHE_MAX_ENTRIES } from '../playfield/sliderBody';
import type { CustomSkinRenderer } from '../skin/skinRenderer';

export interface TimelineSliderBodyStyle {
  skin?: CustomSkinRenderer | null;
  /** Optional shared cache, also useful for renderer contract tests. */
  bodyCache?: SliderBodyCache;
}

interface ContextBodies {
  cache: SliderBodyCache;
  paths: Map<string, readonly Vec2[]>;
}
const contexts = new WeakMap<CanvasRenderingContext2D, ContextBodies>();

/** Recover logical viewport bounds without trimming the slider's centreline. */
function viewportClip(ctx: CanvasRenderingContext2D, x: number, y: number): LegacyBodyRasterOptions['clip'] | undefined {
  if (!ctx.canvas || typeof ctx.getTransform !== 'function') return undefined;
  const { a, b, c, d, e, f } = ctx.getTransform();
  const determinant = a * d - b * c;
  if (![a, b, c, d, e, f, determinant, ctx.canvas.width, ctx.canvas.height].every(Number.isFinite) || determinant === 0) return undefined;
  const corners = [[0, 0], [ctx.canvas.width, 0], [0, ctx.canvas.height], [ctx.canvas.width, ctx.canvas.height]];
  const points = corners.map(([px, py]) => ({ x: (d * (px - e) - c * (py - f)) / determinant - x, y: (a * (py - f) - b * (px - e)) / determinant - y }));
  return { minX: Math.min(...points.map(p => p.x)), minY: Math.min(...points.map(p => p.y)), maxX: Math.max(...points.map(p => p.x)), maxY: Math.max(...points.map(p => p.y)) };
}

/** A straight path through the existing playfield material, beneath unchanged row nodes. */
export function drawTimelineSliderBody(
  ctx: CanvasRenderingContext2D,
  key: string,
  startX: number,
  endX: number,
  laneCy: number,
  radius: number,
  colour: [number, number, number],
  style: TimelineSliderBodyStyle = {},
  borderOverride?: string | null,
): void {
  const length = Math.max(0, endX - startX);
  if (![startX, endX, laneCy, radius, length, ...colour].every(Number.isFinite) || radius <= 0) return;
  let state = contexts.get(ctx);
  if (!state) { state = { cache: new SliderBodyCache(), paths: new Map() }; contexts.set(ctx, state); }
  let path = state.paths.get(key);
  state.paths.delete(key);
  // Panning changes the translation, not the local path. Ignore subtraction's
  // sub-pixel floating-point noise, rather than rebuilding each animation frame.
  if (!path || Math.abs(path[1].x - length) > 1e-7) path = [{ x: 0, y: 0 }, { x: length, y: 0 }];
  state.paths.set(key, path);
  if (state.paths.size > SLIDER_BODY_CACHE_MAX_ENTRIES) state.paths.delete(state.paths.keys().next().value!);

  // Normal bodies retain their full local sprite across scroll. Only bodies
  // exceeding the shared raster limits need viewport output clipping. Original
  // endpoints remain untouched, including caps outside the visible viewport.
  // Keep the unchanged row circle 2% wider than either material's body cap.
  // Only transport changes; both shared shader profiles remain untouched.
  const targetRadius = radius / CIRCLE_BODY_RATIO;
  const transportRadius = style.skin ? targetRadius * SKIN_VISUAL_SCALE : targetRadius / defaultBodyRadius(1) * SKIN_VISUAL_SCALE;
  const support = transportRadius / SKIN_VISUAL_SCALE + 2;
  const width = Math.ceil((length + 2 * support) * 2), height = Math.ceil(4 * support);
  let options: LegacyBodyRasterOptions | undefined;
  if (width > LEGACY_BODY_MAX_SIDE || height > LEGACY_BODY_MAX_SIDE || width * height > LEGACY_BODY_MAX_PIXELS) {
    const clip = viewportClip(ctx, startX, laneCy);
    if (!clip) return;
    options = { clip, density: 2 };
  }
  const skin = style.skin;
  const border = borderOverride ?? (skin?.config.sliderBorder ? rgbCss(skin.config.sliderBorder) : undefined);
  const track = skin?.config.sliderTrackOverride ? rgbCss(skin.config.sliderTrackOverride) : undefined;
  const sprite = (style.bodyCache ?? state.cache).get(key, path, transportRadius, colour, border, track, skin ? 'legacy' : 'default', options);
  if (!sprite) return;
  ctx.save();
  ctx.setLineDash([]);
  ctx.shadowColor = 'rgba(0,0,0,0)'; ctx.shadowBlur = 0; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 0;
  ctx.drawImage(sprite.canvas, startX + sprite.minX, laneCy + sprite.minY, sprite.width, sprite.height);
  ctx.restore();
}
