import { expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { HitSoundEventTable } from '@/editor/hitsound/eventTable';
import { EditorHistory } from '@/editor/history/history';
import { AddTimingPointCommand, MoveGreenTimingCommand, RemoveTimingPointCommand } from '@/editor/history/commands';
import { createProjectFile, parseProjectFile, serializeProjectFile } from '@/editor/persistence/projectFile';
import { layoutTimingMarkers, timingMarkerKey } from '@/editor/timeline/timingMarkers';
import { applyMidiTrackToExport } from '@/editor/midi/midiExport';
import { DEFAULT_MIDI_TRACK } from '@/editor/midi/midiTrack';
import { createSlider } from '@/editor/objects/hitObject';

const green = (id: string, time = 100) => ({ id, time, beatLength: NaN, meter: 4, sampleSet: 'normal' as const,
  sampleIndex: 2, volume: 80, uninherited: false, effects: 0 });
const model = (...ids: string[]) => new EditorBeatmap({ ...createEmptyBeatmapData(), timingPoints: ids.map(id => green(id)) });

it.each([{ stackLeniency: 0.1 }, { audioFilename: 'new.mp3' }])('dispatches only General and refreshes both subscribers once (%o)', patch => {
  vi.useFakeTimers();
  const bm = model();
  const derived = new EditorDerivedState(bm);
  const table = new HitSoundEventTable(bm, derived);
  const refresh = vi.fn(), events = vi.fn();
  bm.subscribe(events);
  table.subscribe(refresh);
  const before = derived.revision;
  try {
    bm.setGeneralSettings(patch);
    vi.runAllTimers();
    expect(events.mock.calls).toEqual([[{ type: 'general-changed' }]]);
    expect(derived.revision).toBe(before + 1);
    expect(refresh).toHaveBeenCalledOnce();
  } finally { table.dispose(); derived.dispose(); vi.useRealTimers(); }
});

it('round trips inherited NaN including legacy JSON null', () => {
  const file = createProjectFile({ beatmap: model('a').data, formatVersion: 14, sampleMap: {} });
  for (const text of [serializeProjectFile(file), JSON.stringify(file)]) {
    expect(parseProjectFile(text).beatmap.timingPoints[0].beatLength).toBeNaN();
  }
});

it.each([NaN, Infinity, -Infinity])('rejects nonfinite red beat length %s', beatLength => {
  const file = createProjectFile({ beatmap: model('a').data, formatVersion: 14, sampleMap: {} });
  Object.assign(file.beatmap.timingPoints[0], { beatLength, uninherited: true });
  expect(() => serializeProjectFile(file)).toThrow();
  expect(() => parseProjectFile(JSON.stringify(file))).toThrow();
});

it('does not record an unsuccessful removal', () => {
  const bm = model();
  expect(bm.removeTimingPointById('absent')).toBe(false);
  expect(bm.timingRemovalVersion('absent')).toBe(0);
});

it('prunes evicted versions while retaining grouped and batched undo references until clear', () => {
  const bm = model('a', 'b', 'c');
  const h = new EditorHistory(bm, 2);
  const remove = (id: string) => new RemoveTimingPointCommand(green(id));
  h.begin();
  h.execute(remove('a'));
  h.end();
  h.executeBatch([remove('b'), remove('c')]);
  expect(bm.timingRemovalVersion('a')).toBe(0);
  expect(h.undo().applied).toBe(true);
  expect(h.undo().applied).toBe(true);
  h.clear();
  expect(bm.timingRemovalVersion('b')).toBe(0);
});

it('prunes discarded redo but keeps the new deletion even within a transaction', () => {
  const bm = model('a');
  const h = new EditorHistory(bm);
  h.execute(new AddTimingPointCommand(green('b')));
  h.undo();
  h.begin();
  h.execute(new RemoveTimingPointCommand(green('a')));
  h.end();
  expect(bm.timingRemovalVersion('b')).toBe(0);
  expect(h.undo().applied).toBe(true);
});

it('moves same-slot rows in a single diff per direction without per-row scans and restores original order', () => {
  const bm = model('a', 'b', 'c', 'd');
  const rows = bm.data.timingPoints;
  const events = vi.fn();
  bm.subscribe(events);
  const scan = vi.spyOn(bm.controlPoints, 'slotIndexOf');
  const move = new MoveGreenTimingCommand(['c','a'].map(id => ({ before: green(id), after: green(id, 200) })), new Map(), new Map());
  move.do(bm);
  expect(events).toHaveBeenCalledOnce();
  expect(events.mock.calls[0][0].orderedIds).toEqual(new Set(['a','c']));
  expect(rows.map(r => r.id)).toEqual(['b','d','c','a']);
  move.undo(bm);
  expect(events).toHaveBeenCalledTimes(2);
  expect(scan).not.toHaveBeenCalled();
  expect(rows).toBe(bm.controlPoints.rows);
  expect(rows.map(r => r.id)).toEqual(['a','b','c','d']);
});

it('separates same-slot marker identities while preserving mark keys', () => {
  const markers = layoutTimingMarkers([green('a'), green('b')], { toX: t => t, measure: () => 10, viewW: 400 });
  expect(markers.map(m => timingMarkerKey(m.row))).toEqual(['g|100','g|100']);
  expect(markers.map(m => m.id)).toEqual(['a','b']);
});

it.each([false, true])('preserves normal/addition slider companions with distinct body banks (%s)', async different => {
  const bm = createEmptyBeatmapData();
  bm.timingPoints = [{ ...green('r', 0), uninherited: true, beatLength: 500 }];
  const slider = createSlider({ time: 1000, x: 0, y: 0, pixelLength: 100, curvePoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }] });
  slider.edgeSets = [{ normalSet: 'soft', additionSet: 'drum' }];
  Object.assign(slider.hitSample, { normalSet: different ? 'normal' : 'soft', additionSet: different ? 'soft' : 'drum',
    normalSetInherit: false, additionSetInherit: false });
  bm.hitObjects = [slider];
  const names = [slider.hitSample.normalSet + '-sliderslide', slider.hitSample.normalSet + '-slidertick',
    slider.hitSample.additionSet + '-sliderwhistle', 'soft-hitnormal', 'drum-hitclap'];
  for (const name of names) bm.sampleFiles[name + '2'] = { kind: 'embedded', filename: name + '2.wav' };
  const { files, report } = await applyMidiTrackToExport({
    beatmap: bm, externalUsedIndices: new Set([1]), track: { ...DEFAULT_MIDI_TRACK, exportMode: 'free-slot',
      notes: [{ id: 'n', time: 1000, length: 100, pitch: 60, velocity: 1 }] },
    render: async () => ({ sampleRate: 44100, channels: [new Float32Array([1])] }),
    loadBase: async () => null, loadExistingEmbedded: async () => Uint8Array.of(7),
  });
  for (const name of names) expect(files.get(name + report.uniqueIndicesUsed[0] + '.wav'), name).toEqual(Uint8Array.of(7));
});

