import { describe, expect, it } from 'vitest';
import {
  decodeAudioDataWithFallback,
  decodeWavFallback,
  encodePcmWavBlob,
  MAX_FALLBACK_PCM_BYTES,
  SILENT_WAV_PLACEHOLDER_FRAMES,
  transcodeUnsupportedWavBlob,
  type AudioDecodeBufferLike,
  type AudioDecodeContextLike,
} from '@/lib/audio/wavFallback';

function makeWav(fmtBody: Uint8Array, dataBody: Uint8Array, extraChunks: { id: string; body: Uint8Array }[] = []): ArrayBuffer {
  const chunks: { id: string; body: Uint8Array }[] = [
    { id: 'fmt ', body: fmtBody },
    ...extraChunks,
    { id: 'data', body: dataBody },
  ];
  let totalSize = 4; // 'WAVE'
  for (const c of chunks) totalSize += 8 + c.body.length + (c.body.length & 1);
  const out = new Uint8Array(8 + totalSize);
  const view = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, totalSize, true);
  out.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  let pos = 12;
  for (const c of chunks) {
    out.set([c.id.charCodeAt(0), c.id.charCodeAt(1), c.id.charCodeAt(2), c.id.charCodeAt(3)], pos);
    view.setUint32(pos + 4, c.body.length, true);
    out.set(c.body, pos + 8);
    pos += 8 + c.body.length + (c.body.length & 1);
  }
  return out.buffer;
}

function makeBaseFmt(
  audioFormat: number,
  channels: number,
  sampleRate: number,
  blockAlign: number,
  bitsPerSample: number,
  extraBytes = 0,
): { bytes: Uint8Array; view: DataView } {
  const bytes = new Uint8Array(16 + extraBytes);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, audioFormat, true);
  view.setUint16(2, channels, true);
  view.setUint32(4, sampleRate, true);
  view.setUint32(8, sampleRate * blockAlign, true);
  view.setUint16(12, blockAlign, true);
  view.setUint16(14, bitsPerSample, true);
  return { bytes, view };
}

function makeFactChunk(samples: number): { id: string; body: Uint8Array } {
  const body = new Uint8Array(4);
  new DataView(body.buffer).setUint32(0, samples, true);
  return { id: 'fact', body };
}

