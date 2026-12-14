// Pure-TypeScript WAV fallback decoder & PCM encoder for audio formats rejected by Chromium/WebView2
// (e.g. 4-bit IMA-ADPCM 0x0011, MS-ADPCM 0x0002, WAVE_FORMAT_EXTENSIBLE 0xFFFE, and 44-byte silent WAVs).

export const MAX_FALLBACK_WAV_CHANNELS = 8;
export const MIN_FALLBACK_SAMPLE_RATE = 3000;
export const MAX_FALLBACK_SAMPLE_RATE = 768000;
export const MAX_FALLBACK_PCM_BYTES = 64 * 1024 * 1024;
export const SILENT_WAV_PLACEHOLDER_FRAMES = 128;

export interface DecodedWavPcm {
  sampleRate: number;
  channels: Float32Array<ArrayBuffer>[];
  length: number;
  isSilentPlaceholder: boolean;
}

export interface AudioDecodeBufferLike {
  readonly duration: number;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

export interface AudioDecodeContextLike<T extends AudioDecodeBufferLike = AudioDecodeBufferLike> {
  sampleRate?: number;
  decodeAudioData(data: ArrayBuffer): Promise<T>;
  createBuffer?(numberOfChannels: number, length: number, sampleRate: number): T;
}

export interface WavFallbackOptions {
  allowSilentEmpty?: boolean;
  defaultSampleRate?: number;
}

const IMA_INDEX_TABLE: readonly number[] = [
  -1, -1, -1, -1, 2, 4, 6, 8,
  -1, -1, -1, -1, 2, 4, 6, 8,
];

const IMA_STEP_TABLE: readonly number[] = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17,
  19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
  50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
  130, 143, 157, 173, 190, 209, 230, 253, 279, 307,
  337, 371, 408, 449, 494, 544, 598, 658, 724, 796,
  876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
  2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358,
  5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
  15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];

const MS_ADAPTATION_TABLE: readonly number[] = [
  230, 230, 230, 230, 307, 409, 512, 614,
  768, 614, 512, 409, 307, 230, 230, 230,
];

const MS_DEFAULT_COEFS: readonly [number, number][] = [
  [256, 0],
  [512, -256],
  [0, 0],
  [192, 64],
  [240, 0],
  [460, -208],
  [392, -232],
];

// KSDATAFORMAT_SUBTYPE_PCM/IEEE_FLOAT/ALAW/MULAW tail: -0000-0010-8000-00aa00389b71
const EXTENSIBLE_GUID_TAIL: readonly number[] = [
  0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
];

