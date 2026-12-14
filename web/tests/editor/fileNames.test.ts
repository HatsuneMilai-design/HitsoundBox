// import/fileNames.ts —— basename 工具（原 sampleMatch.test 中的 baseName 用例迁入，2026-10-08）。

import { describe, expect, it } from 'vitest';
import { baseName } from '@/editor/import/fileNames';

describe('baseName', () => {
  it('/ 与 \\ 分隔均取末段', () => {
    expect(baseName('dir/sub/kick.wav')).toBe('kick.wav');
    expect(baseName('dir\\sub\\kick.wav')).toBe('kick.wav');
    expect(baseName('kick.wav')).toBe('kick.wav');
  });
});
