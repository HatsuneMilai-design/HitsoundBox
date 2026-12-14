import type {
  TimingAnalysisMode, TimingAnalysisResult, TimingDiagnosticSegment, TimingSegmentKind,
} from './timingAnalyzerTypes';

export interface ExtractedTimingFeatures {
  readonly sampleRate: number;
  readonly durationMs: number;
  readonly totalSamples: number;
  readonly times: Float64Array;
  readonly strengths: Float32Array;
}

export interface TimingFeatureExtractor {
  pushChunk(channels: readonly Float32Array[], startSample: number): void;
  finalize(): ExtractedTimingFeatures;
}

export interface AnalyzeTimingParams {
  mode: TimingAnalysisMode;
  knownBpm?: number;
  knownOffsetAudioMs?: number;
}

const mod = (x: number, period: number) => ((x % period) + period) % period;
const square = (x: number) => x * x;
const clamp = (x: number, limit: number) => Math.max(-limit, Math.min(limit, x));

// Stage 1. Integrate each channel over a decimation interval. Two low-pass
// crossovers give three bands whose magnitudes can be combined without phase
// cancellation. Frame and filter state, including peak neighbours, span chunks.
export function createTimingFeatureExtractor(
  sampleRate: number, numberOfChannels: number, durationMs: number,
): TimingFeatureExtractor {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || !Number.isInteger(numberOfChannels) ||
      numberOfChannels < 1 || !Number.isFinite(durationMs) || durationMs < 0) {
    throw new RangeError('Invalid audio format');
  }
  const rate = Math.min(sampleRate, 11025);
  const lowAlpha = 1 - Math.exp(-2 * Math.PI * 180 / rate);
  const midAlpha = 1 - Math.exp(-2 * Math.PI * 1800 / rate);
  const hop = Math.max(1, Math.round(rate * 0.004));
  const channelsState = Array.from({ length: numberOfChannels }, () => ({ sum: 0, low: 0, mid: 0 }));
  const bands = new Float64Array(3);
  const previous = new Float64Array(3);
  // At most 250 frames/s. Even before peak pruning these cost ~181 kB/min.
  const times: number[] = [];
  const flux: number[] = [];
  let totalSamples = 0, decimated = 0, binSamples = 0, frameSamples = 0;
  let peak = 0, peakSample = 0, left = 0, right = 0, last = 0;
  let result: ExtractedTimingFeatures | undefined;

  function finishFrame() {
    let novelty = 0;
    for (let b = 0; b < bands.length; b++) {
      const magnitude = Math.log1p(32 * Math.sqrt(bands[b] / (frameSamples * numberOfChannels)));
      // A short peak hold bridges troughs within one bass or vocal cycle.
      novelty += (b === 1 ? 2.5 : 1) * Math.max(0, magnitude - previous[b]);
      previous[b] = Math.max(magnitude, 0.982 * previous[b]);
      bands[b] = 0;
    }
    const curvature = 2 * peak - left - right;
    const shift = curvature > 0 ? clamp((right - left) / (2 * curvature), 0.5) : 0;
    times.push((peakSample + shift) * 1000 / sampleRate);
    flux.push(novelty);
    frameSamples = peak = 0;
  }

  function decimate() {
    for (const state of channelsState) {
      const x = state.sum / binSamples;
      state.sum = 0;
      state.low += lowAlpha * (x - state.low);
      state.mid += midAlpha * (x - state.mid);
      bands[0] += square(state.low);
      bands[1] += square(state.mid - state.low);
      bands[2] += square(x - state.mid);
    }
    decimated++;
    frameSamples++;
    binSamples = 0;
  }

  return {
    pushChunk(channels, startSample) {
      if (result || startSample !== totalSamples || channels.length !== numberOfChannels ||
          channels.some(c => c.length !== channels[0].length)) {
        throw new Error('Expected contiguous PCM with equal channel lengths');
      }
      for (let i = 0; i < channels[0].length; i++) {
        let energy = 0;
        for (let c = 0; c < numberOfChannels; c++) {
          const sample = channels[c][i];
          const value = Number.isFinite(sample) ? sample : 0;
          channelsState[c].sum += value;
          energy += value * value;
        }
        const amplitude = Math.sqrt(energy / numberOfChannels);
        if (totalSamples === peakSample + 1) right = amplitude;
        // Wait one native sample before committing a peak at a frame edge.
        if (frameSamples === hop) finishFrame();
        if (amplitude > peak) {
          peakSample = totalSamples;
          peak = amplitude;
          left = last;
          right = 0;
        }
        last = amplitude;
        totalSamples++;
        binSamples++;
        if (totalSamples * rate >= (decimated + 1) * sampleRate) decimate();
      }
    },
    finalize() {
      if (result) return result;
      if (binSamples) decimate();
      if (frameSamples) finishFrame();
      const peakTimes: number[] = [], weights: number[] = [];
      // Local spectral-flux maxima above a moving noise floor. Keep only the
      // strongest attack in a 24 ms cluster, not the following drum resonance.
      let floor = 0;
      for (let i = 0; i < flux.length; i++) {
        const value = flux[i];
        const threshold = Math.max(1e-7, 2 * floor);
        floor += 0.012 * (value - floor);
        if (value <= threshold || value <= (flux[i - 1] ?? 0) || value < (flux[i + 1] ?? 0)) continue;
        let attack = i;
        while (attack > 0 && i - attack < 4 && flux[attack - 1] >= 0.12 * value &&
            flux[attack - 1] < flux[attack]) attack--;
        const j = peakTimes.length - 1;
        const weight = value - threshold;
        if (j >= 0 && times[attack] - peakTimes[j] < 24) {
          if (weight > weights[j]) {
            peakTimes[j] = times[attack];
            weights[j] = weight;
          }
        } else {
          peakTimes.push(times[attack]);
          weights.push(weight);
        }
      }
      result = { sampleRate, durationMs, totalSamples, times: Float64Array.from(peakTimes), strengths: Float32Array.from(weights) };
      times.length = flux.length = 0;
      return result;
    },
  };
}

