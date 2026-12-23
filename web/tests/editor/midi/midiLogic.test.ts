import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MIDI_TRACK,
  addCustomSynthChannel,
  addNote,
  addSynthChannel,
  collectEnabledMidiNotes,
  collectGhostMidiNotes,
  collectReferencedCustomSampleIds,
  createCustomSampleId,
  deleteNote,
  deleteSynthChannel,
  getActiveMidiChannel,
  midiNoteName,
  moveNote,
  notesAtX,
  parseMidiTrack,
  renameSynthChannel,
  resizeNote,
  resolveMidiChannels,
  selectSynthChannel,
  setSynthChannelCustomRootNote,
  setSynthChannelCustomSample,
  setSynthChannelTimbre,
  setVelocity,
  toggleSynthChannelEnabled,
} from '@/editor/midi/midiTrack';
import {
  detectRootNoteFromAudioBuffer,
  isSupportedCustomAudioFile,
  stripAudioExtension,
} from '@/editor/midi/customTimbre';
import {
  DEFAULT_ROW_HEIGHT,
  OBJECT_SNAP_THRESHOLD_PX,
  RESIZE_EDGE_PX,
  collectObjectSnapTimes,
  findNearestObjectSnapTime,
  hitTestNote,
  hitTestNotesInRect,
  pitchToY,
  resolveAlignedTimeRange,
  resolveSnappedNoteLength,
  resolveSnappedNoteTime,
  snapNoteLength,
  snapNoteTime,
  timeToX,
  xToTime,
  yToPitch,
} from '@/editor/midi/pianoRollGeometry';
import {
  applyMarqueeSelection,
  applyNoteClickSelection,
  applyNoteOperation,
  captureNoteSnapshots,
  duplicateNotes,
  pruneSelection,
  resolveOperationTargets,
} from '@/editor/midi/midiSelectionOps';
import {
  MIDI_TIMBRE_CATALOG,
  curatePackSamples,
  getMidiTimbreCatalogItem,
  pickSample,
  pitchRatio,
  type TimbreSample,
} from '@/editor/midi/midiTimbres';
import { detectMidiPitch } from '@/editor/midi/pitchDetect';
import {
  clearMidiMemoryStore,
  deleteMidiTrack,
  loadMidiTrack,
  midiTrackKey,
  saveMidiTrack,
} from '@/editor/midi/midiStore';

function synthTone(freq: number, sampleRate: number, durationSec: number, harmonics = false): Float32Array {
  const len = Math.floor(sampleRate * durationSec);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    let s = Math.sin(2 * Math.PI * freq * t) * 0.7;
    if (harmonics) {
      s += Math.sin(2 * Math.PI * freq * 2 * t) * 0.35;
      s += Math.sin(2 * Math.PI * freq * 3 * t) * 0.15;
    }
    out[i] = s;
  }
  return out;
}

