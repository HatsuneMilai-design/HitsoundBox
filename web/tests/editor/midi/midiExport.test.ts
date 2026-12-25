import { describe, expect, it, vi } from 'vitest';
import { createEmptyBeatmapData, type EditorBeatmapData, type Slider } from '@/editor/beatmap/types';
import { ControlPoints } from '@/editor/beatmap/controlPoints';
import { saveMidiTrack } from '@/editor/midi/midiStore';
import { RAW_MIDI_MIX, createMidiMixFromPreset } from '@/editor/midi/midiMixer';
import { applyMidiTrackToExport, bakeMultiDifficultyMidi, createMidiBaseSampleLoader } from '@/editor/midi/midiExport';
import { encodeWav } from '@/workshop/pcm';
import type { PcmAudio } from '@/editor/midi/midiRender';
import {
  DEFAULT_MIDI_TRACK,
  addNote,
  addSynthChannel,
  resolveMidiChannels,
  toggleSynthChannelEnabled,
  type MidiTrack,
} from '@/editor/midi/midiTrack';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';

function makeBeatmap(): EditorBeatmapData {
  const bm = createEmptyBeatmapData();
  bm.timingPoints = [
    {
      time: 0,
      beatLength: 500,
      meter: 4,
      sampleSet: 'normal',
      sampleIndex: 0,
      volume: 100,
      uninherited: true,
      effects: 0,
    },
  ];
  return bm;
}

function fakePcm(val = 0.25): PcmAudio {
  return {
    sampleRate: 44100,
    channels: [new Float32Array([val, val, 0, 0]), new Float32Array([val, val, 0, 0])],
  };
}

function makeTrack(patch: Partial<MidiTrack>): MidiTrack {
  return { ...DEFAULT_MIDI_TRACK, ...patch };
}

