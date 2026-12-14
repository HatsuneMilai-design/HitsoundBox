const MIN_FREQ_HZ = 25;
const MAX_FREQ_HZ = 4500;
const MIN_RMS = 1e-4;
const YIN_THRESHOLD = 0.15;
const YIN_FALLBACK_MAX = 0.25;

/**
 * Estimate the fundamental MIDI note of a mono PCM buffer using YIN (CMNDF + parabolic refinement).
 * Skips the initial 60ms attack transient when buffer length allows and rejects silent/noisy inputs.
 */
export function detectMidiPitch(channel: Float32Array, sampleRate: number): number | null {
  if (!(sampleRate > 0) || channel.length < 64) return null;

  const minWindow = Math.ceil((sampleRate / MIN_FREQ_HZ) * 2) + 4;
  const attackSkip = Math.floor(sampleRate * 0.06);
  const offset = channel.length >= attackSkip + minWindow ? attackSkip : 0;
  const maxWindow = Math.max(minWindow, Math.floor(sampleRate * 0.25));
  const windowLen = Math.min(maxWindow, channel.length - offset);
  const half = Math.floor(windowLen / 2);

  const tauMin = Math.max(2, Math.floor(sampleRate / MAX_FREQ_HZ));
  const tauMax = Math.min(half - 2, Math.ceil(sampleRate / MIN_FREQ_HZ));
  if (tauMax <= tauMin) return null;

  let energy = 0;
  for (let i = 0; i < windowLen; i++) {
    const v = channel[offset + i];
    if (!Number.isFinite(v)) return null;
    energy += v * v;
  }
  const rms = Math.sqrt(energy / windowLen);
  if (rms < MIN_RMS) return null;

  const diff = new Float64Array(tauMax + 1);
  for (let tau = 1; tau <= tauMax; tau++) {
    let sum = 0;
    for (let j = 0; j < half; j++) {
      const d = channel[offset + j] - channel[offset + j + tau];
      sum += d * d;
    }
    diff[tau] = sum;
  }

  const cmndf = new Float64Array(tauMax + 1);
  cmndf[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    runningSum += diff[tau];
    cmndf[tau] = runningSum > 0 ? (diff[tau] * tau) / runningSum : 1;
  }

  let bestTau = -1;
  for (let tau = tauMin; tau <= tauMax; tau++) {
    if (cmndf[tau] < YIN_THRESHOLD) {
      while (tau + 1 <= tauMax && cmndf[tau + 1] < cmndf[tau]) tau++;
      bestTau = tau;
      break;
    }
  }

  if (bestTau < 0) {
    let minVal = Infinity;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (cmndf[tau] < minVal) {
        minVal = cmndf[tau];
        bestTau = tau;
      }
    }
    if (minVal >= YIN_FALLBACK_MAX || bestTau < 0) return null;
  }

  let refinedTau = bestTau;
  if (bestTau > tauMin && bestTau < tauMax) {
    const s0 = cmndf[bestTau - 1];
    const s1 = cmndf[bestTau];
    const s2 = cmndf[bestTau + 1];
    const denom = s0 + s2 - 2 * s1;
    if (denom > 0) {
      const delta = (s0 - s2) / (2 * denom);
      if (Math.abs(delta) < 1) refinedTau = bestTau + delta;
    }
  }

  const freq = sampleRate / refinedTau;
  if (!Number.isFinite(freq) || freq < MIN_FREQ_HZ || freq > MAX_FREQ_HZ) return null;
  const midi = Math.round(69 + 12 * Math.log2(freq / 440));
  return midi >= 0 && midi <= 127 ? midi : null;
}
