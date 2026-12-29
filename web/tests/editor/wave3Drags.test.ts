import { createRequire } from 'node:module';
import { afterEach, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorClock } from '@/editor/core/editorClock';
import { EditorSelection } from '@/editor/core/selection';
import { EditorHistory } from '@/editor/history/history';
import { PlacementController } from '@/editor/input/tools';
import { applyRemoteOpToBeatmap } from '@/editor/live/beatmapSync';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { attachPlayfieldInteraction } from '@/editor/playfield/interaction';
import { layoutTimingMarkers } from '@/editor/timeline/timingMarkers';
import { TimelineCanvas, type TimelineCanvasOptions } from '@/editor/timeline/TimelineCanvas';

const { JSDOM } = createRequire(new URL('../../../web/package.json', import.meta.url))('jsdom');
afterEach(() => { window.close(); vi.unstubAllGlobals(); });

function setup(slider = false) {
  const win = new JSDOM('', { pretendToBeVisual: true }).window;
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const data = createEmptyBeatmapData();
  data.difficulty.sliderMultiplier = 1;
  data.timingPoints = [0, 710].map(time => ({ time, beatLength: 500, meter: 4, sampleSet: 'normal' as const,
    sampleIndex: 0, volume: 100, uninherited: true, effects: 0 }));
  const target = slider ? createSlider({ time: 400, x: 100, y: 100, pixelLength: 20,
    curvePoints: [{ x: 100, y: 100, type: 'L' }, { x: 120, y: 100 }] }) : createCircle({ time: 500, x: 100, y: 100 });
  const other = createCircle({ time: 900, x: 300, y: 200 });
  data.hitObjects = [target, other];
  const beatmap = new EditorBeatmap(data);
  const derived = new EditorDerivedState(beatmap);
  const selection = new EditorSelection(beatmap);
  const clock = new EditorClock();
  clock.seek(500);
  const remote = (which: 'target' | 'other' | 'remove') => {
    if (which === 'remove') applyRemoteOpToBeatmap(beatmap, { kind: 'remove-objects', ids: [target.id] });
    else applyRemoteOpToBeatmap(beatmap, { kind: 'patch-objects', patches: [{ id: (which === 'target' ? target : other).id, x: 333 }] });
  };
  const pointer = (canvas: HTMLCanvasElement, type: string, x: number, y: number) =>
    canvas.dispatchEvent(new win.PointerEvent('pointer' + type, { clientX: x, clientY: y, pointerId: 1, button: 0, buttons: type === 'up' ? 0 : 1 }));
  return { beatmap, derived, selection, clock, target, remote, pointer };
}

it.each(['other', 'target', 'remove'] as const)('playfield drag handles remote %s', which => {
  const { beatmap, derived, selection, clock, target, remote, pointer } = setup();
  const history = new EditorHistory(beatmap);
  history.setObjectEditingEnabled(true);
  const placement = new PlacementController({ beatmap, history, getDivisor: () => 4, getPlayheadTime: () => 500,
    getSliderMultiplier: () => 1 });
  placement.setEditMode('objects');
  const canvas = document.createElement('canvas');
  Object.assign(canvas, { getBoundingClientRect: () => ({ left: 0, top: 0, width: 512, height: 384 }), setPointerCapture: vi.fn() });
  const interaction = attachPlayfieldInteraction(canvas, { derived, selection, clock, placement, history });
  pointer(canvas, 'down', 112, 107);
  pointer(canvas, 'move', 160, 107);
  remote(which);
  pointer(canvas, 'up', 160, 107);
  expect(Boolean(history.undoLabel)).toBe(which === 'other');
  if (which === 'target') expect(target.x).toBe(333);
  interaction.dispose();
});

