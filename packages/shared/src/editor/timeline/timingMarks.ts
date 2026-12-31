// 绿线区域标记：依次勾选起点和终点，标记两端及其间的绿线。红线不参与，也不打断粉色线。
// 取消中间绿线时粉色线从该处断开。修改已标记绿线的音效或 SV 时，同步该项到全部已标记绿线（一步撤销）。
// 用户定：标记只在本次编辑有效——不写进文件 / 存档，不进撤销记录；切换难度 / 刷新清空。
// 线按「类型 + 时间」键认（timingMarkerKey）：改音效后键不变，标记延续；线被删后它的键不再算数（撤销删除会回来）。
// 纯函数（tests/editor/timingMarks.test.ts）；粉色线绘制在 TimelineCanvas.drawTimingMarkBar，浮窗在 TimingPointPopover。

import type { TimingPointRow } from '../beatmap/types';
import { timingMarkerKey } from './timingMarkers';

export interface TimingMarkRange {
  /** 区间起点（timingMarkerKey）。 */
  start: string;
  /** 区间终点（timingMarkerKey）。 */
  end: string;
  /** 本段包含的绿线（含两端；中途单独取消某条中间线会从中移除）。 */
  members: ReadonlySet<string>;
}

export interface TimingMarks {
  /** 已标记的绿线（timingMarkerKey）。 */
  marked: ReadonlySet<string>;
  /** 已勾了起点、还没勾终点时的起点键。 */
  pending: string | null;
  ranges?: readonly TimingMarkRange[];
}

export const NO_TIMING_MARKS: TimingMarks = { marked: new Set(), pending: null, ranges: [] };

/** 同一批移动可能占用另一成员的旧键，各键只按移动前的映射替换一次。 */
export function remapTimingMarks(state: TimingMarks, keyMap: ReadonlyMap<string, string>): TimingMarks {
  if (!keyMap.size || (!state.marked.size && state.pending === null && !state.ranges?.length)) return state;
  const remap = (key: string) => keyMap.get(key) ?? key;
  return {
    marked: new Set(Array.from(state.marked, remap)),
    pending: state.pending === null ? null : remap(state.pending),
    ranges: state.ranges?.map(({ start, end, members }) => ({
      start: remap(start), end: remap(end), members: new Set(Array.from(members, remap)),
    })),
  };
}

export type TimingPatch = Partial<Pick<TimingPointRow, 'sampleSet' | 'sampleIndex' | 'volume' | 'beatLength'>>;

/** 标记区间和粉色线都按绿线的时间顺序计算。 */
function orderedGreens(rows: readonly TimingPointRow[]): TimingPointRow[] {
  return rows.filter((r) => !r.uninherited).sort((a, b) => a.time - b.time);
}

/** 勾 / 取消一条绿线的标记（rows = 谱面全部红绿线）。 */
export function setTimingMark(state: TimingMarks, rows: readonly TimingPointRow[], key: string, on: boolean): TimingMarks {
  const list = orderedGreens(rows);
  const aliveGreenKeys = new Set(list.map((r) => timingMarkerKey(r)));
  if (on && !aliveGreenKeys.has(key)) return state;

  const marked = new Set(state.marked);
  const prevRanges = state.ranges ?? [];
  if (!on) {
    const dissolved: TimingMarkRange[] = [];
    const kept: TimingMarkRange[] = [];
    for (const range of prevRanges) {
      if (range.start === key || range.end === key) {
        dissolved.push(range);
      } else if (range.members.has(key)) {
        const members = new Set(range.members);
        members.delete(key);
        kept.push({ ...range, members });
      } else {
        kept.push(range);
      }
    }

    marked.delete(key);
    let nextPending = state.pending !== null && state.pending !== key && aliveGreenKeys.has(state.pending) ? state.pending : null;
    if (dissolved.length === 0) return { marked, pending: nextPending, ranges: kept };

    const covered = new Set<string>();
    for (const range of kept) {
      for (const member of range.members) {
        if (aliveGreenKeys.has(member)) covered.add(member);
      }
    }
    if (nextPending !== null) covered.add(nextPending);

    // 共享端点可能同时解散多段。每个存活的另一端都保留，最后一个成为新起点。
    for (const range of dissolved) {
      const other = range.start === key ? range.end : range.start;
      if (other !== key && aliveGreenKeys.has(other)) {
        covered.add(other);
        marked.add(other);
        nextPending = other;
      }
    }
    for (const range of dissolved) {
      for (const member of range.members) {
        if (!covered.has(member)) marked.delete(member);
      }
    }
    return { marked, pending: nextPending, ranges: kept };
  }
  const startIdx = state.pending !== null && state.pending !== key ? list.findIndex((r) => timingMarkerKey(r) === state.pending) : -1;
  const endIdx = list.findIndex((r) => timingMarkerKey(r) === key);
  if (startIdx < 0 || endIdx < 0) {
    marked.add(key);
    return { marked, pending: key, ranges: prevRanges };
  }
  const members = new Set<string>();
  for (let i = Math.min(startIdx, endIdx); i <= Math.max(startIdx, endIdx); i++) {
    const member = timingMarkerKey(list[i]);
    members.add(member);
    marked.add(member);
  }
  const newRange = { start: state.pending!, end: key, members };
  return { marked, pending: null, ranges: [...prevRanges, newRange] };
}

