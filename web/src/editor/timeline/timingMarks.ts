// 红 / 绿线区域标记（2026-10-09 用户要求；红线随后追加）：在线的浮窗里勾「标记」——第一次勾的那条是起点，
// 再勾一条是终点，两者之间的红绿线（含两端）全部标记；中途取消个别线只去掉那一条（物件下方的粉色线从那里断开），
// 前后的标记不受影响。打开已标记的一条改音效组 / 序号 / 音量 → 改了的那一项同步到全部已标记的线（EditorView，一步撤销）。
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
  /** 本段包含的线（含两端；中途单独取消某条中间线会从中移除）。 */
  members: ReadonlySet<string>;
}

export interface TimingMarks {
  /** 已标记的线（timingMarkerKey）。 */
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

/**
 * 时间升序、同一时刻红线在前（与标签排布同序）。ControlPoints.rows 内同刻顺序按插入先后，改过音效的线会挪到同刻末尾，
 * 不能直接拿来定「起止之间」。
 */
function ordered(rows: readonly TimingPointRow[]): TimingPointRow[] {
  return [...rows].sort((a, b) => a.time - b.time || Number(b.uninherited) - Number(a.uninherited));
}

/** 勾 / 取消一条线的标记（rows = 谱面全部红绿线）。 */
export function setTimingMark(state: TimingMarks, rows: readonly TimingPointRow[], key: string, on: boolean): TimingMarks {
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
    let nextPending = state.pending === key ? null : state.pending;
    if (dissolved.length === 0) return { marked, pending: nextPending, ranges: kept };

    const aliveKeys = new Set(rows.map((r) => timingMarkerKey(r)));
    const covered = new Set<string>();
    for (const range of kept) {
      for (const member of range.members) covered.add(member);
    }
    if (nextPending !== null && aliveKeys.has(nextPending)) covered.add(nextPending);

    // 共享端点可能同时解散多段。每个存活的另一端都保留，最后一个成为新起点。
    for (const range of dissolved) {
      const other = range.start === key ? range.end : range.start;
      if (other !== key && aliveKeys.has(other)) {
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
  // 按 ordered 顺序取起止之间（含两端）：同一时刻的红线排在绿线前，起点是该时刻的绿线就不连带同刻红线。
  const list = ordered(rows);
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

/** 谱面里还在的已标记线（按 rows 顺序）。 */
export function markedTimingRows(state: TimingMarks, rows: readonly TimingPointRow[]): TimingPointRow[] {
  return state.marked.size === 0 ? [] : rows.filter((r) => state.marked.has(timingMarkerKey(r)));
}

export interface TimingMarkStatus {
  checked: boolean;
  /** start = 这条是待定起点；end = 已有起点、勾这条就是终点。 */
  role: 'start' | 'end' | null;
  /** 已标记条数（只算谱面里还在的）。 */
  count: number;
}

/** 浮窗里「标记」勾选框的状态。 */
export function timingMarkStatus(state: TimingMarks, rows: readonly TimingPointRow[], key: string): TimingMarkStatus {
  const checked = state.marked.has(key);
  const pendingAlive = state.pending !== null && rows.some((r) => timingMarkerKey(r) === state.pending);
  const role = pendingAlive ? (state.pending === key ? 'start' : checked ? null : 'end') : null;
  return { checked, role, count: markedTimingRows(state, rows).length };
}

/** 物件下方粉色线：按 ordered 顺序，连续已标记的线连成一段（单独一条起止相同），points = 每条已标记线的时间。 */
export function timingMarkRuns(
  rows: readonly TimingPointRow[],
  marked: ReadonlySet<string>,
): { runs: { start: number; end: number }[]; points: number[] } {
  const runs: { start: number; end: number }[] = [];
  const points: number[] = [];
  if (marked.size === 0) return { runs, points };
  let run: { start: number; end: number } | null = null;
  for (const r of ordered(rows)) {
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

/** 把改动的那几项套到每条目标线上（BPM 等其余字段不动；beatLength 仅作用于绿线，红线自动跳过）；已经一样的跳过。 */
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
