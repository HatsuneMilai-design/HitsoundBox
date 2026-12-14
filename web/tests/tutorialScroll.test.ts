import { describe, expect, it } from 'vitest';
import { tutorialNeedsScroll, tutorialScrollBlock } from '@/lib/tutorialScroll';

describe('教程目标滚动判定', () => {
  it('目标顶部或左侧超出视口时要求滚动（不能把裁到视口的洞当成完整可见）', () => {
    expect(tutorialNeedsScroll({ top: -20, left: 40, width: 300, height: 500 }, 1200, 800)).toBe(true);
    expect(tutorialNeedsScroll({ top: 40, left: -20, width: 300, height: 500 }, 1200, 800)).toBe(true);
    expect(tutorialNeedsScroll({ top: 40, left: 20, width: 300, height: 500 }, 1200, 800)).toBe(false);
  });

  it('目标底部或右侧超出视口时要求滚动', () => {
    expect(tutorialNeedsScroll({ top: 700, left: 20, width: 300, height: 200 }, 1200, 800)).toBe(true);
    expect(tutorialNeedsScroll({ top: 40, left: 1100, width: 300, height: 200 }, 1200, 800)).toBe(true);
  });

  it('高于视口八成的目标从顶部对齐，普通目标只做最小滚动', () => {
    expect(tutorialScrollBlock({ top: 0, left: 0, width: 300, height: 700 }, 800)).toBe('start');
    expect(tutorialScrollBlock({ top: 0, left: 0, width: 300, height: 500 }, 800)).toBe('nearest');
  });
});
