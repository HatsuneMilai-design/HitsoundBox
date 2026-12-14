/**
 * audioProbe.test.ts — 上传可解码校验的防回归测试。
 *
 * 对应真实事故：官方库曾混入 6 个 44 字节空 data 块的 WAV 壳和
 * 2 个 data 块里装 OggS 流的假 WAV，全部无法播放。
 * audioFileProblem 必须能拦下这两类文件，且不误伤正常文件。
 */
import { describe, expect, it } from 'vitest';
import {
  audioFileProblem,
  probeAudioDuration,
  sniffAudioContainer,
} from '../cloud/src/audioProbe';

// ── helpers ──────────────────────────────────────────────────────────────────

/** 构造最小 PCM WAV：RIFF + fmt(PCM16 单声道 44.1k) + data。 */
function makeWav(dataBytes: number, fill?: (b: Uint8Array, off: number) => void): Uint8Array {
  const total = 44 + dataBytes;
  const b = new Uint8Array(total);
  const dv = new DataView(b.buffer);
  b.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  dv.setUint32(4, total - 8, true);
  b.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  b.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // mono
  dv.setUint32(24, 44100, true);
  dv.setUint32(28, 88200, true); // byteRate
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  b.set([0x64, 0x61, 0x74, 0x61], 36); // data
  dv.setUint32(40, dataBytes, true);
  fill?.(b, 44);
  return b;
}

const asciiBytes = (s: string) => [...s].map((c) => c.charCodeAt(0));

// ── sniffAudioContainer ──────────────────────────────────────────────────────

describe('sniffAudioContainer', () => {
  it('按魔数识别容器，与扩展名无关', () => {
    expect(sniffAudioContainer(makeWav(100))).toBe('wav');
    expect(sniffAudioContainer(new Uint8Array(asciiBytes('OggS').concat(Array(20).fill(0))))).toBe('ogg');
    expect(sniffAudioContainer(new Uint8Array(asciiBytes('ID3').concat(Array(20).fill(0))))).toBe('mp3');
    expect(sniffAudioContainer(new Uint8Array([0xff, 0xfb, 0x90, 0x00]))).toBe('mp3');
    expect(sniffAudioContainer(new Uint8Array([0x00, 0x11, 0x22, 0x33]))).toBeNull();
  });
});

// ── audioFileProblem：两类事故文件必须被拦截 ─────────────────────────────────

describe('audioFileProblem（事故文件回归）', () => {
  it('44 字节空 data 块的 WAV 壳 → 拦截', () => {
    const emptyShell = makeWav(0);
    expect(emptyShell.length).toBe(44);
    expect(probeAudioDuration('wav', emptyShell, 44)).toBeNull();
    expect(audioFileProblem('wav', emptyShell)).toMatch(/空的或损坏的 WAV/);
  });

  it('data 块里装 OggS 流的假 WAV → 拦截', () => {
    const fake = makeWav(200, (b, off) => b.set(asciiBytes('OggS'), off));
    // 时长探针本身会被骗过（非 null），可解码校验必须兜住
    expect(probeAudioDuration('wav', fake, fake.length)).not.toBeNull();
    expect(audioFileProblem('wav', fake)).toMatch(/封装了 Ogg 流/);
  });

  it('正常 PCM WAV → 放行，时长正确', () => {
    const good = makeWav(88200); // 1s @ 88200 B/s
    expect(audioFileProblem('wav', good)).toBeNull();
    expect(probeAudioDuration('wav', good, good.length)).toBeCloseTo(1, 5);
  });

  it('data 块以 PCM 样本开头（即使首字节巧合）不误伤', () => {
    const pcm = makeWav(1000, (b, off) => {
      b[off] = 0xff;
      b[off + 1] = 0xe3; // 16bit PCM 常见样本值，不是 MP3 帧
    });
    expect(audioFileProblem('wav', pcm)).toBeNull();
  });

  it('垃圾内容命名为 .wav → 拦截', () => {
    expect(audioFileProblem('wav', new Uint8Array(200))).toMatch(/空的或损坏的 WAV/);
  });

  it('有效 MP3 帧头 → 放行；垃圾 → 拦截', () => {
    const mp3 = new Uint8Array(2000);
    mp3.set([0xff, 0xfb, 0x90, 0x00], 0); // MPEG1 Layer III 128kbps
    expect(audioFileProblem('mp3', mp3)).toBeNull();
    expect(audioFileProblem('mp3', new Uint8Array(2000))).toMatch(/无法解析的 MP3/);
  });

  it('有效 Ogg（vorbis 头 + 尾页 granule）→ 放行；缺尾页 → 拦截', () => {
    const ogg = new Uint8Array(5000);
    ogg[0] = 1;
    ogg.set(asciiBytes('vorbis'), 1);
    new DataView(ogg.buffer).setUint32(12, 44100, true);
    // 末尾伪造一个 OggS 页，granule=44100 → 1s
    const tail = ogg.length - 28;
    ogg.set(asciiBytes('OggS'), tail);
    for (let i = 0; i < 8; i++) ogg[tail + 6 + i] = Math.floor(44100 / 2 ** (8 * i)) & 0xff;
    expect(audioFileProblem('ogg', ogg)).toBeNull();
    expect(probeAudioDuration('ogg', ogg, ogg.length)).toBeCloseTo(1, 5);

    const bad = new Uint8Array(5000);
    bad[0] = 1;
    bad.set(asciiBytes('vorbis'), 1);
    new DataView(bad.buffer).setUint32(12, 44100, true);
    expect(audioFileProblem('ogg', bad)).toMatch(/无法解析的 Ogg/);
  });

  it('非wav/ogg/mp3 扩展名不在此拦截（交给 guard 的 formats 规则）', () => {
    expect(audioFileProblem('flac', new Uint8Array(100))).toBeNull();
  });
});