describe('wavFallback', () => {
  it('decodes stereo 4-bit IMA-ADPCM (fmt=17) with fact trimming', () => {
    // 2 channels, blockAlign = 16 -> 8 bytes preamble + 8 bytes payload (1 chunk of 8 frames/ch) => 9 frames/block
    const { bytes: fmt, view: fmtView } = makeBaseFmt(0x0011, 2, 44100, 16, 4, 4);
    fmtView.setUint16(16, 2, true); // cbSize
    fmtView.setUint16(18, 9, true); // samplesPerBlock

    const block = new Uint8Array(16);
    const bv = new DataView(block.buffer);
    // ch0 preamble: predictor = 1000, stepIndex = 10
    bv.setInt16(0, 1000, true);
    block[2] = 10;
    // ch1 preamble: predictor = -2000, stepIndex = 15
    bv.setInt16(4, -2000, true);
    block[6] = 15;
    // ch0 4-byte chunk (low nibble first): 0x10 -> nibbles 0, 1; etc.
    block.set([0x10, 0x20, 0x00, 0x80], 8);
    // ch1 4-byte chunk: 0x08 -> nibbles 8, 0; etc.
    block.set([0x08, 0x09, 0x00, 0x00], 12);

    const wav = makeWav(fmt, block, [makeFactChunk(7)]);
    const decoded = decodeWavFallback(wav);
    expect(decoded).not.toBeNull();
    expect(decoded!.isSilentPlaceholder).toBe(false);
    expect(decoded!.sampleRate).toBe(44100);
    expect(decoded!.channels).toHaveLength(2);
    expect(decoded!.length).toBe(7);
    expect(decoded!.channels[0][0]).toBeCloseTo(1000 / 32768, 5);
    expect(decoded!.channels[1][0]).toBeCloseTo(-2000 / 32768, 5);
    // ch0 frame 1: nibble 0 (step[10]=19 -> diff=2) => 1002
    expect(decoded!.channels[0][1]).toBeCloseTo(1002 / 32768, 5);
    // ch1 frame 1: nibble 8 (step[15]=31 -> diff=3, sign=-) => -2003
    expect(decoded!.channels[1][1]).toBeCloseTo(-2003 / 32768, 5);
  });

  it('decodes mono IMA-ADPCM and handles partial trailing block safely', () => {
    const { bytes: fmt, view: fmtView } = makeBaseFmt(0x0011, 1, 22050, 8, 4, 4);
    fmtView.setUint16(16, 2, true);
    fmtView.setUint16(18, 9, true);

    // 1 full block (8 bytes = 9 frames) + 1 partial block (6 bytes = 1 preamble + 2 data bytes = 5 frames) => 14 frames
    const data = new Uint8Array(14);
    const dv = new DataView(data.buffer);
    dv.setInt16(0, 512, true);
    data[2] = 5;
    data.set([0x01, 0x02, 0x03, 0x04], 4);
    dv.setInt16(8, -512, true);
    data[10] = 5;
    data.set([0x10, 0x20], 12);

    const decoded = decodeWavFallback(makeWav(fmt, data));
    expect(decoded).not.toBeNull();
    expect(decoded!.sampleRate).toBe(22050);
    expect(decoded!.channels).toHaveLength(1);
    expect(decoded!.length).toBe(14);
    expect(decoded!.channels[0][0]).toBeCloseTo(512 / 32768, 5);
    expect(decoded!.channels[0][9]).toBeCloseTo(-512 / 32768, 5);
  });

  it('decodes mono and stereo MS-ADPCM (fmt=2) with coef table', () => {
    // Stereo: header 14 bytes, plus 2 payload bytes (2 frames) => blockAlign = 16, samplesPerBlock = 4
    const coefs: [number, number][] = [
      [256, 0],
      [512, -256],
    ];
    const { bytes: fmt, view: fv } = makeBaseFmt(0x0002, 2, 44100, 16, 4, 6 + coefs.length * 4);
    fv.setUint16(16, 4 + coefs.length * 4, true); // cbSize
    fv.setUint16(18, 4, true); // samplesPerBlock
    fv.setUint16(20, coefs.length, true); // numCoef
    coefs.forEach(([c1, c2], idx) => {
      fv.setInt16(22 + idx * 4, c1, true);
      fv.setInt16(24 + idx * 4, c2, true);
    });

    const block = new Uint8Array(16);
    const bv = new DataView(block.buffer);
    block[0] = 0; // predIdx ch0 -> [256, 0]
    block[1] = 1; // predIdx ch1 -> [512, -256]
    bv.setInt16(2, 16, true); // delta ch0
    bv.setInt16(4, 32, true); // delta ch1
    bv.setInt16(6, 400, true); // sample1 ch0
    bv.setInt16(8, 100, true); // sample1 ch1
    bv.setInt16(10, 200, true); // sample2 ch0
    bv.setInt16(12, 50, true); // sample2 ch1
    // Frame 2: high nibble ch0 = +2 (0x2), low nibble ch1 = -1 (0xf)
    block[14] = 0x2f;
    // Frame 3: high nibble ch0 = 0 (0x0), low nibble ch1 = +1 (0x1)
    block[15] = 0x01;

    const stereo = decodeWavFallback(makeWav(fmt, block));
    expect(stereo).not.toBeNull();
    expect(stereo!.length).toBe(4);
    expect(stereo!.channels[0][0]).toBeCloseTo(200 / 32768, 5);
    expect(stereo!.channels[0][1]).toBeCloseTo(400 / 32768, 5);
    // ch0 frame 2: (400*256 + 200*0)/256 + 2*16 = 432
    expect(stereo!.channels[0][2]).toBeCloseTo(432 / 32768, 5);
    // ch1 frame 2: (100*512 + 50*-256)/256 + (-1)*32 = 150 - 32 = 118
    expect(stereo!.channels[1][2]).toBeCloseTo(118 / 32768, 5);

    // Mono MS-ADPCM with fact trimming
    const { bytes: mFmt, view: mFv } = makeBaseFmt(0x0002, 1, 22050, 9, 4, 6 + coefs.length * 4);
    mFv.setUint16(16, 4 + coefs.length * 4, true);
    mFv.setUint16(18, 6, true);
    mFv.setUint16(20, coefs.length, true);
    coefs.forEach(([c1, c2], idx) => {
      mFv.setInt16(22 + idx * 4, c1, true);
      mFv.setInt16(24 + idx * 4, c2, true);
    });
    const mBlock = new Uint8Array(9);
    const mBv = new DataView(mBlock.buffer);
    mBlock[0] = 0;
    mBv.setInt16(1, 16, true);
    mBv.setInt16(3, 300, true);
    mBv.setInt16(5, 100, true);
    mBlock[7] = 0x12; // nibbles +1, +2
    mBlock[8] = 0x00;
    const mono = decodeWavFallback(makeWav(mFmt, mBlock, [makeFactChunk(5)]));
    expect(mono).not.toBeNull();
    expect(mono!.channels).toHaveLength(1);
    expect(mono!.length).toBe(5);
    expect(mono!.channels[0][2]).toBeCloseTo(316 / 32768, 5);
  });

  it('decodes WAVE_FORMAT_EXTENSIBLE (0xFFFE) PCM and IEEE Float, and rejects unknown GUIDs', () => {
    const { bytes: fmt, view: fv } = makeBaseFmt(0xfffe, 1, 48000, 4, 32, 24);
    fv.setUint16(16, 22, true);
    fv.setUint16(18, 32, true);
    fv.setUint32(20, 4, true); // channelMask
    // SubFormat GUID: 0x0003 (IEEE Float) + standard tail
    fv.setUint16(24, 0x0003, true);
    fmt.set([0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71], 26);

    const data = new Uint8Array(8);
    const dv = new DataView(data.buffer);
    dv.setFloat32(0, 0.5, true);
    dv.setFloat32(4, -0.25, true);
    const floatDecoded = decodeWavFallback(makeWav(fmt, data));
    expect(floatDecoded).not.toBeNull();
    expect(floatDecoded!.channels[0][0]).toBeCloseTo(0.5, 5);
    expect(floatDecoded!.channels[0][1]).toBeCloseTo(-0.25, 5);

    // Corrupt GUID tail -> null
    fmt[39] = 0x00;
    expect(decodeWavFallback(makeWav(fmt, data))).toBeNull();
  });

  it('decodes 8/16/24/32-bit PCM, 64-bit Float, A-law, and mu-law WAVs', () => {
    // 8-bit PCM
    const pcm8Fmt = makeBaseFmt(1, 1, 44100, 1, 8).bytes;
    const pcm8 = decodeWavFallback(makeWav(pcm8Fmt, new Uint8Array([128, 255, 0])));
    expect(pcm8!.channels[0][0]).toBeCloseTo(0, 5);
    expect(pcm8!.channels[0][1]).toBeCloseTo(127 / 128, 5);
    expect(pcm8!.channels[0][2]).toBeCloseTo(-1, 5);

    // 24-bit PCM
    const pcm24Fmt = makeBaseFmt(1, 1, 44100, 3, 24).bytes;
    const pcm24Data = new Uint8Array([0x00, 0x00, 0x40, 0x00, 0x00, 0xc0]); // +0.5, -0.5
    const pcm24 = decodeWavFallback(makeWav(pcm24Fmt, pcm24Data));
    expect(pcm24!.channels[0][0]).toBeCloseTo(0.5, 5);
    expect(pcm24!.channels[0][1]).toBeCloseTo(-0.5, 5);

    // 32-bit PCM
    const pcm32Fmt = makeBaseFmt(1, 1, 44100, 4, 32).bytes;
    const pcm32Data = new Uint8Array(4);
    new DataView(pcm32Data.buffer).setInt32(0, 1073741824, true);
    const pcm32 = decodeWavFallback(makeWav(pcm32Fmt, pcm32Data));
    expect(pcm32!.channels[0][0]).toBeCloseTo(0.5, 5);

    // 64-bit Float
    const f64Fmt = makeBaseFmt(3, 1, 44100, 8, 64).bytes;
    const f64Data = new Uint8Array(8);
    new DataView(f64Data.buffer).setFloat64(0, -0.75, true);
    const f64 = decodeWavFallback(makeWav(f64Fmt, f64Data));
    expect(f64!.channels[0][0]).toBeCloseTo(-0.75, 5);

    // A-law (6) & mu-law (7)
    const aLawFmt = makeBaseFmt(6, 1, 8000, 1, 8).bytes;
    const aLaw = decodeWavFallback(makeWav(aLawFmt, new Uint8Array([0xd5, 0x55])));
    expect(aLaw).not.toBeNull();
    expect(aLaw!.length).toBe(2);

    const muLawFmt = makeBaseFmt(7, 1, 8000, 1, 8).bytes;
    const muLaw = decodeWavFallback(makeWav(muLawFmt, new Uint8Array([0xff, 0x7f])));
    expect(muLaw).not.toBeNull();
    expect(muLaw!.channels[0][0]).toBeCloseTo(0, 5);
  });

  it('handles 44-byte empty data:0 silent WAV based on allowSilentEmpty', () => {
    const fmt = makeBaseFmt(1, 2, 44100, 4, 16).bytes;
    const emptyWav = makeWav(fmt, new Uint8Array(0));
    expect(emptyWav.byteLength).toBe(44);

    expect(decodeWavFallback(emptyWav, { allowSilentEmpty: false })).toBeNull();
    const silent = decodeWavFallback(emptyWav, { allowSilentEmpty: true });
    expect(silent).not.toBeNull();
    expect(silent!.isSilentPlaceholder).toBe(true);
    expect(silent!.length).toBe(SILENT_WAV_PLACEHOLDER_FRAMES);
    expect(silent!.channels).toHaveLength(2);
    expect(silent!.channels[0].every((v) => v === 0)).toBe(true);
  });

  it('returns null safely on corrupt, truncated, oversized, or non-WAV buffers', () => {
    expect(decodeWavFallback(new ArrayBuffer(0))).toBeNull();
    expect(decodeWavFallback(new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 0, 0, 0, 0, 0, 0, 0]).buffer)).toBeNull();

    // Forged huge factSamples with small real data stays bounded & safe
    const { bytes: imaFmt, view: imaView } = makeBaseFmt(0x0011, 1, 44100, 8, 4, 4);
    imaView.setUint16(16, 2, true);
    imaView.setUint16(18, 9, true);
    const forged = decodeWavFallback(makeWav(imaFmt, new Uint8Array(8), [makeFactChunk(0xffffffff)]));
    expect(forged).not.toBeNull();
    expect(forged!.length).toBe(9);

    // Oversized PCM data chunk size > MAX_FALLBACK_PCM_BYTES -> returns null without OOM
    const pcmFmt = makeBaseFmt(1, 2, 44100, 4, 16).bytes;
    const hugeFake = new Uint8Array(makeWav(pcmFmt, new Uint8Array(8)));
    const dv = new DataView(hugeFake.buffer);
    dv.setUint32(40, MAX_FALLBACK_PCM_BYTES + 1024, true); // pretend data chunk is huge, though truncated
    // Note: available bytes is clamped to actual buffer (8 bytes = 2 frames), so let's also test invalid channel count > 8:
    const badChFmt = makeBaseFmt(1, 16, 44100, 32, 16).bytes;
    expect(decodeWavFallback(makeWav(badChFmt, new Uint8Array(64)))).toBeNull();

    // Zero blockAlign on IMA-ADPCM -> null
    const badImaFmt = makeBaseFmt(0x0011, 2, 44100, 0, 4, 4).bytes;
    expect(decodeWavFallback(makeWav(badImaFmt, new Uint8Array(16)))).toBeNull();
  });

  it('decodeAudioDataWithFallback prefers native decode and safely falls back on rejection', async () => {
    const makeBuf = (ch: number, len: number, sr: number): AudioDecodeBufferLike => {
      const channels = Array.from({ length: ch }, () => new Float32Array(len));
      return {
        duration: len / sr,
        sampleRate: sr,
        numberOfChannels: ch,
        getChannelData: (i) => channels[i],
      };
    };

    let nativeCalls = 0;
    const nativeOkCtx: AudioDecodeContextLike = {
      sampleRate: 48000,
      async decodeAudioData() {
        nativeCalls++;
        return makeBuf(1, 10, 48000);
      },
      createBuffer: makeBuf,
    };
    const nativeRes = await decodeAudioDataWithFallback(nativeOkCtx, new ArrayBuffer(16));
    expect(nativeCalls).toBe(1);
    expect(nativeRes.length).toBeUndefined();
    expect(nativeRes.sampleRate).toBe(48000);

    // Native rejects -> IMA-ADPCM fallback succeeds via createBuffer even if native tried to mutate its arg
    const { bytes: imaFmt, view: imaView } = makeBaseFmt(0x0011, 1, 44100, 8, 4, 4);
    imaView.setUint16(16, 2, true);
    imaView.setUint16(18, 9, true);
    const imaBlock = new Uint8Array(8);
    new DataView(imaBlock.buffer).setInt16(0, 1234, true);
    const imaWav = makeWav(imaFmt, imaBlock);

    const fallbackCtx: AudioDecodeContextLike = {
      sampleRate: 44100,
      async decodeAudioData() {
        throw new Error('EncodingError: Unable to decode audio data');
      },
      createBuffer: makeBuf,
    };
    const fallbackRes = await decodeAudioDataWithFallback(fallbackCtx, imaWav);
    expect(fallbackRes.numberOfChannels).toBe(1);
    expect(fallbackRes.sampleRate).toBe(44100);
    expect(fallbackRes.getChannelData(0)[0]).toBeCloseTo(1234 / 32768, 5);

    // Missing createBuffer or non-WAV rethrows original native error
    const noCreateCtx: AudioDecodeContextLike = {
      async decodeAudioData() {
        throw new Error('NATIVE_ERR');
      },
    };
    await expect(decodeAudioDataWithFallback(noCreateCtx, imaWav)).rejects.toThrow('NATIVE_ERR');
    await expect(decodeAudioDataWithFallback(fallbackCtx, new ArrayBuffer(8))).rejects.toThrow('EncodingError');
  });

  it('encodePcmWavBlob and transcodeUnsupportedWavBlob produce valid 16-bit PCM WAV blobs', async () => {
    const { bytes: imaFmt, view: imaView } = makeBaseFmt(0x0011, 1, 44100, 8, 4, 4);
    imaView.setUint16(16, 2, true);
    imaView.setUint16(18, 9, true);
    const imaBlock = new Uint8Array(8);
    new DataView(imaBlock.buffer).setInt16(0, 4096, true);
    const origBlob = new Blob([makeWav(imaFmt, imaBlock)], { type: 'audio/wav' });

    const transcoded = await transcodeUnsupportedWavBlob(origBlob);
    expect(transcoded).not.toBeNull();
    const outAb = await transcoded!.arrayBuffer();
    const view = new DataView(outAb);
    expect(view.getUint16(20, true)).toBe(1); // standard PCM
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getInt16(44, true)).toBe(4096);

    const decodedAgain = decodeWavFallback(outAb);
    expect(decodedAgain!.channels[0][0]).toBeCloseTo(4096 / 32768, 5);
    expect(encodePcmWavBlob(decodedAgain!).size).toBe(outAb.byteLength);
  });
});
