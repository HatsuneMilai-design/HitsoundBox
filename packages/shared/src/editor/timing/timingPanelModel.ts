export type TimingSampleSet = 'normal' | 'soft' | 'drum';

export interface TimingPointRowLike {
  id?: string;
  time: number;
  beatLength: number;
  meter: number;
  sampleSet: TimingSampleSet;
  sampleIndex: number;
  volume: number;
  uninherited: boolean;
  effects: number;
  raw?: string;
}

export type TimingFilter = 'all' | 'red' | 'green';

export interface TimingListItem<T extends TimingPointRowLike = TimingPointRowLike> {
  id: string;
  row: T;
  kind: 'red' | 'green';
  bpm: number | null;
  sv: number | null;
  meter: number;
  kiai: boolean;
  omitFirstBarLine: boolean;
  isActiveRed: boolean;
  isActiveEffect: boolean;
}

export interface TimingSinglePatch {
  time?: number;
  bpm?: number;
  sv?: number;
  meter?: number;
  sampleSet?: TimingSampleSet;
  sampleIndex?: number;
  volume?: number;
  kiai?: boolean;
  omitFirstBarLine?: boolean;
}

export interface TimingBatchPatch {
  sv?: number;
  sampleSet?: TimingSampleSet;
  sampleIndex?: number;
  volume?: number;
  kiai?: boolean;
}

export interface TimingBatchSummary {
  count: number;
  redCount: number;
  greenCount: number;
  sv: number | 'mixed' | null;
  sampleSet: TimingSampleSet | 'mixed';
  sampleIndex: number | 'mixed';
  volume: number | 'mixed';
  kiai: boolean | 'mixed';
}

