// audio/waveform.ts 测试：构造已知 PCM 数据验证 1ms 桶与视口聚合。
// 测试用 sampleRate=1000（1 样本 = 1ms 桶），聚合数学与采样率解耦。

import { describe, expect, it } from 'vitest';
import type { AudioBufferLike } from '@/editor/audio/trackPlayer';
import { EditorWaveform, computeWaveformPeaks } from '@/editor/audio/waveform';

function bufferFrom(channels: Float32Array[], sampleRate = 1000): AudioBufferLike {
  return {
    duration: channels[0].length / sampleRate,
    sampleRate,
    numberOfChannels: channels.length,
    getChannelData: (c) => channels[c],
  };
}

describe('computeWaveformPeaks（1ms 桶 min/max）', () => {
  it('1kHz 单声道：1 样本 = 1 桶', () => {
    // 10ms：样本值 0.1, -0.5, 0.9, ...
    const data = new Float32Array([0.1, -0.5, 0.9, 0, 1, -1, 0.3, -0.3, 0.05, 0.02]);
    const peaks = computeWaveformPeaks(bufferFrom([data]));
    expect(peaks.min.length).toBe(10);
    expect(peaks.max.length).toBe(10);
    expect(peaks.durationMs).toBeCloseTo(10);
    expect(peaks.min[1]).toBeCloseTo(-0.5);
    expect(peaks.max[1]).toBeCloseTo(-0.5); // 单样本桶 min=max
    expect(peaks.max[4]).toBeCloseTo(1);
    expect(peaks.min[5]).toBeCloseTo(-1);
  });

  it('多声道：min/max 跨声道合并', () => {
    const left = new Float32Array([0.5, 0.1]);
    const right = new Float32Array([-0.8, 0.3]);
    const peaks = computeWaveformPeaks(bufferFrom([left, right]));
    expect(peaks.max[0]).toBeCloseTo(0.5);
    expect(peaks.min[0]).toBeCloseTo(-0.8);
    expect(peaks.max[1]).toBeCloseTo(0.3);
    expect(peaks.min[1]).toBeCloseTo(0.1);
  });

  it('高采样率：一桶覆盖多个样本', () => {
    // 44.1kHz、10ms：每桶 ≈44 样本。前 5ms 全 0，后 5ms 常数 ±0.6。
    const sr = 44100;
    const n = sr / 100; // 10ms
    const data = new Float32Array(n);
    for (let i = Math.floor(n / 2); i < n; i++) data[i] = i % 2 === 0 ? 0.6 : -0.6;
    const peaks = computeWaveformPeaks(bufferFrom([data], sr));
    expect(peaks.min.length).toBe(10);
    expect(peaks.max[0]).toBe(0);
    expect(peaks.max[9]).toBeCloseTo(0.6);
    expect(peaks.min[9]).toBeCloseTo(-0.6);
  });

  it('非整数时长向上取整；尾桶无样本 → 0', () => {
    const data = new Float32Array(10); // 10.5ms 等效：用 sr 控制
    const buf: AudioBufferLike = {
      duration: 0.0105,
      sampleRate: 1000,
      numberOfChannels: 1,
      getChannelData: () => data,
    };
    const peaks = computeWaveformPeaks(buf);
    expect(peaks.min.length).toBe(11); // ceil(10.5)
    expect(peaks.min[10]).toBe(0);
    expect(peaks.max[10]).toBe(0);
  });
});

