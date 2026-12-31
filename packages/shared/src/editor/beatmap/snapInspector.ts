import { ControlPoints } from './controlPoints';
import type {
  EditorBeatmapData,
  HitObject,
  Slider,
  TimingPointRow,
} from './types';
import { sliderVelocityAt } from '../objects/hitObject';
import { computeSliderPath } from '../objects/sliderPath';
import { PREDEFINED_DIVISORS, activeRedLineIndex, snapTimeWithinSegment, snapTimeToGridLine, type GridRedLine } from '../timeline/grid';
import type { ObjectTimeChange } from '../timeline/objectTimeDrag';

export const SNAP_DETECT_DIVISORS = PREDEFINED_DIVISORS;
export const SNAP_COMMON_ALIGN_DIVISORS = [1, 2, 3, 4, 6, 8] as const;
export const DEFAULT_SNAP_TOLERANCE_MS = 2;

export type SnapIssuePart = 'circle' | 'slider_head' | 'slider_tail' | 'spinner_start' | 'spinner_end';

export interface SnapMatch {
  snappedMs: number;
  exactSnappedMs: number;
  offsetMs: number;
  divisor: number;
}

export interface UnsnappedPartItem {
  objectId: string;
  kind: HitObject['kind'];
  part: SnapIssuePart;
  partLabel: string;
  timeMs: number;
  timestamp: string;
  snappedMs: number;
  offsetMs: number;
  nearestDivisor: number;
}

export interface BeatmapSnapReport {
  hasRedLine: boolean;
  toleranceMs: number;
  totalIssues: number;
  affectedObjectCount: number;
  countsByPart: Record<SnapIssuePart, number>;
  items: UnsnappedPartItem[];
}

export interface SnapSliderLengthChange {
  id: string;
  beforePixelLength: number | null;
  afterPixelLength: number;
}

export interface SnapAlignmentPlan {
  hasRedLine: boolean;
  alignDivisors: number[];
  timeChanges: ObjectTimeChange[];
  sliderLengthChanges: SnapSliderLengthChange[];
  affectedObjectIds: string[];
  fixedPartCount: number;
  firstTimeMs: number | null;
}

const VALID_DIVISOR_SET = new Set<number>(PREDEFINED_DIVISORS);

const PART_LABELS: Record<SnapIssuePart, string> = {
  circle: '圆圈',
  slider_head: '滑条头',
  slider_tail: '滑条尾',
  spinner_start: '转盘起点',
  spinner_end: '转盘终点',
};

