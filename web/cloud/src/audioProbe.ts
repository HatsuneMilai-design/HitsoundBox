/**
 * audioProbe.ts — 纯 JS 音频时长探针（Workers 兼容，替代 music-metadata）。
 *
 * 原实现用 music-metadata 的 parseFile（node:fs 依赖，无法进 Workers）。
 * 这里按格式手写最小解析：
 *   wav  —— RIFF 分块：fmt 块取 byteRate，data 块取字节数 → dataSize/byteRate
 *   mp3  —— 扫第一个帧同步头，按 MPEG 版本/层比特率表做 CBR 估算（size*8/bitrate）
 *   ogg  —— 尾部最后一个 OggS 页的 granule position ÷ 识别头采样率
 *          （vorbis `\x01vorbis` 与 opus `OpusHead` 的采样率都在头 12 字节后）
 * 解析失败一律返回 null（与原实现的 try/catch → null 语义一致，前端容忍 null）。
 *
 * 入参支持「头部 + 尾部」两段式（reindex 时对 R2 做 range 读，不必取整个对象）：
 * 非 ogg 只用 head；ogg 需要 tail。
 */

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) =>
  (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

function ascii(b: Uint8Array, o: number, len: number): string {
  let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(b[o + i]);
  return s;
}

/** wav：RIFF 分块遍历。 */
function probeWav(b: Uint8Array): number | null {
  if (b.length < 44 || ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 4) !== 'WAVE') return null;
  let byteRate = 0;
  let dataSize = 0;
  let off = 12;
  while (off + 8 <= b.length) {
    const id = ascii(b, off, 4);
    const sz = u32(b, off + 4);
    if (id === 'fmt ' && sz >= 16 && off + 8 + 16 <= b.length) {
      byteRate = u32(b, off + 8 + 8);
    }
    if (id === 'data') {
      dataSize = sz;
      // data 块可能延伸到 head 之外 —— 大小字段足够，无需真数据
      break;
    }
    off += 8 + sz + (sz & 1); // 块按偶数对齐
  }
  if (byteRate <= 0 || dataSize <= 0) return null;
  return dataSize / byteRate;
}

// MPEG 比特率表（kbps）：[version 1/2/2.5][layer I/II/III]
const MP3_BR_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];

/** wav data 块内容的绝对偏移（无 data 块返回 null）。 */
function wavDataOffset(b: Uint8Array): number | null {
  if (b.length < 44 || ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 4) !== 'WAVE') return null;
  let off = 12;
  while (off + 8 <= b.length) {
    const id = ascii(b, off, 4);
    const sz = u32(b, off + 4);
    if (id === 'data') return off + 8;
    off += 8 + sz + (sz & 1);
  }
  return null;
}

/** 魔数嗅探真实容器格式（与扩展名无关）。 */
export function sniffAudioContainer(head: Uint8Array): 'wav' | 'ogg' | 'mp3' | null {
  if (head.length >= 12 && ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 4) === 'WAVE') {
    return 'wav';
  }
  if (head.length >= 4 && ascii(head, 0, 4) === 'OggS') return 'ogg';
  if (head.length >= 3 && ascii(head, 0, 3) === 'ID3') return 'mp3';
  if (head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0) return 'mp3';
  return null;
}

/**
 * 上传可解码校验：返回问题描述，null 表示可正常解码。
 * 覆盖两类真实事故文件：空 data 块的 44 字节 WAV 壳、data 块里装 OggS 流的假 WAV。
 */