describe('midiTrack', () => {
  it('adds, moves, resizes, deletes, and sets velocity immutably while keeping sorted order', () => {
    const base = { ...DEFAULT_MIDI_TRACK, notes: [] };
    const t1 = addNote(base, { id: 'n2', time: 1000, length: 250, pitch: 64, velocity: 0.8 });
    const t2 = addNote(t1, { id: 'n1', time: 500, length: 200, pitch: 60, velocity: 0.5 });
    expect(base.notes).toHaveLength(0);
    expect(t2.notes.map((n) => n.id)).toEqual(['n1', 'n2']);

    const t3 = moveNote(t2, 'n1', 1200, 120);
    expect(t3.notes.map((n) => n.id)).toEqual(['n2', 'n1']);
    expect(t3.notes[1].pitch).toBe(108);

    const t4 = resizeNote(t3, 'n2', 999999);
    expect(t4.notes[0].length).toBe(60000);

    const t5 = setVelocity(t4, ['n1', 'n2'], 0.01);
    expect(t5.notes.every((n) => n.velocity === 0.05)).toBe(true);

    const hits = notesAtX(t5.notes, 1005, 10);
    expect(hits.map((n) => n.id)).toEqual(['n2']);

    const t6 = deleteNote(t5, 'n2');
    expect(t6.notes.map((n) => n.id)).toEqual(['n1']);
  });

  it('validates, clamps, deduplicates, and caps parseMidiTrack', () => {
    expect(parseMidiTrack(null)).toEqual(DEFAULT_MIDI_TRACK);
    expect(parseMidiTrack({ version: 2 })).toEqual(DEFAULT_MIDI_TRACK);

    const many = Array.from({ length: 5050 }, (_, i) => ({
      id: `id-${i}`,
      time: i * 10,
      length: i === 0 ? 0 : 120,
      pitch: i === 0 ? 12 : 60,
      velocity: i === 0 ? 2 : 0.7,
    }));
    many.push({ id: 'id-1', time: 999, length: 200, pitch: 72, velocity: 0.9 });
    many.push({ id: 'bad-time', time: -5, length: 200, pitch: 60, velocity: 0.8 });
    many.push({ id: 'bad-nan', time: Number.NaN, length: 200, pitch: 60, velocity: 0.8 });

    const parsed = parseMidiTrack({
      version: 1,
      timbre: 'electric-guitar',
      exportMode: 'free-slot',
      mountBank: 'soft',
      mountName: 'hitclap',
      laneVisible: false,
      laneHeight: 999,
      muted: true,
      notes: many,
    });

    expect(parsed.timbre).toBe('electric-guitar');
    expect(parsed.exportMode).toBe('free-slot');
    expect(parsed.laneHeight).toBe(480);
    expect(parsed.notes).toHaveLength(5000);
    expect(parsed.notes[0]).toMatchObject({ id: 'id-0', length: 1, pitch: 21, velocity: 1 });
    expect(parsed.notes.filter((n) => n.id === 'id-1')).toHaveLength(1);
    expect(parseMidiTrack({ version: 1, timbre: 'kw-upright', notes: [] }).timbre).toBe('piano');
    expect(parseMidiTrack({ version: 1, timbre: 'lasse-piano1', notes: [] }).timbre).toBe('piano');
    expect(parseMidiTrack({ version: 1, timbre: 'lasse-piano2', notes: [] }).timbre).toBe('piano');
    expect(midiNoteName(60)).toBe('C4');
    expect(midiNoteName(69)).toBe('A4');
  });
});

