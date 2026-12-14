// Offscreen hitobject detection and semi-transparent red highlight rendering.
// Detection rules match ppy/osu osu.Game.Rulesets.Osu/Edit/Checks/CheckOffscreenObjects.cs:
//   - 4:3 gameplay screen bounds in osu! playfield coordinates (512x384 playfield / 640x480 screen):
//     min_x = -67, min_y = -60, max_x = 579, max_y = 428
//   - Full OsuHitObject.Radius = 64 * CalculateScaleFromCircleSize(cs, applyFudge: true)
//   - Stacked gameplay positions (Position + StackOffset) for HitCircle and Slider paths
//   - Spinners are excluded; offscreen slider control anchors do not trigger unless the path itself exits bounds

import { applyStacking, stackOffset, type StackingOptions, type StackingSubject } from '../core/stacking';
import type { ComputedSliderPath, Vec2 } from '../objects/sliderPath';
import type { DerivedObject } from './derivedState';
import { defaultBodyRadius } from './defaultSliderBody';
import { renderedCircleRadius } from './circleSize';
import { SKIN_VISUAL_SCALE } from './objectSkin';

/** ppy/osu CheckOffscreenObjects 4:3 gameplay screen bounds (osu! playfield px). */
export const OFFSCREEN_MIN_X = -67;
export const OFFSCREEN_MIN_Y = -60;
export const OFFSCREEN_MAX_X = 579;
export const OFFSCREEN_MAX_Y = 428;

/** Semi-transparent red highlight color and opacity applied to offscreen hitobjects. */
export const OFFSCREEN_HIGHLIGHT_RGB = 'rgb(255,48,48)';
export const OFFSCREEN_HIGHLIGHT_ALPHA = 0.45;

export interface PathBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const pathBoundsCache = new WeakMap<ComputedSliderPath, PathBounds>();

export function sliderPathBounds(path: ComputedSliderPath): PathBounds | null {
  if (path.path.length === 0) return null;
  const cached = pathBoundsCache.get(path);
  if (cached) return cached;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of path.path) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  const bounds: PathBounds = { minX, minY, maxX, maxY };
  pathBoundsCache.set(path, bounds);
  return bounds;
}

/** ppy CheckOffscreenObjects.isOffscreen(position, radius). */
export function isPointOffscreen(x: number, y: number, judgementRadius: number): boolean {
  if (!Number.isFinite(judgementRadius)) return false;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return true;
  return (
    x - judgementRadius < OFFSCREEN_MIN_X ||
    x + judgementRadius > OFFSCREEN_MAX_X ||
    y - judgementRadius < OFFSCREEN_MIN_Y ||
    y + judgementRadius > OFFSCREEN_MAX_Y
  );
}

/**
 * Checks whether any point along a piecewise-linear slider polyline goes offscreen.
 * Because segments are linear between adjacent vertices, min/max X and Y over the entire
 * continuous path are attained at the polyline vertices (strictly superset of 5px stepping).
 */