export function audioFileProblem(format: string, data: Uint8Array): string | null {
  try {
    const f = format.toLowerCase();
    if (f === 'wav') {
      if (probeWav(data) === null) return '空的或损坏的 WAV 文件';
      const off = wavDataOffset(data);
      // 只查 OggS 魔数（真实事故形态）；PCM 样本碰巧撞 4 字节 ASCII 的概率可忽略。
      if (off != null && data.length >= off + 4 && ascii(data, off, 4) === 'OggS') {
        return 'WAV 外壳内封装了 Ogg 流（非 PCM 数据）';
      }
      return null;
    }
    if (f === 'mp3') return probeMp3(data, data.length) === null ? '无法解析的 MP3 文件' : null;
    if (f === 'ogg') return probeOgg(data, data) === null ? '无法解析的 Ogg 文件' : null;
    return null; // 其他扩展名由上传 guard 的 formats 规则拦截
  } catch {
    return '音频解析异常';
  }
}

/** mp3：找第一个有效帧头，按 CBR 估算。 */
function probeMp3(head: Uint8Array, totalSize: number): number | null {
  for (let i = 0; i + 4 <= head.length; i++) {
    if (head[i] !== 0xff || (head[i + 1] & 0xe0) !== 0xe0) continue;
    const ver = (head[i + 1] >> 3) & 0x3; // 3=MPEG1 2=MPEG2 0=MPEG2.5
    const layer = (head[i + 1] >> 1) & 0x3; // 1=Layer III
    if (ver === 1 || layer !== 1) continue; // 只处理 Layer III（hitsound 场景足够）
    const brIdx = (head[i + 2] >> 4) & 0xf;
    const kbps = ver === 3 ? MP3_BR_V1_L3[brIdx] : MP3_BR_V1_L3[brIdx] / (ver === 2 ? 2 : 4);
    if (!kbps) continue;
    return (totalSize * 8) / (kbps * 1000);
  }
  return null;
}

/** ogg：尾部最后一页的 granule ÷ 头部识别出的采样率。 */
function probeOgg(head: Uint8Array, tail: Uint8Array): number | null {
  let rate = 0, preSkip = 0;
  // 真实 Ogg 容器：27 字节页头 + segment table，首个 packet 从 27+n 开始。
  const packetStart = head.length >= 27 && ascii(head, 0, 4) === 'OggS' ? 27 + head[26] : 0;
  if (head.length >= packetStart + 16 && ascii(head, packetStart + 1, 6) === 'vorbis') {
    rate = u32(head, packetStart + 12);
  } else if (head.length >= packetStart + 19 && ascii(head, packetStart, 8) === 'OpusHead') {
    rate = 48000; // Opus granule 固定 48k 时基，不读 input sample rate
    preSkip = u16(head, packetStart + 10);
  } else if (head.length >= 16 && ascii(head, 1, 6) === 'vorbis') {
    // 兼容旧探针夹具的裸 Vorbis 包。
    rate = u32(head, 12);
  } else if (head.length >= 19 && ascii(head, 0, 8) === 'OpusHead') {
    rate = 48000;
    preSkip = u16(head, 10);
  }
  if (rate <= 0) return null;
  for (let i = tail.length - 27; i >= 0; i--) {
    if (ascii(tail, i, 4) !== 'OggS') continue;
    // granule position：页头偏移 6 起 8 字节 LE
    let granule = 0n;
    for (let b = 0; b < 8; b++) granule |= BigInt(tail[i + 6 + b]) << BigInt(b * 8);
    if (granule === 0n || granule === 0xffffffffffffffffn) continue;
    return Number(granule - BigInt(preSkip)) / rate;
  }
  return null;
}

/**
 * 探时长。head 尽量 ≥64KB；ogg 需同时给 tail（文件末尾 ≥64KB）。
 * totalSize 为文件总字节数（mp3 CBR 估算用）。
 */
export function probeAudioDuration(
  format: string,
  head: Uint8Array,
  totalSize: number,
  tail?: Uint8Array,
): number | null {
  try {
    const f = format.toLowerCase();
    if (f === 'wav') return probeWav(head);
    if (f === 'mp3') return probeMp3(head, totalSize);
    if (f === 'ogg') return probeOgg(head, tail ?? head);
    return null;
  } catch {
    return null;
  }
}
