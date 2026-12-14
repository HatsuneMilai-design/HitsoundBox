import {
  DEFAULT_NOTE_RELEASE_SECONDS,
  dbToLinear,
  getEffectiveMidiMix,
  isEffectiveRawMix,
  type MidiSynthMix,
} from './midiMixer';

export interface DspAudioBufferLike {
  readonly duration: number;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

export interface DspAudioParamLike {
  value: number;
  setTargetAtTime(value: number, startTime: number, timeConstant: number): void;
  setValueAtTime?(value: number, startTime: number): void;
  linearRampToValueAtTime?(value: number, endTime: number): void;
  cancelScheduledValues?(cancelTime: number): void;
}

export interface DspGainNodeLike {
  gain: DspAudioParamLike;
  connect(node: unknown, outputIndex?: number, inputIndex?: number): void;
  disconnect?(): void;
}

export interface DspAudioContextLike {
  currentTime: number;
  sampleRate?: number;
  createGain(): DspGainNodeLike;
  createBuffer?(numberOfChannels: number, length: number, sampleRate: number): DspAudioBufferLike;
}

interface BiquadFilterNodeLike {
  type: string;
  frequency: DspAudioParamLike;
  Q: DspAudioParamLike;
  gain: DspAudioParamLike;
  connect(node: unknown): void;
  disconnect?(): void;
}

interface ConvolverNodeLike {
  buffer: DspAudioBufferLike | null;
  normalize: boolean;
  connect(node: unknown): void;
  disconnect?(): void;
}

interface DynamicsCompressorNodeLike {
  threshold: DspAudioParamLike;
  knee: DspAudioParamLike;
  ratio: DspAudioParamLike;
  attack: DspAudioParamLike;
  release: DspAudioParamLike;
  connect(node: unknown): void;
  disconnect?(): void;
}

interface StereoPannerNodeLike {
  pan: DspAudioParamLike;
  connect(node: unknown): void;
  disconnect?(): void;
}

interface ChannelSplitterNodeLike {
  connect(node: unknown, outputIndex?: number, inputIndex?: number): void;
  disconnect?(): void;
}

interface ChannelMergerNodeLike {
  connect(node: unknown): void;
  disconnect?(): void;
}

interface FullWebAudioContextLike extends DspAudioContextLike {
  createBiquadFilter(): BiquadFilterNodeLike;
  createConvolver(): ConvolverNodeLike;
  createDynamicsCompressor(): DynamicsCompressorNodeLike;
  createStereoPanner?(): StereoPannerNodeLike;
  createChannelSplitter?(numberOfOutputs?: number): ChannelSplitterNodeLike;
  createChannelMerger?(numberOfInputs?: number): ChannelMergerNodeLike;
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): DspAudioBufferLike;
}

export interface MidiChannelStrip {
  readonly input: DspGainNodeLike;
  update(mix?: MidiSynthMix | null, rampMs?: number): void;
  disconnect(): void;
}

const IR_CACHE = new WeakMap<object, Map<string, DspAudioBufferLike>>();

function supportsFullDsp(ctx: DspAudioContextLike): ctx is FullWebAudioContextLike {
  const c = ctx as Partial<FullWebAudioContextLike>;
  return (
    typeof c.createBiquadFilter === 'function' &&
    typeof c.createConvolver === 'function' &&
    typeof c.createDynamicsCompressor === 'function' &&
    typeof c.createBuffer === 'function'
  );
}

function setParamSmooth(
  param: DspAudioParamLike | undefined,
  value: number,
  now: number,
  rampMs: number,
): void {
  if (!param) return;
  if (rampMs > 0 && typeof param.setTargetAtTime === 'function') {
    param.setTargetAtTime(value, now, Math.max(0.004, rampMs / 1000 / 3));
  } else {
    param.cancelScheduledValues?.(now);
    param.value = value;
  }
}

/** Deterministic PRNG (Mulberry32) so live and offline reverb IRs are identical. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generate a stereo dark Room/Plate impulse response buffer.
 * Uses deterministic noise + dual-stage decay + gentle 1-pole low-pass damping so the wet tail
 * sits warmly behind dry music rather than sounding metallic or bright.
 */
