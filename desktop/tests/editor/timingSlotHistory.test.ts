import { expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { AddTimingPointCommand, MoveGreenTimingCommand, RemoveTimingPointCommand, UpdateTimingPointCommand } from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';

function row(id: string, time = 50, red = false): TimingPointRow {
  return { id, time, beatLength: red ? 500 : -100, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: red, effects: 0 };
}

it('uses same-colour slots only for structural edits and includes both ends of a move', () => {
  const a = row('a'), b = row('a', 75, true);
  expect(new AddTimingPointCommand(a).conflictKeys).toContain('timing-slot:g:50');
  expect(new RemoveTimingPointCommand(b).conflictKeys).toContain('timing-slot:r:75');
  expect(new UpdateTimingPointCommand(a, b).conflictKeys).toEqual(expect.arrayContaining(['timing:a', 'timing-slot:g:50', 'timing-slot:r:75']));
  expect(new UpdateTimingPointCommand(a, { ...a, volume: 70 }).conflictKeys).toEqual(['timing:a']);
});

it.each([50, 75])('prunes a conflicting move at %i but restores other rows in the transaction', time => {
  const before = row('moving'), other = row('other', 100);
  const bm = new EditorBeatmap({ ...createEmptyBeatmapData(), timingPoints: [row('red', 50, true), before, row('peer'), other] });
  const history = new EditorHistory(bm);
  history.execute(new MoveGreenTimingCommand([
    { before, after: { ...before, time: 75 } }, { before: other, after: { ...other, time: 125 } },
  ], new Map(), new Map()));
  history.invalidateConflictingCommands(new Set(['timing-slot:g:' + time]));
  expect(history.undo().applied).toBe(true);
  expect(bm.getTimingPointById('moving')!.time).toBe(75);
  expect(bm.getTimingPointById('other')!.time).toBe(100);
});

it('uses the original slot for repeated undo and ignores unrelated red group conflicts', () => {
  const a = row('first'), b = row('last');
  const bm = new EditorBeatmap({ ...createEmptyBeatmapData(), timingPoints: [row('red', 50, true), a, b] });
  const history = new EditorHistory(bm);
  history.execute(new RemoveTimingPointCommand(a));
  history.invalidateConflictingCommands(new Set(['timing-slot:r:50']));
  for (let i = 0; i < 2; i++) {
    expect(history.undo().applied).toBe(true);
    expect(bm.data.timingPoints.map(r => r.id)).toEqual(['red', 'first', 'last']);
    expect(bm.controlPoints.slotIndexOf({ ...b, time: 80 })).toBe(-1);
    history.redo();
  }
});