function ascii4(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

function clampSampleRate(sr: number | undefined): number | null {
  if (typeof sr !== 'number' || !Number.isFinite(sr)) return null;
  const rounded = Math.round(sr);
  return rounded >= MIN_FALLBACK_SAMPLE_RATE && rounded <= MAX_FALLBACK_SAMPLE_RATE ? rounded : null;
}

function clampInt16(v: number): number {
  if (v > 32767) return 32767;
  if (v < -32768) return -32768;
  return v;
}

function allocateChannels(channelCount: number, frameCount: number): Float32Array<ArrayBuffer>[] | null {
  if (channelCount < 1 || channelCount > MAX_FALLBACK_WAV_CHANNELS || frameCount <= 0) return null;
  const totalBytes = frameCount * channelCount * 4;
  if (!Number.isFinite(totalBytes) || totalBytes <= 0 || totalBytes > MAX_FALLBACK_PCM_BYTES) return null;
  return Array.from({ length: channelCount }, () => new Float32Array(frameCount));
}

function decodeMuLaw(u: number): number {
  const mu = ~u & 0xff;
  const sign = mu & 0x80;
  const exponent = (mu >> 4) & 0x07;
  const mantissa = mu & 0x0f;
  let sample = ((mantissa << 3) + 0x84) << exponent;
  sample -= 0x84;
  return (sign ? -sample : sample) / 32768;
}

function decodeALaw(a: number): number {
  const al = a ^ 0x55;
  const sign = al & 0x80;
  const exponent = (al >> 4) & 0x07;
  const mantissa = al & 0x0f;
  let sample = (mantissa << 4) + 8;
  if (exponent > 0) {
    sample += 0x100;
    if (exponent > 1) sample <<= exponent - 1;
  }
  return (sign ? sample : -sample) / 32768;
}

function resolveExtensibleFormat(bytes: Uint8Array, view: DataView, fmtDataOffset: number, fmtSize: number): number | null {
  if (fmtSize < 40) return null;
  const guidOffset = fmtDataOffset + 24;
  if (bytes[guidOffset + 2] !== 0 || bytes[guidOffset + 3] !== 0) return null;
  for (let i = 0; i < EXTENSIBLE_GUID_TAIL.length; i++) {
    if (bytes[guidOffset + 4 + i] !== EXTENSIBLE_GUID_TAIL[i]) return null;
  }
  return view.getUint16(guidOffset, true);
}

function decodeImaAdpcm(
  bytes: Uint8Array,
  view: DataView,
  dataOffset: number,
  dataBytes: number,
  channels: number,
  sampleRate: number,
  blockAlign: number,
  bitsPerSample: number,
  factSamples: number,
): DecodedWavPcm | null {
  const headerBytes = 4 * channels;
  if (bitsPerSample !== 4 || blockAlign < headerBytes || (blockAlign - headerBytes) % headerBytes !== 0) {
    return null;
  }
  const chunksPerBlock = (blockAlign - headerBytes) / headerBytes;
  const framesPerBlock = 1 + chunksPerBlock * 8;

  const fullBlocks = Math.floor(dataBytes / blockAlign);
  const remBytes = dataBytes % blockAlign;
  let remFrames = 0;
  if (remBytes >= headerBytes) {
    const remPayload = remBytes - headerBytes;
    const remFullChunks = Math.floor(remPayload / headerBytes);
    remFrames = 1 + remFullChunks * 8;
    if (channels === 1) {
      remFrames += (remPayload % headerBytes) * 2;
    }
  }
  const maxFrames = fullBlocks * framesPerBlock + remFrames;
  if (maxFrames <= 0) return null;

  const targetFrames = factSamples > 0 && factSamples < maxFrames ? factSamples : maxFrames;
  const out = allocateChannels(channels, targetFrames);
  if (!out) return null;

  const predictors = new Int32Array(channels);
  const stepIndices = new Int32Array(channels);
  const dataEnd = dataOffset + dataBytes;
  let pos = dataOffset;
  let frame = 0;

  while (pos + headerBytes <= dataEnd && frame < targetFrames) {
    const blockEnd = Math.min(dataEnd, pos + blockAlign);
    for (let c = 0; c < channels; c++) {
      const pOff = pos + c * 4;
      const pred = view.getInt16(pOff, true);
      let idx = bytes[pOff + 2];
      if (idx > 88) idx = 88;
      predictors[c] = pred;
      stepIndices[c] = idx;
      out[c][frame] = pred / 32768;
    }
    frame++;
    pos += headerBytes;

    while (frame < targetFrames && pos + headerBytes <= blockEnd) {
      for (let c = 0; c < channels; c++) {
        let pred = predictors[c];
        let idx = stepIndices[c];
        let step = IMA_STEP_TABLE[idx];
        const dst = out[c];
        for (let b = 0; b < 4; b++) {
          const byte = bytes[pos + c * 4 + b];
          for (let n = 0; n < 2; n++) {
            const samplePos = frame + b * 2 + n;
            if (samplePos >= targetFrames) break;
            const nibble = n === 0 ? (byte & 0x0f) : ((byte >> 4) & 0x0f);
            let diff = step >> 3;
            if (nibble & 4) diff += step;
            if (nibble & 2) diff += step >> 1;
            if (nibble & 1) diff += step >> 2;
            pred = clampInt16(nibble & 8 ? pred - diff : pred + diff);
            idx += IMA_INDEX_TABLE[nibble];
            if (idx < 0) idx = 0;
            else if (idx > 88) idx = 88;
            step = IMA_STEP_TABLE[idx];
            dst[samplePos] = pred / 32768;
          }
        }
        predictors[c] = pred;
        stepIndices[c] = idx;
      }
      frame = Math.min(targetFrames, frame + 8);
      pos += headerBytes;
    }

    // Handle trailing partial mono bytes if any (< 4 bytes left in last block)
    if (channels === 1 && frame < targetFrames && pos < blockEnd) {
      let pred = predictors[0];
      let idx = stepIndices[0];
      let step = IMA_STEP_TABLE[idx];
      const dst = out[0];
      while (pos < blockEnd && frame < targetFrames) {
        const byte = bytes[pos++];
        for (let n = 0; n < 2 && frame < targetFrames; n++) {
          const nibble = n === 0 ? (byte & 0x0f) : ((byte >> 4) & 0x0f);
          let diff = step >> 3;
          if (nibble & 4) diff += step;
          if (nibble & 2) diff += step >> 1;
          if (nibble & 1) diff += step >> 2;
          pred = clampInt16(nibble & 8 ? pred - diff : pred + diff);
          idx += IMA_INDEX_TABLE[nibble];
          if (idx < 0) idx = 0;
          else if (idx > 88) idx = 88;
          step = IMA_STEP_TABLE[idx];
          dst[frame++] = pred / 32768;
        }
      }
    }

    pos = blockEnd;
  }

  return {
    sampleRate,
    channels: out,
    length: frame,
    isSilentPlaceholder: false,
  };
}

function decodeMsAdpcm(
  bytes: Uint8Array,
  view: DataView,
  fmtDataOffset: number,
  fmtSize: number,
  dataOffset: number,
  dataBytes: number,
  channels: number,
  sampleRate: number,
  blockAlign: number,
  bitsPerSample: number,
  factSamples: number,
): DecodedWavPcm | null {
  const headerBytes = 7 * channels;
  if (bitsPerSample !== 4 || channels > 2 || fmtSize < 22 || blockAlign < headerBytes) {
    return null;
  }

  const samplesPerBlock = view.getUint16(fmtDataOffset + 18, true);
  const numCoef = view.getUint16(fmtDataOffset + 20, true);
  let coefs: [number, number][];
  if (numCoef >= 1 && numCoef <= 32 && fmtSize >= 22 + numCoef * 4) {
    coefs = [];
    for (let i = 0; i < numCoef; i++) {
      const off = fmtDataOffset + 22 + i * 4;
      coefs.push([view.getInt16(off, true), view.getInt16(off + 2, true)]);
    }
  } else {
    coefs = MS_DEFAULT_COEFS.map(([a, b]) => [a, b]);
  }

  const payloadFramesPerBlock = (blockAlign - headerBytes) * (channels === 1 ? 2 : 1);
  const capacityFramesPerBlock = 2 + payloadFramesPerBlock;
  const framesPerBlock = samplesPerBlock >= 2 ? Math.min(samplesPerBlock, capacityFramesPerBlock) : capacityFramesPerBlock;

  const fullBlocks = Math.floor(dataBytes / blockAlign);
  const remBytes = dataBytes % blockAlign;
  let remFrames = 0;
  if (remBytes >= headerBytes) {
    remFrames = Math.min(
      framesPerBlock,
      2 + (remBytes - headerBytes) * (channels === 1 ? 2 : 1),
    );
  }
  const maxFrames = fullBlocks * framesPerBlock + remFrames;
  if (maxFrames <= 0) return null;

  const targetFrames = factSamples > 0 && factSamples < maxFrames ? factSamples : maxFrames;
  const out = allocateChannels(channels, targetFrames);
  if (!out) return null;

  const predIdx = new Int32Array(channels);
  const delta = new Int32Array(channels);
  const sample1 = new Int32Array(channels);
  const sample2 = new Int32Array(channels);
  const dataEnd = dataOffset + dataBytes;
  let pos = dataOffset;
  let frame = 0;

  const stepSample = (c: number, nibble: number): number => {
    const signed = nibble >= 8 ? nibble - 16 : nibble;
    const [c1, c2] = coefs[predIdx[c]];
    const predicted = Math.trunc((sample1[c] * c1 + sample2[c] * c2) / 256);
    const next = clampInt16(predicted + signed * delta[c]);
    sample2[c] = sample1[c];
    sample1[c] = next;
    delta[c] = Math.max(16, Math.trunc((MS_ADAPTATION_TABLE[nibble] * delta[c]) / 256));
    return next / 32768;
  };

  while (pos + headerBytes <= dataEnd && frame < targetFrames) {
    const blockEnd = Math.min(dataEnd, pos + blockAlign);
    const blockStartFrame = frame;
    const blockLimitFrame = Math.min(targetFrames, blockStartFrame + framesPerBlock);

    for (let c = 0; c < channels; c++) {
      const idx = bytes[pos + c];
      predIdx[c] = idx < coefs.length ? idx : coefs.length - 1;
      delta[c] = view.getInt16(pos + channels + c * 2, true);
      sample1[c] = view.getInt16(pos + channels * 3 + c * 2, true);
      sample2[c] = view.getInt16(pos + channels * 5 + c * 2, true);
    }

    if (frame < blockLimitFrame) {
      for (let c = 0; c < channels; c++) out[c][frame] = sample2[c] / 32768;
      frame++;
    }
    if (frame < blockLimitFrame) {
      for (let c = 0; c < channels; c++) out[c][frame] = sample1[c] / 32768;
      frame++;
    }

    pos += headerBytes;
    if (channels === 1) {
      while (pos < blockEnd && frame < blockLimitFrame) {
        const byte = bytes[pos++];
        out[0][frame++] = stepSample(0, (byte >> 4) & 0x0f);
        if (frame < blockLimitFrame) {
          out[0][frame++] = stepSample(0, byte & 0x0f);
        }
      }
    } else {
      while (pos < blockEnd && frame < blockLimitFrame) {
        const byte = bytes[pos++];
        out[0][frame] = stepSample(0, (byte >> 4) & 0x0f);
        out[1][frame] = stepSample(1, byte & 0x0f);
        frame++;
      }
    }
    pos = blockEnd;
  }

  return {
    sampleRate,
    channels: out,
    length: frame,
    isSilentPlaceholder: false,
  };
}

function decodeLinearOrLogWav(
  bytes: Uint8Array,
  view: DataView,
  format: number,
  dataOffset: number,
  dataBytes: number,
  channels: number,
  sampleRate: number,
  blockAlign: number,
  bitsPerSample: number,
): DecodedWavPcm | null {
  let bytesPerSample: number;
  if (format === 1) {
    if (bitsPerSample !== 8 && bitsPerSample !== 16 && bitsPerSample !== 24 && bitsPerSample !== 32) return null;
    bytesPerSample = bitsPerSample / 8;
  } else if (format === 3) {
    if (bitsPerSample !== 32 && bitsPerSample !== 64) return null;
    bytesPerSample = bitsPerSample / 8;
  } else if (format === 6 || format === 7) {
    if (bitsPerSample !== 8) return null;
    bytesPerSample = 1;
  } else {
    return null;
  }

  const stride = blockAlign >= channels * bytesPerSample ? blockAlign : channels * bytesPerSample;
  if (stride <= 0) return null;
  const frames = Math.floor(dataBytes / stride);
  if (frames <= 0) return null;

  const out = allocateChannels(channels, frames);
  if (!out) return null;

  for (let f = 0; f < frames; f++) {
    const frameOffset = dataOffset + f * stride;
    for (let c = 0; c < channels; c++) {
      const off = frameOffset + c * bytesPerSample;
      let sample = 0;
      if (format === 1) {
        if (bitsPerSample === 8) {
          sample = (bytes[off] - 128) / 128;
        } else if (bitsPerSample === 16) {
          sample = view.getInt16(off, true) / 32768;
        } else if (bitsPerSample === 24) {
          let val = bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16);
          if (val & 0x800000) val |= ~0xffffff;
          sample = val / 8388608;
        } else {
          sample = view.getInt32(off, true) / 2147483648;
        }
      } else if (format === 3) {
        const raw = bitsPerSample === 32 ? view.getFloat32(off, true) : view.getFloat64(off, true);
        sample = Number.isFinite(raw) ? raw : 0;
      } else if (format === 6) {
        sample = decodeALaw(bytes[off]);
      } else {
        sample = decodeMuLaw(bytes[off]);
      }
      out[c][f] = sample;
    }
  }

  return {
    sampleRate,
    channels: out,
    length: frames,
    isSilentPlaceholder: false,
  };
}