export function createReverbImpulseBuffer(
  ctx: { createBuffer: FullWebAudioContextLike['createBuffer']; sampleRate?: number },
  decaySeconds: number,
): DspAudioBufferLike {
  // ConvolverNode requires an exact match, including fractional sample rates.
  const sampleRate = ctx.sampleRate ?? 44100;
  const clampedDecay = Math.min(3.5, Math.max(0.35, Number.isFinite(decaySeconds) ? decaySeconds : 1.2));
  const decayKey = `${sampleRate}:${clampedDecay.toFixed(2)}`;

  let cache = IR_CACHE.get(ctx as object);
  if (!cache) {
    cache = new Map();
    IR_CACHE.set(ctx as object, cache);
  }
  const hit = cache.get(decayKey);
  if (hit) return hit;

  const preDelayFrames = Math.round(0.012 * sampleRate);
  const tailFrames = Math.max(256, Math.round(clampedDecay * 1.15 * sampleRate));
  const totalFrames = preDelayFrames + tailFrames;
  const buffer = ctx.createBuffer(2, totalFrames, sampleRate);

  const randL = mulberry32(0x9e3779b9 ^ Math.round(clampedDecay * 100));
  const randR = mulberry32(0x85ebca6b ^ Math.round(clampedDecay * 100));

  // Exponential decay reaching -60 dB around clampedDecay seconds.
  const decayRate = Math.log(1000) / Math.max(0.2, clampedDecay);

  for (let ch = 0; ch < 2; ch++) {
    const out = buffer.getChannelData(ch);
    const rand = ch === 0 ? randL : randR;
    let lpState = 0;
    let hpPrevIn = 0;
    let hpPrevOut = 0;
    let energy = 0;

    for (let i = preDelayFrames; i < totalFrames; i++) {
      const t = (i - preDelayFrames) / sampleRate;
      const white = rand() * 2 - 1;
      // Early cluster sheen + smooth exponential tail
      const earlyBoost = t < 0.045 ? 1.25 : 1.0;
      const env = earlyBoost * Math.exp(-decayRate * t);

      // Time-varying 1-pole low-pass damping: tail darkens as it decays
      const lpAlpha = Math.max(0.16, 0.58 - 0.34 * Math.min(1, t / clampedDecay));
      lpState = lpState + lpAlpha * (white - lpState);

      // Gentle DC/low-end clean-up
      const hpOut = 0.985 * (hpPrevOut + lpState - hpPrevIn);
      hpPrevIn = lpState;
      hpPrevOut = hpOut;

      const sample = hpOut * env;
      out[i] = sample;
      energy += sample * sample;
    }

    // Normalize L2 energy so wet tail loudness stays independent of sample rate and decay time.
    const l2 = Math.sqrt(energy);
    const norm = l2 > 1e-5 ? 0.78 / l2 : 1;
    for (let i = preDelayFrames; i < totalFrames; i++) {
      out[i] *= norm;
    }
  }

  if (cache.size > 12) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(decayKey, buffer);
  return buffer;
}

/**
 * Create a per-synth channel strip that works identically in live AudioContext and OfflineAudioContext.
 * Degrades gracefully to a plain GainNode in minimal headless test mocks.
 */
