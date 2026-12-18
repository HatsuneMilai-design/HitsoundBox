import { encodeWav, finishPcm } from '../../workshop/pcm';

export const COMPOSITE_EXPORT_SAMPLE_RATE = 44100;

export interface PcmBufferLike {
  sampleRate: number;
  numberOfChannels: number;
  length: number;
  getChannelData(channel: number): Float32Array;
}

export interface CompositeMergeOptions {
  loop?: boolean;
}

export function mixPcmTracks(
  tracks: readonly (readonly Float32Array[])[],
  options?: CompositeMergeOptions,
): Float32Array[] {
  const count = tracks.some(track => track.length >= 2) ? 2 : 1;
  const frames = Math.max(0, ...tracks.flatMap(track => track.map(ch => ch.length)));
  const tileLoop = options?.loop === true;
  const mixed = Array.from({ length: count }, () => new Float32Array(frames));
  for (const track of tracks) {
    for (let c = 0; c < count; c++) {
      const input = track[c] ?? track[0];
      if (!input || input.length === 0) continue;
      const output = mixed[c];
      if (tileLoop && input.length < frames) {
        for (let i = 0; i < frames; i++) output[i] += input[i % input.length];
      } else {
        for (let i = 0; i < input.length; i++) output[i] += input[i];
      }
    }
  }
  return finishPcm(mixed);
}

export function resamplePcmChannels(channels: readonly Float32Array[], fromRate: number, toRate: number): Float32Array[] {
  if (![fromRate, toRate].every(rate => Number.isFinite(rate) && rate > 0)) throw new Error('音频采样率无效');
  if (fromRate === toRate) return [...channels];
  return channels.map(channel => {
    if (!channel.length) return new Float32Array();
    const output = new Float32Array(Math.max(1, Math.round(channel.length * toRate / fromRate)));
    for (let i = 0; i < output.length; i++) {
      const position = i * fromRate / toRate;
      const left = Math.floor(position);
      const right = Math.min(left + 1, channel.length - 1);
      output[i] = channel[left] + (channel[right] - channel[left]) * (position - left);
    }
    return output;
  });
}

export function encodeMergedWav(
  buffers: readonly PcmBufferLike[],
  targetSampleRate = COMPOSITE_EXPORT_SAMPLE_RATE,
  options?: CompositeMergeOptions,
): Uint8Array {
  if (!buffers.length) throw new Error('没有可混音的样本');
  const tracks = buffers.map(buffer => {
    if (buffer.numberOfChannels < 1 || buffer.length < 1) throw new Error('音频数据为空');
    const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i));
    return resamplePcmChannels(channels, buffer.sampleRate, targetSampleRate);
  });
  return new Uint8Array(encodeWav(mixPcmTracks(tracks, options), targetSampleRate));
}

export async function mergeCompositeSampleBytes(
  layerBytes: readonly Uint8Array[],
  decodeAudio: (bytes: Uint8Array) => Promise<PcmBufferLike>,
  options?: CompositeMergeOptions,
): Promise<Uint8Array> {
  return encodeMergedWav(
    await Promise.all(layerBytes.map(bytes => decodeAudio(bytes))),
    COMPOSITE_EXPORT_SAMPLE_RATE,
    options,
  );
}
