export interface TransformRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export type TransformScaleHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export type TransformHandle = TransformScaleHandle | 'rotate';
export type TransformCursorKind = 'nwse-resize' | 'nesw-resize' | 'ns-resize' | 'ew-resize' | 'rotate';

export interface TransformBoxOverlay {
  hoveredHandle: TransformHandle | null;
  activeHandle: TransformHandle | null;
  activeRect?: TransformRect;
  rotationDeg?: number;
  pivot?: { x: number; y: number };
}

export const TRANSFORM_BOX_PADDING_CSS = 12;
export const TRANSFORM_BOX_EDGE_WIDTH_CSS = 1.25;
export const TRANSFORM_BOX_HANDLE_SIZE_CSS = 7.5;
export const TRANSFORM_BOX_HANDLE_RADIUS_CSS = 2;
export const TRANSFORM_BOX_EDGE_HANDLE_LENGTH_CSS = 14;
export const TRANSFORM_BOX_EDGE_HANDLE_THICKNESS_CSS = 4;
export const TRANSFORM_BOX_CORNER_HIT_CSS = 11;
export const TRANSFORM_BOX_EDGE_HIT_CSS = 8;
export const TRANSFORM_BOX_EDGE_MID_HIT_CSS = 10;
export const TRANSFORM_BOX_ROTATE_OUTER_CSS = 28;
export const TRANSFORM_BOX_ROTATE_CORNER_OUTER_CSS = 32;
export const TRANSFORM_BOX_MIN_SCALE = 0.05;
export const TRANSFORM_BOX_MAX_SCALE = 10;
export const TRANSFORM_BOX_ROTATE_SNAP_DEG = 5;
export const TRANSFORM_BOX_STROKE = 'rgba(255, 255, 255, 0.88)';
export const TRANSFORM_BOX_STROKE_ACTIVE = '#ffffff';
export const TRANSFORM_BOX_OUTLINE = 'rgba(8, 10, 18, 0.48)';
export const TRANSFORM_BOX_HANDLE_FILL = '#ffffff';
export const TRANSFORM_BOX_HANDLE_STROKE = 'rgba(12, 14, 24, 0.72)';
export const TRANSFORM_BOX_ACTIVE_GLOW = 'rgba(255, 255, 255, 0.28)';
export const TRANSFORM_BOX_ACTIVE_TINT = 'rgba(255, 255, 255, 0.03)';

const EDGE_HANDLES = new Set<TransformHandle>(['n', 's', 'w', 'e']);

function padTransformRect(bounds: TransformRect, scale: number, paddingCss = TRANSFORM_BOX_PADDING_CSS): TransformRect {
  const padding = paddingCss / scale;
  return {
    minX: bounds.minX - padding,
    minY: bounds.minY - padding,
    maxX: bounds.maxX + padding,
    maxY: bounds.maxY + padding,
  };
}

function clampSignedScale(raw: number): number {
  if (!Number.isFinite(raw)) return 1;
  const sign = raw < 0 ? -1 : 1;
  const magnitude = Math.min(TRANSFORM_BOX_MAX_SCALE, Math.max(TRANSFORM_BOX_MIN_SCALE, Math.abs(raw)));
  return sign * magnitude;
}

export function flipTransformScaleHandle(
  handle: TransformScaleHandle,
  flipX: boolean,
  flipY: boolean,
): TransformScaleHandle {
  let next: string = handle;
  if (flipX) {
    if (next.includes('e')) next = next.replace('e', 'w');
    else if (next.includes('w')) next = next.replace('w', 'e');
  }
  if (flipY) {
    if (next.includes('n')) next = next.replace('n', 's');
    else if (next.includes('s')) next = next.replace('s', 'n');
  }
  return next as TransformScaleHandle;
}

export function cursorForTransformHandle(handle: TransformHandle): TransformCursorKind {
  switch (handle) {
    case 'nw':
    case 'se':
      return 'nwse-resize';
    case 'ne':
    case 'sw':
      return 'nesw-resize';
    case 'n':
    case 's':
      return 'ns-resize';
    case 'w':
    case 'e':
      return 'ew-resize';
    case 'rotate':
      return 'rotate';
  }
}