function formatSnapTimestamp(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const totalSec = Math.floor(safe / 1000);
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  const millis = safe % 1000;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}:${String(millis).padStart(3, '0')}`;
}

export function extractGridRedLines(timingPoints: readonly TimingPointRow[]): GridRedLine[] {
  return timingPoints
    .filter(
      (tp) =>
        tp.uninherited &&
        Number.isFinite(tp.time) &&
        Number.isFinite(tp.beatLength) &&
        tp.beatLength > 0,
    )
    .map((tp) => ({
      time: tp.time,
      beatLength: tp.beatLength,
      meter: Number.isFinite(tp.meter) && tp.meter >= 1 ? Math.round(tp.meter) : 4,
    }))
    .sort((a, b) => a.time - b.time);
}

export function resolveAlignDivisors(
  currentDivisor?: number,
  explicitDivisors?: readonly number[],
): number[] {
  if (explicitDivisors && explicitDivisors.length > 0) {
    const clean = [
      ...new Set(
        explicitDivisors
          .map((d) => Math.round(d))
          .filter((d) => VALID_DIVISOR_SET.has(d)),
      ),
    ].sort((a, b) => a - b);
    if (clean.length > 0) return clean;
  }

  const base = new Set<number>(SNAP_COMMON_ALIGN_DIVISORS);
  if (typeof currentDivisor === 'number' && Number.isFinite(currentDivisor)) {
    const rounded = Math.round(currentDivisor);
    if (VALID_DIVISOR_SET.has(rounded)) {
      base.add(rounded);
    }
  }
  return [...base].sort((a, b) => a - b);
}

export function findNearestGridSnap(
  timeMs: number,
  redLines: readonly GridRedLine[],
  divisors: readonly number[],
): SnapMatch {
  const sortedDivisors = [...new Set(divisors.filter((d) => d >= 1 && Number.isFinite(d)))].sort(
    (a, b) => a - b,
  );
  if (redLines.length === 0 || sortedDivisors.length === 0 || !Number.isFinite(timeMs)) {
    return {
      snappedMs: Math.round(timeMs),
      exactSnappedMs: timeMs,
      offsetMs: 0,
      divisor: sortedDivisors[0] ?? 1,
    };
  }

  const redIdx = activeRedLineIndex(timeMs, redLines);
  const activeRed = redLines[redIdx];
  const nextRed = redIdx + 1 < redLines.length ? redLines[redIdx + 1] : null;

  let best: SnapMatch | null = null;
  for (const d of sortedDivisors) {
    let exactSnappedMs = snapTimeWithinSegment(timeMs, activeRed, d);
    if (nextRed && exactSnappedMs >= nextRed.time) {
      const step = activeRed.beatLength / d;
      const prevInSeg = step > 0 ? exactSnappedMs - step : activeRed.time;
      const clampedPrev = prevInSeg >= activeRed.time ? prevInSeg : activeRed.time;
      exactSnappedMs =
        Math.abs(timeMs - nextRed.time) <= Math.abs(timeMs - clampedPrev)
          ? nextRed.time
          : clampedPrev;
    }
    const offsetMs = Math.abs(timeMs - exactSnappedMs);
    const cand: SnapMatch = {
      snappedMs: Math.max(0, Math.round(exactSnappedMs)),
      exactSnappedMs,
      offsetMs,
      divisor: d,
    };
    if (!best) {
      best = cand;
      continue;
    }
    if (best.offsetMs < 1.0) {
      if (cand.offsetMs + 0.55 < best.offsetMs) {
        best = cand;
      }
    } else if (cand.offsetMs + 1e-4 < best.offsetMs) {
      best = cand;
    }
  }

  return best!;
}

function nextGridTimeAfter(
  originMs: number,
  redLines: readonly GridRedLine[],
  divisors: readonly number[],
): number {
  if (redLines.length === 0) return originMs + 100;
  const redIdx = activeRedLineIndex(originMs, redLines);
  const beatLength = redLines[redIdx].beatLength;
  const maxDivisor = Math.max(1, ...divisors);
  const step = beatLength / maxDivisor;
  const candidate = originMs + step;
  return snapTimeToGridLine(candidate, redLines, maxDivisor);
}

function effectiveSliderPixelLength(slider: Slider): number | null {
  if (slider.pixelLength !== null && Number.isFinite(slider.pixelLength) && slider.pixelLength > 0) {
    return slider.pixelLength;
  }
  if (slider.pixelLength === null && slider.curvePoints.length >= 2) {
    const path = computeSliderPath(slider.curvePoints, { expectedDistance: null, formatVersion: 14 });
    if (Number.isFinite(path.distance) && path.distance > 0) {
      return path.distance;
    }
  }
  return null;
}

export function sliderDurationFromParams(
  slider: Slider,
  timeMs: number,
  sliderMultiplier: number,
  cp: ControlPoints,
): number | null {
  const pixelLength = effectiveSliderPixelLength(slider);
  if (pixelLength === null) {
    return null;
  }
  const pxPerMs = sliderVelocityAt(timeMs, sliderMultiplier, cp);
  if (!Number.isFinite(pxPerMs) || pxPerMs <= 0) return null;
  const spanCount = Number.isFinite(slider.spanCount) && slider.spanCount >= 1 ? slider.spanCount : 1;
  return (pixelLength * spanCount) / pxPerMs;
}

export function inspectBeatmapSnap(
  params: Pick<EditorBeatmapData, 'timingPoints' | 'hitObjects'> & {
    sliderMultiplier?: number;
  },
  options?: {
    toleranceMs?: number;
    detectDivisors?: readonly number[];
  },
): BeatmapSnapReport {
  const toleranceMs = Math.max(0.5, options?.toleranceMs ?? DEFAULT_SNAP_TOLERANCE_MS);
  const detectDivisors = options?.detectDivisors ?? SNAP_DETECT_DIVISORS;
  const redLines = extractGridRedLines(params.timingPoints);

  const countsByPart: Record<SnapIssuePart, number> = {
    circle: 0,
    slider_head: 0,
    slider_tail: 0,
    spinner_start: 0,
    spinner_end: 0,
  };

  if (redLines.length === 0) {
    return {
      hasRedLine: false,
      toleranceMs,
      totalIssues: 0,
      affectedObjectCount: 0,
      countsByPart,
      items: [],
    };
  }

  const cp = new ControlPoints(params.timingPoints);
  const sm = Number.isFinite(params.sliderMultiplier) && (params.sliderMultiplier ?? 0) > 0
    ? (params.sliderMultiplier as number)
    : 1.4;

  const items: UnsnappedPartItem[] = [];
  const affectedObjects = new Set<string>();

  const checkPoint = (
    obj: HitObject,
    part: SnapIssuePart,
    timeMs: number,
  ) => {
    if (!Number.isFinite(timeMs)) return;
    const match = findNearestGridSnap(timeMs, redLines, detectDivisors);
    if (match.offsetMs + 1e-6 >= toleranceMs) {
      countsByPart[part]++;
      affectedObjects.add(obj.id);
      items.push({
        objectId: obj.id,
        kind: obj.kind,
        part,
        partLabel: PART_LABELS[part],
        timeMs,
        timestamp: formatSnapTimestamp(timeMs),
        snappedMs: match.snappedMs,
        offsetMs: Math.round(match.offsetMs * 10) / 10,
        nearestDivisor: match.divisor,
      });
    }
  };

  for (const obj of params.hitObjects) {
    if (obj.kind === 'circle') {
      checkPoint(obj, 'circle', obj.time);
    } else if (obj.kind === 'slider') {
      checkPoint(obj, 'slider_head', obj.time);
      const dur = sliderDurationFromParams(obj, obj.time, sm, cp);
      if (dur !== null) {
        checkPoint(obj, 'slider_tail', obj.time + dur);
      }
    } else if (obj.kind === 'spinner') {
      checkPoint(obj, 'spinner_start', obj.time);
      checkPoint(obj, 'spinner_end', obj.endTime);
    }
  }

  items.sort((a, b) => a.timeMs - b.timeMs);

  return {
    hasRedLine: true,
    toleranceMs,
    totalIssues: items.length,
    affectedObjectCount: affectedObjects.size,
    countsByPart,
    items,
  };
}

export function planSnapAlignment(
  data: EditorBeatmapData,
  options?: {
    currentDivisor?: number;
    divisors?: readonly number[];
    toleranceMs?: number;
    includeSliderTails?: boolean;
    includeSpinnerEnds?: boolean;
    targetIds?: ReadonlySet<string>;
  },
): SnapAlignmentPlan {
  const toleranceMs = Math.max(0.5, options?.toleranceMs ?? DEFAULT_SNAP_TOLERANCE_MS);
  const redLines = extractGridRedLines(data.timingPoints);
  const explicit = options?.divisors && options.divisors.length > 0 ? options.divisors : undefined;
  const alignDivisors = resolveAlignDivisors(options?.currentDivisor, explicit);
  const detectDivisors = explicit ? alignDivisors : SNAP_DETECT_DIVISORS;

  if (redLines.length === 0) {
    return {
      hasRedLine: false,
      alignDivisors,
      timeChanges: [],
      sliderLengthChanges: [],
      affectedObjectIds: [],
      fixedPartCount: 0,
      firstTimeMs: null,
    };
  }

  const includeSliderTails = options?.includeSliderTails !== false;
  const includeSpinnerEnds = options?.includeSpinnerEnds !== false;
  const cp = new ControlPoints(data.timingPoints);
  const sm = Number.isFinite(data.difficulty.sliderMultiplier) && data.difficulty.sliderMultiplier > 0
    ? data.difficulty.sliderMultiplier
    : 1.4;

  const timeChanges: ObjectTimeChange[] = [];
  const sliderLengthChanges: SnapSliderLengthChange[] = [];
  const affectedObjectIds: string[] = [];
  let fixedPartCount = 0;
  let firstTimeMs: number | null = null;

  const noteFirst = (t: number) => {
    if (firstTimeMs === null || t < firstTimeMs) firstTimeMs = t;
  };

  for (const obj of data.hitObjects) {
    if (options?.targetIds && !options.targetIds.has(obj.id)) continue;

    const headDetect = findNearestGridSnap(obj.time, redLines, detectDivisors);
    let newTime = obj.time;
    let objTouched = false;

    if (headDetect.offsetMs + 1e-6 >= toleranceMs) {
      const headAlign = findNearestGridSnap(obj.time, redLines, alignDivisors);
      if (headAlign.snappedMs !== obj.time) {
        newTime = headAlign.snappedMs;
        objTouched = true;
        fixedPartCount++;
        noteFirst(newTime);
      }
    }

    if (obj.kind === 'spinner') {
      let newEndTime = obj.endTime;
      if (includeSpinnerEnds) {
        const endDetect = findNearestGridSnap(obj.endTime, redLines, detectDivisors);
        if (endDetect.offsetMs + 1e-6 >= toleranceMs) {
          const endAlign = findNearestGridSnap(obj.endTime, redLines, alignDivisors);
          let candidateEnd = endAlign.snappedMs;
          if (candidateEnd <= newTime) {
            candidateEnd = Math.max(newTime + 1, Math.round(nextGridTimeAfter(newTime, redLines, alignDivisors)));
          }
          if (candidateEnd !== obj.endTime) {
            newEndTime = candidateEnd;
            objTouched = true;
            fixedPartCount++;
            noteFirst(obj.time);
          }
        }
      }
      if (newEndTime <= newTime) {
        newEndTime = Math.max(newTime + 1, Math.round(nextGridTimeAfter(newTime, redLines, alignDivisors)));
      }
      if (newTime !== obj.time || newEndTime !== obj.endTime) {
        timeChanges.push({ id: obj.id, time: newTime, endTime: newEndTime });
      }
    } else {
      if (newTime !== obj.time) {
        timeChanges.push({ id: obj.id, time: newTime });
      }
      if (obj.kind === 'slider' && includeSliderTails) {
        const pxPerMs = sliderVelocityAt(newTime, sm, cp);
        const spanCount = Number.isFinite(obj.spanCount) && obj.spanCount >= 1 ? obj.spanCount : 1;
        const effLen = effectiveSliderPixelLength(obj);
        if (
          Number.isFinite(pxPerMs) &&
          pxPerMs > 0 &&
          effLen !== null
        ) {
          const currentTailMs = newTime + (effLen * spanCount) / pxPerMs;
          const tailDetect = findNearestGridSnap(currentTailMs, redLines, detectDivisors);
          if (tailDetect.offsetMs + 1e-6 >= toleranceMs) {
            const tailAlign = findNearestGridSnap(currentTailMs, redLines, alignDivisors);
            let targetTailMs = tailAlign.exactSnappedMs;
            if (targetTailMs <= newTime + 1) {
              targetTailMs = nextGridTimeAfter(newTime, redLines, alignDivisors);
            }
            const nextPixelLength = Math.round((((targetTailMs - newTime) * pxPerMs) / spanCount) * 10_000) / 10_000;
            if (
              Number.isFinite(nextPixelLength) &&
              nextPixelLength > 0 &&
              Math.abs(nextPixelLength - effLen) > 1e-3
            ) {
              sliderLengthChanges.push({
                id: obj.id,
                beforePixelLength: obj.pixelLength,
                afterPixelLength: nextPixelLength,
              });
              objTouched = true;
              fixedPartCount++;
              noteFirst(newTime);
            }
          }
        }
      }
    }

    if (objTouched) {
      affectedObjectIds.push(obj.id);
    }
  }

  return {
    hasRedLine: true,
    alignDivisors,
    timeChanges,
    sliderLengthChanges,
    affectedObjectIds,
    fixedPartCount,
    firstTimeMs,
  };
}