export function createMidiChannelStrip(
  ctx: DspAudioContextLike,
  destination: unknown,
  initialMix?: MidiSynthMix | null,
): MidiChannelStrip {
  const input = ctx.createGain();
  // Ensure mono samples up-mix cleanly to stereo before Mid/Side width processing.
  const inputMeta = input as unknown as {
    channelCount?: number;
    channelCountMode?: string;
    channelInterpretation?: string;
  };
  try {
    inputMeta.channelCount = 2;
    inputMeta.channelCountMode = 'explicit';
    inputMeta.channelInterpretation = 'speakers';
  } catch {
    // Ignore on read-only mocks.
  }

  if (!supportsFullDsp(ctx)) {
    const outGain = ctx.createGain();
    input.connect(outGain);
    outGain.connect(destination);

    const applyFallback = (mix?: MidiSynthMix | null, rampMs = 0) => {
      const eff = getEffectiveMidiMix(mix);
      setParamSmooth(outGain.gain, dbToLinear(eff.gainDb), ctx.currentTime, rampMs);
    };
    applyFallback(initialMix, 0);

    return {
      input,
      update: applyFallback,
      disconnect: () => {
        try {
          input.disconnect?.();
          outGain.disconnect?.();
        } catch {
          // Ignore teardown errors.
        }
      },
    };
  }

  const nyquist = (ctx.sampleRate ?? 44100) / 2;
  const hpf = ctx.createBiquadFilter();
  hpf.type = 'highpass';
  hpf.Q.value = 0.707;

  const lpf = ctx.createBiquadFilter();
  lpf.type = 'lowpass';
  lpf.Q.value = 0.707;

  const warmthLow = ctx.createBiquadFilter();
  warmthLow.type = 'peaking';
  warmthLow.frequency.value = 280;
  warmthLow.Q.value = 0.9;

  const harshCut = ctx.createBiquadFilter();
  harshCut.type = 'peaking';
  harshCut.frequency.value = 3100;
  harshCut.Q.value = 1.1;

  hpf.connect(lpf);
  lpf.connect(warmthLow);
  warmthLow.connect(harshCut);

  let widthNodes: {
    splitter: ChannelSplitterNodeLike;
    merger: ChannelMergerNodeLike;
    ll: DspGainNodeLike;
    rl: DspGainNodeLike;
    lr: DspGainNodeLike;
    rr: DspGainNodeLike;
  } | null = null;

  let panner: StereoPannerNodeLike | null = null;
  const compressor = ctx.createDynamicsCompressor();
  const compMakeup = ctx.createGain();

  const dryGain = ctx.createGain();
  const reverbPreHpf = ctx.createBiquadFilter();
  reverbPreHpf.type = 'highpass';
  reverbPreHpf.frequency.value = 260;
  reverbPreHpf.Q.value = 0.7;

  const convolver = ctx.createConvolver();
  convolver.normalize = false;

  const reverbPostLpf = ctx.createBiquadFilter();
  reverbPostLpf.type = 'lowpass';
  reverbPostLpf.frequency.value = Math.min(4800, nyquist);
  reverbPostLpf.Q.value = 0.7;

  const wetGain = ctx.createGain();
  const outputGain = ctx.createGain();

  let preCompTail: { connect(node: unknown): void } = harshCut;

  if (typeof ctx.createChannelSplitter === 'function' && typeof ctx.createChannelMerger === 'function') {
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    const ll = ctx.createGain();
    const rl = ctx.createGain();
    const lr = ctx.createGain();
    const rr = ctx.createGain();
    preCompTail.connect(splitter);
    splitter.connect(ll, 0, 0);
    splitter.connect(rl, 1, 0);
    splitter.connect(lr, 0, 0);
    splitter.connect(rr, 1, 0);
    ll.connect(merger, 0, 0);
    rl.connect(merger, 0, 0);
    lr.connect(merger, 0, 1);
    rr.connect(merger, 0, 1);
    widthNodes = { splitter, merger, ll, rl, lr, rr };
    preCompTail = merger;
  }

  if (typeof ctx.createStereoPanner === 'function') {
    panner = ctx.createStereoPanner();
    preCompTail.connect(panner);
    preCompTail = panner;
  }

  preCompTail.connect(compressor);
  compressor.connect(compMakeup);

  // Parallel Dry / Wet reverb routing
  compMakeup.connect(dryGain);
  dryGain.connect(outputGain);

  compMakeup.connect(reverbPreHpf);
  reverbPreHpf.connect(convolver);
  convolver.connect(reverbPostLpf);
  reverbPostLpf.connect(wetGain);
  wetGain.connect(outputGain);

  outputGain.connect(destination);

  let lastDecayKey = '';
  let bypassed: boolean | undefined;

  const update = (mix?: MidiSynthMix | null, rampMs = 0) => {
    const rawMode = isEffectiveRawMix(mix);
    const eff = getEffectiveMidiMix(mix);
    const now = ctx.currentTime;

    // A unity-ratio compressor still adds lookahead latency. Bypass the whole graph.
    if (bypassed !== rawMode) {
      if (bypassed !== undefined) input.disconnect?.();
      input.connect(rawMode ? destination : hpf);
      bypassed = rawMode;
    }

    setParamSmooth(hpf.frequency, eff.highPassHz, now, rampMs);
    setParamSmooth(lpf.frequency, Math.min(eff.brightnessHz, nyquist), now, rampMs);
    setParamSmooth(warmthLow.gain, eff.warmthDb * 0.7, now, rampMs);
    setParamSmooth(harshCut.gain, -eff.warmthDb * 0.7, now, rampMs);

    if (widthNodes) {
      const w = eff.stereoWidth;
      const widthNorm = w > 1 ? Math.sqrt(0.5 * (1 + w * w)) : 1;
      const same = (0.5 * (1 + w)) / widthNorm;
      const cross = (0.5 * (1 - w)) / widthNorm;
      setParamSmooth(widthNodes.ll.gain, same, now, rampMs);
      setParamSmooth(widthNodes.rr.gain, same, now, rampMs);
      setParamSmooth(widthNodes.rl.gain, cross, now, rampMs);
      setParamSmooth(widthNodes.lr.gain, cross, now, rampMs);
    }

    if (panner) {
      setParamSmooth(panner.pan, eff.pan, now, rampMs);
    }

    const g = eff.glueComp;
    if (rawMode || g <= 0.002) {
      setParamSmooth(compressor.threshold, 0, now, rampMs);
      setParamSmooth(compressor.ratio, 1, now, rampMs);
      setParamSmooth(compressor.knee, 0, now, rampMs);
      setParamSmooth(compressor.attack, 0.01, now, rampMs);
      setParamSmooth(compressor.release, 0.15, now, rampMs);
      setParamSmooth(compMakeup.gain, 1, now, rampMs);
    } else {
      setParamSmooth(compressor.threshold, -8 - g * 18, now, rampMs);
      setParamSmooth(compressor.ratio, 1.3 + g * 2.7, now, rampMs);
      setParamSmooth(compressor.knee, 18, now, rampMs);
      setParamSmooth(compressor.attack, 0.032, now, rampMs);
      setParamSmooth(compressor.release, 0.18, now, rampMs);
      setParamSmooth(compMakeup.gain, 1, now, rampMs);
    }

    if (rawMode || eff.reverbMix <= 0.002) {
      setParamSmooth(dryGain.gain, 1, now, rampMs);
      setParamSmooth(wetGain.gain, 0, now, rampMs);
    } else {
      const decayKey = eff.reverbDecay.toFixed(1);
      if (decayKey !== lastDecayKey) {
        convolver.buffer = createReverbImpulseBuffer(ctx, Number(decayKey));
        lastDecayKey = decayKey;
      }
      const mixAngle = eff.reverbMix * Math.PI * 0.5;
      setParamSmooth(dryGain.gain, Math.cos(mixAngle), now, rampMs);
      setParamSmooth(wetGain.gain, Math.sin(mixAngle), now, rampMs);
    }

    const warmthTrimDb = !rawMode && eff.warmthDb > 0 ? -eff.warmthDb * 0.25 : 0;
    setParamSmooth(outputGain.gain, rawMode ? 0 : dbToLinear(eff.gainDb + warmthTrimDb), now, rawMode ? 0 : rampMs);
  };

  update(initialMix, 0);

  return {
    input,
    update,
    disconnect: () => {
      const nodes: Array<{ disconnect?(): void } | null> = [
        input,
        hpf,
        lpf,
        warmthLow,
        harshCut,
        widthNodes?.splitter ?? null,
        widthNodes?.ll ?? null,
        widthNodes?.rl ?? null,
        widthNodes?.lr ?? null,
        widthNodes?.rr ?? null,
        widthNodes?.merger ?? null,
        panner,
        compressor,
        compMakeup,
        dryGain,
        reverbPreHpf,
        convolver,
        reverbPostLpf,
        wetGain,
        outputGain,
      ];
      for (const node of nodes) {
        try {
          node?.disconnect?.();
        } catch {
          // Ignore teardown errors.
        }
      }
    },
  };
}

