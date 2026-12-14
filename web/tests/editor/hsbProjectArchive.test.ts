import { strToU8, UnzipInflate, zipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import {
  DEFAULT_MIDI_TRACK,
  addCustomSynthChannel,
  addNote,
  addSynthChannel,
  getActiveMidiChannel,
  resolveMidiChannels,
} from '@/editor/midi/midiTrack';
import {
  HSB_HEADER_BYTES,
  HSB_MAGIC,
  isHsbFilename,
  packHsbProject,
  unpackHsbProject,
} from '@/editor/persistence/hsbProjectArchive';
import { createProjectFile, type EditorProjectFile } from '@/editor/persistence/projectFile';

describe('hsbProjectArchive (.hsb cross-device project container)', () => {
  it('recognizes .hsb filenames case-insensitively', () => {
    expect(isHsbFilename('my-map.hsb')).toBe(true);
    expect(isHsbFilename('MY-MAP.HSB')).toBe(true);
    expect(isHsbFilename('my-map.osz')).toBe(false);
    expect(isHsbFilename('my-map.osu')).toBe(false);
  });

  it('packs & unpacks full project assets, sibling difficulties, and multi-synth MIDI tracks', async () => {
    const bm = createEmptyBeatmapData();
    bm.metadata.artist = 'Camellia';
    bm.metadata.title = 'Test Song';
    bm.metadata.version = 'Insane';
    bm.general.audioFilename = 'audio.mp3';

    const project = createProjectFile({
      beatmap: bm,
      formatVersion: 14,
      sampleMap: { 'sample-1': 'piano_c4.wav' },
      audioRef: { filename: 'audio.mp3' },
      embeddedSamples: ['piano_c4.wav'],
      difficultySet: {
        currentId: 'diff-1',
        entries: [
          { id: 'diff-1', version: 'Insane', mode: 0, objectCount: 12, filename: 'Camellia - Test Song (Insane).osu' },
          { id: 'diff-2', version: 'Extra', mode: 0, objectCount: 24, filename: 'Camellia - Test Song (Extra).osu' },
        ],
      },
      now: 1700000000000,
    });

    let track1 = DEFAULT_MIDI_TRACK;
    track1 = addNote(track1, { id: 'p1', time: 500, length: 240, pitch: 60, velocity: 0.85 });
    track1 = addSynthChannel(track1, 'electric-guitar', '主奏电吉他');
    track1 = addNote(track1, { id: 'eg1', time: 750, length: 300, pitch: 67, velocity: 0.9 });

    let track2 = DEFAULT_MIDI_TRACK;
    track2 = addNote(track2, { id: 'p2', time: 1000, length: 200, pitch: 64, velocity: 0.75 });

    const binary = await packHsbProject<EditorProjectFile>({
      exportedAt: 1700000123456,
      project,
      midiTracks: {
        'diff-1': track1,
        'diff-2': track2,
      },
      audio: { filename: 'audio.mp3', mime: 'audio/mpeg', bytes: new Uint8Array([1, 2, 3, 4]) },
      background: { filename: 'bg.jpg', mime: 'image/jpeg', bytes: new Uint8Array([5, 6, 7]) },
      backgroundFiles: [
        { filename: 'bg-extra.jpg', mime: 'image/jpeg', bytes: new Uint8Array([8, 9]) },
      ],
      embeddedSamples: [
        { filename: 'piano_c4.wav', mime: 'audio/wav', bytes: new Uint8Array([10, 11, 12]) },
      ],
      extraFiles: [
        { filename: 'sb/overlay.png', mime: 'image/png', bytes: new Uint8Array([13, 14]) },
      ],
      difficulties: [
        {
          id: 'diff-2',
          stored: {
            kind: 'beatmap',
            beatmap: bm,
            formatVersion: 14,
            sampleMap: {},
            rawOsu: null,
          },
        },
      ],
    });

    // Starts with proprietary HSBPACK\x01 magic header, NOT standard ZIP ("PK\x03\x04")
    expect(binary.byteLength).toBeGreaterThan(HSB_HEADER_BYTES);
    expect(Array.from(binary.subarray(0, HSB_MAGIC.length))).toEqual(Array.from(HSB_MAGIC));
    expect(binary[0]).not.toBe(0x50); // 'P'

    const unpacked = await unpackHsbProject<EditorProjectFile>(binary);
    expect(unpacked.exportedAt).toBe(1700000123456);
    expect(unpacked.project.name).toBe('Camellia - Test Song [Insane]');
    expect(unpacked.project.sampleMap).toEqual({ 'sample-1': 'piano_c4.wav' });
    expect(unpacked.audio).toEqual({
      filename: 'audio.mp3',
      mime: 'audio/mpeg',
      bytes: new Uint8Array([1, 2, 3, 4]),
    });
    expect(unpacked.background?.filename).toBe('bg.jpg');
    expect(unpacked.backgroundFiles.map((b) => b.filename)).toEqual(['bg-extra.jpg']);
    expect(unpacked.embeddedSamples.map((b) => b.filename)).toEqual(['piano_c4.wav']);
    expect(unpacked.extraFiles.map((b) => b.filename)).toEqual(['sb/overlay.png']);
    expect(unpacked.difficulties).toHaveLength(1);
    expect(unpacked.difficulties[0].id).toBe('diff-2');

    // Multi-synth tracks are fully preserved per difficulty
    const diff1Channels = resolveMidiChannels(unpacked.midiTracks['diff-1']);
    expect(diff1Channels).toHaveLength(2);
    expect(diff1Channels[0].notes.map((n) => n.id)).toEqual(['p1']);
    expect(diff1Channels[1]).toMatchObject({
      name: '主奏电吉他',
      timbre: 'electric-guitar',
    });
    expect(diff1Channels[1].notes.map((n) => n.id)).toEqual(['eg1']);
    expect(resolveMidiChannels(unpacked.midiTracks['diff-2'])[0].notes.map((n) => n.id)).toEqual(['p2']);
  });

  it('rejects plain zip archives, wrong magic bytes, tampered payloads, and path traversal names', async () => {
    const plainZip = zipSync({ 'manifest.json': strToU8('{"formatVersion":1}') });
    await expect(unpackHsbProject(plainZip)).rejects.toThrow();

    const bm = createEmptyBeatmapData();
    const project = createProjectFile({
      beatmap: bm,
      formatVersion: 14,
      sampleMap: {},
    });
    const valid = await packHsbProject({
      project,
      midiTracks: {},
      audio: null,
      background: null,
      backgroundFiles: [],
      embeddedSamples: [],
      extraFiles: [],
      difficulties: [],
    });

    // Tamper one masked payload byte -> SHA-256 verification fails
    const tampered = new Uint8Array(valid);
    tampered[tampered.length - 1] ^= 0xff;
    await expect(unpackHsbProject(tampered)).rejects.toThrow(/校验失败/);

    // Reject path traversal filenames on pack
    await expect(
      packHsbProject({
        project,
        midiTracks: {},
        audio: { filename: '../evil.mp3', mime: 'audio/mpeg', bytes: new Uint8Array([1]) },
        background: null,
        backgroundFiles: [],
        embeddedSamples: [],
        extraFiles: [],
        difficulties: [],
      }),
    ).rejects.toThrow(/非法路径段/);
  });
});

const emptyBundle = {
  project: { difficultySet: { currentId: 'active', entries: [{ id: 'active' }, { id: 'other' }] } },
  midiTracks: {}, audio: null, background: null, backgroundFiles: [], embeddedSamples: [], extraFiles: [],
};

it('requires the sibling payload for every declared difficulty', async () => {
  const archive = await packHsbProject({ ...emptyBundle, difficulties: [] });
  await expect(unpackHsbProject(archive)).rejects.toThrow(/other/);
});

it.each([{}, { kind: 'raw', text: 1 }, { kind: 'beatmap', beatmap: {}, sampleMap: {} },
  { kind: 'beatmap', beatmap: createEmptyBeatmapData(), formatVersion: 14, sampleMap: { a: 1 } },
])('rejects corrupt sibling payload %j', async stored => {
  const bytes = await packHsbProject({ ...emptyBundle, difficulties: [{ id: 'other', stored }] });
  await expect(unpackHsbProject(bytes)).rejects.toThrow(/other/);
});

it('accepts a raw sibling', async () => {
  const stored = { kind: 'raw', text: '[General]' };
  const bytes = await packHsbProject({ ...emptyBundle, difficulties: [{ id: 'other', stored }] });
  expect((await unpackHsbProject(bytes)).difficulties[0].stored).toEqual(stored);
});

it('rejects over 5000 ZIP entries including the manifest', async () => {
  const extraFiles = Array.from({ length: 5000 }, (_, i) => ({ filename: String(i), bytes: new Uint8Array(), mime: '' }));
  const bytes = await packHsbProject({ ...emptyBundle, project: {}, difficulties: [], extraFiles });
  await expect(unpackHsbProject(bytes)).rejects.toThrow(/条目/);
});

it('enforces the actual output budget independently of ZIP size metadata', async () => {
  const bytes = await packHsbProject({ ...emptyBundle, project: {}, difficulties: [] });
  // Simulate the decoder's byte count without allocating a 256 MiB test fixture.
  const decoder = vi.spyOn(UnzipInflate.prototype, 'push').mockImplementation(function (this: UnzipInflate) {
    this.ondata(null, Uint8Array.of(0), false);
    const chunk = Object.defineProperty(new Uint8Array(), 'byteLength', { value: 256 * 1024 * 1024 });
    this.ondata(null, chunk, true);
  });
  try {
    await expect(unpackHsbProject(bytes)).rejects.toThrow(/解压体积/);
  } finally { decoder.mockRestore(); }
});

it('rejects a listed sibling whose JSON entry is absent', async () => {
  const manifest = { formatVersion: 1, project: {}, difficulties: [{ id: 'lost', entry: 'difficulties/0.json' }] };
  const zip = zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)) });
  const bytes = new Uint8Array(HSB_HEADER_BYTES + zip.length);
  bytes.set(HSB_MAGIC);
  new DataView(bytes.buffer).setUint32(8, 1, true);
  bytes.set(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(zip))), 24);
  bytes.set(zip, HSB_HEADER_BYTES);
  await expect(unpackHsbProject(bytes)).rejects.toThrow(/lost/);
});

