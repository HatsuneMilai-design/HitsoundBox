import { describe, expect, it, vi } from 'vitest';
import type { AudioContextLike, GainNodeLike } from '@/editor/audio/trackPlayer';
import {
  DEFAULT_NEW_SYNTH_MIX,
  MIDI_MIX_PARAM_BOUNDS,
  MIDI_MIX_PRESETS,
  MIDI_MIX_PRESET_LIST,
  RAW_MIDI_MIX,
  createMidiMixFromPreset,
  estimateMixTailSeconds,
  getEffectiveMidiMix,
  isEffectiveRawMix,
  midiMixSignature,
  sanitizeMidiMix,
} from '@/editor/midi/midiMixer';
import {
  applyVoiceEnvelope,
  createMidiChannelStrip,
  createReverbImpulseBuffer,
} from '@/editor/midi/midiMixerDsp';
import {
  DEFAULT_MIDI_TRACK,
  addNote,
  addSynthChannel,
  collectEnabledMidiNotes,
  getActiveMidiChannel,
  parseMidiTrack,
  resolveMidiChannels,
  setSynthChannelMix,
} from '@/editor/midi/midiTrack';

describe('midiMixer model & presets', () => {
  it('provides 6 curated presets and clamps out-of-range values cleanly', () => {
    expect(MIDI_MIX_PRESET_LIST.map((p) => p.id)).toEqual([
      'natural-blend',
      'felt-piano',
      'warm-ambient',
      'lofi-tape',
      'bright-pop',
      'raw',
    ]);

    const felt = createMidiMixFromPreset('felt-piano');
    expect(felt.preset).toBe('felt-piano');
    expect(isEffectiveRawMix(felt)).toBe(false);

    const clamped = sanitizeMidiMix({
      preset: 'unknown-id',
      bypass: false,
      attackMs: 999,
      releaseMs: 10,
      brightnessHz: 99999,
      highPassHz: 1,
      warmthDb: -20,
      mudCutDb: 5,
      presenceDb: 15,
      airDb: -12,
      saturation: 3,
      reverbMix: 5,
      reverbDecay: 0.01,
      reverbPreDelayMs: 500,
      reverbDampHz: 200,
      glueComp: -1,
      compAttackMs: 1,
      stereoWidth: 4,
      pan: -3,
      gainDb: 30,
    });
    expect(clamped).toEqual({
      preset: 'raw',
      bypass: false,
      attackMs: 80,
      releaseMs: 80,
      brightnessHz: 20000,
      highPassHz: 20,
      warmthDb: -6,
      mudCutDb: 0,
      presenceDb: 6,
      airDb: -6,
      saturation: 1,
      reverbMix: 1,
      reverbDecay: 0.4,
      reverbPreDelayMs: 80,
      reverbDampHz: 1200,
      glueComp: 0,
      compAttackMs: 3,
      stereoWidth: 1.5,
      pan: -1,
      gainDb: 6,
    });

    const legacySanitized = sanitizeMidiMix({
      preset: 'natural-blend',
      bypass: false,
      attackMs: 6,
      releaseMs: 220,
      brightnessHz: 11500,
      highPassHz: 90,
      warmthDb: 0.8,
      reverbMix: 0.14,
      reverbDecay: 1.0,
      glueComp: 0.28,
      stereoWidth: 1.02,
      pan: 0,
      gainDb: 0,
    });
    expect(legacySanitized.mudCutDb).toBe(RAW_MIDI_MIX.mudCutDb);
    expect(legacySanitized.presenceDb).toBe(RAW_MIDI_MIX.presenceDb);
    expect(legacySanitized.airDb).toBe(RAW_MIDI_MIX.airDb);
    expect(legacySanitized.saturation).toBe(RAW_MIDI_MIX.saturation);
    expect(legacySanitized.compAttackMs).toBe(RAW_MIDI_MIX.compAttackMs);
    expect(legacySanitized.reverbPreDelayMs).toBe(RAW_MIDI_MIX.reverbPreDelayMs);
    expect(legacySanitized.reverbDampHz).toBe(RAW_MIDI_MIX.reverbDampHz);
  });

  it('treats new EQ and saturation controls as non-raw while preserving legacy partial raw compatibility', () => {
    expect(isEffectiveRawMix({ ...RAW_MIDI_MIX, mudCutDb: -1.8 })).toBe(false);
    expect(isEffectiveRawMix({ ...RAW_MIDI_MIX, presenceDb: -1.2 })).toBe(false);
    expect(isEffectiveRawMix({ ...RAW_MIDI_MIX, airDb: 1.4 })).toBe(false);
    expect(isEffectiveRawMix({ ...RAW_MIDI_MIX, saturation: 0.2 })).toBe(false);
    const legacyPartialRaw = { ...RAW_MIDI_MIX } as Record<string, unknown>;
    delete legacyPartialRaw.mudCutDb;
    delete legacyPartialRaw.presenceDb;
    delete legacyPartialRaw.airDb;
    delete legacyPartialRaw.saturation;
    expect(isEffectiveRawMix(legacyPartialRaw as unknown as typeof RAW_MIDI_MIX)).toBe(true);
  });

  it('handles A/B bypass, signature changes, and tail duration estimation', () => {
    const raw = createMidiMixFromPreset('raw');
    expect(isEffectiveRawMix(raw)).toBe(true);
    expect(midiMixSignature(raw)).toBe('raw');
    expect(estimateMixTailSeconds(raw)).toBeCloseTo(0.08);

    const warm = createMidiMixFromPreset('warm-ambient');
    expect(isEffectiveRawMix(warm)).toBe(false);
    expect(midiMixSignature(warm)).not.toBe('raw');
    expect(estimateMixTailSeconds(warm)).toBeGreaterThan(1.0);
    expect(estimateMixTailSeconds(warm)).toBeLessThanOrEqual(2.5);

    const bypassed = { ...warm, bypass: true };
    expect(isEffectiveRawMix(bypassed)).toBe(true);
    expect(getEffectiveMidiMix(bypassed)).toEqual(RAW_MIDI_MIX);
    expect(midiMixSignature(bypassed)).toBe('raw');
    expect(estimateMixTailSeconds(bypassed)).toBeCloseTo(0.08);
  });
});

