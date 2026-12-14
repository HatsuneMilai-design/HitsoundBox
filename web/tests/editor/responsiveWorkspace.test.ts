import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYOUT, type EditorLayout, type Rect } from '@/editor/layout/panelLayout';
import { responsiveTimelineHeight, unobstructedRegion, workspacePresentation } from '@/editor/layout/responsiveWorkspace';

const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (inner: Rect, outer: Rect) => {
  expect(inner.w).toBeGreaterThanOrEqual(0);
  expect(inner.h).toBeGreaterThanOrEqual(0);
  expect(inner.x).toBeGreaterThanOrEqual(outer.x);
  expect(inner.y).toBeGreaterThanOrEqual(outer.y);
  expect(inner.x + inner.w).toBeLessThanOrEqual(outer.x + outer.w);
  expect(inner.y + inner.h).toBeLessThanOrEqual(outer.y + outer.h);
};

function layout(): EditorLayout { return structuredClone(DEFAULT_LAYOUT); }

describe('物件区域不被浮卡覆盖', () => {
  it('没有浮卡时使用整个可用区域，包括非零坐标', () => {
    const bounds = { x: 230, y: 20, w: 874, h: 480 };
    expect(unobstructedRegion(bounds, [])).toEqual(bounds);
    expect(unobstructedRegion(bounds, [{ x: 0, y: 0, w: 224, h: 480 }])).toEqual(bounds);
  });

  it('浮卡贴近左右边缘时保留中间连续区域与4px间隔', () => {
    const bounds = { x: 0, y: 0, w: 1366, h: 768 };
    const cards = [{ x: 0, y: 0, w: 300, h: 768 }, { x: 1066, y: 0, w: 300, h: 768 }];
    expect(unobstructedRegion(bounds, cards)).toEqual({ x: 304, y: 0, w: 758, h: 768 });
  });

  it('完全盖满时报告零面积，不能回退到被遮挡的整块画布', () => {
    const bounds = { x: 0, y: 0, w: 844, h: 390 };
    const safe = unobstructedRegion(bounds, [{ ...bounds }]);
    expect(safe.w * safe.h).toBe(0);
    inside(safe, bounds);
  });

  it('跨出工作区的卡片被裁切，安全区仍留在工作区内', () => {
    const bounds = { x: 230, y: 0, w: 874, h: 500 };
    const cards = [{ x: 0, y: -20, w: 530, h: 350 }, { x: 1000, y: 100, w: 500, h: 800 }];
    const safe = unobstructedRegion(bounds, cards);
    inside(safe, bounds);
    for (const card of cards) expect(overlap(safe, card)).toBe(false);
  });

  it('三个浮卡的位置变化都不能得到与其重叠的正面积安全区', () => {
    const bounds = { x: 230, y: 0, w: 874, h: 500 };
    // 固定序列覆盖交叠、越界与整片遮挡，不依赖随机测试的偶然覆盖。
    let seed = 7183;
    const next = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
    for (let i = 0; i < 80; i++) {
      const cards = Array.from({ length: 3 }, () => ({
        x: Math.round(next() * 1500 - 200), y: Math.round(next() * 700 - 100),
        w: Math.round(next() * 450 + 220), h: Math.round(next() * 450 + 140),
      }));
      const safe = unobstructedRegion(bounds, cards);
      inside(safe, bounds);
      if (safe.w * safe.h > 0) for (const card of cards) expect(overlap(safe, card)).toBe(false);
    }
  });
});

