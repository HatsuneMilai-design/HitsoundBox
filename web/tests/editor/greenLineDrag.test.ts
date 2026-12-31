import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { applyGeometryPreview } from '@/editor/playfield/geometryEditing';
import { MoveObjectTimesCommand, previewObjectTimes } from '@/editor/timeline/objectTimeDrag';
import { EditorHistory } from '@/editor/history/history';
import { EDITOR_HELP } from '@/editor/helpContent';
import { CommandGroup, MoveGreenTimingCommand } from '@/editor/history/commands';
import { applyOpsAsTransaction } from '@/editor/hitsound/soundEditOps';
import { remapTimingMarks, type TimingMarks } from '@/editor/timeline/timingMarks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HitObject, TimingPointRow } from '@/editor/beatmap/types';
import {
  buildGreenLineMoves, collectDraggableGreenLines, GREEN_LINE_COLLISION_MS, resolveGreenLineDragDelta,
  collectDraggableTimingLines, collectRedLineSegmentScope, resolveTimingLineDragDelta,
} from '@/editor/timeline/greenLineDrag';
import { timingMarkerKey } from '@/editor/timeline/timingMarkers';
import { LAYOUT } from '@/editor/timeline/lanes';
import { TimelineCanvas, type TimelineCanvasOptions } from '@/editor/timeline/TimelineCanvas';

function row(time: number, uninherited = false): TimingPointRow {
  return { time, uninherited, beatLength: uninherited ? 500 : -125, meter: 4, sampleSet: 'normal',
    sampleIndex: 2, volume: 60, effects: 0 };
}
const red = row(0, true), a = row(250), b = row(500);
const marks = { marked: new Set([red, a, b].map(timingMarkerKey)), pending: timingMarkerKey(a) };
const base = { anchorTime: a.time, movingRows: [a], allRows: [red, a], redLines: [red],
  pointerDeltaMs: 110, divisor: 4, lastValidDelta: 0 };

describe('green line drag', () => {
  it('snaps the anchor, respects tempo changes and falls back when there are no red lines', () => {
    expect(resolveGreenLineDragDelta(base)).toEqual({ delta: 125, blocked: false });
    expect(resolveGreenLineDragDelta({ ...base, redLines: [], pointerDeltaMs: 140 }).delta).toBe(250);
    const next = { ...red, time: 330, beatLength: 333 };
    expect(resolveGreenLineDragDelta({ ...base, redLines: [red, next], pointerDeltaMs: 160 }).delta).toBe(163);
    expect(resolveGreenLineDragDelta({ ...base, redLines: [red, next], pointerDeltaMs: 70 }).delta).toBe(80);
    expect(resolveGreenLineDragDelta({ ...base, movingRows: [] })).toEqual({ delta: 0, blocked: false });
    expect(resolveGreenLineDragDelta({ ...base, movingRows: [a, row(45)], pointerDeltaMs: -400 }).delta).toBe(-45);
  });

  it.each([-1, 0, 1])('blocks %i ms from an occupied line but can cross it', offset => {
    expect(GREEN_LINE_COLLISION_MS).toBe(1);
    const params = { ...base, allRows: [red, a, row(500 + offset)], lastValidDelta: 125 };
    expect(resolveGreenLineDragDelta({ ...params, pointerDeltaMs: 250 })).toEqual({ delta: 125, blocked: true });
    expect(resolveGreenLineDragDelta({ ...params, pointerDeltaMs: 375 })).toEqual({ delta: 375, blocked: false });
    expect(resolveGreenLineDragDelta({ ...params, pointerDeltaMs: 0 })).toEqual({ delta: 0, blocked: false });
  });

  it('keeps marked reds fixed, ignores internal overlaps and blocks the whole group at a remote collision', () => {
    const allRows = [red, a, b, row(750, true), row(752)];
    const movingRows = collectDraggableGreenLines(a, allRows, marks);
    expect(movingRows).toEqual([a, b]);
    expect(collectDraggableGreenLines(red, allRows, marks)).toEqual([]);
    expect(collectDraggableGreenLines(a, [red, b], marks)).toContain(a);
    expect(collectDraggableGreenLines(allRows[4], allRows, marks)).toEqual([allRows[4]]);
    expect(collectDraggableGreenLines(a, allRows)).toEqual([a]);
    const params = { ...base, movingRows, allRows, pointerDeltaMs: 250 };
    expect(resolveGreenLineDragDelta(params)).toEqual({ delta: 250, blocked: false });
    expect(resolveGreenLineDragDelta({ ...params, allRows: [...allRows, row(749)] }))
      .toEqual({ delta: 0, blocked: true });
    expect(buildGreenLineMoves(movingRows, 0)).toEqual([]);
    const moves = buildGreenLineMoves(movingRows, -125);
    expect(moves).toEqual([{ before: a, after: row(125) }, { before: b, after: row(375) }]);
    expect(moves[0].before).toBe(a);
    expect(a.time).toBe(250);
  });
});

