// Cached body bitmaps: current default/Argon and imported Legacy have separate
// pinned ppy materials over the same exact single-composite distance union.
// Historical flat remains an explicit helper variant; active default no longer
// uses it. Viewport sampling is bounded at up to 2x local supersampling.

import type { Vec2 } from '../objects/sliderPath';
import { circleSkin, rgbCss, SKIN_VISUAL_SCALE } from './objectSkin';
import { rasterizeLegacySliderBody, type BodyRgba, type LegacyBodyDiagnostics, type LegacyBodyRasterOptions } from './legacySliderBody';
import { rasterizeDefaultSliderBody } from './defaultSliderBody';

const SUPERSAMPLE = 2;
export type SliderBodyMaterial = 'flat' | 'legacy' | 'default';

/** Canvas normalises the generated rgb/rgba selection and skin colours for us. */
function legacyColour(ctx: CanvasRenderingContext2D, style: string | undefined, fallback: [number, number, number]): BodyRgba {
  ctx.fillStyle = rgbCss(fallback);
  if (style !== undefined) ctx.fillStyle = style;
  const value = String(ctx.fillStyle);
  const hex = /^#([\da-f]{6})([\da-f]{2})?$/i.exec(value);
  if (hex) return [parseInt(hex[1].slice(0, 2), 16), parseInt(hex[1].slice(2, 4), 16), parseInt(hex[1].slice(4, 6), 16), hex[2] ? parseInt(hex[2], 16) / 255 : 1];
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(value);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])] : [...fallback, 1];
}

function renderProfileBody(path: readonly Vec2[], visualRadius: number, colour: [number, number, number], material: 'legacy' | 'default', rimStyle?: string, trackStyle?: string, options?: LegacyBodyRasterOptions): SliderBodySprite | null {
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const border = legacyColour(ctx, rimStyle, material === 'legacy' ? [255, 255, 255] : colour), track = legacyColour(ctx, trackStyle, colour);
  // Imported textures and the official body use judgement radius, rather than
  // the site's separate 0.92 artwork padding. Screen transforms stay outside.
  const diagnostics: LegacyBodyDiagnostics = {};
  const rasterize = material === 'legacy' ? rasterizeLegacySliderBody : rasterizeDefaultSliderBody;
  const raster = rasterize(path, visualRadius / SKIN_VISUAL_SCALE, [track[0], track[1], track[2]], border, diagnostics, options);
  if (!raster) {
    if (diagnostics.status !== 'invalid-input' && diagnostics.status !== 'outside-viewport') console.warn('[sliderBody] Material limit', material, diagnostics);
    return null;
  }
  canvas.width = raster.pixelWidth; canvas.height = raster.pixelHeight;
  ctx.putImageData(new ImageData(raster.pixels, raster.pixelWidth, raster.pixelHeight), 0, 0);
  return { canvas, minX: raster.minX, minY: raster.minY, width: raster.width, height: raster.height };
}

/** body 半径 / 物件半径（stable 观感：端圈明显宽于身子）。 */
export const SLIDER_BODY_RADIUS_FACTOR = 0.9;

export interface SliderBodySprite {
  canvas: HTMLCanvasElement;
  /** osu!px 坐标系下的包围盒左上角。 */
  minX: number;
  minY: number;
  /** osu!px 坐标系下的尺寸。 */
  width: number;
  height: number;
}

function strokePath(ctx: CanvasRenderingContext2D, path: readonly Vec2[], lineWidth: number, style: string): void {
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = style;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(path[0].x, path[0].y);
  for (let i = 1; i < path.length; i++) ctx.lineTo(path[i].x, path[i].y);
  ctx.stroke();
}

/** 渲染滑条 body 到离屏 canvas（path 为 osu!px 绝对坐标折线；radius = 物件半径，内部按因子收窄）。
 *  rimStyle = 外 rim 描边色（2026-10-07 选中高亮：整条身 rim 直接变色——蓝 = 整选 / 红 = 身子聚焦；
 *  缺省 combo 色；rim 高亮随 body 一起消失，不画消失后残留）。 */
export function renderSliderBody(
  path: readonly Vec2[],
  radius: number,
  colour: [number, number, number],
  rimStyle?: string,
  trackStyle?: string,
  material: SliderBodyMaterial = 'flat',
  options?: LegacyBodyRasterOptions,
): SliderBodySprite | null {
  if (material !== 'flat') return renderProfileBody(path, radius, colour, material, rimStyle, trackStyle, options);
  if (path.length < 2) return null;

  const bodyRadius = radius * SLIDER_BODY_RADIUS_FACTOR;
  const rim = Math.max(2, bodyRadius * 0.12);
  const pad = bodyRadius + rim + 2;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of path) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  minX -= pad;
  minY -= pad;
  maxX += pad;
  maxY += pad;

  const width = maxX - minX;
  const height = maxY - minY;

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(width * SUPERSAMPLE));
  canvas.height = Math.max(1, Math.ceil(height * SUPERSAMPLE));

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(SUPERSAMPLE, SUPERSAMPLE);
  ctx.translate(-minX, -minY);

  const skin = circleSkin(colour, false);
  // 1. rim（全宽；combo 色，选中时按 rimStyle 直接变色）。
  strokePath(ctx, path, 2 * (bodyRadius + rim), rimStyle ?? rgbCss(skin.ring));
  // 2. 内部填充（与圆圈同款深核心）。
  strokePath(ctx, path, 2 * bodyRadius, trackStyle ?? rgbCss(skin.core));

  return { canvas, minX, minY, width, height };
}

