import { computeSliderPath, LAZER_FORMAT_VERSION, positionAt, segmentControlPoints, type SliderPathType } from '../objects/sliderPath';
import type { HitObject, PathPoint } from '../beatmap/types';

export const TRANSFORM_CENTER = { x: 256, y: 192 } as const;

export interface TransformObjectState {
  time: number;
  endTime?: number;
  newCombo: boolean;
  x: number;
  y: number;
  curvePoints?: PathPoint[];
  pixelLength?: number | null;
}

export interface TransformEntry {
  id: string;
  before: TransformObjectState;
  after: TransformObjectState;
}

export interface ReverseTarget {
  object: HitObject;
  endTime: number;
}

const SAME_EPS = 1e-9;

export interface ReverseSliderOptions {
  pixelLength?: number | null;
  formatVersion?: number;
}

interface WorkingPoint {
  x: number;
  y: number;
  type?: SliderPathType;
  boundaryStyle?: 'explicit' | 'duplicate';
}

// https://github.com/ppy/osu/blob/master/osu.Game/Rulesets/Objects/SliderPathExtensions.cs
export function reverseSliderPoints(points: readonly PathPoint[], options: ReverseSliderOptions = {}): PathPoint[] {
  if (points.length <= 1) return [...points];

  const formatVersion = options.formatVersion ?? LAZER_FORMAT_VERSION;
  let working: WorkingPoint[] = [];
  let runStart = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.type !== undefined) runStart = i;
    const prevRaw = points[i - 1];
    if (i > 0 && working.length > 0 && p.type === undefined &&
        p.x === prevRaw.x && p.y === prevRaw.y && i < points.length - 1) {
      const runType = points[runStart].type ?? 'L';
      const isLegacyCatmullSkip = runType === 'C' && formatVersion < LAZER_FORMAT_VERSION && i - runStart > 1;
      if (!isLegacyCatmullSkip) {
        const prev = working[working.length - 1];
        if (prev.type === undefined) {
          prev.type = runType;
          if (working.length > 1) prev.boundaryStyle = 'duplicate';
        }
        continue;
      }
    }
    const point: WorkingPoint = { x: p.x, y: p.y };
    if (p.type !== undefined) {
      point.type = p.type;
      if (working.length > 0) point.boundaryStyle = 'explicit';
    }
    working.push(point);
  }
  if (working.length <= 1) return working.map(({ x, y, type }) => ({ x, y, ...(type ? { type } : {}) }));

  const pathOptions = { expectedDistance: options.pixelLength ?? null, formatVersion };
  let basePath = computeSliderPath(points, pathOptions);
  const validPath = Number.isFinite(basePath.distance) && basePath.distance > 0 && basePath.path.length > 0;
  if (validPath && basePath.distance > 1e-7) {
    const expanded: PathPoint[] = [];
    const segmentRanges: Array<{ startIdx: number; endIdx: number }> = [];
    const legacySegments = formatVersion < LAZER_FORMAT_VERSION && working.some(p => p.type === 'P')
      ? segmentControlPoints(points, formatVersion) : undefined;
    let segmentIndex = 0;
    let currentType: SliderPathType = 'L';
    let startIdx = 0;
    for (let i = 0; i < working.length; i++) {
      const { x, y, type } = working[i];
      if (i === 0 || type !== undefined) {
        currentType = legacySegments?.[segmentIndex]?.type ?? type ?? 'L';
        segmentIndex++;
      }
      const last = i === working.length - 1;
      const startsSegment = !last && (type !== undefined || i === 0 || currentType === 'L');
      expanded.push(startsSegment ? { x, y, type: currentType } : { x, y });
      if (i > 0 && (startsSegment || last)) {
        segmentRanges.push({ startIdx, endIdx: i });
        startIdx = i;
      }
    }

    const expandedPath = computeSliderPath(expanded, pathOptions);
    const denom = expandedPath.distance > 1e-7 ? expandedPath.distance : basePath.distance;
    const segmentEnds = expandedPath.segmentEndDistances.map((d) => d / denom);
    const overCount = segmentEnds.filter((se) => se >= 1).length;
    let keptSegmentEnds = segmentEnds;
    if (overCount > 1 && segmentRanges.length === segmentEnds.length) {
      const keepSegments = segmentEnds.length - (overCount - 1);
      const lastKeptEndIdx = segmentRanges[keepSegments - 1].endIdx;
      working = working.slice(0, lastKeptEndIdx + 1);
      const { x, y } = working[lastKeptEndIdx];
      basePath = computeSliderPath([...expanded.slice(0, lastKeptEndIdx), { x, y }], pathOptions);
      keptSegmentEnds = basePath.segmentEndDistances.map(d => d / basePath.distance);
    }

    if (working.length >= 3 && expanded[working.length - 3].type === 'P' &&
        working[working.length - 2].type === undefined && keptSegmentEnds.length > 0) {
      const lastSegmentStart = keptSegmentEnds.length > 1 ? keptSegmentEnds[keptSegmentEnds.length - 2] : 0;
      const midPos = positionAt(basePath, (lastSegmentStart + 1) / 2);
      working[working.length - 2] = { x: midPos.x, y: midPos.y };
    }
  }

  const endPos = validPath ? positionAt(basePath, 1) : working[working.length - 1];
  working[working.length - 1] = { x: endPos.x, y: endPos.y };
  const reversed: WorkingPoint[] = [];
  let lastType: SliderPathType | undefined;
  for (let i = 0; i < working.length; i++) {
    const p = working[i];
    if (i === working.length - 1) {
      reversed.unshift({ x: p.x, y: p.y, type: lastType });
    } else if (p.type !== undefined) {
      reversed.unshift({ x: p.x, y: p.y, type: lastType, boundaryStyle: p.boundaryStyle });
      lastType = p.type;
    } else {
      reversed.unshift({ x: p.x, y: p.y });
    }
  }

  const result: PathPoint[] = [];
  let activeType = reversed[0].type ?? 'L';
  for (let i = 0; i < reversed.length; i++) {
    const { x, y, type, boundaryStyle } = reversed[i];
    if (i === 0) {
      result.push({ x, y, ...(type ? { type } : {}) });
    } else if (i === reversed.length - 1 || type === undefined) {
      result.push({ x, y });
    } else if (boundaryStyle === 'duplicate' && type === activeType) {
      result.push({ x, y }, { x, y });
    } else {
      activeType = type;
      result.push({ x, y, type });
    }
  }
  return result;
}