export function hitTestTransformBox(
  padded: TransformRect,
  x: number,
  y: number,
  scale: number,
): TransformHandle | null {
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const minX = Math.min(padded.minX, padded.maxX);
  const maxX = Math.max(padded.minX, padded.maxX);
  const minY = Math.min(padded.minY, padded.maxY);
  const maxY = Math.max(padded.minY, padded.maxY);
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;

  const cornerHit = TRANSFORM_BOX_CORNER_HIT_CSS / scale;
  const corners: readonly { handle: TransformScaleHandle; px: number; py: number }[] = [
    { handle: 'nw', px: minX, py: minY },
    { handle: 'ne', px: maxX, py: minY },
    { handle: 'se', px: maxX, py: maxY },
    { handle: 'sw', px: minX, py: maxY },
  ];
  let bestCorner: TransformScaleHandle | null = null;
  let bestCornerDist = cornerHit;
  for (const corner of corners) {
    const dist = Math.hypot(x - corner.px, y - corner.py);
    if (dist <= bestCornerDist) {
      bestCornerDist = dist;
      bestCorner = corner.handle;
    }
  }
  if (bestCorner) return bestCorner;

  const edgeMidHit = TRANSFORM_BOX_EDGE_MID_HIT_CSS / scale;
  const edgeMids: readonly { handle: TransformScaleHandle; px: number; py: number; edgeLenCss: number }[] = [
    { handle: 'n', px: midX, py: minY, edgeLenCss: (maxX - minX) * scale },
    { handle: 's', px: midX, py: maxY, edgeLenCss: (maxX - minX) * scale },
    { handle: 'w', px: minX, py: midY, edgeLenCss: (maxY - minY) * scale },
    { handle: 'e', px: maxX, py: midY, edgeLenCss: (maxY - minY) * scale },
  ];
  let bestMid: TransformScaleHandle | null = null;
  let bestMidDist = edgeMidHit;
  for (const mid of edgeMids) {
    if (mid.edgeLenCss < 28) continue;
    const dist = Math.hypot(x - mid.px, y - mid.py);
    if (dist <= bestMidDist) {
      bestMidDist = dist;
      bestMid = mid.handle;
    }
  }
  if (bestMid) return bestMid;

  const edgeHit = TRANSFORM_BOX_EDGE_HIT_CSS / scale;
  const edgeDists: readonly { handle: TransformScaleHandle; dist: number }[] = [
    { handle: 'n', dist: x >= minX - edgeHit && x <= maxX + edgeHit ? Math.abs(y - minY) : Infinity },
    { handle: 's', dist: x >= minX - edgeHit && x <= maxX + edgeHit ? Math.abs(y - maxY) : Infinity },
    { handle: 'w', dist: y >= minY - edgeHit && y <= maxY + edgeHit ? Math.abs(x - minX) : Infinity },
    { handle: 'e', dist: y >= minY - edgeHit && y <= maxY + edgeHit ? Math.abs(x - maxX) : Infinity },
  ];
  let bestEdge: TransformScaleHandle | null = null;
  let bestEdgeDist = edgeHit;
  for (const edge of edgeDists) {
    if (edge.dist <= bestEdgeDist) {
      bestEdgeDist = edge.dist;
      bestEdge = edge.handle;
    }
  }
  if (bestEdge) return bestEdge;

  const strictlyOutside = x < minX || x > maxX || y < minY || y > maxY;
  if (!strictlyOutside) return null;

  const dxOut = x < minX ? minX - x : x > maxX ? x - maxX : 0;
  const dyOut = y < minY ? minY - y : y > maxY ? y - maxY : 0;
  if (Math.hypot(dxOut, dyOut) <= TRANSFORM_BOX_ROTATE_OUTER_CSS / scale) return 'rotate';

  const cornerRotate = TRANSFORM_BOX_ROTATE_CORNER_OUTER_CSS / scale;
  for (const corner of corners) {
    if (Math.hypot(x - corner.px, y - corner.py) <= cornerRotate) return 'rotate';
  }
  return null;
}

