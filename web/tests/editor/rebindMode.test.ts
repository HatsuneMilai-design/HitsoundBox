// hitsound/rebindMode.ts —— 音效库面板「缺失重绑」模式（纯 UI 态；2026-10-08 由 replaceMode.ts
// 精简而来，替换音效模式已删）。

import { describe, expect, it } from 'vitest';
import { SOUND_PANEL_MODES_INITIAL, enterRebindMode, exitRebindMode } from '@/editor/hitsound/rebindMode';

describe('rebindMode', () => {
  it('初始未激活；进入记录旧 entryKey；退出清空', () => {
    expect(SOUND_PANEL_MODES_INITIAL).toEqual({ rebindTarget: null });
    const active = enterRebindMode('|old/kick.wav');
    expect(active).toEqual({ rebindTarget: '|old/kick.wav' });
    expect(exitRebindMode(active)).toEqual({ rebindTarget: null });
  });

  it('未激活时退出 → 原样返回（同一引用）', () => {
    expect(exitRebindMode(SOUND_PANEL_MODES_INITIAL)).toBe(SOUND_PANEL_MODES_INITIAL);
  });
});