interface Period {
  period: number;
  score: number;
}

// Stage 2. Autocorrelate the sparse onset train in 1 ms lag bins. Only
// pairs within four periods contribute, so storage is independent of length.
function periods({ times, strengths }: ExtractedTimingFeatures): Period[] {
  const corr = new Float64Array(4401);
  let power = 0;
  for (let i = 0; i < times.length; i++) {
    power += square(strengths[i]);
    for (let j = i + 1; j < times.length; j++) {
      const lag = Math.round(times[j] - times[i]);
      if (lag >= corr.length) break;
      corr[lag] += strengths[i] * strengths[j];
    }
  }
  const smooth = corr.map((_, lag) => {
    let sum = 0;
    for (let d = -20; d <= 20; d++) sum += (corr[lag + d] ?? 0) * (1 - Math.abs(d) / 21);
    return sum / power;
  });
  // Subtract the local sidebands at each harmonic. An accidental match in
  // a dense onset train should have comparable support at neighbouring lags.
  const prominent = smooth.map((v, lag) => {
    const side = ((smooth[lag - 32] ?? v) + (smooth[lag + 32] ?? v)) / 2;
    return Math.max(0, v - side);
  });
  const comb = (t: number) => prominent[t] + 0.65 * prominent[2 * t] + 0.45 * prominent[3 * t] + 0.3 * prominent[4 * t];
  const maxima: Period[] = [];
  for (let t = 214; t <= 1091; t++) {
    const score = comb(t);
    if (score < 0.08 || score < comb(t - 1) || score <= comb(t + 1)) continue;
    let sum = 0, mass = 0;
    for (let h = 1; h <= 4; h++) {
      for (let d = -16; d <= 16; d++) {
        const weight = corr[t * h + d];
        sum += weight * d / h;
        mass += weight;
      }
    }
    if (mass) maxima.push({ period: t + sum / mass, score });
  }
  const best: Period[] = [];
  for (const p of maxima.sort((a, b) => b.score - a.score)) {
    if (best.every(b => Math.abs(b.period - p.period) > 12)) best.push(p);
    if (best.length === 8) break;
  }
  return best;
}