function timeline(slider = false, tailOnly = false) {
  const { beatmap, derived, selection, clock, target, remote, pointer } = setup(slider);
  const host = document.createElement('div');
  const move = vi.fn(), tail = vi.fn(), scrub = vi.fn(), part = vi.fn();
  const view = new TimelineCanvas(host, {
    derived, selection, clock, isObjectEditing: () => true, onObjectTimeMove: tailOnly ? undefined : move,
    onSliderTailAdjust: tail, onUserScrub: scrub, onPartHit: part,
    viewport: { setWidth: vi.fn(), followTime: vi.fn(), viewWidth: 1000, pxPerMs: 1, xToTime: (x: number) => x },
  } as unknown as TimelineCanvasOptions);
  const canvas = host.querySelector('canvas')!;
  Object.defineProperty(canvas, 'clientHeight', { value: 160 });
  const fire = (type: string, x: number, y = 150) => pointer(canvas, type, x, y);
  return { view, canvas, fire, move, tail, scrub, part, remote, target, beatmap, derived, selection, clock };
}

it('uses the same object-over-playhead priority for cursor and press', () => {
  const { view, canvas, fire, scrub } = timeline();
  fire('move', 500);
  expect(canvas.style.cursor).toBe('grab');
  fire('down', 500);
  expect(scrub).not.toHaveBeenCalled();
  fire('up', 500);
  fire('down', 500, 60);
  expect(scrub).toHaveBeenCalledOnce();
  view.dispose();
});

it('grabs a tail over the playhead even without time move and respects the next red line', () => {
  const { view, fire, scrub, tail, target } = timeline(true, true);
  fire('down', 500);
  fire('move', 705);
  fire('up', 705);
  expect(scrub).not.toHaveBeenCalled();
  expect(tail).toHaveBeenCalledWith(target.id, 3);
  view.dispose();
});

it.each([
  { reds: [0, 450], name: 'a later red line' },
  { reds: [450], name: 'the first red line' },
])('moves the whole slider or focuses its tail when it crosses $name', ({ reds }) => {
  const { view, beatmap, target, canvas, fire, part, move, tail } = timeline(true);
  beatmap.replaceTimingPoints(reds.map(time => ({ ...beatmap.controlPoints.rows[0], id: String(time), time })));
  fire('move', 500);
  expect(canvas.style.cursor).toBe('grab');
  fire('down', 500);
  fire('up', 500);
  expect(part).toHaveBeenCalledExactlyOnceWith({ objectId: target.id, part: { kind: 'tail' } }, false);
  expect(move).not.toHaveBeenCalled();
  fire('down', 500);
  expect(view['drag']?.mode).toBe('time');
  fire('move', 675);
  fire('up', 675);
  expect(move).toHaveBeenCalledExactlyOnceWith([{ id: target.id, time: 575 }]);
  expect(tail).not.toHaveBeenCalled();
  view.dispose();
});

it('keeps a crossing single-span tail clickable over the playhead without time movement', () => {
  const { view, canvas, beatmap, target, fire, scrub, part, tail } = timeline(true, true);
  beatmap.addTimingPoint({ ...beatmap.controlPoints.rows[0], id: 'inside', time: 450 });
  fire('move', 500);
  expect(canvas.style.cursor).toBe('default');
  fire('down', 500);
  expect(view['drag']).toBeNull();
  fire('up', 500);
  expect(part).toHaveBeenCalledExactlyOnceWith({ objectId: target.id, part: { kind: 'tail' } }, false);
  expect(scrub).not.toHaveBeenCalled();
  expect(tail).not.toHaveBeenCalled();
  view.dispose();
});

it.each([
  { reds: [0, 710], limit: 3 },
  { reds: [710], limit: 3 },
  { reds: [400, 400, 710, 950], limit: 3 },
  { reds: [], limit: 8 },
])('bounds distant tail drags by the first red after the start with $reds', ({ reds, limit }) => {
  const { view, beatmap, derived, target, fire, tail } = timeline(true);
  beatmap.replaceTimingPoints(reds.map((time, index) => ({ ...beatmap.controlPoints.rows[0], id: String(index), time })));
  fire('down', derived.objects[0].endTime);
  fire('move', 2000);
  expect(view['drag']).toMatchObject({ mode: 'tail', lastSpan: limit });
  fire('up', 2000);
  expect(tail).toHaveBeenCalledExactlyOnceWith(target.id, limit);
  view.dispose();
});

