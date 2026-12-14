import { computeWaveformPeaksFromChannels } from './waveformPeaks';

export interface WaveformWorkerRequest {
  id: number;
  channels: Float32Array[];
  sampleRate: number;
  durationMs: number;
}

export interface WaveformWorkerResponse {
  id: number;
  min: Float32Array;
  max: Float32Array;
  durationMs: number;
}

self.addEventListener('message', ({ data }: MessageEvent<WaveformWorkerRequest>) => {
  const { min, max, durationMs } = computeWaveformPeaksFromChannels(
    data.channels,
    data.sampleRate,
    data.durationMs,
  );
  const response: WaveformWorkerResponse = { id: data.id, min, max, durationMs };
  self.postMessage(response, { transfer: [min.buffer as ArrayBuffer, max.buffer as ArrayBuffer] });
});
