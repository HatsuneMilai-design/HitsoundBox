import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  measureBrowserMp3Bias,
  normalizeMp3GaplessStart,
  parseMp3GaplessInfo,
  PROBE_MP3_BASE64,
  resetMp3GaplessProbeCacheForTest,
} from '@/editor/audio/mp3GaplessTrim';
import {
  TrackPlayer,
  type AudioBufferLike,
  type AudioContextLike,
  type BufferSourceLike,
  type GainNodeLike,
  type WaveShaperLike,
} from '@/editor/audio/trackPlayer';

function decodeBase64(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function cloneWithDelay(base: ArrayBuffer, delay: number, padding = 576): ArrayBuffer {
  const copy = new Uint8Array(base.slice(0));
  const info = parseMp3GaplessInfo(copy.buffer);
  if (!info || info.delayFieldOffset === null) throw new Error('Expected probe LAME delay field');
  copy[info.delayFieldOffset] = (delay >> 4) & 0xff;
  copy[info.delayFieldOffset + 1] = ((delay & 0x0f) << 4) | ((padding >> 8) & 0x0f);
  copy[info.delayFieldOffset + 2] = padding & 0xff;
  return copy.buffer;
}

function stripFirstFrame(base: ArrayBuffer): ArrayBuffer {
  const info = parseMp3GaplessInfo(base);
  if (!info) throw new Error('Expected valid MP3');
  return base.slice(info.firstFrameOffset + info.firstFrameLength);
}

function makeImpulseBuffer(length: number, peakIndex: number, sampleRate = 44100, channels = 2, amp = 0.86): AudioBufferLike {
  const data = Array.from({ length: channels }, () => {
    const ch = new Float32Array(length);
    if (peakIndex >= 0 && peakIndex < length) ch[peakIndex] = amp;
    return ch;
  });
  return {
    duration: length / sampleRate,
    sampleRate,
    numberOfChannels: channels,
    getChannelData: (c) => data[c],
  };
}

function findPeak(buf: AudioBufferLike): number {
  const ch = buf.getChannelData(0);
  let bestIdx = -1;
  let bestVal = 0;
  for (let i = 0; i < ch.length; i++) {
    const v = Math.abs(ch[i]);
    if (v > bestVal) {
      bestVal = v;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function makeMockContext(options: {
  sampleRate?: number;
  withXingPeak: number;
  zeroDelayPeak: number;
  noXingPeak: number;
  hasCreateBuffer?: boolean;
  probeAmp?: number;
  failProbe?: boolean;
  userPeakIndex?: number;
  userLength?: number;
}): { ctx: AudioContextLike; decodeSpy: ReturnType<typeof vi.fn>; createBufferSpy: ReturnType<typeof vi.fn> } {
  const sampleRate = options.sampleRate ?? 44100;
  const scale = sampleRate / 44100;
  const probeAmp = options.probeAmp ?? 0.86;
  const hasCreateBuffer = options.hasCreateBuffer ?? true;

  const decodeSpy = vi.fn(async (data: ArrayBuffer): Promise<AudioBufferLike> => {
    const info = parseMp3GaplessInfo(data);
    if (options.failProbe && info) {
      throw new Error('probe decode failed');
    }
    if (!info) {
      return makeImpulseBuffer(options.userLength ?? 8000, options.userPeakIndex ?? 2000, sampleRate);
    }
    if (!info.hasXingFrame) {
      return makeImpulseBuffer(
        Math.round(Math.max(6912, options.noXingPeak + 100) * scale),
        Math.round(options.noXingPeak * scale),
        sampleRate,
        1,
        probeAmp,
      );
    }
    const peak44k = info.encoderDelay === 0 ? options.zeroDelayPeak : options.withXingPeak;
    return makeImpulseBuffer(
      Math.round(Math.max(6912, peak44k + 100) * scale),
      Math.round(peak44k * scale),
      sampleRate,
      1,
      probeAmp,
    );
  });

  const createBufferSpy = vi.fn((channels: number, length: number, sr: number): AudioBufferLike => {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      duration: length / sr,
      sampleRate: sr,
      numberOfChannels: channels,
      getChannelData: (c) => data[c],
    };
  });

  const noopParam = { value: 1, setTargetAtTime: () => {} };
  const makeGain = (): GainNodeLike => ({ gain: { ...noopParam }, connect: () => {} });
  const makeSource = (): BufferSourceLike => ({
    buffer: null,
    playbackRate: { ...noopParam },
    connect: () => {},
    disconnect: () => {},
    start: () => {},
    stop: () => {},
    onended: null,
  });
  const makeShaper = (): WaveShaperLike => ({ curve: null, oversample: 'none', connect: () => {} });

  const ctx: AudioContextLike = {
    currentTime: 0,
    sampleRate,
    state: 'running',
    destination: {},
    resume: () => Promise.resolve(),
    createBufferSource: makeSource,
    createGain: makeGain,
    createWaveShaper: makeShaper,
    decodeAudioData: decodeSpy,
    ...(hasCreateBuffer ? { createBuffer: createBufferSpy } : {}),
  };

  return { ctx, decodeSpy, createBufferSpy };
}

describe('parseMp3GaplessInfo', () => {
  const probeBuf = decodeBase64(PROBE_MP3_BASE64);

  it('parses embedded probe MP3 Info/Lavc header accurately', () => {
    const info = parseMp3GaplessInfo(probeBuf);
    expect(info).not.toBeNull();
    expect(info!.sampleRate).toBe(44100);
    expect(info!.samplesPerFrame).toBe(1152);
    expect(info!.hasXingFrame).toBe(true);
    expect(info!.encoderDelay).toBe(576);
    expect(info!.encoderPadding).toBe(576);
    expect(info!.delayFieldOffset).toBe(207);
    expect(info!.firstFrameOffset).toBe(45);
    expect(info!.firstFrameLength).toBe(417);
    expect(info!.firstFrameOffset + info!.firstFrameLength).toBe(462);
  });

  it('skips stacked ID3v2 headers before parsing frame', () => {
    const base = new Uint8Array(probeBuf);
    // Prepend a tiny 10-byte empty ID3v2.3 header (size=0).
    const combined = new Uint8Array(10 + base.length);
    combined.set([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 0);
    combined.set(base, 10);
    const info = parseMp3GaplessInfo(combined.buffer);
    expect(info).not.toBeNull();
    expect(info!.firstFrameOffset).toBe(55);
    expect(info!.hasXingFrame).toBe(true);
    expect(info!.encoderDelay).toBe(576);
  });

  it('detects stripped non-Xing MP3 with hasXingFrame=false', () => {
    const info = parseMp3GaplessInfo(stripFirstFrame(probeBuf));
    expect(info).not.toBeNull();
    expect(info!.hasXingFrame).toBe(false);
    expect(info!.encoderDelay).toBe(0);
    expect(info!.delayFieldOffset).toBeNull();
  });

  it('returns null for WAV, RF64, BW64, OGG, FLAC, and dummy buffers', () => {
    const toBuf = (s: string) => new TextEncoder().encode(s).buffer;
    expect(parseMp3GaplessInfo(toBuf('RIFF\x24\x00\x00\x00WAVEfmt '))).toBeNull();
    expect(parseMp3GaplessInfo(toBuf('RF64\xff\xff\xff\xffWAVEds64'))).toBeNull();
    expect(parseMp3GaplessInfo(toBuf('BW64\xff\xff\xff\xffWAVEds64'))).toBeNull();
    expect(parseMp3GaplessInfo(toBuf('OggS\x00\x02\x00\x00\x00\x00\x00\x00'))).toBeNull();
    expect(parseMp3GaplessInfo(toBuf('fLaC\x00\x00\x00\x22\x10\x00\x10\x00'))).toBeNull();
    expect(parseMp3GaplessInfo(new ArrayBuffer(2))).toBeNull();
    expect(parseMp3GaplessInfo(new Uint8Array(128).buffer)).toBeNull();

    // Unconfirmed single MP3 frame embedded in trailing junk must be rejected.
    const singleFrameWithJunk = new Uint8Array(512);
    singleFrameWithJunk.set(new Uint8Array(probeBuf).subarray(45, 462), 0);
    expect(parseMp3GaplessInfo(singleFrameWithJunk.buffer)).toBeNull();
  });

  it('ignores non-LAME/non-Lavc encoder tag or zeroed LAME header inside Info frame', () => {
    const noLame = new Uint8Array(probeBuf.slice(0));
    noLame.fill(0, 186, 222);
    const infoNoLame = parseMp3GaplessInfo(noLame.buffer);
    expect(infoNoLame).not.toBeNull();
    expect(infoNoLame!.hasXingFrame).toBe(true);
    expect(infoNoLame!.delayFieldOffset).toBeNull();
    expect(infoNoLame!.encoderDelay).toBe(0);

    const bogusEnc = new Uint8Array(probeBuf.slice(0));
    const tag = new TextEncoder().encode('FooBar1.0');
    bogusEnc.set(tag, 186);
    const infoBogus = parseMp3GaplessInfo(bogusEnc.buffer);
    expect(infoBogus).not.toBeNull();
    expect(infoBogus!.delayFieldOffset).toBeNull();
    expect(infoBogus!.encoderDelay).toBe(0);
  });

  it('parses Xing/Info/LAME frame when CRC16 protection bit is set (b1 & 0x01 === 0, +2 byte offset)', () => {
    const base = new Uint8Array(probeBuf);
    const orig = parseMp3GaplessInfo(probeBuf)!;
    // Frame 1 starts at 45, length 417. Clear protection bit (0xfb -> 0xfa) and shift side info + Xing/Info/LAME right by 2 bytes.
    const crcBuf = new Uint8Array(base.length);
    crcBuf.set(base);
    const frameStart = orig.firstFrameOffset;
    const frameEnd = frameStart + orig.firstFrameLength;
    crcBuf[frameStart + 1] = crcBuf[frameStart + 1] & ~0x01;
    // Zero the 2-byte CRC16 slot and shift payload within frame right by 2 bytes (trailing bytes in Info frame are zero padding).
    crcBuf.set(base.subarray(frameStart + 4, frameEnd - 2), frameStart + 6);
    crcBuf[frameStart + 4] = 0xab;
    crcBuf[frameStart + 5] = 0xcd;

    const info = parseMp3GaplessInfo(crcBuf.buffer);
    expect(info).not.toBeNull();
    expect(info!.hasXingFrame).toBe(true);
    expect(info!.encoderDelay).toBe(576);
    expect(info!.encoderPadding).toBe(576);
    expect(info!.delayFieldOffset).toBe(orig.delayFieldOffset! + 2);
  });
});

describe('normalizeMp3GaplessStart browser matrix', () => {
  const probeBuf = decodeBase64(PROBE_MP3_BASE64);
  const nonXingBuf = stripFirstFrame(probeBuf);

  beforeEach(() => {
    resetMp3GaplessProbeCacheForTest();
  });

  it('Chromium/WebView2 baseline (2000, 2576, 3105) returns original buffer untouched', async () => {
    const { ctx, createBufferSpy } = makeMockContext({
      withXingPeak: 2000,
      zeroDelayPeak: 2576,
      noXingPeak: 3105,
    });
    const xingInput = makeImpulseBuffer(8000, 2000);
    const outXing = await normalizeMp3GaplessStart(ctx, probeBuf, xingInput);
    expect(outXing).toBe(xingInput);

    const rawInput = makeImpulseBuffer(8000, 3105);
    const outRaw = await normalizeMp3GaplessStart(ctx, nonXingBuf, rawInput);
    expect(outRaw).toBe(rawInput);
    expect(createBufferSpy).not.toHaveBeenCalled();
  });

  it('Firefox ignoring LAME encoder_delay only (2576, 2576, 3105) trims 576 on Xing, 0 on non-Xing', async () => {
    const { ctx } = makeMockContext({
      withXingPeak: 2576,
      zeroDelayPeak: 2576,
      noXingPeak: 3105,
    });
    const xingInput = makeImpulseBuffer(8000, 2576);
    const outXing = await normalizeMp3GaplessStart(ctx, probeBuf, xingInput);
    expect(outXing).not.toBe(xingInput);
    expect(outXing.getChannelData(0).length).toBe(8000 - 576);
    expect(findPeak(outXing)).toBe(2000);

    const rawInput = makeImpulseBuffer(8000, 3105);
    const outRaw = await normalizeMp3GaplessStart(ctx, nonXingBuf, rawInput);
    expect(outRaw).toBe(rawInput);
  });

  it('Firefox ignoring LAME delay + 529 priming (3105, 3105, 3105) trims 1105 and scales with encoderDelay & sampleRate', async () => {
    const { ctx } = makeMockContext({
      withXingPeak: 3105,
      zeroDelayPeak: 3105,
      noXingPeak: 3105,
    });
    // delay=576 @ 44.1kHz -> trim 1105
    const xing576 = makeImpulseBuffer(8000, 3105);
    const out576 = await normalizeMp3GaplessStart(ctx, probeBuf, xing576);
    expect(out576.getChannelData(0).length).toBe(8000 - 1105);
    expect(findPeak(out576)).toBe(2000);

    // custom delay=1152 @ 44.1kHz -> trim 1152 + 529 = 1681
    const delay1152Mp3 = cloneWithDelay(probeBuf, 1152);
    const xing1152 = makeImpulseBuffer(10000, 3681);
    const out1152 = await normalizeMp3GaplessStart(ctx, delay1152Mp3, xing1152);
    expect(out1152.getChannelData(0).length).toBe(10000 - 1681);
    expect(findPeak(out1152)).toBe(2000);

    // non-Xing stays at Chromium baseline (0 extra trim)
    const rawInput = makeImpulseBuffer(8000, 3105);
    const outRaw = await normalizeMp3GaplessStart(ctx, nonXingBuf, rawInput);
    expect(outRaw).toBe(rawInput);

    // 48kHz resampled buffer scales trim proportionally
    resetMp3GaplessProbeCacheForTest();
    const { ctx: ctx48 } = makeMockContext({
      sampleRate: 48000,
      withXingPeak: 3105,
      zeroDelayPeak: 3105,
      noXingPeak: 3105,
    });
    const expectedTrim48 = Math.round(1105 * (48000 / 44100));
    const buf48 = makeImpulseBuffer(12000, 4000, 48000);
    const out48 = await normalizeMp3GaplessStart(ctx48, probeBuf, buf48);
    expect(out48.getChannelData(0).length).toBe(12000 - expectedTrim48);
    expect(findPeak(out48)).toBe(4000 - expectedTrim48);
  });

  it('Browser decoding Xing frame as 1152 silence (4257, 4257, 3105) trims 2257 on Xing, 0 on non-Xing', async () => {
    const { ctx } = makeMockContext({
      withXingPeak: 4257,
      zeroDelayPeak: 4257,
      noXingPeak: 3105,
    });
    const xingInput = makeImpulseBuffer(10000, 4257);
    const outXing = await normalizeMp3GaplessStart(ctx, probeBuf, xingInput);
    expect(outXing.getChannelData(0).length).toBe(10000 - 2257);
    expect(findPeak(outXing)).toBe(2000);

    const rawInput = makeImpulseBuffer(10000, 3105);
    const outRaw = await normalizeMp3GaplessStart(ctx, nonXingBuf, rawInput);
    expect(outRaw).toBe(rawInput);
  });

  it('Safety guards: missing createBuffer, probe error, weak peak, 80ms cap, short buffer, cache reuse', async () => {
    // Missing createBuffer
    const noCreate = makeMockContext({
      withXingPeak: 3105,
      zeroDelayPeak: 3105,
      noXingPeak: 3105,
      hasCreateBuffer: false,
    });
    const orig1 = makeImpulseBuffer(8000, 3105);
    expect(await normalizeMp3GaplessStart(noCreate.ctx, probeBuf, orig1)).toBe(orig1);
    expect(noCreate.decodeSpy).not.toHaveBeenCalled();

    // Probe failure falls back to neutral bias (no trim)
    resetMp3GaplessProbeCacheForTest();
    const failProbe = makeMockContext({
      withXingPeak: 3105,
      zeroDelayPeak: 3105,
      noXingPeak: 3105,
      failProbe: true,
    });
    const orig2 = makeImpulseBuffer(8000, 3105);
    expect(await normalizeMp3GaplessStart(failProbe.ctx, probeBuf, orig2)).toBe(orig2);

    // Weak probe peak (< 0.1) falls back to neutral bias
    resetMp3GaplessProbeCacheForTest();
    const weakProbe = makeMockContext({
      withXingPeak: 3105,
      zeroDelayPeak: 3105,
      noXingPeak: 3105,
      probeAmp: 0.05,
    });
    expect(await normalizeMp3GaplessStart(weakProbe.ctx, probeBuf, orig2)).toBe(orig2);

    // 80ms cap
    resetMp3GaplessProbeCacheForTest();
    const hugeDelay = makeMockContext({
      withXingPeak: 9000,
      zeroDelayPeak: 9000,
      noXingPeak: 9000,
    });
    const bigBuf = makeImpulseBuffer(12000, 9000, 44100);
    const capped = await normalizeMp3GaplessStart(hugeDelay.ctx, probeBuf, bigBuf);
    expect(capped.getChannelData(0).length).toBe(12000 - Math.round(0.08 * 44100));

    // Short buffer never shrinks below 1 sample
    const tinyBuf = makeImpulseBuffer(100, 50, 44100);
    const trimmedTiny = await normalizeMp3GaplessStart(hugeDelay.ctx, probeBuf, tinyBuf);
    expect(trimmedTiny.getChannelData(0).length).toBe(1);

    // Cache reuse per sampleRate (probe runs once -> 3 decodes total across multiple calls)
    resetMp3GaplessProbeCacheForTest();
    const cached = makeMockContext({
      sampleRate: 44100,
      withXingPeak: 3105,
      zeroDelayPeak: 3105,
      noXingPeak: 3105,
    });
    await measureBrowserMp3Bias(cached.ctx);
    await measureBrowserMp3Bias(cached.ctx);
    await normalizeMp3GaplessStart(cached.ctx, probeBuf, makeImpulseBuffer(8000, 3105));
    expect(cached.decodeSpy).toHaveBeenCalledTimes(3);
  });
});

describe('TrackPlayer MP3 gapless integration', () => {
  const probeBuf = decodeBase64(PROBE_MP3_BASE64);

  beforeEach(() => {
    resetMp3GaplessProbeCacheForTest();
  });

  it('does not trim Info-only MP3 without valid LAME/Lavc tag even on Firefox-like context', async () => {
    const { ctx } = makeMockContext({
      withXingPeak: 3105,
      zeroDelayPeak: 3105,
      noXingPeak: 3105,
    });
    const noLame = new Uint8Array(probeBuf.slice(0));
    noLame.fill(0, 186, 222);
    const buf = makeImpulseBuffer(8000, 3105);
    expect(await normalizeMp3GaplessStart(ctx, noLame.buffer, buf)).toBe(buf);
  });

  it('trims silent Xing/Info frame on non-LAME Xing MP3 when browser decodes Xing frame as silence', async () => {
    const { ctx } = makeMockContext({
      withXingPeak: 4257,
      zeroDelayPeak: 4257,
      noXingPeak: 3105,
    });
    const noLame = new Uint8Array(probeBuf.slice(0));
    noLame.fill(0, 186, 222);
    const buf = makeImpulseBuffer(10000, 4257);
    const out = await normalizeMp3GaplessStart(ctx, noLame.buffer, buf);
    expect(out.getChannelData(0).length).toBe(10000 - 1152);
    expect(findPeak(out)).toBe(4257 - 1152);
  });

  it('does not poison cache after probe failure and isolates cache per AudioContext', async () => {
    const failCtx = makeMockContext({
      sampleRate: 44100,
      withXingPeak: 3105,
      zeroDelayPeak: 3105,
      noXingPeak: 3105,
      failProbe: true,
    });
    const orig = makeImpulseBuffer(8000, 3105);
    expect(await normalizeMp3GaplessStart(failCtx.ctx, probeBuf, orig)).toBe(orig);

    const healthyFirefox = makeMockContext({
      sampleRate: 44100,
      withXingPeak: 3105,
      zeroDelayPeak: 3105,
      noXingPeak: 3105,
    });
    const trimmed = await normalizeMp3GaplessStart(healthyFirefox.ctx, probeBuf, makeImpulseBuffer(8000, 3105));
    expect(trimmed.getChannelData(0).length).toBe(8000 - 1105);
    expect(healthyFirefox.decodeSpy).toHaveBeenCalledTimes(3);

    // Different context with Chromium behavior must not reuse Firefox cache.
    const healthyChrome = makeMockContext({
      sampleRate: 44100,
      withXingPeak: 2000,
      zeroDelayPeak: 2576,
      noXingPeak: 3105,
    });
    const untouched = await normalizeMp3GaplessStart(healthyChrome.ctx, probeBuf, orig);
    expect(untouched).toBe(orig);
    expect(healthyChrome.decodeSpy).toHaveBeenCalledTimes(3);
  });

  it('handles Xing silence frame on MPEG-2 (576 samples/frame) and 8kHz low sample rate', async () => {
    // Minimal synthetic MPEG-2 Layer III Info/Lavc frame check via pre-parsed info
    const mpeg2Info = {
      sampleRate: 24000,
      samplesPerFrame: 576,
      firstFrameOffset: 0,
      firstFrameLength: 192,
      hasXingFrame: true,
      encoderDelay: 576,
      encoderPadding: 576,
      delayFieldOffset: 100,
    };
    const { ctx: silenceCtx } = makeMockContext({
      sampleRate: 24000,
      withXingPeak: 4257,
      zeroDelayPeak: 4257,
      noXingPeak: 3105,
    });
    // Expected trim: 576 (delay) + 529 (priming) + 576 (1 MPEG-2 Xing silence frame) = 1681
    const buf24 = makeImpulseBuffer(9000, 3681, 24000);
    const out24 = await normalizeMp3GaplessStart(silenceCtx, mpeg2Info, buf24);
    expect(out24.getChannelData(0).length).toBe(9000 - 1681);

    // 8kHz MPEG-2.5 with delay=576 -> 1105 samples (138ms > 80ms) must NOT be prematurely capped at 640
    const mpeg25Info = {
      sampleRate: 8000,
      samplesPerFrame: 576,
      firstFrameOffset: 0,
      firstFrameLength: 288,
      hasXingFrame: true,
      encoderDelay: 576,
      encoderPadding: 576,
      delayFieldOffset: 100,
    };
    const { ctx: lowRateCtx } = makeMockContext({
      sampleRate: 8000,
      withXingPeak: 3105,
      zeroDelayPeak: 3105,
      noXingPeak: 3105,
    });
    const buf8 = makeImpulseBuffer(9000, 3105, 8000);
    const out8 = await normalizeMp3GaplessStart(lowRateCtx, mpeg25Info, buf8);
    // Mock resamples the 44.1kHz probe peak to integer 8kHz samples (563 * 44100/8000 = 3103.54),
    // so trimmed count is 1104 (within 1 sample of 1105, far above the old 640 cap).
    const trimmed8 = 9000 - out8.getChannelData(0).length;
    expect(Math.abs(trimmed8 - 1105)).toBeLessThanOrEqual(1);
  });

  it('normalizes MP3 buffer in both load() and prepareAudio() even if caller transfers raw ArrayBuffer', async () => {
    const { ctx } = makeMockContext({
      withXingPeak: 3105,
      zeroDelayPeak: 3105,
      noXingPeak: 3105,
    });
    const player = new TrackPlayer({ context: ctx });

    const data1 = probeBuf.slice(0);
    const p1 = player.prepareAudio(data1);
    structuredClone(data1, { transfer: [data1] });
    const prepared = await p1;
    expect(prepared.getChannelData(0).length).toBe(6912 - 1105);
    expect(findPeak(prepared)).toBe(2000);

    const data2 = probeBuf.slice(0);
    const p2 = player.load(data2);
    structuredClone(data2, { transfer: [data2] });
    await p2;
    expect(player.playerState).toBe('ready');
    expect(player.audioBuffer?.getChannelData(0).length).toBe(6912 - 1105);
    expect(findPeak(player.audioBuffer!)).toBe(2000);

    player.dispose();
  });
});
