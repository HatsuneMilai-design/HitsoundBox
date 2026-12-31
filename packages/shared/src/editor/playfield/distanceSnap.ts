import { sliderVelocityAt } from '../objects/hitObject';
import type { DerivedObject } from './derivedState';

export const DISTANCE_SNAP_STORAGE_KEY = 'osl-editor-distance-snap';
export const MIN_DISTANCE_SPACING = 0.1;
export const MAX_DISTANCE_SPACING = 6;
export const DISTANCE_SPACING_STEP = 0.1;
export const DEFAULT_DISTANCE_SPACING = 1;

export interface DistanceSnapRing {
  cx: number;
  cy: number;
  radius: number;
  refTime: number;
  refEndTime: number;
  spacing: number;
}

export interface DistanceSnapOverlay {
  ring: DistanceSnapRing;
  targetPoint: { x: number; y: number } | null;
  temporary?: boolean;
}

export interface DistanceSnapBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export const DEFAULT_DISTANCE_SNAP_BOUNDS: DistanceSnapBounds = {
  minX: 0,
  maxX: 512,
  minY: 0,
  maxY: 384,
};

export function normalizeDistanceSpacing(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_DISTANCE_SPACING;
  const clamped = Math.min(MAX_DISTANCE_SPACING, Math.max(MIN_DISTANCE_SPACING, value));
  return Math.min(MAX_DISTANCE_SPACING, Math.max(MIN_DISTANCE_SPACING, Math.round(clamped * 100) / 100));
}

export function stepDistanceSpacing(current: number, steps: number): number {
  const base = normalizeDistanceSpacing(current);
  if (!Number.isFinite(steps) || steps === 0) return base;
  const next = Math.round((base + steps * DISTANCE_SPACING_STEP) * 100) / 100;
  return normalizeDistanceSpacing(Math.max(MIN_DISTANCE_SPACING, next));
}

export function formatDistanceSpacingValue(value: number): string {
  const n = normalizeDistanceSpacing(value);
  return Math.round(n * 100) % 10 === 0 ? n.toFixed(1) : n.toFixed(2);
}

export function formatDistanceSpacing(value: number): string {
  return `${formatDistanceSpacingValue(value)}x`;
}

export function loadDistanceSnapEnabled(
  storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage,
): boolean {
  try {
    const raw = storage?.getItem(DISTANCE_SNAP_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === 'boolean') return parsed;
    if (typeof parsed === 'object' && parsed !== null && typeof (parsed as { enabled?: unknown }).enabled === 'boolean') {
      return (parsed as { enabled: boolean }).enabled;
    }
    return false;
  } catch {
    return false;
  }
}

export function saveDistanceSnapEnabled(
  enabled: boolean,
  storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(DISTANCE_SNAP_STORAGE_KEY, JSON.stringify({ enabled: Boolean(enabled) }));
  } catch {
    /* session still works */
  }
}

export interface DistanceSnapReferenceOptions {
  excludeIds?: ReadonlySet<string>;
  replaceLeniencyMs?: number;
}

/**
 * Pick the earliest non-spinner object (optionally restricted to selectedIds).
 * Preserves array order when timestamps are equal; returns null if none match.
 */
export function findDistanceSnapAnchor<T extends { id: string; kind: string; time: number }>(
  objects: readonly T[],
  selectedIds?: ReadonlySet<string>,
): T | null {
  let earliest: T | null = null;
  for (const item of objects) {
    if (item.kind === 'spinner') continue;
    if (selectedIds !== undefined && !selectedIds.has(item.id)) continue;
    if (!earliest || item.time < earliest.time) earliest = item;
  }
  return earliest;
}

/**
 * Find the preceding non-spinner object before targetTime (minus optional replace leniency).
 * Returns null if none exists.
 */
export function findDistanceSnapReference(
  objects: readonly DerivedObject[],
  targetTime: number,
  opts: DistanceSnapReferenceOptions = {},
): DerivedObject | null {
  const leniency = opts.replaceLeniencyMs ?? 0;
  const cutoff = targetTime - leniency;
  const excludeIds = opts.excludeIds;
  for (let i = objects.length - 1; i >= 0; i--) {
    const item = objects[i];
    if (item.object.kind === 'spinner') continue;
    if (excludeIds?.has(item.object.id)) continue;
    if (item.time < cutoff) return item;
  }
  return null;
}

/**
 * Compute the osu!stable-style single distance snap ring around the previous object's end position.
 * Radius = (targetTime - ref.endTime) * sliderVelocityAt(ref.time) * distanceSpacing.
 */
export function computeDistanceSnapRing(
  derived: {
    objects: readonly DerivedObject[];
    beatmap: {
      data: { difficulty: { sliderMultiplier: number } };
      controlPoints: Parameters<typeof sliderVelocityAt>[2];
    };
  },
  targetTime: number,
  distanceSpacing: number,
  opts: DistanceSnapReferenceOptions = {},
): DistanceSnapRing | null {
  const ref = findDistanceSnapReference(derived.objects, targetTime, opts);
  if (!ref) return null;
  const dt = targetTime - ref.endTime;
  if (!(dt > 0)) return null;
  const velocity = sliderVelocityAt(ref.time, derived.beatmap.data.difficulty.sliderMultiplier, derived.beatmap.controlPoints);
  if (!Number.isFinite(velocity) || velocity <= 0) return null;
  const spacing = normalizeDistanceSpacing(distanceSpacing);
  const radius = dt * velocity * spacing;
  if (!Number.isFinite(radius) || radius <= 0) return null;
  return {
    cx: ref.endX,
    cy: ref.endY,
    radius,
    refTime: ref.time,
    refEndTime: ref.endTime,
    spacing,
  };
}

