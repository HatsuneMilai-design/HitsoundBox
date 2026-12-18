import { createRequire } from 'node:module';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement, useReducer } from 'react';
import { useProjectOps, type ProjectOpsDeps } from '@/editor/useProjectOps';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { TimelineVolumeLane, type TimelineVolumeLaneProps } from '@/editor/layout/TimelineVolumeLane';

// Both clients use the web workspace's jsdom dependency.
const { JSDOM } = createRequire(new URL('../../../web/package.json', import.meta.url))('jsdom');
const dom = new JSDOM('', { pretendToBeVisual: true });
beforeAll(() => {
  for (const name of ['window', 'document', 'Node', 'Element', 'PointerEvent', 'WheelEvent', 'AbortController',
    'requestAnimationFrame', 'cancelAnimationFrame']) vi.stubGlobal(name, dom.window[name]);
});
afterAll(async () => {
  // React schedules cleanup work after the last unmount.
  await new Promise<void>(resolve => setImmediate(resolve));
  dom.window.close();
  vi.unstubAllGlobals();
});

it.each(['pointerup', 'pointercancel'])('ignores pointer 2 %s until pointer 1 ends the transaction', type => {
  const source = readFileSync(new URL('../../src/editor/EditorView.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('const endObjectVolumeDrag = ');
  const handlers = source.slice(start, source.indexOf('  useLayoutEffect(', start));
  const { outputText } = ts.transpileModule(handlers, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const history = { begin: vi.fn(), end: vi.fn() };
  const { begin, end } = new Function('history', 'objectVolumeAbortRef', 'objectVolumeTxnRef', 'liveReadOnlyRef',
    outputText + 'return { begin: beginObjectVolumeDrag, end: endObjectVolumeDrag };')(history, {}, {}, {});
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const cancel = vi.fn(() => end());
  const props = {
    visible: true, onDragBegin: begin, onDragEnd: end, onDragCancel: cancel,
    subscribeViewport: () => () => {}, subscribeClock: () => () => {},
  } as unknown as TimelineVolumeLaneProps;
  try {
    flushSync(() => root.render(createElement(TimelineVolumeLane, props)));
    const canvas = host.querySelector('canvas')!;
    canvas.setPointerCapture = vi.fn();
    const dispatch = (event: string, pointerId: number) =>
      canvas.dispatchEvent(new PointerEvent(event, { bubbles: true, button: 0, pointerId }));
    dispatch('pointerdown', 1);
    dispatch('pointerdown', 2);
    dispatch(type, 2);
    expect(history.begin).toHaveBeenCalledOnce();
    expect.soft(cancel).not.toHaveBeenCalled();
    expect.soft(history.end).not.toHaveBeenCalled();
    dispatch('pointerup', 1);
    expect(history.end).toHaveBeenCalledOnce();
  } finally {
    root.unmount();
    host.remove();
  }
});

it('releases volume lane capture on window blur and accepts a fresh pointer', () => {
  const source = readFileSync(new URL('../../src/editor/EditorView.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('const endObjectVolumeDrag = ');
  const handlers = source.slice(start, source.indexOf('  useLayoutEffect(', start));
  const { outputText } = ts.transpileModule(handlers, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const history = { begin: vi.fn(), end: vi.fn() };
  const env = { history, objectVolumeAbortRef: {}, objectVolumeTxnRef: {}, liveReadOnlyRef: {} };
  const makeHandlers = new Function(...Object.keys(env), 'cancelVolumeLane',
    outputText + 'return { begin: beginObjectVolumeDrag, end: endObjectVolumeDrag };');
  function Harness() {
    const [cancelSeq, cancel] = useReducer((seq: number) => seq + 1, 0);
    const { begin, end } = makeHandlers(...Object.values(env), cancel);
    return createElement(TimelineVolumeLane, {
      visible: true, cancelSeq, onDragBegin: begin, onDragEnd: end, onDragCancel: end,
      subscribeViewport: () => () => {}, subscribeClock: () => () => {},
    } as unknown as TimelineVolumeLaneProps);
  }
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(Harness)));
    const canvas = host.querySelector('canvas')!;
    canvas.setPointerCapture = vi.fn();
    canvas.hasPointerCapture = () => true;
    canvas.releasePointerCapture = vi.fn();
    const dispatch = (type: string, pointerId: number) =>
      canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId }));
    dispatch('pointerdown', 1);
    expect(canvas.setPointerCapture).toHaveBeenCalledWith(1);
    flushSync(() => { window.dispatchEvent(new dom.window.Event('blur')); });
    expect(history.end).toHaveBeenCalledOnce();
    expect.soft(canvas.releasePointerCapture).toHaveBeenCalledWith(1);
    dispatch('pointerdown', 2);
    expect.soft(canvas.setPointerCapture).toHaveBeenCalledWith(2);
    dispatch('pointerup', 1);
    expect(history.end).toHaveBeenCalledOnce();
    dispatch('pointerup', 2);
    expect(history.end).toHaveBeenCalledTimes(2);
  } finally {
    root.unmount();
  }
});