describe('applyMidiTrackToExport', () => {
  it('keeps original order at equal distance and prefers playable anchors at the 10 ms boundary', async () => {
    const beatmap = makeBeatmap();
    beatmap.hitObjects = [1010, 990, 1000, 1010].map(time => createCircle({ x: 100, y: 100, time }));
    beatmap.hitObjects[2].hitSample.rawFilename = 'custom.wav';
    const render = vi.fn(async () => fakePcm());
    const res = await applyMidiTrackToExport({
      beatmap, render, loadBase: async () => fakePcm(),
      track: makeTrack({ exportMode: 'mount', mountBank: 'soft', mountName: 'hitnormal',
        notes: [1000, 1021].map(time => ({ id: String(time), time, length: 200, pitch: 60, velocity: 0.8 })),
      }),
    });
    expect(res.report.matchedNotes).toBe(1);
    expect(res.report.unmatchedNotes).toBe(1);
    expect(res.beatmap.hitObjects.map(obj => obj.hitSample.normalSet)).toEqual(['soft', 'normal', 'normal', 'normal']);
  });

  it('1. mount mode binds circle customIndex >= 1, mixes base, and clears stale raw', async () => {
    const bm = makeBeatmap();
    bm.hitObjects = [
      createCircle({ x: 100, y: 100, time: 1000, raw: { hitSample: '0:0:0:0:' } }),
    ];

    const loadBase = vi.fn(async () => fakePcm(0.1));
    const render = vi.fn(async (_notes, _anchor, base) => {
      expect(base).not.toBeNull();
      return fakePcm(0.4);
    });

    const res = await applyMidiTrackToExport({
      beatmap: bm,
      track: makeTrack({
        exportMode: 'mount',
        mountBank: 'soft',
        mountName: 'hitnormal',
        notes: [{ id: 'n1', time: 1004, length: 200, pitch: 60, velocity: 0.8 }],
      }),
      render,
      loadBase,
    });

    expect(loadBase).toHaveBeenCalledWith('soft', 'hitnormal', 0, 1000);
    expect(render).toHaveBeenCalledTimes(1);
    const circle = res.beatmap.hitObjects[0];
    expect(circle.hitSample.customIndex).toBe(0);
    expect(circle.hitSample.normalSet).toBe('soft');
    expect(circle.hitSample.normalSetInherit).toBe(false);
    expect(circle.raw).toBeUndefined();
    expect(new ControlPoints(res.beatmap.timingPoints).samplePointAt(1005).sampleIndex).toBe(1);
    expect(res.files.has('soft-hitnormal.wav')).toBe(true);
    expect(res.beatmap.sampleFiles['soft-hitnormal']).toEqual({
      kind: 'embedded',
      filename: 'soft-hitnormal.wav',
    });
  });

  it('2. mount mode on slider head inserts green line at headTime and restores at tail without +7ms line', async () => {
    const bm = makeBeatmap();
    bm.timingPoints[0].sampleIndex = 1; // index 1 occupied -> expect index 2
    bm.hitObjects = [
      createSlider({
        x: 120,
        y: 120,
        time: 2000,
        pixelLength: 100,
        curvePoints: [
          { x: 120, y: 120 },
          { x: 220, y: 120 },
        ],
        raw: { hitSample: '0:0:0:0:', edgeSounds: '0|0', edgeSets: '0:0|0:0' },
      }),
    ];

    const res = await applyMidiTrackToExport({
      beatmap: bm,
      track: makeTrack({
        exportMode: 'mount',
        mountBank: 'auto',
        mountName: 'hitnormal',
        notes: [{ id: 'n1', time: 2000, length: 250, pitch: 64, velocity: 0.7 }],
      }),
      render: async () => fakePcm(),
      loadBase: async () => fakePcm(0.1),
    });

    const greens = res.beatmap.timingPoints.filter((t) => !t.uninherited);
    expect(greens.find((t) => t.time === 2000)?.sampleIndex).toBe(2);
    expect(greens.find((t) => t.time === 2007)).toBeUndefined();
    expect(greens).toHaveLength(2);
    expect(greens[1].time).toBeGreaterThan(2007);
    expect(greens[1].sampleIndex).toBe(1);
    expect((res.beatmap.hitObjects[0] as Slider).raw).toBeUndefined();
    expect(res.files.has('normal-hitnormal2.wav')).toBe(true);
  });

  it('3. free-slot mode picks first unused addition in whistle -> clap -> finish order without mixing', async () => {
    const bm = makeBeatmap();
    bm.hitObjects = [
      createCircle({
        x: 100,
        y: 100,
        time: 1000,
        hitSound: { whistle: false, finish: false, clap: false },
      }),
      createCircle({
        x: 150,
        y: 100,
        time: 2000,
        hitSound: { whistle: true, finish: false, clap: false },
      }),
      createCircle({
        x: 200,
        y: 100,
        time: 3000,
        hitSound: { whistle: true, finish: false, clap: true },
      }),
    ];

    const loadBase = vi.fn(async () => fakePcm());
    const res = await applyMidiTrackToExport({
      beatmap: bm,
      track: makeTrack({
        exportMode: 'free-slot',
        notes: [
          { id: 'a', time: 1000, length: 200, pitch: 60, velocity: 0.8 },
          { id: 'b', time: 2000, length: 200, pitch: 62, velocity: 0.8 },
          { id: 'c', time: 3000, length: 200, pitch: 64, velocity: 0.8 },
        ],
      }),
      render: async () => fakePcm(),
      loadBase,
    });

    expect(loadBase).not.toHaveBeenCalled();
    expect(res.beatmap.hitObjects[0].hitSound.whistle).toBe(true);
    expect(res.beatmap.hitObjects[1].hitSound.clap).toBe(true);
    expect(res.beatmap.hitObjects[2].hitSound.finish).toBe(true);
    expect(res.files.has('normal-hitwhistle.wav')).toBe(true);
    expect(res.files.has('normal-hitclap2.wav')).toBe(true);
    expect(res.files.has('normal-hitfinish3.wav')).toBe(true);
    expect(res.report.freeSlotAnchors).toBe(3);
    expect(res.report.freeSlotFallbacks).toBe(0);
  });

  it('4. free-slot falls back to mount (auto + hitnormal) when whistle/clap/finish are all occupied', async () => {
    const bm = makeBeatmap();
    bm.hitObjects = [
      createCircle({
        x: 100,
        y: 100,
        time: 1000,
        hitSound: { whistle: true, finish: true, clap: true },
      }),
    ];

    const loadBase = vi.fn(async () => fakePcm(0.2));
    const res = await applyMidiTrackToExport({
      beatmap: bm,
      track: makeTrack({
        exportMode: 'free-slot',
        notes: [{ id: 'a', time: 1000, length: 200, pitch: 60, velocity: 0.8 }],
      }),
      render: async () => fakePcm(),
      loadBase,
    });

    expect(loadBase).toHaveBeenCalledWith('normal', 'hitnormal', 0, 1000);
    expect(res.files.has('normal-hitnormal.wav')).toBe(true);
    expect(res.report.freeSlotFallbacks).toBe(1);
    expect(res.report.mountAnchors).toBe(1);
  });

  it('5. groups multiple notes within |Δt| <= 10ms of the anchor into one chord', async () => {
    const bm = makeBeatmap();
    bm.hitObjects = [createCircle({ x: 100, y: 100, time: 1000 })];

    const render = vi.fn(async (notes) => {
      expect(notes).toHaveLength(3);
      return fakePcm();
    });

    const res = await applyMidiTrackToExport({
      beatmap: bm,
      track: makeTrack({
        notes: [
          { id: 'c1', time: 990, length: 200, pitch: 60, velocity: 0.8 },
          { id: 'c2', time: 1000, length: 200, pitch: 64, velocity: 0.8 },
          { id: 'c3', time: 1010, length: 200, pitch: 67, velocity: 0.8 },
        ],
      }),
      render,
      loadBase: async () => null,
    });

    expect(render).toHaveBeenCalledTimes(1);
    expect(res.report.matchedNotes).toBe(3);
    expect(res.report.chordsRendered).toBe(1);
    expect(res.report.anchorsApplied).toBe(1);
  });

  it('6. deduplicates identical chord signatures to reuse one customIndex and render once', async () => {
    const bm = makeBeatmap();
    bm.hitObjects = [
      createCircle({ x: 100, y: 100, time: 1000 }),
      createCircle({ x: 200, y: 100, time: 2000 }),
      createCircle({ x: 300, y: 100, time: 3000 }),
    ];

    const render = vi.fn(async () => fakePcm());
    const res = await applyMidiTrackToExport({
      beatmap: bm,
      track: makeTrack({
        notes: [
          // Identical C-major chord at 1000 and 2000
          { id: 'a1', time: 1000, length: 200, pitch: 60, velocity: 0.8 },
          { id: 'a2', time: 1005, length: 200, pitch: 64, velocity: 0.8 },
          { id: 'b1', time: 2000, length: 200, pitch: 60, velocity: 0.8 },
          { id: 'b2', time: 2005, length: 200, pitch: 64, velocity: 0.8 },
          // Different chord at 3000
          { id: 'c1', time: 3000, length: 200, pitch: 67, velocity: 0.8 },
        ],
      }),
      render,
      loadBase: async () => null,
    });

    expect(render).toHaveBeenCalledTimes(2);
    expect(res.beatmap.hitObjects.map((o) => o.hitSample.customIndex)).toEqual([0, 0, 0]);
    const cp = new ControlPoints(res.beatmap.timingPoints);
    expect(cp.samplePointAt(1005).sampleIndex).toBe(1);
    expect(cp.samplePointAt(2005).sampleIndex).toBe(1);
    expect(cp.samplePointAt(3005).sampleIndex).toBe(2);
    expect(res.beatmap.timingPoints.filter((t) => !t.uninherited && t.time === 2000)).toHaveLength(0);
    expect(res.report.chordsRendered).toBe(2);
    expect(res.report.uniqueIndicesUsed).toEqual([1, 2]);
  });

  it('7. skips unmatched notes outside 10ms tolerance', async () => {
    const bm = makeBeatmap();
    bm.hitObjects = [createCircle({ x: 100, y: 100, time: 1000 })];

    const res = await applyMidiTrackToExport({
      beatmap: bm,
      track: makeTrack({
        notes: [{ id: 'far', time: 1015, length: 200, pitch: 60, velocity: 0.8 }],
      }),
      render: async () => fakePcm(),
      loadBase: async () => null,
    });

    expect(res.report.matchedNotes).toBe(0);
    expect(res.report.unmatchedNotes).toBe(1);
    expect(res.files.size).toBe(0);
  });

  it('8. skips spinner anchors and counts skippedSpinners', async () => {
    const bm = makeBeatmap();
    bm.hitObjects = [createSpinner({ time: 1500, endTime: 2500 })];

    const res = await applyMidiTrackToExport({
      beatmap: bm,
      track: makeTrack({
        notes: [{ id: 'sp', time: 1500, length: 200, pitch: 60, velocity: 0.8 }],
      }),
      render: async () => fakePcm(),
      loadBase: async () => null,
    });

    expect(res.report.skippedSpinners).toBe(1);
    expect(res.report.unmatchedNotes).toBe(1);
    expect(res.report.anchorsApplied).toBe(0);
    expect(res.files.size).toBe(0);
  });

  it('9. skips objects with sampleRef or rawFilename without mutating them', async () => {
    const bm = makeBeatmap();
    bm.hitObjects = [
      createCircle({
        x: 100,
        y: 100,
        time: 1000,
        hitSample: {
          normalSet: 'normal',
          additionSet: 'normal',
          customIndex: 0,
          volume: 0,
          sampleRef: { kind: 'library', entryKey: '/sounds|foo.wav' },
        },
      }),
      createCircle({
        x: 200,
        y: 100,
        time: 2000,
        hitSample: {
          normalSet: 'normal',
          additionSet: 'normal',
          customIndex: 0,
          volume: 0,
          rawFilename: 'custom.wav',
        },
      }),
    ];

    const res = await applyMidiTrackToExport({
      beatmap: bm,
      track: makeTrack({
        notes: [
          { id: 'n1', time: 1000, length: 200, pitch: 60, velocity: 0.8 },
          { id: 'n2', time: 2000, length: 200, pitch: 62, velocity: 0.8 },
        ],
      }),
      render: async () => fakePcm(),
      loadBase: async () => null,
    });

    expect(res.report.skippedCustomSampleObjects).toBe(2);
    expect(res.report.unmatchedNotes).toBe(2);
    expect(res.report.anchorsApplied).toBe(0);
    expect(res.files.size).toBe(0);
  });

  it('10. empty MIDI track is a pure no-op', async () => {
    const bm = makeBeatmap();
    const render = vi.fn(async () => fakePcm());
    const res = await applyMidiTrackToExport({
      beatmap: bm,
      track: makeTrack({ notes: [] }),
      render,
      loadBase: async () => null,
    });

    expect(render).not.toHaveBeenCalled();
    expect(res.files.size).toBe(0);
    expect(res.report.totalNotes).toBe(0);
    expect(res.report.anchorsApplied).toBe(0);
  });

  it('11. report counts accurately combine matched, skipped, fallbacks, and indices', async () => {
    const bm = makeBeatmap();
    bm.hitObjects = [
      createCircle({ x: 100, y: 100, time: 1000 }),
      createSpinner({ time: 2000, endTime: 2500 }),
      createCircle({
        x: 200,
        y: 100,
        time: 3000,
        hitSample: {
          normalSet: 'normal',
          additionSet: 'normal',
          customIndex: 0,
          volume: 0,
          rawFilename: 'keep.wav',
        },
      }),
    ];

    const res = await applyMidiTrackToExport({
      beatmap: bm,
      track: makeTrack({
        notes: [
          { id: 'ok', time: 1000, length: 180, pitch: 60, velocity: 0.8 },
          { id: 'spin', time: 2000, length: 180, pitch: 62, velocity: 0.8 },
          { id: 'raw', time: 3000, length: 180, pitch: 64, velocity: 0.8 },
          { id: 'miss', time: 4000, length: 180, pitch: 65, velocity: 0.8 },
        ],
      }),
      render: async () => fakePcm(),
      loadBase: async () => null,
    });

    expect(res.report).toEqual({
      totalNotes: 4,
      matchedNotes: 1,
      unmatchedNotes: 3,
      chordsRendered: 1,
      anchorsApplied: 1,
      mountAnchors: 1,
      freeSlotAnchors: 0,
      freeSlotFallbacks: 0,
      skippedSpinners: 1,
      skippedCustomSampleObjects: 1,
      uniqueIndicesUsed: [1],
      warnings: expect.any(Array),
    });
  });

  it('12. 0-synth track and all-disabled channels produce zero beatmap mutations on export', async () => {
    const bmZero = makeBeatmap();
    bmZero.hitObjects = [createCircle({ x: 100, y: 100, time: 1000 })];
    const renderZero = vi.fn(async () => fakePcm());

    const resZero = await applyMidiTrackToExport({
      beatmap: bmZero,
      track: { ...DEFAULT_MIDI_TRACK, channels: [], activeChannelId: null, notes: [] },
      render: renderZero,
      loadBase: async () => null,
    });
    expect(renderZero).not.toHaveBeenCalled();
    expect(resZero.files.size).toBe(0);
    expect(resZero.report.totalNotes).toBe(0);

    let trackDisabled = addNote(DEFAULT_MIDI_TRACK, {
      id: 'p1',
      time: 1000,
      length: 200,
      pitch: 60,
      velocity: 0.8,
    });
    const soleId = resolveMidiChannels(trackDisabled)[0].id;
    trackDisabled = toggleSynthChannelEnabled(trackDisabled, soleId);

    const resDisabled = await applyMidiTrackToExport({
      beatmap: bmZero,
      track: trackDisabled,
      render: renderZero,
      loadBase: async () => null,
    });
    expect(renderZero).not.toHaveBeenCalled();
    expect(resDisabled.files.size).toBe(0);
    expect(resDisabled.report.totalNotes).toBe(0);
  });

  it('13. notes from two enabled synths with distinct timbres produce distinct chord signatures and render both timbres', async () => {
    const bm = makeBeatmap();
    bm.hitObjects = [
      createCircle({ x: 100, y: 100, time: 1000 }),
      createCircle({ x: 200, y: 100, time: 2000 }),
    ];

    // Object 1 has piano note; Object 2 has acoustic-guitar note with same pitch/length/velocity
    let track = addNote(DEFAULT_MIDI_TRACK, {
      id: 'n-piano',
      time: 1000,
      length: 240,
      pitch: 60,
      velocity: 0.8,
    });
    track = addSynthChannel(track, 'acoustic-guitar', '木吉他');
    track = addNote(track, {
      id: 'n-guitar',
      time: 2000,
      length: 240,
      pitch: 60,
      velocity: 0.8,
    });

    const renderedTimbres: (string | undefined)[][] = [];
    const res = await applyMidiTrackToExport({
      beatmap: bm,
      track,
      render: async (notes) => {
        renderedTimbres.push(notes.map((n) => n.timbre));
        return fakePcm();
      },
      loadBase: async () => null,
    });

    expect(res.report.totalNotes).toBe(2);
    expect(res.report.matchedNotes).toBe(2);
    expect(res.report.chordsRendered).toBe(2);
    expect(res.report.anchorsApplied).toBe(2);
    expect(renderedTimbres).toEqual([['piano'], ['acoustic-guitar']]);
  });
});

