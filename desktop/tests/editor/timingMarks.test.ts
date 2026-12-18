// 红 / 绿线区域标记（2026-10-09 用户要求：标起点、终点，区间内的线全部标记，物件下方粉色线；
// 中途可取消个别线、粉色线从那里断开；改已标记的一条 → 全部跟着改；标记只在本次编辑有效）。

import { describe, expect, it } from 'vitest';
import type { TimingPointRow } from '@/editor/beatmap/types';
import { timingMarkerKey } from '@/editor/timeline/timingMarkers';
import {
  markedTimingRows,
  NO_TIMING_MARKS,
  remapTimingMarks,
  setTimingMark,
  timingMarkRuns,
  timingMarkStatus,
  timingPatchPairs,
} from '@/editor/timeline/timingMarks';

function row(time: number, red = false, over: Partial<TimingPointRow> = {}): TimingPointRow {
  return {
    time,
    beatLength: red ? 500 : -100,
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 60,
    uninherited: red,
    effects: 0,
    ...over,
  };
}

// 0 红 / 500 绿 / 1000 绿 / 1500 红 + 1500 绿 / 2000 绿 / 2500 绿
const rows = [row(0, true), row(500), row(1000), row(1500, true), row(1500), row(2000), row(2500)];
const k = (i: number) => timingMarkerKey(rows[i]);
const keys = (...idx: number[]) => new Set(idx.map(k));

describe('remapTimingMarks', () => {
  it('maps endpoints, members and pending once even when destinations overlap old keys', () => {
    const range = setTimingMark(setTimingMark(NO_TIMING_MARKS, rows, k(1), true), rows, k(4), true);
    const state = setTimingMark(range, rows, k(5), true);
    const map = new Map([[k(1), k(2)], [k(2), k(4)], [k(4), k(5)], [k(5), k(6)]]);
    expect(remapTimingMarks(state, map)).toEqual({
      marked: keys(2, 3, 4, 5, 6), pending: k(6),
      ranges: [{ start: k(2), end: k(5), members: keys(2, 3, 4, 5) }],
    });
    expect(state.marked).toEqual(keys(1, 2, 3, 4, 5));
    expect(remapTimingMarks(state, new Map())).toBe(state);
    expect(remapTimingMarks(NO_TIMING_MARKS, map)).toBe(NO_TIMING_MARKS);
    expect(remapTimingMarks({ marked: keys(1), pending: null }, map).marked).toEqual(keys(2));
  });
});

describe('setTimingMark', () => {
  it('第一次勾 = 起点：只标这一条，记为待定起点', () => {
    const s = setTimingMark(NO_TIMING_MARKS, rows, k(1), true);
    expect(s.marked).toEqual(keys(1));
    expect(s.pending).toBe(k(1));
  });

  it('再勾一条 = 终点：两者之间的红绿线（含两端）全部标记，起点清空；终点在起点之前也一样', () => {
    const s = setTimingMark(setTimingMark(NO_TIMING_MARKS, rows, k(1), true), rows, k(5), true);
    expect(s.marked).toEqual(keys(1, 2, 3, 4, 5));
    expect(s.pending).toBeNull();
    const back = setTimingMark(setTimingMark(NO_TIMING_MARKS, rows, k(5), true), rows, k(1), true);
    expect(back.marked).toEqual(keys(1, 2, 3, 4, 5));
  });

  it('取消中间线只去掉这一条，前后不受影响；取消待定起点 = 起点作废', () => {
    const range = setTimingMark(setTimingMark(NO_TIMING_MARKS, rows, k(1), true), rows, k(5), true);
    const cut = setTimingMark(range, rows, k(2), false);
    expect(cut.marked).toEqual(keys(1, 3, 4, 5));
    const start = setTimingMark(NO_TIMING_MARKS, rows, k(1), true);
    expect(setTimingMark(start, rows, k(1), false)).toEqual(NO_TIMING_MARKS);
  });

  it('区间完成后再勾 = 新起点；再勾一条与已有标记合并', () => {
    const range = setTimingMark(setTimingMark(NO_TIMING_MARKS, rows, k(1), true), rows, k(2), true);
    const next = setTimingMark(range, rows, k(4), true);
    expect(next.pending).toBe(k(4));
    expect(next.marked).toEqual(keys(1, 2, 4));
    const merged = setTimingMark(next, rows, k(6), true);
    expect(merged.marked).toEqual(keys(1, 2, 4, 5, 6));
    expect(merged.pending).toBeNull();
  });

  it('同一时刻红绿线：按「同刻红线在前」定先后，与谱面里的存放顺序无关（改过音效的线会挪到同刻末尾）', () => {
    const shuffled = [rows[0], rows[1], rows[2], rows[4], rows[3], rows[5], rows[6]]; // 1500 绿排在 1500 红前
    const fromGreen = setTimingMark(setTimingMark(NO_TIMING_MARKS, shuffled, k(4), true), shuffled, k(6), true);
    expect(fromGreen.marked).toEqual(keys(4, 5, 6));
    const toRed = setTimingMark(setTimingMark(NO_TIMING_MARKS, shuffled, k(1), true), shuffled, k(3), true);
    expect(toRed.marked).toEqual(keys(1, 2, 3));
  });

  it('待定起点那条线已经不在了 → 这次勾当作新起点', () => {
    const stale = { marked: new Set(['g|700']), pending: 'g|700' };
    const s = setTimingMark(stale, rows, k(2), true);
    expect(s.pending).toBe(k(2));
    expect(markedTimingRows(s, rows)).toEqual([rows[2]]);
  });
});