describe('不同尺寸的呈现不会改写保存布局', () => {
  it.each([
    [320, 568, 'stack'],
    [844, 390, 'split'],
    [1366, 768, 'desktop'],
  ])('%i×%i按可用区域选择%s', (width, height, mode) => {
    const current = layout();
    const before = JSON.stringify(current);
    const result = workspacePresentation(current, { width, height }, current.sideWidth, [], true);
    expect(result.mode).toBe(mode);
    expect(result.open).toEqual(['sounds', 'hitsound', 'samples']);
    expect(result.stageHeight).toBeGreaterThan(0);
    expect(result.stageHeight).toBeLessThanOrEqual(height);
    expect(JSON.stringify(current)).toBe(before);
  });

  it('触控大屏1366px两侧各480px时回退至独立面板，不保留被挤成394px的物件区', () => {
    const current = layout();
    current.sideWidth = { left: 480, right: 480 };
    const result = workspacePresentation(current, { width: 1366, height: 768 }, current.sideWidth, [], true);
    expect(result.mode).toBe('split');
    expect(result.panelWidth).toBeLessThanOrEqual(300);
    expect(1366 - result.panelWidth - 76).toBeGreaterThan(436);
    expect(current.sideWidth).toEqual({ left: 480, right: 480 });
  });

  it('触控大屏三个浮卡覆盖整个区域时回退，全部已开启面板仍可通过选项卡到达', () => {
    const current = layout();
    current.docks = { left: [], right: [] };
    current.floating = ['sounds', 'hitsound', 'samples'];
    const cards = [
      { x: 0, y: 0, w: 460, h: 768 },
      { x: 460, y: 0, w: 460, h: 768 },
      { x: 920, y: 0, w: 446, h: 768 },
    ];
    const result = workspacePresentation(current, { width: 1366, height: 768 }, current.sideWidth, cards, true);
    expect(result.mode).toBe('split');
    expect(result.safe.w * result.safe.h).toBe(0);
    expect(result.open).toEqual(['sounds', 'hitsound', 'samples']);
    expect(current.floating).toEqual(['sounds', 'hitsound', 'samples']);
  });

  it('旋转后回到桌面，停靠、浮卡坐标、时间轴和底栏偏好完整保留', () => {
    const current = layout();
    current.docks.right = ['samples'];
    current.floating = ['hitsound'];
    current.timeline.height = 300;
    current.footerAutoHide = true;
    const before = JSON.stringify(current);
    const desktop = workspacePresentation(current, { width: 1366, height: 768 }, current.sideWidth, [], true);
    for (const box of [{ width: 320, height: 568 }, { width: 844, height: 390 }, { width: 1366, height: 768 }]) {
      workspacePresentation(current, box, current.sideWidth, [current.floatRects.hitsound], true);
    }
    expect(JSON.stringify(current)).toBe(before);
    expect(workspacePresentation(current, { width: 1366, height: 768 }, current.sideWidth, [], true)).toEqual(desktop);
  });

  it('已关闭面板不因旋转重新出现；零尺寸初始化不产生负数', () => {
    const current = layout();
    current.docks = { left: [], right: [] };
    current.floating = [];
    const result = workspacePresentation(current, { width: 0, height: 0 }, current.sideWidth, [], true);
    expect(result.open).toEqual([]);
    expect(result.stageHeight).toBe(0);
    expect(result.safe.w).toBeGreaterThanOrEqual(0);
    expect(result.safe.h).toBeGreaterThanOrEqual(0);
  });
});

describe('响应式时间轴只影响显示，不取消足够高桌面的拖高功能', () => {
  it('短屏限制时间轴以给物件区留空间', () => {
    expect(responsiveTimelineHeight(300, 390, true)).toBe(68);
    expect(responsiveTimelineHeight(300, 568, true)).toBe(92);
    expect(responsiveTimelineHeight(68, 568, true)).toBe(68);
  });

  it('足够高的桌面保留用户请求的300px时间轴', () => {
    expect(responsiveTimelineHeight(300, 1080)).toBe(300);
    expect(responsiveTimelineHeight(124, 1080)).toBe(124);
  });
});

describe('电脑沿用适配前布局，不按窗口尺寸或浮窗改变逻辑', () => {
  it.each([[390, 844], [844, 390], [1280, 720]])('%i×%i鼠标设备也保留桌面模式', (width, height) => {
    const current = layout();
    expect(workspacePresentation(current, { width, height }, current.sideWidth, []).mode).toBe('desktop');
  });

  it('电脑浮窗不再重排或缩小物件区', () => {
    const current = layout();
    current.docks = { left: [], right: [] };
    current.floating = ['sounds', 'hitsound', 'samples'];
    const bounds = { x: 0, y: 0, w: 1366, h: 768 };
    const result = workspacePresentation(current, { width: 1366, height: 768 }, current.sideWidth, [bounds]);
    expect(result.mode).toBe('desktop');
    expect(result.safe).toEqual(bounds);
  });

  it('电脑短窗口不会被限制用户保存的时间轴高度', () => {
    expect(responsiveTimelineHeight(300, 390)).toBe(300);
    expect(responsiveTimelineHeight(300, 720)).toBe(300);
  });
});