/**
 * Apply attack-softening & release envelope to a voice gain param.
 * Preserves exact raw behavior when `mix` is raw/bypassed.
 */
export function applyVoiceEnvelope(
  param: DspAudioParamLike,
  velocity: number,
  startAt: number,
  holdSec: number,
  mix?: MidiSynthMix | null,
  maxEndSec?: number,
): number {
  const eff = getEffectiveMidiMix(mix);
  const vel = Math.max(0.05, Math.min(1, velocity));
  const releaseSec = Math.max(DEFAULT_NOTE_RELEASE_SECONDS, eff.releaseMs / 1000);
  const rawFadeStart = startAt + Math.max(0.04, holdSec);
  const limit = maxEndSec ?? Infinity;
  if (limit <= startAt) {
    param.setValueAtTime?.(0, startAt);
    return startAt;
  }
  const fadeStart = Math.max(startAt, Math.min(limit - 0.01, rawFadeStart));
  const fadeEnd = Math.min(limit, fadeStart + releaseSec);

  param.value = vel;
  if (fadeStart > startAt && eff.attackMs > 0.5 && !isEffectiveRawMix(mix)) {
    const attackSec = Math.min(eff.attackMs / 1000, (fadeStart - startAt) * 0.85);
    param.setValueAtTime?.(0.0001, startAt);
    param.linearRampToValueAtTime?.(vel, startAt + attackSec);
  } else {
    param.setValueAtTime?.(vel, startAt);
  }
  if (fadeStart > startAt) param.setValueAtTime?.(vel, fadeStart);
  param.linearRampToValueAtTime?.(0, fadeEnd);
  return fadeEnd;
}
