import { createRequire } from 'node:module';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { EditorClockLike } from '@/editor/core/editorClock';
import { TimelineViewport } from '@/editor/timeline/viewport';
import { FrameGate } from '@/editor/core/frameGate';
import { PlayfieldCanvas } from '@/editor/playfield/PlayfieldCanvas';
import { TimelineCanvas } from '@/editor/timeline/TimelineCanvas';
import { OverviewCanvas } from '@/editor/timeline/OverviewCanvas';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { EditorSelection } from '@/editor/core/selection';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { applyGeometryPreview } from '@/editor/playfield/geometryEditing';
import { SliderBodyCache } from '@/editor/playfield/sliderBody';
import { buildKiaiIntervals, queryKiaiIntervals, kiaiIntervals } from '@/editor/timeline/lanes';
import { layoutTimingMarkers, prepareTimingRows } from '@/editor/timeline/timingMarkers';
import { buildTimingDragCollisionIndex, resolveGreenLineDragDelta, resolveTimingLineDragDelta } from '@/editor/timeline/greenLineDrag';
import { cloneDefaultMidiTrack, getActiveMidiChannel, collectGhostMidiNotes, getCachedGhostMidiNotes, getMidiNotesMaxLength, visibleMidiNotesBounds } from '@/editor/midi/midiTrack';
import { MidiPianoRoll } from '@/editor/midi/MidiPianoRoll';
import { TimelineVolumeLane } from '@/editor/layout/TimelineVolumeLane';
import { TimingPointsPanel } from '@/editor/TimingPointsPanel';

const row = (time: number, uninherited = false, effects = 0): TimingPointRow => ({
  time, uninherited, effects, beatLength: uninherited ? 500 : -100, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 60,
});

let cleanup: (() => void) | undefined;

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps invalidation, idle expiry and skipped changes independent', () => {
  const gate = new FrameGate(20);
  expect(gate.evaluate('a', 0, 32)).toBe('draw');
  expect(gate.evaluate('b', 5, 32)).toBe('throttled');
  expect(gate.evaluate('a', 6, 32)).toBe('idle');
  expect(gate.evaluate('a', 20, 32)).toBe('draw');
  expect(gate.evaluate('b', 52, 32)).toBe('draw');
  gate.invalidate();
  expect(gate.evaluate('b', 53, 32)).toBe('draw');
  expect(gate.shouldDraw('c', 54)).toBe(true);
});

it.each([PlayfieldCanvas, TimelineCanvas, OverviewCanvas])('keeps pending frames active while paused and clocks audio before gating on canvas %#', Canvas => {
  vi.stubGlobal('document', { documentElement: { dataset: { performanceMode: 'true' } } });
  const gate = new FrameGate();
  gate.shouldDraw('before', 996);
  vi.spyOn(performance, 'now').mockReturnValue(1000);
  const clock = { currentTime: 800, isPlaying: Canvas === PlayfieldCanvas, pause() { this.isPlaying = false; } };
  const onTimeChange = vi.fn();
  const instance = Object.assign(Object.create(Canvas.prototype), {
    clock, gate, options: { clock }, callbacks: { onTimeChange }, derived: { maxEndTime: 100 },
    drag: null, lastRenderAt: 996, lastActiveAt: 0, viewport: { followTime: vi.fn() }, length: () => 1000,
    frameSignature: () => 'after', render: vi.fn(), ensureArrowAtlas: vi.fn(), updatePlacementPreview: vi.fn(),
    markerAnimSettled: () => true, updateQuickAdd: vi.fn(), scheduleFrame: vi.fn(), scheduleIdlePoll: vi.fn(),
  });
  const evaluate = vi.spyOn(gate, 'evaluate');
  instance.frame();
  expect(instance.render).not.toHaveBeenCalled();
  expect(instance.scheduleFrame).toHaveBeenCalled();
  expect(instance.lastActiveAt).toBe(1000);
  if (Canvas === PlayfieldCanvas) {
    expect(onTimeChange).toHaveBeenCalledWith(800);
    expect(onTimeChange.mock.invocationCallOrder[0]).toBeLessThan(evaluate.mock.invocationCallOrder[0]);
    expect(clock.isPlaying).toBe(false);
  }
  if (Canvas === TimelineCanvas) expect(instance.lastRenderAt).toBe(996);
  vi.spyOn(performance, 'now').mockReturnValue(1032);
  instance.frame();
  expect(instance.render).toHaveBeenCalledOnce();
});

