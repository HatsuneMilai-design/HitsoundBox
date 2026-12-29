export interface MapsetToolsRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type MapsetToolsResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export const MAPSET_TOOLS_MIN_WIDTH = 380;
export const MAPSET_TOOLS_MIN_HEIGHT = 280;
export const MAPSET_TOOLS_DEFAULT_WIDTH = 440;
export const MAPSET_TOOLS_DEFAULT_HEIGHT = 560;
export const MAPSET_TOOLS_EDGE_MARGIN = 12;
export const MAPSET_TOOLS_DEFAULT_TOP = 64;
export const MAPSET_TOOLS_COLLAPSED_HEIGHT = 58;

export function clampMapsetToolsRect(
  rect: MapsetToolsRect,
  viewportWidth: number,
  viewportHeight: number,
  collapsed = false,
): MapsetToolsRect {
  const safeVw = Math.max(1, Number.isFinite(viewportWidth) ? viewportWidth : 1280);
  const safeVh = Math.max(1, Number.isFinite(viewportHeight) ? viewportHeight : 800);
  const maxW = Math.max(1, safeVw - MAPSET_TOOLS_EDGE_MARGIN * 2);
  const minW = Math.min(MAPSET_TOOLS_MIN_WIDTH, maxW);
  const maxH = Math.max(1, safeVh - MAPSET_TOOLS_EDGE_MARGIN * 2);
  const minH = Math.min(MAPSET_TOOLS_MIN_HEIGHT, maxH);

  const w = Math.min(Math.max(minW, rect.w), maxW);
  const h = Math.min(Math.max(minH, rect.h), maxH);
  const effectiveH = collapsed ? Math.min(MAPSET_TOOLS_COLLAPSED_HEIGHT, maxH) : h;

  const maxX = Math.max(MAPSET_TOOLS_EDGE_MARGIN, safeVw - w - MAPSET_TOOLS_EDGE_MARGIN);
  const maxY = Math.max(MAPSET_TOOLS_EDGE_MARGIN, safeVh - effectiveH - MAPSET_TOOLS_EDGE_MARGIN);

  const x = Math.min(Math.max(MAPSET_TOOLS_EDGE_MARGIN, rect.x), maxX);
  const y = Math.min(Math.max(MAPSET_TOOLS_EDGE_MARGIN, rect.y), maxY);

  return {
    x: Math.round(x),
    y: Math.round(y),
    w: Math.round(w),
    h: Math.round(h),
  };
}

export function defaultMapsetToolsRect(
  viewportWidth: number,
  viewportHeight: number,
): MapsetToolsRect {
  const w = MAPSET_TOOLS_DEFAULT_WIDTH;
  const h = MAPSET_TOOLS_DEFAULT_HEIGHT;
  return clampMapsetToolsRect(
    {
      x: viewportWidth - w - 16,
      y: MAPSET_TOOLS_DEFAULT_TOP,
      w,
      h,
    },
    viewportWidth,
    viewportHeight,
    false,
  );
}

export function computeResizedMapsetToolsRect(
  startRect: MapsetToolsRect,
  edge: MapsetToolsResizeEdge,
  dx: number,
  dy: number,
  viewportWidth: number,
  viewportHeight: number,
): MapsetToolsRect {
  const safeVw = Math.max(1, Number.isFinite(viewportWidth) ? viewportWidth : 1280);
  const safeVh = Math.max(1, Number.isFinite(viewportHeight) ? viewportHeight : 800);
  const maxW = Math.max(1, safeVw - MAPSET_TOOLS_EDGE_MARGIN * 2);
  const minW = Math.min(MAPSET_TOOLS_MIN_WIDTH, maxW);
  const maxH = Math.max(1, safeVh - MAPSET_TOOLS_EDGE_MARGIN * 2);
  const minH = Math.min(MAPSET_TOOLS_MIN_HEIGHT, maxH);

  const roundedDx = Math.round(dx);
  const roundedDy = Math.round(dy);

  let left = startRect.x;
  let right = startRect.x + startRect.w;
  let top = startRect.y;
  let bottom = startRect.y + startRect.h;

  if (edge.includes('w')) {
    left = Math.min(right - minW, Math.max(MAPSET_TOOLS_EDGE_MARGIN, startRect.x + roundedDx));
  }
  if (edge.includes('e')) {
    right = Math.max(left + minW, Math.min(safeVw - MAPSET_TOOLS_EDGE_MARGIN, startRect.x + startRect.w + roundedDx));
  }
  if (edge.includes('n')) {
    top = Math.min(bottom - minH, Math.max(MAPSET_TOOLS_EDGE_MARGIN, startRect.y + roundedDy));
  }
  if (edge.includes('s')) {
    bottom = Math.max(top + minH, Math.min(safeVh - MAPSET_TOOLS_EDGE_MARGIN, startRect.y + startRect.h + roundedDy));
  }

  return clampMapsetToolsRect(
    {
      x: left,
      y: top,
      w: right - left,
      h: bottom - top,
    },
    viewportWidth,
    viewportHeight,
    false,
  );
}