export function computeTransformScale(
  handle: TransformScaleHandle,
  geomBounds: TransformRect,
  boxBounds: TransformRect,
  dx: number,
  dy: number,
  opts: { shiftKey: boolean; altKey: boolean },
): { pivot: { x: number; y: number }; sx: number; sy: number } {
  const signX = handle.includes('w') ? -1 : handle.includes('e') ? 1 : 0;
  const signY = handle.includes('n') ? -1 : handle.includes('s') ? 1 : 0;
  const geomW = geomBounds.maxX - geomBounds.minX;
  const geomH = geomBounds.maxY - geomBounds.minY;
  const center = {
    x: (geomBounds.minX + geomBounds.maxX) / 2,
    y: (geomBounds.minY + geomBounds.maxY) / 2,
  };
  const pivot = opts.shiftKey
    ? center
    : {
        x: signX < 0 ? geomBounds.maxX : signX > 0 ? geomBounds.minX : center.x,
        y: signY < 0 ? geomBounds.maxY : signY > 0 ? geomBounds.minY : center.y,
      };

  if (signX !== 0 && signY !== 0 && opts.altKey) {
    let vx = signX * (opts.shiftKey ? geomW / 2 : geomW);
    let vy = signY * (opts.shiftKey ? geomH / 2 : geomH);
    let denom = vx * vx + vy * vy;
    if (denom < 1e-6) {
      const boxW = boxBounds.maxX - boxBounds.minX;
      const boxH = boxBounds.maxY - boxBounds.minY;
      vx = signX * (opts.shiftKey ? boxW / 2 : boxW);
      vy = signY * (opts.shiftKey ? boxH / 2 : boxH);
      denom = vx * vx + vy * vy;
    }
    const rawScale = denom < 1e-6 ? 1 : 1 + (dx * vx + dy * vy) / denom;
    const clamped = clampSignedScale(rawScale);
    return { pivot, sx: clamped, sy: clamped };
  }

  let sx = 1;
  if (signX !== 0) {
    const spanX = opts.shiftKey ? geomW / 2 : geomW;
    if (spanX >= 1e-3) sx = clampSignedScale(1 + (signX * dx) / spanX);
  }
  let sy = 1;
  if (signY !== 0) {
    const spanY = opts.shiftKey ? geomH / 2 : geomH;
    if (spanY >= 1e-3) sy = clampSignedScale(1 + (signY * dy) / spanY);
  }
  return { pivot, sx, sy };
}

export function computeTransformRotation(
  pivot: { x: number; y: number },
  start: { x: number; y: number },
  current: { x: number; y: number },
  snap: boolean,
): number {
  const startAngle = Math.atan2(start.y - pivot.y, start.x - pivot.x);
  const currentAngle = Math.atan2(current.y - pivot.y, current.x - pivot.x);
  let deg = ((currentAngle - startAngle) * 180) / Math.PI;
  while (deg <= -180) deg += 360;
  while (deg > 180) deg -= 360;
  if (snap) {
    deg = Math.round(deg / TRANSFORM_BOX_ROTATE_SNAP_DEG) * TRANSFORM_BOX_ROTATE_SNAP_DEG;
    if (deg <= -180) deg = 180;
    if (Object.is(deg, -0)) deg = 0;
  }
  return deg;
}