function timingMoveHandler(beatmap: EditorBeatmap, history: EditorHistory, overrides: Record<string, unknown> = {}) {
  const scope = {
    beatmap, history, CommandGroup, MoveObjectTimesCommand, applyOpsAsTransaction, MoveGreenTimingCommand, timingMarkerKey, remapTimingMarks,
    liveReadOnlyRef: { current: false }, closeTimingPopover: vi.fn(), endVolumeDragsRef: { current: vi.fn() },
    setTimingMarks: vi.fn(), ...overrides,
  };
  const source = readFileSync(new URL('../../../packages/shared/src/editor/useTimingPointOps.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf('moveGreenTimingRef.current = ');
  const handler = source.slice(start, source.indexOf('\n    };', start) + 7);
  const { outputText } = ts.transpileModule(handler, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  return new Function(...Object.keys(scope), 'const moveGreenTimingRef = {}; ' + outputText +
    'return moveGreenTimingRef.current;')(...Object.values(scope)) as NonNullable<TimelineCanvasOptions['onGreenTimingMove']>;
}

function segmentMap() {
  const first = row(0, true);
  const middle = { ...row(2000, true), beatLength: 60000 / 170 };
  const last = { ...row(4000, true), beatLength: 400 };
  const rows = [row(-100), first, row(250), middle, row(2000), row(2500), last, row(4000), row(4200)];
  const objects: HitObject[] = [-20, 500, 2000, 4000, 4500].map(time => createCircle({ x: 100, y: 100, time }));
  objects.splice(3, 0, createSpinner({ time: 3000, endTime: 4100 }));
  return { first, middle, last, rows, objects };
}

describe('red line segment shift', () => {
  it('uses half-open intervals including the lead-in and assigns boundary starts to the later red', () => {
    const { first, middle, last, rows, objects } = segmentMap();
    const unsorted = [last, ...rows.filter(r => r !== last)];
    const ids = objects.map(o => o.id);
    for (const [index, anchor] of [first, middle, last].entries()) {
      const scope = collectRedLineSegmentScope(anchor, unsorted, objects);
      expect(scope.isWholeMap).toBe(false);
      expect(scope.prevRedTime).toBe([undefined, 0, 2000][index]);
      expect(scope.nextRedTime).toBe([2000, 4000, undefined][index]);
      expect(scope.movingObjectIds).toEqual(ids.slice(index * 2, index * 2 + 2));
      expect(new Set(scope.movingRows)).toEqual(new Set(rows.slice(index * 3, index * 3 + 3)));
    }
    expect(unsorted[0]).toBe(last);
  });

  it('distinguishes coincident reds by stable order, reference and id, and isolates missing anchors', () => {
    const left = row(2000, true), right = { ...row(2000, true), id: 'right' }, green = row(2000);
    const rows = [red, left, right, green];
    const objects = [createCircle({ x: 0, y: 0, time: 2000 })];
    expect(collectRedLineSegmentScope(left, rows, objects)).toMatchObject({
      movingRows: [left], movingObjectIds: [], prevRedTime: 0, nextRedTime: 2000,
    });
    expect(collectRedLineSegmentScope({ ...right }, rows, objects)).toMatchObject({
      movingRows: [right, green], movingObjectIds: [objects[0].id], prevRedTime: 2000,
    });
    expect(collectRedLineSegmentScope(left, [red, green], objects)).toEqual({
      movingRows: [left], movingObjectIds: [], isWholeMap: false,
    });
    expect(collectRedLineSegmentScope(red, [red, green], objects)).toEqual({
      movingRows: [red, green], movingObjectIds: null, isWholeMap: true,
    });
  });

  it.each([undefined, 1])('clamps the latest red, green or object to 1999 with step %s', stepMs => {
    const next = row(2000, true);
    const params = { ...base, anchorRow: red, redLines: [red, next], nextRedTime: 2000, pointerDeltaMs: 3000, stepMs };
    for (const [greenTime, maxObjectTime, expected] of [[0, 0, 1999], [1750, 500, 249], [250, 1900, 99]]) {
      const movingRows = greenTime ? [red, row(greenTime)] : [red];
      expect(resolveTimingLineDragDelta({ ...params, movingRows, maxObjectTime, allRows: [...movingRows, next, row(2000)] }))
        .toEqual({ delta: expected, blocked: false });
    }
  });

  it('clamps at the previous red plus 1, rounds steps inward and keeps the final segment open', () => {
    const { first, middle, last, rows } = segmentMap();
    const params = { ...base, anchorRow: middle, allRows: rows, redLines: [first, middle, last],
      movingRows: rows.slice(3, 6), prevRedTime: 0, nextRedTime: 4000, pointerDeltaMs: -5000 };
    expect(resolveTimingLineDragDelta(params).delta).toBe(-1999);
    expect(resolveTimingLineDragDelta({ ...params, stepMs: 5 }).delta).toBe(-1995);
    expect(resolveTimingLineDragDelta({ ...params, stepMs: 5, pointerDeltaMs: 5000, maxObjectTime: 3993 }).delta).toBe(5);
    const tail = { ...params, anchorRow: last, movingRows: rows.slice(6), prevRedTime: 2000, nextRedTime: undefined, stepMs: 1 };
    expect(resolveTimingLineDragDelta(tail).delta).toBe(-1999);
    expect(resolveTimingLineDragDelta({ ...tail, pointerDeltaMs: 5000 }).delta).toBe(5000);
    expect(resolveTimingLineDragDelta({ ...tail, prevRedTime: 4000 }).delta).toBe(0);
    const head = { ...params, anchorRow: first, movingRows: [first, row(250)], prevRedTime: undefined, nextRedTime: 2000 };
    expect(resolveTimingLineDragDelta({ ...head, minObjectTime: 150 }).delta).toBe(-150);
    expect(resolveTimingLineDragDelta(head).delta).toBe(-250);
    expect(resolveTimingLineDragDelta({ ...head, movingRows: [first] }).delta).toBe(-5000);
  });
});

describe('timing line drag', () => {
  const params = { ...base, anchorRow: red, movingRows: [red] };

  it.each([[-100, 0], [0.5, 0], [10.5, -10]])('clamps leftward 1 ms steps at %f ms without reversing', (time, expected) => {
    const rows = [red, row(time)];
    const fine = { ...params, movingRows: rows, allRows: rows, stepMs: 1 };
    expect(resolveTimingLineDragDelta({ ...fine, pointerDeltaMs: -12 }).delta).toBe(expected);
    expect(resolveTimingLineDragDelta({ ...fine, pointerDeltaMs: 12 }).delta).toBe(12);
    expect(resolveTimingLineDragDelta({ ...params, minObjectTime: time, stepMs: 1, pointerDeltaMs: -12 }).delta).toBe(expected);
  });

  it('does not push the map right to compensate for an existing negative green on grid drags', () => {
    const rows = [red, row(-200)];
    const grid = { ...params, movingRows: rows, allRows: rows };
    expect(resolveTimingLineDragDelta({ ...grid, pointerDeltaMs: -110 }).delta).toBe(0);
    expect(resolveTimingLineDragDelta({ ...grid, pointerDeltaMs: 110 }).delta).toBe(125);
  });

  it('rounds the pointer delta to milliseconds and preserves the grid for invalid steps', () => {
    const fine = { ...params, stepMs: 1 };
    expect(resolveTimingLineDragDelta({ ...fine, pointerDeltaMs: 0.5 }).delta).toBe(1);
    expect(resolveTimingLineDragDelta({ ...fine, pointerDeltaMs: -0.6 }).delta).toBe(-1);
    expect(resolveTimingLineDragDelta({ ...fine, pointerDeltaMs: -0.4 }).delta).toBe(0);
    expect(resolveTimingLineDragDelta({ ...fine, pointerDeltaMs: 12.6, stepMs: 5 }).delta).toBe(15);
    for (const stepMs of [0, -1, NaN, Infinity]) {
      expect(resolveTimingLineDragDelta({ ...params, stepMs }).delta).toBe(125);
    }
  });

  it('allows negative reds at 1 ms steps and clamps greens and objects without negative zero', () => {
    const rows = [red, row(17)];
    const fine = { ...params, movingRows: rows, allRows: rows, pointerDeltaMs: -28.7, stepMs: 1 };
    expect(resolveTimingLineDragDelta({ ...fine, movingRows: [red] }).delta).toBe(-29);
    expect(resolveTimingLineDragDelta(fine).delta).toBe(-17);
    expect(resolveTimingLineDragDelta({ ...fine, minObjectTime: 9 }).delta).toBe(-9);
    expect(resolveTimingLineDragDelta({ ...fine, minObjectTime: 0 }).delta).toBe(0);
    expect(resolveTimingLineDragDelta({ ...fine, movingRows: [red, row(0)] }).delta).toBe(0);
    expect(resolveTimingLineDragDelta({ ...fine, allRows: [...rows, row(-16, true)], lastValidDelta: -7 }))
      .toEqual({ delta: -7, blocked: true });
  });

  it('snaps reds in both directions on the current subdivision, extending the first segment backwards', () => {
    expect(resolveTimingLineDragDelta(params)).toEqual({ delta: 125, blocked: false });
    expect(resolveTimingLineDragDelta({ ...params, pointerDeltaMs: -110 })).toEqual({ delta: -125, blocked: false });
    expect(resolveTimingLineDragDelta({ ...params, divisor: 2, pointerDeltaMs: 140 }).delta).toBe(250);
    expect(resolveTimingLineDragDelta({ ...params, redLines: [], pointerDeltaMs: 140 }).delta).toBe(250);
  });

  it('allows a red on a green but keeps the last valid delta within 1 ms of a static red', () => {
    const target = { ...params, pointerDeltaMs: 250, lastValidDelta: 125 };
    expect(resolveTimingLineDragDelta(target)).toEqual({ delta: 250, blocked: false });
    const other = row(251, true);
    const occupied = { ...target, allRows: [red, a, other], redLines: [red, other] };
    expect(resolveTimingLineDragDelta(occupied)).toEqual({ delta: 125, blocked: true });
    expect(resolveTimingLineDragDelta({ ...occupied, pointerDeltaMs: 251 })).toEqual({ delta: 125, blocked: true });
    expect(resolveTimingLineDragDelta({ ...occupied, pointerDeltaMs: 0 })).toEqual({ delta: 0, blocked: false });
  });

  it('moves a red alone even if its key leaked into the marks', () => {
    expect(collectDraggableTimingLines(red, [red, a, b], marks)).toEqual([red]);
    expect(collectDraggableTimingLines(red, [a, b], marks)).toEqual([red]);
  });

  it('groups only marked greens and clamps the earliest green', () => {
    const allRows = [red, a, b, row(750)];
    const movingRows = collectDraggableTimingLines(a, allRows, marks);
    expect(movingRows).toEqual([a, b]);
    expect(collectDraggableTimingLines(a, [red, b], marks)).toEqual([b, a]);
    expect(collectDraggableTimingLines(allRows[3], allRows, marks)).toEqual([allRows[3]]);
    const group = { ...params, anchorRow: a, movingRows, allRows };
    expect(resolveTimingLineDragDelta({ ...group, pointerDeltaMs: -110 }).delta).toBe(-125);
    const result = resolveTimingLineDragDelta({ ...group, pointerDeltaMs: -490 });
    expect(result).toEqual({ delta: -250, blocked: false });
    expect(buildGreenLineMoves(movingRows, result.delta).map(m => m.after.time)).toEqual([0, 250]);
    expect(resolveTimingLineDragDelta({ ...group, pointerDeltaMs: 250 })).toEqual({ delta: 0, blocked: true });
  });

  it('remaps red and green keys independently through undo and redo', () => {
    const beatmap = new EditorBeatmap(createEmptyBeatmapData());
    const rows = [row(0, true), row(250)];
    beatmap.controlPoints.replaceAll(rows);
    const history = new EditorHistory(beatmap);
    let state: TimingMarks = { marked: new Set(['r|0', 'g|250']), pending: 'r|0' };
    const command = (moving: TimingPointRow[]) => {
      const moves = buildGreenLineMoves(moving, -125);
      return new MoveGreenTimingCommand(moves,
        new Map(moves.map(m => [timingMarkerKey(m.before), timingMarkerKey(m.after)])),
        new Map(moves.map(m => [timingMarkerKey(m.after), timingMarkerKey(m.before)])),
        keys => { state = remapTimingMarks(state, keys); });
    };
    expect(command([rows[0]]).label).toBe('移动红线');
    expect(command([rows[0], row(500, true)]).label).toBe('移动已标记红线');
    history.execute(command(rows));
    expect(history.undoLabel).toBe('移动已标记时间点');
    const moved = rows.map(r => ({ ...r, time: r.time - 125 }));
    expect(beatmap.controlPoints.rows).toEqual(moved);
    expect(state.marked).toEqual(new Set(['r|-125', 'g|125']));
    expect(state.pending).toBe('r|-125');
    history.undo();
    expect(beatmap.controlPoints.rows).toEqual(rows);
    expect(state.marked).toEqual(new Set(['r|0', 'g|250']));
    expect(state.pending).toBe('r|0');
    history.redo();
    expect(beatmap.controlPoints.rows).toEqual(moved);
    expect(state.marked).toEqual(new Set(['r|-125', 'g|125']));
    expect(state.pending).toBe('r|-125');
  });

  it('clamps whole-map shift by minObjectTime and green lines while still letting reds go negative', () => {
    const allRows = [red, row(125)];
    expect(resolveTimingLineDragDelta({
      anchorRow: red, movingRows: allRows, allRows, redLines: [red],
      pointerDeltaMs: -490, divisor: 4, lastValidDelta: 0, minObjectTime: 500,
    })).toEqual({ delta: -125, blocked: false });
    expect(resolveTimingLineDragDelta({
      anchorRow: red, movingRows: [red, row(500)], allRows: [red, row(500)], redLines: [red],
      pointerDeltaMs: -490, divisor: 4, lastValidDelta: 0, minObjectTime: 250,
    })).toEqual({ delta: -250, blocked: false });
    expect(resolveTimingLineDragDelta({
      anchorRow: red, movingRows: [red], allRows: [red], redLines: [red],
      pointerDeltaMs: -240, divisor: 4, lastValidDelta: 0, minObjectTime: 100,
    })).toEqual({ delta: -100, blocked: false });
    expect(resolveTimingLineDragDelta({
      anchorRow: red, movingRows: [red], allRows: [red], redLines: [red],
      pointerDeltaMs: -110, divisor: 4, lastValidDelta: 0, minObjectTime: undefined,
    })).toEqual({ delta: -125, blocked: false });
  });

  it.each([125, 1])('requires geometry permission for an undoable %i ms whole-map shift', delta => {
    const data = createEmptyBeatmapData();
    const rows = [row(0, true), row(250)];
    const circle = createCircle({ x: 100, y: 100, time: 500 });
    const spinner = createSpinner({ time: 1000, endTime: 2000 });
    data.hitObjects = [circle, spinner];
    const beatmap = new EditorBeatmap(data);
    beatmap.controlPoints.replaceAll(rows);
    const history = new EditorHistory(beatmap);
    history.setObjectEditingEnabled(false);
    history.execute(new MoveObjectTimesCommand(beatmap, [{ id: circle.id, time: 501 }]));
    expect(circle.time).toBe(500);
    expect(history.canUndo).toBe(false);
    const expectShift = (offset: number) => {
      expect(beatmap.controlPoints.rows.map(r => r.time)).toEqual([offset, 250 + offset]);
      expect([circle.time, spinner.time, spinner.endTime]).toEqual([500 + offset, 1000 + offset, 2000 + offset]);
    };
    const move = timingMoveHandler(beatmap, history);
    move(buildGreenLineMoves(rows, delta), { shiftObjectsDelta: delta });
    expectShift(0);
    expect(history.canUndo).toBe(false);
    history.setObjectEditingEnabled(true);
    move(buildGreenLineMoves(rows, delta), { shiftObjectsDelta: delta });
    expectShift(delta);
    history.undo();
    expectShift(0);
    expect(history.canUndo).toBe(false);
    history.redo();
    expectShift(delta);
  });

  it('previews the committed slider duration and all event times across an SV change', () => {
    const data = createEmptyBeatmapData();
    data.difficulty.sliderMultiplier = 1;
    data.timingPoints = [row(0, true), { ...row(500), beatLength: -50 }];
    data.hitObjects = [createSlider({ x: 100, y: 100, time: 499, pixelLength: 200, spanCount: 2,
      curvePoints: [{ x: 100, y: 100, type: 'L' }, { x: 300, y: 100 }] })];
    const beatmap = new EditorBeatmap(data);
    const derived = new EditorDerivedState(beatmap);
    const base = derived.objects[0];
    const delta = 12;
    const preview = applyGeometryPreview(derived, {
      objects: previewObjectTimes(data.hitObjects, delta), timeShiftDelta: delta,
    });
    expect(preview[0].endTime).toBe(base.endTime + delta);
    expect(preview[0].spanDuration).toBe(base.spanDuration);
    expect(preview[0].events).toEqual(base.events!.map(ev => ({
      ...ev, time: ev.time + delta, spanStartTime: ev.spanStartTime + delta,
    })));
    const move = timingMoveHandler(beatmap, new EditorHistory(beatmap));
    move(buildGreenLineMoves(beatmap.controlPoints.rows, delta), { shiftObjectsDelta: delta });
    expect(preview).toEqual(derived.objects);
    derived.dispose();
  });
});

it('commits one undoable group with overlapping old keys and rejects live or history read-only edits', () => {
  const beatmap = new EditorBeatmap(createEmptyBeatmapData());
  beatmap.controlPoints.replaceAll([red, a, b]);
  const history = new EditorHistory(beatmap);
  const liveReadOnlyRef = { current: true };
  const closeTimingPopover = vi.fn(), info = vi.fn();
  let state: TimingMarks = marks;
  let volumeTxnOpen = false;
  const endVolumeDragsRef = { current: vi.fn(() => { if (volumeTxnOpen) { volumeTxnOpen = false; history.end(); } }) };
  const move = timingMoveHandler(beatmap, history, {
    liveReadOnlyRef, closeTimingPopover, endVolumeDragsRef, toast: { info }, liveReadOnlyMessage: () => '只读',
    setTimingMarks: (update: (prev: TimingMarks) => TimingMarks) => { state = update(state); },
  });
  const moves = buildGreenLineMoves([a, b], 250);
  move(moves);
  expect(info).toHaveBeenCalledWith('只读');
  liveReadOnlyRef.current = false;
  history.setReadOnly(true);
  move(moves);
  history.setReadOnly(false);
  move([]);
  expect(history.canUndo).toBe(false);
  expect(closeTimingPopover).not.toHaveBeenCalled();
  move(moves);
  expect(endVolumeDragsRef.current).toHaveBeenCalledOnce();
  expect(closeTimingPopover).toHaveBeenCalledOnce();
  expect(beatmap.controlPoints.rows).toEqual([red, { ...a, time: 500 }, { ...b, time: 750 }]);
  expect(state.pending).toBe(timingMarkerKey(row(500)));
  expect(state.marked).toEqual(new Set([red, row(500), row(750)].map(timingMarkerKey)));
  history.undo();
  expect(beatmap.controlPoints.rows).toEqual([red, a, b]);
  expect(state.pending).toBe(timingMarkerKey(a));
  expect(state.marked).toEqual(marks.marked);
  expect(history.canUndo).toBe(false);
  history.redo();
  expect(beatmap.controlPoints.rows).toEqual([red, { ...a, time: 500 }, { ...b, time: 750 }]);
  expect(state.pending).toBe(timingMarkerKey(row(500)));
  expect(state.marked).toEqual(new Set([red, row(500), row(750)].map(timingMarkerKey)));

  // 同刻两条绿线移动后撤销，必须保持原有前后顺序与生效音量
  const low = { ...row(250), volume: 20 };
  const high = { ...row(250), volume: 80 };
  beatmap.controlPoints.replaceAll([red, low, high]);
  history.clear();
  expect(beatmap.controlPoints.samplePointAt(260).volume).toBe(80);
  move(buildGreenLineMoves([low], 125));
  expect(beatmap.controlPoints.samplePointAt(260).volume).toBe(80);
  history.undo();
  expect(beatmap.controlPoints.rows).toEqual([red, low, high]);
  expect(beatmap.controlPoints.samplePointAt(260).volume).toBe(80);

  // 进行中的音量事务必须与绿线移动分离成独立撤销步
  beatmap.controlPoints.replaceAll([red, a, b]);
  history.clear();
  volumeTxnOpen = true;
  history.begin('修改绿线音量');
  history.execute({ label: 'volume', do() {}, undo() {} });
  move(buildGreenLineMoves([a], 125));
  expect(history.undoLabel).toBe('移动绿线');
  history.undo();
  expect(beatmap.controlPoints.rows).toEqual([red, a, b]);
  expect(history.undoLabel).toBe('修改绿线音量');
});

const { JSDOM } = createRequire(new URL('../../../web/package.json', import.meta.url))('jsdom');
let cleanup: (() => void) | undefined;
afterEach(() => { cleanup?.(); vi.unstubAllGlobals(); });

function mount(
  timingMarks: TimingMarks = { marked: new Set([a, b].map(timingMarkerKey)), pending: marks.pending },
  rows = [red, a, b, row(750)],
  hitObjects: HitObject[] = [createCircle({ x: 100, y: 100, time: 500 }), createSpinner({ time: 1000, endTime: 2000 })],
  start = 0,
) {
  const dom = new JSDOM('', { pretendToBeVisual: true });
  const win = dom.window;
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const host = document.createElement('div');
  Object.defineProperties(host, { clientWidth: { value: 1000 }, clientHeight: { value: 160 } });
  const preview = vi.fn();
  const beatmap = new EditorBeatmap({ ...createEmptyBeatmapData(), timingPoints: rows, hitObjects });
  const derived = { revision: 1, objects: [], maxDuration: 0, beatmap };
  const click = vi.fn(), move = vi.fn(), canDrag = vi.fn(() => true), blocked = vi.fn(() => false);
  const isObjectEditing = vi.fn(() => true);
  const viewport = { setWidth: vi.fn(), followTime: vi.fn(), viewWidth: 1000, visibleStart: start, visibleEnd: start + 1000,
    pxPerMs: 1, xToTime: (x: number) => x + start, timeToX: (time: number) => time - start };
  const timeline = new TimelineCanvas(host, {
    derived, viewport, clock: { currentTime: 500 }, selection: { revision: 1 },
    getTimingMarks: () => timingMarks, onTimingClick: click, canDragGreenTiming: canDrag,
    onGreenTimingMove: move, onGeometryPreview: preview, isInputBlocked: blocked, isObjectEditing,
  } as unknown as TimelineCanvasOptions);
  cleanup = () => { timeline.dispose(); win.close(); };
  const canvas = host.querySelector('canvas')!;
  canvas.setPointerCapture = vi.fn();
  canvas.releasePointerCapture = vi.fn();
  const fillText = vi.fn(), fillRect = vi.fn();
  const moveTo = vi.fn();
  const context = new Proxy({ fillText, fillRect, moveTo, measureText: () => ({ width: 54 }),
    createLinearGradient: () => ({ addColorStop: vi.fn() }) }, {
    get: (target, key) => Reflect.get(target, key) ?? (() => {}),
  });
  Object.defineProperty(canvas, 'getContext', { value: () => context });
  const frame = () => timeline['frame']();
  frame();
  const pointer = (type: string, x = 250, init: PointerEventInit = {}) =>
    canvas.dispatchEvent(new win.PointerEvent(type, { clientX: x, clientY: 15, pointerId: 1, button: 0, ...init }));
  const dragLabel = () => {
    fillText.mockClear();
    frame();
    return fillText.mock.calls.find(([, , y]) => y === LAYOUT.controlRowHeight + 14)?.[0];
  };
  return { pointer, frame, timeline, canvas, derived, click, move, canDrag, blocked, fillText, fillRect, moveTo, win, rows,
    preview, dragLabel, isObjectEditing };
}

describe('TimelineCanvas green timing interaction', () => {
  it.each([
    { modifier: 'grid', delta: 88 }, { modifier: 'ctrlKey', delta: 111 }, { modifier: 'metaKey', delta: 111 },
  ])('previews and commits the middle segment with geometry permission and $modifier', ({ modifier, delta }) => {
    const { rows, objects } = segmentMap();
    const { pointer, preview, move, derived, canvas } = mount(undefined, rows, objects, 1800);
    const { beatmap } = derived;
    const history = new EditorHistory(beatmap);
    history.setObjectEditingEnabled(false);
    const commit = timingMoveHandler(beatmap, history);
    commit(buildGreenLineMoves(rows.slice(3, 6), delta), {
      shiftObjectsDelta: delta, shiftObjectIds: [objects[2].id, objects[3].id],
    });
    expect(history.canUndo).toBe(false);
    expect(objects[2].time).toBe(2000);
    expect(beatmap.controlPoints.rows[3].time).toBe(2000);
    history.setObjectEditingEnabled(true);
    move.mockImplementation(commit);
    const keys = { shiftKey: true, ctrlKey: modifier === 'ctrlKey', metaKey: modifier === 'metaKey', clientY: 7 };
    const check = (offset: number) => {
      expect(beatmap.controlPoints.rows.map(r => r.time)).toEqual(
        [-100, 0, 250, 2000 + offset, 2000 + offset, 2500 + offset, 4000, 4000, 4200]);
      expect(beatmap.controlPoints.rows.filter(r => r.uninherited).map(r => r.beatLength)).toEqual([500, 60000 / 170, 400]);
      expect(objects.map(o => o.time)).toEqual([-20, 500, 2000 + offset, 3000 + offset, 4000, 4500]);
      expect(objects[3]).toMatchObject({ endTime: 4100 + offset });
    };
    pointer('pointerdown', 201, keys);
    pointer('pointermove', 312, keys);
    expect(preview).toHaveBeenCalledExactlyOnceWith({ timeShiftDelta: delta, objects: [
      expect.objectContaining({ id: objects[2].id, time: 2000 + delta }),
      expect.objectContaining({ id: objects[3].id, time: 3000 + delta, endTime: 4100 + delta }),
    ] });
    check(0);
    beatmap.replaceTimingPoints(rows.map(r => ({ ...r })));
    expect(canvas.releasePointerCapture).not.toHaveBeenCalled();
    pointer('pointerup', 312, keys);
    expect(move).toHaveBeenCalledExactlyOnceWith(buildGreenLineMoves(rows.slice(3, 6), delta),
      { shiftObjectsDelta: delta, shiftObjectIds: [objects[2].id, objects[3].id] });
    expect(preview).toHaveBeenLastCalledWith(null);
    expect(history.undoLabel).toBe('平移红线区间');
    check(delta);
    history.undo();
    check(0);
    expect(history.canUndo).toBe(false);
    history.redo();
    check(delta);
  });

  it.each(['static green occupies the preview', 'object leaves the segment'])(
    'cancels a middle segment shift when a remote %s', change => {
      const green = row(1000);
      const rows = [row(0, true), green, row(2000, true), row(2000), row(4000, true)];
      const object = createCircle({ x: 100, y: 100, time: 2500 });
      const { pointer, derived, preview, canvas, move } = mount(undefined, rows, [object], 1400);
      const keys = { shiftKey: true, ctrlKey: true, clientY: 7 };
      pointer('pointerdown', 601, keys);
      pointer('pointermove', 101, keys);
      expect(preview).toHaveBeenLastCalledWith({
        timeShiftDelta: -500, objects: [expect.objectContaining({ id: object.id, time: 2000 })],
      });

      if (change === 'static green occupies the preview') {
        derived.beatmap.updateTimingPoint(green, { ...green, time: 1500 });
      } else {
        derived.beatmap.setObjectTimes([{ id: object.id, time: 1300 }]);
      }
      expect.soft(canvas.releasePointerCapture).toHaveBeenCalledWith(1);
      expect.soft(preview).toHaveBeenLastCalledWith(null);
      pointer('pointerup', 101, keys);
      expect(move).not.toHaveBeenCalled();
    });

  it('previews the last segment through zero and stops 1 ms past the previous red', () => {
    const { rows, objects } = segmentMap();
    const { pointer, preview, move } = mount(undefined, rows, objects, 3800);
    const keys = { shiftKey: true, ctrlKey: true, clientY: 7 };
    pointer('pointerdown', 201, keys);
    for (const [x, delta] of [[5201, 5000], [201, 0], [-3000, -1999]]) {
      pointer('pointermove', x, keys);
      expect(preview).toHaveBeenLastCalledWith({
        timeShiftDelta: delta, objects: previewObjectTimes(objects.slice(4), delta),
      });
    }
    pointer('pointerup', -3000, keys);
    expect(move).toHaveBeenCalledExactlyOnceWith(buildGreenLineMoves(rows.slice(6), -1999),
      { shiftObjectsDelta: -1999, shiftObjectIds: objects.slice(4).map(o => o.id) });
  });

  it.each(['disabled', 'disabled during drag'])('blocks object preview and shift commit when editing is %s', mode => {
    const { pointer, move, preview, isObjectEditing } = mount();
    const keys = { shiftKey: true };
    isObjectEditing.mockReturnValue(mode !== 'disabled');
    pointer('pointerdown', 1, keys);
    pointer('pointermove', 112, keys);
    if (mode === 'disabled') expect(preview.mock.calls.some(([value]) => value != null)).toBe(false);
    else expect(preview).toHaveBeenCalledWith(expect.objectContaining({ timeShiftDelta: 125 }));
    isObjectEditing.mockReturnValue(false);
    pointer('pointerup', 112, keys);
    expect(move).not.toHaveBeenCalled();
    expect(preview.mock.calls.at(-1)?.[0] ?? null).toBeNull();
  });

  it('passes an explicit empty selection without previewing or moving other objects', () => {
    const rows = [row(0, true), row(100), row(300, true)];
    const { pointer, derived, move, preview, isObjectEditing } = mount(undefined, rows);
    isObjectEditing.mockReturnValue(false);
    const history = new EditorHistory(derived.beatmap);
    history.setObjectEditingEnabled(false);
    move.mockImplementation(timingMoveHandler(derived.beatmap, history));
    const keys = { shiftKey: true };
    pointer('pointerdown', 1, keys);
    pointer('pointermove', 112, keys);
    expect(preview).not.toHaveBeenCalled();
    pointer('pointerup', 112, keys);
    expect(move).toHaveBeenCalledExactlyOnceWith(buildGreenLineMoves(rows.slice(0, 2), 125),
      { shiftObjectsDelta: 125, shiftObjectIds: [] });
    expect(derived.beatmap.controlPoints.rows.map(r => r.time)).toEqual([125, 225, 300]);
    expect(derived.beatmap.data.hitObjects.map(o => o.time)).toEqual([500, 1000]);
  });

  it('selects the second of two stacked reds by row and keeps the first fixed', () => {
    const left = row(250, true), right = { ...row(250, true), beatLength: 400 };
    const { pointer, move, derived } = mount(undefined, [red, left, right, row(750, true)]);
    const keys = { shiftKey: true, ctrlKey: true, clientY: 24 };
    pointer('pointerdown', 251, keys);
    pointer('pointermove', 270, keys);
    pointer('pointerup', 252, keys);
    expect(move).toHaveBeenCalledExactlyOnceWith(buildGreenLineMoves([right], 1),
      { shiftObjectsDelta: 1, shiftObjectIds: [derived.beatmap.data.hitObjects[0].id] });
  });

  it('cancels a shift if a neighboring red moves without a row count change', () => {
    const next = row(750, true);
    const { pointer, derived, canvas, move } = mount(undefined, [red, a, next]);
    const keys = { shiftKey: true };
    pointer('pointerdown', 1, keys);
    pointer('pointermove', 112, keys);
    derived.beatmap.updateTimingPoint(next, { ...next, time: 400 });
    expect(canvas.releasePointerCapture).toHaveBeenCalledWith(1);
    pointer('pointerup', 112, keys);
    expect(move).not.toHaveBeenCalled();
  });

  it('clamps the first segment by its latest object and excludes the next red and later spinner', () => {
    const rows = [red, a, row(750, true)];
    const { pointer, derived, move, preview } = mount(undefined, rows);
    const keys = { shiftKey: true, ctrlKey: true };
    pointer('pointerdown', 1, keys);
    pointer('pointermove', 901, keys);
    expect(preview).toHaveBeenLastCalledWith({ timeShiftDelta: 249, objects: [expect.objectContaining({ time: 749 })] });
    pointer('pointerup', 901, keys);
    expect(move).toHaveBeenCalledExactlyOnceWith(buildGreenLineMoves([red, a], 249),
      { shiftObjectsDelta: 249, shiftObjectIds: [derived.beatmap.data.hitObjects[0].id] });
  });

  it.each(['add', 'remove'])('cancels a whole-map drag immediately on a remote timing point %s', action => {
    const { pointer, derived, preview, canvas, move } = mount();
    const keys = { shiftKey: true, ctrlKey: action === 'add' };
    pointer('pointerdown', 1, keys);
    pointer('pointermove', 112, keys);
    expect(preview).toHaveBeenCalledOnce();
    if (action === 'add') derived.beatmap.addTimingPoint(row(800));
    else derived.beatmap.removeTimingPoint(derived.beatmap.controlPoints.rows[1]);
    expect(canvas.releasePointerCapture).toHaveBeenCalledWith(1);
    expect(preview).toHaveBeenLastCalledWith(null);
    pointer('pointerup', 112, keys);
    expect(move).not.toHaveBeenCalled();
  });

  it('defers clicks until release and ignores a foreign pointer', () => {
    const { pointer, click, move, canvas } = mount();
    pointer('pointermove');
    expect(canvas.title).toContain('左右拖动');
    pointer('pointerdown');
    expect(canvas.setPointerCapture).toHaveBeenCalledWith(1);
    pointer('pointermove', 252);
    pointer('pointermove', 375, { pointerId: 2 });
    pointer('pointerup', 375, { pointerId: 2 });
    expect(click).not.toHaveBeenCalled();
    pointer('pointerup', 252);
    expect(click).toHaveBeenCalledWith({ row: a, anchor: expect.objectContaining({ x: 250 }) });
    expect(move).not.toHaveBeenCalled();
  });

  it('ignores pure vertical movement and treats release as a click', () => {
    const { pointer, click, move } = mount();
    pointer('pointerdown', 250);
    pointer('pointermove', 250, { clientY: 25 });
    pointer('pointerup', 250, { clientY: 25 });
    expect(move).not.toHaveBeenCalled();
    expect(click).toHaveBeenCalledWith({ row: a, anchor: expect.objectContaining({ x: 250 }) });
  });

  it('previews the group, full stems and remapped pink marks, then commits the last legal position once', () => {
    const { pointer, click, move, frame, fillText, fillRect, rows } = mount();
    pointer('pointerdown');
    pointer('pointermove', 366);
    expect(click).toHaveBeenCalledExactlyOnceWith(null);
    fillRect.mockClear();
    frame();
    expect(fillText.mock.calls.some(([s, , y]) => s.includes('00:00.375 (+1)') && y > LAYOUT.controlRowHeight)).toBe(true);
    for (const x of [375, 625]) {
      expect(fillRect.mock.calls.some(([left, top, w, h]) => left === x - 1 && w === 2 && top + h === 160)).toBe(true);
      const { pegW, pegH } = LAYOUT.timingMark;
      expect(fillRect).toHaveBeenCalledWith(x - pegW / 2, 160 - pegH, pegW, pegH);
    }
    pointer('pointermove', 500);
    frame();
    expect(fillText.mock.calls.some(([s]) => s.includes('已有绿线'))).toBe(true);
    expect(rows.map(r => r.time)).toEqual([0, 250, 500, 750]);
    expect(move).not.toHaveBeenCalled();
    pointer('pointerup', 500);
    pointer('lostpointercapture', 500);
    expect(move).toHaveBeenCalledExactlyOnceWith(buildGreenLineMoves([a, b], 125));
    expect(click).toHaveBeenCalledOnce();
  });

  it('uses the release position, including zero delta, without reopening the popover', () => {
    const { pointer, click, move } = mount();
    pointer('pointerdown');
    pointer('pointermove', 375);
    pointer('pointerup', 250);
    expect(move).not.toHaveBeenCalled();
    expect(click).toHaveBeenCalledExactlyOnceWith(null);
    pointer('pointerdown');
    pointer('pointermove', 375);
    pointer('pointerup', 625);
    expect(move).toHaveBeenCalledExactlyOnceWith(buildGreenLineMoves([a, b], 375));
  });

  it.each(['Escape', 'blur', 'pointercancel', 'lostpointercapture', 'revision', 'readonly', 'blocked', 'dispose'])(
    'cancels without committing on %s', reason => {
      const { pointer, move, timeline, canvas, frame, win, derived, canDrag, blocked } = mount();
      pointer('pointerdown');
      pointer('pointermove', 375);
      if (reason === 'Escape') win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' }));
      else if (reason === 'blur') win.dispatchEvent(new win.Event('blur'));
      else if (reason === 'revision') { derived.revision++; frame(); }
      else if (reason === 'readonly') { canDrag.mockReturnValue(false); pointer('pointermove', 375); }
      else if (reason === 'blocked') { blocked.mockReturnValue(true); pointer('pointerup', 375); }
      else if (reason === 'dispose') timeline.dispose();
      else pointer(reason, 375);
      expect(canvas.releasePointerCapture).toHaveBeenCalledWith(1);
      pointer('pointerup', 375);
      expect(move).not.toHaveBeenCalled();
    },
  );

  it.each([
    { modifier: 'ctrlKey', delta: 1, label: '00:00.001 (+1ms) (+3)' },
    { modifier: 'metaKey', delta: -1, label: '-00:00.001 (-1ms) (+3)' },
  ])('previews and commits the entire map at 1 ms with Shift and $modifier', ({ modifier, delta, label }) => {
    const { pointer, rows, preview, move, dragLabel } = mount();
    const keys = { shiftKey: true, [modifier]: true };
    pointer('pointerdown', 1, keys);
    pointer('pointermove', 1 + delta * 10, keys); // Cross the drag threshold before fine adjustment.
    pointer('pointermove', 1 + delta, keys);
    expect(dragLabel()).toBe(label);
    expect(preview).toHaveBeenLastCalledWith({ timeShiftDelta: delta, objects: [
      expect.objectContaining({ time: 500 + delta }),
      expect.objectContaining({ time: 1000 + delta, endTime: 2000 + delta }),
    ] });
    expect(move).not.toHaveBeenCalled();
    pointer('pointerup', 1 + delta, keys);
    expect(move).toHaveBeenCalledExactlyOnceWith(buildGreenLineMoves(rows, delta), { shiftObjectsDelta: delta });
    expect(preview).toHaveBeenLastCalledWith(null);
  });

  it.each([['Control', 'ctrlKey'], ['Meta', 'metaKey']])('switches the stationary preview with %s and pointer events', (key, modifier) => {
    const { pointer, win, preview, dragLabel, move, rows } = mount();
    const shift = { shiftKey: true };
    const fine = { ...shift, [modifier]: true };
    pointer('pointerdown', 1, shift);
    pointer('pointermove', 112, shift);
    expect(dragLabel()).toBe('00:00.125 (+3)');
    win.dispatchEvent(new win.KeyboardEvent('keydown', { key, ...fine }));
    expect(dragLabel()).toBe('00:00.111 (+111ms) (+3)');
    expect(preview).toHaveBeenLastCalledWith({ timeShiftDelta: 111, objects: [expect.objectContaining({ time: 611 }), expect.anything()] });
    win.dispatchEvent(new win.KeyboardEvent('keydown', { key, ...fine, repeat: true }));
    expect(preview).toHaveBeenCalledTimes(2);
    win.dispatchEvent(new win.KeyboardEvent('keyup', { key, ...shift }));
    expect(dragLabel()).toBe('00:00.125 (+3)');
    expect(preview).toHaveBeenLastCalledWith({ timeShiftDelta: 125, objects: [expect.objectContaining({ time: 625 }), expect.anything()] });
    pointer('pointermove', 112, fine);
    expect(dragLabel()).toBe('00:00.111 (+111ms) (+3)');
    pointer('pointermove', 112, shift);
    expect(dragLabel()).toBe('00:00.125 (+3)');
    pointer('pointerup', 112, fine);
    expect(move).toHaveBeenCalledExactlyOnceWith(buildGreenLineMoves(rows, 111), { shiftObjectsDelta: 111 });
  });

  it('redraws the fine suffix when only the pointer modifier changes at an exact grid tick', () => {
    const { pointer, dragLabel, preview } = mount();
    const shift = { shiftKey: true };
    pointer('pointerdown', 1, shift);
    pointer('pointermove', 126, shift);
    expect(dragLabel()).toBe('00:00.125 (+3)');
    pointer('pointermove', 126, { ...shift, ctrlKey: true });
    expect(dragLabel()).toBe('00:00.125 (+125ms) (+3)');
    pointer('pointermove', 126, shift);
    expect(dragLabel()).toBe('00:00.125 (+3)');
    expect(preview).toHaveBeenCalledOnce();
  });

  it('cancels instead of sending another object preview when editing becomes read-only before keydown', () => {
    const { pointer, win, canDrag, preview, move } = mount();
    pointer('pointerdown', 1, { shiftKey: true });
    pointer('pointermove', 112, { shiftKey: true });
    canDrag.mockReturnValue(false);
    win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Control', ctrlKey: true }));
    expect(preview).toHaveBeenLastCalledWith(null);
    canDrag.mockReturnValue(true);
    pointer('pointerup', 112);
    expect(move).not.toHaveBeenCalled();
  });

  it('shows +0ms after clamping and cancels the fine preview on Escape', () => {
    const { pointer, win, derived, dragLabel, preview, move } = mount();
    derived.beatmap.data.hitObjects[0].time = 0;
    const fine = { shiftKey: true, metaKey: true };
    pointer('pointerdown', 1, fine);
    pointer('pointermove', -10, fine);
    expect(dragLabel()).toBe('00:00.000 (+0ms) (+3)');
    pointer('pointermove', 12, fine);
    win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', ...fine }));
    expect(preview).toHaveBeenLastCalledWith(null);
    pointer('pointerup', 12, fine);
    expect(move).not.toHaveBeenCalled();
  });

  it('returns to the grid if Control is released only on pointerup', () => {
    const { pointer, move, rows, dragLabel } = mount();
    const fine = { shiftKey: true, ctrlKey: true };
    pointer('pointerdown', 1, fine);
    pointer('pointermove', 112, fine);
    expect(dragLabel()).toBe('00:00.111 (+111ms) (+3)');
    pointer('pointerup', 112, { shiftKey: true });
    expect(move).toHaveBeenCalledExactlyOnceWith(buildGreenLineMoves(rows, 125), { shiftObjectsDelta: 125 });
  });

  it.each([{ x: 1, moving: [red] }, { x: 250, moving: [a, b] }])('keeps Ctrl alone on the grid at x=$x', ({ x, moving }) => {
    const { pointer, move, preview, dragLabel } = mount();
    const keys = { ctrlKey: true, shiftKey: false };
    pointer('pointerdown', x, keys);
    pointer('pointermove', x + 111, keys);
    expect(dragLabel()).not.toContain('ms');
    pointer('pointerup', x + 111, keys);
    expect(move).toHaveBeenCalledExactlyOnceWith(buildGreenLineMoves(moving, 125));
    expect(preview).not.toHaveBeenCalled();
  });

  it('never draws a pending peg for a stale red mark', () => {
    const { fillRect } = mount({ ...marks, pending: timingMarkerKey(red) });
    const { pendingW, pendingH, pegW, pegH } = LAYOUT.timingMark;
    expect(fillRect).toHaveBeenCalledWith(a.time - pegW / 2, 160 - pegH, pegW, pegH);
    expect(fillRect).not.toHaveBeenCalledWith(red.time - pendingW / 2, 160 - pendingH, pendingW, pendingH);
  });

  it('previews the shifted bar line and commits only the red despite a stale mark', () => {
    const { pointer, frame, moveTo, move, click, rows } = mount(marks);
    pointer('pointerdown', 1);
    expect(click).not.toHaveBeenCalled();
    pointer('pointermove', 112);
    moveTo.mockClear();
    frame();
    expect(moveTo).toHaveBeenCalledWith(125, LAYOUT.controlRowHeight);
    expect(rows.map(r => r.time)).toEqual([0, 250, 500, 750]);
    pointer('pointerup', 112);
    expect(move).toHaveBeenCalledExactlyOnceWith(buildGreenLineMoves([red], 125));
  });

  it('defers editable red clicks and previews negative time before release', () => {
    const { pointer, click, frame, fillText, move } = mount();
    pointer('pointerdown', 1);
    expect(click).not.toHaveBeenCalled();
    pointer('pointerup', 1);
    expect(click.mock.calls[0][0].row).toBe(red);
    pointer('pointerdown', 1);
    pointer('pointermove', -110);
    frame();
    expect(fillText.mock.calls.some(([s]) => s.includes('-00:00.125'))).toBe(true);
    pointer('pointerup', -110);
    expect(move).toHaveBeenCalledExactlyOnceWith(buildGreenLineMoves([red], -125));
  });

  it('keeps immediate click behavior for read-only reds and greens', () => {
    const { pointer, click, move, canDrag, canvas } = mount();
    canDrag.mockReturnValue(false);
    pointer('pointerdown', 1);
    expect(click.mock.calls[0][0].row).toBe(red);
    pointer('pointerdown');
    expect(click.mock.calls[1][0].row).toBe(a);
    pointer('pointermove', 375);
    pointer('pointerup', 375);
    expect(canvas.setPointerCapture).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
  });
});

it('documents the same single-red and multi-red scope for grid and 1ms drags', () => {
  const items = EDITOR_HELP.find(section => section.id === 'timing')?.items ?? [];
  const shifts = items.filter(item => item.term?.includes('Shift') && item.term.includes('红线'));
  expect(shifts).toHaveLength(2);
  for (const { desc } of shifts) {
    expect(desc).toMatch(/一条红线.*整张谱面/);
    expect(desc).toMatch(/多条红线.*区间/);
    expect(desc).toContain('物件编辑');
  }
});