it('windows markers without changing left margin, tie stacking or flipped ordering', () => {
  const rows = Array.from({ length: 5000 }, (_, i) => row(i, i % 2 === 0)).reverse();
  rows.push(row(3010, true));
  const prepared = prepareTimingRows(rows);
  for (const direction of [1, -1]) {
    const toX = vi.fn((t: number) => direction === 1 ? t - 3000 : 3100 - t);
    const opts = { toX, viewW: 100, measure: (s: string) => s.length * 7 };
    const expected = layoutTimingMarkers(rows, opts);
    toX.mockClear();
    expect(layoutTimingMarkers(rows, { ...opts, prepared, visibleStartMs: 3000, visibleEndMs: direction === 1 ? 3100 : 3220, leftMarginMs: 120 })).toEqual(expected);
    expect(toX.mock.calls.length).toBeLessThan(350);
  }
});

it('clips kiai identically at exact endpoints, simultaneous rows and open tails', () => {
  const rows = [row(30, false, 1), row(10), row(10, true, 1), row(20), row(15, false, 1)];
  const prepared = buildKiaiIntervals(rows);
  expect(prepared.intervals.at(-1)?.end).toBe(Infinity);
  for (const t0 of [0, 10, 15, 17, 20, 30, 40]) {
    for (const t1 of [t0, t0 + 5, 50]) expect(queryKiaiIntervals(prepared, t0, t1)).toEqual(kiaiIntervals(rows, t0, t1));
  }
});

it('revalidates the same delta with a new index, preserving the exact red boundary exception', () => {
  const moving = row(100);
  const allRows = [row(201), moving, row(150, true), row(15)];
  const collisionIndex = buildTimingDragCollisionIndex([moving], allRows);
  expect(collisionIndex.staticGreenTimes).toEqual([15, 201]);
  const params = { anchorRow: moving, anchorTime: 100, movingRows: [moving], allRows: [], pointerDeltaMs: 100,
    stepMs: 1, redLines: [{ time: 0, beatLength: 100, meter: 4 }], divisor: 1, lastValidDelta: 100, collisionIndex };
  expect(resolveGreenLineDragDelta(params).blocked).toBe(true);
  expect(resolveTimingLineDragDelta(params).blocked).toBe(true);
  expect(resolveTimingLineDragDelta({ ...params, nextRedTime: 201 })).toEqual({ delta: 100, blocked: false });
  expect(resolveTimingLineDragDelta({ ...params, pointerDeltaMs: 0 })).toEqual({ delta: 0, blocked: false });
});

it('shares translated paths and events only across matching geometry and revision', () => {
  const data = createEmptyBeatmapData();
  const slider = createSlider({ id: 's', time: 100, x: 0, y: 0, pixelLength: 100, spanCount: 1,
    curvePoints: [{ x: 0, y: 0, type: 'L' }, { x: 100, y: 0 }] });
  data.hitObjects.push(slider);
  const derived = new EditorDerivedState(new EditorBeatmap(data));
  const base = derived.objects[0];
  const shifted = { ...slider, x: 5, curvePoints: slider.curvePoints.map(p => ({ ...p, x: p.x + 5 })) };
  const preview = { objects: [shifted] };
  const first = applyGeometryPreview(derived, preview);
  expect(applyGeometryPreview(derived, preview)).toBe(first);
  expect(first[0].events).toBe(base.events);
  expect(first[0].path?.cumulativeLength).toBe(base.path?.cumulativeLength);
  expect(first[0].endX).toBe(base.endX + 5);
  expect(first[0].path?.path[0].x).toBe(5);
  for (const other of [{ ...shifted, time: 90 }, { ...shifted, spanCount: 2 }, { ...shifted, pixelLength: 90 },
    { ...shifted, curvePoints: [shifted.curvePoints[0], { x: 101, y: 1 }] }]) {
    expect(applyGeometryPreview(derived, { objects: [other] })[0].events).not.toBe(base.events);
  }
  derived.setFormatVersion(9);
  expect(applyGeometryPreview(derived, preview)).not.toBe(first);
  derived.dispose();
});