it.each([
  { offset: 0.0000005, cursor: 'ew-resize' },
  { offset: 0.000002, cursor: 'grab' },
])('checks the crossing tolerance for a red line $offset ms before the tail', ({ offset, cursor }) => {
  const { view, beatmap, canvas, fire } = timeline(true);
  beatmap.addTimingPoint({ ...beatmap.controlPoints.rows[0], id: 'boundary', time: 500 - offset });
  fire('move', 500);
  expect(canvas.style.cursor).toBe(cursor);
  view.dispose();
});

it.each([
  { pixelLength: 20.00001, end: 180600.0001, dragTo: 180610, cursor: 'grab' },
  { pixelLength: 14, end: 180540, dragTo: 180550, cursor: 'ew-resize' },
])('never shortens a two-span slider when dragging right from $end ms', ({ pixelLength, end, dragTo, cursor }) => {
  const { view, canvas, fire, tail, beatmap, derived } = timeline();
  const data = createEmptyBeatmapData();
  data.difficulty.sliderMultiplier = 1;
  data.timingPoints = [0, 180600].map(time => ({ ...beatmap.controlPoints.rows[0], id: String(time), time }));
  data.hitObjects = [createSlider({ time: 180400, x: 100, y: 100, pixelLength, spanCount: 2,
    curvePoints: [{ x: 100, y: 100, type: 'L' }, { x: 120, y: 100 }] })];
  beatmap.replaceData(data);
  expect(derived.objects[0].endTime).toBeCloseTo(end, 6);
  fire('move', end);
  const hover = canvas.style.cursor;
  fire('down', end);
  fire('move', dragTo);
  fire('up', dragTo);
  expect(tail).not.toHaveBeenCalled();
  expect(hover).toBe(cursor);
  view.dispose();
});

it('refreshes a stationary tail cursor when a remote red line crosses the slider', () => {
  const { view, beatmap, canvas, fire } = timeline(true);
  fire('move', 500);
  expect(canvas.style.cursor).toBe('ew-resize');
  const red = { ...beatmap.controlPoints.rows[0], id: 'remote-red', time: 450 };
  applyRemoteOpToBeatmap(beatmap, { kind: 'patch-timing-points', patch: { add: [red] } });
  expect(canvas.style.cursor).toBe('grab');
  view.dispose();
});

it.each(['move', 'up'])('cancels a tail drag when a remote red line crosses the slider before pointer%s', event => {
  const { view, beatmap, fire, tail, move } = timeline(true);
  fire('down', 500);
  fire('move', 625);
  expect(view['drag']).toMatchObject({ mode: 'tail', lastSpan: 2 });
  const red = { ...beatmap.controlPoints.rows[0], id: 'remote-red', time: 450 };
  applyRemoteOpToBeatmap(beatmap, { kind: 'patch-timing-points', patch: { add: [red] } });
  if (event === 'move') {
    fire('move', 700);
    expect(view['drag']).toBeNull();
  }
  fire('up', 625);
  expect(tail).not.toHaveBeenCalled();
  expect(move).not.toHaveBeenCalled();
  view.dispose();
});

it.each(['other', 'target', 'remove'] as const)('time and tail drags handle remote %s', which => {
  for (const slider of [false, true]) {
    const { view, fire, remote, move, tail } = timeline(slider);
    fire('down', 500);
    fire('move', 625);
    remote(which);
    fire('up', 625);
    expect((slider ? tail : move).mock.calls.length).toBe(which === 'other' ? 1 : 0);
    view.dispose();
  }
});