describe('pianoRollGeometry', () => {
  it('maps time/x and pitch/y round-trip and hit-tests body vs resize edge', () => {
    expect(DEFAULT_ROW_HEIGHT).toBe(20);
    expect(RESIZE_EDGE_PX).toBe(9);
    expect(timeToX(1500, 1000, 3000, 800)).toBeCloseTo(200);
    expect(xToTime(200, 1000, 3000, 800)).toBeCloseTo(1500);
    expect(pitchToY(108, 0, DEFAULT_ROW_HEIGHT)).toBe(0);
    expect(pitchToY(107, DEFAULT_ROW_HEIGHT, DEFAULT_ROW_HEIGHT)).toBe(0);
    expect(yToPitch(DEFAULT_ROW_HEIGHT, 0, DEFAULT_ROW_HEIGHT)).toBe(107);
    expect(yToPitch(99999, 0, DEFAULT_ROW_HEIGHT)).toBe(21);

    const notes = [{ id: 'a', time: 1000, length: 500, pitch: 60, velocity: 0.8 }];
    const opts = { start: 0, end: 4000, width: 800, scrollTop: 0, rowHeight: DEFAULT_ROW_HEIGHT };
    const y = pitchToY(60, 0, DEFAULT_ROW_HEIGHT) + 5;
    // x0 = 200, x1 = 300
    expect(hitTestNote(notes, 250, y, opts)).toEqual({ id: 'a', part: 'body' });
    expect(hitTestNote(notes, 292, y, opts)).toEqual({ id: 'a', part: 'resize' });
    expect(hitTestNote(notes, 190, y, opts)).toBeNull();
  });

  it('snaps note time and length safely', () => {
    const snap = (t: number) => Math.round(t / 125) * 125;
    expect(snapNoteTime(-20, snap)).toBe(0);
    expect(snapNoteTime(260, snap)).toBe(250);
    expect(snapNoteLength(250, 260, snap, 125)).toBe(125);
    expect(snapNoteLength(250, 620, snap, 125)).toBe(375);
  });

  it('aligns MIDI range pixel-for-pixel with timelineRect when horizontal spans overlap', () => {
    const centerTime = 10000;
    const visibleDuration = 6000;
    const timelineRect = { left: 40, width: 1200 }; // tlCenterX = 640, pxPerMs = 0.2
    const canvasRect = { left: 326, width: 640 }; // narrower & offset right (library + rail + keys)

    const range = resolveAlignedTimeRange(centerTime, visibleDuration, canvasRect, timelineRect);
    const tlScreenX = (t: number) => timelineRect.left + timelineRect.width / 2 + (t - centerTime) * (timelineRect.width / visibleDuration);
    const canvasScreenX = (t: number) => canvasRect.left + timeToX(t, range.start, range.end, canvasRect.width);

    for (const t of [centerTime, centerTime - 900, centerTime + 1150]) {
      expect(canvasScreenX(t)).toBeCloseTo(tlScreenX(t), 6);
    }
    const localX = timeToX(10750, range.start, range.end, canvasRect.width);
    expect(xToTime(localX, range.start, range.end, canvasRect.width)).toBeCloseTo(10750, 6);
  });

  it('aligns continuously within 0-16px of canvas edges without jumping to center', () => {
    const centerTime = 8000;
    const visibleDuration = 4000;
    const timelineRect = { left: 0, width: 400 }; // tlCenterX = 200, pxPerMs = 0.1
    const canvasNearLeft = { left: 194, width: 500 }; // tlCenterX is 6px inside left edge
    const rangeLeft = resolveAlignedTimeRange(centerTime, visibleDuration, canvasNearLeft, timelineRect);
    expect(canvasNearLeft.left + timeToX(centerTime, rangeLeft.start, rangeLeft.end, canvasNearLeft.width)).toBeCloseTo(200, 6);

    const canvasNearRight = { left: -294, width: 500 }; // right = 206, tlCenterX is 6px inside right edge
    const rangeRight = resolveAlignedTimeRange(centerTime, visibleDuration, canvasNearRight, timelineRect);
    expect(canvasNearRight.left + timeToX(centerTime, rangeRight.start, rangeRight.end, canvasNearRight.width)).toBeCloseTo(200, 6);
  });

  it('falls back to centered range when timelineRect is null or center falls outside canvasRect', () => {
    expect(resolveAlignedTimeRange(5000, 4000, { left: 100, width: 500 }, null)).toEqual({
      start: 3000,
      end: 7000,
    });
    expect(resolveAlignedTimeRange(5000, 4000, { left: 700, width: 300 }, { left: 0, width: 600 })).toEqual({
      start: 3000,
      end: 7000,
    });
  });

  it('collects sorted, deduplicated object snap times for circles, slider nodes, and spinners', () => {
    const objects = [
      { time: 900, endTime: 900, object: { kind: 'circle' as const } },
      { time: 1000, endTime: 1000, object: { kind: 'circle' as const } },
      // Multi-span slider: head 1200, repeat 1500, tail 1800
      { time: 1200, endTime: 1800, object: { kind: 'slider' as const, spanCount: 2 } },
      // Near-duplicate within 0.5ms should collapse
      { time: 1800.3, endTime: 1800.3, object: { kind: 'circle' as const } },
      // Spinner: start 2100, end 2600
      { time: 2100, endTime: 2600, object: { kind: 'spinner' as const } },
      { time: 3500, endTime: 3500, object: { kind: 'circle' as const } },
    ];

    const times = collectObjectSnapTimes(objects, 1000, 2700, 50);
    expect(times).toEqual([1000, 1200, 1500, 1800, 2100, 2600]);
  });

  it('finds nearest object snap time within pixel threshold and falls back to grid outside threshold', () => {
    // start=0, end=2000, width=1000 => 0.5 px/ms (threshold 20px = 40ms)
    expect(OBJECT_SNAP_THRESHOLD_PX).toBe(20);
    const candidates = [500, 1000, 1012];

    // Cursor at 994ms => 6ms * 0.5 = 3px from 1000, 9px from 1012 => picks 1000
    expect(findNearestObjectSnapTime(994, candidates, 0, 2000, 1000)).toBe(1000);
    // Cursor at 1009ms => 4.5px from 1000, 1.5px from 1012 => picks 1012
    expect(findNearestObjectSnapTime(1009, candidates, 0, 2000, 1000)).toBe(1012);
    // Cursor at 700ms => 200ms * 0.5 = 100px away => null
    expect(findNearestObjectSnapTime(700, candidates, 0, 2000, 1000)).toBeNull();

    // Exact 20px boundary (100ms across 6000ms @ 1200px = 20px) and just outside (20.2px)
    expect(findNearestObjectSnapTime(50, [150], 0, 6000, 1200)).toBe(150);
    expect(findNearestObjectSnapTime(50, [151], 0, 6000, 1200)).toBeNull();

    const gridSnap = (t: number) => Math.round(t / 125) * 125;
    expect(resolveSnappedNoteTime(994, gridSnap, 1012)).toBe(1012);
    expect(resolveSnappedNoteTime(994, gridSnap, null)).toBe(1000);
    expect(resolveSnappedNoteTime(10, gridSnap, -5)).toBe(0);

    expect(resolveSnappedNoteLength(500, 990, gridSnap, 40, 1012)).toBe(512);
    expect(resolveSnappedNoteLength(500, 510, gridSnap, 80, 520)).toBe(80);
    expect(resolveSnappedNoteLength(500, 620, gridSnap, 80, null)).toBe(125);
  });
});

