// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { TimingPointsPanel } from '@/editor/TimingPointsPanel';
import { describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { MoveObjectTimesCommand } from '@/editor/timeline/objectTimeDrag';
import { AddTimingPointCommand, UpdateTimingPointCommand } from '@/editor/history/commands';
import { applyOpsAsTransaction } from '@/editor/hitsound/soundEditOps';
import { ControlPoints } from '@/editor/beatmap/controlPoints';
import type { TimingPointRow } from '@/editor/beatmap/types';
import {
  beatLengthFromBpm, beatLengthFromSv, bpmFromBeatLength, buildBatchTimingUpdate,
  buildNewTimingRow, buildTimeOffsetUpdate, buildTimingListItems, buildTimingPointUpdate,
  buildToggleInheritedRow, clampBpm, clampMeter, clampSv, clampTimingSampleIndex,
  clampTimingVolume, computeTimingBatchSummary, reconcileTimingSelection,
  buildRedLineSyncPlan, countRedLineLinkedContent, isTimeInRedLineScope, mapTimeByRedLineChange,
  resolveTimingRowKeys, resolveTimingSelectionClick, selectAllVisibleTimings, svFromBeatLength,
} from '@/editor/timing/timingPanelModel';

function point(time: number, red: boolean, fields: Partial<TimingPointRow> = {}): TimingPointRow {
  return Object.freeze({
    time, uninherited: red, beatLength: red ? 500 : -100, meter: 4,
    sampleSet: 'normal', sampleIndex: 0, volume: 60, effects: 0, raw: 'original', ...fields,
  });
}

describe('timing list', () => {
  const firstGreen = point(-10.5, false);
  const firstRed = point(20, true, { effects: 9 });
  const lastGreen = point(20, false, { beatLength: -50 });
  const rows = Object.freeze([
    point(50, true), firstGreen, point(20, false), firstRed, lastGreen,
    point(20, true, { beatLength: 300 }), point(50, true, { beatLength: 250 }),
  ]);

  it.each([-100, -10.5, 0, 20, 49, 50, 100])('matches both ControlPoints winners at %s ms', time => {
    const cp = new ControlPoints([...rows]);
    const items = buildTimingListItems(cp.rows, 'all', time);
    expect(items.map(item => item.row)).toEqual(cp.rows);
    const active = items.filter(item => item.isActiveRed);
    expect(active).toHaveLength(1);
    expect(active[0].row).toMatchObject(cp.timingPointAt(time));
    expect(items.filter(item => item.isActiveEffect).map(item => item.row)).toEqual([cp.winnerRowAt(time)]);
  });

  it('keeps duplicate IDs and winners stable across filters', () => {
    const all = buildTimingListItems(rows, 'all', 20);
    expect(new Set(all.map(item => item.id)).size).toBe(rows.length);
    for (const kind of ['red', 'green'] as const) {
      const filtered = buildTimingListItems(rows, kind, 20);
      expect(filtered).toEqual(all.filter(item => item.kind === kind));
      expect(filtered.every(item => item.id.startsWith((kind === 'red' ? 'r:' : 'g:') + item.row.time + '#'))).toBe(true);
    }
    expect(all.find(item => item.row === firstRed)).toMatchObject({
      bpm: 120, sv: null, meter: 4, omitFirstBarLine: true, kiai: true, isActiveRed: true, isActiveEffect: false,
    });
    expect(all.find(item => item.row === lastGreen)).toMatchObject({
      bpm: null, sv: 2, isActiveRed: false, isActiveEffect: true,
    });
    expect(buildTimingListItems(rows, 'green', 50).some(item => item.isActiveEffect)).toBe(false);
  });

  it.each([undefined, null, NaN, Infinity, -Infinity])('disables both highlights for %s', time => {
    expect(buildTimingListItems(rows, 'all', time).some(i => i.isActiveEffect || i.isActiveRed)).toBe(false);
  });

  it('uses the first group winner before the chart starts, including green-only charts', () => {
    const greens = [firstGreen, point(-10.5, false, { volume: 37 })];
    const items = buildTimingListItems(greens, 'all', -20);
    expect(items.filter(i => i.isActiveRed)).toEqual([]);
    expect(items.filter(i => i.isActiveEffect).map(i => i.row)).toEqual([greens[1]]);
    expect(buildTimingListItems([], 'all', 0)).toEqual([]);
  });
});

describe('timing selection', () => {
  it.each([true, false])('resolves selected row keys after a real relocation (red=%s)', red => {
    const model = new EditorBeatmap(createEmptyBeatmapData());
    const history = new EditorHistory(model);
    history.execute(new AddTimingPointCommand(point(red ? 200 : 100, red, { id: 'a' })));
    history.execute(new AddTimingPointCommand(point(200, false, { id: 'b' })));
    const before = model.getTimingPointById('a')!;
    history.execute(new UpdateTimingPointCommand(before, { ...before, time: 200, uninherited: false, beatLength: -100 }));
    const items = buildTimingListItems(model.controlPoints.rows, 'all');
    expect(resolveTimingRowKeys(items, new Set(['a']), 'a')).toEqual({
      selected: new Set(['g:200#2']), anchorId: 'g:200#2',
    });
  });

  const ids = ['a', 'b', 'c', 'd'];
  const current = new Set(['a', 'd']);
  function click(anchor: string | null, id: string, ctrl = false, shift = false) {
    return resolveTimingSelectionClick(ids, current, anchor, id, { ctrl, shift });
  }

  it('single-selects, toggles and ignores invisible clicks without mutating the selection', () => {
    expect(click(null, 'c')).toEqual({ selected: new Set(['c']), anchorId: 'c' });
    expect(click('a', 'a', true)).toEqual({ selected: new Set(['d']), anchorId: 'a' });
    expect(click('a', 'b', true).selected).toEqual(new Set(['a', 'b', 'd']));
    expect(click('d', 'hidden', true)).toEqual({ selected: current, anchorId: 'd' });
    expect([...current]).toEqual(['a', 'd']);
  });

  it('selects an inclusive reverse range, preserves the anchor and handles a missing anchor', () => {
    expect(click('d', 'b', false, true)).toEqual({ selected: new Set(['b', 'c', 'd']), anchorId: 'd' });
    expect(click('d', 'b', true, true)).toEqual({ selected: new Set(ids), anchorId: 'd' });
    expect(click('hidden', 'c', true, true)).toEqual({ selected: new Set(['c']), anchorId: 'c' });
  });

  it('applies explicit remaps before checking reused duplicate IDs and drops missing targets', () => {
    const old = buildTimingListItems([point(10, true), point(10, true), point(10, true)], 'all');
    const next = buildTimingListItems([old[1].row, point(20, true)], 'all');
    // First duplicate deleted, second shifts into its slot, third moves to another time.
    const remap = new Map([[old[1].id, next[0].id], [old[2].id, next[1].id]]);
    const selected = new Set([old[1].id, old[2].id]);
    expect(reconcileTimingSelection(next, selected, remap)).toEqual(new Set(next.map(i => i.id)));
    expect(reconcileTimingSelection(next, new Set([next[0].id]), new Map([[next[0].id, 'gone']]))).toEqual(new Set());
    expect(reconcileTimingSelection(next, new Set([next[0].id, 'gone']))).toEqual(new Set([next[0].id]));
    expect([...selected]).toEqual([old[1].id, old[2].id]);
  });

  it('selects all currently visible items and handles empty lists', () => {
    expect(selectAllVisibleTimings(ids)).toEqual({ selected: new Set(ids), anchorId: 'a' });
    expect(selectAllVisibleTimings([])).toEqual({ selected: new Set(), anchorId: null });
  });
});

describe('timing edits', () => {
  const red = point(-5.5, true, { effects: 16 });
  const green = point(100, false, { effects: 17 });

  it('clamps editable numbers and preserves ordinary BPM/SV conversions', () => {
    expect([clampBpm(-2), clampBpm(123.4), clampBpm(1e100)]).toEqual([1, 123.4, 10000]);
    expect([clampSv(-1), clampSv(99)]).toEqual([0.1, 10]);
    expect([clampMeter(0), clampMeter(2.6), clampMeter(20)]).toEqual([1, 3, 16]);
    expect([clampTimingVolume(0), clampTimingVolume(45.7), clampTimingVolume(120)]).toEqual([5, 46, 100]);
    expect([clampTimingSampleIndex(-50), clampTimingSampleIndex(2.7)]).toEqual([0, 3]);
    expect([bpmFromBeatLength(400), beatLengthFromBpm(150)]).toEqual([150, 400]);
    expect([svFromBeatLength(-80), beatLengthFromSv(1.25)]).toEqual([1.25, -80]);
  });

  it('edits fields immutably, strips raw and preserves unrelated fields and effect bits', () => {
    const before = Object.freeze({ ...red, source: 'import' });
    const update = buildTimingPointUpdate(before, {
      time: -1.25, bpm: 240, sv: 3, meter: 20, volume: 0, sampleSet: 'drum',
      sampleIndex: 3.6, kiai: true, omitFirstBarLine: true,
    })!;
    expect(update.before).toBe(before);
    expect(update.after).toStrictEqual({
      source: 'import', time: -1.25, uninherited: true, beatLength: 250, meter: 16,
      sampleSet: 'drum', sampleIndex: 4, volume: 5, effects: 25,
    });
    expect(buildTimingPointUpdate(update.after, { kiai: false, omitFirstBarLine: false })?.after.effects).toBe(16);
    expect(buildTimingPointUpdate(green, { bpm: 240 })).toBeNull();
    expect(buildTimingPointUpdate(red, { sv: 4, bpm: 120, meter: 4, kiai: false })).toBeNull();
  });

  it.each([NaN, Infinity, -Infinity])('ignores invalid numeric edits (%s) while applying valid fields', bad => {
    const patch = { time: bad, bpm: bad, sv: bad, meter: bad, sampleIndex: bad, volume: bad };
    for (const row of [red, green]) {
      expect(buildTimingPointUpdate(row, patch)).toBeNull();
      expect(buildTimingPointUpdate(row, { ...patch, kiai: !(row.effects & 1) })?.after)
        .toMatchObject({ time: row.time, beatLength: row.beatLength, meter: 4, volume: 60, sampleIndex: 0, effects: row.effects ^ 1 });
    }
    expect(buildBatchTimingUpdate([red, green], patch)).toEqual([]);
    expect(buildTimeOffsetUpdate([red, green], bad)).toEqual([]);
    expect([bpmFromBeatLength(bad), svFromBeatLength(bad)]).toEqual([60, 1]);
  });

  it('converts types, clears only the red-only bit and strips raw even on same-kind conversions', () => {
    const before = point(0, true, { effects: 25 });
    const toGreen = buildToggleInheritedRow(before, false, 200, 7);
    expect(toGreen.before).toBe(before);
    expect(toGreen.after).toMatchObject({ uninherited: false, beatLength: -100, effects: 17 });
    const toRed = buildToggleInheritedRow(green, true, 200, 30);
    expect(toRed.after).toMatchObject({ uninherited: true, beatLength: 300, meter: 16, effects: 17 });
    const same = buildToggleInheritedRow(before, true, 200, 7);
    expect(same.after).toMatchObject({ beatLength: 500, meter: 4, effects: 25 });
    for (const change of [toGreen, toRed, same]) expect(change.after).not.toHaveProperty('raw');
  });

  it('changes only applicable rows for batch SV, skipping normalized no-ops', () => {
    const same = point(5, false, { beatLength: -50 });
    const updates = buildBatchTimingUpdate([red, green, same], { sv: 2, sampleIndex: -1 });
    expect(updates.map(u => u.before)).toEqual([green]);
    expect(updates[0].after.beatLength).toBe(-50);
    const common = buildBatchTimingUpdate([red, green], { sampleSet: 'soft', sampleIndex: 5, volume: 40, kiai: false });
    for (const { after } of [...updates, ...common]) expect(after).not.toHaveProperty('raw');
    expect(common.map(u => u.after)).toEqual([red, green].map(row => ({
      time: row.time, beatLength: row.beatLength, meter: 4, uninherited: row.uninherited,
      sampleSet: 'soft', sampleIndex: 5, volume: 40, effects: 16,
    })));
  });

  it('offsets fractional negative times, ignoring zero, overflow and unrepresentable changes', () => {
    const updates = buildTimeOffsetUpdate([red, green], -100.25);
    expect(updates.map(u => u.after.time)).toEqual([-105.75, -0.25]);
    expect(updates.map(u => u.before)).toEqual([red, green]);
    for (const { after } of updates) expect(after).not.toHaveProperty('raw');
    const huge = point(Number.MAX_VALUE, true);
    expect(buildTimeOffsetUpdate([huge], Number.MAX_VALUE)).toEqual([]);
    expect(buildTimeOffsetUpdate([huge], 1)).toEqual([]);
    expect(buildTimeOffsetUpdate([red], 0)).toEqual([]);
  });
});

describe('batch summary and new rows', () => {
  const ctx = { activeRedBeatLength: 420.5, activeRedMeter: 7, activeSv: 2.5,
    sampleSet: 'soft' as const, sampleIndex: 2, volume: 70, kiai: true };

  it('inherits active settings for each kind and builds fresh rows with bounded defaults', () => {
    for (const kind of ['red', 'green'] as const) {
      const row = buildNewTimingRow(kind, -3.25, ctx);
      expect(row).toStrictEqual({
        time: -3.25, beatLength: kind === 'red' ? 420.5 : -40, meter: 7, uninherited: kind === 'red',
        sampleSet: 'soft', sampleIndex: 2, volume: 70, effects: 1,
      });
      const fallback = buildNewTimingRow(kind, Infinity, { ...ctx, activeRedBeatLength: NaN,
        activeRedMeter: NaN, activeSv: -Infinity, sampleIndex: -1, volume: 110, kiai: false });
      expect(fallback).toMatchObject({ time: 0, beatLength: kind === 'red' ? 1000 : -100,
        meter: 4, sampleIndex: 0, volume: 100, effects: 0 });
    }
  });

  it('summarizes common fields across all rows and SV across green rows only', () => {
    const red = point(0, true);
    const green = point(1, false, { beatLength: -50, effects: 8 });
    expect(computeTimingBatchSummary([red, green])).toEqual({
      count: 2, redCount: 1, greenCount: 1, sv: 2, sampleSet: 'normal', sampleIndex: 0, volume: 60, kiai: false,
    });
    expect(computeTimingBatchSummary([red, green, point(1, false, { sampleSet: 'drum', sampleIndex: 2, volume: 30, effects: 1 })]))
      .toEqual({ count: 3, redCount: 1, greenCount: 2, sv: 'mixed', sampleSet: 'mixed',
        sampleIndex: 'mixed', volume: 'mixed', kiai: 'mixed' });
    expect(computeTimingBatchSummary([red]).sv).toBeNull();
    expect(computeTimingBatchSummary([])).toEqual({
      count: 0, redCount: 0, greenCount: 0, sv: null, sampleSet: 'mixed', sampleIndex: 'mixed', volume: 'mixed', kiai: 'mixed',
    });
  });
});

describe('timing panel regressions', () => {
  it('leaves rounded BPM untouched on blur and shows minimal editable BPM/Offset apply buttons after analysis', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const div = document.createElement('div');
    const root = createRoot(div);
    const red = point(-11, true, { beatLength: beatLengthFromBpm(123.456789) });
    const update = vi.fn(), add = vi.fn();
    const pcm = new Float32Array(48000 * 10);
    for (let i = 480; i < pcm.length; i += 24000) pcm[i] = 1;
    const byId = <T extends HTMLElement = HTMLButtonElement>(id: string) =>
      div.querySelector<T>(`[data-testid="${id}"]`);
    try {
      act(() => root.render(createElement(TimingPointsPanel, {
        visible: true, rows: [red], usedIndices: [], previewTime: -1, getCurrentTimeMs: () => 0,
        onSeekToTime: vi.fn(), onAddTiming: add, onRemoveTimings: vi.fn(), onUpdateTimings: update,
        onDragBegin: vi.fn(), onDragEnd: vi.fn(), onSetPreviewTime: vi.fn(), audioOffsetMs: 21,
        getAudioBuffer: () => ({ sampleRate: 48000, duration: 10, numberOfChannels: 1, getChannelData: () => pcm }),
      })));
      act(() => byId('tp-panel-row-r:-11#1')!.click());
      const input = byId<HTMLInputElement>('tp-detail-bpm')!;
      expect(input.value).toBe('123.457');
      act(() => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
      expect(update).not.toHaveBeenCalled();
      act(() => byId('tp-tab-analyzer')!.click());
      await act(async () => byId('ta-run-btn')!.click());
      const bpmEl = byId<HTMLInputElement>('ta-result-bpm');
      const offsetEl = byId<HTMLInputElement>('ta-result-offset');
      expect(bpmEl?.tagName).toBe('INPUT');
      expect(offsetEl?.tagName).toBe('INPUT');
      expect(Number.isFinite(Number(bpmEl?.value))).toBe(true);
      expect(Number(bpmEl?.value)).toBeGreaterThan(0);
      expect(Number.isFinite(Number(offsetEl?.value))).toBe(true);
      expect(byId('ta-apply-update')).toBeTruthy();
      expect(byId('ta-apply-update-sync')).toBeTruthy();
      expect(byId('ta-apply-create')).toBeNull();
      expect(byId('ta-segment-bar')).toBeNull();
      expect(byId('ta-engine-control')).toBeNull();
      expect(byId('ta-mode-control')).toBeNull();
      expect(byId('ta-half-bpm')).toBeNull();
      expect(add).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it('keeps the first red at a conflicting offset, even when the new BPM is more precise', () => {
    const before = point(-11, true);
    const added = point(-11, true, { beatLength: beatLengthFromBpm(123.456789) });
    const rows = [before, point(-11, false), added];
    expect(new ControlPoints(rows).timingPointAt(-11).beatLength).toBe(before.beatLength);
    expect(buildTimingListItems(rows, 'red', -11).filter(i => i.isActiveRed).map(i => i.row)).toEqual([before]);
  });

  it('undoes and redoes the new red and preserving green together without losing BPM precision', () => {
    const data = createEmptyBeatmapData();
    data.timingPoints = [point(0, true), point(50, false, { beatLength: -40 })];
    const model = new EditorBeatmap(data);
    const history = new EditorHistory(model);
    const cp = model.controlPoints;
    const ctx = { activeRedBeatLength: beatLengthFromBpm(123.456789), activeRedMeter: 4,
      activeSv: cp.svAt(100), sampleSet: 'normal' as const, sampleIndex: 0, volume: 60, kiai: false };
    const ops = (['red', 'green'] as const).map(kind =>
      new AddTimingPointCommand(buildNewTimingRow(kind, 100, ctx)));
    applyOpsAsTransaction(history, '应用测速结果', ops);
    expect(cp.svAt(100)).toBe(2.5);
    expect(cp.timingPointAt(100).beatLength).toBe(ctx.activeRedBeatLength);
    history.undo();
    expect(cp.rows).toHaveLength(2);
    expect(history.canUndo).toBe(false);
    history.redo();
    expect(cp.rows).toHaveLength(4);
    expect(cp.svAt(100)).toBe(2.5);
    expect(cp.timingPointAt(100).beatLength).toBe(ctx.activeRedBeatLength);
  });

  it('drops a deleted duplicate when another row takes its occurrence ID', () => {
    const old = buildTimingListItems([point(0, true), point(0, true, { volume: 45 })], 'all');
    const next = buildTimingListItems([old[1].row], 'all');
    const remap = new Map([[old[1].id, next[0].id]]);
    expect(reconcileTimingSelection(next, new Set([old[0].id]), remap)).toEqual(new Set());
    expect(reconcileTimingSelection(next, new Set([old[1].id]), remap)).toEqual(new Set([next[0].id]));
  });

  it('does not create an edit when committing the displayed BPM of a fractional beat', () => {
    const red = point(0, true, { beatLength: 100.1 });
    const [item] = buildTimingListItems([red], 'all');
    expect(buildTimingPointUpdate(red, { bpm: item.bpm! })).toBeNull();
  });

  it('does not rewrite a green beat when committing its current batch SV', () => {
    const green = point(0, false, { beatLength: -114.2 });
    const sv = computeTimingBatchSummary([green]).sv;
    expect(typeof sv).toBe('number');
    expect(buildBatchTimingUpdate([green], { sv: Number(sv) })).toEqual([]);
  });

  it('keeps BPM finite when the reciprocal of a finite positive beat overflows', () => {
    expect(bpmFromBeatLength(Number.MIN_VALUE)).toBe(10000);
  });

  it('saturates SV at its upper bound when a finite negative beat overflows the reciprocal', () => {
    expect(svFromBeatLength(-Number.MIN_VALUE)).toBe(10);
  });

  it('shows only create button when no red line exists and applies edited BPM/Offset', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const div = document.createElement('div');
    const root = createRoot(div);
    const pcm = new Float32Array(48000 * 6);
    for (let i = 0; i < pcm.length; i += 24000) pcm[i] = 1;
    const onAddTiming = vi.fn();
    const byId = <T extends HTMLElement = HTMLButtonElement>(id: string) =>
      div.querySelector<T>(`[data-testid="${id}"]`);
    const setInputValue = (el: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    try {
      act(() => root.render(createElement(TimingPointsPanel, {
        visible: true,
        rows: [],
        usedIndices: [],
        previewTime: -1,
        getCurrentTimeMs: () => 0,
        onSeekToTime: vi.fn(),
        onAddTiming,
        onRemoveTimings: vi.fn(),
        onUpdateTimings: vi.fn(),
        onDragBegin: vi.fn(),
        onDragEnd: vi.fn(),
        onSetPreviewTime: vi.fn(),
        audioOffsetMs: 21,
        getAudioBuffer: () => ({ sampleRate: 48000, duration: 6, numberOfChannels: 1, getChannelData: () => pcm }),
      })));
      act(() => byId('tp-tab-analyzer')!.click());
      await act(async () => byId('ta-run-btn')!.click());
      expect(byId('ta-apply-create')).toBeTruthy();
      expect(byId('ta-apply-update')).toBeNull();
      expect(byId('ta-apply-update-sync')).toBeNull();

      act(() => {
        setInputValue(byId<HTMLInputElement>('ta-result-bpm')!, '140');
        setInputValue(byId<HTMLInputElement>('ta-result-offset')!, '178');
      });
      act(() => byId('ta-apply-create')!.click());
      expect(onAddTiming).toHaveBeenCalledWith('red', 178, {
        bpm: 140,
        preserveSv: false,
        label: '应用测速结果',
      });
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});

describe('red line synchronization', () => {
  const red = point(100, true);
  const green = point(103, false);
  const slider = { id: 's', kind: 'slider' as const, time: 103 };

  it.each([49, 50, 200, 201])('rejects a red moved onto or past a neighbor at %i', time => {
    const rows = [point(0, true), point(200, true), red, point(50, true), point(300, true)];
    expect(buildRedLineSyncPlan(rows, [], red, { ...red, time }))
      .toMatchObject({ hasBoundaryCrossing: true, crossedCount: 1 });
  });

  it('rejects ambiguous same-time reds even for BPM-only sync', () => {
    expect(buildRedLineSyncPlan([red, point(100, true)], [], red, { ...red, beatLength: 400 }))
      .toMatchObject({ hasBoundaryCrossing: true, crossedCount: 1 });
  });

  it('counts each crossing once including rounded times and spinner ends', () => {
    const rows = [red, point(150, false), point(200, true)];
    const objects = [
      { ...slider, time: 150 },
      { id: 'tail', kind: 'spinner' as const, time: 120, endTime: 150 },
      { id: 'both', kind: 'spinner' as const, time: 160, endTime: 170 },
      { ...slider, id: 'outside', time: 200 },
    ];
    expect(buildRedLineSyncPlan(rows, objects, red, { ...red, beatLength: 996 }))
      .toMatchObject({ hasBoundaryCrossing: true, crossedCount: 4 });
  });

  it('checks the lower bound for content before the first red, allowing equality', () => {
    const rows = [red, point(99, false), point(100, false)];
    expect(buildRedLineSyncPlan(rows, [{ ...slider, time: 99 }], red, { ...red, time: 120 }))
      .toMatchObject({ hasBoundaryCrossing: true, crossedCount: 2 });
    expect(buildRedLineSyncPlan([red, green], [slider], red, { ...red, time: 120 }))
      .toMatchObject({ hasBoundaryCrossing: false, crossedCount: 0 });
  });

  it.each([
    [120, 500, 123], [100, 250, 102], [120, 250, 122],
  ])('maps coincident content with offset %i and beat length %i', (time, beatLength, expected) => {
    const plan = buildRedLineSyncPlan([red, green], [slider], red, { ...red, time, beatLength });
    expect(plan.greenUpdates.map(update => update.after.time)).toEqual([expected]);
    expect(plan.objectChanges).toEqual([{ id: 's', time: expected }]);
  });

  it('includes content before the first red and preserves a compressed spinner duration', () => {
    const spinner = { id: 'spin', kind: 'spinner' as const, time: 50, endTime: 51 };
    const plan = buildRedLineSyncPlan([point(-Infinity, true), { ...red }, red, point(50, false)],
      [spinner], red, { ...red, time: -10, beatLength: 1 });
    expect(plan.scope).toEqual({ startTime: -Infinity, endTime: Infinity });
    expect(plan.greenUpdates[0].after.time).toBe(-10);
    expect(plan.objectChanges).toEqual([{ id: 'spin', time: 0, endTime: 1 }]);
  });

  it('counts unchanged members and isolates edits to the original half-open interval', () => {
    const times = [99, 100, 103, 200, 350, NaN];
    const rows = [point(300, true), point(0, true), red, point(200, true), ...times.map(t => point(t, false))];
    const objects = times.map(time => ({ ...slider, id: String(time), time }));
    expect(countRedLineLinkedContent(rows, objects, red)).toEqual({
      scope: { startTime: 100, endTime: 200 }, greenCount: 2, objectCount: 2,
    });
    const plan = buildRedLineSyncPlan(rows, objects, red, { ...red, beatLength: 250 });
    expect([plan.linkedGreenCount, plan.linkedObjectCount]).toEqual([2, 2]);
    expect(plan.greenUpdates.map(update => update.before.time)).toEqual([103]);
    expect(plan.objectChanges).toEqual([{ id: '103', time: 102 }]);
  });

  it.each([Infinity, -Infinity, NaN])('handles non-finite input %s', bad => {
    expect(mapTimeByRedLineChange(bad, red, red)).toBe(0);
    expect(isTimeInRedLineScope(bad, { startTime: -Infinity, endTime: Infinity })).toBe(false);
    for (const invalid of [{ time: bad }, { beatLength: bad }, { beatLength: 0 }, { beatLength: -1 }]) {
      expect(mapTimeByRedLineChange(33, { ...red, ...invalid }, red)).toBe(33);
      expect(mapTimeByRedLineChange(33, red, { ...red, ...invalid })).toBe(33);
    }
  });

  it('undoes and redoes the red, green and object edits as one transaction', () => {
    const data = createEmptyBeatmapData();
    data.timingPoints = [{ ...red }, { ...green }];
    const base = { x: 0, y: 0, newCombo: false, comboOffset: 0,
      hitSound: { whistle: false, finish: false, clap: false },
      hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 0 } } as const;
    data.hitObjects = [
      { ...base, id: 'c', kind: 'circle', time: 103 },
      { ...base, id: 's', kind: 'spinner', time: 110, endTime: 150 },
    ];
    const model = new EditorBeatmap(data);
    const history = new EditorHistory(model);
    const after = buildTimingPointUpdate(red, { time: 200, bpm: 240 })!.after;
    const plan = buildRedLineSyncPlan(model.controlPoints.rows, model.objects, red, after);
    const snapshot = () => ({
      rows: model.controlPoints.rows.map(row => ({ ...row })),
      times: model.objects.map(obj => obj.kind === 'spinner' ? [obj.id, obj.time, obj.endTime] : [obj.id, obj.time]),
    });
    const before = snapshot();
    applyOpsAsTransaction(history, 'Sync red line', [
      new UpdateTimingPointCommand(model.controlPoints.rows[0], after),
      ...plan.greenUpdates.map(u => new UpdateTimingPointCommand(u.before, u.after)),
      new MoveObjectTimesCommand(model, plan.objectChanges),
    ]);
    const applied = snapshot();
    expect(applied.rows).toEqual([after, buildTimingPointUpdate(before.rows[1], { time: 202 })!.after]);
    expect(applied.times).toEqual([['c', 202], ['s', 205, 225]]);
    history.undo();
    expect(snapshot()).toEqual(before);
    expect(history.canUndo).toBe(false);
    history.redo();
    expect(snapshot()).toEqual(applied);
  });

  it('applies timing result to current red line with or without linked green/object sync', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const div = document.createElement('div');
    const root = createRoot(div);
    const pcm = new Float32Array(48000 * 6);
    for (let i = 0; i < pcm.length; i += 24000) pcm[i] = 1;
    const redRow = point(100, true, { beatLength: 500 }); // 120 BPM
    const greenRow = point(300, false, { beatLength: -50 });
    const otherRedRow = point(1000, true, { beatLength: 400 });
    const otherGreenRow = point(1200, false, { beatLength: -80 });
    const hitObjects = [
      { id: 'c1', kind: 'circle' as const, time: 300 },
      { id: 'spin1', kind: 'spinner' as const, time: 400, endTime: 600 },
      { id: 'outside', kind: 'circle' as const, time: 1100 },
    ];
    const onUpdateTimings = vi.fn();
    const byId = <T extends HTMLElement = HTMLButtonElement>(id: string) =>
      div.querySelector<T>(`[data-testid="${id}"]`)!;
    const setInputValue = (el: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };

    try {
      act(() => root.render(createElement(TimingPointsPanel, {
        visible: true,
        rows: [redRow, greenRow, otherRedRow, otherGreenRow],
        hitObjects,
        usedIndices: [],
        previewTime: -1,
        getCurrentTimeMs: () => 0,
        onSeekToTime: vi.fn(),
        onAddTiming: vi.fn(),
        onRemoveTimings: vi.fn(),
        onUpdateTimings,
        onDragBegin: vi.fn(),
        onDragEnd: vi.fn(),
        onSetPreviewTime: vi.fn(),
        getAudioBuffer: () => ({ sampleRate: 48000, duration: 6, numberOfChannels: 1, getChannelData: () => pcm }),
      })));

      act(() => byId('tp-tab-analyzer').click());
      await act(async () => byId('ta-run-btn').click());

      act(() => {
        setInputValue(byId<HTMLInputElement>('ta-result-bpm'), '240');
        setInputValue(byId<HTMLInputElement>('ta-result-offset'), '150');
      });

      act(() => byId('ta-apply-update-sync').click());
      expect(onUpdateTimings).toHaveBeenCalledTimes(1);
      const [updates1, label1, objChanges1] = onUpdateTimings.mock.calls[0];
      expect(label1).toBe('应用测速结果');
      expect(updates1).toHaveLength(2);
      expect(updates1[0].before).toBe(redRow);
      expect(updates1[0].after.time).toBe(150);
      expect(updates1[0].after.beatLength).toBe(250);
      expect(updates1[1].before).toBe(greenRow);
      expect(updates1[1].after.time).toBe(250);
      expect(objChanges1).toEqual([
        { id: 'c1', time: 250 },
        { id: 'spin1', time: 300, endTime: 400 },
      ]);

      act(() => byId('ta-apply-update').click());
      expect(onUpdateTimings).toHaveBeenCalledTimes(2);
      const [updates2, label2, objChanges2] = onUpdateTimings.mock.calls[1];
      expect(label2).toBe('应用测速结果');
      expect(updates2).toHaveLength(1);
      expect(updates2[0].before).toBe(redRow);
      expect(updates2[0].after.time).toBe(150);
      expect(updates2[0].after.beatLength).toBe(250);
      expect(objChanges2).toBeUndefined();

      // Only the spinner tail crosses the next red (150 + 500 * 2).
      act(() => setInputValue(byId<HTMLInputElement>('ta-result-bpm'), '60'));
      act(() => byId('ta-apply-update-sync').click());
      expect(onUpdateTimings).toHaveBeenCalledTimes(2);
      expect(div.textContent).toMatch(/越界.*仅更新当前红线.*相邻红线/);
      act(() => byId('ta-apply-update').click());
      expect(onUpdateTimings).toHaveBeenCalledTimes(3);
      expect(onUpdateTimings.mock.calls[2][0]).toHaveLength(1);
      expect(onUpdateTimings.mock.calls[2][2]).toBeUndefined();
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it('supports Ctrl+A to select filtered timing points and Delete to remove them (ignoring inputs)', () => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const div = document.createElement('div');
    const root = createRoot(div);
    const redRow = point(100, true, { beatLength: 500 });
    const greenRow1 = point(200, false, { beatLength: -100 });
    const greenRow2 = point(400, false, { beatLength: -50 });
    const onRemoveTimings = vi.fn();
    const byId = <T extends HTMLElement = HTMLButtonElement>(id: string) =>
      div.querySelector<T>(`[data-testid="${id}"]`)!;

    try {
      act(() => root.render(createElement(TimingPointsPanel, {
        visible: true,
        rows: [redRow, greenRow1, greenRow2],
        usedIndices: [],
        previewTime: -1,
        getCurrentTimeMs: () => 0,
        onSeekToTime: vi.fn(),
        onAddTiming: vi.fn(),
        onRemoveTimings,
        onUpdateTimings: vi.fn(),
        onDragBegin: vi.fn(),
        onDragEnd: vi.fn(),
        onSetPreviewTime: vi.fn(),
      })));

      act(() => byId('tp-filter-green').click());
      const panel = byId<HTMLDivElement>('timing-points-panel');

      act(() => {
        panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
      });

      const greenRows = div.querySelectorAll('[data-testid^="tp-panel-row-g:"]');
      expect(greenRows).toHaveLength(2);
      expect(Array.from(greenRows).every((el) => el.getAttribute('aria-selected') === 'true')).toBe(true);

      act(() => {
        panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
      });
      expect(onRemoveTimings).toHaveBeenCalledTimes(1);
      expect(onRemoveTimings.mock.calls[0][0]).toEqual([greenRow1, greenRow2]);

      // Inside an input element, Ctrl+A / Delete must not trigger panel actions.
      const svInput = byId<HTMLInputElement>('tp-batch-sv-input');
      act(() => {
        svInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
      });
      expect(onRemoveTimings).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});