describe('取消区间端点', () => {
  function range(start: number, end: number, state = NO_TIMING_MARKS) {
    return setTimingMark(setTimingMark(state, rows, k(start), true), rows, k(end), true);
  }

  it.each([[1, 5], [5, 1]])('取消端点 %i 后由另一端 %i 重新成段', (removed, other) => {
    const next = setTimingMark(range(1, 5), rows, k(removed), false);
    expect(next).toEqual({ marked: keys(other), pending: k(other), ranges: [] });
    for (const r of rows) {
      const checked = timingMarkerKey(r) === k(other);
      expect(timingMarkStatus(next, rows, timingMarkerKey(r))).toEqual({
        checked, role: checked ? 'start' : 'end', count: 1,
      });
    }
    const rebuilt = setTimingMark(next, rows, k(3), true);
    const members = other === 5 ? keys(3, 4, 5) : keys(1, 2, 3);
    expect(rebuilt).toEqual({ marked: members, pending: null, ranges: [{ start: k(other), end: k(3), members }] });
  });

  it.each([[1, 5], [5, 1]])('取消中间线再取消端点 %i，只留下 %i', (removed, other) => {
    const original = range(1, 5);
    const cut = setTimingMark(original, rows, k(2), false);
    expect(cut.ranges?.[0].members).toEqual(keys(1, 3, 4, 5));
    expect(original.ranges?.[0].members).toEqual(keys(1, 2, 3, 4, 5));
    expect(setTimingMark(cut, rows, k(removed), false)).toEqual({ marked: keys(other), pending: k(other), ranges: [] });
  });

  it('取消红线端点后保留同刻绿线所属的独立区间', () => {
    const both = range(4, 6, range(1, 3));
    expect(setTimingMark(both, rows, k(3), false)).toEqual({
      marked: keys(1, 4, 5, 6), pending: k(1),
      ranges: [{ start: k(4), end: k(6), members: keys(4, 5, 6) }],
    });
  });

  it('端点处于另一段内部时，保留仍被覆盖的中间线，并从另一段移除该端点', () => {
    const both = range(2, 6, range(0, 4));
    expect(setTimingMark(both, rows, k(4), false)).toEqual({
      marked: keys(0, 2, 3, 5, 6), pending: k(0),
      ranges: [{ start: k(2), end: k(6), members: keys(2, 3, 5, 6) }],
    });
  });

  it('取消共享端点，保留每段的另一端，最后一端成为起点', () => {
    const both = range(3, 6, range(0, 3));
    expect(setTimingMark(both, rows, k(3), false)).toEqual({ marked: keys(0, 6), pending: k(6), ranges: [] });
  });

  it('另一端已从谱面删除时，解散后清空标记和待定起点', () => {
    expect(setTimingMark(range(1, 5), rows.filter(r => r !== rows[5]), k(1), false)).toEqual(NO_TIMING_MARKS);
  });
});

