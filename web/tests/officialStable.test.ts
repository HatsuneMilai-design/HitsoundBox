import { describe, expect, it } from 'vitest';
import {
  OFFICIAL_STABLE_SOUNDS,
  OFFICIAL_STABLE_TREE,
  STABLE_BASE_URL,
  STABLE_LIBRARY_NAME,
  STABLE_ROOT,
  STABLE_SUBFOLDER,
  withOfficialStableSounds,
} from '@/lib/officialStable';
import type { SoundsIndex } from '@/types';

describe('officialStable manifest', () => {
  it('45 个 stable 音效条目，分类与 URL 规则正确', () => {
    expect(OFFICIAL_STABLE_SOUNDS).toHaveLength(45);
    for (const s of OFFICIAL_STABLE_SOUNDS) {
      expect(s.baseUrl).toBe(STABLE_BASE_URL);
      expect(s.category.startsWith(`${STABLE_ROOT}/${STABLE_SUBFOLDER}/`)).toBe(true);
      expect(['wav', 'mp3']).toContain(s.format);
      expect(s.size).toBeGreaterThan(0);
    }
  });

  it('目录树：osu!音效库 → Stable → 8 个分组，计数一致', () => {
    expect(STABLE_LIBRARY_NAME).toBe('osu!音效库');
    expect(OFFICIAL_STABLE_TREE.name).toBe('osu!音效库');
    expect(OFFICIAL_STABLE_TREE.path).toBe(STABLE_ROOT);
    expect(OFFICIAL_STABLE_TREE.count).toBe(45);
    expect(OFFICIAL_STABLE_TREE.children).toHaveLength(1);
    const stableNode = OFFICIAL_STABLE_TREE.children[0];
    expect(stableNode.name).toBe('Stable');
    expect(stableNode.path).toBe(`${STABLE_ROOT}/${STABLE_SUBFOLDER}`);
    expect(stableNode.count).toBe(45);
    expect(stableNode.children.map((c) => c.name)).toEqual([
      'Normal',
      'Soft',
      'Drum',
      'Taiko',
      'Spinner',
      '界面',
      '倒计时',
      '其他',
    ]);
    for (const setNode of stableNode.children) {
      expect(setNode.children).toEqual([]);
      expect(setNode.count).toBe(setNode.files);
      const hit = OFFICIAL_STABLE_SOUNDS.filter((s) => s.category === setNode.path);
      expect(hit).toHaveLength(setNode.count);
    }
    // Normal 组包含 7 种常用 hitsound
    const normalSounds = OFFICIAL_STABLE_SOUNDS.filter((s) => s.category === `${STABLE_ROOT}/${STABLE_SUBFOLDER}/Normal`);
    for (const k of ['hitnormal', 'hitwhistle', 'hitfinish', 'hitclap', 'sliderslide', 'slidertick', 'sliderwhistle']) {
      expect(normalSounds.some((s) => s.name.includes(k))).toBe(true);
    }
  });

  it('withOfficialStableSounds 幂等并入索引', () => {
    const idx: SoundsIndex = {
      generatedAt: 'x',
      soundsDir: '',
      count: 1,
      sounds: [
        { name: 'a.wav', path: 'lib/a.wav', category: 'lib', format: 'wav', size: 1, duration: null },
      ],
    };
    const merged = withOfficialStableSounds(idx);
    expect(merged.sounds).toHaveLength(46);
    expect(withOfficialStableSounds(merged).sounds).toHaveLength(46); // 不重复追加
  });
});