function median(values: number[]) {
  values.sort((a, b) => a - b);
  const i = values.length >> 1;
  return values.length % 2 ? values[i] : (values[i] + values[i - 1]) / 2;
}

interface Beat {
  n: number;
  time: number;
  weight: number;
}

function phaseOf({ times, strengths }: ExtractedTimingFeatures, period: number) {
  const bins = new Float64Array(Math.ceil(period / 4));
  for (let i = 0; i < times.length; i++) {
    const center = Math.round((times[i] % period) * bins.length / period);
    bins[center % bins.length] += strengths[i];
  }
  let best = 0, mass = 0;
  for (let i = 0; i < bins.length; i++) {
    let sum = 0;
    for (let j = -3; j <= 3; j++) sum += (4 - Math.abs(j)) * bins[mod(i + j, bins.length)];
    if (sum > mass) { best = i; mass = sum; }
  }
  return { origin: best * period / bins.length, mass };
}

// Stage 3. Each grid slot can own at most one native-rate interpolated
// transient. Empty slots do not shift the numbering of subsequent beats.
function match({ times, strengths }: ExtractedTimingFeatures, origin: number, period: number, window: number) {
  const beats: Beat[] = [];
  for (let i = 0; i < times.length; i++) {
    const time = times[i];
    const n = Math.round((time - origin) / period);
    const error = Math.abs(time - (origin + n * period));
    if (error > window) continue;
    const weight = strengths[i] / (1 + square(error / (window / 2)));
    const prev = beats.at(-1);
    if (prev?.n === n) {
      if (prev.weight >= weight) continue;
      beats.pop();
    }
    beats.push({ n, time, weight });
  }
  return beats;
}

// Stage 4. Huber IRLS, with centered beat indices to keep the intercept
// accurate after long silent intros. A fixed period only permits translation.
function regress(beats: Beat[], period: number, fixed: boolean) {
  let origin = median(beats.map(b => b.time - period * b.n));
  for (let pass = 0; pass < 5; pass++) {
    const errors = beats.map(b => Math.abs(b.time - (origin + b.n * period)));
    const cutoff = Math.max(0.1, 1.5 * 1.4826 * median(errors.slice()));
    let weight = 0, n = 0, t = 0, covariance = 0, variance = 0;
    for (let i = 0; i < beats.length; i++) {
      const beat = beats[i];
      const w = beat.weight * cutoff / Math.max(errors[i], cutoff);
      weight += w;
      const dn = beat.n - n;
      n += w * dn / weight;
      t += w * (beat.time - t) / weight;
      covariance += w * dn * (beat.time - t);
      variance += w * dn * (beat.n - n);
    }
    if (!fixed && variance > 0) period = covariance / variance;
    origin = t - n * period;
  }
  return { origin, period };
}

