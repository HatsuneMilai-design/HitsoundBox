export interface WaveformPeaks {
  /** 每 1ms 一桶，长度 = ceil(durationMs)。值为有符号 PCM（−1..1）。 */
  min: Float32Array;
  max: Float32Array;
  durationMs: number;
}

const CHUNK_BUCKETS = 4096;

/** 全曲 1ms 桶 min/max（跨声道合并）。尾桶无样本 → 0。 */
export function computeWaveformPeaksFromChannels(
  channels: readonly Float32Array[],
  sampleRate: number,
  rawDurationMs: number,
): WaveformPeaks {
  const durationMs = Number.isFinite(rawDurationMs) && rawDurationMs > 0 ? rawDurationMs : 0;
  const bucketCount = Math.max(1, Math.ceil(durationMs));
  const min = new Float32Array(bucketCount);
  const max = new Float32Array(bucketCount);
  const samplesPerBucket = sampleRate / 1000;

  for (let b0 = 0; b0 < bucketCount; b0 += CHUNK_BUCKETS) {
    const b1 = Math.min(bucketCount, b0 + CHUNK_BUCKETS);
    for (let b = b0; b < b1; b++) {
      const s0 = Math.floor(b * samplesPerBucket);
      const s1 = Math.max(s0 + 1, Math.floor((b + 1) * samplesPerBucket));
      let lo = Number.POSITIVE_INFINITY;
      let hi = Number.NEGATIVE_INFINITY;
      for (const data of channels) {
        const end = Math.min(data.length, s1);
        for (let i = s0; i < end; i++) {
          const v = data[i];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      if (lo === Number.POSITIVE_INFINITY) {
        lo = 0;
        hi = 0;
      }
      min[b] = lo;
      max[b] = hi;
    }
  }
  return { min, max, durationMs };
}