describe('per-synth channel mix persistence', () => {
  it('defaults legacy tracks/channels to raw while new synth channels default to natural-blend', () => {
    const legacy = parseMidiTrack({
      ...DEFAULT_MIDI_TRACK,
      notes: [{ id: 'n1', time: 500, length: 200, pitch: 60, velocity: 0.8 }],
    });
    expect(resolveMidiChannels(legacy)[0].mix).toEqual(RAW_MIDI_MIX);

    const legacyMulti = parseMidiTrack({
      version: 1,
      timbre: 'piano',
      notes: [],
      channels: [{ id: 'ch1', name: '钢琴', timbre: 'piano', enabled: true, notes: [] }],
      activeChannelId: 'ch1',
      exportMode: 'mount',
      mountBank: 'auto',
      mountName: 'hitnormal',
      laneVisible: true,
      laneHeight: 96,
      muted: false,
    });
    expect(resolveMidiChannels(legacyMulti)[0].mix).toEqual(RAW_MIDI_MIX);

    let track = parseMidiTrack(undefined);
    track = addSynthChannel(track, 'piano', '柔音副轨');
    const added = getActiveMidiChannel(track)!;
    expect(added.mix).toEqual(DEFAULT_NEW_SYNTH_MIX);

    const reparsed = parseMidiTrack(track);
    expect(getActiveMidiChannel(reparsed)?.mix).toEqual(MIDI_MIX_PRESETS['natural-blend']);
  });

  it('updates channel mix immutably (including legacy single-channel promotion) and propagates to scheduled notes', () => {
    let track = addNote(DEFAULT_MIDI_TRACK, { id: 'a', time: 1000, length: 250, pitch: 60, velocity: 0.8 });
    const firstId = getActiveMidiChannel(track)!.id;

    track = setSynthChannelMix(track, firstId, createMidiMixFromPreset('felt-piano'));
    const updated = getActiveMidiChannel(track)!;
    expect(updated.mix?.preset).toBe('felt-piano');
    expect(updated.notes).toHaveLength(1);

    const scheduled = collectEnabledMidiNotes(track);
    expect(scheduled[0].mix?.preset).toBe('felt-piano');
    expect(scheduled[0].channelId).toBe(firstId);
  });
});