function fit(features: ExtractedTimingFeatures, candidate: Period, fixed: boolean) {
  let { period } = candidate;
  let phase = phaseOf(features, period);
  // A sub-millisecond lag error can wrap through a whole beat by the outro.
  // Resolve it on the folded onset train before assigning beat indices.
  if (!fixed) {
    const span = features.times[features.times.length - 1] - features.times[0];
    const step = Math.max(0.01, Math.min(0.25, 10 * period / span));
    for (let delta = -1.5; delta <= 1.5; delta += step) {
      const trial = candidate.period + delta;
      const next = phaseOf(features, trial);
      if (next.mass > phase.mass) { period = trial; phase = next; }
    }
  }
  let { origin } = phase;
  for (const width of [55, 32, 20]) {
    const beats = match(features, origin, period, Math.min(width, period * 0.4));
    if (beats.length < 3) return;
    ({ origin, period } = regress(beats, period, fixed));
  }
  if (!fixed) {
    // Use an integer tempo only when its accumulated drift over the measured
    // span is smaller than the timing scatter of the attacks themselves.
    const beats = match(features, origin, period, 20);
    if (beats.length >= 8) {
      const rounded = 60000 / Math.round(60000 / period);
      const span = beats[beats.length - 1].n - beats[0].n;
      const scatter = median(beats.map(b => Math.abs(b.time - origin - b.n * period)));
      if (Math.abs(rounded - period) * span <= Math.min(4, 1.4826 * scatter)) {
        ({ origin, period } = regress(beats, rounded, true));
      }
    }
  }
  const beats = match(features, origin, period, Math.min(24, period * 0.4));
  if (beats.length < 3) return;
  const spread = median(beats.map(b => Math.abs(b.time - origin - b.n * period)));
  const totalStrength = features.strengths.reduce((total, w) => total + w, 0);
  const matchedStrength = beats.reduce((total, b) => total + b.weight, 0);
  const coverage = matchedStrength / totalStrength;
  // Do not let one pickup or a long silent break favour an octave whose
  // grid happens to miss the pickup. Penalize regular empty slots instead.
  let slots = 1;
  for (let i = 1; i < beats.length; i++) slots += Math.min(4, beats[i].n - beats[i - 1].n);
  const density = beats.length / slots;
  const prominence = Math.min(1, candidate.score / 0.45);
  const confidence = Math.sqrt(coverage * density) * Math.sqrt(prominence) / (1 + spread / 18);
  const score = confidence * Math.sqrt(candidate.score);
  return { period, origin, beats, spread, coverage, density, confidence, score };
}

const symbols: Record<TimingSegmentKind, TimingDiagnosticSegment['symbol']> = {
  ok: ' ', early: '-', late: '+', jitter: '.', section: '#', unknown: '?',
};

// Track the residual branch continuously. Predict the next search window from
// the preceding observation, but always measure against the original grid.
function residuals(features: ExtractedTimingFeatures, phase: number, period: number) {
  const { times } = features;
  // In a subdivided arrangement there are several possible attacks per
  // slot. Following each successive subdivision makes the residual walk by
  // whole beats. Associate attacks with the locked slots independently.
  if ((times.length - 1) * period > 1.5 * (times[times.length - 1] - times[0])) {
    return match(features, phase, period, period / 2)
      .map(b => ({ ...b, time: b.time - phase - b.n * period }));
  }
  const errors: Beat[] = [];
  let previousError = 0;
  for (let i = 0; i < times.length;) {
    const n = Math.round((times[i] - phase - previousError) / period);
    const predicted = phase + n * period;
    const center = predicted + previousError;
    let time = times[i++];
    while (i < times.length && times[i] < center + period / 2) {
      if (Math.abs(times[i] - center) < Math.abs(time - center)) time = times[i];
      i++;
    }
    previousError = time - predicted;
    errors.push({ n, time: previousError, weight: 1 });
  }
  return errors;
}

