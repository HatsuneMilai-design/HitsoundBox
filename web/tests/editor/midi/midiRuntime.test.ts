import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioBufferLike, AudioContextLike, BufferSourceLike, GainNodeLike } from '@/editor/audio/trackPlayer';
import type { EditorClockLike } from '@/editor/core/editorClock';
import type { TimbreSample } from '@/editor/midi/midiTimbres';
import type { MidiTimbreId } from '@/editor/midi/midiTrack';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import {
  clearMidiMemoryStore,
  loadMidiTrack,
  midiTrackKey,
  saveCustomMidiSample,
  saveMidiTrack,
} from '@/editor/midi/midiStore';
import { addCustomSynthChannel, addNote, DEFAULT_MIDI_TRACK } from '@/editor/midi/midiTrack';
import {
  discardToSnapshot,
  startupLocalCache,
  writeLocalCache,
} from '@/editor/persistence/localCache';
import {
  createMemoryBackend,
  EditorProjectStore,
  ProjectAssetStore,
  type StoredProject,
} from '@/editor/persistence/localStore';
import { PROJECT_FILE_VERSION } from '@/editor/persistence/projectFile';

const mocks = vi.hoisted(() => ({
  loadInstalledTimbreSamples: vi.fn<(id: MidiTimbreId) => Promise<readonly TimbreSample[]>>(),
  getAudioBlob: vi.fn<(url: string) => Promise<Blob>>(),
  decodeAudioDataWithFallback: vi.fn<() => Promise<AudioBufferLike>>(),
}));

vi.mock('@/editor/midi/midiTimbreStore', () => ({
  loadInstalledTimbreSamples: (id: MidiTimbreId) => mocks.loadInstalledTimbreSamples(id),
}));

vi.mock('@/lib/audioCache', () => ({
  getAudioBlob: (url: string) => mocks.getAudioBlob(url),
}));

vi.mock('@/lib/audio/wavFallback', () => ({
  decodeAudioDataWithFallback: () => mocks.decodeAudioDataWithFallback(),
}));

import { MidiSampler } from '@/editor/midi/midiSampler';
import { createMidiMixFromPreset } from '@/editor/midi/midiMixer';
import { MidiScheduler, type PlayableMidiNote } from '@/editor/midi/midiScheduler';

interface FakeSource extends BufferSourceLike {
  startedAt: number | null;
  stoppedAt: number | null;
  stopCalls: number;
}