const at = (time: number) => ({ id: String(time), time, length: 100, pitch: 60, velocity: 1 });
const bake = (beatmap: EditorBeatmapData, times: number[], patch: Partial<MidiTrack> = {}) =>
  applyMidiTrackToExport({
    beatmap, track: makeTrack({ notes: times.map(at), ...patch }),
    loadBase: async () => null, render: async () => fakePcm(),
  });

it('exports preview-muted notes at the nearest eligible anchor', async () => {
  const bm = makeBeatmap();
  const custom = createCircle({ x: 0, y: 0, time: 1000 });
  custom.hitSample.rawFilename = 'custom.wav';
  bm.hitObjects = [custom, createCircle({ x: 0, y: 0, time: 1005 })];
  const result = await bake(bm, [1001], { muted: true });
  expect(result.report.anchorsApplied).toBe(1);
  expect(result.beatmap.hitObjects.map(o => o.hitSample.customIndex)).toEqual([0, 0]);
  expect(new ControlPoints(result.beatmap.timingPoints).samplePointAt(1010).sampleIndex).toBe(1);
  expect(result.report.warnings.join(' ')).toMatch(/底音/);
});

it('keeps restore values independent of modified head rows and nearby circles', async () => {
  const bm = makeBeatmap();
  const green = { ...bm.timingPoints[0], time: 1000, uninherited: false, beatLength: -50, volume: 69 };
  bm.timingPoints.push({ ...green, sampleIndex: 3 }, { ...green, sampleIndex: 4 });
  const slider = createSlider({ x: 0, y: 0, curvePoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }], time: 1000, pixelLength: 100, spanCount: 3 });
  slider.edgeSounds = [];
  slider.edgeSets = [];
  bm.hitObjects = [slider, createCircle({ x: 0, y: 0, time: 1004 })];
  const { beatmap } = await bake(bm, [1000, 1004]);
  const cp = new ControlPoints(beatmap.timingPoints);
  expect(cp.winnerRowAt(1005)?.sampleIndex).toBe(1);
  expect(cp.winnerRowAt(1009)?.sampleIndex).toBe(1);
  expect(beatmap.timingPoints.find((t) => !t.uninherited && t.time === 1007)).toBeUndefined();
  const restoreRow = beatmap.timingPoints.filter((t) => !t.uninherited && t.time > 1009).at(-1);
  expect(restoreRow).toMatchObject({ sampleIndex: 4, volume: 69, beatLength: -50 });
  expect(slider.edgeSounds).toHaveLength(4);
  expect(slider.edgeSets).toHaveLength(4);
  expect(slider.edgeSounds[2]).toEqual(slider.hitSound);
  expect(slider.edgeSounds[2]).not.toBe(slider.edgeSounds[3]);
});

