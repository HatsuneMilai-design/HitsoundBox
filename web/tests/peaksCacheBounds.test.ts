import { describe, expect, it } from 'vitest';
import { extractPeaksFromBuffer } from '../../packages/shared/src/lib/audio/peaksCache';

const EXPECTED_BUCKETS = 4000;

describe('extractPeaksFromBuffer 边界保护', () => {
  it('空通道与超短缓冲不越界、不产生 NaN', () => {
    const empty = extractPeaksFromBuffer({
      duration: 0,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(0),
    });
    expect(empty.peaks[0]).toHaveLength(EXPECTED_BUCKETS);
    expect(empty.peaks[0].every((v) => v === 0)).toBe(true);

    const short = extractPeaksFromBuffer({
      duration: 0.01,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array([0.5, -0.25, 0.75]),
    });
    expect(short.peaks[0]).toHaveLength(EXPECTED_BUCKETS);
    expect(short.peaks[0].every((v) => Number.isFinite(v))).toBe(true);
  });

  it('非法 precomputedNormGain 自动回退为归一化安全值', () => {
    const make = (override: number) =>
      extractPeaksFromBuffer(
        {
          duration: 0.1,
          numberOfChannels: 1,
          getChannelData: () => new Float32Array([0.5, -0.5]),
        },
        override,
      ).normGain;
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -0.1, 1.5]) {
      const g = make(bad);
      expect(Number.isFinite(g)).toBe(true);
      expect(g).toBeGreaterThanOrEqual(0);
      expect(g).toBeLessThanOrEqual(1);
    }
    expect(make(0.42)).toBe(0.42);
  });
});
