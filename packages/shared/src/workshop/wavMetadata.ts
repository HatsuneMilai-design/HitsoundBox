// 只读WAV块目录，不解码或改写采样；用于导入登记与验证导出的INFO元数据。
export function readWavMetadata(bytes: Uint8Array): { frames: number; channels: number; sampleRate: number; bits: number; duration: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (at: number, n: number) => String.fromCharCode(...bytes.subarray(at, at + n));
  if (bytes.length < 44 || text(0, 4) !== 'RIFF' || text(8, 4) !== 'WAVE') throw new Error('无效WAV文件');
  let channels = 0, sampleRate = 0, bits = 0, blockAlign = 0, dataBytes = -1;
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = view.getUint32(at + 4, true), end = at + 8 + size;
    if (end > bytes.length) throw new Error('WAV块长度越界');
    if (text(at, 4) === 'fmt ' && size >= 16) { channels = view.getUint16(at + 10, true); sampleRate = view.getUint32(at + 12, true); blockAlign = view.getUint16(at + 20, true); bits = view.getUint16(at + 22, true); }
    if (text(at, 4) === 'data') dataBytes = size;
    at = end + (size % 2);
  }
  if (!channels || !sampleRate || !blockAlign || dataBytes < 0 || dataBytes % blockAlign) throw new Error('WAV缺少有效格式或采样数据');
  const frames = dataBytes / blockAlign;
  return { frames, channels, sampleRate, bits, duration: frames / sampleRate };
}