it.each([false, true])('uses head +5 and preserves body +6 control points (body line %s)', async bodyLine => {
  const bm = makeBeatmap();
  const green = { ...bm.timingPoints[0], uninherited: false, beatLength: -100 };
  bm.timingPoints.push({ ...green, time: 1003, sampleIndex: 4 });
  if (bodyLine) bm.timingPoints.push({ ...green, time: 1006, sampleIndex: 8 });
  bm.hitObjects = [createSlider({ x: 0, y: 0, curvePoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }], time: 1000, pixelLength: 100 })];
  const { beatmap } = await bake(bm, [1000]);
  const cp = new ControlPoints(beatmap.timingPoints);
  expect(cp.winnerRowAt(1005)?.sampleIndex).toBe(1);
  expect(beatmap.timingPoints.find((t) => !t.uninherited && t.time === 1007)).toBeUndefined();
  if (bodyLine) {
    expect(cp.winnerRowAt(1006)?.sampleIndex).toBe(8);
    expect(cp.winnerRowAt(1006)?.time).toBe(1006);
    expect(cp.samplePointAt(2000).sampleIndex).toBe(8);
    expect(beatmap.timingPoints.filter((t) => !t.uninherited && t.time > 1006)).toHaveLength(0);
  } else {
    expect(cp.samplePointAt(2000).sampleIndex).toBe(4);
  }
});

it.each([[76, 76], [0, 5], [120, 100]])('restores a short slider tail at general volume %d', async (volume, expected) => {
  const bm = makeBeatmap();
  bm.timingPoints = [];
  bm.general.sampleVolume = volume;
  // Default 1000ms beat and 140px per beat gives a 1ms slider.
  bm.hitObjects = [createSlider({ x: 0, y: 0, curvePoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }], time: 1000, pixelLength: 0.14 })];
  const { beatmap } = await bake(bm, [1000]);
  const cp = new ControlPoints(beatmap.timingPoints);
  expect(cp.samplePointAt(1005).sampleIndex).toBe(1);
  expect(cp.samplePointAt(1006)).toMatchObject({ sampleIndex: 0, volume: expected });
});

