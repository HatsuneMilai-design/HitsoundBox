/**
 * Phase 9 浏览器实测 .osz 生成器（一次性脚本，可随时重跑再生）。
 * 产出 public/tmp-phase9/ 下两个 .osz（Vite dev 直接以 /tmp-phase9/ 伺服）：
 *  - phase9-single.osz：单难度 + 合成音频 + 背景 + 三个样本（官方唯一命中 /
 *    多候选待确认 / 零命中内嵌）+ 视频 + storyboard + skin.ini；
 *  - phase9-multi.osz：三难度（std×2 + taiko）测试多难度选择与 Mode≠0 不可选。
 * 用法：node scripts/make-phase9-test-osz.mjs
 */
import { zipSync, strToU8 } from 'fflate';
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'public', 'tmp-phase9');

/** 16-bit PCM 单声道 WAV（正弦 + 首尾淡入淡出）。 */
function makeWav({ seconds, freq = 440, freq2 = null, sampleRate = 22050 }) {
  const frames = Math.floor(seconds * sampleRate);
  const dataSize = frames * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < frames; i++) {
    const t = i / sampleRate;
    const env = Math.min(1, 10 * t, 10 * (seconds - t));
    const s = Math.sin(2 * Math.PI * freq * t) + (freq2 ? 0.5 * Math.sin(2 * Math.PI * freq2 * t) : 0);
    const v = Math.max(-32768, Math.min(32767, Math.round(0.4 * env * 32767 * s)));
    buf.writeInt16LE(v, 44 + i * 2);
  }
  return new Uint8Array(buf);
}

// ---- 背景验收图（800×800 方形：四象限异色 + 中心白圆 + 边缘白框）----
// cover 验收判别：宽视口下左右白边可见、上下白边被裁（证明 cover 裁切而非拉伸）；
// 中心圆保持正圆（证明等比，stretch 会变椭圆）；四象限色块判别方位无变形。

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** 800×800 RGB PNG：四象限（上左红/上右绿/下左蓝/下右黄）+ 中心白圆 + 16px 白边框。 */
function makeBackgroundPng() {
  const S = 800;
  const BORDER = 16;
  const R = 120;
  const raw = Buffer.alloc(S * (1 + S * 3));
  let o = 0;
  for (let y = 0; y < S; y++) {
    raw[o++] = 0; // filter: none
    for (let x = 0; x < S; x++) {
      let r;
      let g;
      let b;
      if (x < BORDER || x >= S - BORDER || y < BORDER || y >= S - BORDER) {
        r = g = b = 240; // 白边框
      } else {
        // 四象限基色
        if (y < S / 2) {
          [r, g, b] = x < S / 2 ? [220, 60, 60] : [60, 200, 80];
        } else {
          [r, g, b] = x < S / 2 ? [60, 100, 220] : [230, 200, 60];
        }
        const dx = x - S / 2;
        const dy = y - S / 2;
        if (dx * dx + dy * dy <= R * R) [r, g, b] = [245, 245, 245]; // 中心白圆
      }
      raw[o++] = r;
      raw[o++] = g;
      raw[o++] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(S, 0);
  ihdr.writeUInt32BE(S, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', deflateSync(raw, { level: 6 })),
      pngChunk('IEND', Buffer.alloc(0)),
    ]),
  );
}

const BG_PNG = makeBackgroundPng();

function osuText({ audio = 'song.wav', version = 'Hard', mode = 0, objects } = {}) {
  return [
    'osu file format v14',
    '',
    '[General]',
    `AudioFilename: ${audio}`,
    'AudioLeadIn: 0',
    'PreviewTime: 5000',
    `Mode: ${mode}`,
    '',
    '[Metadata]',
    'Title:Phase9 Test Song',
    'Artist:Phase9 Artist',
    'Creator:phase9mapper',
    `Version:${version}`,
    '',
    '[Difficulty]',
    'HPDrainRate:5',
    'CircleSize:4',
    'OverallDifficulty:8',
    'ApproachRate:9',
    'SliderMultiplier:1.4',
    'SliderTickRate:1',
    '',
    '[Events]',
    '0,0,"bg.png",0,0',
    '1,0,"video.mp4"',
    '',
    '[TimingPoints]',
    '0,500,4,2,1,80,1,0',
    '',
    '[HitObjects]',
    ...objects,
  ].join('\r\n');
}

const SINGLE_OBJECTS = [
  '256,192,1000,5,0,0:0:0:0:normal-hitwhistle.wav',
  '320,192,1500,1,2,0:0:0:0:hitclap.wav',
  '192,192,2000,1,0,0:0:0:0:mystery-tom.wav',
  '256,128,2500,2,0,L|320:128|384:160,1,150,2|0,0:0|0:0,0:0:0:0:',
  '256,192,4000,12,0,6000',
];

const EASY_OBJECTS = ['256,192,1000,5,0,0:0:0:0:', '320,192,2000,1,0,0:0:0:0:'];

mkdirSync(OUT_DIR, { recursive: true });

// 单难度全要素包。
const song = makeWav({ seconds: 16, freq: 220, freq2: 330 });
writeFileSync(
  join(OUT_DIR, 'phase9-single.osz'),
  zipSync({
    'Phase9 Artist - Phase9 Test Song (phase9mapper) [Hard].osu': strToU8(osuText({ objects: SINGLE_OBJECTS })),
    'song.wav': song,
    'bg.png': BG_PNG,
    'normal-hitwhistle.wav': makeWav({ seconds: 0.25, freq: 880, sampleRate: 44100 }),
    'hitclap.wav': makeWav({ seconds: 0.25, freq: 660, sampleRate: 44100 }),
    'mystery-tom.wav': makeWav({ seconds: 0.25, freq: 110, sampleRate: 44100 }),
    'video.mp4': new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), // ftyp 头占位（不解压）
    'story.osb': strToU8('[Events]\nSprite,Pass,Centre,"sprite.png",320,240\n'),
    'skin.ini': strToU8('[General]\nName: phase9\n'),
  }),
);

// 多难度包（std×2 + taiko）。
writeFileSync(
  join(OUT_DIR, 'phase9-multi.osz'),
  zipSync({
    'Phase9 Artist - Phase9 Test Song (phase9mapper) [Hard].osu': strToU8(osuText({ version: 'Hard', objects: SINGLE_OBJECTS })),
    'Phase9 Artist - Phase9 Test Song (phase9mapper) [Easy].osu': strToU8(osuText({ version: 'Easy', objects: EASY_OBJECTS })),
    'Phase9 Artist - Phase9 Test Song (phase9mapper) [Taiko].osu': strToU8(
      osuText({ version: 'Taiko', mode: 1, objects: EASY_OBJECTS }),
    ),
    'song.wav': song,
    'bg.png': BG_PNG,
  }),
);

console.log('written to', OUT_DIR);
