// Cross-browser MP3 gapless start-trim calibration.
// Chromium/WebView2 (FFmpeg) honors Xing/Info LAME encoder_delay + 529-sample decoder priming,
// matching ppy's osu! (BASS). Firefox/Gecko (e.g. Zen Browser on Windows) and some other engines
// do not always apply Xing/LAME start trimming in AudioContext.decodeAudioData(), leaving ~13–26ms
// of leading silence at sample 0 that shifts waveform, playback, and Timing Analyzer right.
//
// We embed a tiny verified 44.1kHz mono MP3 probe (impulse at exact sample 2000, Info/Lavc tag
// with encoderDelay=576, encoderPadding=576) and lazily decode 3 variants once per sampleRate:
//   1. probeWithXing  — original probe (Chromium/FFmpeg peak = 2000)
//   2. probeZeroDelay — delay/padding bytes zeroed (Chromium/FFmpeg peak = 2576)
//   3. probeNoXing    — first Info frame stripped (Chromium/FFmpeg peak = 3105)
// Against Chromium/FFmpeg's exact empirical baseline, Chromium yields 0 trim (guaranteed no-op)
// while engines that skip encoderDelay and/or decoder priming get trimmed cleanly to match.

import type { AudioDecodeBufferLike, AudioDecodeContextLike } from '../../lib/audio/wavFallback';

/** Verified 2969-byte probe MP3 (44.1kHz mono 128kbps, ID3v2 ends at 45, Info/Lavc63.24, delay=576). */
export const PROBE_MP3_BASE64 =
  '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qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqTEFNRTQuMKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq//uSxDkDwAABpAAAACAAADSAAAAEqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqkxBTUU0LjCqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqv/7ksQ5A8AAAaQAAAAgAAA0gAAABKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqo=';

const PROBE_SAMPLE_RATE = 44100;
const PROBE_SAMPLES_PER_FRAME = 1152;
const PROBE_IMPULSE_SAMPLE = 2000;
const PROBE_ENCODER_DELAY = 576;
const MP3_DECODER_PRIMING = 529;
const MAX_FRAME_SCAN_BYTES = 4096;
const MAX_ENCODER_DELAY_SAMPLES = 4096;
const TRIM_DEADZONE_SAMPLES = 64;
const MAX_TRIM_SECONDS = 0.08;
const MIN_PROBE_PEAK = 0.1;
const KNOWN_GAPLESS_ENCODER_PREFIXES: readonly string[] = ['LAME', 'Lavc', 'Lavf', 'Gogo'];

// MPEG Layer III bitrate tables (kbps). Index 0 = free, 15 = invalid.
const BITRATES_MPEG1_L3: readonly number[] = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
];
const BITRATES_MPEG2_L3: readonly number[] = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
];

// MPEG sample rate tables (Hz). Index 3 = reserved.
const SAMPLE_RATES_MPEG1: readonly number[] = [44100, 48000, 32000];
const SAMPLE_RATES_MPEG2: readonly number[] = [22050, 24000, 16000];
const SAMPLE_RATES_MPEG25: readonly number[] = [11025, 12000, 8000];

export interface Mp3GaplessInfo {
  sampleRate: number;
  samplesPerFrame: number;
  firstFrameOffset: number;
  firstFrameLength: number;
  hasXingFrame: boolean;
  encoderDelay: number;
  encoderPadding: number;
  delayFieldOffset: number | null;
}

export interface BrowserMp3Bias {
  /** Fraction (0..1) of Xing/Info LAME encoder_delay the browser trims automatically. */
  tagHonoredRatio: number;
  /** Extra leading priming samples left on a LAME-tagged Xing/Info MP3 beyond encoderDelay (e.g. 529). */
  xingPrimingBias: number;
  /** Number of silent Xing/Info frames emitted as audio by the decoder (scaled by target samplesPerFrame). */
  xingSilenceFrames: number;
  /** Extra leading samples left on a bare non-Xing (or untagged) MP3 relative to Chromium/FFmpeg baseline. */
  rawMp3Bias: number;
}