it('keeps free-slot companion sets distinct and copies library and bare-name embedded bytes', async () => {
  const bm = makeBeatmap();
  bm.hitObjects = [createCircle({ x: 0, y: 0, time: 1000 }), createCircle({ x: 0, y: 0, time: 2000 })];
  bm.hitObjects.forEach((obj, i) => { obj.hitSample.customIndex = i + 1; });
  bm.sampleFiles = { hitnormal: { kind: 'embedded', filename: 'hitnormal.ogg' },
    'normal-hitnormal2': { kind: 'library', entryKey: '/sounds|note.mp3' } };
  const { files, report } = await applyMidiTrackToExport({
    beatmap: bm, track: makeTrack({ notes: [at(1000), at(2000)], exportMode: 'free-slot' }),
    externalUsedIndices: new Set([3]), render: async () => fakePcm(), loadBase: async () => null,
    loadExistingEmbedded: async () => Uint8Array.of(11),
    loadLibrarySample: async () => ({ bytes: Uint8Array.of(22), ext: '.mp3' }),
  });
  expect(report.uniqueIndicesUsed).toEqual([4, 5]);
  expect(files.get('normal-hitnormal4.ogg')).toEqual(Uint8Array.of(11));
  expect(files.get('normal-hitnormal5.mp3')).toEqual(Uint8Array.of(22));
});

it('shares a normalized signature for chords with the same relative early offsets', async () => {
  const bm = makeBeatmap();
  bm.hitObjects = [createCircle({ x: 0, y: 0, time: 1000 }), createCircle({ x: 0, y: 0, time: 2000 })];
  expect((await bake(bm, [991, 999, 1992, 2000])).report.chordsRendered).toBe(1);
});

it.each([true, false])('skips undecodable and empty chords without altering anchors (%s)', async silent => {
  const bm = makeBeatmap();
  bm.hitObjects = [createCircle({ x: 0, y: 0, time: 1000 }), createCircle({ x: 0, y: 0, time: 2000 })];
  const before = structuredClone(bm);
  const result = await applyMidiTrackToExport({ beatmap: bm, track: makeTrack({ notes: [at(1000), at(2000)] }),
    loadBase: async () => null, render: async () => silent ? { ...fakePcm(), renderedNotes: 0 } : { sampleRate: 44100, channels: [] },
  });
  expect(result.beatmap).toEqual(before);
  expect(result.files.size).toBe(0);
  expect(result.report).toMatchObject({ chordsRendered: 0, anchorsApplied: 0, uniqueIndicesUsed: [] });
  expect(result.report.warnings.join(' ')).toMatch(/解码/);
});

it('reserves sibling indices before baking every standard difficulty and preserves source maps', async () => {
  const active = makeBeatmap();
  active.hitObjects = [createCircle({ x: 0, y: 0, time: 1000 })];
  const sibling = structuredClone(active);
  sibling.timingPoints[0].sampleIndex = 1;
  const track = makeTrack({ notes: [at(1000)], muted: true });
  await saveMidiTrack('set:hard', track);
  const preload = vi.fn(async () => []);
  const result = await bakeMultiDifficultyMidi({
    projectId: 'set', currentId: 'easy', beatmap: active, track,
    otherDifficulties: [{ id: 'hard', mode: 0, stored: { kind: 'beatmap', beatmap: sibling, formatVersion: 14, sampleMap: {} } },
      { id: 'mania', mode: 3, stored: { kind: 'raw', text: '[General]' } }],
    preload, render: async () => fakePcm(), createLoadBase: () => async () => null,
  });
  expect(preload).toHaveBeenCalledTimes(1);
  expect(result.difficulties.get('easy')?.beatmap.hitObjects[0].hitSample.customIndex).toBe(0);
  expect(result.difficulties.get('hard')?.beatmap.hitObjects[0].hitSample.customIndex).toBe(0);
  expect(new ControlPoints(result.difficulties.get('easy')!.beatmap.timingPoints).samplePointAt(1005).sampleIndex).toBe(2);
  expect(new ControlPoints(result.difficulties.get('hard')!.beatmap.timingPoints).samplePointAt(1005).sampleIndex).toBe(3);
  expect(result.difficulties.has('mania')).toBe(false);
  expect(result.files.size).toBe(2);
  expect(active.hitObjects[0].hitSample.customIndex).toBe(0);
  expect(sibling.hitObjects[0].hitSample.customIndex).toBe(0);
});

it('collects only newly added sibling slots in addedSampleFiles without pulling stale sibling snapshots or active additions', async () => {
  const active = makeBeatmap();
  active.hitObjects = [createCircle({ x: 0, y: 0, time: 1000 })];
  const sibling = structuredClone(active);
  sibling.timingPoints[0].sampleIndex = 1;
  sibling.sampleFiles['normal-hitclap'] = { kind: 'default', bank: 'normal', name: 'hitclap' };
  sibling.sampleFiles['soft-hitfinish9'] = { kind: 'default', bank: 'soft', name: 'hitfinish' };
  const track = makeTrack({ notes: [at(1000)], muted: true });
  await saveMidiTrack('set-added:hard', track);
  const result = await bakeMultiDifficultyMidi({
    projectId: 'set-added', currentId: 'easy', beatmap: active, track,
    otherDifficulties: [{ id: 'hard', mode: 0, stored: { kind: 'beatmap', beatmap: sibling, formatVersion: 14, sampleMap: {} } }],
    preload: async () => [], render: async () => fakePcm(), createLoadBase: () => async () => null,
  });
  expect(Object.keys(result.addedSampleFiles)).toEqual(['normal-hitnormal3']);
  expect(result.addedSampleFiles['normal-hitnormal3']).toEqual({ kind: 'embedded', filename: 'normal-hitnormal3.wav' });
  expect(result.addedSampleFiles['normal-hitclap3']).toBeUndefined();
  expect(result.addedSampleFiles['soft-hitfinish9']).toBeUndefined();
  expect(result.addedSampleFiles['normal-hitnormal2']).toBeUndefined();
});