it.each(['onUndo', 'onRedo', 'undo-btn', 'redo-btn'] as const)('ends a held volume drag before %s', action => {
  const source = readFileSync(new URL('../../src/editor/EditorView.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('const endObjectVolumeDrag = ');
  const drag = source.slice(start, source.indexOf('const volumeLane = useMemo', start));
  const shortcuts = source.slice(source.indexOf('onUndo: () =>'), source.indexOf('onSave: () => void saveNowRef'));
  const button = source.slice(source.indexOf("data-testid={a.id === 'undo'")).match(/onClick=\{([\s\S]*?)\}\}/)![1] + '}';
  const { outputText } = ts.transpileModule(drag + 'const handlers = { ' + shortcuts + 'click: ' + button + ' };',
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  for (const onObject of [false, true]) {
    const history = new EditorHistory(new EditorBeatmap(createEmptyBeatmapData()));
    const redo = action === 'onRedo' || action === 'redo-btn';
    history.execute({ label: 'previous', do: vi.fn(), undo: vi.fn() });
    if (redo) history.undo();
    const end = vi.spyOn(history, 'end');
    const env = { history, placement: { cancel: () => false, isPlacing: false }, a: { id: redo ? 'redo' : 'undo' },
      liveReadOnlyRef: {}, objectVolumeAbortRef: {}, objectVolumeTxnRef: {}, endVolumeDragsRef: {},
      endTimingVolumeDrag: vi.fn(), cancelVolumeLane: vi.fn(), useLayoutEffect: (fn: () => void) => fn() };
    const { handlers, begin, finish } = new Function(...Object.keys(env),
      outputText + 'return { handlers, begin: beginObjectVolumeDrag, finish: endObjectVolumeDrag };')(...Object.values(env));
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const change = vi.fn(() => history.execute({ label: 'volume', do: vi.fn(), undo: vi.fn() }));
    const props = { visible: true, onDragBegin: begin, onDragEnd: finish, onDragCancel: finish,
      subscribeViewport: () => () => {}, subscribeClock: () => () => {}, onSetVolumes: change,
      getVisibleRange: () => ({ start: 0, end: 1000 }), getCenterTime: () => 500, getTimelineRect: () => null,
      getObjects: () => [{ id: 'one', time: 500, volume: 80, selected: false }],
    } as unknown as TimelineVolumeLaneProps;
    try {
      flushSync(() => root.render(createElement(TimelineVolumeLane, props)));
      const canvas = host.querySelector('canvas')!;
      canvas.setPointerCapture = vi.fn();
      canvas.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 200, 100);
      canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: onObject ? 100 : 10, clientY: 50 }));
      expect(canvas.setPointerCapture).toHaveBeenCalledOnce();
      expect(change).toHaveBeenCalledTimes(Number(onObject));
      expect(action.endsWith('-btn') ? handlers.click : handlers[action]).not.toThrow();
      expect(env.cancelVolumeLane).toHaveBeenCalledOnce();
      expect(history.canRedo).toBe(!redo);
      canvas.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
      expect(end).toHaveBeenCalledOnce();
    } finally {
      root.unmount();
      host.remove();
    }
  }
});

