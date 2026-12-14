// Nearby-object snapping from ppy OsuHitObjectComposer / OsuBlueprintContainer.
// This is positional overlap only: no distance/grid snapping or time changes.
import type { EditorSelection } from '../core/selection';
import { stackOffset } from '../core/stacking';
import { positionAt, segmentControlPoints, type Vec2 } from '../objects/sliderPath';
import type { DerivedObject, EditorDerivedState } from './derivedState';

/** ppy OsuHitObject.OBJECT_RADIUS(64) * 0.10, in gamefield coordinates, independent of CS. */
export const OBJECT_SNAP_RADIUS = 6.4;

export interface ObjectSnapShape {
  /** Actual, unstacked coordinates; never mutate the shared derived paths. */
  points: readonly Vec2[];
  /** Displayed stack displacement on both axes (editor mode has none). */
  offset: number;
}

/** Head, actual path endpoint (not repeat parity), and visible path kinks, as in ppy. */
export function objectSnapShape(
  item: DerivedObject,
  circleScale: number,
  mode: 'editor' | 'gameplay',
  formatVersion: number,
): ObjectSnapShape {
  const object = item.object;
  const points: Vec2[] = [object.kind === 'spinner' ? { x: 256, y: 192 } : { x: object.x, y: object.y }];
  if (object.kind === 'slider') {
    if (item.path?.path.length) points.push(positionAt(item.path, 1));
    const segments = segmentControlPoints(object.curvePoints, formatVersion);
    segments.forEach((segment, index) => {
      if (index > 0 && segment.points.length) points.push(segment.points[0]);
      if (segment.type === 'L') points.push(...segment.points.slice(1, -1));
    });
  }
  return { points, offset: mode === 'editor' ? 0 : stackOffset(item.stackHeight, circleScale) };
}

/** First visible target blueprint wins; choose its closest snap point, then return unstacked data. */
export function snapToNearbyObject(position: Vec2, targets: readonly ObjectSnapShape[]): Vec2 | null {
  for (const target of targets) {
    let closest: Vec2 | null = null;
    let distance = OBJECT_SNAP_RADIUS;
    for (const point of target.points) {
      const next = Math.hypot(point.x + target.offset - position.x, point.y + target.offset - position.y);
      if (next < distance) { distance = next; closest = point; }
    }
    if (closest) return { x: closest.x, y: closest.y };
  }
  return null;
}

/** Any selected object's snap point can align the entire group; preserve all relative positions. */
export function snapObjectTranslation(
  sources: readonly ObjectSnapShape[],
  delta: Vec2,
  targets: readonly ObjectSnapShape[],
): Vec2 | null {
  for (const source of sources) {
    for (const point of source.points) {
      const target = snapToNearbyObject({ x: point.x + source.offset + delta.x, y: point.y + source.offset + delta.y }, targets);
      if (target) return { x: target.x - point.x, y: target.y - point.y };
    }
  }
  return null;
}

/** Lazy snapshots avoid rebuilding visible slider snap points for unchanged placement ghosts. */
export class ObjectSnapProvider {
  private signature = '';
  private targets: readonly ObjectSnapShape[] = [];
  private readonly derived: EditorDerivedState;
  private readonly selection: EditorSelection;

  constructor(derived: EditorDerivedState, selection: EditorSelection) {
    this.derived = derived;
    this.selection = selection;
  }

  getTargets(time: number, mode: 'editor' | 'gameplay'): readonly ObjectSnapShape[] {
    const signature = [this.derived.revision, this.selection.revision, time, mode].join('|');
    if (signature !== this.signature) {
      this.signature = signature;
      this.targets = this.derived.visibleAt(time, mode).reverse()
        .filter(item => !this.selection.has(item.object.id))
        .map(item => objectSnapShape(item, this.derived.circleScale, mode, this.derived.formatVersion));
    }
    return this.targets;
  }
}