it('separates chords compressed together from chords split over independent strips', async () => {
  const bm = makeBeatmap();
  bm.hitObjects = [1000, 2000, 3000].map(time => createCircle({ x: 0, y: 0, time }));
  const render = vi.fn(async () => fakePcm());
  const mix = createMidiMixFromPreset('felt-piano');
  const upper = (time: number) => ({ ...at(time), pitch: 67, id: 'upper-' + time });
  const track = makeTrack({
    channels: [
      { id: 'a', name: 'A', timbre: 'piano', enabled: true, mix, notes: [at(1000), upper(1000), at(2000)] },
      { id: 'b', name: 'B', timbre: 'piano', enabled: true, mix, notes: [upper(2000), at(3000), upper(3000)] },
    ],
    activeChannelId: 'a',
  });
  await applyMidiTrackToExport({ beatmap: bm, track, render, loadBase: async () => null });
  expect(render).toHaveBeenCalledTimes(2);
});

it('reports partial sample loss while keeping the rendered notes', async () => {
  const bm = makeBeatmap();
  bm.hitObjects = [createCircle({ x: 0, y: 0, time: 1000 })];
  const track = makeTrack({ notes: [at(1000), { ...at(1000), id: 'upper', pitch: 67 }] });
  const { report } = await applyMidiTrackToExport({
    beatmap: bm, track, render: async () => ({ ...fakePcm(), renderedNotes: 1 }), loadBase: async () => fakePcm(),
  });
  expect(report.chordsRendered).toBe(1);
  expect(report.warnings).toContainEqual(expect.stringMatching(/1000ms.*1\/2/));
});

it('differentiates chord signatures across channels with different mixer settings', async () => {
  const bm = makeBeatmap();
  bm.hitObjects = [createCircle({ x: 0, y: 0, time: 1000 }), createCircle({ x: 0, y: 0, time: 2000 })];
  const render = vi.fn(async () => fakePcm());
  const track = makeTrack({
    channels: [
      {
        id: 'ch1',
        name: '钢琴A',
        timbre: 'piano',
        enabled: true,
        notes: [at(1000)],
        mix: createMidiMixFromPreset('raw'),
      },
      {
        id: 'ch2',
        name: '钢琴B',
        timbre: 'piano',
        enabled: true,
        notes: [at(2000)],
        mix: createMidiMixFromPreset('felt-piano'),
      },
    ],
    activeChannelId: 'ch1',
  });
  const res = await applyMidiTrackToExport({
    beatmap: bm,
    track,
    render,
    loadBase: async () => null,
  });
  expect(render).toHaveBeenCalledTimes(2);
  expect(res.report.chordsRendered).toBe(2);
});

it('differentiates chord signatures by custom sample ID and rootNote and skips custom preload in multi-diff bake', async () => {
  const bm = makeBeatmap();
  bm.hitObjects = [
    createCircle({ x: 0, y: 0, time: 1000 }),
    createCircle({ x: 0, y: 0, time: 2000 }),
    createCircle({ x: 0, y: 0, time: 3000 }),
  ];
  const render = vi.fn(async () => fakePcm());
  const track = makeTrack({
    channels: [
      {
        id: 'ch1',
        name: 'Bell C4',
        timbre: 'custom',
        customSample: { id: 'cs_bell', name: 'Bell', source: 'local', rootNote: 60 },
        enabled: true,
        notes: [at(1000)],
      },
      {
        id: 'ch2',
        name: 'Bell D4',
        timbre: 'custom',
        customSample: { id: 'cs_bell', name: 'Bell', source: 'local', rootNote: 62 },
        enabled: true,
        notes: [at(2000)],
      },
      {
        id: 'ch3',
        name: 'Lead',
        timbre: 'custom',
        customSample: { id: 'cs_lead', name: 'Lead', source: 'local', rootNote: 60 },
        enabled: true,
        notes: [at(3000)],
      },
    ],
    activeChannelId: 'ch1',
  });
  const preload = vi.fn(async () => []);
  const baked = await bakeMultiDifficultyMidi({
    projectId: null,
    currentId: 'd1',
    beatmap: bm,
    track,
    otherDifficulties: [],
    preload,
    render,
    createLoadBase: () => async () => null,
  });
  expect(preload).not.toHaveBeenCalled();
  expect(render).toHaveBeenCalledTimes(3);
  expect(baked.difficulties.get('d1')?.report.chordsRendered).toBe(3);
});

it('matches slider repeat and tail nodes, mutating edgeSounds/edgeSets and inserting per-node green lines', async () => {
  const bm = makeBeatmap();
  // 500ms beatLength, SM=1.4 -> 140px per 500ms; spanCount=2 -> head=1000, repeat=1500, tail=2000
  bm.hitObjects = [
    createSlider({
      x: 100,
      y: 100,
      time: 1000,
      pixelLength: 140,
      spanCount: 2,
      curvePoints: [
        { x: 100, y: 100 },
        { x: 240, y: 100 },
      ],
    }),
  ];

  const render = vi.fn(async () => fakePcm());
  const res = await applyMidiTrackToExport({
    beatmap: bm,
    track: makeTrack({
      exportMode: 'free-slot',
      notes: [
        { id: 'head', time: 1000, length: 200, pitch: 64, velocity: 0.8 },
        { id: 'repeat', time: 1500, length: 200, pitch: 67, velocity: 0.8 },
        { id: 'tail', time: 2000, length: 200, pitch: 64, velocity: 0.8 },
      ],
    }),
    render,
    loadBase: async () => null,
  });

  expect(res.report.matchedNotes).toBe(3);
  expect(res.report.anchorsApplied).toBe(3);
  expect(res.report.chordsRendered).toBe(2);
  expect(render).toHaveBeenCalledTimes(2);

  const slider = res.beatmap.hitObjects[0] as Slider;
  expect(slider.edgeSounds[0].whistle).toBe(true);
  expect(slider.edgeSounds[1].whistle).toBe(true);
  expect(slider.edgeSounds[2].whistle).toBe(true);

  const cp = new ControlPoints(res.beatmap.timingPoints);
  expect(cp.samplePointAt(1005).sampleIndex).toBe(1);
  expect(cp.samplePointAt(1505).sampleIndex).toBe(2);
  expect(cp.samplePointAt(2005).sampleIndex).toBe(1);
  const greens = res.beatmap.timingPoints.filter((t) => !t.uninherited);
  expect(greens.map((t) => t.time)).toEqual([1000, 1500, 2000]);
  expect(res.files.size).toBe(2);
});

