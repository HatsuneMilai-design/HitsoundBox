import { describe, expect, it } from 'vitest';
import { firstSoundCategory } from '@/lib/sounds/userLibraryTree';
import type { SoundEntry } from '@/types';

const f = (category: string): SoundEntry => ({ name: 'a.wav', path: `${category}/a.wav`, category, format: 'wav', size: 1, duration: null });

describe('firstSoundCategory：打开单个音效库时默认选中的目录', () => {
  it('按路径排序取第一个有音效的目录', () => {
    expect(firstSoundCategory([f('drum/kick'), f('drum/clap'), f('soft')])).toBe('drum/clap');
  });
  it('根目录音效优先', () => {
    expect(firstSoundCategory([f('x'), f('')])).toBe('');
  });
  it('空库 → null（保持引导提示）', () => {
    expect(firstSoundCategory([])).toBeNull();
  });
});
