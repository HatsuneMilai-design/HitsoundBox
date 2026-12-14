/** 固定块前瞻限幅：只改变整段增益，不逐样本削平波形；左右声道共用包络。 */
export const LIMITER_BLOCK_FRAMES = 128;
export const LIMITER_LATENCY_FRAMES = LIMITER_BLOCK_FRAMES * 2;
export const LIMITER_CEILING = 0.98;
export const LIMITER_HOLD_MS = 50;
export const LIMITER_RELEASE_DB_PER_SECOND = 24;

/**
 * 收集 N 块时输出 N−2 块；已知 N 块峰值后，为 N−1 块预先缓降增益。
 * 一块两端增益均不高于该块峰值对应的安全增益，线性插值也不越界。
 * 固定内部块不依赖 AudioWorklet 的渲染量子；process 不分配音频缓冲。
 */
export class PeakLimiter {
  private readonly currentLeft = new Float32Array(LIMITER_BLOCK_FRAMES);
  private readonly currentRight = new Float32Array(LIMITER_BLOCK_FRAMES);
  private readonly previousLeft = new Float32Array(LIMITER_BLOCK_FRAMES);
  private readonly previousRight = new Float32Array(LIMITER_BLOCK_FRAMES);
  private readonly outputLeft = new Float32Array(LIMITER_BLOCK_FRAMES);
  private readonly outputRight = new Float32Array(LIMITER_BLOCK_FRAMES);
  private readonly holdFrames: number;
  private readonly releaseMultiplier: number;
  private position = 0;
  private peak = 0;
  private previousBound = 1;
  private havePrevious = false;
  private gain = 1;
  private holdRemaining = 0;

  constructor(sampleRate: number) {
    const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
    this.holdFrames = Math.ceil(rate * LIMITER_HOLD_MS / 1000);
    this.releaseMultiplier = 10 ** (LIMITER_RELEASE_DB_PER_SECOND * LIMITER_BLOCK_FRAMES / (20 * rate));
  }

  /** 无输入视为静音；单声道复制到左右；无效样本静音，避免污染后续包络。 */
  process(input: readonly Float32Array[], output: Float32Array[]): void {
    const outLeft = output[0];
    if (!outLeft) return;
    const outRight = output[1];
    const inLeft = input[0];
    const inRight = input[1] ?? inLeft;
    for (let i = 0; i < outLeft.length; i++) {
      const rawLeft = inLeft?.[i] ?? 0;
      const rawRight = inRight?.[i] ?? 0;
      const left = Number.isFinite(rawLeft) ? rawLeft : 0;
      const right = Number.isFinite(rawRight) ? rawRight : 0;
      outLeft[i] = this.outputLeft[this.position];
      if (outRight) outRight[i] = this.outputRight[this.position];
      this.currentLeft[this.position] = left;
      this.currentRight[this.position] = right;
      this.peak = Math.max(this.peak, Math.abs(left), Math.abs(right));
      if (++this.position === LIMITER_BLOCK_FRAMES) this.finishBlock();
    }
  }

  private finishBlock(): void {
    const bound = this.peak > LIMITER_CEILING ? LIMITER_CEILING / this.peak : 1;
    if (this.havePrevious) {
      const safeGain = Math.min(this.previousBound, bound);
      // 每次接近既有峰值都续 hold，低频波谷不触发周期性的回升／压低。
      if (safeGain < 1 && safeGain <= this.gain * 1.0001) this.holdRemaining = this.holdFrames;
      else this.holdRemaining = Math.max(0, this.holdRemaining - LIMITER_BLOCK_FRAMES);
      const releasedGain = this.holdRemaining > 0 ? this.gain : Math.min(1, this.gain * this.releaseMultiplier);
      const endGain = Math.min(safeGain, releasedGain);
      for (let i = 0; i < LIMITER_BLOCK_FRAMES; i++) {
        const gain = this.gain + (endGain - this.gain) * ((i + 1) / LIMITER_BLOCK_FRAMES);
        this.outputLeft[i] = this.previousLeft[i] * gain;
        this.outputRight[i] = this.previousRight[i] * gain;
      }
      this.gain = endGain;
    } else {
      this.gain = bound;
      if (bound < 1) this.holdRemaining = this.holdFrames;
      this.havePrevious = true;
    }
    this.previousLeft.set(this.currentLeft);
    this.previousRight.set(this.currentRight);
    this.previousBound = bound;
    this.position = 0;
    this.peak = 0;
  }
}