/**
 * 缓存像素总量上限（2026-10-09 整蛊图排查：每个滑条一张 2× 超采样画布、原先从不淘汰，
 * nora2r - B.B.K.K.B.K.K. [V] 播一遍累计约 300MB）。2400 万像素 ≈ 96MB，远大于该图同屏最多的约 350 万像素。
 */
export const SLIDER_BODY_CACHE_MAX_PIXELS = 24_000_000;
/** Includes zero-pixel failed/empty builds, so cached path references are bounded. */
export const SLIDER_BODY_CACHE_MAX_ENTRIES = 512;

function bodyCacheKey(key: string, rimStyle: string | undefined, trackStyle: string | undefined, material: SliderBodyMaterial, options?: LegacyBodyRasterOptions): string {
  const base = `${key}::${rimStyle ?? ''}${trackStyle === undefined ? '' : `::${trackStyle}`}`;
  if (material === 'flat') return base;
  const clip = options?.clip;
  const bounds = clip ? [clip.minX, clip.minY, clip.maxX, clip.maxY].join(',') : '';
  return [base, material, options?.density ?? '', bounds].join('::');
}

type BodyRenderer = typeof renderSliderBody;

const spritePixels = (s: SliderBodySprite | null) => (s ? s.canvas.width * s.canvas.height : 0);

interface BodyCacheEntry {
  sprite: SliderBodySprite | null;
  path: readonly Vec2[];
  radius: number;
  colour: [number, number, number];
}

function translatedSprite(hit: BodyCacheEntry, path: readonly Vec2[], clip?: LegacyBodyRasterOptions['clip']): SliderBodySprite | null {
  const { sprite, path: previous } = hit;
  if (!sprite || previous.length !== path.length || path.length < 2) return null;
  const dx = path[0].x - previous[0].x, dy = path[0].y - previous[0].y;
  if (!(Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6)) return null;
  const { minX, minY, width, height } = sprite;
  if (clip) {
    const inside = (x: number, y: number) => x > clip.minX + 1 && y > clip.minY + 1 &&
      x + width < clip.maxX - 1 && y + height < clip.maxY - 1;
    if (!inside(minX, minY) || !inside(minX + dx, minY + dy)) return null;
  }
  if (!path.every((p, i) => Math.abs(p.x - previous[i].x - dx) <= 1e-4 &&
      Math.abs(p.y - previous[i].y - dy) <= 1e-4)) return null;
  return { canvas: sprite.canvas, minX: minX + dx, minY: minY + dy, width, height };
}

const sameColour = (a: readonly number[], b: readonly number[]) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/**
 * 按物件 id + rim 色的 sprite 缓存；invalidate() 全清。
 * 条目记住画它时的路径对象 / 半径 / combo 色，三者有一个变了就重画（2026-10-10：派生状态按内容复用路径对象，
 * 音效编辑后几何不变 → 贴图照用，不再每次编辑全清重画）。
 * 按最近使用淘汰（Map 插入序 = 使用序，命中时挪到末尾），像素总量超过上限时从最久没用的开始丢，被丢的下次用到再画。
 */
export class SliderBodyCache {
  private readonly cache = new Map<string, BodyCacheEntry>();
  private readonly maxPixels: number;
  private readonly render: BodyRenderer;
  private total = 0;

  constructor(options: { maxPixels?: number; render?: BodyRenderer } = {}) {
    this.maxPixels = options.maxPixels ?? SLIDER_BODY_CACHE_MAX_PIXELS;
    this.render = options.render ?? renderSliderBody;
  }

  /** 当前缓存的像素总量。 */
  get pixels(): number {
    return this.total;
  }

  has(key: string, rimStyle?: string, trackStyle?: string, material: SliderBodyMaterial = 'flat', options?: LegacyBodyRasterOptions): boolean {
    return this.cache.has(bodyCacheKey(key, rimStyle, trackStyle, material, options));
  }

  get(key: string, path: readonly Vec2[], radius: number, colour: [number, number, number], rimStyle?: string, trackStyle?: string, material: SliderBodyMaterial = 'flat', options?: LegacyBodyRasterOptions): SliderBodySprite | null {
    const cacheKey = bodyCacheKey(key, rimStyle, trackStyle, material, options);
    const hit = this.cache.get(cacheKey);
    if (hit) {
      this.cache.delete(cacheKey);
      if (hit.radius === radius && sameColour(hit.colour, colour)) {
        const sprite = hit.path === path ? hit.sprite : translatedSprite(hit, path, options?.clip);
        if (hit.path === path || sprite) {
          this.cache.set(cacheKey, hit);
          return sprite;
        }
      }
      this.total -= spritePixels(hit.sprite); // 几何 / 半径 / 颜色变了：丢掉旧图重画
    }
    let sprite = this.render(path, radius, colour, rimStyle, trackStyle, material, options);
    // An explicitly smaller cache budget still must not retain an oversized
    // Legacy bitmap or rebuild the same rejected geometry every frame.
    if (material !== 'flat' && spritePixels(sprite) > this.maxPixels) sprite = null;
    this.cache.set(cacheKey, { sprite, path, radius, colour: [colour[0], colour[1], colour[2]] });
    this.total += spritePixels(sprite);
    for (const [k, e] of this.cache) {
      if ((this.total <= this.maxPixels && this.cache.size <= SLIDER_BODY_CACHE_MAX_ENTRIES) || k === cacheKey) break;
      this.cache.delete(k);
      this.total -= spritePixels(e.sprite);
    }
    return sprite;
  }

  invalidate(): void {
    this.cache.clear();
    this.total = 0;
  }
}