function createFakeAudioContext() {
  let now = 1.0;
  const sources: FakeSource[] = [];
  const createAudioParam = (initial = 1) => ({
    value: initial,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  });
  const makeGain = (): GainNodeLike => ({
    gain: createAudioParam(1),
    connect: vi.fn(),
    disconnect: vi.fn(),
  });
  const ctx: AudioContextLike & { advance(sec: number): void; sources: FakeSource[] } = {
    get currentTime() {
      return now;
    },
    state: 'running',
    sampleRate: 44100,
    destination: {},
    resume: vi.fn(async () => {}),
    createGain: vi.fn(() => makeGain()),
    createWaveShaper: vi.fn(() => ({
      curve: null,
      oversample: 'none' as const,
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createBuffer: vi.fn((channels: number, length: number, sampleRate: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        duration: length / sampleRate,
        numberOfChannels: channels,
        sampleRate,
        getChannelData: (c: number) => data[c] ?? data[0],
      };
    }),
    createBufferSource: vi.fn(() => {
      const src: FakeSource = {
        buffer: null,
        playbackRate: createAudioParam(1),
        loop: false,
        onended: null,
        startedAt: null,
        stoppedAt: null,
        stopCalls: 0,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn((when?: number) => {
          src.startedAt = when ?? now;
        }),
        stop: vi.fn((when?: number) => {
          src.stopCalls += 1;
          src.stoppedAt = when ?? now;
        }),
      };
      sources.push(src);
      return src;
    }),
    decodeAudioData: vi.fn(async () => ({
      duration: 2,
      numberOfChannels: 2,
      sampleRate: 44100,
      getChannelData: () => new Float32Array(88200),
    })),
    advance(sec: number) {
      now += sec;
    },
    sources,
  };
  return ctx;
}

function fakeBuffer(durationSec = 2): AudioBufferLike {
  const sr = 44100;
  const len = Math.round(durationSec * sr);
  const ch = new Float32Array(len).fill(0.25);
  return {
    duration: durationSec,
    numberOfChannels: 2,
    sampleRate: sr,
    getChannelData: () => ch,
  };
}

class FakeClock implements EditorClockLike {
  currentTime = 0;
  isPlaying = false;
  seekSerial = 0;
  private listeners = new Set<() => void>();

  play() {
    this.isPlaying = true;
    this.emit();
  }
  pause() {
    this.isPlaying = false;
    this.emit();
  }
  seek(ms: number) {
    this.currentTime = ms;
    this.seekSerial += 1;
    this.emit();
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private emit() {
    for (const l of this.listeners) l();
  }
}

describe('MidiSampler runtime safety & polyphony', () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };

  beforeEach(() => {
    unhandled.length = 0;
    process.on('unhandledRejection', onUnhandled);
    mocks.loadInstalledTimbreSamples.mockReset();
    mocks.getAudioBlob.mockReset();
    mocks.decodeAudioDataWithFallback.mockReset();

    mocks.getAudioBlob.mockImplementation(async () => new Blob([new Uint8Array(16)]));
    mocks.decodeAudioDataWithFallback.mockImplementation(async () => fakeBuffer(2));
  });

  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
  });

  it('falls back cleanly without unhandledRejection and caches missing timbres until invalidated', async () => {
    const pianoSamples: TimbreSample[] = [
      { key: 'c4', url: '/midi/piano/c4.mp3', rootNote: 60, layer: 'soft' },
    ];
    mocks.loadInstalledTimbreSamples.mockImplementation(async (id) => {
      if (id === 'piano') return pianoSamples;
      return [];
    });

    const ctx = createFakeAudioContext();
    const sampler = new MidiSampler({ context: ctx });

    await sampler.preload('violin');
    await Promise.resolve();
    expect(unhandled).toEqual([]);
    expect(sampler.getStatus().state).toBe('fallback');
    expect(sampler.getStatus().effectiveTimbre).toBe('piano');

    const violinCallsBefore = mocks.loadInstalledTimbreSamples.mock.calls.filter(([id]) => id === 'violin').length;
    await sampler.ensureTimbreLoaded('violin');
    const violinCallsAfter = mocks.loadInstalledTimbreSamples.mock.calls.filter(([id]) => id === 'violin').length;
    expect(violinCallsAfter).toBe(violinCallsBefore);

    // After invalidateTimbre, violin is probed again.
    sampler.invalidateTimbre('violin');
    await sampler.ensureTimbreLoaded('violin');
    expect(
      mocks.loadInstalledTimbreSamples.mock.calls.filter(([id]) => id === 'violin').length,
    ).toBeGreaterThan(violinCallsAfter);
    expect(unhandled).toEqual([]);
    sampler.dispose();
  });

  it('prevents a stale pre-invalidation catalog load from polluting catalogCache', async () => {
    let resolveFirst!: (samples: TimbreSample[]) => void;
    const staleSample: TimbreSample = { key: 'old', url: 'blob:old-violin', rootNote: 60, layer: 'soft' };
    const freshSample: TimbreSample = { key: 'new', url: 'blob:new-violin', rootNote: 60, layer: 'soft' };

    let call = 0;
    mocks.loadInstalledTimbreSamples.mockImplementation((id) => {
      if (id === 'piano') {
        return Promise.resolve([{ key: 'p', url: '/midi/piano/p.mp3', rootNote: 60, layer: 'soft' }]);
      }
      call += 1;
      if (call === 1) {
        return new Promise<TimbreSample[]>((res) => {
          resolveFirst = res;
        });
      }
      return Promise.resolve([freshSample]);
    });

    const ctx = createFakeAudioContext();
    const sampler = new MidiSampler({ context: ctx });

    const firstLoad = sampler.ensureTimbreLoaded('violin');
    sampler.invalidateTimbre('violin');
    resolveFirst([staleSample]);
    await firstLoad;

    const loaded = await sampler.getSamplesForTimbre('violin');
    expect(loaded[0]?.url).toBe('blob:new-violin');
    sampler.dispose();
  });

  it('isolates audition voices from stopScheduled and enforces 40ms min duration + overlap-aware polyphony', async () => {
    mocks.loadInstalledTimbreSamples.mockResolvedValue([
      { key: 'c4', url: '/midi/piano/c4.mp3', rootNote: 60, layer: 'soft' },
    ]);
    const ctx = createFakeAudioContext();
    const sampler = new MidiSampler({ context: ctx });
    await sampler.preload('piano');

    // Start an audition voice + a scheduled note.
    const audition = sampler.audition(60, 0.8);
    await new Promise((r) => setTimeout(r, 10));
    const auditionSource = ctx.sources[ctx.sources.length - 1];
    expect(auditionSource.startedAt).not.toBeNull();

    sampler.scheduleNote({ id: 's1', time: 100, length: 10, pitch: 64, velocity: 0.8 }, ctx.currentTime + 0.05);
    await new Promise((r) => setTimeout(r, 10));
    const scheduledSource = ctx.sources[ctx.sources.length - 1];
    // 10ms note is clamped to >= 0.04s + 0.08s fade = 0.12s hold
    expect((scheduledSource.stoppedAt ?? 0) - (scheduledSource.startedAt ?? 0)).toBeGreaterThanOrEqual(0.119);

    // stopScheduled stops scheduled voice ONLY, leaving audition untouched.
    const auditionStopsBefore = auditionSource.stopCalls;
    sampler.stopScheduled(20);
    expect(auditionSource.stopCalls).toBe(auditionStopsBefore);
    expect(scheduledSource.stopCalls).toBeGreaterThanOrEqual(2);

    // Sequential short notes (30 non-overlapping) do NOT steal each other.
    const baseSources = ctx.sources.length;
    for (let i = 0; i < 30; i += 1) {
      sampler.scheduleNote(
        { id: `seq-${i}`, time: i * 200, length: 40, pitch: 60, velocity: 0.7 },
        ctx.currentTime + i * 0.2,
      );
    }
    await new Promise((r) => setTimeout(r, 20));
    const seqSources = ctx.sources.slice(baseSources);
    expect(seqSources).toHaveLength(30);
    // Each sequential note should only have its single scheduled end stop, never an early steal stop.
    expect(seqSources.every((s) => s.stopCalls === 1)).toBe(true);

    // 26 simultaneous overlapping notes steal oldest overlapping voices.
    const chordBase = ctx.sources.length;
    for (let i = 0; i < 26; i += 1) {
      sampler.scheduleNote(
        { id: `ch-${i}`, time: 10000, length: 1000, pitch: 60 + (i % 12), velocity: 0.7 },
        ctx.currentTime + 10,
      );
    }
    await new Promise((r) => setTimeout(r, 20));
    const chordSources = ctx.sources.slice(chordBase);
    expect(chordSources.filter((s) => s.stopCalls > 1).length).toBeGreaterThanOrEqual(2);

    audition.release();
    sampler.dispose();
  });

  it('retimes queued envelopes on mix changes without retriggering playing notes', async () => {
    mocks.loadInstalledTimbreSamples.mockResolvedValue([
      { key: 'c4', url: '/midi/piano/c4.mp3', rootNote: 60, layer: 'soft' },
    ]);
    const ctx = createFakeAudioContext();
    const sampler = new MidiSampler({ context: ctx });
    const clock = new FakeClock();
    const scheduler = new MidiScheduler({ clock, sampler, context: ctx });
    const notes = [0, 150].map(time => ({
      id: String(time), time, pitch: 60, velocity: 0.8, length: 100, channelId: 'a',
    }));
    const sync = (mix: ReturnType<typeof createMidiMixFromPreset>) => {
      scheduler.setTrackData(notes.map(n => ({ ...n, mix })), false);
      sampler.setChannelMixes([{ id: 'a', mix }], 'a');
    };
    sync(createMidiMixFromPreset('raw'));
    clock.play();
    scheduler.update();
    await vi.waitFor(() => expect(ctx.sources).toHaveLength(2));
    ctx.advance(0.05);
    clock.currentTime = 50;
    const future = ctx.sources.find(s => s.startedAt === 1.15)!;
    const playing = ctx.sources.find(s => s.startedAt === 1)!;
    const gain = vi.mocked(future.connect).mock.calls[0][0] as GainNodeLike;
    const felt = createMidiMixFromPreset('felt-piano');
    sync(felt);
    scheduler.update();
    expect(playing.stopCalls).toBe(1);
    expect(future.stoppedAt).toBeCloseTo(1.15 + 0.1 + felt.releaseMs / 1000 + 0.01);
    expect(gain.gain.cancelScheduledValues).toHaveBeenCalledWith(1.15);
    expect(gain.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.8, expect.closeTo(1.15 + felt.attackMs / 1000, 4));
    sync({ ...felt, bypass: true });
    expect(future.stoppedAt).toBeCloseTo(1.15 + 0.1 + 0.08 + 0.01);
    expect(ctx.sources).toHaveLength(2);
    scheduler.dispose();
    sampler.dispose();
  });

  it('holds the current attack level on key-up and cancels even a 2ms future start', async () => {
    mocks.loadInstalledTimbreSamples.mockResolvedValue([
      { key: 'c4', url: '/midi/piano/c4.mp3', rootNote: 60, layer: 'soft' },
    ]);
    const ctx = createFakeAudioContext();
    const sampler = new MidiSampler({ context: ctx });
    sampler.setChannelMixes([{ id: 'a', mix: createMidiMixFromPreset('felt-piano') }]);
    const aud = sampler.audition(60);
    await vi.waitFor(() => expect(ctx.sources).toHaveLength(1));
    const gain = vi.mocked(ctx.sources[0].connect).mock.calls[0][0] as GainNodeLike;
    const hold = vi.fn();
    gain.gain.cancelAndHoldAtTime = hold;
    ctx.advance(0.01);
    aud.release();
    expect.soft(hold).toHaveBeenCalledWith(ctx.currentTime);
    await sampler.scheduleNote({ id: 'n', time: 0, pitch: 60, velocity: 1, length: 100 }, ctx.currentTime + 0.002);
    sampler.stopScheduled();
    expect(ctx.sources[1].stoppedAt).toBe(ctx.currentTime);
    sampler.dispose();
  });

  it('applies per-channel mix envelopes to scheduled notes and live audition release', async () => {
    mocks.loadInstalledTimbreSamples.mockResolvedValue([
      { key: 'c4', url: '/midi/piano/c4.mp3', rootNote: 60, layer: 'soft' },
    ]);
    const ctx = createFakeAudioContext();
    const sampler = new MidiSampler({ context: ctx });
    await sampler.preload('piano');

    const feltMix = createMidiMixFromPreset('felt-piano');
    sampler.setChannelMixes(
      [
        { id: 'raw-ch', mix: createMidiMixFromPreset('raw') },
        { id: 'felt-ch', mix: feltMix },
      ],
      'felt-ch',
    );

    const aud = sampler.audition(60, 0.8, 'felt-ch');
    await new Promise((r) => setTimeout(r, 10));
    const audSrc = ctx.sources[ctx.sources.length - 1];
    aud.release();
    // felt-piano releaseMs is 360ms -> stop scheduled >= 0.36s after release
    expect((audSrc.stoppedAt ?? 0) - (audSrc.startedAt ?? 0)).toBeGreaterThanOrEqual(feltMix.releaseMs / 1000 - 0.02);

    await sampler.scheduleNote(
      { id: 'felt-1', time: 100, length: 100, pitch: 60, velocity: 0.8 },
      ctx.currentTime + 0.05,
      1,
      'piano',
      'felt-ch',
    );
    const schedSrc = ctx.sources[ctx.sources.length - 1];
    expect((schedSrc.stoppedAt ?? 0) - (schedSrc.startedAt ?? 0)).toBeGreaterThanOrEqual(0.1 + feltMix.releaseMs / 1000 - 0.01);
    sampler.dispose();
  });
});