it('reuses identical free-slot samples despite unrelated object flags, banks, or sub-5ms BPM length jitter', async () => {
  const bm = makeBeatmap();
  bm.hitObjects = [
    createCircle({
      x: 100,
      y: 100,
      time: 1000,
      hitSound: { whistle: false, finish: true, clap: false },
      hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 0 },
    }),
    createCircle({
      x: 200,
      y: 100,
      time: 2000,
      hitSound: { whistle: false, finish: false, clap: false },
      hitSample: { normalSet: 'drum', additionSet: 'normal', customIndex: 0, volume: 0 },
    }),
    createCircle({
      x: 300,
      y: 100,
      time: 3000,
      hitSound: { whistle: false, finish: false, clap: true },
      hitSample: { normalSet: 'soft', additionSet: 'normal', customIndex: 0, volume: 0 },
    }),
  ];

  const render = vi.fn(async () => fakePcm());
  const res = await applyMidiTrackToExport({
    beatmap: bm,
    track: makeTrack({
      exportMode: 'free-slot',
      notes: [
        { id: 'n1', time: 1000, length: 182.2, pitch: 59, velocity: 0.8 },
        { id: 'n2', time: 2000, length: 183.7, pitch: 59, velocity: 0.8 },
        { id: 'n3', time: 3000, length: 181.9, pitch: 59, velocity: 0.8 },
      ],
    }),
    render,
    loadBase: async () => null,
  });

  expect(render).toHaveBeenCalledTimes(1);
  expect(res.report.chordsRendered).toBe(1);
  expect(res.report.uniqueIndicesUsed).toEqual([1]);
  expect(res.beatmap.hitObjects.map((o) => o.hitSample.customIndex)).toEqual([0, 0, 0]);
  const cp = new ControlPoints(res.beatmap.timingPoints);
  expect(cp.samplePointAt(1005).sampleIndex).toBe(1);
  expect(cp.samplePointAt(2005).sampleIndex).toBe(1);
  expect(cp.samplePointAt(3005).sampleIndex).toBe(1);
  expect(res.beatmap.timingPoints.filter((t) => !t.uninherited).map((t) => t.time)).toEqual([1000]);
  expect(res.files.size).toBe(1);
});

it('restores sampleIndex at next untouched circle timestamp without +7ms restore green line', async () => {
  const bm = makeBeatmap();
  bm.timingPoints[0].sampleIndex = 2;
  bm.hitObjects = [
    createCircle({ x: 100, y: 100, time: 1000 }),
    createCircle({ x: 200, y: 100, time: 1500 }),
  ];

  const res = await bake(bm, [1000]);
  const cp = new ControlPoints(res.beatmap.timingPoints);
  expect(cp.samplePointAt(1005).sampleIndex).toBe(1);
  expect(cp.samplePointAt(1505).sampleIndex).toBe(2);
  const greens = res.beatmap.timingPoints.filter((t) => !t.uninherited);
  expect(greens.map((t) => [t.time, t.sampleIndex])).toEqual([[1000, 1], [1500, 2]]);
});

it('skips restore green line when a pre-existing timing point already restores sampleIndex before next untouched object', async () => {
  const bm = makeBeatmap();
  bm.timingPoints.push({
    ...bm.timingPoints[0],
    time: 1200,
    uninherited: false,
    beatLength: -100,
    sampleIndex: 3,
  });
  bm.hitObjects = [
    createCircle({ x: 100, y: 100, time: 1000 }),
    createCircle({ x: 200, y: 100, time: 1500 }),
  ];

  const res = await bake(bm, [1000]);
  const cp = new ControlPoints(res.beatmap.timingPoints);
  expect(cp.samplePointAt(1005).sampleIndex).toBe(1);
  expect(cp.samplePointAt(1505).sampleIndex).toBe(3);
  const greens = res.beatmap.timingPoints.filter((t) => !t.uninherited);
  expect(greens.map((t) => [t.time, t.sampleIndex])).toEqual([[1000, 1], [1200, 3]]);
});

it('resets pre-existing circle customIndex to 0 so green line takes effect while copying companions', async () => {
  const bm = makeBeatmap();
  bm.hitObjects = [
    createCircle({
      x: 100,
      y: 100,
      time: 1000,
      hitSound: { whistle: false, finish: false, clap: false },
      hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 2, volume: 0 },
    }),
  ];
  bm.sampleFiles = {
    'normal-hitnormal2': { kind: 'embedded', filename: 'normal-hitnormal2.wav' },
  };

  const res = await applyMidiTrackToExport({
    beatmap: bm,
    track: makeTrack({
      exportMode: 'free-slot',
      notes: [at(1000)],
    }),
    render: async () => fakePcm(),
    loadBase: async () => null,
    loadExistingEmbedded: async () => Uint8Array.of(7, 8),
  });

  expect(res.beatmap.hitObjects[0].hitSample.customIndex).toBe(0);
  expect(new ControlPoints(res.beatmap.timingPoints).samplePointAt(1005).sampleIndex).toBe(1);
  expect(res.files.get('normal-hitnormal.wav')).toEqual(Uint8Array.of(7, 8));
  expect(res.files.has('normal-hitwhistle.wav')).toBe(true);
});

