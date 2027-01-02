import { computeWaveformPeaksFromChannels, fillWaveformPeaksRange } from './waveformPeaks';

export type WaveformWorkerRequest =
  | { type?: undefined; id: number; channels: Float32Array[]; sampleRate: number; durationMs: number }
  | { type: 'init'; id: number; bucketCount: number; sampleRate: number; durationMs: number }
  | { type: 'chunk'; id: number; startBucket: number; endBucket: number; sampleOffset: number; channels: Float32Array[] }
  | { type: 'finish'; id: number };

export interface WaveformWorkerResponse {
  id: number;
  min: Float32Array;
  max: Float32Array;
  durationMs: number;
}

let stream: { sampleRate: number; peaks: WaveformWorkerResponse } | null = null;

function send(peaks: WaveformWorkerResponse) {
  self.postMessage(peaks, { transfer: [peaks.min.buffer as ArrayBuffer, peaks.max.buffer as ArrayBuffer] });
}

self.addEventListener('message', ({ data }: MessageEvent<WaveformWorkerRequest>) => {
  if (data.type === undefined) {
    send({ id: data.id, ...computeWaveformPeaksFromChannels(data.channels, data.sampleRate, data.durationMs) });
    return;
  }
  if (data.type === 'init') {
    stream = {
      sampleRate: data.sampleRate,
      peaks: {
        id: data.id, durationMs: data.durationMs,
        min: new Float32Array(data.bucketCount), max: new Float32Array(data.bucketCount),
      },
    };
    return;
  }
  if (!stream || stream.peaks.id !== data.id) return;
  const { sampleRate, peaks } = stream;
  if (data.type === 'chunk') {
    fillWaveformPeaksRange(data.channels, sampleRate, data.startBucket, data.endBucket, data.sampleOffset, peaks.min, peaks.max);
    return;
  }
  stream = null;
  send(peaks);
});
