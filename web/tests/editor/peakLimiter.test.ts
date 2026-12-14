import { describe, expect, it } from 'vitest';
import {
  PeakLimiter,
  LIMITER_CEILING,
  LIMITER_LATENCY_FRAMES,
} from '@/editor/audio/peakLimiter';

const RATE = 48000;
const DELAY = LIMITER_LATENCY_FRAMES;

/** 包含尾部排空，刻意按与内部块不同的长度喂入。 */
function render(left: Float32Array, right?: Float32Array, chunks = [128], rate = RATE): Float32Array[] {
  const limiter = new PeakLimiter(rate);
  const length = left.length + DELAY;
  const result = [new Float32Array(length), new Float32Array(length)];
  let at = 0;
  let chunk = 0;
  while (at < length) {
    const size = Math.min(chunks[chunk++ % chunks.length], length - at);
    const input = [new Float32Array(size)];
    input[0].set(left.subarray(at, Math.min(at + size, left.length)));
    if (right) {
      input.push(new Float32Array(size));
      input[1].set(right.subarray(at, Math.min(at + size, right.length)));
    }
    const output = [new Float32Array(size), new Float32Array(size)];
    limiter.process(input, output);
    result[0].set(output[0], at);
    result[1].set(output[1], at);
    at += size;
  }
  return result;
}

function sine(amplitude: number, frequency: number, length = RATE): Float32Array {
  return Float32Array.from({ length }, (_, i) => amplitude * Math.sin(2 * Math.PI * frequency * i / RATE));
}

function peak(data: Float32Array): number {
  return data.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
}

/** 拟合单一比例后测残差，能抓出静态削波的谐波、包络泵动及错误的时延。 */
function relativeResidual(input: Float32Array, output: Float32Array, from: number, to: number): number {
  let xx = 0;
  let xy = 0;
  for (let i = from; i < to; i++) {
    xx += input[i] ** 2;
    xy += input[i] * output[i + DELAY];
  }
  const gain = xy / xx;
  let residual = 0;
  let energy = 0;
  for (let i = from; i < to; i++) {
    residual += (output[i + DELAY] - input[i] * gain) ** 2;
    energy += (input[i] * gain) ** 2;
  }
  return Math.sqrt(residual / energy);
}

describe('PeakLimiter 前瞻包络限幅', () => {
  it('阈值内双声道逐样本恒等，只有固定 256 帧延迟；无静音增益补偿', () => {
    const left = sine(0.95, 997);
    const right = sine(0.3, 79);
    const output = render(left, right, [17, 255, 1, 69]);
    expect(output[0].slice(0, DELAY)).toEqual(new Float32Array(DELAY));
    expect(output[0].slice(DELAY)).toEqual(left);
    expect(output[1].slice(DELAY)).toEqual(right);
  });

  it.each([50, 80, 997, 1000])('持续多层 %i Hz 保留波形比例，稳态残差小于 -120 dB', frequency => {
    const input = sine(4.1, frequency);
    const output = render(input)[0];
    expect(peak(output)).toBeLessThanOrEqual(LIMITER_CEILING + 1e-7);
    expect(relativeResidual(input, output, RATE / 4, RATE * 3 / 4)).toBeLessThan(1e-6);
  });

  it('块交界突发、交错声道、32 层极值均不超过安全峰值', () => {
    const left = new Float32Array(8192);
    const right = new Float32Array(8192);
    for (const start of [0, 1, 126, 127, 128, 129, 255, 256, 511, 512, 1023, 2047, 4095]) {
      left[start] = start % 2 ? 32 : -32;
      right[start + 1] = 16;
    }
    const output = render(left, right, [1, 127, 65, 409]);
    for (const channel of output) expect(peak(channel)).toBeLessThanOrEqual(LIMITER_CEILING + 1e-7);
    expect(peak(output[0])).toBeGreaterThan(0.5);
  });

  it('两声道联动，右侧大峰值只以同一比例降低左右，不改变声像', () => {
    const right = sine(8, 997);
    const left = Float32Array.from(right, x => x * 0.125);
    const output = render(left, right);
    for (let i = DELAY; i < output[0].length; i++) {
      expect(output[0][i]).toBe(output[1][i] * 0.125);
    }
    expect(peak(output[0])).toBeGreaterThan(0.1);
    expect(peak(output[0])).toBeLessThan(0.13);
    expect(peak(output[1])).toBeLessThanOrEqual(LIMITER_CEILING + 1e-7);
  });

  it('过载后平滑、单调恢复到原音量；波谷不会立即抬高', () => {
    const input = new Float32Array(RATE * 2).fill(0.2);
    input.fill(8, 0, 128 * 4);
    const output = render(input)[0];
    const recoveryStart = DELAY + 128 * 5;
    expect(output[recoveryStart + 1000]).toBeCloseTo(0.2 * LIMITER_CEILING / 8, 6);
    let maxStep = 0;
    for (let i = recoveryStart + 1; i < input.length; i++) {
      expect(output[i]).toBeGreaterThanOrEqual(output[i - 1]);
      maxStep = Math.max(maxStep, output[i] - output[i - 1]);
    }
    expect(maxStep).toBeLessThan(0.00003);
    expect(output[output.length - 1]).toBeCloseTo(0.2, 6);
  });

  it('分块大小改变不改变输出，单声道复制、非有限值及无输入均安全', () => {
    const input = sine(6, 53, 2049);
    const regular = render(input);
    const variable = render(input, undefined, [1, 3, 127, 257, 1024]);
    expect(variable).toEqual(regular);
    expect(variable[0]).toEqual(variable[1]);
    const invalid = new Float32Array([NaN, Infinity, -Infinity, 0.1, -0.1]);
    const output = render(invalid)[0];
    expect(Array.from(output.slice(DELAY))).toEqual([0, 0, 0, expect.closeTo(0.1), expect.closeTo(-0.1)]);
    const limiter = new PeakLimiter(RATE);
    const silence = [new Float32Array(300), new Float32Array(300)];
    limiter.process([], silence);
    expect(peak(silence[0])).toBe(0);
    expect(peak(silence[1])).toBe(0);
  });
});