function diagnose(features: ExtractedTimingFeatures, phase: number, period: number) {
  const errors = residuals(features, phase, period);
  const width = 12 * period;
  const segments: TimingDiagnosticSegment[] = [];
  const improvements: number[] = [];
  let i = 0;
  for (let startMs = 0; startMs < features.durationMs; startMs += width) {
    const endMs = Math.min(features.durationMs, startMs + width);
    const first = i;
    while (i < errors.length && errors[i].time + phase + period * errors[i].n < endMs) i++;
    const local = errors.slice(first, i);
    const beatCount = local.length;
    const medianErrorMs = beatCount ? median(local.map(b => b.time)) : 0;
    const jitterMs = beatCount ? 1.4826 * median(local.map(b => Math.abs(b.time - medianErrorMs))) : 0;
    const line = beatCount >= 3 ? regress(local, 0, false) : { origin: medianErrorMs, period: 0 };
    const slopeMsPerBeat = line.period;
    const drift = Math.abs(slopeMsPerBeat) * beatCount;
    const mad = beatCount ? median(local.map(b => Math.abs(b.time - line.origin - line.period * b.n))) : 0;
    improvements.push(1 - mad / Math.max(0.01, jitterMs / 1.4826));
    const kind = beatCount < 4 ? 'unknown'
      : jitterMs > 5 || drift > 5 ? 'jitter'
      : medianErrorMs > 3 ? 'late' : medianErrorMs < -3 ? 'early' : 'ok';
    segments.push({
      startMs, endMs, kind, symbol: symbols[kind], medianErrorMs, jitterMs, slopeMsPerBeat, beatCount,
      confidence: Math.min(1, beatCount / 12) / (1 + mad / 10),
    });
  }

  // Require two independently supported windows. A line must materially
  // improve BOTH local fits. A step must settle on a new plateau and a
  // split constant fit must beat a single one across the transition.
  const mark = (s: TimingDiagnosticSegment) => {
    s.kind = 'section';
    s.symbol = symbols.section;
  };
  for (let j = 1; j < segments.length; j++) {
    const a = segments[j - 1], b = segments[j], c = segments[j + 1];
    if (a.beatCount < 8 || b.beatCount < 8) continue;
    const delta = b.medianErrorMs - a.medianErrorMs;
    if (a.slopeMsPerBeat * b.slopeMsPerBeat > 0 &&
        Math.abs(a.slopeMsPerBeat * a.beatCount) > 8 && Math.abs(b.slopeMsPerBeat * b.beatCount) > 8 &&
        Math.abs(delta) > 8 && Math.abs(delta + b.slopeMsPerBeat * b.beatCount) > 20 &&
        improvements[j - 1] > 0.55 && improvements[j] > 0.55) {
      mark(a);
      mark(b);
    }
    if (c && c.beatCount >= 8 && Math.abs(delta) > 20 &&
        Math.abs(c.medianErrorMs - b.medianErrorMs) < 6 &&
        Math.max(a.jitterMs, b.jitterMs, c.jitterMs) < 5 &&
        a.jitterMs + b.jitterMs < 0.4 * Math.abs(delta)) mark(b);
  }
  const drift = errors.length > 1 ? regress(errors, 0, false).period * features.durationMs / period : null;
  return { segments, asciiTimeline: segments.map(s => s.symbol).join(''), estimatedEndDriftMs: drift };
}

