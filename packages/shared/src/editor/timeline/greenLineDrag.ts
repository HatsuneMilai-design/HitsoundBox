import { DEFAULT_BEAT_LENGTH, DEFAULT_METER } from '../beatmap/controlPoints';
import type { HitObject, TimingPointRow } from '../beatmap/types';
import { activeRedLineIndex, type GridRedLine } from './grid';
import { firstMatchingIndex } from './lanes';
import { timingMarkerKey } from './timingMarkers';
import type { TimingMarks } from './timingMarks';

export const GREEN_LINE_COLLISION_MS = 1;
const GRID_EPS = 1e-6;

export interface GreenLineMove {
  before: TimingPointRow;
  after: TimingPointRow;
}

/** 严格吸附到实际绘制出来的细分线（不跨过后续红线边界，与 generateGridTicks 一致）。 */
function snapTimeToVisibleGridLine(t: number, reds: readonly GridRedLine[], divisor: number): number {
  if (!Number.isFinite(t) || !(divisor >= 1) || reds.length === 0) return t;
  const idx = activeRedLineIndex(t, reds);
  const candidates: number[] = [];

  const pushSegmentTick = (segIdx: number) => {
    if (segIdx < 0 || segIdx >= reds.length) return;
    const { time: segStart, beatLength } = reds[segIdx];
    if (!(beatLength > 0) || !Number.isFinite(beatLength)) return;
    const step = beatLength / divisor;
    if (!(step > 0) || !Number.isFinite(step)) return;
    const segEnd = segIdx + 1 < reds.length ? reds[segIdx + 1].time : Number.POSITIVE_INFINITY;
    const kMin = segIdx === 0 ? Number.NEGATIVE_INFINITY : 0;
    const kMax = Number.isFinite(segEnd) ? Math.floor((segEnd - segStart) / step - GRID_EPS) : Number.POSITIVE_INFINITY;
    if (kMax < kMin) return;
    const k = Math.max(kMin, Math.min(kMax, Math.round((t - segStart) / step)));
    if (Number.isFinite(k)) candidates.push(segStart + k * step);
  };

  pushSegmentTick(idx - 1);
  pushSegmentTick(idx);
  pushSegmentTick(idx + 1);

  if (candidates.length === 0) return t;
  let best = candidates[0];
  let bestDist = Math.abs(best - t);
  for (let i = 1; i < candidates.length; i++) {
    const dist = Math.abs(candidates[i] - t);
    if (dist < bestDist) {
      best = candidates[i];
      bestDist = dist;
    }
  }
  return best;
}

export function collectDraggableGreenLines(
  anchor: TimingPointRow, allRows: readonly TimingPointRow[], marks?: TimingMarks,
): TimingPointRow[] {
  if (anchor.uninherited) return [];
  if (!marks?.marked.has(timingMarkerKey(anchor))) return [anchor];
  const moving = allRows.filter(row => !row.uninherited && marks.marked.has(timingMarkerKey(row)));
  if (!moving.some(row => anchor.id ? row.id === anchor.id : row === anchor)) moving.push(anchor);
  return moving;
}

export interface TimingDragCollisionIndex {
  readonly staticRedTimes: readonly number[];
  readonly staticGreenTimes: readonly number[];
}

export function buildTimingDragCollisionIndex(
  movingRows: readonly TimingPointRow[], allRows: readonly TimingPointRow[],
): TimingDragCollisionIndex {
  const moving = new Set(movingRows.map(row => row.id ?? row));
  const staticRedTimes: number[] = [], staticGreenTimes: number[] = [];
  for (const row of allRows) {
    if (moving.has(row.id ?? row) || !Number.isFinite(row.time)) continue;
    (row.uninherited ? staticRedTimes : staticGreenTimes).push(row.time);
  }
  staticRedTimes.sort((a, b) => a - b);
  staticGreenTimes.sort((a, b) => a - b);
  return { staticRedTimes, staticGreenTimes };
}

function collides(times: readonly number[], time: number, prevRedTime?: number, nextRedTime?: number): boolean {
  const i = firstMatchingIndex(times, t => t >= time);
  const blocks = (t: number) => {
    const distance = Math.abs(time - t);
    return t === prevRedTime || t === nextRedTime ? distance < GREEN_LINE_COLLISION_MS : distance <= GREEN_LINE_COLLISION_MS;
  };
  return (i > 0 && blocks(times[i - 1])) || (i < times.length && blocks(times[i]));
}

export function resolveGreenLineDragDelta(params: {
  anchorTime: number;
  movingRows: readonly TimingPointRow[];
  allRows: readonly TimingPointRow[];
  pointerDeltaMs: number;
  redLines: readonly GridRedLine[];
  divisor: number;
  lastValidDelta: number;
  collisionIndex?: TimingDragCollisionIndex;
}): { delta: number; blocked: boolean } {
  const { anchorTime, movingRows, allRows, pointerDeltaMs, redLines, divisor, lastValidDelta } = params;
  if (!movingRows.length) return { delta: 0, blocked: false };
  const reds = redLines.length ? redLines : [{ time: 0, beatLength: DEFAULT_BEAT_LENGTH, meter: DEFAULT_METER }];
  const snapped = Math.round(snapTimeToVisibleGridLine(anchorTime + pointerDeltaMs, reds, divisor));
  const earliest = movingRows.reduce((min, row) => Math.min(min, row.time), Infinity);
  const candidateDelta = Math.max(-earliest, snapped - anchorTime);
  if (candidateDelta === 0) return { delta: 0, blocked: false };

  // 只检查落点，允许越过已占用的细分线。用原始行身份排除组内成员。
  const { staticGreenTimes } = params.collisionIndex ?? buildTimingDragCollisionIndex(movingRows, allRows);
  for (const moving of movingRows) {
    if (collides(staticGreenTimes, moving.time + candidateDelta)) {
      return { delta: lastValidDelta, blocked: true };
    }
  }
  return { delta: candidateDelta, blocked: false };
}

