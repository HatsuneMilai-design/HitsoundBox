/* eslint-disable @typescript-eslint/no-explicit-any -- 测试夹具按接口 JSON 形状松散构造 */
// scripts/scan-sounds.mjs（2026-10-08 由 server/scanner.mjs 迁出，旧 server/ 退役）：
// 扫描官方音效目录 → audio.json / tree.json（输出格式与旧版逐字一致，cloud/scripts/upload-sounds.mjs 消费）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error — 纯 JS 脚本模块
import { resolveSoundsDir, scanSounds } from '../scripts/scan-sounds.mjs';

/** 最小合法 16-bit 单声道 PCM WAV（sec 秒静音）。 */
function wav(sec: number, rate = 8000): Buffer {
  const n = Math.round(sec * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVE', 8);
  b.write('fmt ', 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  return b;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osl-scan-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('scan-sounds', () => {
  it('递归收集音频（跳过非音频），按路径排序，带 size / duration / category；树逐级计数', async () => {
    fs.mkdirSync(path.join(dir, 'Normal', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Normal', 'hitnormal.wav'), wav(0.5));
    fs.writeFileSync(path.join(dir, 'Normal', 'deep', 'a.wav'), wav(0.25));
    fs.writeFileSync(path.join(dir, 'root.wav'), wav(0.1));
    fs.writeFileSync(path.join(dir, 'Normal', 'readme.txt'), 'x');

    const { audioJson, tree, stats } = await scanSounds(dir);
    expect(audioJson.count).toBe(3);
    expect(audioJson.sounds.map((s: any) => s.path)).toEqual(['Normal/deep/a.wav', 'Normal/hitnormal.wav', 'root.wav']);
    const hit = audioJson.sounds.find((s: any) => s.name === 'hitnormal.wav');
    expect(hit).toMatchObject({ category: 'Normal', format: 'wav', size: wav(0.5).length });
    expect(hit.duration).toBeCloseTo(0.5, 2);
    expect(audioJson.sounds.find((s: any) => s.name === 'root.wav').category).toBe('');
    expect(stats.skippedFiles).toBe(1);

    expect(tree.count).toBe(3);
    const normal = tree.children.find((c: any) => c.name === 'Normal');
    expect(normal).toMatchObject({ path: 'Normal', count: 2, files: 1 });
    expect(normal.children[0]).toMatchObject({ name: 'deep', path: 'Normal/deep', count: 1, files: 1 });
  });

  it('目录解析优先级：SOUNDS_DIR 环境变量 > sounds.config.json > <项目根>/Sounds', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'osl-root-'));
    try {
      expect(resolveSoundsDir(root, {})).toBe(path.join(root, 'Sounds'));
      fs.writeFileSync(path.join(root, 'sounds.config.json'), JSON.stringify({ soundsDir: path.join(root, 'cfg') }));
      expect(resolveSoundsDir(root, {})).toBe(path.join(root, 'cfg'));
      expect(resolveSoundsDir(root, { SOUNDS_DIR: path.join(root, 'env') })).toBe(path.join(root, 'env'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
