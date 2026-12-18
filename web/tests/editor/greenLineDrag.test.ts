import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { MoveGreenTimingCommand } from '@/editor/history/commands';
import { applyOpsAsTransaction } from '@/editor/hitsound/soundEditOps';
import { remapTimingMarks, type TimingMarks } from '@/editor/timeline/timingMarks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TimingPointRow } from '@/editor/beatmap/types';
import {
  buildGreenLineMoves, collectDraggableGreenLines, GREEN_LINE_COLLISION_MS, resolveGreenLineDragDelta,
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

it('commits one undoable group with overlapping old keys and rejects live or history read-only edits', () => {
  const beatmap = new EditorBeatmap(createEmptyBeatmapData());
  beatmap.controlPoints.replaceAll([red, a, b]);
  const history = new EditorHistory(beatmap);
  const liveReadOnlyRef = { current: true };
  const closeTimingPopover = vi.fn(), info = vi.fn();
  let state: TimingMarks = marks;
  let volumeTxnOpen = false;
  const endVolumeDragsRef = { current: vi.fn(() => { if (volumeTxnOpen) { volumeTxnOpen = false; history.end(); } }) };
  const scope = {
    liveReadOnlyRef, history, closeTimingPopover, endVolumeDragsRef, toast: { info }, liveReadOnlyMessage: () => '只读',
    applyOpsAsTransaction, MoveGreenTimingCommand, timingMarkerKey, remapTimingMarks,
    setTimingMarks: (update: (prev: TimingMarks) => TimingMarks) => { state = update(state); },
  };
  const source = readFileSync(new URL('../../src/editor/EditorView.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('moveGreenTimingRef.current = ');
  const handler = source.slice(start, source.indexOf('\n    };', start) + 7);
  const { outputText } = ts.transpileModule(handler, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const move = new Function(...Object.keys(scope), 'const moveGreenTimingRef = {}; ' + outputText +
    'return moveGreenTimingRef.current;')(...Object.values(scope));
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
  expect(beatmap.controlPoints.rows).toEqual([red, row(500), row(750)]);
  expect(state.pending).toBe(timingMarkerKey(row(500)));
  expect(state.marked).toEqual(new Set([red, row(500), row(750)].map(timingMarkerKey)));
  history.undo();
  expect(beatmap.controlPoints.rows).toEqual([red, a, b]);
  expect(state.pending).toBe(timingMarkerKey(a));
  expect(state.marked).toEqual(marks.marked);
  expect(history.canUndo).toBe(false);
  history.redo();
  expect(beatmap.controlPoints.rows).toEqual([red, row(500), row(750)]);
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

function mount() {
  const dom = new JSDOM('', { pretendToBeVisual: true });
  const win = dom.window;
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const host = document.createElement('div');
  Object.defineProperties(host, { clientWidth: { value: 1000 }, clientHeight: { value: 160 } });
  const rows = [red, a, b, row(750)];
  const derived = { revision: 1, objects: [], maxDuration: 0,
    beatmap: { controlPoints: { rows }, data: { events: { breaks: [] }, difficulty: { sliderMultiplier: 1.4 } } } };
  const click = vi.fn(), move = vi.fn(), canDrag = vi.fn(() => true), blocked = vi.fn(() => false);
  const viewport = { setWidth: vi.fn(), followTime: vi.fn(), viewWidth: 1000, visibleStart: 0, visibleEnd: 1000,
    pxPerMs: 1, xToTime: (x: number) => x, timeToX: (time: number) => time };
  const timeline = new TimelineCanvas(host, {
    derived, viewport, clock: { currentTime: 500 }, selection: { revision: 1 },
    getTimingMarks: () => marks, onTimingClick: click, canDragGreenTiming: canDrag,
    onGreenTimingMove: move, isInputBlocked: blocked,
  } as unknown as TimelineCanvasOptions);
  cleanup = () => { timeline.dispose(); win.close(); };
  const canvas = host.querySelector('canvas')!;
  canvas.setPointerCapture = vi.fn();
  canvas.releasePointerCapture = vi.fn();
  const fillText = vi.fn(), fillRect = vi.fn();
  const context = new Proxy({ fillText, fillRect, measureText: () => ({ width: 54 }),
    createLinearGradient: () => ({ addColorStop: vi.fn() }) }, {
    get: (target, key) => Reflect.get(target, key) ?? (() => {}),
  });
  Object.defineProperty(canvas, 'getContext', { value: () => context });
  const frame = () => timeline['frame']();
  frame();
  const pointer = (type: string, x = 250, pointerId = 1, y = 15) =>
    canvas.dispatchEvent(new win.PointerEvent(type, { clientX: x, clientY: y, pointerId, button: 0 }));
  return { pointer, frame, timeline, canvas, derived, click, move, canDrag, blocked, fillText, fillRect, win, rows };
}

describe('TimelineCanvas green timing interaction', () => {
  it('defers clicks until release and ignores a foreign pointer', () => {
    const { pointer, click, move, canvas } = mount();
    pointer('pointermove');
    expect(canvas.title).toContain('左右拖动');
    pointer('pointerdown');
    expect(canvas.setPointerCapture).toHaveBeenCalledWith(1);
    pointer('pointermove', 252);
    pointer('pointermove', 375, 2);
    pointer('pointerup', 375, 2);
    expect(click).not.toHaveBeenCalled();
    pointer('pointerup', 252);
    expect(click).toHaveBeenCalledWith({ row: a, anchor: expect.objectContaining({ x: 250 }) });
    expect(move).not.toHaveBeenCalled();
  });

  it('ignores pure vertical movement and treats release as a click', () => {
    const { pointer, click, move } = mount();
    pointer('pointerdown', 250, 1, 15);
    pointer('pointermove', 250, 1, 25);
    pointer('pointerup', 250, 1, 25);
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

  it('keeps immediate click behavior for reds and read-only greens', () => {
    const { pointer, click, move, canDrag, canvas } = mount();
    pointer('pointerdown', 1);
    expect(click.mock.calls[0][0].row).toBe(red);
    canDrag.mockReturnValue(false);
    pointer('pointerdown');
    expect(click.mock.calls[1][0].row).toBe(a);
    pointer('pointermove', 375);
    pointer('pointerup', 375);
    expect(canvas.setPointerCapture).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
  });
});
