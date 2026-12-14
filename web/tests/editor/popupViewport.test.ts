import { describe, expect, it } from 'vitest';
import { fitEditorPopup } from '@/editor/popupViewport';

const viewport = (width: number, height: number, top = 0, layoutHeight = height) => ({ left: 0, top, width, height, layoutHeight });

describe('编辑器菜单在可见视口中定位', () => {
  it('手机右侧菜单不会超出屏幕，宽度随更窄屏幕收缩', () => {
    const anchor = { left: 286, top: 60, bottom: 96, width: 50 };
    for (const width of [320, 360, 390, 412]) {
      const p = fitEditorPopup(anchor, viewport(width, 844), 300);
      expect(p.left).toBeGreaterThanOrEqual(8);
      expect(p.left + p.width).toBeLessThanOrEqual(width - 8);
      expect(p.top).toBe(100);
    }
    expect(fitEditorPopup(anchor, viewport(280, 600), 300).width).toBe(264);
  });
  it('横屏剩余高度不足时约束滚动高度，底部触发器可向上展开', () => {
    const below = fitEditorPopup({ left: 640, top: 8, bottom: 44, width: 56 }, viewport(844, 390), 300);
    expect(below.maxHeight).toBe(334);
    expect(below.side).toBe('below');
    const above = fitEditorPopup({ left: 600, top: 284, bottom: 320, width: 100 }, viewport(844, 390), 300);
    expect(above.side).toBe('above');
    expect(above.bottom).toBe(110);
    expect(above.maxHeight).toBe(272);
    expect(above.top).toBeUndefined();
  });
  it('软键盘缩短和移动视觉视口时仍限制在可见区，不用整屏高度计算', () => {
    const p = fitEditorPopup({ left: 12, top: 134, bottom: 174, width: 366 }, viewport(390, 290, 100, 844), 366);
    expect(p.left).toBe(12);
    expect(p.top).toBe(178);
    expect(p.maxHeight).toBe(204);
    expect(p.top! + p.maxHeight).toBe(382);
  });
  it('祖先建立 fixed 包含块时自动扣除偏移，确保浮窗右侧不超出视口', () => {
    const cb = { left: 64, top: 32, bottom: 720 };
    const below = fitEditorPopup({ left: 1020, top: 34, bottom: 70, width: 125 }, viewport(1280, 720), 332, cb);
    expect(below.side).toBe('below');
    expect(cb.left + below.left + below.width).toBe(1272);
    expect(cb.top + below.top!).toBe(74);
    const above = fitEditorPopup({ left: 1020, top: 640, bottom: 676, width: 125 }, viewport(1280, 720), 332, cb);
    expect(above.side).toBe('above');
    expect(cb.left + above.left + above.width).toBe(1272);
    expect(cb.bottom - above.bottom!).toBe(636);
  });
});