function stateOf(object: HitObject): TransformObjectState {
  const base: TransformObjectState = { time: object.time, newCombo: object.newCombo, x: object.x, y: object.y };
  if (object.kind === 'spinner') {
    base.endTime = object.endTime;
  } else if (object.kind === 'slider') {
    base.curvePoints = object.curvePoints.map((p) => ({ ...p }));
    base.pixelLength = object.pixelLength;
  }
  return base;
}

function mapPoint(state: TransformObjectState, fn: (x: number, y: number) => { x: number; y: number }): TransformObjectState {
  const next: TransformObjectState = { ...state, x: fn(state.x, state.y).x, y: fn(state.x, state.y).y };
  if (state.curvePoints) {
    next.curvePoints = state.curvePoints.map((p) => ({ ...p, ...fn(p.x, p.y) }));
  }
  return next;
}

function pointsEqual(a: readonly PathPoint[], b: readonly PathPoint[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((p, i) => {
    const q = b[i];
    return Math.abs(p.x - q.x) < SAME_EPS && Math.abs(p.y - q.y) < SAME_EPS && p.type === q.type;
  });
}

function sameState(before: TransformObjectState, after: TransformObjectState): boolean {
  if (Math.abs(after.x - before.x) >= SAME_EPS || Math.abs(after.y - before.y) >= SAME_EPS) return false;
  if (after.time !== before.time || after.newCombo !== before.newCombo) return false;
  if ((after.endTime ?? null) !== (before.endTime ?? null)) return false;
  if (before.curvePoints || after.curvePoints) {
    if (!before.curvePoints || !after.curvePoints) return false;
    if (!pointsEqual(before.curvePoints, after.curvePoints)) return false;
    if ((after.pixelLength ?? null) !== (before.pixelLength ?? null)) return false;
  }
  return true;
}

function buildSpatialEntries(
  objects: readonly HitObject[],
  fn: (x: number, y: number) => { x: number; y: number },
): TransformEntry[] {
  const entries: TransformEntry[] = [];
  for (const object of objects) {
    if (object.kind === 'spinner') continue;
    const before = stateOf(object);
    const after = mapPoint(before, fn);
    if (!sameState(before, after)) entries.push({ id: object.id, before, after });
  }
  return entries;
}

export function buildFlipEntries(objects: readonly HitObject[], axis: 'h' | 'v'): TransformEntry[] {
  return buildSpatialEntries(objects, (x, y) =>
    axis === 'h' ? { x: 512 - x, y } : { x, y: 384 - y },
  );
}

export function buildRotate90Entries(objects: readonly HitObject[], dir: 'cw' | 'ccw'): TransformEntry[] {
  return buildSpatialEntries(objects, (x, y) =>
    dir === 'cw' ? { x: 448 - y, y: x - 64 } : { x: 64 + y, y: 448 - x },
  );
}

export function buildRotateAroundEntries(
  objects: readonly HitObject[],
  pivot: { x: number; y: number },
  degreesClockwise: number,
): TransformEntry[] {
  if (!Number.isFinite(degreesClockwise)) return [];
  const theta = (degreesClockwise * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  return buildSpatialEntries(objects, (x, y) => {
    const dx = x - pivot.x;
    const dy = y - pivot.y;
    return {
      x: pivot.x + dx * cos - dy * sin,
      y: pivot.y + dx * sin + dy * cos,
    };
  });
}

export function buildScaleXYEntries(
  objects: readonly HitObject[],
  pivot: { x: number; y: number },
  sx: number,
  sy: number,
  formatVersion?: number,
  snapSliderLength?: (distance: number, time: number) => number,
): TransformEntry[] {
  const ax = Math.abs(sx);
  const ay = Math.abs(sy);
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || ax < 1e-4 || ay < 1e-4) return [];
  const entries: TransformEntry[] = [];
  for (const object of objects) {
    if (object.kind === 'spinner') continue;
    const before = stateOf(object);
    const after = mapPoint(before, (x, y) => ({
      x: pivot.x + (x - pivot.x) * sx,
      y: pivot.y + (y - pivot.y) * sy,
    }));
    if (before.curvePoints && after.curvePoints) {
      const identityScale = Math.abs(ax - 1) < 1e-6 && Math.abs(ay - 1) < 1e-6;
      if (before.pixelLength != null) {
        let rawLength: number;
        if (Math.abs(ax - ay) < 1e-6) {
          rawLength = before.pixelLength * ax;
        } else {
          const beforePath = computeSliderPath(before.curvePoints, { expectedDistance: before.pixelLength, formatVersion });
          if (beforePath.calculatedDistance > 1e-6 && Math.abs(before.pixelLength - beforePath.calculatedDistance) < 1e-3) {
            const afterCalc = computeSliderPath(after.curvePoints, { formatVersion }).calculatedDistance;
            rawLength = Math.abs(afterCalc - beforePath.calculatedDistance) < 1e-6
              ? before.pixelLength
              : afterCalc > 1e-6
                ? afterCalc
                : Math.max(1, before.pixelLength * Math.max(ax, ay));
          } else {
            let scaledVisible = 0;
            for (let i = 1; i < beforePath.path.length; i++) {
              const dx = (beforePath.path[i].x - beforePath.path[i - 1].x) * sx;
              const dy = (beforePath.path[i].y - beforePath.path[i - 1].y) * sy;
              scaledVisible += Math.hypot(dx, dy);
            }
            rawLength = scaledVisible > 1e-6
              ? scaledVisible
              : Math.max(1, before.pixelLength * Math.max(ax, ay));
          }
        }
        const lengthChanged = !identityScale && Math.abs(rawLength - before.pixelLength) >= 1e-6;
        after.pixelLength = snapSliderLength && lengthChanged
          ? snapSliderLength(rawLength, object.time)
          : rawLength;
      } else if (snapSliderLength && !identityScale && !pointsEqual(before.curvePoints, after.curvePoints)) {
        const beforeCalc = computeSliderPath(before.curvePoints, { formatVersion }).calculatedDistance;
        const afterCalc = computeSliderPath(after.curvePoints, { formatVersion }).calculatedDistance;
        if (Math.abs(afterCalc - beforeCalc) >= 1e-6) {
          after.pixelLength = snapSliderLength(afterCalc > 1e-6 ? afterCalc : 1, object.time);
        }
      }
    }
    if (!sameState(before, after)) entries.push({ id: object.id, before, after });
  }
  return entries;
}

export function buildReverseEntries(targets: readonly ReverseTarget[], formatVersion?: number): TransformEntry[] {
  if (targets.length === 0) return [];
  const minStart = Math.min(...targets.map((t) => t.object.time));
  const maxEnd = Math.max(...targets.map((t) => t.endTime));
  const items = targets.map((t) => {
    const before = stateOf(t.object);
    return { before, afterTime: Math.round(minStart + (maxEnd - t.endTime)), endTime: t.endTime, object: t.object };
  });
  let first = items[0];
  for (const item of items) {
    if (
      item.afterTime < first.afterTime ||
      (item.afterTime === first.afterTime &&
        (item.endTime > first.endTime ||
          (item.endTime === first.endTime &&
            (item.before.time > first.before.time ||
              (item.before.time === first.before.time && item.object.id > first.object.id)))))
    ) {
      first = item;
    }
  }
  const entries: TransformEntry[] = [];
  for (const item of items) {
    const after: TransformObjectState = {
      ...item.before,
      time: item.afterTime,
      newCombo: item === first,
    };
    if (item.object.kind === 'spinner') {
      after.endTime = item.afterTime + (item.endTime - item.before.time);
    }
    if (item.before.curvePoints) {
      after.curvePoints = reverseSliderPoints(item.before.curvePoints, {
        pixelLength: item.before.pixelLength,
        formatVersion,
      });
      after.x = after.curvePoints[0].x;
      after.y = after.curvePoints[0].y;
    }
    if (!sameState(item.before, after)) {
      entries.push({ id: item.object.id, before: item.before, after });
    }
  }
  return entries;
}

export function cloneWithTransformState<T extends HitObject>(object: T, state: TransformObjectState): T {
  const clone = structuredClone(object);
  clone.time = state.time;
  clone.newCombo = state.newCombo;
  clone.x = state.x;
  clone.y = state.y;
  if (clone.kind === 'spinner' && state.endTime !== undefined) {
    clone.endTime = state.endTime;
  } else if (clone.kind === 'slider') {
    if (state.curvePoints) clone.curvePoints = state.curvePoints.map((p) => ({ ...p }));
    if (state.pixelLength !== undefined) clone.pixelLength = state.pixelLength;
  }
  return clone;
}