it('does not deduplicate chords with different channel grouping when saturation or limiter nonlinearity is active without glueComp', async () => {
  const bm = makeBeatmap();
  bm.hitObjects = [
    createCircle({ x: 100, y: 100, time: 1000 }),
    createCircle({ x: 200, y: 100, time: 2000 }),
  ];
  const satMix = { ...RAW_MIDI_MIX, preset: 'custom' as const, glueComp: 0, saturation: 0.45 };
  const track = makeTrack({
    exportMode: 'free-slot',
    channels: [
      {
        id: 'ch1',
        name: 'A',
        timbre: 'piano',
        enabled: true,
        mix: satMix,
        notes: [
          { id: 'n1', time: 1000, length: 200, pitch: 60, velocity: 0.8 },
          { id: 'n2', time: 1000, length: 200, pitch: 64, velocity: 0.8 },
          { id: 'n3', time: 2000, length: 200, pitch: 60, velocity: 0.8 },
        ],
      },
      {
        id: 'ch2',
        name: 'B',
        timbre: 'piano',
        enabled: true,
        mix: satMix,
        notes: [
          { id: 'n4', time: 2000, length: 200, pitch: 64, velocity: 0.8 },
        ],
      },
    ],
    activeChannelId: 'ch1',
  });

  const render = vi.fn(async () => fakePcm());
  const res = await applyMidiTrackToExport({
    beatmap: bm,
    track,
    render,
    loadBase: async () => null,
  });

  expect(res.report.chordsRendered).toBe(2);
  expect(render).toHaveBeenCalledTimes(2);
});

it('preserves default and composite companion sampleFiles when migrating slots', async () => {
  const bm = makeBeatmap();
  bm.hitObjects = [
    createCircle({
      x: 100,
      y: 100,
      time: 1000,
      hitSound: { whistle: false, finish: false, clap: false },
      hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 2, volume: 0 },
    }),
  ];
  bm.sampleFiles = {
    'normal-hitnormal2': { kind: 'default', bank: 'soft', name: 'hitnormal' },
    'normal-hitclap2': {
      kind: 'composite',
      layers: [
        { kind: 'default', bank: 'drum', name: 'hitclap' },
        { kind: 'library', entryKey: '/sounds|kicks/clap.wav' },
      ],
    },
  };

  const res = await applyMidiTrackToExport({
    beatmap: bm,
    track: makeTrack({
      exportMode: 'free-slot',
      notes: [at(1000)],
    }),
    render: async () => fakePcm(),
    loadBase: async () => null,
  });

  expect(res.beatmap.sampleFiles['normal-hitnormal']).toEqual({
    kind: 'default',
    bank: 'soft',
    name: 'hitnormal',
  });
  expect(res.beatmap.sampleFiles['normal-hitclap']).toEqual({
    kind: 'composite',
    layers: [
      { kind: 'default', bank: 'drum', name: 'hitclap' },
      { kind: 'library', entryKey: '/sounds|kicks/clap.wav' },
    ],
  });
});

it('loads composite and default base samples in createMidiBaseSampleLoader', async () => {
  const wavBytes = (amp: number) =>
    new Uint8Array(encodeWav([Float32Array.of(amp, -amp)], 44100));
  const loader = createMidiBaseSampleLoader({
    context: {
      decodeAudioData: async (ab: ArrayBuffer) => {
        const pcm = new Int16Array(ab, 44);
        const f32 = Float32Array.from(pcm, (v) => v / 32768);
        return { sampleRate: 44100, numberOfChannels: 1, duration: f32.length / 44100, getChannelData: () => f32 };
      },
    } as never,
    sampleFiles: {
      'normal-hitnormal2': {
        kind: 'composite',
        layers: [
          { kind: 'embedded', filename: 'a.wav' },
          { kind: 'embedded', filename: 'b.wav' },
        ],
      },
    },
    loadEmbeddedSample: async (filename) =>
      filename === 'a.wav' ? wavBytes(0.6) : filename === 'b.wav' ? wavBytes(0.6) : null,
  });

  const pcm = await loader('normal', 'hitnormal', 2, 1000);
  expect(pcm).not.toBeNull();
  expect(pcm!.channels[0][0]).toBeCloseTo(0.95, 2);
  expect(pcm!.channels[0][1]).toBeCloseTo(-0.95, 2);
});

it('degrades single failing library companion sample with a skipped warning instead of aborting export', async () => {
  const bm = makeBeatmap();
  bm.timingPoints[0].sampleIndex = 2;
  bm.hitObjects = [
    createCircle({
      x: 100,
      y: 100,
      time: 1000,
      hitSound: { whistle: false, finish: false, clap: false },
      hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 2, volume: 0 },
    }),
  ];
  bm.sampleFiles = {
    'normal-hitnormal2': { kind: 'library', entryKey: '/community/9|missing/kick.wav' },
    'normal-hitclap2': { kind: 'library', entryKey: '/community/9|ok/clap.wav' },
  };
  const okBytes = new Uint8Array([1, 2, 3, 4]);
  const loadLibrarySample = vi.fn(async (entryKey: string) => {
    if (entryKey.includes('missing')) throw new Error('HTTP 404');
    return { bytes: okBytes, ext: '.wav' };
  });

  const res = await applyMidiTrackToExport({
    beatmap: bm,
    track: makeTrack({
      exportMode: 'free-slot',
      notes: [{ id: 'n1', time: 1000, length: 200, pitch: 60, velocity: 0.8 }],
    }),
    render: async () => fakePcm(),
    loadBase: async () => null,
    loadLibrarySample,
  });

  expect(res.report.anchorsApplied).toBe(1);
  expect(res.beatmap.sampleFiles['normal-hitclap']).toEqual({
    kind: 'embedded',
    filename: 'normal-hitclap.wav',
  });
  expect(res.files.get('normal-hitclap.wav')).toEqual(okBytes);
  expect(res.beatmap.sampleFiles['normal-hitnormal']).toBeUndefined();
  expect(res.report.warnings.some((w) => w.includes('missing/kick.wav') || w.includes('normal-hitnormal'))).toBe(true);
});