it('packs & unpacks customMidiSamples and remains backward-compatible with archives lacking customMidiSamples', async () => {
  let track = addCustomSynthChannel(DEFAULT_MIDI_TRACK, {
    id: 'cs_hsb_1',
    name: 'synth_lead',
    source: 'local',
    rootNote: 65,
    detectedPitch: 65,
    mime: 'audio/ogg',
  });
  track = addNote(track, { id: 'cn1', time: 400, length: 180, pitch: 72, velocity: 0.9 });

  const sampleBytes = new Uint8Array([79, 103, 103, 83, 1, 2, 3]);
  const packed = await packHsbProject({
    project: { name: 'Custom Timbre Map' },
    midiTracks: { main: track },
    customMidiSamples: [
      { id: 'cs_hsb_1', filename: 'synth_lead', mime: 'audio/ogg', bytes: sampleBytes },
    ],
    audio: null,
    background: null,
    backgroundFiles: [],
    embeddedSamples: [],
    extraFiles: [],
    difficulties: [],
  });

  const unpacked = await unpackHsbProject(packed);
  expect(unpacked.customMidiSamples).toEqual([
    { id: 'cs_hsb_1', filename: 'synth_lead', mime: 'audio/ogg', bytes: sampleBytes },
  ]);
  const channels = resolveMidiChannels(unpacked.midiTracks.main);
  expect(channels).toHaveLength(2);
  const ch = getActiveMidiChannel(unpacked.midiTracks.main)!;
  expect(ch.timbre).toBe('custom');
  expect(ch.customSample).toMatchObject({
    id: 'cs_hsb_1',
    name: 'synth_lead',
    source: 'local',
    rootNote: 65,
    detectedPitch: 65,
  });

  // Legacy .hsb without customMidiSamples unpacks with empty array
  const legacyPacked = await packHsbProject({
    project: { name: 'Legacy Map' },
    midiTracks: {},
    audio: null,
    background: null,
    backgroundFiles: [],
    embeddedSamples: [],
    extraFiles: [],
    difficulties: [],
  });
  const legacyUnpacked = await unpackHsbProject(legacyPacked);
  expect(legacyUnpacked.customMidiSamples).toEqual([]);
});