it.each([[5, 5, true], [1, 5, false], [5, 14, false], [5, 0, false], [5, 0.0000001, false]] as const)(
  'checks both clip bounds and nonzero translation at %i + %i', (minX, dx, reuse) => {
    const render = vi.fn(() => ({ canvas: {} as HTMLCanvasElement, minX, minY: 5, width: 10, height: 10 }));
    const cache = new SliderBodyCache({ render });
    const clip = { minX: 0, minY: 0, maxX: 30, maxY: 30 };
    const get = (x: number, reverse = false) => cache.get('s', [{ x, y: 5 }, { x: x + 3, y: 6 }], 2, [1, 2, 3],
      undefined, undefined, 'legacy', reverse ? { density: 1, clip } : { clip, density: 1 });
    const original = get(0)!;
    const next = get(dx, true)!;
    expect(render).toHaveBeenCalledTimes(reuse ? 1 : 2);
    if (reuse) {
      expect(next.canvas).toBe(original.canvas);
      expect(next.minX).toBe(minX + dx);
      expect(get(dx + 1)?.minX).toBe(minX + dx + 1);
      expect(original.minX).toBe(minX);
    }
  },
);

it('caches ghost notes per track and retains long notes and inclusive velocity bounds', () => {
  const track = cloneDefaultMidiTrack();
  const notes = [0, 100, 200, 300].map((time, i) => ({ id: String(i), pitch: 60, velocity: 1, time, length: i === 0 ? 180 : 5 }));
  const active = getActiveMidiChannel(track)!;
  track.channels = [active, { ...active, id: 'ghost', notes }];
  const index = getCachedGhostMidiNotes(track);
  expect(index).toBe(getCachedGhostMidiNotes(track));
  expect(index.notes).toEqual(collectGhostMidiNotes(track));
  expect(getCachedGhostMidiNotes({ ...track })).not.toBe(index);
  expect(index.maxLength).toBe(180);
  expect(visibleMidiNotesBounds(notes, 180, 200, getMidiNotesMaxLength(notes))).toEqual({ lo: 0, hi: 3 });
  expect(visibleMidiNotesBounds(notes, 100, 200, 0)).toEqual({ lo: 1, hi: 3 });
});

it('reads the current document mode on every budget decision', async () => {
  const { effectiveCanvasDpr, minCanvasFrameIntervalMs } = await import('@/editor/core/renderBudget');
  const doc = { documentElement: { dataset: { performanceMode: 'false' } } } as unknown as Document;
  vi.stubGlobal('window', { devicePixelRatio: 3 });
  const roles = ['playfield', 'timeline', 'overview', 'volume-lane', 'midi'] as const;
  const caps = () => roles.map(role => effectiveCanvasDpr(role, NaN, doc));
  const intervals = () => roles.map(role => minCanvasFrameIntervalMs(role, doc));
  expect(caps()).toEqual([2, 2, 2, 2, 2]);
  expect(intervals()).toEqual([0, 8, 15, 15, 8]);
  doc.documentElement.dataset.performanceMode = 'true';
  expect(caps()).toEqual([1.5, 1.5, 1.25, 1.25, 1.5]);
  expect(intervals()).toEqual([16, 16, 32, 32, 16]);
  expect(effectiveCanvasDpr('midi', 0.2, doc)).toBe(1);
});

function mountDom() {
  const { JSDOM } = createRequire(import.meta.url)('jsdom');
  const dom = new JSDOM('', { pretendToBeVisual: true, url: 'https://example.org' });
  for (const key of ['window', 'document', 'HTMLElement', 'Node', 'Element', 'MutationObserver', 'localStorage', 'HTMLCanvasElement',
    'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement']) vi.stubGlobal(key, dom.window[key]);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++id, fn); return id; });
  vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
  const frame = (time: number) => act(() => {
    const batch = [...frames.values()];
    frames.clear();
    for (const cb of batch) cb(time);
  });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  cleanup = () => { act(() => root.unmount()); dom.window.close(); };
  return { root, host, frame };
}

