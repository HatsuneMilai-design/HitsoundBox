import { entryKeyUrl } from '@/lib/api';
import { getAudioBlob } from '@/lib/audioCache';
import { decodeAudioDataWithFallback } from '@/lib/audio/wavFallback';
import { getMasterBus } from '../audio/outputBus';
import {
  getSharedAudioContext,
  type AudioBufferLike,
  type AudioContextLike,
  type BufferSourceLike,
  type GainNodeLike,
} from '../audio/trackPlayer';
import { SAMPLE_BUS_GAIN } from '../hitsound/sampleCache';
import {
  RAW_MIDI_MIX,
  getEffectiveMidiMix,
  isEffectiveRawMix,
  type MidiSynthMix,
} from './midiMixer';
import {
  applyVoiceEnvelope,
  createMidiChannelStrip,
  type MidiChannelStrip,
} from './midiMixerDsp';
import { loadCustomMidiSample } from './midiStore';
import {
  customMidiSampleUrl,
  getMidiTimbreCatalogItem,
  parseCustomMidiSampleUrl,
  pickSample,
  type TimbreSample,
} from './midiTimbres';
import { loadInstalledTimbreSamples } from './midiTimbreStore';
import {
  isBuiltinMidiTimbre,
  type BuiltinMidiTimbreId,
  type MidiCustomSample,
  type MidiNote,
  type MidiTimbreId,
} from './midiTrack';

const MAX_MIDI_VOICES = 24;
const MAX_TRACKED_VOICES = MAX_MIDI_VOICES * 4;
const MAX_CACHE_BYTES = 96 * 1024 * 1024;
const MAX_SAMPLE_SECONDS = 8;
const SAMPLE_TAIL_FADE_SECONDS = 0.2;
const RELEASE_FADE_MS = 120;
const MIN_SCHEDULED_DURATION_SECONDS = 0.04;
const STALE_SCHEDULE_TOLERANCE_S = 0.05;

export type MidiSamplerLoadState = 'idle' | 'loading' | 'ready' | 'fallback' | 'error';

export interface MidiSamplerStatus {
  timbre: MidiTimbreId;
  effectiveTimbre: MidiTimbreId;
  state: MidiSamplerLoadState;
  loadedCount: number;
  totalCount: number;
  message: string | null;
}

export interface MidiAuditionVoice {
  release(): void;
}

interface ActiveVoice {
  source: BufferSourceLike;
  gain: GainNodeLike;
  startAt: number;
  stopAt: number | null;
  scheduled: boolean;
  envelope?: { channelId: string; velocity: number; holdSec: number };
  released: boolean;
}

interface CacheEntry {
  url: string;
  buffer: AudioBufferLike;
  bytes: number;
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

function estimatePcmBytes(buf: AudioBufferLike): number {
  const frames = Math.round(buf.duration * buf.sampleRate);
  return Math.max(1024, frames * Math.max(1, buf.numberOfChannels) * 4);
}

/** Trim long piano recordings to 4s with a 200ms tail fadeout so chord polyphony stays crisp. */
function trimAndFadeBuffer(ctx: AudioContextLike, src: AudioBufferLike): AudioBufferLike {
  if (typeof ctx.createBuffer !== 'function') return src;
  const maxFrames = Math.max(1, Math.round(MAX_SAMPLE_SECONDS * src.sampleRate));
  const srcFrames = Math.round(src.duration * src.sampleRate);
  if (srcFrames <= maxFrames) return src;

  const chCount = Math.max(1, src.numberOfChannels);
  const out = ctx.createBuffer(chCount, maxFrames, src.sampleRate);
  const fadeFrames = Math.min(maxFrames, Math.round(SAMPLE_TAIL_FADE_SECONDS * src.sampleRate));
  const fadeStart = maxFrames - fadeFrames;

  for (let c = 0; c < chCount; c++) {
    const srcData = src.getChannelData(c);
    const dstData = out.getChannelData(c);
    const copyLen = Math.min(maxFrames, srcData.length);
    dstData.set(srcData.subarray(0, copyLen));
    for (let i = fadeStart; i < copyLen; i++) {
      const t = 1 - (i - fadeStart) / Math.max(1, fadeFrames);
      dstData[i] *= t;
    }
  }
  return out;
}

export class MidiSampler {
  private readonly context: AudioContextLike;
  private bus: GainNodeLike | null = null;
  private busVolume = 1;
  private sceneMultiplier = 1;