const NEUTRAL_BIAS: BrowserMp3Bias = {
  tagHonoredRatio: 1,
  xingPrimingBias: 0,
  xingSilenceFrames: 0,
  rawMp3Bias: 0,
};

let biasCache = new WeakMap<AudioDecodeContextLike, Map<number, Promise<BrowserMp3Bias>>>();

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i]);
  return out;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] << 24) |
    (bytes[offset + 1] << 16) |
    (bytes[offset + 2] << 8) |
    bytes[offset + 3]
  ) >>> 0;
}

function isKnownGaplessEncoder(bytes: Uint8Array, offset: number, length: number): boolean {
  let visible = 0;
  for (let i = 0; i < length; i++) {
    const b = bytes[offset + i];
    if (b === 0) break;
    if (b < 0x20 || b > 0x7e) return false;
    visible++;
  }
  if (visible < 4) return false;
  const prefix = readAscii(bytes, offset, 4);
  return KNOWN_GAPLESS_ENCODER_PREFIXES.includes(prefix);
}

function skipId3v2Headers(bytes: Uint8Array): number {
  let offset = 0;
  while (offset + 10 <= bytes.length) {
    if (bytes[offset] !== 0x49 || bytes[offset + 1] !== 0x44 || bytes[offset + 2] !== 0x33) break;
    const flags = bytes[offset + 5];
    const b0 = bytes[offset + 6];
    const b1 = bytes[offset + 7];
    const b2 = bytes[offset + 8];
    const b3 = bytes[offset + 9];
    if ((b0 | b1 | b2 | b3) & 0x80) break;
    const size = (b0 << 21) | (b1 << 14) | (b2 << 7) | b3;
    const footer = (flags & 0x10) !== 0 ? 10 : 0;
    const next = offset + 10 + size + footer;
    if (next <= offset || next > bytes.length) return -1;
    offset = next;
  }
  return offset;
}

function parseMpegLayer3Frame(
  bytes: Uint8Array,
  offset: number,
): {
  sampleRate: number;
  samplesPerFrame: number;
  frameLength: number;
  crcBytes: number;
  sideInfoBytes: number;
} | null {
  if (offset + 4 > bytes.length) return null;
  if (bytes[offset] !== 0xff || (bytes[offset + 1] & 0xe0) !== 0xe0) return null;

  const b1 = bytes[offset + 1];
  const b2 = bytes[offset + 2];
  const b3 = bytes[offset + 3];

  const versionBits = (b1 >> 3) & 0x03; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5, 1 = reserved
  const layerBits = (b1 >> 1) & 0x03; // 1 = Layer III
  if (versionBits === 1 || layerBits !== 1) return null;
  const crcBytes = (b1 & 0x01) === 0 ? 2 : 0; // protection_bit=0 means 16-bit CRC follows 4-byte header

  const bitrateIdx = (b2 >> 4) & 0x0f;
  const sampleRateIdx = (b2 >> 2) & 0x03;
  const padding = (b2 >> 1) & 0x01;
  if (bitrateIdx === 0 || bitrateIdx === 15 || sampleRateIdx === 3) return null;

  const isMpeg1 = versionBits === 3;
  const sampleRate = isMpeg1
    ? SAMPLE_RATES_MPEG1[sampleRateIdx]
    : versionBits === 2
      ? SAMPLE_RATES_MPEG2[sampleRateIdx]
      : SAMPLE_RATES_MPEG25[sampleRateIdx];
  const bitrate = (isMpeg1 ? BITRATES_MPEG1_L3[bitrateIdx] : BITRATES_MPEG2_L3[bitrateIdx]) * 1000;
  if (!sampleRate || !bitrate) return null;

  const samplesPerFrame = isMpeg1 ? 1152 : 576;
  const frameLength = Math.floor(((samplesPerFrame / 8) * bitrate) / sampleRate) + padding;
  if (frameLength < 24) return null;

  const channelMode = (b3 >> 6) & 0x03; // 3 = mono
  const isMono = channelMode === 3;
  const sideInfoBytes = isMpeg1 ? (isMono ? 17 : 32) : (isMono ? 9 : 17);

  return { sampleRate, samplesPerFrame, frameLength, crcBytes, sideInfoBytes };
}