describe('midiTimbres', () => {
  const samples: TimbreSample[] = [
    { key: 'C4-soft', url: '/c4s', rootNote: 60, layer: 'soft' },
    { key: 'E4-soft', url: '/e4s', rootNote: 64, layer: 'soft' },
    { key: 'C4-hard', url: '/c4h', rootNote: 60, layer: 'hard' },
    { key: 'E4-hard', url: '/e4h', rootNote: 64, layer: 'hard' },
  ];

  it('picks layer by velocity and breaks distance ties toward lower rootNote', () => {
    const soft = pickSample(samples, 62, 0.5);
    expect(soft?.sample.key).toBe('C4-soft');
    expect(soft?.ratio).toBeCloseTo(pitchRatio(62, 60));

    const hard = pickSample(samples, 62, 0.6);
    expect(hard?.sample.key).toBe('C4-hard');
    expect(hard?.ratio).toBeCloseTo(2 ** (2 / 12));
  });

  it('provides 4 CC0 timbres with curated 4-semitone instrument slices', () => {
    expect(MIDI_TIMBRE_CATALOG.map((item) => item.id)).toEqual([
      'piano',
      'acoustic-guitar',
      'electric-guitar',
      'violin',
    ]);
    expect(MIDI_TIMBRE_CATALOG.every((item) => item.license === 'CC0-1.0')).toBe(true);
    expect(getMidiTimbreCatalogItem('piano').builtIn).toBe(true);
    expect(getMidiTimbreCatalogItem('electric-guitar').builtIn).toBe(false);

    const makeSample = (file: string, rootNote: number, category: string, roundRobin: number) => ({
      file,
      label: file,
      rootNote,
      category,
      velocity: 64,
      roundRobin,
      bytes: 10,
      duration: 1,
      frames: 44100,
      sampleRate: 44100,
      channels: 2,
      bits: 16,
      sha256: file,
    });
    const curated = curatePackSamples('classical-guitar', [
      makeSample('fx.wav', 40, '噪音', 1),
      makeSample('e2-rr1.wav', 40, '尼龙弦拨奏', 1),
      makeSample('e2-rr2.wav', 40, '尼龙弦拨奏', 2),
      makeSample('f2.wav', 41, '尼龙弦拨奏', 1),
      makeSample('g#2.wav', 44, '尼龙弦拨奏', 1),
    ]);
    expect(curated.map((s) => s.file)).toEqual(['e2-rr1.wav', 'g#2.wav']);
  });
});

describe('pitchDetect', () => {
  it('detects pure sine, harmonic tones, full 88-key A0-C8 bounds, and returns null for silence', () => {
    const sr = 44100;
    expect(detectMidiPitch(synthTone(440, sr, 0.5, false), sr)).toBe(69);
    expect(detectMidiPitch(synthTone(130.81278, sr, 0.5, true), sr)).toBe(48);
    expect(detectMidiPitch(synthTone(27.5, sr, 0.5, false), sr)).toBe(21); // A0
    expect(detectMidiPitch(synthTone(4186.01, sr, 0.5, false), sr)).toBe(108); // C8
    expect(detectMidiPitch(new Float32Array(sr), sr)).toBeNull();
  });
});