it.each(['missing', 'oversize', 'aliased'])('P2-08 rejects %s local MIDI data before persistence', async mode => {
  const track = addCustomSynthChannel(DEFAULT_MIDI_TRACK, { id: 'cs_0', name: 'kick', source: 'local', rootNote: 60 });
  const entry = 'assets/midi-custom/kick.bin';
  const customMidiSamples = Array.from({ length: mode === 'missing' ? 0 : mode === 'aliased' ? 257 : 1 },
    (_, i) => ({ id: 'cs_' + i, filename: 'kick', entry }));
  const manifest = { formatVersion: 1, project: {}, midiTracks: { main: track }, customMidiSamples };
  const zip = zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)),
    [entry]: new Uint8Array(mode === 'oversize' ? 20 * 1024 * 1024 + 1 : 1024 * 1024) }, { level: 1 });
  const bytes = new Uint8Array(HSB_HEADER_BYTES + zip.length);
  bytes.set(HSB_MAGIC);
  new DataView(bytes.buffer).setUint32(8, 1, true);
  bytes.set(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(zip))), 24);
  bytes.set(zip, HSB_HEADER_BYTES);
  // Keep Vitest from rendering a huge resolved bundle on failure.
  await expect(unpackHsbProject(bytes).then(() => 'accepted')).rejects.toThrow(/自定义音色/);
});
