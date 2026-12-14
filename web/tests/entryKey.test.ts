/**
 * entryKey.test.ts — 跨库唯一标识的防回归测试。
 *
 * 不同音效库可含同名同路径文件（官方库与社区库都有 taiko-normal-hitclap.wav），
 * entryKey 必须把它们区分开，否则 React key / 播放互斥 / 连续试听全部串库。
 */
import { describe, expect, it } from 'vitest';
import { entryKey } from '@/lib/api';
import { STABLE_BASE_URL } from '@/lib/officialStable';

describe('entryKey 跨库唯一性', () => {
  const sharedPath = 'taiko/taiko-normal-hitclap.wav';

  it('同路径不同库 → key 不同', () => {
    const official = entryKey({ path: sharedPath });
    const stable = entryKey({ path: `taiko/${sharedPath.split('/')[1]}`, baseUrl: STABLE_BASE_URL });
    const communityA = entryKey({ path: sharedPath, baseUrl: '/community/12' });
    const communityB = entryKey({ path: sharedPath, baseUrl: '/community/34' });
    const keys = [official, stable, communityA, communityB];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('同库同路径 → key 稳定一致', () => {
    expect(entryKey({ path: 'a/b.wav' })).toBe(entryKey({ path: 'a/b.wav' }));
    expect(entryKey({ path: 'a/b.wav', baseUrl: '/community/1' })).toBe(
      entryKey({ path: 'a/b.wav', baseUrl: '/community/1' }),
    );
  });

  it('无 baseUrl 与空 baseUrl 等价（官方库）', () => {
    expect(entryKey({ path: 'x.wav' })).toBe(entryKey({ path: 'x.wav', baseUrl: undefined }));
    expect(entryKey({ path: 'x.wav', baseUrl: undefined })).toBe(entryKey({ path: 'x.wav', baseUrl: '' }));
  });

  it('key 含分隔符，路径与库标识不会拼接歧义', () => {
    // "ab|c" 与 "a|bc" 必须不同
    expect(entryKey({ path: 'c', baseUrl: 'ab' })).not.toBe(entryKey({ path: 'bc', baseUrl: 'a' }));
  });
});
