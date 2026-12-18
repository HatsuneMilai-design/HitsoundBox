import { DEFAULT_BEAT_LENGTH, DEFAULT_METER } from '../beatmap/controlPoints';
import type { TimingPointRow } from '../beatmap/types';
import { activeRedLineIndex, type GridRedLine } from './grid';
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
  if (!moving.includes(anchor)) moving.push(anchor);
  return moving;
}

export function resolveGreenLineDragDelta(params: {
  anchorTime: number;
  movingRows: readonly TimingPointRow[];
  allRows: readonly TimingPointRow[];
  pointerDeltaMs: number;
  redLines: readonly GridRedLine[];
  divisor: number;
  lastValidDelta: number;
}): { delta: number; blocked: boolean } {
  const { anchorTime, movingRows, allRows, pointerDeltaMs, redLines, divisor, lastValidDelta } = params;
  if (!movingRows.length) return { delta: 0, blocked: false };
  const reds = redLines.length ? redLines : [{ time: 0, beatLength: DEFAULT_BEAT_LENGTH, meter: DEFAULT_METER }];
  const snapped = Math.round(snapTimeToVisibleGridLine(anchorTime + pointerDeltaMs, reds, divisor));
  const earliest = movingRows.reduce((min, row) => Math.min(min, row.time), Infinity);
  const candidateDelta = Math.max(-earliest, snapped - anchorTime);
  if (candidateDelta === 0) return { delta: 0, blocked: false };

  // 只检查落点，允许越过已占用的细分线。用原始行身份排除组内成员。
  const movingSet = new Set(movingRows);
  const staticGreens = allRows.filter(row => !row.uninherited && !movingSet.has(row));
  for (const moving of movingRows) {
    const time = moving.time + candidateDelta;
    if (staticGreens.some(row => Math.abs(time - row.time) <= GREEN_LINE_COLLISION_MS)) {
      return { delta: lastValidDelta, blocked: true };
    }
  }
  return { delta: candidateDelta, blocked: false };
}

export function buildGreenLineMoves(movingRows: readonly TimingPointRow[], delta: number): GreenLineMove[] {
  if (delta === 0) return [];
  return movingRows.map(before => ({ before, after: { ...before, time: before.time + delta } }));
}