  private timbre: MidiTimbreId = 'piano';
  private effectiveTimbre: MidiTimbreId = 'piano';
  private activeCustomSample: MidiCustomSample | null = null;
  private statusState: MidiSamplerStatus = {
    timbre: 'piano',
    effectiveTimbre: 'piano',
    state: 'idle',
    loadedCount: 0,
    totalCount: 0,
    message: null,
  };

  private readonly listeners = new Set<(status: MidiSamplerStatus) => void>();
  private readonly catalogCache = new Map<BuiltinMidiTimbreId, readonly TimbreSample[]>();
  private readonly catalogInflight = new Map<BuiltinMidiTimbreId, Promise<readonly TimbreSample[]>>();
  private readonly timbreEpochs = new Map<BuiltinMidiTimbreId, number>();
  private readonly missingTimbres = new Set<BuiltinMidiTimbreId>();
  private readonly customFallbackUrls = new Map<string, string>();
  private readonly decodedCache = new Map<string, CacheEntry>();
  private readonly decodeInflight = new Map<string, Promise<AudioBufferLike | null>>();
  private readonly urlEpochs = new Map<string, number>();
  private cachedBytes = 0;

  private readonly voices: ActiveVoice[] = [];
  private activeChannelId: string | null = null;
  private readonly channelMixes = new Map<string, MidiSynthMix>();
  private readonly channelTimbres = new Map<string, { timbre: MidiTimbreId; customSample: MidiCustomSample | null }>();
  private readonly channelStrips = new Map<string, MidiChannelStrip>();
  private loadGeneration = 0;
  private scheduleGeneration = 0;
  private auditionGeneration = 0;
  private disposed = false;

  constructor(options?: { context?: AudioContextLike }) {
    this.context = options?.context ?? getSharedAudioContext();
  }

  get audioContext(): AudioContextLike {
    return this.context;
  }

  getStatus(): MidiSamplerStatus {
    return this.statusState;
  }

