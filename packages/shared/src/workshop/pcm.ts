export function peakOf(channels: readonly Float32Array[]): number {
  let peak = 0;
  for (const channel of channels) for (const value of channel) {
    if (!Number.isFinite(value)) throw new Error('音频处理产生了无效采样，请调整参数后重试');
    peak = Math.max(peak, Math.abs(value));
  }
  return peak;
}
/** 只衰减超出余量的输出，不放大安静素材，也不对试听力度逐次归一化。 */
export function finishPcm(channels: readonly Float32Array[]): Float32Array[] {
  const peak = peakOf(channels), gain = peak > .95 ? .95 / peak : 1;
  return channels.map(channel => Float32Array.from(channel, value => value * gain));
}
/** Stereo equal-power panning: preserve center; fold endpoints (Web Audio 1.1 §6.3.3 stereo algorithm). */
export function panStereoPcm(channels: readonly Float32Array[], pan: number): Float32Array[] {
  if (channels.length !== 2 || channels[0].length !== channels[1].length || !Number.isFinite(pan) || pan < -1 || pan > 1) throw new Error('立体声声像参数无效');
  if (pan === 0) return [...channels];
  const left = new Float32Array(channels[0].length), right = new Float32Array(channels[0].length);
  const angle = (pan < 0 ? pan + 1 : pan) * Math.PI / 2;
  const cos = pan === 1 ? 0 : Math.cos(angle), sin = pan === -1 ? 0 : Math.sin(angle);
  for (let frame = 0; frame < left.length; frame++) {
    const l = channels[0][frame], r = channels[1][frame];
    left[frame] = pan < 0 ? l + r * cos : l * cos;
    right[frame] = pan < 0 ? r * sin : r + l * sin;
  }
  return [left, right];
}
export function encodeWav(channels: readonly Float32Array[], sampleRate: number, info?: Partial<Record<'IART' | 'ICOP' | 'ICMT', string>>): ArrayBuffer {
  if (!channels.length || channels.length > 2 || channels.some(c => c.length !== channels[0].length)) throw new Error('WAV 声道无效');
  peakOf(channels);
  const frames = channels[0].length, count = channels.length, size = frames * count * 2;
  const fields = Object.entries(info ?? {})
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0)
    .map(([key, value]) => ({ key, data: new TextEncoder().encode(value + '\0') }));
  const listSize = fields.length ? 4 + fields.reduce((sum, field) => sum + 8 + field.data.length + field.data.length % 2, 0) : 0;
  const result = new ArrayBuffer(44 + size + (listSize ? listSize + 8 : 0)), view = new DataView(result);
  const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  text(0, 'RIFF'); view.setUint32(4, result.byteLength - 8, true); text(8, 'WAVE'); text(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, count, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * count * 2, true); view.setUint16(32, count * 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, size, true);
  for (let i = 0; i < frames; i++) for (let ch = 0; ch < count; ch++) {
    const value = Math.max(-1, Math.min(1, channels[ch][i]));
    view.setInt16(44 + (i * count + ch) * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  if (listSize) {
    text(44 + size, 'LIST'); view.setUint32(48 + size, listSize, true); text(52 + size, 'INFO');
    let at = 56 + size;
    for (const field of fields) { text(at, field.key); view.setUint32(at + 4, field.data.length, true); new Uint8Array(result, at + 8, field.data.length).set(field.data); at += 8 + field.data.length + field.data.length % 2; }
  }
  return result;
}
/** 把末尾与开头重叠交叉，输出裁去一段重叠区；循环边界是正常相邻采样，而非硬切或静音谷。 */
export function crossfadeLoop(channels: readonly Float32Array[], overlap: number): Float32Array<ArrayBuffer>[] {
  if (!channels.length || overlap < 2 || channels.some(channel => channel.length <= overlap * 2 || channel.length !== channels[0].length)) throw new Error('循环片段长度无效');
  return channels.map(channel => {
    const length = channel.length - overlap, out = new Float32Array(length);
    out.set(channel.subarray(overlap, length));
    for (let i = 0; i < overlap; i++) {
      const weight = i / (overlap - 1);
      out[length - overlap + i] = channel[length + i] * (1 - weight) + channel[i] * weight;
    }
    return out;
  });
}
export function seededNoise(length: number, seed = 0x6d2b79f5): Float32Array<ArrayBuffer> {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; out[i] = (seed >>> 0) / 2147483648 - 1; }
  return out;
}
