// Selection bounds share the exact rendered slider path, including expected-distance trimming.
// They deliberately exclude timing, approach circles and spinner decoration.
import type { PartFocus } from '../hitsound/nodeFocus';
import type { EditorEditMode } from '../input/tools';
import { stackOffset } from '../core/stacking';
import type { ComputedSliderPath } from '../objects/sliderPath';
import type { DerivedObject } from './derivedState';
import { SELECTION_RING, type RenderMode } from './objectRenderer';
import { drawTransformBox, TRANSFORM_BOX_PADDING_CSS, type TransformBoxOverlay } from './transformBox';

/** Unpadded body extents in osu! playfield coordinates, including the supplied visual radius. */
export interface SelectionBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const SELECTION_CORNER_PADDING_CSS = TRANSFORM_BOX_PADDING_CSS;

export function selectionBoxCircleRadius(visualRadius: number, renderedRadius: number): number {
  return Math.max(renderedRadius, visualRadius * SELECTION_RING.radiusFactor + SELECTION_RING.lineWidth / 2);
}

const pathBounds = new WeakMap<ComputedSliderPath, SelectionBounds>();

function boundsOfPath(path: ComputedSliderPath): SelectionBounds | null {
  if (!path.path.length) return null;
  const cached = pathBounds.get(path);
  if (cached) return cached;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of path.path) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  const bounds = { minX, minY, maxX, maxY };
  pathBounds.set(path, bounds);
  return bounds;
}

/**
 * Use all selected derived objects (or applyGeometryPreview's replacement array), not visibleAt.
 * circleRadius is the rendered visual radius; gameplay stacking matches objectRenderer.
 */
export function selectedSpatialBounds(
  objects: readonly DerivedObject[],
  selectedIds: ReadonlySet<string>,
  circleRadius: number,
  circleScale: number,
  renderMode: RenderMode,
): SelectionBounds | null {
  let bounds: SelectionBounds | null = null;
  for (const item of objects) {
    const object = item.object;
    if (!selectedIds.has(object.id) || object.kind === 'spinner') continue;
    const offset = renderMode === 'editor' ? 0 : stackOffset(item.stackHeight, circleScale);
    const path = object.kind === 'slider' && item.path ? boundsOfPath(item.path) : null;
    const minX = (path?.minX ?? object.x) + offset - circleRadius;
    const minY = (path?.minY ?? object.y) + offset - circleRadius;
    const maxX = (path?.maxX ?? object.x) + offset + circleRadius;
    const maxY = (path?.maxY ?? object.y) + offset + circleRadius;
    if (!bounds) bounds = { minX, minY, maxX, maxY };
    else {
      bounds.minX = Math.min(bounds.minX, minX);
      bounds.minY = Math.min(bounds.minY, minY);
      bounds.maxX = Math.max(bounds.maxX, maxX);
      bounds.maxY = Math.max(bounds.maxY, maxY);
    }
  }
  return bounds;
}

/** The persistent four corners represent a spatial group or one complete slider. */
export function selectionCornersEligible(
  objects: readonly DerivedObject[],
  selectedIds: ReadonlySet<string>,
  editMode: EditorEditMode,
  partFocus: PartFocus | null,
): boolean {
  if (editMode !== 'objects' || (selectedIds.size === 1 && partFocus !== null)) return false;
  let spatialCount = 0;
  let hasSlider = false;
  for (const item of objects) {
    if (!selectedIds.has(item.object.id) || item.object.kind === 'spinner') continue;
    spatialCount++;
    hasSlider ||= item.object.kind === 'slider';
    if (spatialCount > 1) return true;
  }
  return spatialCount === 1 && hasSlider;
}

/** CSS-space padding stays constant as the playfield scales or DPR changes. */
export function padSelectionBounds(
  bounds: SelectionBounds,
  scale: number,
  paddingCss = SELECTION_CORNER_PADDING_CSS,
): SelectionBounds {
  const padding = paddingCss / scale;
  return {
    minX: bounds.minX - padding,
    minY: bounds.minY - padding,
    maxX: bounds.maxX + padding,
    maxY: bounds.maxY + padding,
  };
}

export function selectedGeometryBounds(
  objects: readonly DerivedObject[],
  selectedIds: ReadonlySet<string>,
): SelectionBounds | null {
  let bounds: SelectionBounds | null = null;
  for (const item of objects) {
    const object = item.object;
    if (!selectedIds.has(object.id) || object.kind === 'spinner') continue;
    const path = object.kind === 'slider' && item.path ? boundsOfPath(item.path) : null;
    const minX = path?.minX ?? object.x;
    const minY = path?.minY ?? object.y;
    const maxX = path?.maxX ?? object.x;
    const maxY = path?.maxY ?? object.y;
    if (!bounds) bounds = { minX, minY, maxX, maxY };
    else {
      bounds.minX = Math.min(bounds.minX, minX);
      bounds.minY = Math.min(bounds.minY, minY);
      bounds.maxX = Math.max(bounds.maxX, maxX);
      bounds.maxY = Math.max(bounds.maxY, maxY);
    }
  }
  return bounds;
}

export function drawSelectionCorners(
  ctx: CanvasRenderingContext2D,
  bounds: SelectionBounds,
  scale: number,
  overlay?: TransformBoxOverlay | null,
): void {
  drawTransformBox(ctx, bounds, scale, overlay);
}