describe('MidiScheduler timing, mute, and live-edit rescheduling', () => {
  it('requeues cancelled lookahead notes when mute toggles between ticks', () => {
    const clock = new FakeClock();
    const scheduleNote = vi.fn();
    const sampler = { scheduleNote, stopScheduled: vi.fn() } as unknown as MidiSampler;
    const scheduler = new MidiScheduler({ clock, sampler, context: createFakeAudioContext() });
    const notes = [{ id: 'n', time: 120, pitch: 60, velocity: 1, length: 100 }];
    scheduler.setTrackData(notes, false);
    clock.play();
    scheduler.update();
    expect(scheduleNote).toHaveBeenCalledTimes(1);
    scheduler.setTrackData(notes, true);
    clock.currentTime = 30;
    scheduler.setTrackData(notes, false);
    scheduler.update();
    scheduler.update();
    expect(scheduleNote).toHaveBeenCalledTimes(2);
    scheduler.dispose();
  });

  it('plays 0ms first note, advances cursor while muted without unmute burst, and reschedules live edits inside lookahead', () => {
    const ctx = createFakeAudioContext();
    const clock = new FakeClock();
    const scheduled: { id: string; when: number }[] = [];
    const stopScheduled = vi.fn();
    const fakeSampler = {
      scheduleNote: (note: PlayableMidiNote, when: number) => {
        scheduled.push({ id: note.id, when });
      },
      stopScheduled,
    } as unknown as MidiSampler;

    const notes: PlayableMidiNote[] = [
      { id: 'n0', time: 0, length: 200, pitch: 60, velocity: 0.8 },
      { id: 'n1', time: 100, length: 200, pitch: 64, velocity: 0.8 },
      { id: 'n2', time: 500, length: 200, pitch: 67, velocity: 0.8 },
      { id: 'n3', time: 1000, length: 200, pitch: 72, velocity: 0.8 },
    ];

    const scheduler = new MidiScheduler({
      clock,
      sampler: fakeSampler,
      context: ctx,
      lookaheadMs: 250,
    });
    scheduler.setTrackData(notes, false);

    // Start playing at t = 0ms -> n0 (0ms) and n1 (100ms) MUST both schedule!
    clock.play();
    scheduler.update();
    expect(scheduled.map((s) => s.id)).toEqual(['n0', 'n1']);

    // Live edit inside the lookahead window [0, 250] while playing: replace n1 with n1b at 120ms.
    stopScheduled.mockClear();
    scheduled.length = 0;
    const editedNotes: PlayableMidiNote[] = [
      { id: 'n0', time: 0, length: 200, pitch: 60, velocity: 0.8 },
      { id: 'n1b', time: 120, length: 200, pitch: 65, velocity: 0.9 },
      { id: 'n2', time: 500, length: 200, pitch: 67, velocity: 0.8 },
      { id: 'n3', time: 1000, length: 200, pitch: 72, velocity: 0.8 },
    ];
    scheduler.setTrackData(editedNotes, false);
    expect(stopScheduled).toHaveBeenCalledTimes(1);
    scheduler.update();
    expect(scheduled.map((s) => s.id)).toContain('n1b');

    // Mute at t = 150ms, advance clock to 800ms, then unmute -> n2 (500ms) MUST NOT dump as backlog!
    clock.currentTime = 150;
    scheduler.setTrackData(editedNotes, true);
    clock.currentTime = 600;
    scheduler.update();
    clock.currentTime = 800;
    scheduler.update();

    scheduled.length = 0;
    scheduler.setTrackData(editedNotes, false);
    scheduler.update();
    expect(scheduled.map((s) => s.id)).toEqual(['n3']);

    scheduler.dispose();
  });
});