describe('EditorWaveform.peaks（视口聚合）', () => {
  /** 10 桶：值 = 0.1×(i+1) 正弦交替符号。 */
  function readyWaveform(): EditorWaveform {
    const w = new EditorWaveform();
    const data = new Float32Array(10);
    for (let i = 0; i < 10; i++) data[i] = (i % 2 === 0 ? 1 : -1) * 0.1 * (i + 1);
    w.setPeaks(computeWaveformPeaks(bufferFrom([data])));
    return w;
  }

  it('未 setPeaks → null（占位背景）', () => {
    const w = new EditorWaveform();
    expect(w.ready).toBe(false);
    expect(w.peaks(0, 10, 10)).toBeNull();
  });

  it('每像素一桶（count = 时长 ms 数）', () => {
    const w = readyWaveform();
    const out = w.peaks(0, 10, 10);
    expect(out).not.toBeNull();
    expect(out!.min).toHaveLength(10);
    expect(out!.max).toHaveLength(10);
    expect(out!.max[0]).toBeCloseTo(0.1);
    expect(out!.min[1]).toBeCloseTo(-0.2);
    expect(out!.max[8]).toBeCloseTo(0.9);
  });

  it('聚合：5 列覆盖 10ms → 每列 2 桶取 min/max', () => {
    const w = readyWaveform();
    const out = w.peaks(0, 10, 5)!;
    // 列 0 = 桶 0..1 = {0.1, -0.2} → max 0.1, min -0.2
    expect(out.max[0]).toBeCloseTo(0.1);
    expect(out.min[0]).toBeCloseTo(-0.2);
    // 列 4 = 桶 8..9 = {0.9, -1.0}
    expect(out.max[4]).toBeCloseTo(0.9);
    expect(out.min[4]).toBeCloseTo(-1);
  });

  it('放大（count > 桶数）：相邻列复用同一桶', () => {
    const w = readyWaveform();
    const out = w.peaks(2, 3, 10)!; // 1ms 窗口切 10 列
    for (let j = 0; j < 10; j++) {
      expect(out.max[j]).toBeCloseTo(0.3); // 桶 2 的值
      expect(out.min[j]).toBeCloseTo(0.3);
    }
  });

  it('部分越界：窗口左侧 < 0 → 那些列为 0；右侧同理', () => {
    const w = readyWaveform();
    const out = w.peaks(-5, 5, 10)!; // 列宽 1ms；列 0..4 越界
    for (let j = 0; j < 5; j++) {
      expect(out.min[j]).toBe(0);
      expect(out.max[j]).toBe(0);
    }
    expect(out.max[5]).toBeCloseTo(0.1); // 桶 0

    const right = w.peaks(8, 18, 10)!;
    expect(right.max[0]).toBeCloseTo(0.9);
    expect(right.min[9]).toBe(0); // 16..18ms 越界
  });

  it('完全越界 → 全 0（不是 null）', () => {
    const w = readyWaveform();
    const out = w.peaks(100, 200, 8)!;
    expect(out.min.every((v) => v === 0)).toBe(true);
    expect(out.max.every((v) => v === 0)).toBe(true);
  });

  it('非法视口（t1 ≤ t0 / count ≤ 0）→ null', () => {
    const w = readyWaveform();
    expect(w.peaks(5, 5, 10)).toBeNull();
    expect(w.peaks(0, 10, 0)).toBeNull();
  });

  it('clear 后回到 null', () => {
    const w = readyWaveform();
    w.setPeaks(null);
    expect(w.ready).toBe(false);
    expect(w.peaks(0, 10, 10)).toBeNull();
  });

  it('音频偏移 +2ms：列 j 取文件桶 j+2（波形整体前移，越出右端的列补 0）', () => {
    const w = readyWaveform();
    w.setOffsetMs(2);
    const out = w.peaks(0, 10, 10)!;
    expect(out.max[0]).toBeCloseTo(0.3); // 桶 2
    expect(out.min[7]).toBeCloseTo(-1); // 桶 9
    expect(out.min[8]).toBe(0); // 桶 10+ 越界
    expect(out.max[9]).toBe(0);
  });

  it('音频偏移 −2ms：列 j 取文件桶 j−2（左端越界列补 0）', () => {
    const w = readyWaveform();
    w.setOffsetMs(-2);
    const out = w.peaks(0, 10, 10)!;
    expect(out.min[0]).toBe(0);
    expect(out.max[1]).toBe(0);
    expect(out.max[2]).toBeCloseTo(0.1); // 桶 0
    expect(out.min[9]).toBeCloseTo(-0.8); // 桶 7
  });

  it('setPeaks 不重置偏移；非法偏移回退 0', () => {
    const w = readyWaveform();
    w.setOffsetMs(2);
    w.setPeaks(computeWaveformPeaks(bufferFrom([new Float32Array(10)])));
    expect(w.audioOffsetMs).toBe(2);
    w.setOffsetMs(Number.NaN);
    expect(w.audioOffsetMs).toBe(0);
  });
});

describe('EditorWaveform.setBuffer（2026-10-08 调音量卡顿修复：同一音频不重算 peaks）', () => {
  function buf(seconds: number): AudioBufferLike {
    const data = new Float32Array(Math.round(seconds * 1000));
    data[3] = 0.5;
    return { duration: seconds, sampleRate: 1000, numberOfChannels: 1, getChannelData: () => data };
  }

  it('同一个 buffer 再次传入不重算（数据对象不变）；换 buffer / null 才更新', () => {
    const w = new EditorWaveform();
    const a = buf(2);
    w.setBuffer(a);
    expect(w.ready).toBe(true);
    const first = w.peaks(0, 2000, 10);
    const data1 = w.peaksData;
    w.setBuffer(a);
    w.setBuffer(a);
    expect(w.peaksData).toBe(data1);
    expect(w.peaks(0, 2000, 10)).toEqual(first);
    const b = buf(3);
    w.setBuffer(b);
    expect(w.peaksData).not.toBe(data1);
    expect(w.peaksData?.durationMs).toBe(3000);
    w.setBuffer(null);
    expect(w.ready).toBe(false);
  });
});
