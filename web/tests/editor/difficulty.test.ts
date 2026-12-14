import { describe, expect, it } from 'vitest';
import {
  OBJECT_RADIUS,
  approachFadeIn,
  approachPreempt,
  circleRadius,
  circleScale,
  clampDifficultyValue,
  clampSliderMultiplier,
  clampSliderTickRate,
  difficultyRange,
  difficultyRangeInt,
  difficultyRangeMapped,
  hitWindows,
} from '@/editor/core/difficulty';

describe('difficultyRange 单值映射', () => {
  it('d=5 映射为 0', () => {
    expect(difficultyRange(5)).toBe(0);
  });

  it('d=10 映射为 1，d=0 映射为 -1', () => {
    expect(difficultyRange(10)).toBe(1);
    expect(difficultyRange(0)).toBe(-1);
  });

  it('d=7.5 映射为 0.5', () => {
    expect(difficultyRange(7.5)).toBeCloseTo(0.5, 10);
  });
});

describe('difficultyRangeMapped 三段分段映射', () => {
  // 用 AR 的量程 (1800, 1200, 450) 验证分段语义
  it('d=5 取中点', () => {
    expect(difficultyRangeMapped(5, 1800, 1200, 450)).toBe(1200);
  });

  it('d=0 取 min 端', () => {
    expect(difficultyRangeMapped(0, 1800, 1200, 450)).toBe(1800);
  });

  it('d=10 取 max 端', () => {
    expect(difficultyRangeMapped(10, 1800, 1200, 450)).toBe(450);
  });

  it('d<5 段线性插值：d=4 → 1320', () => {
    expect(difficultyRangeMapped(4, 1800, 1200, 450)).toBeCloseTo(1320, 10);
  });

  it('d>5 段线性插值：d=7 → 900', () => {
    expect(difficultyRangeMapped(7, 1800, 1200, 450)).toBeCloseTo(900, 10);
  });
});

describe('difficultyRangeInt 截断取整', () => {
  it('正值截断等同于 floor', () => {
    // AR=9.99 → 451.5 → 451
    expect(difficultyRangeInt(9.99, 1800, 1200, 450)).toBe(451);
  });

  it('负值向零截断而非 floor（C# (int) 语义）', () => {
    // d=7.23 映射 (100,0,-100)：0 + (-100)*0.446 = -44.6 → trunc -44（floor 会给 -45）
    expect(difficultyRangeInt(7.23, 100, 0, -100)).toBe(-44);
  });
});

describe('AR → preempt / fadeIn', () => {
  it('AR=5 → preempt 1200', () => {
    expect(approachPreempt(5)).toBe(1200);
  });

  it('AR=0 → preempt 1800', () => {
    expect(approachPreempt(0)).toBe(1800);
  });

  it('AR=10 → preempt 450', () => {
    expect(approachPreempt(10)).toBe(450);
  });

  it('AR=9.5 → preempt 525（截断后整数）', () => {
    expect(approachPreempt(9.5)).toBe(525);
  });

  it('fadeIn = 400 * min(1, preempt/450)', () => {
    expect(approachFadeIn(1200)).toBe(400);
    expect(approachFadeIn(450)).toBe(400);
    expect(approachFadeIn(225)).toBe(200);
  });
});

describe('CS → scale / radius', () => {
  it('CS=5 → scale ≈ 0.5 × 1.00041', () => {
    expect(circleScale(5)).toBeCloseTo(0.5 * 1.00041, 5);
  });

  it('CS=5 → radius ≈ 64 × 0.5 × 1.00041', () => {
    expect(circleRadius(5)).toBeCloseTo(OBJECT_RADIUS * 0.5 * 1.00041, 4);
  });

  it('CS=0 → radius ≈ 54.4223', () => {
    // (1 + 0.7) / 2 × 1.00041 × 64
    expect(circleRadius(0)).toBeCloseTo(54.4223, 3);
  });

  it('CS=10 → radius ≈ 9.6039', () => {
    // (1 - 0.7) / 2 × 1.00041 × 64
    expect(circleRadius(10)).toBeCloseTo(9.6039, 3);
  });
});

describe('OD → 判定窗', () => {
  it('OD=10 → 300/100/50 窗为 19.5 / 59.5 / 99.5', () => {
    const w = hitWindows(10);
    expect(w.great).toBe(19.5);
    expect(w.ok).toBe(59.5);
    expect(w.meh).toBe(99.5);
  });

  it('OD=0 → 79.5 / 139.5 / 199.5', () => {
    const w = hitWindows(0);
    expect(w.great).toBe(79.5);
    expect(w.ok).toBe(139.5);
    expect(w.meh).toBe(199.5);
  });

  it('OD=5 → 49.5 / 99.5 / 149.5', () => {
    const w = hitWindows(5);
    expect(w.great).toBe(49.5);
    expect(w.ok).toBe(99.5);
    expect(w.meh).toBe(149.5);
  });

  it('miss 窗恒为 400，与 OD 无关', () => {
    expect(hitWindows(0).miss).toBe(400);
    expect(hitWindows(10).miss).toBe(400);
  });

  it('窗口按 floor(range) − 0.5 计算：OD=9.5 → great 22.5', () => {
    // mapped = 50 + (20-50)*0.9 = 23 → floor(23) - 0.5
    expect(hitWindows(9.5).great).toBe(22.5);
  });
});

describe('解码 clamp 规则', () => {
  it('HP/CS/OD/AR clamp 到 [0, 10]', () => {
    expect(clampDifficultyValue(-3)).toBe(0);
    expect(clampDifficultyValue(12)).toBe(10);
    expect(clampDifficultyValue(5.5)).toBe(5.5);
  });

  it('SliderMultiplier clamp 到 [0.4, 3.6]', () => {
    expect(clampSliderMultiplier(0.2)).toBe(0.4);
    expect(clampSliderMultiplier(5)).toBe(3.6);
    expect(clampSliderMultiplier(1.4)).toBe(1.4);
  });

  it('SliderTickRate clamp 到 [0.5, 8]', () => {
    expect(clampSliderTickRate(0.1)).toBe(0.5);
    expect(clampSliderTickRate(9)).toBe(8);
    expect(clampSliderTickRate(1)).toBe(1);
  });
});