describe('localCache MIDI orphan cleanup', () => {
  const project = (id: string, updatedAt: number, cloudSyncedAt?: number): StoredProject => ({
    id,
    version: PROJECT_FILE_VERSION,
    name: `Map ${id}`,
    beatmap: createEmptyBeatmapData(),
    formatVersion: 14,
    sampleMap: {},
    audioRef: null,
    embeddedSamples: [],
    extraFiles: [],
    difficultySet: null,
    createdAt: updatedAt,
    updatedAt,
    ...(cloudSyncedAt !== undefined ? { cloudSyncedAt } : {}),
  });

  it('preserves projects with MIDI on startup and blank autosave until explicit discard', async () => {
    clearMidiMemoryStore();
    const backend = createMemoryBackend();
    const store = new EditorProjectStore(backend);
    const assets = new ProjectAssetStore(backend);
    const noteTrack = addNote(DEFAULT_MIDI_TRACK, {
      id: 'm1',
      time: 500,
      length: 200,
      pitch: 60,
      velocity: 0.8,
    });

    await store.save(project('old-synced', 100, 100));
    await store.save(project('latest', 200));
    await saveMidiTrack(midiTrackKey('old-synced', 'main')!, noteTrack);
    await saveMidiTrack(midiTrackKey('latest', 'main')!, noteTrack);
    await startupLocalCache(store, assets);
    expect(await store.load('old-synced')).not.toBeNull();
    expect(await loadMidiTrack(midiTrackKey('old-synced', 'main')!)).toEqual(noteTrack);
    expect(await loadMidiTrack(midiTrackKey('latest', 'main')!)).not.toBeNull();

    await saveMidiTrack(midiTrackKey('blank-p', 'd1')!, noteTrack);
    expect(await writeLocalCache(store, assets, project('blank-p', 300))).toBe('saved');
    expect(await loadMidiTrack(midiTrackKey('blank-p', 'd1')!)).toEqual(noteTrack);

    await store.save(project('no-snap', 400));
    await saveMidiTrack(midiTrackKey('no-snap', 'main')!, noteTrack);
    expect(await discardToSnapshot(store, assets, 'no-snap')).toBe('deleted');
    expect(await loadMidiTrack(midiTrackKey('no-snap', 'main')!)).toBeNull();
  });
});

