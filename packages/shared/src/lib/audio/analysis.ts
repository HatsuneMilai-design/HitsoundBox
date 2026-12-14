/**
 * analysis — client-side audio measurements for audition normalization and
 * the detail panel readout. Pure functions on Float32Array samples; never
 * touches files or the network.
 */

export interface AudioMeasure {
  /** max |sample| across channels (0..∞) */
  peak: number;
  /** 20·log10(peak); -Infinity for digital silence */
  peakDb: number;
  /** root mean square (mean power across channels) */
  rms: number;
  /** 20·log10(rms); -Infinity for silence */
  rmsDb: number;
}

const toDb = (v: number): number => (v > 0 ? 20 * Math.log10(v) : -Infinity);

/** Measure a single channel. Empty input → zeros / -Infinity. */
export function measureBuffer(channelData: Float32Array): AudioMeasure {
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < channelData.length; i++) {
    const v = channelData[i];
    const a = Math.abs(v);
    if (a > peak) peak = a;
    sumSq += v * v;
  }
  const rms = channelData.length > 0 ? Math.sqrt(sumSq / channelData.length) : 0;
  return { peak, peakDb: toDb(peak), rms, rmsDb: toDb(rms) };
}

/** Multi-channel: peak = max across channels; rms from mean power. */
export function measureChannels(channels: Float32Array[]): AudioMeasure {
  if (channels.length === 0) return { peak: 0, peakDb: -Infinity, rms: 0, rmsDb: -Infinity };
  if (channels.length === 1) return measureBuffer(channels[0]);
  let peak = 0;
  let powerSum = 0;
  for (const ch of channels) {
    const m = measureBuffer(ch);
    if (m.peak > peak) peak = m.peak;
    powerSum += m.rms * m.rms;
  }
  const rms = Math.sqrt(powerSum / channels.length);
  return { peak, peakDb: toDb(peak), rms, rmsDb: toDb(rms) };
}

/** ≈ −1 dBFS: normalization target peak, keeps headroom against clipping. */
export const NORMALIZE_TARGET = 0.89;

/**
 * Audition gain compensation: gain = min(1, 0.89/peak).
 * Silence (or unmeasurable) → 1 (never NaN/∞, never amplifies).
 */
export function normalizeGain(peak: number): number {
  if (!Number.isFinite(peak) || peak <= 0) return 1;
  return Math.min(1, NORMALIZE_TARGET / peak);
}

/** 5ms linear ramps at both ends of an audition — avoids clicks. */
export const FADE_SEC = 0.005;

/**
 * Envelope anchor points for a clip of `duration` seconds (relative to
 * start). The fade is clamped to half the clip so ultra-short samples get a
 * symmetric in/out peak instead of inverted ramps. All outputs finite.
 */
export function fadeWindow(
  duration: number,
  fade: number = FADE_SEC,
): { fadeInEnd: number; fadeOutStart: number } {
  const d = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const f = Math.min(Math.max(fade, 0), d / 2);
  return { fadeInEnd: f, fadeOutStart: d - f };
}