it('virtualizes without ResizeObserver and selects across unmounted rows and filters', () => {
  const { root, host } = mountDom();
  const rows = Array.from({ length: 500 }, (_, i) => row(i, i % 2 === 0));
  const remove = vi.fn(), seek = vi.fn();
  act(() => root.render(createElement(TimingPointsPanel, {
    visible: true, rows, usedIndices: [], previewTime: -1, getCurrentTimeMs: () => 0, onSeekToTime: seek,
    onRemoveTimings: remove, onUpdateTimings: vi.fn(), onDragBegin: vi.fn(), onDragEnd: vi.fn(),
    onSetPreviewTime: vi.fn(), onAddTiming: vi.fn(),
  })));
  const get = (id: string) => host.querySelector<HTMLElement>('[data-testid="' + id + '"]')!;
  const list = get('tp-panel-list');
  const click = (id: string, mods: MouseEventInit = {}, type = 'click') => act(() => {
    get(id).dispatchEvent(new window.MouseEvent(type, { bubbles: true, ...mods }));
  });
  const key = (key: string, ctrlKey = false) => act(() => {
    get('timing-points-panel').dispatchEvent(new window.KeyboardEvent('keydown', { key, ctrlKey, bubbles: true }));
  });
  expect(list.querySelectorAll('button').length).toBeLessThan(50);
  click('tp-panel-row-r:0#1');
  click('tp-panel-row-g:1#1', { ctrlKey: true });
  expect(get('tp-panel-row-r:0#1').getAttribute('aria-selected')).toBe('true');
  get('tp-panel-row-g:1#1').focus();
  act(() => { list.scrollTop = 16000; list.dispatchEvent(new window.Event('scroll')); });
  expect(get('timing-points-panel').contains(document.activeElement)).toBe(true);
  act(() => { document.activeElement?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })); });
  expect(remove).toHaveBeenCalledWith(rows.slice(0, 2));
  remove.mockClear();
  const scroll = (top: number) => act(() => { list.scrollTop = top; list.dispatchEvent(new window.Event('scroll')); });
  scroll(0);
  expect(document.activeElement === get('tp-panel-row-g:1#1')).toBe(true);
  scroll(16000);
  const outside = host.appendChild(document.createElement('button'));
  outside.focus();
  scroll(0);
  expect(document.activeElement === outside).toBe(true);
  scroll(16000);
  click('tp-panel-row-g:499#1', { shiftKey: true });
  click('tp-panel-row-g:499#1', {}, 'dblclick');
  expect(seek).toHaveBeenCalledWith(499);
  key('Delete');
  expect(remove.mock.calls[0][0]).toEqual(rows.slice(1));
  click('tp-filter-red');
  key('a', true);
  key('Delete');
  expect(remove.mock.calls[1][0]).toEqual(rows.filter(r => r.uninherited));
});

it.each(['midi', 'volume'])('measures %s once and paints the last throttled update after a live mode switch', async kind => {
  const { root, host, frame } = mountDom();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Object.defineProperty(window, 'devicePixelRatio', { value: 3 });
  const rect = vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(() => new window.DOMRect(0, 0, 200, 90));
  const noop = () => {};
  const ctx = new Proxy({}, { get: (obj, key) => Reflect.get(obj, key) ?? noop }) as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
  let notify = noop;
  const subscribe = (fn: () => void) => { notify = fn; return noop; };
  const props = { getTimelineRect: vi.fn(() => ({ left: 0, width: 200 })), getVisibleRange: () => ({ start: 0, end: 1000 }),
    onClose: noop, getCurrentTime: () => 500, viewRev: 0 };
  if (kind === 'midi') {
    const track = { ...cloneDefaultMidiTrack(), laneVisible: true };
    act(() => root.render(createElement(MidiPianoRoll, {
      ...props, open: true, active: true, track, subscribeClock: subscribe, onTrackChange: noop,
      onAudition: () => ({ release: noop }), getGridTicks: () => [], getDefaultNoteLength: () => 50, snapTime: t => t,
      samplerStatus: { state: 'idle', timbre: 'piano', effectiveTimbre: 'piano', loadedCount: 0, totalCount: 0, message: null },
    })));
  } else {
    act(() => root.render(createElement(TimelineVolumeLane, {
      ...props, visible: true, compact: false, subscribeClock: () => noop, subscribeViewport: subscribe, getCenterTime: () => 500,
      getObjects: () => [], getInheritedVolume: () => 100, onDragBegin: () => true, onSetVolumes: noop, onDragEnd: noop, onDragCancel: noop,
    })));
  }
  rect.mockClear();
  frame(100);
  const canvases = [...host.querySelectorAll('canvas')];
  expect(canvases.length).toBe(kind === 'midi' ? 3 : 1);
  expect(rect).toHaveBeenCalledTimes(canvases.length);
  expect(props.getTimelineRect).toHaveBeenCalledOnce();
  expect(canvases[0].width).toBe(400);
  document.documentElement.dataset.performanceMode = 'true';
  await act(async () => { await Promise.resolve(); });
  frame(104);
  expect(canvases[0].width).toBe(400);
  frame(132);
  expect(canvases[0].width).toBe(kind === 'midi' ? 300 : 250);
  rect.mockClear();
  act(() => notify());
  frame(135);
  frame(164);
  expect(rect).toHaveBeenCalledTimes(canvases.length);
});