it.each(['empty lane', 'timing slider'])('ends a held %s drag before applyBeatmapData replaces the model', target => {
  const source = readFileSync(new URL('../../src/editor/EditorView.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('const endObjectVolumeDrag = ');
  const drag = source.slice(start, source.indexOf('const volumeLane = useMemo', start));
  const timing = ['beginTimingVolumeDrag', 'endTimingVolumeDrag'].map(name => {
    const pos = source.indexOf('const ' + name + ' = ');
    return source.slice(pos, source.indexOf('\n  };', pos) + 5);
  }).join('\n');
  const project = source.indexOf('useProjectOps({') + 'useProjectOps('.length;
  const callbacks = source.slice(project, source.indexOf('\n    beatmap,', project));
  const { outputText } = ts.transpileModule(timing + drag + 'const callbacks = ' + callbacks + '};',
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const beatmap = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(beatmap);
  history.execute({ label: 'previous', do: vi.fn(), undo: vi.fn() });
  const end = vi.spyOn(history, 'end');
  const replace = vi.spyOn(beatmap, 'replaceData');
  const clear = vi.spyOn(history, 'clear');
  const env = { history, liveReadOnlyRef: {}, endVolumeDragsRef: {}, useLayoutEffect: (fn: () => void) => fn(),
    objectVolumeAbortRef: {}, objectVolumeTxnRef: {}, timingVolumeAbortRef: {}, timingVolumeTxnRef: {} };
  const makeHandlers = new Function(...Object.keys(env), 'cancelVolumeLane', outputText +
    'return { callbacks, beginTimingVolumeDrag, beginObjectVolumeDrag, endObjectVolumeDrag };');
  const capture = vi.fn<(apply: ReturnType<typeof useProjectOps>['applyBeatmapData'], beginTiming: () => void) => void>();
  const change = vi.fn();
  function Harness() {
    const [cancelSeq, cancelVolumeLane] = useReducer((seq: number) => seq + 1, 0);
    const handlers = makeHandlers(...Object.values(env), cancelVolumeLane);
    const deps = { ...handlers.callbacks, getUser: () => null, onSaveStatus: vi.fn(), beatmap, history,
      derived: { setFormatVersion: vi.fn() },
      player: { clock: { pause: vi.fn(), seek: vi.fn() } }, selection: { clear: vi.fn() }, clearTimingMarks: vi.fn(),
      setDirty: vi.fn(), setDivisor: vi.fn(), viewport: { loadTimelineZoom: vi.fn(), visibleDuration: 1000 },
      setZoom: vi.fn(), setTime: vi.fn() } as ProjectOpsDeps;
    capture(useProjectOps(deps).applyBeatmapData, handlers.beginTimingVolumeDrag);
    return createElement(TimelineVolumeLane, {
      visible: true, cancelSeq, onDragBegin: handlers.beginObjectVolumeDrag, onDragEnd: handlers.endObjectVolumeDrag,
      onDragCancel: handlers.endObjectVolumeDrag, subscribeViewport: () => () => {}, subscribeClock: () => () => {},
      getVisibleRange: () => ({ start: 0, end: 1000 }), getCenterTime: () => 500, getTimelineRect: () => null,
      getObjects: () => [], onSetVolumes: change,
    } as unknown as TimelineVolumeLaneProps);
  }
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(Harness)));
    const [apply, beginTiming] = capture.mock.calls[0];
    const canvas = host.querySelector('canvas')!;
    canvas.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 200, 100);
    canvas.setPointerCapture = vi.fn();
    canvas.releasePointerCapture = vi.fn();
    canvas.hasPointerCapture = () => true;
    if (target === 'empty lane') {
      canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: 10, clientY: 50 }));
      expect(canvas.setPointerCapture).toHaveBeenCalledWith(1);
      expect(change).not.toHaveBeenCalled();
    } else beginTiming();
    expect(history['transactionDepth']).toBe(1);
    expect(() => flushSync(() => apply(createEmptyBeatmapData(), 14))).not.toThrow();
    expect(end).toHaveBeenCalledBefore(replace);
    expect(replace).toHaveBeenCalledBefore(clear);
    expect(history.canUndo).toBe(false);
    expect(history.dirty).toBe(false);
    if (target === 'empty lane') expect(canvas.releasePointerCapture).toHaveBeenCalledWith(1);
    canvas.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
    expect(end).toHaveBeenCalledOnce();
  } finally {
    root.unmount();
    host.remove();
  }
});

it.each(['external', 'lostpointercapture', 'hide', 'unmount', 'pointerup'])('settles one volume transaction on %s', reason => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const onDragCancel = vi.fn(), onDragEnd = vi.fn();
  const props = {
    onDragBegin: () => true, onDragCancel, onDragEnd,
    subscribeViewport: () => () => {}, subscribeClock: () => () => {},
  } as unknown as TimelineVolumeLaneProps;
  let cancelSeq = 0;
  const render = (visible: boolean) => flushSync(() => root.render(createElement(TimelineVolumeLane, { ...props, visible, cancelSeq })));
  render(true);
  const canvas = host.querySelector('canvas')!;
  canvas.setPointerCapture = vi.fn();
  const dispatch = (type: string) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1 }));
  dispatch('pointerdown');
  expect(canvas.setPointerCapture).toHaveBeenCalledOnce();
  if (reason === 'external') {
    canvas.hasPointerCapture = () => true;
    canvas.releasePointerCapture = vi.fn();
    cancelSeq++;
    render(true);
    dispatch('pointerup');
    expect(canvas.releasePointerCapture).toHaveBeenCalledWith(1);
  } else if (reason === 'hide') render(false);
  else if (reason !== 'unmount') {
    dispatch(reason);
    dispatch('lostpointercapture');
  }
  if (reason !== 'unmount') expect.soft(onDragCancel).toHaveBeenCalledTimes(reason === 'pointerup' ? 0 : 1);
  root.unmount();
  expect(onDragCancel).toHaveBeenCalledTimes(reason === 'pointerup' ? 0 : 1);
  expect(onDragEnd).toHaveBeenCalledTimes(reason === 'pointerup' ? 1 : 0);
});