/**
 * Pure-TS fallback decoder for WAV audio that native `AudioContext.decodeAudioData` rejects.
 * Returns `null` for non-WAV files or unsupported/corrupted containers.
 */
export function decodeWavFallback(data: ArrayBuffer, options?: WavFallbackOptions): DecodedWavPcm | null {
  if (data.byteLength < 12) return null;
  const bytes = new Uint8Array(data);
  if (ascii4(bytes, 0) !== 'RIFF' || ascii4(bytes, 8) !== 'WAVE') return null;

  const view = new DataView(data);
  let hasFmt = false;
  let fmtDataOffset = 0;
  let fmtSize = 0;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;
  let factSamples = 0;
  let hasData = false;
  let dataOffset = 0;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = ascii4(bytes, offset);
    const size = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;
    const clampedEnd = Math.min(bytes.length, bodyStart + size);
    const available = Math.max(0, clampedEnd - bodyStart);

    if (id === 'fmt ' && available >= 16) {
      hasFmt = true;
      fmtDataOffset = bodyStart;
      fmtSize = available;
      audioFormat = view.getUint16(bodyStart, true);
      channels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      blockAlign = view.getUint16(bodyStart + 12, true);
      bitsPerSample = view.getUint16(bodyStart + 14, true);
    } else if (id === 'fact' && available >= 4) {
      factSamples = view.getUint32(bodyStart, true);
    } else if (id === 'data' && !hasData) {
      hasData = true;
      dataOffset = bodyStart;
      dataSize = available;
    }

    const next = bodyStart + size + (size & 1);
    if (next <= offset || next > bytes.length) break;
    offset = next;
  }

  if (!hasFmt || !hasData) return null;
  if (channels < 1 || channels > MAX_FALLBACK_WAV_CHANNELS) return null;

  if (dataSize === 0) {
    if (!options?.allowSilentEmpty) return null;
    const sr = clampSampleRate(sampleRate) ?? clampSampleRate(options.defaultSampleRate) ?? 44100;
    const outChannels = Math.min(2, channels);
    return {
      sampleRate: sr,
      channels: Array.from({ length: outChannels }, () => new Float32Array(SILENT_WAV_PLACEHOLDER_FRAMES)),
      length: SILENT_WAV_PLACEHOLDER_FRAMES,
      isSilentPlaceholder: true,
    };
  }

  const validSampleRate = clampSampleRate(sampleRate);
  if (validSampleRate === null) return null;

  let effectiveFormat = audioFormat;
  if (audioFormat === 0xfffe) {
    const resolved = resolveExtensibleFormat(bytes, view, fmtDataOffset, fmtSize);
    if (resolved === null) return null;
    effectiveFormat = resolved;
  }

  if (effectiveFormat === 0x0011) {
    return decodeImaAdpcm(
      bytes,
      view,
      dataOffset,
      dataSize,
      channels,
      validSampleRate,
      blockAlign,
      bitsPerSample,
      factSamples,
    );
  }

  if (effectiveFormat === 0x0002) {
    return decodeMsAdpcm(
      bytes,
      view,
      fmtDataOffset,
      fmtSize,
      dataOffset,
      dataSize,
      channels,
      validSampleRate,
      blockAlign,
      bitsPerSample,
      factSamples,
    );
  }

  return decodeLinearOrLogWav(
    bytes,
    view,
    effectiveFormat,
    dataOffset,
    dataSize,
    channels,
    validSampleRate,
    blockAlign,
    bitsPerSample,
  );
}

