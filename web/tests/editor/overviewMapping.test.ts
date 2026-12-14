// 整曲预览条比例映射（纯函数）：x ↔ time/trackLength。
// 硬需求：点击/拖动 = 按位置比例 seek；边界 clamp；无音轨按内容长度；零长度防御。

import { describe, expect, it } from 'vitest';
import { clamp01, overviewTimeToX, overviewXToTime, resolveOverviewLength } from '@/editor/timeline/overviewMapping';

describe('clamp01', () => {
  it('常规值与边界', () => {
    expect(clamp01(0.5)).toBe(0.5);
    expect(clamp01(-0.2)).toBe(0);
    expect(clamp01(1.4)).toBe(1);
  });

  it('非法输入回退 0', () => {
    expect(clamp01(Number.NaN)).toBe(0);
    expect(clamp01(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe('resolveOverviewLength（预览条有效长度）', () => {
  it('有音轨 → 轨长', () => {
    expect(resolveOverviewLength(180_000, 60_000)).toBe(180_000);
  });

  it('无音轨（0）→ 内容长度', () => {
    expect(resolveOverviewLength(0, 95_000)).toBe(95_000);
  });

  it('轨长与内容长度取大者（内容长于音轨）', () => {
    expect(resolveOverviewLength(60_000, 95_000)).toBe(95_000);
  });

  it('都没有 → 0（预览条不可交互）', () => {
    expect(resolveOverviewLength(0, 0)).toBe(0);
  });

  it('负值/非法输入按 0 处理', () => {
    expect(resolveOverviewLength(-5, Number.NaN)).toBe(0);
    expect(resolveOverviewLength(Number.NaN, 1000)).toBe(1000);
  });

  it('标准书签超出物件或轨长时保留真实比例，无轨无物件也能展示书签', () => {
    expect(resolveOverviewLength(1000, 2000, [500, 3000, NaN, Infinity, -1])).toBe(3000);
    expect(resolveOverviewLength(0, 0, [1000, 4000])).toBe(4000);
    expect(resolveOverviewLength(5000, 0, [1000, 4000])).toBe(5000);
    expect(resolveOverviewLength(0, 0, [-100, NaN])).toBe(0);
  });
});

describe('overviewXToTime（像素 → 时间）', () => {
  it('比例映射：中点 = 一半时间', () => {
    expect(overviewXToTime(500, 120_000, 1000)).toBe(60_000);
  });

  it('左端 = 0，右端 = 全长', () => {
    expect(overviewXToTime(0, 120_000, 1000)).toBe(0);
    expect(overviewXToTime(1000, 120_000, 1000)).toBe(120_000);
  });

  it('越界 clamp：负 x → 0，超宽 x → 全长', () => {
    expect(overviewXToTime(-50, 120_000, 1000)).toBe(0);
    expect(overviewXToTime(1300, 120_000, 1000)).toBe(120_000);
  });

  it('零长度防御 → 0', () => {
    expect(overviewXToTime(500, 0, 1000)).toBe(0);
    expect(overviewXToTime(500, -1, 1000)).toBe(0);
  });

  it('零宽度防御 → 0', () => {
    expect(overviewXToTime(500, 120_000, 0)).toBe(0);
  });

  it('非法输入 → 0', () => {
    expect(overviewXToTime(Number.NaN, 120_000, 1000)).toBe(0);
  });
});

describe('overviewTimeToX（时间 → 像素）', () => {
  it('比例映射：一半时间 = 中点', () => {
    expect(overviewTimeToX(60_000, 120_000, 1000)).toBe(500);
  });

  it('越界 clamp：负时间 → 0，超尾时间 → 满宽', () => {
    expect(overviewTimeToX(-100, 120_000, 1000)).toBe(0);
    expect(overviewTimeToX(999_999, 120_000, 1000)).toBe(1000);
  });

  it('零长度防御 → 0', () => {
    expect(overviewTimeToX(1000, 0, 1000)).toBe(0);
  });
});

describe('x ↔ time 往返一致', () => {
  it('round-trip（容差 1ms/1px）', () => {
    for (const x of [0, 137, 500, 999]) {
      const t = overviewXToTime(x, 173_456, 1000);
      expect(overviewTimeToX(t, 173_456, 1000)).toBeCloseTo(x, 5);
    }
  });
});