it('captures only Alt wheel on the controls, accumulates small deltas and persists the live step', () => {
  const storage = new JSDOM('', { url: 'https://test.local' }).window.localStorage;
  const key = 'hsb.editor.volumeLaneStepPct';
  const previous = Object.getOwnPropertyDescriptor(window, 'localStorage')!;
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
  const host = document.createElement('div');
  const bubbled = vi.fn();
  host.addEventListener('wheel', bubbled);
  const root = createRoot(host);
  const onSetVolumes = vi.fn();
  const mount = (id: number) => flushSync(() => root.render(createElement(TimelineVolumeLane, {
    key: id, visible: true, onSetVolumes, onDragBegin: () => true, onDragEnd: vi.fn(), onDragCancel: vi.fn(),
    subscribeViewport: () => () => {}, subscribeClock: () => () => {},
    getObjects: () => [{ id: 'a', time: 500, selected: false, volume: 0 }],
    getVisibleRange: () => ({ start: 0, end: 1000 }), getTimelineRect: () => null, getCenterTime: () => 500,
  } as unknown as TimelineVolumeLaneProps)));
  const step = () => host.querySelector<HTMLElement>('[data-testid="timeline-volume-step"]')!;
  const wheel = (deltaY: number, overrides: WheelEventInit = {}) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, altKey: true, deltaY, ...overrides });
    flushSync(() => { step().dispatchEvent(event); });
    return event.defaultPrevented;
  };
  try {
    storage.setItem(key, 'broken');
    mount(1);
    expect(step().textContent).toBe('5% 步进');
    expect(step().title).toContain('Alt + 滚轮');
    expect(wheel(-40)).toBe(true);
    expect(step().textContent).toBe('5% 步进');
    expect(wheel(-60)).toBe(true);
    expect(step().textContent).toBe('10% 步进');
    for (let i = 0; i < 12; i++) expect(wheel(-120)).toBe(true);
    expect(step().textContent).toBe('50% 步进');
    expect(wheel(100)).toBe(true);
    expect(wheel(3, { deltaMode: 1 })).toBe(true);
    expect(wheel(1, { deltaMode: 2 })).toBe(true);
    expect(storage.getItem(key)).toBe('35');
    mount(2);
    expect(step().textContent).toBe('35% 步进');
    const canvas = host.querySelector('canvas')!;
    canvas.setPointerCapture = vi.fn();
    canvas.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 200, 116);
    canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 3, clientX: 100, clientY: 44 }));
    expect(onSetVolumes).toHaveBeenCalledWith([expect.objectContaining({ id: 'a' })], 70);
    canvas.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 3 }));
    for (let i = 0; i < 10; i++) wheel(120);
    expect(step().textContent).toBe('5% 步进');
    expect(bubbled).not.toHaveBeenCalled();
    for (const mods of [{ altKey: false }, { ctrlKey: true }, { metaKey: true }, { deltaY: 0 }]) {
      expect(wheel(-100, mods)).toBe(false);
    }
    expect(bubbled).toHaveBeenCalledTimes(4);
    expect(storage.getItem(key)).toBe('5');
    Object.defineProperty(window, 'localStorage', previous);
    mount(3); // opaque origin throws on access
    wheel(-100);
    expect(step().textContent).toBe('10% 步进');
  } finally {
    root.unmount();
    Object.defineProperty(window, 'localStorage', previous);
  }
});

it('passes plain wheel seeks through and leaves modified wheel events to the root', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const onWheelSeek = vi.fn();
  const props = { visible: true, onWheelSeek, subscribeViewport: () => () => {},
    subscribeClock: () => () => {} } as unknown as TimelineVolumeLaneProps;
  flushSync(() => root.render(createElement(TimelineVolumeLane, props)));
  const canvas = host.querySelector('canvas')!;
  for (const modifier of [{}, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
    canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, ...modifier }));
  }
  root.unmount();
  expect(onWheelSeek).toHaveBeenCalledOnce();
  expect(onWheelSeek.mock.calls[0][0].ctrlKey).toBe(false);
});

it.each(['web', 'desktop'])('routes nested lane targets to the %s timeline wheel zone', client => {
  const source = readFileSync(fileURLToPath(new URL('../../../' + client + '/src/editor/EditorView.tsx', import.meta.url)), 'utf8');
  const expression = source.match(/const inTimeline = ([^;]+);/)![1];
  const inTimeline = new Function('e', 'timelineRow', 'return (' + expression + ')');
  const lane = document.createElement('div');
  lane.dataset.testid = 'timeline-volume-lane';
  const target = lane.appendChild(document.createElement('canvas'));
  expect(inTimeline({ target }, null)).toBe(true);
  expect(inTimeline({ target: document.body }, null)).toBe(false);
  expect(inTimeline({ target: document.body }, document.body)).toBe(true);
});