export function isPolylineOffscreen(
  points: readonly Vec2[],
  fallback: Vec2 | null,
  stackOffsetPx: number,
  judgementRadius: number,
): boolean {
  if (points.length === 0) {
    return fallback ? isPointOffscreen(fallback.x + stackOffsetPx, fallback.y + stackOffsetPx, judgementRadius) : false;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  return (
    isPointOffscreen(minX + stackOffsetPx, minY + stackOffsetPx, judgementRadius) ||
    isPointOffscreen(maxX + stackOffsetPx, maxY + stackOffsetPx, judgementRadius)
  );
}

export function isDerivedObjectOffscreen(
  d: DerivedObject,
  judgementRadius: number,
  circleScaleValue: number,
  stackHeightOverride?: number,
): boolean {
  const obj = d.object;
  if (obj.kind === 'spinner') return false;
  const offset = stackOffset(stackHeightOverride ?? d.stackHeight, circleScaleValue);
  if (obj.kind === 'slider') {
    const bounds = d.path ? sliderPathBounds(d.path) : null;
    if (!bounds) return isPointOffscreen(obj.x + offset, obj.y + offset, judgementRadius);
    return (
      isPointOffscreen(bounds.minX + offset, bounds.minY + offset, judgementRadius) ||
      isPointOffscreen(bounds.maxX + offset, bounds.maxY + offset, judgementRadius)
    );
  }
  return isPointOffscreen(obj.x + offset, obj.y + offset, judgementRadius);
}

export interface OffscreenObjectItem {
  readonly id: string;
  readonly time: number;
}

export interface OffscreenJumpCursor {
  readonly id: string;
  readonly time: number;
}

export interface OffscreenJumpResult {
  readonly item: OffscreenObjectItem;
  readonly index: number;
}

const OFFSCREEN_JUMP_EPS_MS = 1;

/**
 * Collects all offscreen hitobjects (per ppy CheckOffscreenObjects) ordered left-to-right along
 * the timeline: ascending `time`, with original beatmap index as a deterministic tie-breaker.
 */
export function collectOffscreenObjects(
  objects: readonly DerivedObject[],
  judgementRadius: number,
  circleScaleValue: number,
  recomputeStacking?: StackingOptions,
): OffscreenObjectItem[] {
  if (objects.length === 0) return [];
  const tagged: { id: string; time: number; order: number }[] = [];
  if (recomputeStacking) {
    const subjects: StackingSubject[] = objects.map((d) => ({
      startTime: d.object.time,
      endTime: d.endTime,
      x: d.object.x,
      y: d.object.y,
      endX: d.endX,
      endY: d.endY,
      kind: d.object.kind,
      stackHeight: 0,
    }));
    applyStacking(subjects, recomputeStacking);
    for (let i = 0; i < objects.length; i++) {
      if (isDerivedObjectOffscreen(objects[i], judgementRadius, circleScaleValue, subjects[i].stackHeight)) {
        tagged.push({ id: objects[i].object.id, time: objects[i].object.time, order: i });
      }
    }
  } else {
    for (let i = 0; i < objects.length; i++) {
      const d = objects[i];
      if (isDerivedObjectOffscreen(d, judgementRadius, circleScaleValue)) {
        tagged.push({ id: d.object.id, time: d.object.time, order: i });
      }
    }
  }
  tagged.sort((a, b) => (a.time !== b.time ? a.time - b.time : a.order - b.order));
  return tagged.map(({ id, time }) => ({ id, time }));
}

export function collectOffscreenObjectIds(
  objects: readonly DerivedObject[],
  judgementRadius: number,
  circleScaleValue: number,
  recomputeStacking?: StackingOptions,
): ReadonlySet<string> {
  const ids = new Set<string>();
  if (objects.length === 0) return ids;
  if (recomputeStacking) {
    const subjects: StackingSubject[] = objects.map((d) => ({
      startTime: d.object.time,
      endTime: d.endTime,
      x: d.object.x,
      y: d.object.y,
      endX: d.endX,
      endY: d.endY,
      kind: d.object.kind,
      stackHeight: 0,
    }));
    applyStacking(subjects, recomputeStacking);
    for (let i = 0; i < objects.length; i++) {
      if (isDerivedObjectOffscreen(objects[i], judgementRadius, circleScaleValue, subjects[i].stackHeight)) {
        ids.add(objects[i].object.id);
      }
    }
    return ids;
  }
  for (const d of objects) {
    if (isDerivedObjectOffscreen(d, judgementRadius, circleScaleValue)) {
      ids.add(d.object.id);
    }
  }
  return ids;
}

/**
 * Picks the next offscreen hitobject sequentially from left to right along the timeline,
 * wrapping back to the first item after the last one.
 *
 * - When parked at the last jumped cursor (within 1 ms):
 *   - If that object is still offscreen, advances to `(cursorIndex + 1) % items.length` (so
 *     coincident timestamps are stepped through one by one without skipping).
 *   - If that object was fixed/removed, selects the first item with `time >= currentTime - 1 ms`
 *     (catching any remaining coincident offscreen object at the same timestamp), or wraps to 0.
 * - Otherwise (first click or playhead moved elsewhere):
 *   - If `soleSelectedId` is an offscreen object right at `currentTime`, advances to the next one.
 *   - Otherwise picks the first item with `time >= currentTime - 1 ms`, or wraps to 0.
 */
export function pickNextOffscreenObject(
  items: readonly OffscreenObjectItem[],
  currentTime: number,
  cursor: OffscreenJumpCursor | null,
  soleSelectedId: string | null = null,
): OffscreenJumpResult | null {
  if (items.length === 0) return null;
  const safeTime = Number.isFinite(currentTime) ? currentTime : 0;

  if (cursor && Math.abs(safeTime - cursor.time) <= OFFSCREEN_JUMP_EPS_MS) {
    const cursorIndex = items.findIndex((it) => it.id === cursor.id);
    if (cursorIndex !== -1) {
      const nextIndex = (cursorIndex + 1) % items.length;
      return { item: items[nextIndex], index: nextIndex };
    }
    const nextFromCursor = items.findIndex((it) => it.time >= safeTime - OFFSCREEN_JUMP_EPS_MS);
    const resolvedIndex = nextFromCursor !== -1 ? nextFromCursor : 0;
    return { item: items[resolvedIndex], index: resolvedIndex };
  }

  if (soleSelectedId) {
    const selectedIndex = items.findIndex((it) => it.id === soleSelectedId);
    if (selectedIndex !== -1 && Math.abs(items[selectedIndex].time - safeTime) <= OFFSCREEN_JUMP_EPS_MS) {
      const nextIndex = (selectedIndex + 1) % items.length;
      return { item: items[nextIndex], index: nextIndex };
    }
  }

  const nextIndex = items.findIndex((it) => it.time >= safeTime - OFFSCREEN_JUMP_EPS_MS);
  const resolvedIndex = nextIndex !== -1 ? nextIndex : 0;
  return { item: items[resolvedIndex], index: resolvedIndex };
}

export function formatOffscreenTimestamp(ms: number): string {
  if (!Number.isFinite(ms)) return '00:00.000';
  const sign = ms < 0 ? '-' : '';
  const total = Math.round(Math.abs(ms));
  const minutes = Math.floor(total / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const millis = total % 1000;
  return `${sign}${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

export function drawCircleOffscreenHighlight(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  alpha: number,
): void {
  if (!(alpha > 0) || !(radius > 0)) return;
  ctx.save();
  ctx.globalAlpha = alpha * OFFSCREEN_HIGHLIGHT_ALPHA;
  ctx.fillStyle = OFFSCREEN_HIGHLIGHT_RGB;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export interface SliderHighlightEndpoint {
  x: number;
  y: number;
  visible: boolean;
}

/**
 * Draws a uniform semi-transparent red silhouette over an entire slider (body + visible endpoints)
 * using a lazily allocated viewport-bounded scratch canvas so self-overlapping paths and
 * head/tail circles never double-blend.
 */
export class SliderOffscreenHighlighter {
  private scratch: HTMLCanvasElement | null = null;

  readonly draw = (
    ctx: CanvasRenderingContext2D,
    path: readonly Vec2[],
    visualRadius: number,
    hasSkin: boolean,
    alpha: number,
    endpoints: readonly SliderHighlightEndpoint[],
  ): void => {
    if (!(alpha > 0) || path.length === 0) return;
    const judgementRadius = visualRadius / SKIN_VISUAL_SCALE;
    const bodyRadius = hasSkin ? visualRadius : defaultBodyRadius(judgementRadius);
    const nodeRadius = renderedCircleRadius(visualRadius, hasSkin);

    const canvas = ctx.canvas;
    if (
      typeof document === 'undefined' ||
      typeof ctx.getTransform !== 'function' ||
      !canvas ||
      canvas.width < 1 ||
      canvas.height < 1
    ) {
      ctx.save();
      ctx.globalAlpha = alpha * OFFSCREEN_HIGHLIGHT_ALPHA;
      ctx.fillStyle = OFFSCREEN_HIGHLIGHT_RGB;
      ctx.strokeStyle = OFFSCREEN_HIGHLIGHT_RGB;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = bodyRadius * 2;
      if (path.length >= 2) {
        ctx.beginPath();
        ctx.moveTo(path[0].x, path[0].y);
        for (let i = 1; i < path.length; i++) ctx.lineTo(path[i].x, path[i].y);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(path[0].x, path[0].y, bodyRadius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    const transform = ctx.getTransform();
    const scaleX = Math.hypot(transform.a, transform.b);
    const scaleY = Math.hypot(transform.c, transform.d);
    if (!(scaleX > 0) || !(scaleY > 0)) return;

    const pad = Math.max(bodyRadius, nodeRadius) + 2;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const pt of path) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
    for (const ep of endpoints) {
      if (!ep.visible) continue;
      if (ep.x < minX) minX = ep.x;
      if (ep.y < minY) minY = ep.y;
      if (ep.x > maxX) maxX = ep.x;
      if (ep.y > maxY) maxY = ep.y;
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) return;
    minX -= pad;
    minY -= pad;
    maxX += pad;
    maxY += pad;

    let sx0 = Infinity;
    let sy0 = Infinity;
    let sx1 = -Infinity;
    let sy1 = -Infinity;
    const corners: readonly [number, number][] = [
      [minX, minY],
      [maxX, minY],
      [minX, maxY],
      [maxX, maxY],
    ];
    for (const [cx, cy] of corners) {
      const px = transform.a * cx + transform.c * cy + transform.e;
      const py = transform.b * cx + transform.d * cy + transform.f;
      if (px < sx0) sx0 = px;
      if (py < sy0) sy0 = py;
      if (px > sx1) sx1 = px;
      if (py > sy1) sy1 = py;
    }
    const rx = Math.max(0, Math.floor(sx0) - 2);
    const ry = Math.max(0, Math.floor(sy0) - 2);
    const rx1 = Math.min(canvas.width, Math.ceil(sx1) + 2);
    const ry1 = Math.min(canvas.height, Math.ceil(sy1) + 2);
    const rw = rx1 - rx;
    const rh = ry1 - ry;
    if (rw <= 0 || rh <= 0) return;

    if (!this.scratch) this.scratch = document.createElement('canvas');
    if (this.scratch.width !== canvas.width || this.scratch.height !== canvas.height) {
      this.scratch.width = canvas.width;
      this.scratch.height = canvas.height;
    }
    const sctx = this.scratch.getContext('2d');
    if (!sctx) return;

    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.clearRect(rx, ry, rw, rh);
    sctx.setTransform(transform.a, transform.b, transform.c, transform.d, transform.e, transform.f);
    sctx.globalAlpha = 1;
    sctx.globalCompositeOperation = 'source-over';
    sctx.fillStyle = OFFSCREEN_HIGHLIGHT_RGB;
    sctx.strokeStyle = OFFSCREEN_HIGHLIGHT_RGB;
    sctx.lineCap = 'round';
    sctx.lineJoin = 'round';
    sctx.lineWidth = bodyRadius * 2;
    if (path.length >= 2) {
      sctx.beginPath();
      sctx.moveTo(path[0].x, path[0].y);
      for (let i = 1; i < path.length; i++) sctx.lineTo(path[i].x, path[i].y);
      sctx.stroke();
    } else {
      sctx.beginPath();
      sctx.arc(path[0].x, path[0].y, bodyRadius, 0, Math.PI * 2);
      sctx.fill();
    }
    for (const ep of endpoints) {
      if (!ep.visible) continue;
      sctx.beginPath();
      sctx.arc(ep.x, ep.y, nodeRadius, 0, Math.PI * 2);
      sctx.fill();
    }

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = alpha * OFFSCREEN_HIGHLIGHT_ALPHA;
    ctx.drawImage(this.scratch, rx, ry, rw, rh, rx, ry, rw, rh);
    ctx.restore();
  };

  dispose(): void {
    if (this.scratch) {
      this.scratch.width = 0;
      this.scratch.height = 0;
      this.scratch = null;
    }
  }
}