describe('midiStore memory fallback', () => {
  it('saves, loads sanitized tracks, and deletes by key', async () => {
    clearMidiMemoryStore();
    const key = midiTrackKey('proj-1', 'diff-2');
    expect(key).toBe('proj-1:diff-2');
    expect(await loadMidiTrack(key!)).toBeNull();

    const saved = addNote(DEFAULT_MIDI_TRACK, { id: 'm1', time: 500, length: 250, pitch: 67, velocity: 0.85 });
    await saveMidiTrack(key!, saved);
    const loaded = await loadMidiTrack(key!);
    expect(loaded?.notes).toHaveLength(1);
    expect(loaded?.notes[0].pitch).toBe(67);

    await deleteMidiTrack(key!);
    expect(await loadMidiTrack(key!)).toBeNull();
  });
});

describe('midiSelectionOps & marquee geometry', () => {
  const trackWithChord = () => ({
    ...DEFAULT_MIDI_TRACK,
    notes: [
      { id: 'c4', time: 500, length: 200, pitch: 60, velocity: 0.7 },
      { id: 'e4', time: 600, length: 300, pitch: 64, velocity: 0.8 },
      { id: 'g4', time: 1500, length: 250, pitch: 67, velocity: 0.9 },
    ],
  });

  it('hit-tests notes inside normalized or reversed marquee boxes', () => {
    const t = trackWithChord();
    const opts = { start: 0, end: 2000, width: 800, scrollTop: 0, rowHeight: DEFAULT_ROW_HEIGHT };
    // c4: x in [200, 280], y for pitch 60; e4: x in [240, 360], y for pitch 64
    const yC4 = pitchToY(60, 0, DEFAULT_ROW_HEIGHT);
    const yE4 = pitchToY(64, 0, DEFAULT_ROW_HEIGHT);
    const hits = hitTestNotesInRect(
      t.notes,
      { x0: 350, y0: yC4 + 10, x1: 210, y1: yE4 + 4 },
      opts,
    );
    expect(hits).toEqual(['c4', 'e4']);
  });

  it('resolves unified single/multi targets and click/marquee selection semantics', () => {
    const t = trackWithChord();
    const sel = new Set(['c4', 'e4']);
    expect(resolveOperationTargets(sel, 'e4', t.notes)).toEqual(['c4', 'e4']);
    expect(resolveOperationTargets(sel, 'g4', t.notes)).toEqual(['g4']);
    expect(resolveOperationTargets(sel, 'missing', t.notes)).toEqual([]);

    expect([...applyNoteClickSelection(sel, 'g4', true)]).toEqual(['c4', 'e4', 'g4']);
    expect([...applyNoteClickSelection(sel, 'e4', true)]).toEqual(['c4']);
    expect([...applyNoteClickSelection(sel, 'g4', false)]).toEqual(['g4']);

    expect([...applyMarqueeSelection(sel, ['e4', 'g4'], 'toggle')]).toEqual(['c4', 'g4']);
    expect([...applyMarqueeSelection(sel, ['g4'], 'replace')]).toEqual(['g4']);
    expect([...pruneSelection(new Set(['c4', 'gone']), t.notes)]).toEqual(['c4']);
  });

  it('runs unified move (with group boundary clamping), resize, velocity, delete, and duplicate for 1 or N notes', () => {
    const base = trackWithChord();

    // Group move clamped at t=0 preserves relative 100ms spacing between c4 & e4
    const targets = resolveOperationTargets(new Set(['c4', 'e4']), 'c4', base.notes);
    const snaps = captureNoteSnapshots(base.notes, targets);
    const movedLeft = applyNoteOperation(base, targets, {
      kind: 'move',
      snapshots: snaps,
      deltaTimeMs: -900,
      deltaPitch: -50,
    });
    expect(movedLeft.notes.find((n) => n.id === 'c4')).toMatchObject({ time: 0, pitch: 21 });
    expect(movedLeft.notes.find((n) => n.id === 'e4')).toMatchObject({ time: 100, pitch: 25 });
    expect(movedLeft.notes.find((n) => n.id === 'g4')).toMatchObject({ time: 1500, pitch: 67 });

    // Unified resize preserves individual durations relatively
    const resized = applyNoteOperation(base, targets, {
      kind: 'resize',
      snapshots: snaps,
      deltaLengthMs: 100,
      minLengthMs: 40,
    });
    expect(resized.notes.find((n) => n.id === 'c4')?.length).toBe(300);
    expect(resized.notes.find((n) => n.id === 'e4')?.length).toBe(400);

    // Unified duplicate (single & multi) preserves originals and produces unique mapped IDs
    const dupSingle = duplicateNotes(base, ['g4']);
    expect(dupSingle.createdNotes).toHaveLength(1);
    expect(dupSingle.idMap.get('g4')).toBe(dupSingle.createdNotes[0].id);

    const dupMulti = duplicateNotes(base, targets);
    expect(dupMulti.createdNotes).toHaveLength(2);
    expect(dupMulti.track.notes).toHaveLength(5);

    // Unified velocity + delete
    const velUpdated = applyNoteOperation(base, targets, { kind: 'setVelocity', velocity: 0.4 });
    expect(velUpdated.notes.find((n) => n.id === 'c4')?.velocity).toBe(0.4);
    expect(velUpdated.notes.find((n) => n.id === 'e4')?.velocity).toBe(0.4);
    expect(velUpdated.notes.find((n) => n.id === 'g4')?.velocity).toBe(0.9);

    const deleted = applyNoteOperation(velUpdated, targets, { kind: 'delete' });
    expect(deleted.notes.map((n) => n.id)).toEqual(['g4']);
  });
});