it('keeps overview playback viewport notifications inside the budget and resizes on mode switches', () => {
  const { host, frame } = mountDom();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Object.defineProperty(window, 'devicePixelRatio', { value: 3 });
  Object.defineProperty(host, 'clientWidth', { value: 200 });
  const draw = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const derived = new EditorDerivedState(new EditorBeatmap(createEmptyBeatmapData()));
  const viewport = new TimelineViewport();
  const clock = { currentTime: 0, isPlaying: true } as EditorClockLike;
  const now = vi.spyOn(performance, 'now').mockReturnValue(100);
  document.documentElement.dataset.performanceMode = 'true';
  const overview = new OverviewCanvas(host, { derived, clock, viewport, getTrackLength: () => 1000 });
  try {
    frame(100);
    expect(host.querySelector('canvas')?.width).toBe(250);
    viewport.followTime(4);
    now.mockReturnValue(104);
    frame(104);
    expect(draw).toHaveBeenCalledOnce();
    document.documentElement.dataset.performanceMode = 'false';
    now.mockReturnValue(132);
    frame(132);
    expect(host.querySelector('canvas')?.width).toBe(400);
  } finally {
    overview.dispose();
    derived.dispose();
  }
});

it('reuses timing and mark caches until rows, revision or pending changes', () => {
  let rows = [row(10, true), row(20, false, 1), row(30)];
  const marks = { marked: new Set(['g|20', 'g|30']), pending: 'g|20' };
  const instance = Object.assign(Object.create(TimelineCanvas.prototype), {
    derived: { revision: 0 }, beatmap: { controlPoints: { rows } }, options: { getTimingMarks: () => marks },
  });
  const reds = instance.getRedLines(), kiai = instance.getPreparedKiai();
  expect(instance.getRedLines()).toBe(reds);
  expect(instance.getPreparedKiai()).toBe(kiai);
  const ctx = { fillRect: vi.fn() };
  const render = () => instance.drawTimingMarkBar(ctx, 20, 25, 100, Number, null);
  render();
  expect(ctx.fillRect).toHaveBeenCalledTimes(3);
  const filter = vi.spyOn(rows, 'filter');
  render();
  expect(filter).not.toHaveBeenCalled();
  marks.pending = 'g|30';
  ctx.fillRect.mockClear();
  render();
  expect(ctx.fillRect).toHaveBeenCalledTimes(2);
  instance.derived.revision++;
  expect(instance.getPreparedKiai()).not.toBe(kiai);
  rows = [row(40, true)];
  instance.beatmap.controlPoints.rows = rows;
  expect(instance.getRedLines()).toEqual(rows);
});

it('skips duplicate pointer/frame drag inputs and responds to center, divisor and revision', () => {
  const xToTime = vi.fn((x: number) => x);
  let divisor = 4;
  const timeline = Object.assign(Object.create(TimelineCanvas.prototype), {
    viewport: { xToTime, centerTime: 0, visibleDuration: 500, pxPerMs: 1 },
    derived: { revision: 1 }, options: { getDivisor: () => divisor },
    beatmap: { controlPoints: { rows: [row(0, true)] } },
  });
  const drag = { mode: 'time', anchorTime: 100, earliestTime: 100, curX: 110, startTime: 100, originals: [], lastDelta: 0 };
  timeline.updateTimeDrag(drag);
  timeline.updateTimeDrag(drag);
  expect(xToTime).toHaveBeenCalledOnce();
  timeline.viewport.centerTime++;
  timeline.updateTimeDrag(drag);
  divisor++;
  timeline.updateTimeDrag(drag);
  timeline.derived.revision++;
  timeline.updateTimeDrag(drag);
  expect(xToTime).toHaveBeenCalledTimes(4);
});

it('narrows hover to nearby objects and preserves reverse and preferred order', () => {
  const objects = Array.from({ length: 5000 }, (_, i) => ({ time: i * 100, endTime: i * 100, object: { kind: 'circle', id: String(i), time: i * 100 } }));
  objects.splice(1, 0, { time: 0, endTime: 0, object: { kind: 'circle', id: 'overlap', time: 0 } });
  let reads = 0;
  const timeline = Object.assign(Object.create(TimelineCanvas.prototype), {
    objectRowCenterY: () => 10, options: {}, viewport: { pxPerMs: 1 },
    derived: { maxDuration: 0, objects: new Proxy(objects, { get(obj, key) { reads++; return Reflect.get(obj, key); } }) },
  });
  expect(timeline.pickObjectPart(0, 10)?.objectId).toBe('overlap');
  expect(timeline.pickObjectPart(0, 10, new Set(['0']))?.objectId).toBe('0');
  expect(reads).toBeLessThan(100);
});

