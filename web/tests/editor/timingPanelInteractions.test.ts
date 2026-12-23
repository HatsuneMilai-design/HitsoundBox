// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { AddTimingPointCommand, RemoveTimingPointCommand, UpdateTimingPointCommand } from '@/editor/history/commands';
import { TimingPointsPanel } from '@/editor/TimingPointsPanel';
import type { TimingPointRowLike } from '@/editor/timing/timingPanelModel';

function point(time: number, red: boolean, beatLength = red ? 500 : -100, meter = 4): TimingPointRowLike {
  return { time, uninherited: red, beatLength, meter, sampleSet: 'normal', sampleIndex: 0, volume: 60, effects: 0 };
}

function mount(rows: TimingPointRowLike[], history?: EditorHistory) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const div = document.createElement('div');
  const root = createRoot(div);
  const remove = vi.fn();
  const update = vi.fn();
  const render = (points: TimingPointRowLike[]) => act(() => root.render(createElement(TimingPointsPanel, {
    visible: true, rows: points, usedIndices: [], previewTime: -1, getCurrentTimeMs: () => 200,
    onSeekToTime: vi.fn(),
    onAddTiming: (kind, time) => {
      const row = point(time, kind === 'red');
      history?.execute(new AddTimingPointCommand(row));
      return row;
    },
    onRemoveTimings: history
      ? selected => history.executeBatch(selected.map(row => new RemoveTimingPointCommand(row)))
      : remove,
    onUpdateTimings: history
      ? updates => history.executeBatch(updates.map(({ before, after }) => new UpdateTimingPointCommand(before, after)))
      : update,
    onDragBegin: vi.fn(), onDragEnd: vi.fn(), onSetPreviewTime: vi.fn(),
  })));
  render(rows);
  const byId = (id: string) => div.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
  const click = (id: string, mods: MouseEventInit = {}) => act(() => {
    byId(id).dispatchEvent(new MouseEvent('click', { bubbles: true, ...mods }));
  });
  const key = (key: string, repeat = false) => act(() => {
    byId('timing-points-panel').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key, repeat }));
  });
  return { render, byId, click, key, remove, update, unmount: () => act(() => root.unmount()) };
}

afterEach(() => { vi.unstubAllGlobals(); });

it.each(['Delete', 'Backspace', 'toolbar'])('drops deleted duplicates and their shift anchor via %s', method => {
  const rows = [point(10, false), point(10, false), point(10, false), point(20, false)];
  const panel = mount(rows);
  try {
    panel.click('tp-panel-row-g:10#1');
    if (method === 'toolbar') panel.click('tp-panel-delete');
    else panel.key(method);
    expect(panel.remove).toHaveBeenCalledWith([rows[0]]);
    panel.render(rows.slice(1));
    expect.soft(panel.byId('tp-panel-delete').disabled).toBe(true);
    panel.click('tp-panel-row-g:20#1', { shiftKey: true });
    expect(panel.byId('tp-panel-row-g:10#1').getAttribute('aria-selected')).toBe('false');
  } finally { panel.unmount(); }
});

it.each(['Delete', 'Backspace'])('ignores repeated %s even with a selection', key => {
  const panel = mount([point(10, true)]);
  try {
    panel.click('tp-panel-row-r:10#1');
    panel.key(key, true);
    expect(panel.remove).not.toHaveBeenCalled();
  } finally { panel.unmount(); }
});

it('keeps a hidden green selected when converting a red shifts its ordinal', () => {
  const red = point(10, true);
  const green = point(10, false);
  const panel = mount([red, green]);
  try {
    panel.click('tp-panel-row-g:10#1');
    panel.click('tp-panel-row-r:10#1', { ctrlKey: true });
    panel.click('tp-filter-red');
    panel.click('tp-kind-green');
    panel.render([green, panel.update.mock.calls[0][0][0].after]);
    panel.click('tp-filter-all');
    expect(panel.byId('tp-panel-row-g:10#2').getAttribute('aria-selected')).toBe('true');
  } finally { panel.unmount(); }
});

it.each([
  [200, 250, 7], [250, 250, 7], [50, 400, 3],
])('inherits the first active red or earliest fallback at %i', (time, beatLength, meter) => {
  const green = point(time, false);
  const panel = mount([point(100, true, 400, 3), point(200, true, 250, 7), point(200, true, 300, 5), green]);
  try {
    panel.click(`tp-panel-row-g:${time}#1`);
    panel.click('tp-kind-red');
    expect(panel.update.mock.calls[0][0][0].after).toMatchObject({ uninherited: true, beatLength, meter });
  } finally { panel.unmount(); }
});

function mountModel(rows: TimingPointRowLike[]) {
  const model = new EditorBeatmap({ ...createEmptyBeatmapData(), timingPoints: rows });
  const history = new EditorHistory(model);
  const panel = mount([...model.controlPoints.rows], history);
  const refresh = () => panel.render([...model.controlPoints.rows]);
  return { model, panel, refresh };
}

it.each(['red', 'green'])('selects the cloned %s row after AddTimingPointCommand', kind => {
  const { panel, refresh } = mountModel([point(200, kind === 'red')]);
  try {
    panel.click(`tp-panel-row-${kind[0]}:200#1`);
    panel.click(`tp-panel-add-${kind}`);
    refresh();
    expect(panel.byId(`tp-panel-row-${kind[0]}:200#2`).getAttribute('aria-selected')).toBe('true');
    expect(panel.byId(`tp-panel-row-${kind[0]}:200#1`).getAttribute('aria-selected')).toBe('false');
  } finally { panel.unmount(); }
});

it.each([false, true])('selects and deletes only the relocated row after a real update (recolor=%s)', red => {
  const { model, panel, refresh } = mountModel([point(red ? 200 : 100, red), point(200, false)]);
  const [a, b] = model.controlPoints.rows;
  try {
    panel.click(red ? 'tp-panel-row-r:200#1' : 'tp-panel-row-g:100#1');
    panel.click(red ? 'tp-kind-green' : 'tp-detail-use-current-time');
    refresh();
    expect.soft(panel.byId('tp-panel-row-g:200#2').getAttribute('aria-selected')).toBe('true');
    expect.soft(panel.byId('tp-panel-row-g:200#1').getAttribute('aria-selected')).toBe('false');
    panel.key('Delete');
    refresh();
    expect(model.controlPoints.rows.map(row => row.id)).toEqual([b.id]);
    expect(model.getTimingPointById(a.id!)).toBeUndefined();
    expect(panel.byId('tp-panel-delete').disabled).toBe(true);
  } finally { panel.unmount(); }
});

it('appends an id-less moved row after its stationary sibling', () => {
  const b = point(200, false);
  const panel = mount([point(100, false), b]);
  try {
    panel.click('tp-panel-row-g:100#1');
    panel.click('tp-detail-use-current-time');
    panel.render([b, panel.update.mock.calls[0][0][0].after]);
    expect(panel.byId('tp-panel-row-g:200#2').getAttribute('aria-selected')).toBe('true');
  } finally { panel.unmount(); }
});