describe('MidiSampler custom timbre playback', () => {
  it('loads custom sample from midiStore and transposes audition & scheduled notes by rootNote', async () => {
    clearMidiMemoryStore();
    const ctx = createFakeAudioContext();
    const sampler = new MidiSampler({ context: ctx });
    const bytes = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0]);
    await saveCustomMidiSample({ id: 'cs_runtime_1', bytes, mime: 'audio/wav', name: 'bell' });

    const decodedBuf: AudioBufferLike = {
      duration: 0.5,
      numberOfChannels: 1,
      sampleRate: 44100,
      getChannelData: () => new Float32Array(22050),
    };
    mocks.decodeAudioDataWithFallback.mockResolvedValueOnce(decodedBuf);

    const customSample = {
      id: 'cs_runtime_1',
      name: 'bell',
      source: 'local' as const,
      rootNote: 60,
    };
    const track = addCustomSynthChannel(DEFAULT_MIDI_TRACK, customSample);
    const ch = track.channels![0];
    sampler.setChannelMixes(track.channels!, ch.id);
    await sampler.preloadCustomSample(customSample);
    expect(sampler.getStatus()).toMatchObject({
      timbre: 'custom',
      effectiveTimbre: 'custom',
      state: 'ready',
      loadedCount: 1,
    });

    const voice = sampler.audition(72, 0.8, ch.id);
    await vi.waitFor(() => expect(ctx.sources.length).toBe(1));
    expect(ctx.sources[0].playbackRate.value).toBeCloseTo(2);
    voice.release();

    await sampler.scheduleNote(
      { id: 'n1', time: 1000, length: 200, pitch: 48, velocity: 0.7 },
      1.1,
      1,
      'custom',
      ch.id,
      customSample,
    );
    expect(ctx.sources.length).toBe(2);
    expect(ctx.sources[1].playbackRate.value).toBeCloseTo(0.5);
    sampler.dispose();
  });
});