it('does not rescan unchanged timing marks while building frame signatures', () => {
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  const marks = { marked: new Set(['g|10']), pending: 'g|10' };
  const instance = Object.assign(Object.create(TimelineCanvas.prototype), {
    derived: { revision: 0 }, options: { getTimingMarks: () => marks }, canvas: {}, viewport: {}, selection: {},
    refreshGeometryPreview: vi.fn(), markerAnimSettled: () => true, lastSkinRevision: 0, marksVersion: 0,
  });
  const signature = instance.frameSignature(0);
  const iter = vi.spyOn(marks.marked, Symbol.iterator);
  expect(instance.frameSignature(0)).toBe(signature);
  expect(iter).not.toHaveBeenCalled();
  marks.marked = new Set(['g|20']);
  expect(instance.frameSignature(0)).not.toBe(signature);
});

it('refreshes shifted objects and collision bounds on a live rebind even at unchanged delta', () => {
  const anchor = { ...row(100, true), id: 'a' };
  const beatmap = { controlPoints: { rows: [anchor] }, data: { hitObjects: [{ id: 'o', time: 25 }] }, getTimingPointById: () => anchor };
  const onGeometryPreview = vi.fn();
  const xToTime = vi.fn((x: number) => x);
  const instance = Object.assign(Object.create(TimelineCanvas.prototype), {
    beatmap, derived: { revision: 0 }, options: { onGeometryPreview }, viewport: { xToTime },
  });
  const drag = { mode: 'green-timing', shiftWholeMap: true, anchorRow: anchor, movingRows: [anchor],
    fineStep: true, startTime: 100, curX: 110, moved: true, lastDelta: 0 };
  instance.prepareGreenDrag(drag);
  instance.updateGreenTimingDrag(drag);
  instance.updateGreenTimingDrag(drag);
  expect(xToTime).toHaveBeenCalledOnce();
  expect(onGeometryPreview.mock.calls[0][0].objects[0].time).toBe(35);
  beatmap.data.hitObjects = [{ id: 'o', time: 5 }];
  instance.derived.revision++;
  expect(instance.rebindGreenDrag(drag)).toBe(true);
  instance.updateGreenTimingDrag(drag);
  expect(onGeometryPreview.mock.lastCall?.[0].objects[0].time).toBe(15);
  drag.curX = 50;
  instance.updateGreenTimingDrag(drag);
  expect(drag.lastDelta).toBe(-5);
  beatmap.data.hitObjects = [{ id: 'o', time: 2 }];
  expect(instance.rebindGreenDrag(drag)).toBe(false);
});

it('preserves the zero timestamp as a valid first rAF for a later volume update', () => {
  const { root, frame } = mountDom();
  const rect = vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(() => new window.DOMRect(0, 0, 200, 90));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(performance, 'now').mockReturnValue(1000);
  let update = () => {};
  act(() => root.render(createElement(TimelineVolumeLane, {
    visible: true, compact: false, subscribeClock: () => () => {}, subscribeViewport: fn => { update = fn; return () => {}; },
    getCenterTime: () => 500, getVisibleRange: () => ({ start: 0, end: 1000 }), getTimelineRect: () => null,
    getCurrentTime: () => 0, viewRev: 0, onClose: vi.fn(), getObjects: () => [], getInheritedVolume: () => 100,
    onDragBegin: () => true, onSetVolumes: vi.fn(), onDragEnd: vi.fn(), onDragCancel: vi.fn(),
  })));
  frame(0);
  update();
  frame(4);
  expect(rect).toHaveBeenCalledOnce();
  frame(15);
  expect(rect).toHaveBeenCalledTimes(2);
});