it('does not round a span past a red line before the pointer crosses it', () => {
  const { view, fire, tail, target } = timeline(true);
  fire('down', 500);
  fire('move', 705);
  fire('up', 705);
  expect(tail).toHaveBeenCalledWith(target.id, 3);
  view.dispose();
});

it.each([false, true])('rebinds only unchanged green handles after Live timing replacement (changed=%s)', changed => {
  const { derived, beatmap, selection, clock, pointer } = setup();
  const green = { ...beatmap.controlPoints.rows[0], time: 250, beatLength: -100, uninherited: false };
  beatmap.addTimingPoint(green);
  const commit = vi.fn();
  const host = document.createElement('div');
  const view = new TimelineCanvas(host, {
    derived, selection, clock, canDragGreenTiming: () => true, onGreenTimingMove: commit,
    viewport: { setWidth: vi.fn(), viewWidth: 1000, pxPerMs: 1, xToTime: (x: number) => x },
  } as unknown as TimelineCanvasOptions);
  view['markers'] = layoutTimingMarkers([green], { toX: t => t, viewW: 1000, measure: () => 40 });
  const canvas = host.querySelector('canvas')!;
  pointer(canvas, 'down', 250, 15);
  pointer(canvas, 'move', 375, 15);
  expect(view['drag']?.mode).toBe('green-timing');
  const rows = beatmap.controlPoints.rows.map(row => row === green && !changed ? row : { ...row, volume: 50 });
  applyRemoteOpToBeatmap(beatmap, { kind: 'patch-timing-points', patch: { update: rows.map(after => ({ id: after.id!, after })) } });
  pointer(canvas, 'up', 375, 15);
  expect(commit).toHaveBeenCalledTimes(changed ? 0 : 1);
  if (!changed) expect(commit.mock.calls[0][0][0].before).toBe(beatmap.controlPoints.rows[1]);
  view.dispose();
});

it('shortens a two-span slider before the first red line from 2000 to 1500 ms', () => {
  const { view, fire, tail, beatmap, derived } = timeline();
  const data = createEmptyBeatmapData();
  data.difficulty.sliderMultiplier = 1;
  data.timingPoints = [{ ...beatmap.controlPoints.rows[0], time: 3000, beatLength: 500 }];
  const slider = createSlider({ time: 1000, x: 100, y: 100, pixelLength: 100, spanCount: 2,
    curvePoints: [{ x: 100, y: 100, type: 'L' }, { x: 200, y: 100 }] });
  data.hitObjects = [slider];
  beatmap.replaceData(data);
  expect(derived.objects[0].spanDuration).toBe(500);
  fire('down', 2000);
  fire('move', 1500);
  const drag = view['drag'];
  expect(drag?.mode).toBe('tail');
  expect(drag?.mode === 'tail' && drag.lastSpan).toBe(1);
  fire('up', 1500);
  expect(tail).toHaveBeenCalledExactlyOnceWith(slider.id, 1);
  view.dispose();
});

it('Shift-click selects the range under the playhead without pausing or breaking follow', () => {
  const { view, canvas, selection, clock, beatmap, target, scrub } = timeline();
  const anchor = beatmap.objects[1];
  const middle = createCircle({ time: 700, x: 200, y: 100 });
  beatmap.addObject(middle);
  selection.select(anchor.id);
  clock.play();
  const pause = vi.spyOn(clock, 'pause');
  for (const type of ['pointermove', 'pointerdown', 'pointerup']) {
    canvas.dispatchEvent(new window.PointerEvent(type, { clientX: 500, clientY: 150, pointerId: 1,
      button: 0, buttons: type === 'pointerdown' ? 1 : 0, shiftKey: true }));
  }
  expect.soft(scrub).not.toHaveBeenCalled();
  expect.soft(pause).not.toHaveBeenCalled();
  expect(selection.ids).toEqual(new Set([target.id, middle.id, anchor.id]));
  expect(clock.isPlaying).toBe(true);
  view.dispose();
});