export function analyzeTimingFromFeatures(
  features: ExtractedTimingFeatures,
  params: AnalyzeTimingParams,
): TimingAnalysisResult {
  const { sampleRate, durationMs, times } = features;
  const { mode, knownBpm, knownOffsetAudioMs } = params;
  const insufficient = (reason: string): TimingAnalysisResult => ({
    mode, sampleRate, durationMs, status: 'insufficient', reason, confidence: 0,
    bpm: null, approximateBpm: null, phaseMs: null, firstReliableBeatMs: null, suggestedOffsetMs: null,
    estimatedEndDriftMs: null, segments: [], asciiTimeline: '', warnings: [],
  });
  if (times.length < 3 || durationMs < 1000) return insufficient('有效瞬态不足或音频过短');
  if (mode !== 'auto' && !(knownBpm && knownBpm >= 1 && knownBpm <= 10000)) {
    return insufficient('BPM 超出有效范围');
  }
  if (mode === 'verify' && !Number.isFinite(knownOffsetAudioMs)) return insufficient('无效的 Offset');
  const lockedFit = mode === 'auto' ? undefined : fit(features, { period: 60000 / knownBpm!, score: 1 }, true);
  // Uniformly scattered attacks can also fill slots. Compare their expected
  // mass in the tapered +/-24 ms match window with the measured support.
  const lockSupported = lockedFit && lockedFit.coverage > Math.min(0.65, 45 / lockedFit.period) &&
    (lockedFit.beats.length >= 8 || lockedFit.coverage >= 0.65);
  // Verification can track a drifting or displaced grid even when the lock
  // itself fits poorly, provided the signal has an independent pulse.
  const fits = (mode === 'auto' || !lockSupported ? periods(features) : [])
    .map(p => fit(features, p, false)).filter(f => f !== undefined).sort((a, b) => b.score - a.score);
  const pulse = fits[0];
  if (!lockSupported && (!pulse || pulse.score < 0.065 || (pulse.beats.length < 8 && pulse.coverage < 0.65))) {
    return insufficient('未找到可信的周期');
  }
  if (mode === 'verify') {
    const period = 60000 / knownBpm!;
    const phaseMs = mod(knownOffsetAudioMs!, period);
    const diagnostics = diagnose(features, phaseMs, period);
    const confidence = diagnostics.segments.reduce((v, s) => v + s.confidence, 0) / diagnostics.segments.length;
    return {
      mode, sampleRate, durationMs, status: 'ok', bpm: knownBpm!, approximateBpm: null, phaseMs,
      firstReliableBeatMs: times[0], suggestedOffsetMs: knownOffsetAudioMs!, confidence, warnings: [], ...diagnostics,
    };
  }
  const best = mode === 'auto' ? pulse : lockedFit;
  if (!best) return insufficient('缺少连续节拍');
  const { period, origin, beats, confidence } = best;
  // Isolated pickups before a long rest are not a reliable downbeat.
  const supportFloor = features.times.length > 2 * beats.length ? median(beats.map(b => b.weight)) * 0.7 : 0;
  const supported = beats.filter(b => b.weight >= supportFloor);
  const first = supported.find((b, i) => i + 2 < supported.length && supported[i + 2].n - b.n <= 6);
  if (!first) return insufficient('缺少连续节拍');
  const bpm = mode === 'auto' ? 60000 / period : knownBpm!;
  const phaseMs = mod(origin, period);
  const approximate = mode === 'auto' && (beats.length < 8 || confidence < 0.24);
  const candidates = [{ bpm, score: confidence }];
  if (mode === 'auto') {
    for (const mult of [0.5, 2]) candidates.push({ bpm: bpm * mult, score: confidence * 0.5 });
    for (const f of fits.slice(1)) {
      const alternative = 60000 / f.period;
      if (candidates.every(c => Math.abs(c.bpm - alternative) > 0.5)) {
        candidates.push({ bpm: alternative, score: confidence * f.score / best.score });
      }
    }
  }
  return {
    mode, durationMs, sampleRate, confidence, candidates,
    status: approximate ? 'approximate' : 'ok', bpm: approximate ? null : bpm,
    approximateBpm: approximate ? bpm : null, phaseMs, firstReliableBeatMs: first.time,
    suggestedOffsetMs: origin + first.n * period,
    warnings: approximate ? ['有效节拍较少或抖动较大，仅供粗估'] : [],
    ...diagnose(features, phaseMs, period),
  };
}

export function analyzeTimingBuffer(
  channels: readonly Float32Array[], sampleRate: number, durationMs: number, params: AnalyzeTimingParams,
): TimingAnalysisResult {
  const extractor = createTimingFeatureExtractor(sampleRate, channels.length || 1, durationMs);
  if (channels.length) extractor.pushChunk(channels, 0);
  return analyzeTimingFromFeatures(extractor.finalize(), params);
}

export function convertAudioResultToMapTime(
  result: TimingAnalysisResult, audioOffsetMs: number,
): TimingAnalysisResult {
  if (!Number.isFinite(audioOffsetMs) || !audioOffsetMs) return result;
  const shift = (v: number | null) => v === null ? null : v - audioOffsetMs;
  const bpm = result.bpm ?? result.approximateBpm;
  return {
    ...result,
    phaseMs: result.phaseMs !== null && bpm ? mod(result.phaseMs - audioOffsetMs, 60000 / bpm) : result.phaseMs,
    firstReliableBeatMs: shift(result.firstReliableBeatMs),
    suggestedOffsetMs: shift(result.suggestedOffsetMs),
    segments: result.segments.map(s => ({ ...s, startMs: s.startMs - audioOffsetMs, endMs: s.endMs - audioOffsetMs })),
  };
}