export function collectDraggableTimingLines(
  anchor: TimingPointRow, allRows: readonly TimingPointRow[], marks?: TimingMarks,
): TimingPointRow[] {
  if (anchor.uninherited) return [anchor];
  return collectDraggableGreenLines(anchor, allRows, marks);
}

export interface RedLineSegmentScope {
  movingRows: TimingPointRow[];
  /** null 表示整图，空数组表示本段没有物件。 */
  movingObjectIds: string[] | null;
  prevRedTime?: number;
  nextRedTime?: number;
  isWholeMap: boolean;
}

export function collectRedLineSegmentScope(
  anchorRow: TimingPointRow, allRows: readonly TimingPointRow[], hitObjects: readonly Pick<HitObject, 'id' | 'time'>[],
): RedLineSegmentScope {
  // 稳定排序保留同刻红线的原始顺序，不能按时间查找锚点。
  const reds = allRows.filter(row => row.uninherited).sort((a, b) => a.time - b.time);
  const idx = reds.findIndex(row => anchorRow.id ? row.id === anchorRow.id : row === anchorRow);
  if (idx < 0) return { movingRows: [anchorRow], movingObjectIds: [], isWholeMap: false };
  if (reds.length === 1) return { movingRows: [...allRows], movingObjectIds: null, isWholeMap: true };

  const prevRedTime = reds[idx - 1]?.time;
  const nextRedTime = reds[idx + 1]?.time;
  const lower = idx === 0 ? -Infinity : reds[idx].time;
  const upper = nextRedTime ?? Infinity;
  const inSegment = (time: number) => time >= lower && time < upper;
  return {
    movingRows: allRows.filter(row => row.uninherited ? row === reds[idx] : inSegment(row.time)),
    movingObjectIds: hitObjects.filter(object => inSegment(object.time)).map(object => object.id),
    prevRedTime, nextRedTime, isWholeMap: false,
  };
}

export function resolveTimingLineDragDelta(params: {
  anchorRow: TimingPointRow;
  movingRows: readonly TimingPointRow[];
  allRows: readonly TimingPointRow[];
  pointerDeltaMs: number;
  redLines: readonly GridRedLine[];
  divisor: number;
  lastValidDelta: number;
  collisionIndex?: TimingDragCollisionIndex;
  minObjectTime?: number;
  maxObjectTime?: number;
  prevRedTime?: number;
  nextRedTime?: number;
  stepMs?: number;
}): { delta: number; blocked: boolean } {
  const { anchorRow, movingRows, allRows, pointerDeltaMs, redLines, divisor, lastValidDelta } = params;
  const { minObjectTime, maxObjectTime, prevRedTime, nextRedTime } = params;
  const stepMs = params.stepMs && Number.isFinite(params.stepMs) && params.stepMs > 0 ? params.stepMs : undefined;
  if (!movingRows.length) return { delta: 0, blocked: false };
  let candidateDelta: number;
  if (stepMs) {
    candidateDelta = Math.round(pointerDeltaMs / stepMs) * stepMs || 0;
  } else {
    const reds = redLines.length ? redLines : [{ time: 0, beatLength: DEFAULT_BEAT_LENGTH, meter: DEFAULT_METER }];
    const snapped = Math.round(snapTimeToVisibleGridLine(anchorRow.time + pointerDeltaMs, reds, divisor));
    candidateDelta = snapped - anchorRow.time;
  }
  if (candidateDelta < 0) {
    // 首段允许红线移到负时间，仅绿线和物件受零点约束。
    let earliest = minObjectTime !== undefined && Number.isFinite(minObjectTime) ? minObjectTime : Infinity;
    for (const row of movingRows) {
      if (prevRedTime !== undefined || !row.uninherited) earliest = Math.min(earliest, row.time);
    }
    const lower = prevRedTime === undefined ? 0 : prevRedTime + GREEN_LINE_COLLISION_MS;
    let minDelta = Math.min(0, lower - earliest);
    if (stepMs) minDelta = Math.ceil(minDelta / stepMs) * stepMs;
    candidateDelta = Math.max(minDelta, candidateDelta) || 0;
  } else if (candidateDelta > 0 && nextRedTime !== undefined) {
    let latest = maxObjectTime !== undefined && Number.isFinite(maxObjectTime) ? maxObjectTime : -Infinity;
    for (const row of movingRows) latest = Math.max(latest, row.time);
    let maxDelta = Math.max(0, nextRedTime - GREEN_LINE_COLLISION_MS - latest);
    if (stepMs) maxDelta = Math.floor(maxDelta / stepMs) * stepMs;
    candidateDelta = Math.min(maxDelta, candidateDelta) || 0;
  }
  if (candidateDelta === 0) return { delta: 0, blocked: false };

  const index = params.collisionIndex ?? buildTimingDragCollisionIndex(movingRows, allRows);
  for (const moving of movingRows) {
    const times = moving.uninherited ? index.staticRedTimes : index.staticGreenTimes;
    if (collides(times, moving.time + candidateDelta, prevRedTime, nextRedTime)) {
      return { delta: lastValidDelta, blocked: true };
    }
  }
  return { delta: candidateDelta, blocked: false };
}

export function buildGreenLineMoves(movingRows: readonly TimingPointRow[], delta: number): GreenLineMove[] {
  if (delta === 0) return [];
  return movingRows.map(before => ({ before, after: { ...before, time: before.time + delta } }));
}