/**
 * Decode audio via native `AudioContext.decodeAudioData`, falling back to `decodeWavFallback`
 * only if native decoding throws. Rethrows the native error when fallback cannot decode.
 */
export async function decodeAudioDataWithFallback<T extends AudioDecodeBufferLike>(
  ctx: AudioDecodeContextLike<T>,
  data: ArrayBuffer,
  options?: WavFallbackOptions,
): Promise<T> {
  try {
    return await ctx.decodeAudioData(data.slice(0));
  } catch (nativeError) {
    const decoded = decodeWavFallback(data, { defaultSampleRate: ctx.sampleRate, ...options });
    if (!decoded || typeof ctx.createBuffer !== 'function') {
      throw nativeError;
    }
    const buffer = ctx.createBuffer(decoded.channels.length, decoded.length, decoded.sampleRate);
    for (let c = 0; c < decoded.channels.length; c++) {
      buffer.getChannelData(c).set(decoded.channels[c]);
    }
    return buffer;
  }
}

/** Encode decoded Float32 PCM channels into a standard 16-bit PCM WAV Blob. */
export function encodePcmWavBlob(decoded: DecodedWavPcm): Blob {
  const channels = decoded.channels.length;
  const frames = decoded.length;
  const blockAlign = channels * 2;
  const dataSize = frames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 36 + dataSize, true);
  bytes.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  bytes.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt 
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, decoded.sampleRate, true);
  view.setUint32(28, decoded.sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  bytes.set([0x64, 0x61, 0x74, 0x61], 36); // data
  view.setUint32(40, dataSize, true);

  let out = 44;
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < channels; c++) {
      const sample = decoded.channels[c][f] ?? 0;
      const clamped = Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0;
      const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
      view.setInt16(out, clampInt16(int16), true);
      out += 2;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/** Transcode an unsupported WAV Blob (e.g. ADPCM or 44B silent WAV) to a playable 16-bit PCM WAV Blob. */
export async function transcodeUnsupportedWavBlob(
  blob: Blob,
  options?: WavFallbackOptions,
): Promise<Blob | null> {
  const ab = await blob.arrayBuffer();
  const decoded = decodeWavFallback(ab, { allowSilentEmpty: true, ...options });
  return decoded ? encodePcmWavBlob(decoded) : null;
}