it('never retargets an open popover to the neighbour after deletion', async () => {
  const { resolveTimingPopover } = await import('@/editor/timeline/timingMarkers');
  const bm = model('a', 'b');
  const target = { rowId: 'b', key: 'g|100' };
  expect(resolveTimingPopover(bm, target)?.id).toBe('b');
  bm.removeTimingPointById('b');
  expect(resolveTimingPopover(bm, target)).toBeNull();
  expect(resolveTimingPopover(bm, { key: 'g|100' })?.id).toBe('a');
});

it('uses the original +6 ms group when another MIDI anchor lands on the body query', async () => {
  const { createCircle } = await import('@/editor/objects/hitObject');
  const bm = createEmptyBeatmapData();
  bm.timingPoints = [{ ...green('r', 0), uninherited: true, beatLength: 500, sampleIndex: 0 },
    { ...green('g', 1006), sampleIndex: 3 }];
  bm.hitObjects = [createSlider({ time: 1000, x: 0, y: 0, pixelLength: 100, curvePoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }),
    createCircle({ x: 0, y: 0, time: 1001 })];
  Object.assign(bm.hitObjects[0].hitSample, { normalSet: 'drum', normalSetInherit: false });
  bm.sampleFiles['drum-slidertick3'] = { kind: 'embedded', filename: 'tick.wav' };
  const { files } = await applyMidiTrackToExport({
    beatmap: bm, externalUsedIndices: new Set([1]), track: { ...DEFAULT_MIDI_TRACK, exportMode: 'free-slot',
      notes: [1000, 1001].map((time,i) => ({ id: String(i), time, length: 100, pitch: 60+i, velocity: 1 })) },
    render: async () => ({ sampleRate: 44100, channels: [new Float32Array([1])] }),
    loadBase: async () => null, loadExistingEmbedded: async () => Uint8Array.of(7),
  });
  const atBody = new EditorBeatmap(bm).controlPoints.samplePointAt(1006, bm.general);
  if (atBody.sampleIndex !== 3) expect(files.get('drum-slidertick' + atBody.sampleIndex + '.wav')).toEqual(Uint8Array.of(7));
});

it('drops removal versions from a failed batch without losing retained undo', () => {
  const bm = model('a');
  const h = new EditorHistory(bm);
  h.execute(new RemoveTimingPointCommand(green('a')));
  expect(() => h.executeBatch([new AddTimingPointCommand(green('tmp')), {
    label: 'fail', do() { throw new Error('abort'); }, undo() {},
  }])).toThrow('abort');
  expect(bm.timingRemovalVersion('tmp')).toBe(0);
  expect(h.undo().applied).toBe(true);
});
