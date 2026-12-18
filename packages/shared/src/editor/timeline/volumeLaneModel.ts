/**
 * 物件音量条与 MIDI 力度条共用的步进映射与命中辅助逻辑，默认步进 5%。
 */

export const VOLUME_MIN_PCT = 5;
export const VOLUME_MAX_PCT = 100;
export const VOLUME_STEP_PCT = 5;
export const VOLUME_STEP_MIN_PCT = 5;
export const VOLUME_STEP_MAX_PCT = 50;
export const VOLUME_STEP_DELTA_PCT = 5;

export function normalizeVolumeStepPct(step: number): number {
  if (!Number.isFinite(step)) return VOLUME_STEP_PCT;
  const rounded = Math.round(step / VOLUME_STEP_DELTA_PCT) * VOLUME_STEP_DELTA_PCT;
  return Math.max(VOLUME_STEP_MIN_PCT, Math.min(VOLUME_STEP_MAX_PCT, rounded));
}

export function stepVolumeStepPct(current: number, direction: 1 | -1): number {
  return normalizeVolumeStepPct(normalizeVolumeStepPct(current) + direction * VOLUME_STEP_DELTA_PCT);
}

export interface VolumeLaneItem {
  id: string;
  objectId?: string;
  time: number;
  /** 物件自身的 hitSample.volume（0 表示继承生效红/绿线音量）。 */
  volume: number;
  /** 该时刻生效红/绿线的音量（5–100）。 */
  inheritedVolume: number;
  selected: boolean;
}

export interface VolumeLaneDerivedLike {
  object: {
    id: string;
    kind: 'circle' | 'slider' | 'spinner';
    time: number;
    spanCount?: number;
    hitSample: { volume: number };
  };
  endTime: number;
  spanDuration: number;
}

export interface VolumeLaneNode {
  id: string;
  objectId: string;
  time: number;
  volume: number;
  hasGreenLine: boolean;
  selected: boolean;
}

export function buildVolumeLaneNodes(
  derivedObjects: readonly VolumeLaneDerivedLike[],
  selectedIds: ReadonlySet<string>,
  greenTimes: ReadonlySet<number> | ((time: number) => boolean),
): VolumeLaneNode[] {
  const hasGreenLine = typeof greenTimes === 'function' ? greenTimes : (time: number) => greenTimes.has(Math.round(time));
  const nodes: VolumeLaneNode[] = [];
  for (const { object, endTime, spanDuration } of derivedObjects) {
    const objectId = object.id;
    const selected = selectedIds.has(objectId);
    if (object.kind === 'slider') {
      const spanCount = Math.max(1, object.spanCount ?? 1);
      for (let i = 0; i <= spanCount; i++) {
        const time = i === 0 ? object.time : i === spanCount ? endTime : object.time + i * spanDuration;
        nodes.push({
          id: `${objectId}#${i}`, objectId, time, volume: 0, hasGreenLine: hasGreenLine(time), selected,
        });
      }
    } else {
      const time = object.kind === 'spinner' ? endTime : object.time;
      nodes.push({
        id: objectId, objectId, time, volume: object.hitSample.volume, hasGreenLine: hasGreenLine(time), selected,
      });
    }
  }
  return nodes;
}

// Match objectVolumeOps and the playback control-point query in both clients.
const CONTROL_POINT_LENIENCY = 5;
type TimingRow = { time: number; uninherited: boolean };

function greenLinePredicate(rows: readonly TimingRow[]) {
  // Red precedes green at equal times, so the last row within the window wins.
  const sorted = [...rows].sort((a, b) => a.time - b.time || Number(b.uninherited) - Number(a.uninherited));
  return (time: number) => {
    const queryTime = time + CONTROL_POINT_LENIENCY;
    let lo = 0, hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (sorted[mid].time <= queryTime) lo = mid + 1;
      else hi = mid;
    }
    const winner = sorted[lo - 1];
    return winner?.uninherited === false && winner.time >= Math.round(time) - 1;
  };
}

