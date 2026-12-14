// Phase 8：sampleMap（F.4 导出音效映射：entryKey → 净化文件名，去重稳定）。
import { describe, expect, it } from 'vitest';
import { buildSampleMap, sanitizeSampleFilename, sampleBaseName } from '@/editor/persistence/sampleMap';

describe('sanitizeSampleFilename（mosu osz.ts sanitize 规则）', () => {
  it('剥文件系统非法字符与控制字符', () => {
    expect(sanitizeSampleFilename('a<b>:c"/d\\e|f?g*h.wav')).toBe('abcdefgh.wav');
    expect(sanitizeSampleFilename('normal-hitnormal.wav')).toBe('normal-hitnormal.wav');
    expect(sanitizeSampleFilename('  spaced.wav  ')).toBe('spaced.wav');
    expect(sanitizeSampleFilename('中文 音效.wav')).toBe('中文 音效.wav');
  });
});

describe('sampleBaseName（entryKey → 文件名）', () => {
  it('取 path 末段', () => {
    expect(sampleBaseName('/sounds|official/v2/normal/normal-hitnormal.wav')).toBe('normal-hitnormal.wav');
    expect(sampleBaseName('/community/abc123|dir/sub/kick.mp3')).toBe('kick.mp3');
    expect(sampleBaseName('no-delimiter.wav')).toBe('no-delimiter.wav');
  });
});

describe('buildSampleMap（净化 + 去重 + 稳定）', () => {
  it('基本映射与净化', () => {
    const map = buildSampleMap(['/sounds|dir/My Kick.wav']);
    expect(map['/sounds|dir/My Kick.wav']).toBe('My Kick.wav');
  });

  it('同名去重：a.wav / a.wav → a.wav / a-2.wav（目录不同）', () => {
    const map = buildSampleMap(['/sounds|x/a.wav', '/sounds|y/a.wav', '/sounds|z/a.wav']);
    expect(map['/sounds|x/a.wav']).toBe('a.wav');
    expect(map['/sounds|y/a.wav']).toBe('a-2.wav');
    expect(map['/sounds|z/a.wav']).toBe('a-3.wav');
  });

  it('大小写不敏感冲突也去重（Windows 文件系统语义）', () => {
    const map = buildSampleMap(['/sounds|x/A.wav', '/sounds|y/a.WAV']);
    expect(map['/sounds|x/A.wav']).toBe('A.wav');
    expect(map['/sounds|y/a.WAV']).toBe('a-2.WAV');
  });

  it('无扩展名/多点文件名处理', () => {
    const map = buildSampleMap(['/sounds|x/kick', '/sounds|y/kick', '/sounds|z/a.b.wav']);
    expect(map['/sounds|x/kick']).toBe('kick');
    expect(map['/sounds|y/kick']).toBe('kick-2');
    expect(map['/sounds|z/a.b.wav']).toBe('a.b.wav');
  });

  it('输入顺序稳定（同输入同输出）；重复 entryKey 不重复占位', () => {
    const keys = ['/sounds|x/a.wav', '/sounds|y/a.wav'];
    const m1 = buildSampleMap(keys);
    const m2 = buildSampleMap([...keys].reverse());
    expect(m1['/sounds|x/a.wav']).toBe('a.wav');
    // 反序输入：先到先得（调用方应传稳定顺序）。
    expect(m2['/sounds|y/a.wav']).toBe('a.wav');
    const dup = buildSampleMap(['/sounds|x/a.wav', '/sounds|x/a.wav']);
    expect(dup['/sounds|x/a.wav']).toBe('a.wav');
    expect(Object.keys(dup)).toHaveLength(1);
  });

  it('既有 sampleMap 增量合并（保留旧映射，新条目避让）', () => {
    const existing = { '/sounds|x/a.wav': 'a.wav' };
    const map = buildSampleMap(['/sounds|x/a.wav', '/sounds|y/a.wav'], existing);
    expect(map['/sounds|x/a.wav']).toBe('a.wav');
    expect(map['/sounds|y/a.wav']).toBe('a-2.wav');
  });

  it('净化后为空的文件名回退 sample.wav', () => {
    const map = buildSampleMap(['/sounds|x/???.wav']);
    expect(map['/sounds|x/???.wav']).toBe('sample.wav');
  });
});
