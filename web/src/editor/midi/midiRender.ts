import type { AudioContextLike, AudioParamLike } from '../audio/trackPlayer';
import {
  MIDI_MIX_MAX_EXTRA_TAIL_SECONDS,
  estimateMixTailSeconds,
  isEffectiveRawMix,
  midiMixSignature,
  type MidiSynthMix,
} from './midiMixer';
import {
  applyVoiceEnvelope,
  createMidiChannelStrip,
  type MidiChannelStrip,
} from './midiMixerDsp';
import { pickSample, type TimbreSample } from './midiTimbres';
import type { MidiSampler } from './midiSampler';
import type { MidiCustomSample, MidiNote, MidiTimbreId } from './midiTrack';

export type RenderableMidiNote = MidiNote & {
  timbre?: MidiTimbreId;
  customSample?: MidiCustomSample;
  channelId?: string;
  mix?: MidiSynthMix;
};

export interface RenderChordSamplerLike {
  getActiveSamples: MidiSampler['getActiveSamples'];
  getOrDecodeBuffer: MidiSampler['getOrDecodeBuffer'];
  getSamplesForTimbre?: (timbre: MidiTimbreId) => Promise<readonly TimbreSample[]>;
  getSamplesForChannel?: (
    timbre: MidiTimbreId,
    customSample?: MidiCustomSample | null,
  ) => Promise<readonly TimbreSample[]>;
}

export interface PcmAudio {
  renderedNotes?: number;
  sampleRate: number;
  channels: Float32Array<ArrayBuffer>[];
}

export const MIDI_RENDER_SAMPLE_RATE = 44100;
export const MIDI_RENDER_MAX_SECONDS = 8;
export const MIDI_RENDER_TAIL_FADE_S = 0.08;
export const MIDI_RENDER_MIX_TAIL_CAP_SECONDS = MIDI_MIX_MAX_EXTRA_TAIL_SECONDS;

export function chordStartTime(notes: readonly MidiNote[], anchorTime: number): number {
  return notes.reduce((start, note) => Math.min(start, note.time), anchorTime);
}