export function transformBoxOverlaySignature(overlay: TransformBoxOverlay | null): string {
  if (!overlay) return '';
  const r = overlay.activeRect;
  const p = overlay.pivot;
  return [
    overlay.hoveredHandle ?? '',
    overlay.activeHandle ?? '',
    r ? `${r.minX.toFixed(2)},${r.minY.toFixed(2)},${r.maxX.toFixed(2)},${r.maxY.toFixed(2)}` : '',
    overlay.rotationDeg !== undefined ? overlay.rotationDeg.toFixed(2) : '',
    p ? `${p.x.toFixed(2)},${p.y.toFixed(2)}` : '',
  ].join(':');
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, width, height, r);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export function drawTransformBox(
  ctx: CanvasRenderingContext2D,
  bounds: TransformRect,
  scale: number,
  overlay?: TransformBoxOverlay | null,
): void {
  if (!Number.isFinite(scale) || scale <= 0) return;
  const rawRect = overlay?.activeRect ?? padTransformRect(bounds, scale);
  const minX = Math.min(rawRect.minX, rawRect.maxX);
  const maxX = Math.max(rawRect.minX, rawRect.maxX);
  const minY = Math.min(rawRect.minY, rawRect.maxY);
  const maxY = Math.max(rawRect.minY, rawRect.maxY);
  const width = maxX - minX;
  const height = maxY - minY;
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const highlighted = overlay?.activeHandle ?? overlay?.hoveredHandle ?? null;
  const isTransforming = Boolean(overlay?.activeHandle);

  ctx.save();
  ctx.globalAlpha = 1;
  ctx.setLineDash([]);
  if (overlay?.rotationDeg && overlay.pivot) {
    ctx.translate(overlay.pivot.x, overlay.pivot.y);
    ctx.rotate((overlay.rotationDeg * Math.PI) / 180);
    ctx.translate(-overlay.pivot.x, -overlay.pivot.y);
  }

  if (isTransforming) {
    ctx.fillStyle = TRANSFORM_BOX_ACTIVE_TINT;
    ctx.fillRect(minX, minY, width, height);
  }

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(minX, minY);
  ctx.lineTo(maxX, minY);
  ctx.lineTo(maxX, maxY);
  ctx.lineTo(minX, maxY);
  ctx.lineTo(minX, minY);
  ctx.strokeStyle = TRANSFORM_BOX_OUTLINE;
  ctx.lineWidth = 3 / scale;
  ctx.stroke();
  ctx.strokeStyle = isTransforming ? TRANSFORM_BOX_STROKE_ACTIVE : TRANSFORM_BOX_STROKE;
  ctx.lineWidth = TRANSFORM_BOX_EDGE_WIDTH_CSS / scale;
  ctx.stroke();

  if (highlighted && EDGE_HANDLES.has(highlighted)) {
    ctx.lineCap = 'round';
    ctx.beginPath();
    if (highlighted === 'n') {
      ctx.moveTo(minX, minY);
      ctx.lineTo(maxX, minY);
    } else if (highlighted === 's') {
      ctx.moveTo(minX, maxY);
      ctx.lineTo(maxX, maxY);
    } else if (highlighted === 'w') {
      ctx.moveTo(minX, minY);
      ctx.lineTo(minX, maxY);
    } else if (highlighted === 'e') {
      ctx.moveTo(maxX, minY);
      ctx.lineTo(maxX, maxY);
    }
    ctx.strokeStyle = TRANSFORM_BOX_ACTIVE_GLOW;
    ctx.lineWidth = 5 / scale;
    ctx.stroke();
    ctx.strokeStyle = TRANSFORM_BOX_STROKE_ACTIVE;
    ctx.lineWidth = 2 / scale;
    ctx.stroke();
  }

  const drawCornerHandle = (handle: TransformScaleHandle, cx: number, cy: number) => {
    const isActive = highlighted === handle;
    const size = (isActive ? TRANSFORM_BOX_HANDLE_SIZE_CSS + 2 : TRANSFORM_BOX_HANDLE_SIZE_CSS) / scale;
    const half = size / 2;
    const radius = TRANSFORM_BOX_HANDLE_RADIUS_CSS / scale;
    traceRoundedRect(ctx, cx - half, cy - half, size, size, radius);
    if (isActive) {
      ctx.strokeStyle = TRANSFORM_BOX_ACTIVE_GLOW;
      ctx.lineWidth = 5.5 / scale;
      ctx.stroke();
    }
    ctx.strokeStyle = TRANSFORM_BOX_OUTLINE;
    ctx.lineWidth = 2.75 / scale;
    ctx.stroke();
    ctx.fillStyle = TRANSFORM_BOX_HANDLE_FILL;
    ctx.fill();
    ctx.strokeStyle = TRANSFORM_BOX_HANDLE_STROKE;
    ctx.lineWidth = 1 / scale;
    ctx.stroke();
  };

  const drawEdgeHandle = (
    handle: TransformScaleHandle,
    cx: number,
    cy: number,
    horizontal: boolean,
    edgeLenCss: number,
  ) => {
    const isActive = highlighted === handle;
    const baseLen = isActive ? TRANSFORM_BOX_EDGE_HANDLE_LENGTH_CSS + 2 : TRANSFORM_BOX_EDGE_HANDLE_LENGTH_CSS;
    const lenCss = Math.min(baseLen, Math.max(4, edgeLenCss - TRANSFORM_BOX_CORNER_HIT_CSS * 2));
    const thickCss = isActive ? TRANSFORM_BOX_EDGE_HANDLE_THICKNESS_CSS + 1 : TRANSFORM_BOX_EDGE_HANDLE_THICKNESS_CSS;
    const w = (horizontal ? lenCss : thickCss) / scale;
    const h = (horizontal ? thickCss : lenCss) / scale;
    const radius = (thickCss / 2) / scale;
    traceRoundedRect(ctx, cx - w / 2, cy - h / 2, w, h, radius);
    if (isActive) {
      ctx.strokeStyle = TRANSFORM_BOX_ACTIVE_GLOW;
      ctx.lineWidth = 5 / scale;
      ctx.stroke();
    }
    ctx.strokeStyle = TRANSFORM_BOX_OUTLINE;
    ctx.lineWidth = 2.75 / scale;
    ctx.stroke();
    ctx.fillStyle = TRANSFORM_BOX_HANDLE_FILL;
    ctx.fill();
    ctx.strokeStyle = TRANSFORM_BOX_HANDLE_STROKE;
    ctx.lineWidth = 1 / scale;
    ctx.stroke();
  };

  drawCornerHandle('nw', minX, minY);
  drawCornerHandle('ne', maxX, minY);
  drawCornerHandle('se', maxX, maxY);
  drawCornerHandle('sw', minX, maxY);

  const widthCss = width * scale;
  const heightCss = height * scale;
  if (widthCss >= 28) {
    drawEdgeHandle('n', midX, minY, true, widthCss);
    drawEdgeHandle('s', midX, maxY, true, widthCss);
  }
  if (heightCss >= 28) {
    drawEdgeHandle('w', minX, midY, false, heightCss);
    drawEdgeHandle('e', maxX, midY, false, heightCss);
  }

  if (overlay?.activeHandle && overlay.pivot) {
    const arm = 5.5 / scale;
    const { x: px, y: py } = overlay.pivot;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(px - arm, py);
    ctx.lineTo(px + arm, py);
    ctx.moveTo(px, py - arm);
    ctx.lineTo(px, py + arm);
    ctx.strokeStyle = TRANSFORM_BOX_OUTLINE;
    ctx.lineWidth = 3 / scale;
    ctx.stroke();
    ctx.strokeStyle = TRANSFORM_BOX_STROKE_ACTIVE;
    ctx.lineWidth = 1.25 / scale;
    ctx.stroke();
    if (typeof ctx.arc === 'function') {
      ctx.beginPath();
      ctx.arc(px, py, 2.25 / scale, 0, Math.PI * 2);
      ctx.fillStyle = '#0f111a';
      ctx.fill();
      ctx.strokeStyle = TRANSFORM_BOX_STROKE_ACTIVE;
      ctx.lineWidth = 1.25 / scale;
      ctx.stroke();
    }
  }

  ctx.restore();
}
