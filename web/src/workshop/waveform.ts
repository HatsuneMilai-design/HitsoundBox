import type { WaveformSummary } from './Controls';
import type { CollectionInput } from './combination';

const sourceIds = new WeakMap<AudioBuffer, number>(); let sourceSerial = 0;
/** 选择状态、名称和组合位置不改变本条波形；弱身份不长期保留旧素材。 */
export function trackWaveformKey(input: CollectionInput): string {
  let source = input.sample ? sourceIds.get(input.sample) : 0;
  if (input.sample && source === undefined) { source = ++sourceSerial; sourceIds.set(input.sample, source); }
  const sound = JSON.stringify(input.patch, (key, value) => ['name', 'offset', 'target'].includes(key) ? undefined : value);
  return JSON.stringify([input.id, source, input.note, input.gain, sound]);
}
export interface TrackWaveformSummary extends WaveformSummary { peak: number; sampleRate: number }
export interface TrackWaveformState { key: string; summary: TrackWaveformSummary | null; pending: boolean; error: string }
export function summarizeWaveform(buffer: AudioBuffer, signal: AbortSignal): TrackWaveformSummary {
  const count = Math.min(1200, buffer.length), min = new Float32Array(count), max = new Float32Array(count);
  let peak = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const channel = buffer.getChannelData(ch);
    for (let bucket = 0; bucket < count; bucket++) {
      signal.throwIfAborted();
      const start = Math.floor(bucket * buffer.length / count), end = Math.floor((bucket + 1) * buffer.length / count);
      let low = min[bucket], high = max[bucket];
      for (let frame = start; frame < end; frame++) { low = Math.min(low, channel[frame]); high = Math.max(high, channel[frame]); }
      min[bucket] = low; max[bucket] = high; peak = Math.max(peak, -low, high);
    }
  }
  return { min, max, duration: buffer.duration, peak, sampleRate: buffer.sampleRate };
}
