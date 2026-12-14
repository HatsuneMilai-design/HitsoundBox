import { afterEach, expect, it, vi } from 'vitest';
import { createMidiMixFromPreset } from '@/editor/midi/midiMixer';
import { renderChordPcm, MIDI_RENDER_SAMPLE_RATE as rate } from '@/editor/midi/midiRender';

const starts: number[] = [];
const createBuffer = vi.fn((_channels: number, frames: number) => ({
  getChannelData: () => new Float32Array(frames),
}));
const playbackRates: number[] = [];
class Offline {
  readonly frames: number;
  constructor(_channels: number, frames: number) { this.frames = frames; }
  createBuffer = createBuffer;
  createBufferSource() {
    const rateObj = { value: 1 };
    return {
      playbackRate: rateObj,
      connect() {},
      start(t: number) {
        starts.push(t);
        playbackRates.push(rateObj.value);
      },
      stop() {},
    };
  }
  createGain() { return { connect() {}, gain: { setValueAtTime() {}, linearRampToValueAtTime() {} } }; }
  async startRendering() {
    const data = new Float32Array(this.frames);
    data[0] = 4;
    return { getChannelData: () => data, numberOfChannels: 2 };
  }
}
const sampler = {
  getActiveSamples: async () => [{ url: 'a', key: 'a', rootNote: 60, layer: 'single' as const }],
  getOrDecodeBuffer: async () => ({ duration: 1, numberOfChannels: 1, sampleRate: rate,
    length: rate, getChannelData: () => new Float32Array(rate) }),
};
const notes = [991, 999].map(time => ({ id: String(time), time, pitch: 60, length: 100, velocity: 1 }));
afterEach(() => { starts.length = 0; playbackRates.length = 0; createBuffer.mockClear(); vi.unstubAllGlobals(); });

it('allocates one sample buffer per URL and preserves early arpeggio intervals', async () => {
  vi.stubGlobal('OfflineAudioContext', Offline);
  const result = await renderChordPcm(sampler, notes, 1000);
  expect(starts).toEqual([0, 0.008]);
  expect(createBuffer).toHaveBeenCalledTimes(1);
  expect(result.renderedNotes).toBe(2);
});

it('retains long base tails and their level when a chord peaks elsewhere', async () => {
  vi.stubGlobal('OfflineAudioContext', Offline);
  const base = new Float32Array(9 * 8000).fill(0.75);
  const result = await renderChordPcm(sampler, notes, 1000, { sampleRate: 8000, channels: [base] });
  expect(result.channels[0]).toHaveLength(9 * rate);
  expect(result.channels[0][8 * rate]).toBeCloseTo(0.75);
  expect(result.channels[0][0]).toBeCloseTo(0.99);
});

it('reports a zero-note decode and honors cancellation during decode', async () => {
  vi.stubGlobal('OfflineAudioContext', Offline);
  const result = await renderChordPcm({ ...sampler, getOrDecodeBuffer: async () => null }, notes, 1000);
  expect(result.renderedNotes).toBe(0);
  const abort = new AbortController();
  const decoding = { ...sampler, getOrDecodeBuffer: async () => { abort.abort(); return null; } };
  await expect(renderChordPcm(decoding, notes, 1000, null, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
});

it('extends render tail for reverb/release mixes without clipping', async () => {
  vi.stubGlobal('OfflineAudioContext', Offline);
  const warmMix = createMidiMixFromPreset('warm-ambient');
  const mixedNotes = notes.map((n) => ({ ...n, channelId: 'ch1', mix: warmMix }));
  const result = await renderChordPcm(sampler, mixedNotes, 1000);
  expect(result.renderedNotes).toBe(2);
  expect(result.channels[0].length).toBeGreaterThan(rate);
});

it('resolves custom timbre samples via getSamplesForChannel and transposes by rootNote', async () => {
  vi.stubGlobal('OfflineAudioContext', Offline);
  const customSampler = {
    ...sampler,
    getSamplesForChannel: vi.fn(async (_timbre, custom) =>
      custom ? [{ url: `hsb-custom-midi://${custom.id}`, key: custom.id, rootNote: custom.rootNote, layer: 'single' as const }] : [],
    ),
  };
  const customNote = {
    id: 'c1',
    time: 1000,
    pitch: 72,
    length: 120,
    velocity: 0.9,
    timbre: 'custom' as const,
    channelId: 'ch-custom',
    customSample: {
      id: 'cs_render_1',
      name: 'bell',
      source: 'local' as const,
      rootNote: 60,
    },
  };
  const res = await renderChordPcm(customSampler, [customNote], 1000);
  expect(res.renderedNotes).toBe(1);
  expect(customSampler.getSamplesForChannel).toHaveBeenCalledWith('custom', customNote.customSample);
  expect(playbackRates).toEqual([2]);
});