describe('timingMarkStatus（浮窗里「标记」勾选框的状态）', () => {
  it('没有标记 → 未勾、无角色、0 条', () => {
    expect(timingMarkStatus(NO_TIMING_MARKS, rows, k(1))).toEqual({ checked: false, role: null, count: 0 });
  });

  it('有待定起点：起点那条 = 已勾 + 起点；其他线 = 未勾 + 终点', () => {
    const s = setTimingMark(NO_TIMING_MARKS, rows, k(1), true);
    expect(timingMarkStatus(s, rows, k(1))).toEqual({ checked: true, role: 'start', count: 1 });
    expect(timingMarkStatus(s, rows, k(4))).toEqual({ checked: false, role: 'end', count: 1 });
  });

  it('区间完成：区间内已勾、区间外未勾，都没有角色；条数只算谱面里还在的线', () => {
    const s = setTimingMark(setTimingMark(NO_TIMING_MARKS, rows, k(1), true), rows, k(5), true);
    expect(timingMarkStatus(s, rows, k(3))).toEqual({ checked: true, role: null, count: 5 });
    expect(timingMarkStatus(s, rows, k(6))).toEqual({ checked: false, role: null, count: 5 });
    expect(timingMarkStatus(s, rows.slice(0, 3), k(1)).count).toBe(2);
  });
});

describe('timingMarkRuns（物件下方的粉色线）', () => {
  it('连续标记的线连成一段，每条已标记的线一个点', () => {
    const s = setTimingMark(setTimingMark(NO_TIMING_MARKS, rows, k(1), true), rows, k(5), true);
    expect(timingMarkRuns(rows, s.marked)).toEqual({ runs: [{ start: 500, end: 2000 }], points: [500, 1000, 1500, 1500, 2000] });
  });

  it('中途取消一条 → 从那里断成两段；单独一条 = 起止相同', () => {
    const s = setTimingMark(setTimingMark(setTimingMark(NO_TIMING_MARKS, rows, k(1), true), rows, k(5), true), rows, k(2), false);
    expect(timingMarkRuns(rows, s.marked)).toEqual({
      runs: [
        { start: 500, end: 500 },
        { start: 1500, end: 2000 },
      ],
      points: [500, 1500, 1500, 2000],
    });
  });

  it('没有标记 → 空', () => {
    expect(timingMarkRuns(rows, new Set())).toEqual({ runs: [], points: [] });
  });
});

describe('timingPatchPairs（改一条 → 已标记的全部跟着改）', () => {
  it('只改动了的那一项同步过去，其余（音量 / BPM / SV / 时间）不动；已经一样的跳过', () => {
    const targets = [row(500, false, { sampleIndex: 1, volume: 40 }), row(1500, true, { sampleIndex: 2 }), row(2000, false, { sampleIndex: 3 })];
    const pairs = timingPatchPairs(targets, { sampleIndex: 3 });
    expect(pairs).toHaveLength(2);
    expect(pairs[0]).toEqual({ before: targets[0], after: { ...targets[0], sampleIndex: 3 } });
    expect(pairs[1].after).toEqual({ ...targets[1], sampleIndex: 3 });
    expect(pairs[1].after.beatLength).toBe(500);
  });

  it('修改绿线 SV（beatLength）时同步全部已标记绿线并自动跳过红线', () => {
    const targets = [
      row(500, false, { beatLength: -100 }),
      row(1500, true, { beatLength: 500 }),
      row(2000, false, { beatLength: -50 }),
    ];
    const pairs = timingPatchPairs(targets, { beatLength: -50 });
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toEqual({ before: targets[0], after: { ...targets[0], beatLength: -50 } });
  });
});