describe('midiMixerDsp', () => {
  it.each([0, 0.002, 0.012, 0.04])('keeps a short envelope within %ss of onset', (remaining) => {
    const times: number[] = [];
    const record = (_value: number, time: number) => { times.push(time); };
    const param = { value: 1, setTargetAtTime: vi.fn(), setValueAtTime: record, linearRampToValueAtTime: record };
    const end = applyVoiceEnvelope(param, 0.8, 1, 0.001, createMidiMixFromPreset('felt-piano'), 1 + remaining);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(times[0]).toBe(1);
    expect(times.at(-1)).toBe(end);
    expect(end).toBe(1 + remaining);
  });

  function makeContext(sampleRate = 44100) {
    const makeParam = (initial = 0) => ({
      value: initial,
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      setTargetAtTime: vi.fn(),
      cancelScheduledValues: vi.fn(),
    });
    const makeNode = (numberOfInputs = 1, numberOfOutputs = 1) => ({
      numberOfInputs,
      numberOfOutputs,
      gain: makeParam(1),
      frequency: makeParam(1000),
      Q: makeParam(0.7),
      threshold: makeParam(0),
      knee: makeParam(0),
      ratio: makeParam(1),
      attack: makeParam(0.01),
      release: makeParam(0.15),
      pan: makeParam(0),
      type: 'lowpass',
      buffer: null as unknown,
      normalize: true,
      connect: vi.fn((dest: { numberOfInputs: number }, outputIndex = 0, inputIndex = 0) => {
        if (outputIndex < 0 || outputIndex >= numberOfOutputs ||
            inputIndex < 0 || inputIndex >= dest.numberOfInputs) {
          throw new DOMException(`Invalid port ${outputIndex} -> ${inputIndex}`, 'IndexSizeError');
        }
        return dest;
      }),
      disconnect: vi.fn(),
    });
    const filters: ReturnType<typeof makeNode>[] = [];
    const gains: ReturnType<typeof makeNode>[] = [];
    const ctx = {
      currentTime: 2.0,
      sampleRate,
      state: 'running',
      destination: makeNode(1, 0),
      resume: vi.fn(async () => {}),
      createGain: vi.fn(() => {
        const node = makeNode();
        gains.push(node);
        return node as unknown as GainNodeLike;
      }),
      createWaveShaper: vi.fn(() => ({ curve: null, oversample: 'none', connect: vi.fn(), disconnect: vi.fn() })),
      createBufferSource: vi.fn(),
      decodeAudioData: vi.fn(),
      createBiquadFilter: vi.fn(() => {
        const node = makeNode();
        filters.push(node);
        return node;
      }),
      createConvolver: vi.fn(() => {
        const node = makeNode();
        return Object.defineProperty(node, 'buffer', {
          set(buffer: { sampleRate: number } | null) {
            if (buffer && buffer.sampleRate !== sampleRate) {
              throw new DOMException('IR sample rate differs from context', 'NotSupportedError');
            }
          },
        });
      }),
      createDynamicsCompressor: vi.fn(() => makeNode()),
      createStereoPanner: vi.fn(() => makeNode()),
      createChannelSplitter: vi.fn((outputs = 6) => makeNode(1, outputs)),
      createChannelMerger: vi.fn((inputs = 6) => makeNode(inputs, 1)),
      createBuffer: vi.fn((channels: number, length: number, sampleRate: number) => {
        const data = Array.from({ length: channels }, () => new Float32Array(length));
        return {
          duration: length / sampleRate,
          numberOfChannels: channels,
          sampleRate,
          getChannelData: (c: number) => data[c] ?? data[0],
        };
      }),
    } as unknown as AudioContextLike & {
      createBuffer: (c: number, l: number, sr: number) => { getChannelData(c: number): Float32Array };
    };

    return { ctx, filters, gains, makeParam };
  }

  it('keeps the exact context sample rate when loading and replacing an impulse', () => {
    const { ctx } = makeContext(44100.5);
    const strip = createMidiChannelStrip(ctx, ctx.destination, createMidiMixFromPreset('felt-piano'));
    strip.update(createMidiMixFromPreset('warm-ambient'), 20);
    expect(createReverbImpulseBuffer(ctx, 1.4).sampleRate).toBe(44100.5);
  });

  it('routes raw and bypass directly, switching the same input back to DSP once', () => {
    const { ctx, filters } = makeContext();
    const strip = createMidiChannelStrip(ctx, ctx.destination, RAW_MIDI_MIX);
    expect(strip.input.connect).toHaveBeenLastCalledWith(ctx.destination);
    const felt = createMidiMixFromPreset('felt-piano');
    strip.update(felt, 20);
    expect(strip.input.disconnect).toHaveBeenCalledTimes(1);
    expect(strip.input.connect).toHaveBeenLastCalledWith(filters[0]);
    strip.update({ ...felt, bypass: true }, 20);
    strip.update(RAW_MIDI_MIX);
    expect(strip.input.disconnect).toHaveBeenCalledTimes(2);
    expect(strip.input.connect).toHaveBeenLastCalledWith(ctx.destination);
    expect(strip.input.connect).toHaveBeenCalledTimes(3);
  });

  it.each([8000, 22050, 32000])('bounds initial and automated cutoffs at %i Hz', (rate) => {
    const { ctx, filters } = makeContext(rate);
    const strip = createMidiChannelStrip(ctx, ctx.destination, RAW_MIDI_MIX);
    strip.update(createMidiMixFromPreset('bright-pop'), 20);
    for (const { frequency } of filters) {
      expect(frequency.value).toBeLessThanOrEqual(rate / 2);
      for (const [target] of frequency.setTargetAtTime.mock.calls) {
        expect(target).toBeLessThanOrEqual(rate / 2);
      }
    }
  });

  it('generates deterministic stereo impulse buffers and updates full DSP strips smoothly', () => {
    const { ctx, makeParam } = makeContext();
    const irA = createReverbImpulseBuffer(ctx, 1.4);
    const irB = createReverbImpulseBuffer(ctx, 1.4);
    expect(irA).toBe(irB);
    expect(irA.numberOfChannels).toBe(2);

    const strip = createMidiChannelStrip(ctx, ctx.destination, createMidiMixFromPreset('felt-piano'));
    strip.update(createMidiMixFromPreset('lofi-tape'), 20);
    strip.update({ ...createMidiMixFromPreset('lofi-tape'), bypass: true }, 20);
    strip.disconnect();

    const envParam = makeParam(0);
    const fadeEnd = applyVoiceEnvelope(
      envParam,
      0.8,
      1.0,
      0.2,
      createMidiMixFromPreset('felt-piano'),
    );
    expect(fadeEnd).toBeCloseTo(1.2 + 0.36);
    expect(envParam.setValueAtTime).toHaveBeenCalledWith(0.0001, 1.0);
    expect(envParam.linearRampToValueAtTime).toHaveBeenCalledWith(0.8, expect.closeTo(1.014, 4));
  });

  it('applies professional EQ bands, tape saturation, comp attack, reverb pre-delay, and reverb damping', () => {
    const { ctx, filters } = makeContext(48000);
    const lofi = createMidiMixFromPreset('lofi-tape');
    const strip = createMidiChannelStrip(ctx, ctx.destination, lofi);
    // filters: [0]=hpf, [1]=lpf, [2]=warmthLow, [3]=mudCut, [4]=presenceEq, [5]=airShelf, [6]=reverbPreHpf, [7]=reverbPostLpf
    expect(filters[2].frequency.value).toBe(190);
    expect(filters[3].frequency.value).toBe(320);
    expect(filters[4].frequency.value).toBe(3200);
    expect(filters[5].frequency.value).toBe(10000);
    expect(filters[3].gain.value).toBeCloseTo(lofi.mudCutDb, 5);
    expect(filters[4].gain.value).toBeCloseTo(lofi.presenceDb, 5);
    expect(filters[5].gain.value).toBeCloseTo(lofi.airDb, 5);
    expect(filters[7].frequency.value).toBe(lofi.reverbDampHz);

    const waveShapers = (ctx as unknown as { createWaveShaper: ReturnType<typeof vi.fn> }).createWaveShaper.mock.results;
    expect(waveShapers).toHaveLength(2);
    const saturatorNode = waveShapers[0].value as { curve: Float32Array | null; oversample: string };
    const softLimiterNode = waveShapers[1].value as { curve: Float32Array | null };
    expect(saturatorNode.curve).toBeInstanceOf(Float32Array);
    expect(saturatorNode.oversample).toBe('2x');
    expect(softLimiterNode.curve).toBeInstanceOf(Float32Array);

    const compMock = (ctx as unknown as { createDynamicsCompressor: ReturnType<typeof vi.fn> }).createDynamicsCompressor.mock.results[0].value;
    expect(compMock.attack.value).toBeCloseTo(lofi.compAttackMs / 1000, 5);

    strip.update(RAW_MIDI_MIX, 0);
    expect(saturatorNode.curve).toBeNull();
    expect(saturatorNode.oversample).toBe('none');

    const irZeroPre = createReverbImpulseBuffer(ctx, 1.2, 0);
    const irDelayed = createReverbImpulseBuffer(ctx, 1.2, 30);
    expect(irDelayed.getChannelData(0).length).toBeGreaterThan(irZeroPre.getChannelData(0).length);
    const silentPrefixMax = Math.max(...Array.from(irDelayed.getChannelData(0).subarray(0, Math.round(0.025 * 48000)), Math.abs));
    expect(silentPrefixMax).toBe(0);

    // Preset mudCutDb values must align cleanly with slider step grid
    const mudStep = MIDI_MIX_PARAM_BOUNDS.mudCutDb.step;
    for (const preset of MIDI_MIX_PRESET_LIST) {
      const steps = (preset.mix.mudCutDb - MIDI_MIX_PARAM_BOUNDS.mudCutDb.min) / mudStep;
      expect(steps).toBeCloseTo(Math.round(steps), 6);
    }

    // Fractional reverbDecay / preDelayMs must yield identical cached impulse buffers across live updates
    const irLive = createMidiChannelStrip(ctx, ctx.destination, {
      ...RAW_MIDI_MIX,
      preset: 'custom',
      reverbMix: 0.25,
      reverbDecay: 1.16,
      reverbPreDelayMs: 24.4,
    });
    const convolverMock = (ctx as unknown as { createConvolver: ReturnType<typeof vi.fn> }).createConvolver;
    const irSetterSpy = vi.spyOn(Object.getOwnPropertyDescriptor(convolverMock.mock.results[1].value, 'buffer')!, 'set');
    irLive.update({
      ...RAW_MIDI_MIX,
      preset: 'custom',
      reverbMix: 0.25,
      reverbDecay: 1.24,
      reverbPreDelayMs: 24.49,
    });
    expect(irSetterSpy).not.toHaveBeenCalled();
  });

  it('maintains equal-loudness defaults across presets, reverb IRs, compression, dry/wet, and stereo width', () => {
    for (const preset of MIDI_MIX_PRESET_LIST) {
      expect(preset.mix.gainDb).toBe(0);
    }

    const l2Norm = (arr: Float32Array) => {
      let sum = 0;
      for (let i = 0; i < arr.length; i++) sum += arr[i] * arr[i];
      return Math.sqrt(sum);
    };

    const { ctx: ctx44 } = makeContext(44100);
    const { ctx: ctx48 } = makeContext(48000);
    const ir44Short = createReverbImpulseBuffer(ctx44, 0.8);
    const ir48Long = createReverbImpulseBuffer(ctx48, 2.4);
    expect(l2Norm(ir44Short.getChannelData(0))).toBeCloseTo(0.78, 3);
    expect(l2Norm(ir48Long.getChannelData(0))).toBeCloseTo(0.78, 3);

    const { ctx, gains } = makeContext(48000);
    createMidiChannelStrip(ctx, ctx.destination, {
      ...RAW_MIDI_MIX,
      preset: 'custom',
      glueComp: 0.85,
      reverbMix: 0.5,
      stereoWidth: 1.5,
      warmthDb: 0,
      gainDb: 0,
    });
    const compMakeupGain = gains[1].gain.value;
    const dryGain = gains[2].gain.value;
    const wetGain = gains[3].gain.value;
    const llGain = gains[5].gain.value;
    const rlGain = gains[6].gain.value;

    expect(compMakeupGain).toBe(1);
    expect(dryGain * dryGain + wetGain * wetGain).toBeCloseTo(1, 5);
    expect(llGain * llGain + rlGain * rlGain).toBeCloseTo(1, 5);
  });
});