describe('multi-synth channels', () => {
  it('supports adding, renaming, timbre switching, toggling, ghost notes, and deleting down to 0 synths', () => {
    let track = parseMidiTrack(undefined);
    expect(resolveMidiChannels(track)).toHaveLength(1);
    const first = getActiveMidiChannel(track)!;
    expect(first.name).toBe('基础钢琴');
    expect(first.timbre).toBe('piano');
    expect(first.enabled).toBe(true);

    // Add note to synth 1
    track = addNote(track, { id: 'p1', time: 1000, length: 240, pitch: 60, velocity: 0.8 });
    expect(track.notes).toHaveLength(1);

    // Add second synth with acoustic guitar
    track = addSynthChannel(track, 'acoustic-guitar', '民谣辅轨');
    expect(resolveMidiChannels(track)).toHaveLength(2);
    const second = getActiveMidiChannel(track)!;
    expect(second.id).not.toBe(first.id);
    expect(second.timbre).toBe('acoustic-guitar');
    expect(second.name).toBe('民谣辅轨');

    // Add note to synth 2 & verify unified selection op mutates active synth only
    track = addNote(track, { id: 'g1', time: 1200, length: 200, pitch: 64, velocity: 0.7 });
    track = applyNoteOperation(track, ['g1'], { kind: 'setVelocity', velocity: 0.55 });
    expect(track.notes.map((n) => n.id)).toEqual(['g1']);
    expect(track.notes[0].velocity).toBe(0.55);

    // Ghost notes show other enabled channels while editing active synth
    expect(collectGhostMidiNotes(track).map((n) => n.id)).toEqual(['p1']);
    expect(collectEnabledMidiNotes(track).map((n) => ({ id: n.id, timbre: n.timbre }))).toEqual([
      { id: 'p1', timbre: 'piano' },
      { id: 'g1', timbre: 'acoustic-guitar' },
    ]);

    // Rename, switch timbre, and disable synth 2
    track = renameSynthChannel(track, second.id, '木吉他和弦');
    track = setSynthChannelTimbre(track, second.id, 'violin');
    track = toggleSynthChannelEnabled(track, second.id);
    expect(getActiveMidiChannel(track)).toMatchObject({
      name: '木吉他和弦',
      timbre: 'violin',
      enabled: false,
    });
    expect(collectEnabledMidiNotes(track).map((n) => n.id)).toEqual(['p1']);

    // Select synth 1; disabled synth 2 does not appear in ghost notes
    track = selectSynthChannel(track, first.id);
    expect(collectGhostMidiNotes(track)).toEqual([]);

    // Delete both channels cleanly down to 0 synths and preserve 0 across parseMidiTrack
    track = deleteSynthChannel(track, first.id);
    track = deleteSynthChannel(track, second.id);
    expect(resolveMidiChannels(track)).toEqual([]);
    expect(getActiveMidiChannel(track)).toBeNull();
    expect(collectEnabledMidiNotes(track)).toEqual([]);

    const reparsed = parseMidiTrack(track);
    expect(reparsed.channels).toEqual([]);
    expect(reparsed.activeChannelId).toBeNull();
  });

  it('manages custom timbre channels, root note calibration, validation, and pitch detection', () => {
    const sampleId = createCustomSampleId();
    let track = addCustomSynthChannel(DEFAULT_MIDI_TRACK, {
      id: sampleId,
      name: 'bell_hit',
      source: 'library',
      entryKey: '1|bell_hit.wav',
      rootNote: 64,
      detectedPitch: 64,
      mime: 'audio/wav',
    });

    const customCh = getActiveMidiChannel(track)!;
    expect(customCh.timbre).toBe('custom');
    expect(customCh.name).toBe('bell_hit');
    expect(customCh.customSample?.rootNote).toBe(64);

    // Updating root note clamps to [21, 108]
    track = setSynthChannelCustomRootNote(track, customCh.id, 130);
    expect(getActiveMidiChannel(track)?.customSample?.rootNote).toBe(108);
    track = setSynthChannelCustomRootNote(track, customCh.id, 60);
    expect(collectReferencedCustomSampleIds(track)).toEqual([sampleId]);

    // Switching back to built-in timbre clears customSample
    track = setSynthChannelTimbre(track, customCh.id, 'piano');
    expect(getActiveMidiChannel(track)?.customSample).toBeUndefined();
    expect(collectReferencedCustomSampleIds(track)).toEqual([]);

    // Replacing an existing channel with a local custom sample updates timbre & name
    const localId = createCustomSampleId();
    track = setSynthChannelCustomSample(track, customCh.id, {
      id: localId,
      name: 'kalimba',
      source: 'local',
      rootNote: 67,
      detectedPitch: null,
      mime: 'audio/ogg',
    });
    expect(getActiveMidiChannel(track)).toMatchObject({
      timbre: 'custom',
      name: 'kalimba',
      customSample: { id: localId, rootNote: 67, detectedPitch: null },
    });

    // Malformed custom samples fall back safely to piano on parseMidiTrack
    const badParsed = parseMidiTrack({
      version: 1,
      timbre: 'custom',
      channels: [
        {
          id: 'ch_bad_id',
          name: 'bad',
          timbre: 'custom',
          customSample: { id: '../escape', name: 'x', source: 'local', rootNote: 60 },
          notes: [],
        },
        {
          id: 'ch_bad_lib',
          name: 'badlib',
          timbre: 'custom',
          customSample: { id: 'ok_1', name: 'x', source: 'library', rootNote: 60 },
          notes: [],
        },
      ],
    });
    expect(resolveMidiChannels(badParsed).map((c) => c.timbre)).toEqual(['piano', 'piano']);
    expect(resolveMidiChannels(badParsed).every((c) => c.customSample === undefined)).toBe(true);

    // customTimbre helpers
    expect(stripAudioExtension('path/to/My Synth C4.WAV')).toBe('My Synth C4');
    expect(isSupportedCustomAudioFile({ name: 'lead.mp3', size: 1024 }).ok).toBe(true);
    expect(isSupportedCustomAudioFile({ name: 'bad.txt', size: 1024 }).ok).toBe(false);
    expect(isSupportedCustomAudioFile({ name: 'huge.wav', size: 21 * 1024 * 1024 }).ok).toBe(false);

    const tone = synthTone(440, 44100, 0.35, true);
    expect(detectRootNoteFromAudioBuffer({ sampleRate: 44100, numberOfChannels: 1, getChannelData: () => tone })).toEqual({
      rootNote: 69,
      detectedPitch: 69,
    });
    const silence = new Float32Array(44100);
    expect(detectRootNoteFromAudioBuffer({ sampleRate: 44100, numberOfChannels: 1, getChannelData: () => silence })).toEqual({
      rootNote: 60,
      detectedPitch: null,
    });
  });
});
