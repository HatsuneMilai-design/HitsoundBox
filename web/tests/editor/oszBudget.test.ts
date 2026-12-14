import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { unzipOsz } from '@/editor/import/oszImport';

const budget = { maxInputBytes: 100000, maxOutputBytes: 10000, maxFileBytes: 5000, maxEntries: 20 };
describe('编辑器 .osz 解码预算', () => {
  it('检查输入、真实单文件、真实总输出、条目数量', () => {
    const data = zipSync({ 'x.txt': new Uint8Array(1000) });
    expect(() => unzipOsz(data, { ...budget, maxInputBytes: 1 })).toThrow(/输入/);
    expect(() => unzipOsz(data, { ...budget, maxFileBytes: 100 })).toThrow(/文件/);
    expect(() => unzipOsz(zipSync({ a: new Uint8Array(80), b: new Uint8Array(80) }), { ...budget, maxOutputBytes: 100 })).toThrow(/总/);
    expect(() => unzipOsz(zipSync({ a: strToU8('a'), b: strToU8('b') }), { ...budget, maxEntries: 1 })).toThrow(/条目/);
  });
  it('压缩包虚报原始大小仍按解码真实输出限制', () => {
    const data = zipSync({ 'x.txt': new Uint8Array(1000) });
    const forged = data.slice(); const view = new DataView(forged.buffer); view.setUint32(22, 1, true);
    for (let i = 0; i < forged.length - 4; i++) if (view.getUint32(i, true) === 0x02014b50) view.setUint32(i + 24, 1, true);
    expect(() => unzipOsz(forged, { ...budget, maxFileBytes: 100 })).toThrow(/文件/);
  });
  it('未压缩条目同样按真实输出记账，拒绝危险路径', () => {
    const data = zipSync({ 'hit.wav': new Uint8Array(1000) }, { level: 0 });
    const forged = data.slice(); const view = new DataView(forged.buffer); view.setUint32(22, 1, true);
    for (let i = 0; i < forged.length - 4; i++) if (view.getUint32(i, true) === 0x02014b50) view.setUint32(i + 24, 1, true);
    expect(() => unzipOsz(forged, { ...budget, maxFileBytes: 100 })).toThrow(/文件/);
    for (const path of ['../hit.wav', '/hit.wav', 'C:/hit.wav']) expect(() => unzipOsz(zipSync({ [path]: new Uint8Array(1) }), budget)).toThrow(/路径/);
  });
  it('跳过视频解码，但视频也计入条目上限；普通音频保留', () => {
    const data = zipSync({ 'movie.mp4': new Uint8Array(10000), 'hit.wav': new Uint8Array(80) });
    const result = unzipOsz(data, { ...budget, maxOutputBytes: 100, maxFileBytes: 100 });
    expect(result.skippedEntries).toEqual(['movie.mp4']); expect(result.entries['hit.wav']).toHaveLength(80);
    expect(() => unzipOsz(data, { ...budget, maxEntries: 1 })).toThrow(/条目/);
  });
  it('拒绝截断／重复条目，正确保留中文嵌套路径及空文件', () => {
    const data = zipSync({ '目录/音效.wav': new Uint8Array(80), empty: new Uint8Array() });
    expect(unzipOsz(data, budget).entries['目录/音效.wav']).toHaveLength(80);
    expect(unzipOsz(data, budget).entries.empty).toHaveLength(0);
    expect(() => unzipOsz(data.subarray(0, 40), budget)).toThrow();
  });
});
