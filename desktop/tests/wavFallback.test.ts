import { describe, expect, it } from 'vitest';
import {
  decodeAudioDataWithFallback,
  decodeWavFallback,
  encodePcmWavBlob,
  SILENT_WAV_PLACEHOLDER_FRAMES,
  transcodeUnsupportedWavBlob,
  type AudioDecodeBufferLike,
  type AudioDecodeContextLike,
} from '../src/lib/audio/wavFallback';

function makeWav(fmtBody: Uint8Array, dataBody: Uint8Array): ArrayBuffer {
  const totalSize = 4 + 8 + fmtBody.length + (fmtBody.length & 1) + 8 + dataBody.length + (dataBody.length & 1);
  const out = new Uint8Array(8 + totalSize);
  const view = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  view.setUint32(4, totalSize, true);
  out.set([0x57, 0x41, 0x56, 0x45], 8);
  out.set([0x66, 0x6d, 0x74, 0x20], 12);
  view.setUint32(16, fmtBody.length, true);
  out.set(fmtBody, 20);
  const dataAt = 20 + fmtBody.length + (fmtBody.length & 1);
  out.set([0x64, 0x61, 0x74, 0x61], dataAt);
  view.setUint32(dataAt + 4, dataBody.length, true);
  out.set(dataBody, dataAt + 8);
  return out.buffer;
}

describe('desktop wavFallback shim & decoding', () => {
  it('decodes IMA-ADPCM WAV and handles 44B silent WAV via desktop shim', async () => {
    const fmt = new Uint8Array(20);
    const fv = new DataView(fmt.buffer);
    fv.setUint16(0, 0x0011, true);
    fv.setUint16(2, 1, true);
    fv.setUint32(4, 44100, true);
    fv.setUint32(8, 44100 * 8, true);
    fv.setUint16(12, 8, true);
    fv.setUint16(14, 4, true);
    fv.setUint16(16, 2, true);
    fv.setUint16(18, 9, true);
    const block = new Uint8Array(8);
    new DataView(block.buffer).setInt16(0, 2048, true);
    const imaWav = makeWav(fmt, block);

    const ctx: AudioDecodeContextLike = {
      sampleRate: 44100,
      async decodeAudioData() {
        throw new Error('EncodingError');
      },
      createBuffer(ch, len, sr): AudioDecodeBufferLike {
        const data = Array.from({ length: ch }, () => new Float32Array(len));
        return { duration: len / sr, sampleRate: sr, numberOfChannels: ch, getChannelData: (c) => data[c] };
      },
    };
    const decoded = await decodeAudioDataWithFallback(ctx, imaWav);
    expect(decoded.numberOfChannels).toBe(1);
    expect(decoded.getChannelData(0)[0]).toBeCloseTo(2048 / 32768, 5);

    const silentFmt = new Uint8Array(16);
    const sfv = new DataView(silentFmt.buffer);
    sfv.setUint16(0, 1, true);
    sfv.setUint16(2, 2, true);
    sfv.setUint32(4, 44100, true);
    sfv.setUint32(8, 176400, true);
    sfv.setUint16(12, 4, true);
    sfv.setUint16(14, 16, true);
    const silentWav = makeWav(silentFmt, new Uint8Array(0));

    expect(decodeWavFallback(silentWav, { allowSilentEmpty: false })).toBeNull();
    const silent = decodeWavFallback(silentWav, { allowSilentEmpty: true });
    expect(silent?.length).toBe(SILENT_WAV_PLACEHOLDER_FRAMES);

    const transcoded = await transcodeUnsupportedWavBlob(new Blob([imaWav], { type: 'audio/wav' }));
    expect(transcoded).not.toBeNull();
    expect(encodePcmWavBlob(silent!).size).toBe(44 + SILENT_WAV_PLACEHOLDER_FRAMES * 4);
  });
});
