export interface TransformPositionBounds {
  /** Available region / selection / obstruction in viewport CSS pixels. */
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export const TRANSFORM_TOOLBAR_WIDTH = 432;
export const TRANSFORM_TOOLBAR_HEIGHT = 56;
export const TRANSFORM_TOOLBAR_GAP = 12;
const LAYOUT_GAP = 8;
const HANDLE_RADIUS = 8;

export interface TransformToolbarPosition {
  left: number;
  top: number;
  width: number;
  side: 'above' | 'below' | 'right' | 'left';
}

export function transformToolbarWidth(bounds: TransformPositionBounds): number {
  return Math.min(TRANSFORM_TOOLBAR_WIDTH, Math.max(1, bounds.right - bounds.left));
}

const overlapArea = (a: TransformPositionBounds, b: TransformPositionBounds) =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

/** Prefer above, then below, then the sides. Never reserve space or change the canvas transform. */
export function placeTransformToolbar(
  selection: TransformPositionBounds,
  bounds: TransformPositionBounds,
  obstacles: readonly TransformPositionBounds[] = [],
  handles: readonly { x: number; y: number }[] = [],
): TransformToolbarPosition {
  const width = transformToolbarWidth(bounds);
  const height = TRANSFORM_TOOLBAR_HEIGHT;
  const fitX = (x: number) => Math.max(bounds.left, Math.min(bounds.right - width, x));
  const fitY = (y: number) => Math.max(bounds.top, Math.min(bounds.bottom - height, y));
  const left = fitX((selection.left + selection.right - width) / 2);
  const middleY = fitY((selection.top + selection.bottom - height) / 2);
  let topEdge = selection.top, bottomEdge = selection.bottom;
  let leftEdge = selection.left, rightEdge = selection.right;
  // Control points can lie beyond the actual curve. Keep them editable on either side of the capsule.
  for (const handle of handles) {
    if (handle.x + HANDLE_RADIUS >= left && handle.x - HANDLE_RADIUS <= left + width) {
      topEdge = Math.min(topEdge, handle.y - HANDLE_RADIUS);
      bottomEdge = Math.max(bottomEdge, handle.y + HANDLE_RADIUS);
    }
    if (handle.y + HANDLE_RADIUS >= middleY && handle.y - HANDLE_RADIUS <= middleY + height) {
      leftEdge = Math.min(leftEdge, handle.x - HANDLE_RADIUS);
      rightEdge = Math.max(rightEdge, handle.x + HANDLE_RADIUS);
    }
  }
  const candidates: TransformToolbarPosition[] = [
    { left, top: topEdge - TRANSFORM_TOOLBAR_GAP - height, width, side: 'above' },
    { left, top: bottomEdge + TRANSFORM_TOOLBAR_GAP, width, side: 'below' },
    { left: rightEdge + TRANSFORM_TOOLBAR_GAP, top: middleY, width, side: 'right' },
    { left: leftEdge - TRANSFORM_TOOLBAR_GAP - width, top: middleY, width, side: 'left' },
  ];
  const blocked = [
    ...obstacles.map((r) => ({ left: r.left - LAYOUT_GAP, right: r.right + LAYOUT_GAP,
      top: r.top - LAYOUT_GAP, bottom: r.bottom + LAYOUT_GAP })),
    ...handles.map((p) => ({ left: p.x - HANDLE_RADIUS, right: p.x + HANDLE_RADIUS,
      top: p.y - HANDLE_RADIUS, bottom: p.y + HANDLE_RADIUS })),
  ];
  const rectOf = (p: TransformToolbarPosition): TransformPositionBounds =>
    ({ left: p.left, right: p.left + width, top: p.top, bottom: p.top + height });
  const obstruction = (r: TransformPositionBounds) => blocked.reduce((area, b) => area + overlapArea(r, b), 0);
  const clear = candidates.find((p) => p.left >= bounds.left && p.left + width <= bounds.right &&
    p.top >= bounds.top && p.top + height <= bounds.bottom && obstruction(rectOf(p)) === 0);
  if (clear) return clear;

  // A very large/offscreen selection may leave no exterior space. Keep controls inside the existing
  // region, favouring unobstructed layout and then the smallest overlap with the selected objects.
  const fitted = candidates.map((p) => ({ ...p, left: fitX(p.left), top: fitY(p.top) }));
  return fitted.reduce((best, p) => {
    const bestRect = rectOf(best), rect = rectOf(p);
    const blockedDifference = obstruction(rect) - obstruction(bestRect);
    return blockedDifference < 0 || (blockedDifference === 0 && overlapArea(rect, selection) < overlapArea(bestRect, selection)) ? p : best;
  });
}

/** Empty, invalid and unchanged text do not commit or create a history entry. */
export function transformNumberCommit(text: string, current: number, min: number, max: number): number | null {
  if (text.trim() === '') return null;
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  const clamped = Math.min(max, Math.max(min, value));
  return Math.abs(clamped - current) < 1e-9 ? null : clamped;
}