function finite(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampBpm(bpm: number): number {
  return finite(bpm) ? clamp(bpm, 1, 10000) : 60;
}

export function clampSv(sv: number): number {
  return finite(sv) ? clamp(sv, 0.1, 10) : 1;
}

export function clampMeter(meter: number): number {
  return finite(meter) ? clamp(Math.round(meter), 1, 16) : 4;
}

export function clampTimingVolume(volume: number): number {
  return finite(volume) ? clamp(Math.round(volume), 5, 100) : 100;
}

export function clampTimingSampleIndex(index: number): number {
  return finite(index) ? Math.max(0, Math.round(index)) : 0;
}

export function bpmFromBeatLength(beatLength: number): number {
  if (!finite(beatLength) || beatLength <= 0) return 60;
  const bpm = 60000 / beatLength;
  return finite(bpm * 100) ? bpm : 10000;
}

export function beatLengthFromBpm(bpm: number): number {
  return 60000 / clampBpm(bpm);
}

export function svFromBeatLength(beatLength: number): number {
  return finite(beatLength) && beatLength < 0 ? clamp(-100 / beatLength, 0.1, 10) : 1;
}

export function beatLengthFromSv(sv: number): number {
  return -100 / clampSv(sv);
}

export function buildTimingListItems<T extends TimingPointRowLike>(
  rows: readonly T[], filter: TimingFilter, currentTimeMs?: number | null,
): TimingListItem<T>[] {
  // Match ControlPoints and .osu output. Within each colour retain file order
  // so the first red and last green at a timestamp keep their highlights.
  const sorted = [...rows].sort((a, b) => a.time - b.time || Number(b.uninherited) - Number(a.uninherited));
  let activeRed = -1;
  let activeEffect = -1;
  if (finite(currentTimeMs) && sorted.length) {
    // Before the first group the effect already uses that group's winner.
    const effectCutoff = Math.max(currentTimeMs, sorted[0].time);
    for (const [i, row] of sorted.entries()) {
      if (row.uninherited && (activeRed < 0 ||
        (row.time <= currentTimeMs && row.time > sorted[activeRed].time))) {
        activeRed = i;
      }
      if (row.time <= effectCutoff && (activeEffect < 0 ||
        row.time > sorted[activeEffect].time || !row.uninherited)) {
        activeEffect = i;
      }
    }
  }

  const items: TimingListItem<T>[] = [];
  let reds = 0;
  let greens = 0;
  for (const [i, row] of sorted.entries()) {
    if (i === 0 || sorted[i - 1].time !== row.time) {
      reds = 0;
      greens = 0;
    }
    const kind = row.uninherited ? 'red' : 'green';
    const ordinal = row.uninherited ? ++reds : ++greens;
    if (filter !== 'all' && filter !== kind) continue;
    items.push({
      id: `${row.uninherited ? 'r' : 'g'}:${row.time}#${ordinal}`,
      row, kind,
      bpm: row.uninherited ? bpmFromBeatLength(row.beatLength) : null,
      sv: row.uninherited ? null : svFromBeatLength(row.beatLength),
      meter: row.meter,
      kiai: (row.effects & 1) !== 0,
      omitFirstBarLine: (row.effects & 8) !== 0,
      isActiveRed: i === activeRed,
      isActiveEffect: i === activeEffect,
    });
  }
  return items;
}

export function resolveTimingSelectionClick(
  visibleIds: readonly string[], current: ReadonlySet<string>, anchorId: string | null,
  clickedId: string, mods: { ctrl: boolean; shift: boolean },
): { selected: Set<string>; anchorId: string | null } {
  const clicked = visibleIds.indexOf(clickedId);
  if (clicked < 0) return { selected: new Set(current), anchorId };
  if (mods.shift) {
    const anchor = anchorId === null ? -1 : visibleIds.indexOf(anchorId);
    if (anchor >= 0) {
      const selected = new Set(mods.ctrl ? current : []);
      for (let i = Math.min(clicked, anchor); i <= Math.max(clicked, anchor); i++) {
        selected.add(visibleIds[i]);
      }
      return { selected, anchorId };
    }
  } else if (mods.ctrl) {
    const selected = new Set(current);
    if (selected.has(clickedId)) selected.delete(clickedId);
    else selected.add(clickedId);
    return { selected, anchorId: clickedId };
  }
  return { selected: new Set([clickedId]), anchorId: clickedId };
}

export function selectAllVisibleTimings(
  visibleIds: readonly string[],
): { selected: Set<string>; anchorId: string | null } {
  return {
    selected: new Set(visibleIds),
    anchorId: visibleIds[0] ?? null,
  };
}

export function resolveTimingRowKeys(
  items: readonly TimingListItem[], selectedKeys: ReadonlySet<string>, anchorKey: string | null,
): { selected: Set<string>; anchorId: string | null } {
  const selected = new Set<string>();
  let anchorId: string | null = null;
  for (const item of items) {
    const key = item.row.id;
    if (key === undefined) continue;
    if (selectedKeys.has(key)) selected.add(item.id);
    if (key === anchorKey) anchorId = item.id;
  }
  return { selected, anchorId };
}

export function reconcileTimingSelection(
  items: readonly TimingListItem[], selected: ReadonlySet<string>, remap?: ReadonlyMap<string, string>,
): Set<string> {
  const visible = new Set(items.map(item => item.id));
  const remappedTargets = new Set(remap?.values());
  const result = new Set<string>();
  for (const oldId of selected) {
    // Map once: a new occurrence can itself have been an old ID.
    const mapped = remap?.get(oldId);
    if (mapped === undefined && remappedTargets.has(oldId)) continue;
    const id = mapped ?? oldId;
    if (visible.has(id)) result.add(id);
  }
  return result;
}

function editedRow<T extends TimingPointRowLike>(row: T, changes: Partial<TimingPointRowLike>): T {
  const edited = { ...row, ...changes };
  delete edited.raw;
  return edited;
}

export function buildTimingPointUpdate<T extends TimingPointRowLike>(
  row: T, patch: TimingSinglePatch,
): { before: T; after: T } | null {
  const changes: Partial<TimingPointRowLike> = {};
  if (finite(patch.time)) changes.time = patch.time;
  // Compare in editor units first: taking the reciprocal twice can lose a bit.
  if (row.uninherited && finite(patch.bpm) && (!finite(row.beatLength) || row.beatLength <= 0 || Math.abs(clampBpm(patch.bpm) - 60000 / row.beatLength) > 1e-6)) {
    changes.beatLength = beatLengthFromBpm(patch.bpm);
  }
  if (!row.uninherited && finite(patch.sv) && (!finite(row.beatLength) || row.beatLength >= 0 || clampSv(patch.sv) !== -100 / row.beatLength)) {
    changes.beatLength = beatLengthFromSv(patch.sv);
  }
  if (finite(patch.meter)) changes.meter = clampMeter(patch.meter);
  if (patch.sampleSet !== undefined) changes.sampleSet = patch.sampleSet;
  if (finite(patch.sampleIndex)) changes.sampleIndex = clampTimingSampleIndex(patch.sampleIndex);
  if (finite(patch.volume)) changes.volume = clampTimingVolume(patch.volume);
  let effects = row.effects;
  if (patch.kiai !== undefined) effects = patch.kiai ? effects | 1 : effects & ~1;
  if (row.uninherited && patch.omitFirstBarLine !== undefined) {
    effects = patch.omitFirstBarLine ? effects | 8 : effects & ~8;
  }
  if (effects !== row.effects) changes.effects = effects;
  const keys = Object.keys(changes) as (keyof TimingPointRowLike)[];
  if (keys.every(key => changes[key] === row[key])) return null;
  return { before: row, after: editedRow(row, changes) };
}

export function buildToggleInheritedRow<T extends TimingPointRowLike>(
  row: T, toUninherited: boolean, fallbackBpm: number, fallbackMeter: number,
): { before: T; after: T } {
  let changes: Partial<TimingPointRowLike> = {};
  if (toUninherited !== row.uninherited) {
    changes = toUninherited
      ? { uninherited: true, beatLength: beatLengthFromBpm(fallbackBpm), meter: clampMeter(fallbackMeter) }
      : { uninherited: false, beatLength: -100, effects: row.effects & ~8 };
  }
  return { before: row, after: editedRow(row, changes) };
}

export function buildBatchTimingUpdate<T extends TimingPointRowLike>(
  rows: readonly T[], patch: TimingBatchPatch,
): { before: T; after: T }[] {
  const { sv, sampleSet, sampleIndex, volume, kiai } = patch;
  const fields = { sv, sampleSet, sampleIndex, volume, kiai };
  const updates = [];
  for (const row of rows) {
    const update = buildTimingPointUpdate(row, fields);
    if (update) updates.push(update);
  }
  return updates;
}

export function buildTimeOffsetUpdate<T extends TimingPointRowLike>(
  rows: readonly T[], deltaMs: number,
): { before: T; after: T }[] {
  if (!finite(deltaMs) || deltaMs === 0) return [];
  const updates = [];
  for (const row of rows) {
    const update = buildTimingPointUpdate(row, { time: row.time + deltaMs });
    if (update) updates.push(update);
  }
  return updates;
}

export function buildNewTimingRow(kind: 'red' | 'green', timeMs: number, ctx: {
  activeRedBeatLength: number; activeRedMeter: number; activeSv: number;
  sampleSet: TimingSampleSet; sampleIndex: number; volume: number; kiai: boolean;
}): TimingPointRowLike {
  const redBeatLength = finite(ctx.activeRedBeatLength) && ctx.activeRedBeatLength > 0
    ? ctx.activeRedBeatLength : 1000;
  return {
    time: finite(timeMs) ? timeMs : 0,
    beatLength: kind === 'red' ? redBeatLength : beatLengthFromSv(ctx.activeSv),
    meter: clampMeter(ctx.activeRedMeter),
    sampleSet: ctx.sampleSet,
    sampleIndex: clampTimingSampleIndex(ctx.sampleIndex),
    volume: clampTimingVolume(ctx.volume),
    uninherited: kind === 'red',
    effects: ctx.kiai ? 1 : 0,
  };
}

function commonValue<V>(rows: readonly TimingPointRowLike[], read: (row: TimingPointRowLike) => V): V | 'mixed' {
  if (!rows.length) return 'mixed';
  const first = read(rows[0]);
  return rows.every(row => read(row) === first) ? first : 'mixed';
}

export function computeTimingBatchSummary(rows: readonly TimingPointRowLike[]): TimingBatchSummary {
  const greens = rows.filter(row => !row.uninherited);
  return {
    count: rows.length,
    redCount: rows.length - greens.length,
    greenCount: greens.length,
    sv: greens.length ? commonValue(greens, row => svFromBeatLength(row.beatLength)) : null,
    sampleSet: commonValue(rows, row => row.sampleSet),
    sampleIndex: commonValue(rows, row => row.sampleIndex),
    volume: commonValue(rows, row => row.volume),
    kiai: commonValue(rows, row => (row.effects & 1) !== 0),
  };
}

export interface TimingLinkedObjectLike {
  id: string;
  kind: 'circle' | 'slider' | 'spinner';
  time: number;
  endTime?: number;
}

export interface TimingObjectTimeChange {
  id: string;
  time: number;
  endTime?: number;
}

export interface RedLineScope {
  startTime: number;
  endTime: number;
}

export interface RedLineSyncPlan<T extends TimingPointRowLike = TimingPointRowLike> {
  scope: RedLineScope;
  hasBoundaryCrossing: boolean;
  crossedCount: number;
  linkedGreenCount: number;
  linkedObjectCount: number;
  adjustedRedTime: number;
  redPulledBack: boolean;
  deltaMs: number;
  divisor: number;
  greenUpdates: { before: T; after: T }[];
  objectChanges: TimingObjectTimeChange[];
}

export function resolveRedLineScope(rows: readonly TimingPointRowLike[], targetRed: TimingPointRowLike): RedLineScope {
  let startTime = -Infinity;
  let endTime = Infinity;
  for (const row of rows) {
    if (row === targetRed || !row.uninherited || !finite(row.time)) continue;
    if (row.time < targetRed.time) startTime = targetRed.time;
    if (row.time > targetRed.time) endTime = Math.min(endTime, row.time);
  }
  return { startTime, endTime };
}

export function isTimeInRedLineScope(time: number, scope: RedLineScope): boolean {
  return finite(time) && time >= scope.startTime && time < scope.endTime;
}

export function findEarliestGreenTimeInScope(
  rows: readonly TimingPointRowLike[], targetRed: TimingPointRowLike | null,
): number | null {
  const scope = targetRed !== null ? resolveRedLineScope(rows, targetRed) : {
    startTime: -Infinity,
    endTime: rows.reduce((min, row) => row.uninherited && finite(row.time) ? Math.min(min, row.time) : min, Infinity),
  };
  let earliest = Infinity;
  for (const row of rows) {
    if (!row.uninherited && isTimeInRedLineScope(row.time, scope)) earliest = Math.min(earliest, row.time);
  }
  return finite(earliest) ? earliest : null;
}

function resolveFirstRedPullBack(rounded: number, beatLength: number, earliestGreenTime: number | null) {
  const unchanged = { beatsBack: 0, adjustedRedTime: rounded };
  if (!finite(beatLength) || beatLength <= 0 || !finite(earliestGreenTime) || rounded <= earliestGreenTime) {
    return unchanged;
  }
  let beatsBack = Math.ceil((rounded - earliestGreenTime) / beatLength);
  if (!finite(beatsBack) || beatsBack <= 0) return unchanged;
  let adjustedRedTime = Math.round(rounded - beatsBack * beatLength);
  if (beatLength >= 1e-3) {
    let guard = 0;
    while (beatsBack > 1 && Math.round(rounded - (beatsBack - 1) * beatLength) <= earliestGreenTime && guard < 4) {
      beatsBack--;
      adjustedRedTime = Math.round(rounded - beatsBack * beatLength);
      guard++;
    }
    guard = 0;
    while (adjustedRedTime > earliestGreenTime && guard < 4) {
      beatsBack++;
      adjustedRedTime = Math.round(rounded - beatsBack * beatLength);
      guard++;
    }
  }
  return { beatsBack, adjustedRedTime };
}

export function pullBackFirstRedLineTime(
  offsetMs: number, beatLength: number, earliestGreenTime: number | null,
): number {
  if (!finite(offsetMs)) return 0;
  const rounded = Math.round(offsetMs);
  const { adjustedRedTime } = resolveFirstRedPullBack(rounded, beatLength, earliestGreenTime);
  return finite(adjustedRedTime) ? adjustedRedTime : rounded;
}

function linkedContent<T extends TimingPointRowLike>(
  rows: readonly T[], hitObjects: readonly TimingLinkedObjectLike[], red: T,
) {
  const scope = resolveRedLineScope(rows, red);
  const greens = rows.filter(row => !row.uninherited && isTimeInRedLineScope(row.time, scope));
  const objects = hitObjects.filter(obj => isTimeInRedLineScope(obj.time, scope));
  return { scope, greens, objects };
}

export function countRedLineLinkedContent(
  rows: readonly TimingPointRowLike[], hitObjects: readonly TimingLinkedObjectLike[], targetRed: TimingPointRowLike,
): { greenCount: number; objectCount: number; scope: RedLineScope } {
  const { scope, greens, objects } = linkedContent(rows, hitObjects, targetRed);
  return { greenCount: greens.length, objectCount: objects.length, scope };
}

function redLineNeighbors(rows: readonly TimingPointRowLike[], targetRed: TimingPointRowLike) {
  let prevRedTime = -Infinity;
  let nextRedTime = Infinity;
  let sameTimeRed = false;
  for (const row of rows) {
    if (row === targetRed || !row.uninherited || !finite(row.time)) continue;
    if (row.time === targetRed.time) sameTimeRed = true;
    else if (row.time < targetRed.time) prevRedTime = Math.max(prevRedTime, row.time);
    else nextRedTime = Math.min(nextRedTime, row.time);
  }
  return { prevRedTime, nextRedTime, sameTimeRed };
}

export function hasRedLineBoundaryConflict(
  rows: readonly TimingPointRowLike[], beforeRed: TimingPointRowLike, nextTime: number,
): boolean {
  const { prevRedTime, nextRedTime, sameTimeRed } = redLineNeighbors(rows, beforeRed);
  return sameTimeRed || !finite(nextTime) || nextTime <= prevRedTime || nextTime >= nextRedTime;
}

export function buildRedLineSyncPlan<T extends TimingPointRowLike>(
  rows: readonly T[],
  hitObjects: readonly TimingLinkedObjectLike[],
  beforeRed: T,
  afterRed: T,
  beatDivisor = 4,
): RedLineSyncPlan<T> {
  const { scope, greens, objects } = linkedContent(rows, hitObjects, beforeRed);
  const divisor = finite(beatDivisor) && beatDivisor >= 1 ? Math.round(beatDivisor) : 4;
  const linked = { scope, linkedGreenCount: greens.length, linkedObjectCount: objects.length, divisor };
  const beatLength = afterRed.beatLength;
  if (!finite(afterRed.time) || !finite(beatLength) || beatLength <= 0) {
    return {
      ...linked, hasBoundaryCrossing: true, crossedCount: 1, adjustedRedTime: 0,
      redPulledBack: false, deltaMs: 0, greenUpdates: [], objectChanges: [],
    };
  }

  const { prevRedTime, nextRedTime, sameTimeRed } = redLineNeighbors(rows, beforeRed);
  const isFirstRed = prevRedTime === -Infinity;
  const roundedOffset = Math.round(afterRed.time);
  const earliestGreenTime = greens.length ? greens.reduce((m, r) => Math.min(m, r.time), Infinity) : null;
  const earliestObjectTime = objects.length ? objects.reduce((m, o) => Math.min(m, o.time), Infinity) : null;
  const anchorTime = earliestObjectTime ?? earliestGreenTime;
  const computeSnapDelta = (origin: number) => {
    if (anchorTime === null) return 0;
    const step = beatLength / divisor;
    if (!finite(step) || step <= 1) return 0;
    const snapped = origin + Math.round((anchorTime - origin) / step) * step;
    return finite(snapped) ? Math.round(snapped - anchorTime) || 0 : 0;
  };
  const deltaMs = computeSnapDelta(roundedOffset);
  const finalEarliestGreenTime = earliestGreenTime !== null ? earliestGreenTime + deltaMs : null;
  const { adjustedRedTime } = resolveFirstRedPullBack(
    roundedOffset, beatLength, isFirstRed ? finalEarliestGreenTime : null,
  );

  const prevIsFirstRed =
    !isFirstRed && !rows.some((row) => row !== beforeRed && row.uninherited && finite(row.time) && row.time < prevRedTime);
  let crossedCount = sameTimeRed || adjustedRedTime <= prevRedTime || adjustedRedTime >= nextRedTime ? 1 : 0;
  const outside = (time: number) => (!isFirstRed && time < adjustedRedTime) || time >= nextRedTime;
  if (!isFirstRed && adjustedRedTime > prevRedTime && adjustedRedTime < beforeRed.time) {
    for (const row of rows) {
      if (!row.uninherited && finite(row.time) && row.time >= adjustedRedTime && row.time < beforeRed.time) {
        crossedCount++;
      }
    }
    for (const obj of hitObjects) {
      if (!finite(obj.time)) continue;
      const invadesStart = obj.time >= adjustedRedTime && obj.time < beforeRed.time;
      const invadesTail =
        (obj.kind === 'spinner' || obj.kind === 'slider') &&
        (prevIsFirstRed || obj.time >= prevRedTime) &&
        obj.time < adjustedRedTime &&
        finite(obj.endTime) &&
        obj.endTime >= adjustedRedTime;
      if (invadesStart || invadesTail) crossedCount++;
    }
  }
  const greenUpdates = [];
  for (const row of greens) {
    const nextTime = row.time + deltaMs;
    if ((row.time >= 0 && nextTime < 0) || (deltaMs < 0 && nextTime < 0) || outside(nextTime)) crossedCount++;
    if (deltaMs !== 0) {
      const update = buildTimingPointUpdate(row, { time: nextTime });
      if (update) greenUpdates.push(update);
    }
  }
  const objectChanges: TimingObjectTimeChange[] = [];
  for (const obj of objects) {
    const rawNextTime = obj.time + deltaMs;
    const nextTime = Math.max(0, rawNextTime);
    if (obj.kind === 'spinner') {
      const end = finite(obj.endTime) ? obj.endTime : obj.time;
      const rawNextEnd = end + deltaMs;
      const minimumEnd = end > obj.time ? nextTime + 1 : nextTime;
      const nextEnd = Math.max(minimumEnd, rawNextEnd);
      if (rawNextTime < 0 || rawNextEnd < 0 || outside(rawNextTime) || (end < nextRedTime && outside(nextEnd))) {
        crossedCount++;
      }
      if (nextTime !== obj.time || nextEnd !== end) {
        objectChanges.push({ id: obj.id, time: nextTime, endTime: nextEnd });
      }
    } else {
      const durationScale =
        finite(beforeRed.beatLength) && beforeRed.beatLength > 0
          ? beatLength / beforeRed.beatLength
          : 1;
      const projectedSliderEnd =
        obj.kind === 'slider' && finite(obj.endTime) && obj.endTime >= obj.time
          ? rawNextTime + (obj.endTime - obj.time) * durationScale
          : null;
      const sliderTailCrossed =
        projectedSliderEnd !== null &&
        obj.endTime! < nextRedTime &&
        (projectedSliderEnd < 0 || outside(projectedSliderEnd));
      if (rawNextTime < 0 || outside(rawNextTime) || sliderTailCrossed) crossedCount++;
      if (nextTime !== obj.time) objectChanges.push({ id: obj.id, time: nextTime });
    }
  }
  return {
    ...linked, adjustedRedTime, redPulledBack: adjustedRedTime !== roundedOffset, deltaMs, greenUpdates, objectChanges,
    hasBoundaryCrossing: crossedCount > 0, crossedCount,
  };
}