  subscribe(listener: (status: MidiSamplerStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitStatus(patch: Partial<MidiSamplerStatus>): void {
    this.statusState = { ...this.statusState, ...patch };
    for (const fn of this.listeners) {
      fn(this.statusState);
    }
  }

  private ensureBus(): GainNodeLike {
    if (!this.bus) {
      const gain = this.context.createGain();
      gain.gain.value = SAMPLE_BUS_GAIN * this.busVolume * this.sceneMultiplier;
      gain.connect(getMasterBus(this.context).input);
      this.bus = gain;
    }
    return this.bus;
  }

  disconnectBus(): void {
    for (const strip of this.channelStrips.values()) {
      strip.disconnect();
    }
    this.channelStrips.clear();
    if (!this.bus) return;
    try {
      this.bus.disconnect?.();
    } catch {
      // Ignore disconnect errors during teardown.
    }
    this.bus = null;
  }

  /** Sync per-synth mixer settings and timbres cleanly without interrupting ongoing voices. */
  setChannelMixes(
    channels: ReadonlyArray<{
      id: string;
      timbre?: MidiTimbreId;
      customSample?: MidiCustomSample | null;
      mix?: MidiSynthMix;
    }>,
    activeChannelId?: string | null,
  ): void {
    this.activeChannelId = activeChannelId ?? channels[0]?.id ?? null;
    const seen = new Set<string>();
    for (const ch of channels) {
      seen.add(ch.id);
      if (ch.timbre) {
        this.channelTimbres.set(ch.id, {
          timbre: ch.timbre,
          customSample: ch.timbre === 'custom' ? (ch.customSample ?? null) : null,
        });
      }
      const nextMix = ch.mix ?? RAW_MIDI_MIX;
      const prevMix = this.channelMixes.get(ch.id) ?? RAW_MIDI_MIX;
      this.channelMixes.set(ch.id, nextMix);
      const strip = this.channelStrips.get(ch.id);
      if (strip) {
        strip.update(nextMix, 20);
        const prev = getEffectiveMidiMix(prevMix);
        const next = getEffectiveMidiMix(nextMix);
        if (prev.attackMs !== next.attackMs || prev.releaseMs !== next.releaseMs) {
          // A strip update cannot change automation already queued on individual voices.
          for (const voice of this.voices) {
            const env = voice.envelope;
            if (!env || env.channelId !== ch.id || voice.released || voice.startAt <= this.context.currentTime) continue;
            const param = voice.gain.gain;
            param.cancelScheduledValues?.(voice.startAt);
            voice.stopAt = applyVoiceEnvelope(param, env.velocity, voice.startAt, env.holdSec, next) + 0.01;
            voice.source.stop(voice.stopAt);
          }
        }
      }
    }
    for (const id of [...this.channelMixes.keys()]) {
      if (!seen.has(id)) {
        this.channelMixes.delete(id);
      }
    }
    for (const id of [...this.channelTimbres.keys()]) {
      if (!seen.has(id)) {
        this.channelTimbres.delete(id);
      }
    }
    for (const [id, strip] of [...this.channelStrips.entries()]) {
      if (!seen.has(id)) {
        strip.disconnect();
        this.channelStrips.delete(id);
      }
    }
  }

  private getChannelDestination(channelId?: string | null): { destination: GainNodeLike; mix: MidiSynthMix } {
    const bus = this.ensureBus();
    const resolvedId = channelId === undefined ? this.activeChannelId : channelId;
    if (!resolvedId) {
      return { destination: bus, mix: RAW_MIDI_MIX };
    }
    const mix = this.channelMixes.get(resolvedId) ?? RAW_MIDI_MIX;
    let strip = this.channelStrips.get(resolvedId);
    if (!strip) {
      strip = createMidiChannelStrip(this.context, bus, mix);
      this.channelStrips.set(resolvedId, strip);
    }
    return { destination: strip.input, mix };
  }

  setBusVolume(volume: number): void {
    this.busVolume = clamp01(volume);
    this.applyBusGain(0);
  }

  setSceneMultiplier(multiplier: number, rampMs = 0): void {
    const next = Number.isFinite(multiplier) ? clamp01(multiplier) : 1;
    if (next === this.sceneMultiplier) return;
    this.sceneMultiplier = next;
    this.applyBusGain(rampMs);
  }

  private applyBusGain(rampMs: number): void {
    if (!this.bus) return;
    const target = SAMPLE_BUS_GAIN * this.busVolume * this.sceneMultiplier;
    const param = this.bus.gain;
    const canRamp =
      rampMs > 0 &&
      !!param.cancelScheduledValues &&
      !!param.setValueAtTime &&
      !!param.linearRampToValueAtTime;
    if (canRamp) {
      const now = this.context.currentTime;
      if (typeof param.cancelAndHoldAtTime === 'function') {
        param.cancelAndHoldAtTime(now);
      } else {
        const cur = Number.isFinite(param.value) ? param.value : target;
        param.cancelScheduledValues!(now);
        param.setValueAtTime!(cur, now);
      }
      param.linearRampToValueAtTime!(target, now + rampMs / 1000);
    } else {
      param.cancelScheduledValues?.(this.context.currentTime);
      param.value = target;
    }
  }

  setActiveTimbre(timbre: MidiTimbreId, customSample?: MidiCustomSample | null): void {
    if (timbre === 'custom' && customSample) {
      if (
        this.timbre === 'custom' &&
        this.activeCustomSample?.id === customSample.id &&
        this.activeCustomSample?.rootNote === customSample.rootNote &&
        this.statusState.state !== 'error'
      ) {
        return;
      }
      this.activeCustomSample = customSample;
      this.timbre = 'custom';
      this.effectiveTimbre = 'custom';
      void this.preloadCustomSample(customSample);
      return;
    }
    this.activeCustomSample = null;
    this.setTimbre(isBuiltinMidiTimbre(timbre) ? timbre : 'piano');
  }

  setTimbre(timbre: MidiTimbreId): void {
    if (timbre === 'custom') {
      if (this.activeCustomSample) {
        void this.preloadCustomSample(this.activeCustomSample);
        return;
      }
      timbre = 'piano';
    }
    this.activeCustomSample = null;
    if (this.timbre === timbre && this.statusState.state !== 'error') return;
    this.timbre = timbre;
    this.effectiveTimbre = timbre;
    void this.preload(timbre);
  }

  async preloadCustomSample(customSample: MidiCustomSample): Promise<readonly TimbreSample[]> {
    const gen = ++this.loadGeneration;
    this.timbre = 'custom';
    this.effectiveTimbre = 'custom';
    this.activeCustomSample = customSample;
    this.emitStatus({
      timbre: 'custom',
      effectiveTimbre: 'custom',
      state: 'loading',
      loadedCount: 0,
      totalCount: 1,
      message: null,
    });

    try {
      const samples = await this.getSamplesForChannel('custom', customSample);
      if (this.disposed || gen !== this.loadGeneration) return samples;
      if (samples.length === 0) {
        throw new Error(`找不到自定义音色「${customSample.name}」的音频数据`);
      }
      const buffer = await this.getOrDecodeBuffer(samples[0].url);
      if (this.disposed || gen !== this.loadGeneration) return samples;
      if (!buffer) {
        throw new Error(`自定义音色「${customSample.name}」解码失败`);
      }
      this.effectiveTimbre = 'custom';
      this.emitStatus({
        timbre: 'custom',
        effectiveTimbre: 'custom',
        state: 'ready',
        loadedCount: 1,
        totalCount: 1,
        message: null,
      });
      return samples;
    } catch (err) {
      if (this.disposed || gen !== this.loadGeneration) return [];
      this.emitStatus({
        timbre: 'custom',
        effectiveTimbre: 'custom',
        state: 'error',
        loadedCount: 0,
        totalCount: 0,
        message: err instanceof Error ? err.message : `自定义音色「${customSample.name}」加载失败`,
      });
      return [];
    }
  }

  async preload(timbre: MidiTimbreId = this.timbre): Promise<readonly TimbreSample[]> {
    if (timbre === 'custom') {
      if (this.activeCustomSample) {
        return this.preloadCustomSample(this.activeCustomSample);
      }
      timbre = 'piano';
    }
    const builtinTimbre: BuiltinMidiTimbreId = isBuiltinMidiTimbre(timbre) ? timbre : 'piano';
    const gen = ++this.loadGeneration;
    this.timbre = builtinTimbre;
    this.effectiveTimbre = builtinTimbre;
    this.emitStatus({
      timbre: builtinTimbre,
      effectiveTimbre: builtinTimbre,
      state: 'loading',
      loadedCount: 0,
      totalCount: 0,
      message: null,
    });

    try {
      const samples = await this.getOrLoadSamples(builtinTimbre);
      if (this.disposed || gen !== this.loadGeneration) return samples;
      this.effectiveTimbre = builtinTimbre;
      this.emitStatus({
        timbre: builtinTimbre,
        effectiveTimbre: builtinTimbre,
        state: 'ready',
        loadedCount: samples.length,
        totalCount: samples.length,
        message: null,
      });
      return samples;
    } catch (err) {
      if (this.disposed || gen !== this.loadGeneration) return [];
      if (builtinTimbre !== 'piano') {
        try {
          const fallbackSamples = await this.getOrLoadSamples('piano');
          if (this.disposed || gen !== this.loadGeneration) return fallbackSamples;
          this.effectiveTimbre = 'piano';
          const info = getMidiTimbreCatalogItem(builtinTimbre);
          this.emitStatus({
            timbre: builtinTimbre,
            effectiveTimbre: 'piano',
            state: 'fallback',
            loadedCount: fallbackSamples.length,
            totalCount: fallbackSamples.length,
            message: `${info.name}未下载，暂用基础钢琴`,
          });
          return fallbackSamples;
        } catch {
          // Fall through to error status if built-in piano also fails.
        }
      }
      this.emitStatus({
        timbre: builtinTimbre,
        effectiveTimbre: builtinTimbre,
        state: 'error',
        loadedCount: 0,
        totalCount: 0,
        message: err instanceof Error ? err.message : '音色加载失败',
      });
      return [];
    }
  }

  async getActiveSamples(): Promise<readonly TimbreSample[]> {
    if (this.timbre === 'custom' && this.activeCustomSample) {
      return this.getSamplesForChannel('custom', this.activeCustomSample);
    }
    const effective = isBuiltinMidiTimbre(this.effectiveTimbre) ? this.effectiveTimbre : null;
    const cached = effective ? this.catalogCache.get(effective) : undefined;
    if (cached && cached.length > 0) return cached;
    return this.preload(this.timbre);
  }

  /** Preload a timbre silently into cache (falling back to built-in piano if uninstalled). */
  async ensureTimbreLoaded(timbre: MidiTimbreId): Promise<readonly TimbreSample[]> {
    if (!isBuiltinMidiTimbre(timbre)) {
      if (timbre === 'custom' && this.activeCustomSample) {
        return this.getSamplesForChannel('custom', this.activeCustomSample);
      }
      return [];
    }
    const cached = this.catalogCache.get(timbre);
    if (cached && cached.length > 0) return cached;
    try {
      return await this.getOrLoadSamples(timbre);
    } catch {
      if (timbre !== 'piano') {
        try {
          return await this.getOrLoadSamples('piano');
        } catch {
          return [];
        }
      }
      return [];
    }
  }

  /** Resolve sample pool for a specific timbre (used by multi-synth playback and chord mixdown). */
  async getSamplesForTimbre(timbre: MidiTimbreId): Promise<readonly TimbreSample[]> {
    return this.ensureTimbreLoaded(timbre);
  }

  /** Resolve sample pool for a specific channel timbre + optional custom sample descriptor. */
  async getSamplesForChannel(
    timbre: MidiTimbreId,
    customSample?: MidiCustomSample | null,
  ): Promise<readonly TimbreSample[]> {
    if (timbre === 'custom') {
      if (!customSample) return [];
      const localUrl = customMidiSampleUrl(customSample.id);
      const fallback = customSample.source === 'library' && customSample.entryKey
        ? entryKeyUrl(customSample.entryKey) : null;
      let url: string | null = localUrl;
      if (!this.decodedCache.has(localUrl)) {
        if (fallback && this.customFallbackUrls.get(customSample.id) === fallback && this.decodedCache.has(fallback)) {
          url = fallback;
        } else {
          const stored = await loadCustomMidiSample(customSample.id).catch(() => null);
          if (!stored?.bytes.byteLength) {
            url = fallback;
            if (fallback) {
              this.customFallbackUrls.set(customSample.id, fallback);
              if (this.customFallbackUrls.size > 128) {
                this.customFallbackUrls.delete(this.customFallbackUrls.keys().next().value!);
              }
            }
          }
        }
      }
      if (!url) return [];
      return [
        {
          key: customSample.id,
          url,
          rootNote: customSample.rootNote,
          layer: 'single',
        },
      ];
    }
    return this.ensureTimbreLoaded(timbre);
  }

  invalidateCustomSample(id: string): void {
    this.customFallbackUrls.delete(id);
    const url = customMidiSampleUrl(id);
    this.urlEpochs.set(url, (this.urlEpochs.get(url) ?? 0) + 1);
    this.decodeInflight.delete(url);
    const entry = this.decodedCache.get(url);
    if (entry) {
      this.decodedCache.delete(url);
      this.cachedBytes = Math.max(0, this.cachedBytes - entry.bytes);
    }
  }

  private getTimbreEpoch(timbre: BuiltinMidiTimbreId): number {
    return this.timbreEpochs.get(timbre) ?? 0;
  }

  invalidateTimbre(timbre: BuiltinMidiTimbreId): void {
    this.timbreEpochs.set(timbre, this.getTimbreEpoch(timbre) + 1);
    const prev = this.catalogCache.get(timbre);
    this.catalogCache.delete(timbre);
    this.catalogInflight.delete(timbre);
    this.missingTimbres.delete(timbre);
    if (prev) {
      for (const s of prev) {
        this.urlEpochs.set(s.url, (this.urlEpochs.get(s.url) ?? 0) + 1);
        this.decodeInflight.delete(s.url);
        const entry = this.decodedCache.get(s.url);
        if (entry) {
          this.decodedCache.delete(s.url);
          this.cachedBytes = Math.max(0, this.cachedBytes - entry.bytes);
        }
      }
    }
  }

  private getOrLoadSamples(timbre: BuiltinMidiTimbreId): Promise<readonly TimbreSample[]> {
    const cached = this.catalogCache.get(timbre);
    if (cached) return Promise.resolve(cached);

    if (this.missingTimbres.has(timbre)) {
      return Promise.reject(new Error(`未找到可用音色样本（${timbre}）`));
    }

    const pending = this.catalogInflight.get(timbre);
    if (pending) return pending;

    const epoch = this.getTimbreEpoch(timbre);
    const inflightBox: { ref: Promise<readonly TimbreSample[]> | null } = { ref: null };
    const promise = (async () => {
      try {
        const samples = await loadInstalledTimbreSamples(timbre);
        if (samples.length === 0) {
          throw new Error(`未找到可用音色样本（${timbre}）`);
        }
        if (!this.disposed && this.getTimbreEpoch(timbre) === epoch) {
          this.missingTimbres.delete(timbre);
          this.catalogCache.set(timbre, samples);
        }
        return samples;
      } catch (err) {
        if (!this.disposed && this.getTimbreEpoch(timbre) === epoch && timbre !== 'piano') {
          this.missingTimbres.add(timbre);
        }
        throw err;
      } finally {
        if (inflightBox.ref && this.catalogInflight.get(timbre) === inflightBox.ref) {
          this.catalogInflight.delete(timbre);
        }
      }
    })();
    inflightBox.ref = promise;

    this.catalogInflight.set(timbre, promise);
    return promise;
  }

  async getOrDecodeBuffer(url: string): Promise<AudioBufferLike | null> {
    const hit = this.decodedCache.get(url);
    if (hit) {
      // Touch LRU order.
      this.decodedCache.delete(url);
      this.decodedCache.set(url, hit);
      return hit.buffer;
    }

    const inflight = this.decodeInflight.get(url);
    if (inflight) return inflight;

    const urlEpoch = this.urlEpochs.get(url) ?? 0;
    const taskBox: { ref: Promise<AudioBufferLike | null> | null } = { ref: null };
    const task = (async (): Promise<AudioBufferLike | null> => {
      try {
        const customId = parseCustomMidiSampleUrl(url);
        let ab: ArrayBuffer;
        if (customId) {
          const stored = await loadCustomMidiSample(customId);
          if (!stored || stored.bytes.byteLength === 0) return null;
          ab = stored.bytes.slice().buffer;
        } else {
          const blob = await getAudioBlob(url, { maxBytes: 20 * 1024 * 1024 });
          ab = await blob.arrayBuffer();
        }
        const decoded = await decodeAudioDataWithFallback(this.context, ab, {
          allowSilentEmpty: false,
        });
        const trimmed = trimAndFadeBuffer(this.context, decoded);
        const bytes = estimatePcmBytes(trimmed);

        if (!this.disposed && (this.urlEpochs.get(url) ?? 0) === urlEpoch) {
          while (this.cachedBytes + bytes > MAX_CACHE_BYTES && this.decodedCache.size > 0) {
            const oldestKey = this.decodedCache.keys().next().value;
            if (!oldestKey) break;
            const oldest = this.decodedCache.get(oldestKey);
            this.decodedCache.delete(oldestKey);
            if (oldest) this.cachedBytes -= oldest.bytes;
          }

          this.decodedCache.set(url, { url, buffer: trimmed, bytes });
          this.cachedBytes += bytes;
        }
        return trimmed;
      } catch {
        return null;
      } finally {
        if (taskBox.ref && this.decodeInflight.get(url) === taskBox.ref) {
          this.decodeInflight.delete(url);
        }
      }
    })();
    taskBox.ref = task;

    this.decodeInflight.set(url, task);
    return task;
  }

  private pickVoiceToSteal(incomingStartAt: number): ActiveVoice | null {
    // Prefer stealing the oldest voice that overlaps incomingStartAt (simultaneous polyphony cap).
    let candidate: ActiveVoice | null = null;
    let overlapCount = 0;
    for (const v of this.voices) {
      if (v.released) continue;
      const overlaps =
        v.startAt <= incomingStartAt + 0.005 && (v.stopAt === null || v.stopAt > incomingStartAt);
      if (overlaps) {
        overlapCount += 1;
        if (!candidate || v.startAt < candidate.startAt) {
          candidate = v;
        }
      }
    }
    if (overlapCount >= MAX_MIDI_VOICES && candidate) {
      return candidate;
    }
    if (this.voices.length >= MAX_TRACKED_VOICES) {
      const now = this.context.currentTime;
      const started = this.voices.find((v) => !v.released && v.startAt <= now + 0.005);
      return started ?? this.voices[0] ?? null;
    }
    return null;
  }

  private registerVoice(voice: ActiveVoice): void {
    // Drop already-finished scheduled voices if onended didn't fire yet (e.g. headless mock).
    const now = this.context.currentTime;
    for (let i = this.voices.length - 1; i >= 0; i--) {
      const v = this.voices[i];
      if (v.stopAt !== null && v.stopAt < now - 0.05) {
        this.voices.splice(i, 1);
      }
    }

    let victim = this.pickVoiceToSteal(voice.startAt);
    while (victim) {
      const idx = this.voices.indexOf(victim);
      if (idx >= 0) this.voices.splice(idx, 1);
      this.fadeOutAndStop(victim, 15);
      victim = this.pickVoiceToSteal(voice.startAt);
    }

    this.voices.push(voice);
    voice.source.onended = () => {
      const idx = this.voices.indexOf(voice);
      if (idx >= 0) this.voices.splice(idx, 1);
      try {
        voice.source.disconnect();
        voice.gain.disconnect?.();
      } catch {
        // Ignore duplicate disconnects.
      }
    };
  }

  private fadeOutAndStop(voice: ActiveVoice, fadeMs: number): void {
    if (voice.released) return;
    voice.released = true;
    const now = this.context.currentTime;
    const param = voice.gain.gain;

    // Unstarted scheduled voices cancel cleanly without creating trailing clicks.
    if (voice.startAt > now) {
      try {
        param.cancelScheduledValues?.(now);
        param.value = 0;
        voice.source.stop(now);
      } catch {
        // Ignore already-stopped nodes.
      }
      return;
    }

    const fadeSec = Math.max(0.01, fadeMs / 1000);
    try {
      if (param.cancelAndHoldAtTime) {
        param.cancelAndHoldAtTime(now);
      } else {
        const current = param.value;
        param.cancelScheduledValues?.(now);
        param.setValueAtTime?.(current, now);
      }
      param.setTargetAtTime(0.0001, now, fadeSec / 3);
      voice.source.stop(now + fadeSec + 0.02);
    } catch {
      // Ignore already-stopped nodes.
    }
  }

  audition(pitch: number, velocity = 0.8, channelId?: string | null, preview?: MidiCustomSample): MidiAuditionVoice {
    let released = false;
    let voice: ActiveVoice | null = null;
    const startGen = this.auditionGeneration;
    const clampedVel = Math.max(0.05, Math.min(1, velocity));
    const targetChannelId = channelId === undefined ? this.activeChannelId : channelId;

    void (async () => {
      const chMeta = preview
        ? { timbre: 'custom' as const, customSample: preview }
        : targetChannelId ? this.channelTimbres.get(targetChannelId) : undefined;
      const samples = chMeta
        ? await this.getSamplesForChannel(chMeta.timbre, chMeta.customSample)
        : await this.getActiveSamples();
      if (this.disposed || startGen !== this.auditionGeneration || released) return;
      const picked = pickSample(samples, pitch, clampedVel);
      if (!picked) return;

      const buffer = await this.getOrDecodeBuffer(picked.sample.url);
      if (!buffer || this.disposed || startGen !== this.auditionGeneration || released) return;

      await getMasterBus(this.context).ready;
      if (this.disposed || startGen !== this.auditionGeneration || released) return;
      if (this.context.state === 'suspended' || this.context.state === 'interrupted') {
        void this.context.resume().catch(() => {});
      }

      const { destination, mix } = this.getChannelDestination(targetChannelId);
      const eff = getEffectiveMidiMix(mix);
      const source = this.context.createBufferSource();
      const gain = this.context.createGain();
      const now = this.context.currentTime;

      source.buffer = buffer;
      source.playbackRate.value = picked.ratio;
      if (eff.attackMs > 0.5 && !isEffectiveRawMix(mix)) {
        const attackSec = eff.attackMs / 1000;
        gain.gain.value = 0.0001;
        gain.gain.setValueAtTime?.(0.0001, now);
        gain.gain.linearRampToValueAtTime?.(clampedVel, now + attackSec);
      } else {
        gain.gain.value = clampedVel;
        gain.gain.setValueAtTime?.(clampedVel, now);
      }
      source.connect(gain);
      gain.connect(destination);

      voice = {
        source,
        gain,
        startAt: now,
        stopAt: null,
        scheduled: false,
        released: false,
      };
      this.registerVoice(voice);
      source.start(now);
    })();

    return {
      release: () => {
        if (released) return;
        released = true;
        if (voice) {
          const latestMix = targetChannelId ? this.channelMixes.get(targetChannelId) : undefined;
          const releaseMs = isEffectiveRawMix(latestMix)
            ? RELEASE_FADE_MS
            : Math.max(RELEASE_FADE_MS, getEffectiveMidiMix(latestMix).releaseMs);
          this.fadeOutAndStop(voice, releaseMs);
        }
      },
    };
  }

  async scheduleNote(
    note: MidiNote,
    when: number,
    playbackRate = 1,
    timbre?: MidiTimbreId,
    channelId?: string,
    customSample?: MidiCustomSample,
  ): Promise<void> {
    if (this.disposed) return;
    const gen = this.scheduleGeneration;
    const samples = timbre === 'custom'
      ? await this.getSamplesForChannel('custom', customSample)
      : timbre
        ? await this.getSamplesForTimbre(timbre)
        : await this.getActiveSamples();
    if (this.disposed || gen !== this.scheduleGeneration) return;

    const picked = pickSample(samples, note.pitch, note.velocity);
    if (!picked) return;

    const buffer = await this.getOrDecodeBuffer(picked.sample.url);
    if (!buffer || this.disposed || gen !== this.scheduleGeneration) return;

    await getMasterBus(this.context).ready;
    if (this.disposed || gen !== this.scheduleGeneration) return;

    const now = this.context.currentTime;
    if (when < now - STALE_SCHEDULE_TOLERANCE_S) return;
    const startAt = Math.max(now, when);
    const rate = Math.max(0.1, playbackRate);
    const durSec = Math.max(MIN_SCHEDULED_DURATION_SECONDS, note.length / 1000 / rate);

    const targetChannelId = channelId ?? this.activeChannelId;
    const { destination, mix } = this.getChannelDestination(targetChannelId);
    const source = this.context.createBufferSource();
    const gain = this.context.createGain();
    const amp = Math.max(0.05, Math.min(1, note.velocity));

    source.buffer = buffer;
    source.playbackRate.value = picked.ratio;
    const stopAt = applyVoiceEnvelope(gain.gain, amp, startAt, durSec, mix);
    source.connect(gain);
    gain.connect(destination);

    const active: ActiveVoice = {
      source,
      gain,
      startAt,
      stopAt: stopAt + 0.01,
      scheduled: true,
      envelope: targetChannelId ? { channelId: targetChannelId, velocity: amp, holdSec: durSec } : undefined,
      released: false,
    };
    this.registerVoice(active);
    source.start(startAt);
    source.stop(stopAt + 0.01);
  }

  stopScheduled(fadeMs = 40): void {
    this.scheduleGeneration += 1;
    const snapshot = [...this.voices];
    for (const v of snapshot) {
      if (v.scheduled) {
        this.fadeOutAndStop(v, fadeMs);
      }
    }
  }

  stopAudition(fadeMs = 40): void {
    this.auditionGeneration += 1;
    const snapshot = [...this.voices];
    for (const v of snapshot) {
      if (!v.scheduled) {
        this.fadeOutAndStop(v, fadeMs);
      }
    }
  }

  stopAll(fadeMs = 40): void {
    this.scheduleGeneration += 1;
    this.auditionGeneration += 1;
    const snapshot = [...this.voices];
    for (const v of snapshot) {
      this.fadeOutAndStop(v, fadeMs);
    }
  }

  reset(): void {
    this.stopAll(40);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopAll(20);
    this.disconnectBus();
    this.listeners.clear();
  }
}