function playbackCanvas(width = 1000) {
  const dom = mountDom();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  document.documentElement.dataset.performanceMode = 'true';
  Object.defineProperty(window, 'devicePixelRatio', { value: 1.5 });
  const rect = new window.DOMRect(0, 0, width, 160);
  Object.defineProperties(dom.host, { clientWidth: { value: width }, clientHeight: { value: 160 } });
  vi.spyOn(HTMLCanvasElement.prototype, 'clientHeight', 'get').mockReturnValue(160);
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect);
  const gradient = () => ({ addColorStop() {} });
  const clearRect = vi.fn();
  const ctx = new Proxy({
    clearRect, createLinearGradient: gradient, createRadialGradient: gradient,
    measureText: (s: string) => ({ width: s.length * 6 }),
  }, { get: (obj, key) => Reflect.get(obj, key) ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
  const now = vi.spyOn(performance, 'now').mockReturnValue(100);
  const tick = (elapsed: number) => {
    now.mockReturnValue(100 + elapsed);
    dom.frame(100 + elapsed);
  };
  const pointer = (canvas: HTMLCanvasElement, type: string, x: number, y: number, button = 0) => act(() => {
    canvas.setPointerCapture = vi.fn();
    const event = new window.MouseEvent(type, { clientX: x, clientY: y, button, bubbles: true });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    canvas.dispatchEvent(event);
  });
  return { ...dom, tick, pointer, clearRect };
}

function playbackTimeline(width = 1000, markerTime = 1100) {
  const { host, tick, pointer, clearRect } = playbackCanvas(width);
  const data = createEmptyBeatmapData();
  data.timingPoints = [row(markerTime, true)];
  data.hitObjects = [1100, 1114].map(time => createCircle({ id: String(time), x: 50, y: 50, time }));
  const beatmap = new EditorBeatmap(data);
  const derived = new EditorDerivedState(beatmap);
  const selection = new EditorSelection(beatmap);
  const viewport = new TimelineViewport();
  viewport.setVisibleMs(500);
  const clock = { isPlaying: true, currentTime: 1000, play() { this.isPlaying = true; },
    pause() { this.isPlaying = false; }, seek(t: number) { this.currentTime = t; }, subscribe: () => () => {} };
  const options = {
    clock, derived, viewport, selection, onEmptyClick: vi.fn(), onTimingClick: vi.fn(), onPartHit: vi.fn(), onDeleteObject: vi.fn(),
    isQuickHitsoundEnabled: () => false, onQuickHitsound: vi.fn(), canDragGreenTiming: () => false, onGreenTimingMove: vi.fn(),
  };
  const timeline = new TimelineCanvas(host, options);
  const unmount = cleanup;
  cleanup = () => { timeline.dispose(); selection.dispose(); derived.dispose(); unmount?.(); };
  const canvas = host.querySelector('canvas')!;
  return { ...options, options, timeline, tick, clearRect, canvas,
    point: (type: string, x: number, y: number, button = 0) => pointer(canvas, type, x, y, button) };
}

it.each(['select', 'delete', 'quick', 'marker', 'draggable marker'])('targets the painted timeline on a skipped frame for %s', mode => {
  const f = playbackTimeline();
  f.options.isQuickHitsoundEnabled = () => mode === 'quick';
  f.options.canDragGreenTiming = () => mode === 'draggable marker';
  f.tick(0);
  f.clock.currentTime = 1014;
  f.tick(14);
  expect(f.viewport.centerTime).toBe(1014);
  expect(f.clearRect).toHaveBeenCalledOnce();
  const button = mode === 'quick' || mode === 'delete' ? 2 : 0;
  const y = mode.includes('marker') ? 15 : 145;
  f.point('pointerdown', 700, y, button);
  f.point('pointerup', 700, y, button);
  if (mode === 'delete') expect(f.onDeleteObject).toHaveBeenCalledWith('1100');
  else if (mode === 'select') expect(f.onPartHit.mock.calls[0]?.[0].objectId).toBe('1100');
  else if (mode === 'quick') expect(f.onQuickHitsound.mock.calls[0]?.[0].hit.objectId).toBe('1100');
  else expect(f.onTimingClick.mock.calls[0]?.[0].anchor.x).toBeCloseTo(700);
  f.tick(17);
  f.point('pointerdown', 700, 145);
  expect(f.onPartHit.mock.lastCall?.[0].objectId).toBe('1114');
});

it('retains a right edge marker inside the rounded physical width at fractional DPR', () => {
  const f = playbackTimeline(801, 1250);
  f.clock.currentTime = 999.9;
  f.tick(0);
  expect(f.canvas.width).toBe(1202);
  const x = f.viewport.timeToX(1250);
  expect(x).toBeGreaterThan(801);
  expect(x).toBeLessThan(f.canvas.width / 1.5);
  f.point('pointerdown', 800, 15);
  expect(f.onTimingClick.mock.calls[0]?.[0]?.row.time).toBe(1250);
});

it('keeps the original center hit for a scrub click while playback advances', () => {
  const f = playbackTimeline();
  f.derived.beatmap.addObject(createCircle({ time: 1000, x: 0, y: 0 }));
  f.tick(0);
  f.clock.currentTime = 1014;
  f.tick(14);
  f.point('pointerdown', 500, 145);
  f.point('pointerup', 500, 145);
  expect(f.onEmptyClick).not.toHaveBeenCalled();
  expect(f.clock.isPlaying).toBe(true);
});

it.each([0, 100])('advances marker hover by the full 200 ms at 240 Hz from %i ms', start => {
  const f = playbackTimeline();
  f.clock.pause();
  f.tick(start - 100);
  f.point('pointermove', 703, 15);
  for (let i = 1; i <= 48; i++) f.tick(start - 100 + i * 1000 / 240);
  expect(f.clearRect).toHaveBeenCalledTimes(13);
  const { markerAnim } = f.timeline as unknown as { markerAnim: Map<string, { hover: number }> };
  expect([...markerAnim.values()][0]?.hover).toBeCloseTo(1 - Math.exp(-200 / 60), 3);
});

it.each(['grid', 'lane', 'volume', 'empty grid'])('uses painted %s coordinates on press and live time on drag', kind => {
  const { host, root, pointer, tick, clearRect } = playbackCanvas();
  let center = 1000;
  let notify = () => {};
  const subscribe = (fn: () => void) => { notify = fn; return () => {}; };
  const props = { getVisibleRange: () => ({ start: center - 250, end: center + 250 }),
    getCurrentTime: () => center, getTimelineRect: () => ({ left: 0, width: 1000 }), viewRev: 1, onClose: vi.fn() };
  const notes = [1100, 1114].map(time => ({ id: String(time), time, length: 10, pitch: 72, velocity: 0.5 }));
  let track = { ...cloneDefaultMidiTrack(), notes, laneVisible: true };
  const volumes = vi.fn();
  if (kind === 'volume') {
    act(() => root.render(createElement(TimelineVolumeLane, {
      ...props, visible: true, compact: false, subscribeClock: () => () => {}, subscribeViewport: subscribe,
      getCenterTime: () => center, getObjects: () => notes.map(n => ({ ...n, selected: false, volume: 50 })),
      getInheritedVolume: () => 100, onDragBegin: () => true, onSetVolumes: volumes, onDragEnd: vi.fn(), onDragCancel: vi.fn(),
    })));
  } else {
    act(() => root.render(createElement(MidiPianoRoll, {
      ...props, open: true, active: true, track, subscribeClock: subscribe, isPlaying: () => true,
      onTrackChange: update => { track = update(track); }, onAudition: () => ({ release() {} }),
      getGridTicks: () => [], getDefaultNoteLength: () => 50, snapTime: t => t,
      samplerStatus: { state: 'idle', timbre: 'piano', effectiveTimbre: 'piano', loadedCount: 0, totalCount: 0, message: null },
    })));
  }
  tick(0);
  clearRect.mockClear();
  center += 14;
  act(() => notify());
  tick(14);
  expect(clearRect).not.toHaveBeenCalled();
  const canvas = host.querySelector<HTMLCanvasElement>(kind === 'volume' ? 'canvas'
    : kind === 'lane' ? '.editor-midi-lane-canvas' : '.editor-midi-grid-canvas')!;
  const current = () => getActiveMidiChannel(track)!.notes;
  if (kind === 'empty grid') {
    pointer(canvas, 'pointerdown', 600, 10);
    pointer(canvas, 'pointerup', 600, 10);
    expect(current().map(n => n.time)).toContain(1050);
    return;
  }
  pointer(canvas, 'pointerdown', 700, 10, kind === 'grid' ? 2 : 0);
  if (kind === 'volume') expect(volumes.mock.calls[0]?.[0][0].id).toBe('1100');
  else if (kind === 'grid') expect(current().map(n => n.id)).toEqual(['1114']);
  else expect(current().filter(n => n.velocity !== 0.5).map(n => n.id)).toEqual(['1100']);
  pointer(canvas, 'pointermove', 700, 30);
  if (kind === 'volume') expect(volumes.mock.lastCall?.[0][0].id).toBe('1114');
  else if (kind === 'lane') expect(current()[1].velocity).not.toBe(0.5);
});