export async function renderChordPcm(
  sampler: RenderChordSamplerLike,
  notes: readonly RenderableMidiNote[],
  anchorTime: number,
  base?: PcmAudio | null,
  signal?: AbortSignal,
): Promise<PcmAudio> {
  signal?.throwIfAborted();
  const OfflineCtor = globalThis.OfflineAudioContext;
  if (!OfflineCtor) {
    throw new Error('当前环境不支持离线音频渲染（OfflineAudioContext）');
  }

  let defaultSamples: readonly TimbreSample[] | null = null;
  const timbreSampleCache = new Map<string, readonly TimbreSample[]>();
  const resolveSamplesForNote = async (note: RenderableMidiNote): Promise<readonly TimbreSample[]> => {
    const timbre = note.timbre;
    if (timbre === 'custom') {
      if (!note.customSample) return [];
      const cacheKey = `custom:${note.customSample.id}:${note.customSample.rootNote}`;
      const hit = timbreSampleCache.get(cacheKey);
      if (hit) return hit;
      const loaded = sampler.getSamplesForChannel
        ? await sampler.getSamplesForChannel('custom', note.customSample)
        : [];
      timbreSampleCache.set(cacheKey, loaded);
      return loaded;
    }
    if (timbre && sampler.getSamplesForChannel) {
      const hit = timbreSampleCache.get(timbre);
      if (hit) return hit;
      const loaded = await sampler.getSamplesForChannel(timbre, null);
      timbreSampleCache.set(timbre, loaded);
      return loaded;
    }
    if (timbre && sampler.getSamplesForTimbre) {
      const hit = timbreSampleCache.get(timbre);
      if (hit) return hit;
      const loaded = await sampler.getSamplesForTimbre(timbre);
      timbreSampleCache.set(timbre, loaded);
      return loaded;
    }
    if (!defaultSamples) {
      defaultSamples = await sampler.getActiveSamples();
    }
    return defaultSamples;
  };
  const resolved: Array<{
    note: RenderableMidiNote;
    offsetSec: number;
    durSec: number;
    capSec: number;
    ratio: number;
    url: string;
    buffer: NonNullable<Awaited<ReturnType<MidiSampler['getOrDecodeBuffer']>>>;
  }> = [];

  const start = chordStartTime(notes, anchorTime);
  let maxEndSec = base?.channels[0] && base.sampleRate > 0 ? base.channels[0].length / base.sampleRate : 0;
  const decoded = new Map<string, Awaited<ReturnType<MidiSampler['getOrDecodeBuffer']>>>();

  for (const note of notes) {
    const samples = await resolveSamplesForNote(note);
    signal?.throwIfAborted();
    const picked = pickSample(samples, note.pitch, note.velocity);
    if (!picked) continue;
    const url = picked.sample.url;
    if (!decoded.has(url)) decoded.set(url, await sampler.getOrDecodeBuffer(url));
    signal?.throwIfAborted();
    const buffer = decoded.get(url);
    if (!buffer || buffer.numberOfChannels <= 0 || buffer.duration <= 0) continue;

    const offsetSec = (note.time - start) / 1000;
    const desiredHold = Math.max(0.04, note.length / 1000);
    const pitchedAvail = buffer.duration / Math.max(0.05, picked.ratio);
    const durSec = Math.min(desiredHold, pitchedAvail);
    const tailSec = estimateMixTailSeconds(note.mix);
    const capSec = isEffectiveRawMix(note.mix)
      ? MIDI_RENDER_MAX_SECONDS
      : MIDI_RENDER_MAX_SECONDS + MIDI_RENDER_MIX_TAIL_CAP_SECONDS;
    const endSec = Math.min(capSec, offsetSec + durSec + tailSec);
    if (offsetSec >= MIDI_RENDER_MAX_SECONDS) continue;

    resolved.push({ note, offsetSec, durSec, capSec, ratio: picked.ratio, url, buffer });
    if (endSec > maxEndSec) maxEndSec = endSec;
  }

  const cappedSec = Math.min(30, Math.max(0.05, maxEndSec));
  const totalFrames = Math.max(256, Math.ceil(cappedSec * MIDI_RENDER_SAMPLE_RATE));
  const offline = new OfflineCtor(2, totalFrames, MIDI_RENDER_SAMPLE_RATE);

  const buffers = new Map<string, AudioBuffer>();
  const channelStrips = new Map<string, MidiChannelStrip>();
  const getChannelStrip = (note: RenderableMidiNote): MidiChannelStrip => {
    const key = `${note.channelId ?? ''}|${midiMixSignature(note.mix)}`;
    let strip = channelStrips.get(key);
    if (!strip) {
      strip = createMidiChannelStrip(
        offline as unknown as AudioContextLike,
        offline.destination,
        note.mix,
      );
      channelStrips.set(key, strip);
    }
    return strip;
  };

  for (const item of resolved) {
    let audioBuf = buffers.get(item.url);
    if (!audioBuf) {
      const left = item.buffer.getChannelData(0);
      const right = item.buffer.numberOfChannels > 1 ? item.buffer.getChannelData(1) : left;
      audioBuf = offline.createBuffer(2, left.length, item.buffer.sampleRate);
      audioBuf.getChannelData(0).set(left);
      audioBuf.getChannelData(1).set(right);
      buffers.set(item.url, audioBuf);
    }
    const src = offline.createBufferSource();
    src.buffer = audioBuf;
    src.playbackRate.value = item.ratio;

    const gain = offline.createGain();
    const fadeEnd = applyVoiceEnvelope(
      gain.gain as unknown as AudioParamLike,
      item.note.velocity,
      item.offsetSec,
      item.durSec,
      item.note.mix,
      item.capSec,
    );
    const strip = getChannelStrip(item.note);

    src.connect(gain);
    gain.connect(strip.input as unknown as AudioNode);
    src.start(item.offsetSec);
    src.stop(Math.min(item.capSec, fadeEnd + 0.005));
  }

  const rendered = await offline.startRendering();
  signal?.throwIfAborted();
  const out0 = new Float32Array(rendered.getChannelData(0));
  const out1 = new Float32Array(rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : out0);

  let peak = 0;
  for (let i = 0; i < out0.length; i++) {
    const a0 = Math.abs(out0[i]);
    const a1 = Math.abs(out1[i]);
    if (a0 > peak) peak = a0;
    if (a1 > peak) peak = a1;
  }
  if (peak > 0.99 && Number.isFinite(peak)) {
    const scale = 0.99 / peak;
    for (let i = 0; i < out0.length; i++) {
      out0[i] *= scale;
      out1[i] *= scale;
    }
  }

  // Limit the MIDI bus first. Only combined samples crossing the ceiling need limiting.
  if (base && base.sampleRate > 0 && base.channels.length) {
    const step = base.sampleRate / MIDI_RENDER_SAMPLE_RATE;
    for (const [channel, out] of [out0, out1].entries()) {
      const source = base.channels[channel] ?? base.channels[0];
      const frames = Math.min(out.length, Math.ceil(source.length / step));
      for (let i = 0; i < frames; i++) {
        const position = i * step;
        const index = Math.floor(position);
        const left = source[index];
        const right = source[index + 1] ?? left;
        const mixed = out[i] + left + (right - left) * (position - index);
        out[i] = Math.min(0.99, Math.max(-0.99, mixed));
      }
    }
  }

  return {
    sampleRate: MIDI_RENDER_SAMPLE_RATE,
    channels: [out0, out1],
    renderedNotes: resolved.length,
  };
}