/**
 * Snap cursor onto the distance snap ring, converging along the ring to the nearest
 * in-bounds intersection when the cursor angle points outside [minX, maxX] x [minY, maxY].
 * Returns null when the entire ring lies outside bounds.
 */
export function snapPointToDistanceRing(
  cursor: { x: number; y: number },
  ring: Pick<DistanceSnapRing, 'cx' | 'cy' | 'radius'>,
  bounds: DistanceSnapBounds = DEFAULT_DISTANCE_SNAP_BOUNDS,
): { x: number; y: number } | null {
  if (!Number.isFinite(ring.radius) || ring.radius <= 0) return null;
  const { minX, maxX, minY, maxY } = bounds;
  const dx = cursor.x - ring.cx;
  const dy = cursor.y - ring.cy;
  const angle = Math.hypot(dx, dy) > 1e-9 ? Math.atan2(dy, dx) : 0;
  const rawX = ring.cx + Math.cos(angle) * ring.radius;
  const rawY = ring.cy + Math.sin(angle) * ring.radius;
  const eps = 1e-9;

  if (rawX >= minX - eps && rawX <= maxX + eps && rawY >= minY - eps && rawY <= maxY + eps) {
    return {
      x: Math.min(maxX, Math.max(minX, rawX)),
      y: Math.min(maxY, Math.max(minY, rawY)),
    };
  }

  const r2 = ring.radius * ring.radius;
  const candidates: { x: number; y: number }[] = [];

  for (const bx of [minX, maxX]) {
    const ddx = bx - ring.cx;
    const disc = r2 - ddx * ddx;
    if (disc >= -eps) {
      const sy = Math.sqrt(Math.max(0, disc));
      for (const cyCandidate of sy > 0 ? [ring.cy - sy, ring.cy + sy] : [ring.cy]) {
        if (cyCandidate >= minY - eps && cyCandidate <= maxY + eps) {
          candidates.push({ x: bx, y: Math.min(maxY, Math.max(minY, cyCandidate)) });
        }
      }
    }
  }

  for (const by of [minY, maxY]) {
    const ddy = by - ring.cy;
    const disc = r2 - ddy * ddy;
    if (disc >= -eps) {
      const sx = Math.sqrt(Math.max(0, disc));
      for (const cxCandidate of sx > 0 ? [ring.cx - sx, ring.cx + sx] : [ring.cx]) {
        if (cxCandidate >= minX - eps && cxCandidate <= maxX + eps) {
          candidates.push({ x: Math.min(maxX, Math.max(minX, cxCandidate)), y: by });
        }
      }
    }
  }

  if (candidates.length === 0) return null;

  let best = candidates[0];
  let bestDist2 = (best.x - rawX) ** 2 + (best.y - rawY) ** 2;
  for (let i = 1; i < candidates.length; i++) {
    const candidate = candidates[i];
    const dist2 = (candidate.x - rawX) ** 2 + (candidate.y - rawY) ** 2;
    if (dist2 < bestDist2) {
      best = candidate;
      bestDist2 = dist2;
    }
  }
  return best;
}

export function drawDistanceSnapOverlay(
  ctx: CanvasRenderingContext2D,
  scale: number,
  overlay: DistanceSnapOverlay,
): void {
  const { ring, targetPoint, temporary } = overlay;
  if (!Number.isFinite(ring.radius) || ring.radius <= 0) return;

  ctx.save();

  // Faint dashed reference for the full ring (visible even outside playfield edges).
  ctx.strokeStyle = temporary ? 'rgba(255, 102, 171, 0.24)' : 'rgba(255, 102, 171, 0.16)';
  ctx.lineWidth = 1 / scale;
  ctx.setLineDash([4 / scale, 4 / scale]);
  ctx.beginPath();
  ctx.arc(ring.cx, ring.cy, ring.radius, 0, Math.PI * 2);
  ctx.stroke();

  // Crisp solid arc clipped inside the 512x384 playfield.
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, 512, 384);
  ctx.clip();
  ctx.setLineDash([]);
  ctx.strokeStyle = temporary ? 'rgba(255, 102, 171, 0.72)' : 'rgba(255, 102, 171, 0.55)';
  ctx.lineWidth = 1.25 / scale;
  ctx.beginPath();
  ctx.arc(ring.cx, ring.cy, ring.radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Reference end position anchor dot.
  ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(255, 102, 171, 0.78)';
  ctx.beginPath();
  ctx.arc(ring.cx, ring.cy, 2.75 / scale, 0, Math.PI * 2);
  ctx.fill();

  if (targetPoint) {
    ctx.strokeStyle = temporary ? 'rgba(255, 102, 171, 0.55)' : 'rgba(255, 102, 171, 0.42)';
    ctx.lineWidth = 1 / scale;
    ctx.setLineDash([3 / scale, 3 / scale]);
    ctx.beginPath();
    ctx.moveTo(ring.cx, ring.cy);
    ctx.lineTo(targetPoint.x, targetPoint.y);
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.fillStyle = '#ff66ab';
    ctx.strokeStyle = '#171923';
    ctx.lineWidth = 1.25 / scale;
    ctx.beginPath();
    ctx.arc(targetPoint.x, targetPoint.y, 3.5 / scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  ctx.restore();
}