/**
 * Parses MPEG Layer III header + optional Xing/Info/LAME gapless metadata.
 * Returns `null` immediately for non-MP3 containers (WAV/OGG/FLAC/etc.).
 */
export function parseMp3GaplessInfo(data: ArrayBuffer): Mp3GaplessInfo | null {
  const bytes = new Uint8Array(data);
  if (bytes.length < 4) return null;

  // Fast reject known non-MP3 container signatures (including RF64/BW64 extended WAV).
  if (bytes.length >= 4) {
    const head4 = readAscii(bytes, 0, 4);
    if (
      head4 === 'RIFF' ||
      head4 === 'RF64' ||
      head4 === 'BW64' ||
      head4 === 'OggS' ||
      head4 === 'fLaC' ||
      head4 === 'FORM'
    ) {
      return null;
    }
  }

  const startOffset = skipId3v2Headers(bytes);
  if (startOffset < 0 || startOffset + 4 > bytes.length) return null;

  const scanLimit = Math.min(bytes.length - 4, startOffset + MAX_FRAME_SCAN_BYTES);
  let firstFrameOffset = -1;
  let frame: ReturnType<typeof parseMpegLayer3Frame> = null;

  for (let i = startOffset; i <= scanLimit; i++) {
    const parsed = parseMpegLayer3Frame(bytes, i);
    if (!parsed) continue;
    // Require frame-to-frame sync confirmation (or exact EOF) to avoid false matches in metadata/junk.
    const nextOffset = i + parsed.frameLength;
    if (
      nextOffset === bytes.length ||
      (nextOffset + 4 <= bytes.length && parseMpegLayer3Frame(bytes, nextOffset) !== null)
    ) {
      firstFrameOffset = i;
      frame = parsed;
      break;
    }
  }

  if (firstFrameOffset < 0 || !frame) return null;

  let hasXingFrame = false;
  let encoderDelay = 0;
  let encoderPadding = 0;
  let delayFieldOffset: number | null = null;

  const xingOffset = firstFrameOffset + 4 + frame.crcBytes + frame.sideInfoBytes;
  const frameEnd = Math.min(bytes.length, firstFrameOffset + frame.frameLength);
  if (xingOffset + 8 <= frameEnd) {
    const tag = readAscii(bytes, xingOffset, 4);
    if (tag === 'Xing' || tag === 'Info') {
      hasXingFrame = true;
      const flags = readUint32BE(bytes, xingOffset + 4);
      let cursor = xingOffset + 8;
      if (flags & 0x01) cursor += 4; // frames
      if (flags & 0x02) cursor += 4; // bytes
      if (flags & 0x04) cursor += 100; // TOC
      if (flags & 0x08) cursor += 4; // quality

      if (cursor + 24 <= frameEnd && isKnownGaplessEncoder(bytes, cursor, 9)) {
        const off = cursor + 21;
        const d0 = bytes[off];
        const d1 = bytes[off + 1];
        const d2 = bytes[off + 2];
        const delay = (d0 << 4) | (d1 >> 4);
        const padding = ((d1 & 0x0f) << 8) | d2;
        if (delay >= 0 && delay <= MAX_ENCODER_DELAY_SAMPLES) {
          encoderDelay = delay;
          encoderPadding = padding;
          delayFieldOffset = off;
        }
      }
    }
  }

  return {
    sampleRate: frame.sampleRate,
    samplesPerFrame: frame.samplesPerFrame,
    firstFrameOffset,
    firstFrameLength: frame.frameLength,
    hasXingFrame,
    encoderDelay,
    encoderPadding,
    delayFieldOffset,
  };
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function findImpulsePeak(buffer: AudioDecodeBufferLike): { index: number; peak: number } {
  const ch = buffer.getChannelData(0);
  let peak = 0;
  let index = -1;
  for (let i = 0; i < ch.length; i++) {
    const abs = Math.abs(ch[i]);
    if (abs > peak) {
      peak = abs;
      index = i;
    }
  }
  return { index, peak };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

async function runBiasProbe(
  ctx: AudioDecodeContextLike,
): Promise<{ bias: BrowserMp3Bias; ok: boolean }> {
  try {
    const baseBytes = decodeBase64ToBytes(PROBE_MP3_BASE64);
    const probeWithXing = toArrayBuffer(baseBytes);
    const info = parseMp3GaplessInfo(probeWithXing);
    if (!info || info.delayFieldOffset === null) return { bias: NEUTRAL_BIAS, ok: false };

    const zeroBytes = baseBytes.slice();
    zeroBytes[info.delayFieldOffset] = 0;
    zeroBytes[info.delayFieldOffset + 1] = 0;
    zeroBytes[info.delayFieldOffset + 2] = 0;
    const probeZeroDelay = toArrayBuffer(zeroBytes);

    const noXingStart = info.firstFrameOffset + info.firstFrameLength;
    const probeNoXing = toArrayBuffer(baseBytes.subarray(noXingStart));

    const [bufXing, bufZero, bufNoXing] = await Promise.all([
      ctx.decodeAudioData(probeWithXing),
      ctx.decodeAudioData(probeZeroDelay),
      ctx.decodeAudioData(probeNoXing),
    ]);

    const pXing = findImpulsePeak(bufXing);
    const pZero = findImpulsePeak(bufZero);
    const pNoXing = findImpulsePeak(bufNoXing);
    if (
      pXing.index < 0 || pXing.peak < MIN_PROBE_PEAK ||
      pZero.index < 0 || pZero.peak < MIN_PROBE_PEAK ||
      pNoXing.index < 0 || pNoXing.peak < MIN_PROBE_PEAK
    ) {
      return { bias: NEUTRAL_BIAS, ok: false };
    }

    const peakXing = pXing.index * (PROBE_SAMPLE_RATE / bufXing.sampleRate);
    const peakZero = pZero.index * (PROBE_SAMPLE_RATE / bufZero.sampleRate);
    const peakNoXing = pNoXing.index * (PROBE_SAMPLE_RATE / bufNoXing.sampleRate);

    const tagHonoredRatio = clamp01((peakZero - peakXing) / PROBE_ENCODER_DELAY);
    const rawBaseline = PROBE_IMPULSE_SAMPLE + PROBE_ENCODER_DELAY + MP3_DECODER_PRIMING;
    const xingExcessOverPriming = peakZero - rawBaseline;
    const xingSilenceFrames = xingExcessOverPriming > PROBE_SAMPLES_PER_FRAME / 2
      ? Math.round(xingExcessOverPriming / PROBE_SAMPLES_PER_FRAME)
      : 0;
    const xingPrimingBias = Math.max(
      0,
      peakZero - (PROBE_IMPULSE_SAMPLE + PROBE_ENCODER_DELAY) - xingSilenceFrames * PROBE_SAMPLES_PER_FRAME,
    );
    const rawMp3Bias = Math.max(0, peakNoXing - rawBaseline);

    return {
      bias: { tagHonoredRatio, xingPrimingBias, xingSilenceFrames, rawMp3Bias },
      ok: true,
    };
  } catch {
    return { bias: NEUTRAL_BIAS, ok: false };
  }
}

/**
 * Measures the current browser/WebView's MP3 gapless start-trim bias against Chromium/FFmpeg.
 * Results are cached per `(ctx, sampleRate ?? 44100)`. Failed probes are not permanently cached.
 */
export function measureBrowserMp3Bias(ctx: AudioDecodeContextLike): Promise<BrowserMp3Bias> {
  const key = ctx.sampleRate && Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0
    ? Math.round(ctx.sampleRate)
    : PROBE_SAMPLE_RATE;
  let perContext = biasCache.get(ctx);
  if (!perContext) {
    perContext = new Map();
    biasCache.set(ctx, perContext);
  }
  const cached = perContext.get(key);
  if (cached) return cached;
  const pending = runBiasProbe(ctx).then(({ bias, ok }) => {
    if (!ok && perContext!.get(key) === pending) {
      perContext!.delete(key);
    }
    return bias;
  });
  perContext.set(key, pending);
  return pending;
}

/** Clears the cached probe measurements (for unit tests). */
export function resetMp3GaplessProbeCacheForTest(): void {
  biasCache = new WeakMap();
}

/**
 * Trims excess leading encoder delay / priming samples from a decoded MP3 buffer so non-Chromium
 * engines (e.g. Firefox/Zen on Windows) align sample 0 with Chromium/WebView2 and osu! (BASS).
 * Accepts either the raw ArrayBuffer or a pre-parsed Mp3GaplessInfo (safe if raw buffer is transferred).
 * Returns the original `buffer` reference untouched when no trim is needed.
 */
export async function normalizeMp3GaplessStart<T extends AudioDecodeBufferLike>(
  ctx: AudioDecodeContextLike<T>,
  rawDataOrInfo: ArrayBuffer | Mp3GaplessInfo | null,
  buffer: T,
): Promise<T> {
  if (typeof ctx.createBuffer !== 'function' || buffer.numberOfChannels < 1 || !rawDataOrInfo) {
    return buffer;
  }
  const info = rawDataOrInfo instanceof ArrayBuffer ? parseMp3GaplessInfo(rawDataOrInfo) : rawDataOrInfo;
  if (!info || info.sampleRate <= 0 || buffer.sampleRate <= 0) {
    return buffer;
  }

  const bias = await measureBrowserMp3Bias(ctx);
  const xingSilenceSamples = info.hasXingFrame ? bias.xingSilenceFrames * info.samplesPerFrame : 0;
  const trimAtMp3Rate = info.hasXingFrame
    ? info.delayFieldOffset !== null
      ? info.encoderDelay * (1 - bias.tagHonoredRatio)
        + bias.xingPrimingBias
        + xingSilenceSamples
      : bias.rawMp3Bias + xingSilenceSamples
    : bias.rawMp3Bias;

  if (!Number.isFinite(trimAtMp3Rate) || trimAtMp3Rate <= TRIM_DEADZONE_SAMPLES) {
    return buffer;
  }

  const bufferLength = buffer.getChannelData(0).length;
  if (bufferLength <= 1) return buffer;

  const rateScale = buffer.sampleRate / info.sampleRate;
  const maxAllowed = Math.max(
    Math.round(MAX_TRIM_SECONDS * buffer.sampleRate),
    Math.round((info.encoderDelay + MP3_DECODER_PRIMING) * rateScale),
  );
  const maxTrim = Math.min(bufferLength - 1, maxAllowed);
  if (maxTrim <= 0) return buffer;

  const trimSamples = Math.min(maxTrim, Math.round(trimAtMp3Rate * rateScale));
  if (trimSamples <= 0) return buffer;

  const outLength = bufferLength - trimSamples;
  const trimmed = ctx.createBuffer(buffer.numberOfChannels, outLength, buffer.sampleRate);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    trimmed.getChannelData(c).set(buffer.getChannelData(c).subarray(trimSamples, bufferLength));
  }
  return trimmed;
}