/** 谱面里还在的已标记绿线（按 rows 顺序）。 */
export function markedTimingRows(state: TimingMarks, rows: readonly TimingPointRow[]): TimingPointRow[] {
  return state.marked.size === 0 ? [] : rows.filter((r) => !r.uninherited && state.marked.has(timingMarkerKey(r)));
}

export interface TimingMarkStatus {
  checked: boolean;
  /** start = 这条是待定起点；end = 已有起点、勾这条就是终点。 */
  role: 'start' | 'end' | null;
  /** 已标记绿线条数（只算谱面里还在的）。 */
  count: number;
}

/** 浮窗里「标记」勾选框的状态。 */
export function timingMarkStatus(state: TimingMarks, rows: readonly TimingPointRow[], key: string): TimingMarkStatus {
  const greenList = orderedGreens(rows);
  const count = markedTimingRows(state, rows).length;
  if (!greenList.some((r) => timingMarkerKey(r) === key)) return { checked: false, role: null, count };
  const checked = state.marked.has(key);
  const pendingAlive = state.pending !== null && greenList.some((r) => timingMarkerKey(r) === state.pending);
  const role = pendingAlive ? (state.pending === key ? 'start' : checked ? null : 'end') : null;
  return { checked, role, count };
}

/** 物件下方粉色线：连续已标记的绿线连成一段，红线不打断区间，也不产生标记点。 */
export function timingMarkRuns(
  rows: readonly TimingPointRow[],
  marked: ReadonlySet<string>,
): { runs: { start: number; end: number }[]; points: number[] } {
  const runs: { start: number; end: number }[] = [];
  const points: number[] = [];
  if (marked.size === 0) return { runs, points };
  let run: { start: number; end: number } | null = null;
  for (const r of orderedGreens(rows)) {
    if (!marked.has(timingMarkerKey(r))) {
      run = null;
      continue;
    }
    points.push(r.time);
    if (run) run.end = r.time;
    else {
      run = { start: r.time, end: r.time };
      runs.push(run);
    }
  }
  return { runs, points };
}

/** 目标由调用方选定。红绿线均可修改音效，beatLength 只改绿线 SV。跳过没有变化的行。 */
export function timingPatchPairs(
  targets: readonly TimingPointRow[],
  patch: TimingPatch,
): { before: TimingPointRow; after: TimingPointRow }[] {
  const out: { before: TimingPointRow; after: TimingPointRow }[] = [];
  for (const before of targets) {
    const applied: TimingPatch =
      patch.beatLength !== undefined && before.uninherited
        ? {
            ...(patch.sampleSet !== undefined ? { sampleSet: patch.sampleSet } : null),
            ...(patch.sampleIndex !== undefined ? { sampleIndex: patch.sampleIndex } : null),
            ...(patch.volume !== undefined ? { volume: patch.volume } : null),
          }
        : patch;
    const after = { ...before, ...applied };
    if (
      after.sampleSet === before.sampleSet &&
      after.sampleIndex === before.sampleIndex &&
      after.volume === before.volume &&
      Math.abs(after.beatLength - before.beatLength) < 1e-6
    ) {
      continue;
    }
    out.push({ before, after });
  }
  return out;
}
