import { expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { sampleFileKey } from '@/editor/hitsound/beatmapSamples';
import { applyMidiTrackToExport } from '@/editor/midi/midiExport';
import { DEFAULT_MIDI_TRACK } from '@/editor/midi/midiTrack';
import { createCircle, createSlider } from '@/editor/objects/hitObject';

function slider(time: number) {
  return createSlider({ time, x: 0, y: 0, pixelLength: 100, curvePoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }] });
}

function fixture() {
  const bm = createEmptyBeatmapData();
  bm.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 3,
    volume: 80, uninherited: true, effects: 0 }];
  return bm;
}

const note = (time: number) => ({ id: String(time), time, length: 100, pitch: 60, velocity: 1 });
const pcm = async () => ({ sampleRate: 44100, channels: [new Float32Array([1])] });

it.each([4, 0])('isolates +6ms slider ticks from group 3 and group %i while rendering one chord', async second => {
  const bm = fixture();
  bm.timingPoints.push({ ...bm.timingPoints[0], time: 3006, sampleIndex: second, uninherited: false, beatLength: -100 });
  bm.hitObjects = [1000, 3000].flatMap(time => {
    const circle = createCircle({ x: 0, y: 0, time: time + 1 });
    circle.hitSample.customIndex = 5;
    return [slider(time), circle];
  });
  for (const index of [3, second, 5].filter(Boolean)) {
    bm.sampleFiles['normal-slidertick' + index] = { kind: 'embedded', filename: index + '.wav' };
  }
  const render = vi.fn(pcm);
  const { files, report } = await applyMidiTrackToExport({
    beatmap: bm, externalUsedIndices: new Set([1]),
    track: { ...DEFAULT_MIDI_TRACK, exportMode: 'free-slot', notes: [1001, 3001].map(note) },
    render, loadBase: async () => null, loadExistingEmbedded: async filename => Uint8Array.of(parseInt(filename, 10)),
  });
  expect(report.anchorsApplied).toBe(2);
  expect(report.chordsRendered).toBe(1);
  expect(render).toHaveBeenCalledOnce();
  const cp = new EditorBeatmap(bm).controlPoints;
  const [a, b] = [1006, 3006].map(time => cp.samplePointAt(time, bm.general).sampleIndex);
  expect.soft(a).not.toBe(b);
  expect.soft(report.uniqueIndicesUsed).toEqual([a, b]);
  const wav = files.get('normal-hitwhistle' + a + '.wav');
  expect(wav).toBeDefined();
  expect(files.get('normal-hitwhistle' + b + '.wav')).toEqual(wav);
  expect(files.get('normal-slidertick' + a + '.wav')).toEqual(Uint8Array.of(3));
  expect(files.get('normal-slidertick' + b + '.wav')).toEqual(second ? Uint8Array.of(second) : undefined);
});

it('preserves group 3 slider body companions on an isolated MIDI head without inserting a +6ms green line', async () => {
  const bm = fixture();
  bm.hitObjects = [slider(1000)];
  bm.sampleFiles['normal-slidertick3'] = { kind: 'embedded', filename: '3.wav' };
  const { files, report } = await applyMidiTrackToExport({
    beatmap: bm, track: { ...DEFAULT_MIDI_TRACK, exportMode: 'free-slot', notes: [note(1000)] },
    render: pcm, loadBase: async () => null, loadExistingEmbedded: async () => Uint8Array.of(3),
  });
  const cp = new EditorBeatmap(bm).controlPoints;
  const idx = report.uniqueIndicesUsed[0];
  expect(cp.samplePointAt(1005, bm.general).sampleIndex).toBe(idx);
  expect(cp.samplePointAt(1006, bm.general).sampleIndex).toBe(idx);
  expect(bm.timingPoints.find(t => !t.uninherited && t.time === 1006)).toBeUndefined();
  expect(files.get(sampleFileKey('normal', 'slidertick', idx) + '.wav')).toEqual(Uint8Array.of(3));
});

it('protects a colliding MIDI query even when the head already switched to the same slot', async () => {
  const bm = fixture();
  bm.hitObjects = [slider(1000), createCircle({ x: 0, y: 0, time: 1001 })];
  const { report } = await applyMidiTrackToExport({
    beatmap: bm, track: { ...DEFAULT_MIDI_TRACK, exportMode: 'free-slot', notes: [1000, 1001].map(note) },
    render: pcm, loadBase: async () => null,
  });
  expect(report.anchorsApplied).toBe(2);
  expect(report.uniqueIndicesUsed).toHaveLength(1);
  const cp = new EditorBeatmap(bm).controlPoints;
  expect(cp.samplePointAt(1006, bm.general).sampleIndex).toBe(report.uniqueIndicesUsed[0]);
});