it.each(['P2-07 updated root', 'P2-09 decoded cache'])('%s during immediate audition', async mode => {
  const store = await import('@/editor/midi/midiStore');
  const ctx = createFakeAudioContext();
  const sampler = new MidiSampler({ context: ctx });
  const sample = { id: 'cs_now', name: 'bell', source: 'local' as const, rootNote: 60 };
  await saveCustomMidiSample({ ...sample, bytes: Uint8Array.of(1), mime: 'audio/wav' });
  mocks.decodeAudioDataWithFallback.mockResolvedValueOnce(fakeBuffer());
  const track = addCustomSynthChannel(DEFAULT_MIDI_TRACK, sample);
  sampler.setChannelMixes(track.channels!, track.activeChannelId!);
  await sampler.preloadCustomSample(sample);
  const load = vi.spyOn(store, 'loadCustomMidiSample');
  try {
    const voice = sampler.audition(72, 0.8, track.activeChannelId, { ...sample, rootNote: 72 });
    await vi.waitFor(() => expect(ctx.sources.length).toBe(1));
    if (mode.startsWith('P2-07')) expect(ctx.sources[0].playbackRate.value).toBe(1);
    else expect(load).not.toHaveBeenCalled();
    voice.release();
  } finally { load.mockRestore(); sampler.dispose(); }
});

it('P2-09 skips storage on decoded library fallback hits', async () => {
  const store = await import('@/editor/midi/midiStore');
  const sampler = new MidiSampler({ context: createFakeAudioContext() });
  const sample = { id: 'cs_remote', name: 'kick', source: 'library' as const, entryKey: '/sounds|kick.wav', rootNote: 60 };
  mocks.getAudioBlob.mockResolvedValueOnce(new Blob(['kick']));
  mocks.decodeAudioDataWithFallback.mockResolvedValueOnce(fakeBuffer());
  await sampler.preloadCustomSample(sample);
  const load = vi.spyOn(store, 'loadCustomMidiSample');
  try {
    expect(await sampler.getSamplesForChannel('custom', sample)).toHaveLength(1);
    expect(load).not.toHaveBeenCalled();
  } finally { load.mockRestore(); sampler.dispose(); }
});
