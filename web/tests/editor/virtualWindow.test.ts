// 列表虚拟化窗口计算（2026-10-08 性能整改）：音效库面板 2442 条只渲染可见行 + 上下预留，
// 其余用上下占位撑出滚动高度。纯函数。

import { describe, expect, it } from 'vitest';
import { computeVirtualWindow } from '@/editor/virtualWindow';

describe('computeVirtualWindow', () => {
  it('顶部：从 0 起渲染可见行 + 预留；下方占位撑满总高', () => {
    const w = computeVirtualWindow({ scrollTop: 0, viewportHeight: 480, rowHeight: 48, count: 2442, overscan: 5 });
    expect(w.start).toBe(0);
    expect(w.end).toBe(10 + 5);
    expect(w.padTop).toBe(0);
    expect(w.padBottom).toBe((2442 - 15) * 48);
  });

  it('滚到中间：起点 = 首个可见行 − 预留；上下占位 + 渲染行 = 总高', () => {
    const w = computeVirtualWindow({ scrollTop: 48 * 1000 + 20, viewportHeight: 480, rowHeight: 48, count: 2442, overscan: 5 });
    expect(w.start).toBe(1000 - 5);
    expect(w.end).toBe(1011 + 5);
    expect(w.padTop + (w.end - w.start) * 48 + w.padBottom).toBe(2442 * 48);
  });

  it('滚到底：终点钳到 count，下方占位为 0', () => {
    const w = computeVirtualWindow({ scrollTop: 2442 * 48 - 480, viewportHeight: 480, rowHeight: 48, count: 2442, overscan: 5 });
    expect(w.end).toBe(2442);
    expect(w.padBottom).toBe(0);
  });

  it('少量条目：全部渲染、无占位', () => {
    expect(computeVirtualWindow({ scrollTop: 0, viewportHeight: 480, rowHeight: 48, count: 3 })).toEqual({
      start: 0,
      end: 3,
      padTop: 0,
      padBottom: 0,
    });
  });

  it('视口高度未知（首帧 0）：按默认高度先渲染一屏，避免空白闪烁', () => {
    const w = computeVirtualWindow({ scrollTop: 0, viewportHeight: 0, rowHeight: 48, count: 2442 });
    expect(w.end).toBeGreaterThanOrEqual(10);
  });

  it('滚动越界（列表变短后旧 scrollTop 还在）：钳到有效范围', () => {
    const w = computeVirtualWindow({ scrollTop: 99999, viewportHeight: 480, rowHeight: 48, count: 20, overscan: 2 });
    expect(w.end).toBe(20);
    expect(w.start).toBeGreaterThanOrEqual(0);
    expect(w.start).toBeLessThan(20);
    expect(w.padTop + (w.end - w.start) * 48 + w.padBottom).toBe(20 * 48);
  });
});
