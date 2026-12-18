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

interface WaveShaperNodeLike {
  curve: Float32Array<ArrayBuffer> | Float32Array | null;
  oversample: 'none' | '2x' | '4x';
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
  createWaveShaper?(): WaveShaperNodeLike;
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
const SATURATION_CURVE_CACHE = new Map<number, Float32Array<ArrayBuffer>>();
let SOFT_LIMITER_CURVE: Float32Array<ArrayBuffer> | null = null;

function createTapeSaturationCurve(amount: number): Float32Array<ArrayBuffer> | null {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(amount) ? amount : 0));
  if (clamped <= 0.002) return null;
  const key = Math.round(clamped * 100);
  const hit = SATURATION_CURVE_CACHE.get(key);
  if (hit) return hit;

  const samples = 2048;
  const curve = new Float32Array(samples);
  const normAmount = key / 100;
  // Airwindows-inspired warm tape curve: odd tanh compression + subtle even-order bias,
  // equal-loudness normalized around -10 dBFS (0.32 linear) with zero DC at x = 0.
  const drive = 1 + normAmount * 2.6;
  const asym = 0.055 * normAmount;
  const ref = 0.32;
  const refOut = Math.tanh(drive * ref + asym * ref * ref);
  const norm = refOut > 1e-5 ? ref / refOut : 1;

  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    const raw = Math.tanh(drive * x + asym * x * x) * norm;
    curve[i] = Math.max(-0.98, Math.min(0.98, raw));
  }

  if (SATURATION_CURVE_CACHE.size > 32) {
    const oldest = SATURATION_CURVE_CACHE.keys().next().value;
    if (oldest !== undefined) SATURATION_CURVE_CACHE.delete(oldest);
  }
  SATURATION_CURVE_CACHE.set(key, curve);
  return curve;
}

function getSoftLimiterCurve(): Float32Array<ArrayBuffer> {
  if (SOFT_LIMITER_CURVE) return SOFT_LIMITER_CURVE;
  const samples = 2048;
  const curve = new Float32Array(samples);
  const knee = 0.85;
  const headroom = 0.13;
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    const absX = Math.abs(x);
    if (absX <= knee) {
      curve[i] = x;
    } else {
      const sign = x < 0 ? -1 : 1;
      const t = (absX - knee) / Math.max(0.01, 1 - knee);
      curve[i] = sign * (knee + headroom * Math.tanh(t));
    }
  }
  SOFT_LIMITER_CURVE = curve;
  return curve;
}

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
 * Generate a stereo Room/Plate impulse response buffer with early reflections and dark damping.
 * Uses deterministic asymmetric early taps + diffuse exponential tail + 1-pole low-pass damping
 * so the wet space sits behind dry music rather than sounding metallic or muddy.
 */