/** Lazily rebuild on model changes. Clock and viewport ticks reuse the same array. */
export function createVolumeLaneCache(read: () => {
  objects: readonly VolumeLaneDerivedLike[];
  selected: ReadonlySet<string>;
  rows: readonly TimingRow[];
}) {
  let hasGreenLine: ((time: number) => boolean) | undefined;
  let nodes: VolumeLaneNode[] | undefined;
  return {
    invalidate() { hasGreenLine = nodes = undefined; },
    invalidateSelection() { nodes = undefined; },
    getObjects(): readonly VolumeLaneNode[] {
      if (nodes) return nodes;
      const { objects, selected, rows } = read();
      hasGreenLine ??= greenLinePredicate(rows);
      nodes = buildVolumeLaneNodes(objects, selected, hasGreenLine).sort((a, b) => a.time - b.time);
      return nodes;
    },
  };
}

/** Input is time-sorted. Include all ties on both boundaries. */
export function visibleVolumeLaneNodes<T extends { time: number }>(
  nodes: readonly T[], start: number, end: number,
): readonly T[] {
  function bound(time: number, upper: boolean) {
    let lo = 0, hi = nodes.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const t = nodes[mid].time;
      if (t < time || (upper && t === time)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  return nodes.slice(bound(start, false), bound(end, true));
}

/** 保留两端极值，即使步进不能整除 100。 */
export function snapVolumePercent(pct: number, stepPct = VOLUME_STEP_PCT): number {
  if (!Number.isFinite(pct) || pct >= VOLUME_MAX_PCT) return VOLUME_MAX_PCT;
  if (pct <= VOLUME_MIN_PCT) return VOLUME_MIN_PCT;
  const step = normalizeVolumeStepPct(stepPct);
  const snapped = Math.round(pct / step) * step;
  return Math.min(VOLUME_MAX_PCT, Math.max(VOLUME_MIN_PCT, snapped));
}

/** 由画布垂直坐标 y 计算音量百分比（顶部 = 100%，底部留白之上 = 5%）。 */
export function volumePercentFromLaneY(y: number, h: number, pad = 8, stepPct = VOLUME_STEP_PCT): number {
  const usable = Math.max(12, h - pad * 2);
  const ratio = 1 - (y - pad) / usable;
  return snapVolumePercent(ratio * 100, stepPct);
}

/** 由画布垂直坐标 y 计算 5% 步进 MIDI 力度（0.05–1.00）。 */
export function velocityFromLaneYStepped(y: number, h: number, pad = 8): number {
  return volumePercentFromLaneY(y, h, pad) / 100;
}

/** 物件在未设独立音量（0）时继承红/绿线音量，返回 5–100 整数。 */
export function effectiveObjectVolume(hitSampleVolume: number, inheritedVolume: number): number {
  const raw = hitSampleVolume > 0 ? hitSampleVolume : inheritedVolume;
  if (!Number.isFinite(raw)) return VOLUME_MAX_PCT;
  return Math.min(VOLUME_MAX_PCT, Math.max(VOLUME_MIN_PCT, Math.round(raw)));
}

/**
 * 根据指针时间与容差选出本次音量调节的目标物件 ID：
 * - 若最近节点已选中（等距优先已选节点）且选中多个物件，则同步修改全部已选节点；
 * - 否则仅修改时间距离指针最近的单个物件。
 */
export function pickVolumeLaneTargetIds(
  items: readonly VolumeLaneItem[],
  targetTime: number,
  tolMs: number,
): string[] {
  let closest: VolumeLaneItem | null = null;
  let bestDist = Infinity;

  for (const item of items) {
    const dist = Math.abs(item.time - targetTime);
    if (dist > tolMs) continue;
    if (dist < bestDist || (dist === bestDist && item.selected && !closest?.selected)) {
      bestDist = dist;
      closest = item;
    }
  }

  if (!closest) return [];
  if (closest.selected) {
    const selected = items.filter((item) => item.selected);
    const objectIds = new Set(selected.map((item) => item.objectId ?? item.id));
    if (objectIds.size > 1) return selected.map((item) => item.id);
  }
  return [closest.id];
}
