/**
 * audioAnalysis.test.ts — Phase H2-8: peak/RMS measurement, normalization
 * gain, fade envelope math. Pure Float32Array in / numbers out.
 */
import { describe, expect, it } from 'vitest';
import {
  measureBuffer,
  measureChannels,
  normalizeGain,
  fadeWindow,
  NORMALIZE_TARGET,
  FADE_SEC,
} from '../src/lib/audio/analysis';

/** sine wave at `amp` amplitude, n samples */
function sine(amp: number, n = 44100): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * 440 * i) / 44100);
  return out;
}

describe('measureBuffer', () => {
  it('sine at 0.5 amp → peak 0.5, peakDb ≈ −6.02, rms ≈ 0.354', () => {
    const m = measureBuffer(sine(0.5));
    expect(m.peak).toBeCloseTo(0.5, 3);
    expect(m.peakDb).toBeCloseTo(-6.02, 1); // 20·log10(0.5) = −6.0206
    expect(m.rms).toBeCloseTo(0.5 / Math.SQRT2, 3); // ≈ 0.3536
    expect(m.rmsDb).toBeCloseTo(-9.03, 1);
  });

  it('silence → peak 0, -Infinity dB, no NaN', () => {
    const m = measureBuffer(new Float32Array(1000));
    expect(m.peak).toBe(0);
    expect(m.peakDb).toBe(-Infinity);
    expect(m.rms).toBe(0);
    expect(m.rmsDb).toBe(-Infinity);
    expect(Number.isNaN(m.peak)).toBe(false);
  });

  it('empty input → zeros', () => {
    const m = measureBuffer(new Float32Array(0));
    expect(m.peak).toBe(0);
    expect(m.rms).toBe(0);
  });
});

describe('measureChannels', () => {
  it('takes the max peak across channels, mean-power rms', () => {
    const m = measureChannels([sine(0.5), sine(0.25)]);
    expect(m.peak).toBeCloseTo(0.5, 3);
    // sqrt((0.3536² + 0.1768²) / 2) ≈ 0.2795
    expect(m.rms).toBeCloseTo(Math.sqrt((0.125 + 0.03125) / 2), 2);
  });
});

describe('normalizeGain', () => {
  it('loud sample attenuates to the −1 dBFS target', () => {
    expect(normalizeGain(1.78)).toBeCloseTo(NORMALIZE_TARGET / 1.78);
  });
  it('quiet sample is NOT amplified (gain caps at 1)', () => {
    expect(normalizeGain(0.1)).toBe(1);
    expect(normalizeGain(NORMALIZE_TARGET)).toBe(1);
  });
  it('silence / junk → gain 1 (fallback, no NaN/Infinity)', () => {
    expect(normalizeGain(0)).toBe(1);
    expect(normalizeGain(NaN)).toBe(1);
    expect(normalizeGain(Infinity)).toBe(1);
    expect(normalizeGain(-3)).toBe(1);
  });
});

describe('fadeWindow', () => {
  it('normal clip: 5ms in/out ramps at both ends', () => {
    expect(fadeWindow(1)).toEqual({ fadeInEnd: FADE_SEC, fadeOutStart: 1 - FADE_SEC });
  });
  it('tiny clip: ramps clamp to a symmetric peak (never inverted)', () => {
    const w = fadeWindow(0.004); // shorter than 2×5ms
    expect(w.fadeInEnd).toBe(0.002);
    expect(w.fadeOutStart).toBe(0.002);
    expect(w.fadeOutStart).toBeGreaterThanOrEqual(w.fadeInEnd);
  });
  it('zero/junk duration → degenerate finite window', () => {
    for (const d of [0, -1, NaN, Infinity]) {
      const w = fadeWindow(d);
      expect(Number.isFinite(w.fadeInEnd)).toBe(true);
      expect(Number.isFinite(w.fadeOutStart)).toBe(true);
      expect(w.fadeOutStart).toBeGreaterThanOrEqual(w.fadeInEnd);
    }
  });
});
