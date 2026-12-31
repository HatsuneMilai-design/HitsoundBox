import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { act, createElement } from 'react';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { UpdateTimingPointCommand } from '@/editor/history/commands';
import { applyOpsAsTransaction } from '@/editor/hitsound/soundEditOps';
import { resolveTimingPopover, timingMarkerKey } from '@/editor/timeline/timingMarkers';
import { markedTimingRows, NO_TIMING_MARKS, timingPatchPairs } from '@/editor/timeline/timingMarks';
import type { TimingPointPopoverProps } from '@/editor/TimingPointPopover';

// Both clients use the monorepo's web jsdom dev dependency.
const { JSDOM } = createRequire(new URL('../../../web/package.json', import.meta.url))('jsdom');
const source = readFileSync(new URL('../../src/editor/EditorView.tsx', import.meta.url), 'utf8');
const timingSource = readFileSync(new URL('../../../packages/shared/src/editor/useTimingPointOps.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const handlers = timingSource.slice(timingSource.indexOf('const closeTimingPopover = '), timingSource.indexOf('const doMarkTiming = '));
const change = source.slice(source.indexOf('<AnchoredTimingPointPopover')).match(/onChange=\{(.+)\}/)![1];
const { outputText } = ts.transpileModule(handlers + '\nconst onChange = ' + change + ';', {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
});

let cleanup: (() => void) | undefined;
afterEach(() => { cleanup?.(); vi.unstubAllGlobals(); });

async function mountDraft(id: string, draft: string, markedAnchor?: 'red' | 'green') {
  const dom = new JSDOM('<div id="root"></div><button>outside</button>');
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const { createRoot } = await import('react-dom/client');
  const { TimingPointPopover } = await import('@/editor/TimingPointPopover');
  const root = createRoot(document.getElementById('root')!);
  cleanup = () => { act(() => root.unmount()); dom.window.close(); };
  const row: TimingPointRow = { time: 1000, beatLength: markedAnchor === 'red' ? 500 : -100, meter: 4, sampleSet: 'soft',
    sampleIndex: 2, volume: 70, uninherited: markedAnchor === 'red', effects: 0 };
  const data = createEmptyBeatmapData();
  const other = { ...row, time: 2000, uninherited: false, beatLength: -100 };
  const red = { ...row, time: 1500, uninherited: true, beatLength: 500 };
  data.timingPoints = markedAnchor ? [row, red, other] : [row, other];
  const marks = markedAnchor ? { marked: new Set(data.timingPoints.map(timingMarkerKey)), pending: null } : NO_TIMING_MARKS;
  const collectMarked = vi.fn(markedTimingRows);
  const beatmap = new EditorBeatmap(data);
  const activeTimingRowIdRef = { current: row.id ?? null };
  const history = new EditorHistory(beatmap);
  const activeTimingKeyRef = { current: timingMarkerKey(row) };
  const scope = {
    activeTimingKeyRef, activeTimingRowIdRef, timingMarkerKey, resolveTimingPopover,
    timingPopover: { key: activeTimingKeyRef.current, rowId: activeTimingRowIdRef.current },
    timingMarksRef: { current: marks }, markedTimingRows: collectMarked, timingVolumeTxnRef: { current: false },
    beatmap, history, applyOpsAsTransaction, timingPatchPairs, UpdateTimingPointCommand,
    endTimingVolumeDrag: vi.fn(), timingAnchorStore: { set: vi.fn() }, timingClickRef: {},
    timelineHostRef: {}, useEffect: (effect: () => void) => effect(), useLayoutEffect: vi.fn(),
    setTimingPopover: () => root.render(null),
  };
  const callbacks = new Function(...Object.keys(scope), outputText + 'return { onChange, onClose: closeTimingPopover };')(
    ...Object.values(scope),
  ) as Pick<TimingPointPopoverProps, 'onChange' | 'onClose'>;
  act(() => root.render(createElement(TimingPointPopover, {
    ...callbacks, row, svText: '1.00×', usedIndices: [], onVolumeBegin: vi.fn(), onVolumeEnd: vi.fn(),
    position: { left: 0, top: 0, arrowX: 0, arrowVisible: false },
    mark: { checked: false, role: null, count: 0 }, onMark: vi.fn(), onClearMarks: vi.fn(),
  })));
  const input = document.querySelector<HTMLInputElement>('[data-testid="' + id + '"]')!;
  act(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, draft);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  expect(input.value).toBe(draft);
  expect(document.activeElement).toBe(input);
  expect(history.canUndo).toBe(false);
  return { input, beatmap, history, activeTimingKeyRef, row, other, red, collectMarked };
}

it.each(['red', 'green'] as const)('isolates stale red marks when editing a %s anchor', async anchor => {
  const { beatmap, history, row, other, red, collectMarked } = await mountDraft('tp-index', '17', anchor);
  act(() => { document.body.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true })); });
  if (anchor === 'red') expect(collectMarked).not.toHaveBeenCalled();
  expect(beatmap.controlPoints.rows).toEqual([
    { ...row, sampleIndex: 17 }, red, anchor === 'red' ? other : { ...other, sampleIndex: 17 },
  ]);
  history.undo();
  expect(beatmap.controlPoints.rows).toEqual([row, red, other]);
  expect(history.canUndo).toBe(false);
});

const drafts = [
  { id: 'tp-sv-input', text: '2.5', patch: { beatLength: -40 } },
  { id: 'tp-index', text: '17', patch: { sampleIndex: 17 } },
];

it.each(drafts)('commits $id to its original row on outside pointerdown', async ({ id, text, patch }) => {
  const { beatmap, history, activeTimingKeyRef, row, other, input } = await mountDraft(id, text);
  activeTimingKeyRef.current = timingMarkerKey(other);
  act(() => { document.body.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true })); });
  expect(input.isConnected).toBe(false);
  expect(beatmap.controlPoints.rows).toEqual([{ ...row, ...patch }, other]);
  history.undo();
  expect(beatmap.controlPoints.rows).toEqual([row, other]);
  expect(history.canUndo).toBe(false);
});

it.each(drafts)('cancels $id on Escape', async ({ id, text }) => {
  const { input, history, beatmap, row, other } = await mountDraft(id, text);
  act(() => { input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(input.isConnected).toBe(false);
  expect(beatmap.controlPoints.rows).toEqual([row, other]);
  expect(history.canUndo).toBe(false);
});