export function createReverbImpulseBuffer(
  ctx: { createBuffer: FullWebAudioContextLike['createBuffer']; sampleRate?: number },
  decaySeconds: number,
  preDelayMs = 20,
): DspAudioBufferLike {
  // ConvolverNode requires an exact match, including fractional sample rates.
  const sampleRate = ctx.sampleRate ?? 44100;
  const clampedDecay = Math.min(3.5, Math.max(0.35, Number.isFinite(decaySeconds) ? decaySeconds : 1.2));
  const clampedPreDelay = Math.min(80, Math.max(0, Number.isFinite(preDelayMs) ? preDelayMs : 20));
  const decayKey = `${sampleRate}:${clampedDecay.toFixed(2)}:${Math.round(clampedPreDelay)}`;

  let cache = IR_CACHE.get(ctx as object);
  if (!cache) {
    cache = new Map();
    IR_CACHE.set(ctx as object, cache);
  }
  const hit = cache.get(decayKey);
  if (hit) return hit;

  const preDelayFrames = Math.round((clampedPreDelay / 1000) * sampleRate);
  const tailFrames = Math.max(256, Math.round(clampedDecay * 1.15 * sampleRate));
  const totalFrames = preDelayFrames + tailFrames;
  const buffer = ctx.createBuffer(2, totalFrames, sampleRate);

  const randL = mulberry32(0x9e3779b9 ^ Math.round(clampedDecay * 100));
  const randR = mulberry32(0x85ebca6b ^ Math.round(clampedDecay * 100));

  // Exponential decay reaching -60 dB around clampedDecay seconds.
  const decayRate = Math.log(1000) / Math.max(0.2, clampedDecay);

  // Asymmetric prime-spaced early reflection taps (ms relative to preDelayFrames)
  const earlyTapsL = [
    [0.0023, 0.55],
    [0.0067, -0.44],
    [0.0119, 0.36],
    [0.0181, -0.28],
    [0.0257, 0.22],
    [0.0341, -0.17],
  ] as const;
  const earlyTapsR = [
    [0.0031, -0.52],
    [0.0079, 0.43],
    [0.0137, -0.35],
    [0.0199, 0.27],
    [0.0283, -0.21],
    [0.0367, 0.16],
  ] as const;

  for (let ch = 0; ch < 2; ch++) {
    const out = buffer.getChannelData(ch);
    const rand = ch === 0 ? randL : randR;
    const taps = ch === 0 ? earlyTapsL : earlyTapsR;
    let lpState = 0;
    let hpPrevIn = 0;
    let hpPrevOut = 0;

    for (let i = preDelayFrames; i < totalFrames; i++) {
      const t = (i - preDelayFrames) / sampleRate;
      const white = rand() * 2 - 1;
      // Smooth 16ms diffusion build-up avoids hard metallic edge on fast transients
      const buildUp = t < 0.016 ? t / 0.016 : 1.0;
      const env = buildUp * Math.exp(-decayRate * t);

      // Time-varying 1-pole low-pass damping: tail darkens naturally as it decays
      const lpAlpha = Math.max(0.14, 0.56 - 0.34 * Math.min(1, t / clampedDecay));
      lpState = lpState + lpAlpha * (white - lpState);

      // Gentle DC/low-end clean-up
      const hpOut = 0.985 * (hpPrevOut + lpState - hpPrevIn);
      hpPrevIn = lpState;
      hpPrevOut = hpOut;

      out[i] = hpOut * env;
    }

    for (const [offsetSec, amp] of taps) {
      const idx = preDelayFrames + Math.round(offsetSec * sampleRate);
      if (idx >= preDelayFrames && idx < totalFrames) {
        out[idx] += amp;
      }
    }

    let energy = 0;
    for (let i = preDelayFrames; i < totalFrames; i++) {
      energy += out[i] * out[i];
    }

    // Normalize L2 energy so wet tail loudness stays independent of sample rate and decay time.
    const l2 = Math.sqrt(energy);
    const norm = l2 > 1e-5 ? 0.78 / l2 : 1;
    for (let i = preDelayFrames; i < totalFrames; i++) {
      out[i] *= norm;
    }
  }

  if (cache.size > 16) {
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
  warmthLow.frequency.value = Math.min(190, nyquist);
  warmthLow.Q.value = 0.85;

  const mudCut = ctx.createBiquadFilter();
  mudCut.type = 'peaking';
  mudCut.frequency.value = Math.min(320, nyquist);
  mudCut.Q.value = 1.3;

  const presenceEq = ctx.createBiquadFilter();
  presenceEq.type = 'peaking';
  presenceEq.frequency.value = Math.min(3200, nyquist);
  presenceEq.Q.value = 1.1;

  const airShelf = ctx.createBiquadFilter();
  airShelf.type = 'highshelf';
  airShelf.frequency.value = Math.min(10000, nyquist);
  airShelf.Q.value = 0.707;

  hpf.connect(lpf);
  lpf.connect(warmthLow);
  warmthLow.connect(mudCut);
  mudCut.connect(presenceEq);
  presenceEq.connect(airShelf);

  let saturator: WaveShaperNodeLike | null = null;
  let softLimiter: WaveShaperNodeLike | null = null;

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
  reverbPreHpf.frequency.value = Math.min(260, nyquist);
  reverbPreHpf.Q.value = 0.7;

  const convolver = ctx.createConvolver();
  convolver.normalize = false;

  const reverbPostLpf = ctx.createBiquadFilter();
  reverbPostLpf.type = 'lowpass';
  reverbPostLpf.frequency.value = Math.min(4500, nyquist);
  reverbPostLpf.Q.value = 0.7;

  const wetGain = ctx.createGain();
  const outputGain = ctx.createGain();

  let preCompTail: { connect(node: unknown): void } = airShelf;

  if (typeof ctx.createWaveShaper === 'function') {
    saturator = ctx.createWaveShaper();
    saturator.oversample = 'none';
    preCompTail.connect(saturator);
    preCompTail = saturator;
  }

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

  if (typeof ctx.createWaveShaper === 'function') {
    softLimiter = ctx.createWaveShaper();
    softLimiter.curve = getSoftLimiterCurve();
    softLimiter.oversample = 'none';
    outputGain.connect(softLimiter);
    softLimiter.connect(destination);
  } else {
    outputGain.connect(destination);
  }

  let lastIrKey = '';
  let lastSatKey = -1;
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

    setParamSmooth(hpf.frequency, Math.min(eff.highPassHz, nyquist), now, rampMs);
    setParamSmooth(lpf.frequency, Math.min(eff.brightnessHz, nyquist), now, rampMs);
    setParamSmooth(warmthLow.gain, eff.warmthDb, now, rampMs);
    setParamSmooth(mudCut.gain, eff.mudCutDb, now, rampMs);
    setParamSmooth(presenceEq.gain, eff.presenceDb, now, rampMs);
    setParamSmooth(airShelf.gain, eff.airDb, now, rampMs);
    setParamSmooth(reverbPostLpf.frequency, Math.min(eff.reverbDampHz, nyquist), now, rampMs);

    if (saturator) {
      const satKey = rawMode || eff.saturation <= 0.002 ? 0 : Math.round(eff.saturation * 100);
      if (satKey !== lastSatKey) {
        saturator.curve = satKey > 0 ? createTapeSaturationCurve(satKey / 100) : null;
        saturator.oversample = satKey > 0 ? '2x' : 'none';
        lastSatKey = satKey;
      }
    }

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
      setParamSmooth(compressor.attack, eff.compAttackMs / 1000, now, rampMs);
      setParamSmooth(compressor.release, 0.18, now, rampMs);
      setParamSmooth(compMakeup.gain, 1, now, rampMs);
    }

    if (rawMode || eff.reverbMix <= 0.002) {
      setParamSmooth(dryGain.gain, 1, now, rampMs);
      setParamSmooth(wetGain.gain, 0, now, rampMs);
    } else {
      const quantizedDecay = Number(eff.reverbDecay.toFixed(1));
      const quantizedPreDelay = Math.round(eff.reverbPreDelayMs);
      const irKey = `${quantizedDecay.toFixed(1)}:${quantizedPreDelay}`;
      if (irKey !== lastIrKey) {
        convolver.buffer = createReverbImpulseBuffer(ctx, quantizedDecay, quantizedPreDelay);
        lastIrKey = irKey;
      }
      const mixAngle = eff.reverbMix * Math.PI * 0.5;
      setParamSmooth(dryGain.gain, Math.cos(mixAngle), now, rampMs);
      setParamSmooth(wetGain.gain, Math.sin(mixAngle), now, rampMs);
    }

    const eqPositiveDb =
      Math.max(0, eff.warmthDb) * 0.22 +
      Math.max(0, eff.presenceDb) * 0.12 +
      Math.max(0, eff.airDb) * 0.15;
    const eqTrimDb = !rawMode ? -eqPositiveDb : 0;
    setParamSmooth(outputGain.gain, rawMode ? 0 : dbToLinear(eff.gainDb + eqTrimDb), now, rawMode ? 0 : rampMs);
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
        mudCut,
        presenceEq,
        airShelf,
        saturator,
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
        softLimiter,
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
