import { PeakLimiter } from './peakLimiter';

// Web Audio 全局由浏览器提供；单独打包为同源 Worklet 资源。
declare const sampleRate: number;
declare class AudioWorkletProcessor { constructor(); }
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

class PeakLimiterProcessor extends AudioWorkletProcessor {
  private readonly limiter = new PeakLimiter(sampleRate);
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    this.limiter.process(inputs[0], outputs[0]);
    // 无输入仍排出延迟缓冲中的尾音。
    return true;
  }
}
registerProcessor('hitsoundbox-peak-limiter', PeakLimiterProcessor);
