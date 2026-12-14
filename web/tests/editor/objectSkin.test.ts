// 2026-10-08 扁平物件皮肤：playfield/objectSkin.ts（深核心 + combo 色环 + 白数字；editor 过点浅核心 + 白环 + 深数字）。

import { describe, expect, it } from 'vitest';
import {
  circleSkin,
  mixRgb,
  rgbCss,
  SKIN_APPROACH_WIDTH,
  SKIN_CORE_BASE,
  SKIN_CORE_TINT,
  SKIN_RING_WIDTH,
} from '@/editor/playfield/objectSkin';

describe('mixRgb / rgbCss', () => {
  it('线性混色（取整）；t=0 / 1 为两端', () => {
    expect(mixRgb([0, 0, 0], [255, 100, 50], 0)).toEqual([0, 0, 0]);
    expect(mixRgb([0, 0, 0], [255, 100, 50], 1)).toEqual([255, 100, 50]);
    expect(mixRgb([0, 0, 0], [255, 100, 50], 0.5)).toEqual([128, 50, 25]);
  });
  it('不透明 → rgb()；半透明 → rgba()', () => {
    expect(rgbCss([1, 2, 3])).toBe('rgb(1,2,3)');
    expect(rgbCss([1, 2, 3], 0.5)).toBe('rgba(1,2,3,0.5)');
  });
});

describe('circleSkin', () => {
  it('未过点：核心 = 深底混入少量 combo 色（近中性深色），环 = combo 色，数字白', () => {
    const s = circleSkin([255, 196, 77], false);
    expect(s.core).toEqual(mixRgb(SKIN_CORE_BASE, [255, 196, 77], SKIN_CORE_TINT));
    expect(Math.max(...s.core)).toBeLessThan(60); // 深色核心（亮图上靠它托住物件）
    expect(s.ring).toEqual([255, 196, 77]);
    expect(s.number).toBe('#ffffff');
  });

  it('editor 过点：浅核心 + 白环 + 深数字（与 combo 色无关）', () => {
    const a = circleSkin([255, 102, 171], true);
    const b = circleSkin([52, 211, 153], true);
    expect(a).toEqual(b);
    expect(Math.min(...a.core)).toBeGreaterThan(200);
    expect(a.ring).toEqual([255, 255, 255]);
    expect(a.number).not.toBe('#ffffff');
  });

  it('环比 approach 粗（两者同为 combo 色，按线宽区分）', () => {
    expect(SKIN_RING_WIDTH).toBeGreaterThan(SKIN_APPROACH_WIDTH);
  });
});
