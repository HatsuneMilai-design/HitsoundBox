import { describe, expect, it } from 'vitest';
import {
  PREDEFINED_DIVISORS,
  colourForDivisor,
  divisorForBeatIndex,
  generateGridTicks,
  snapTimeToGridLine,
  stepDivisor,
  tickStyle,
  EDITOR_DIVISORS,
  type GridRedLine,
} from '@/editor/timeline/grid';

function red(time: number, beatLength: number, meter = 4): GridRedLine {
  return { time, beatLength, meter };
}

describe('colourForDivisor（lazer GetColourFor 语义 + OsuColour 色值）', () => {
  it('各 divisor 配色', () => {
    expect(colourForDivisor(1)).toBe('#ffffff');
    expect(colourForDivisor(2)).toBe('#ed1121'); // Red
    expect(colourForDivisor(4)).toBe('#66ccff'); // Blue
    expect(colourForDivisor(8)).toBe('#ffcc22'); // Yellow
    expect(colourForDivisor(16)).toBe('#6644cc'); // PurpleDark
    expect(colourForDivisor(3)).toBe('#8866ee'); // Purple
    expect(colourForDivisor(6)).toBe('#eeaa00'); // YellowDark
    expect(colourForDivisor(12)).toBe('#cc6600'); // YellowDarker
    expect(colourForDivisor(5)).toBe('#b3d944'); // GreenLight
    expect(colourForDivisor(7)).toBe('#b3d944');
    expect(colourForDivisor(9)).toBe('#b3d944');
  });

  it('未知 divisor 回退红（ppy default 分支）', () => {
    expect(colourForDivisor(11)).toBe('#ed1121');
  });
});

describe('divisorForBeatIndex（复刻 GetDivisorForBeatIndex 最粗匹配）', () => {
  it('predefined 集合与顺序', () => {
    expect(PREDEFINED_DIVISORS).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 16]);
  });

  it('divisor=4：0→1, 1→4, 2→2, 3→4', () => {
    expect(divisorForBeatIndex(0, 4)).toBe(1);
    expect(divisorForBeatIndex(1, 4)).toBe(4);
    expect(divisorForBeatIndex(2, 4)).toBe(2);
    expect(divisorForBeatIndex(3, 4)).toBe(4);
  });

  it('divisor=6：1→6, 2→3, 3→2, 4→3, 5→6', () => {
    expect(divisorForBeatIndex(1, 6)).toBe(6);
    expect(divisorForBeatIndex(2, 6)).toBe(3);
    expect(divisorForBeatIndex(3, 6)).toBe(2);
    expect(divisorForBeatIndex(4, 6)).toBe(3);
    expect(divisorForBeatIndex(5, 6)).toBe(6);
  });

  it('负下标按正模处理', () => {
    expect(divisorForBeatIndex(-1, 4)).toBe(4);
    expect(divisorForBeatIndex(-2, 4)).toBe(2);
  });
});

describe('generateGridTicks（单条红线分段）', () => {
  it('divisor=4 + meter=4：小节/整拍/半拍/四分拍层级与颜色', () => {
    const ticks = generateGridTicks(0, 2000, [red(0, 500)], 4);
    const byTime = new Map(ticks.map((t) => [t.time, t]));
    // 每 125ms 一根，共 17 根 [0..2000]
    expect(ticks).toHaveLength(17);
    expect(byTime.get(0)).toMatchObject({ level: 0 }); // 小节线
    expect(byTime.get(2000)).toMatchObject({ level: 0 }); // 下一小节
    expect(byTime.get(500)).toMatchObject({ level: 1, color: '#ffffff' });
    expect(byTime.get(250)).toMatchObject({ level: 2, color: '#ed1121' });
    expect(byTime.get(125)).toMatchObject({ level: 4, color: '#66ccff' });
    expect(byTime.get(375)).toMatchObject({ level: 4, color: '#66ccff' });
  });

  it('窗口裁剪：只生成 [t0,t1] 内的 tick', () => {
    const ticks = generateGridTicks(100, 400, [red(0, 500)], 4);
    expect(ticks.map((t) => t.time)).toEqual([125, 250, 375]);
  });

  it('tick 按时间升序', () => {
    const ticks = generateGridTicks(-300, 800, [red(0, 500)], 2);
    for (let i = 1; i < ticks.length; i++) expect(ticks[i].time).toBeGreaterThan(ticks[i - 1].time);
  });

  it('meter=3：每 3 拍一条小节线', () => {
    const ticks = generateGridTicks(0, 3000, [red(0, 500, 3)], 1);
    const measures = ticks.filter((t) => t.level === 0).map((t) => t.time);
    expect(measures).toEqual([0, 1500, 3000]);
  });

  it('divisor=3：1/3 与 2/3 为紫色', () => {
    const ticks = generateGridTicks(0, 500, [red(0, 500)], 3);
    const byTime = new Map(ticks.map((t) => [Math.round(t.time * 1e6), t]));
    const third = (500 * 1e6) / 3;
    expect(byTime.get(Math.round(third))?.color).toBe('#8866ee');
    expect(byTime.get(Math.round(2 * third))?.color).toBe('#8866ee');
  });

  it('负时间延伸：红线前的拍点也生成', () => {
    const ticks = generateGridTicks(-600, 0, [red(0, 500)], 1);
    expect(ticks.map((t) => t.time)).toEqual([-500, 0].filter((t) => t >= -600).concat());
    expect(ticks[0].time).toBe(-500);
    expect(ticks[0].level).toBe(1);
    expect(ticks[ticks.length - 1]).toMatchObject({ time: 0, level: 0 });
  });
});

describe('generateGridTicks（多红线分段）', () => {
  it('各自 beatLength 分段，边界 tick 归下一段', () => {
    const ticks = generateGridTicks(0, 3000, [red(0, 500), red(1000, 300)], 1);
    // 第一段：0, 500（1000 归第二段）；第二段：1000, 1300, 1600, ..., 2800
    const times = ticks.map((t) => t.time);
    expect(times).toContain(500);
    expect(times).toContain(1300);
    expect(times.filter((t) => t === 1000)).toHaveLength(1);
    expect(times).not.toContain(1500); // 旧网格不延伸过第二红线
    expect(times.filter((t) => t < 1000)).toEqual([0, 500]); // 第二段不回溯过自身起点
  });

  it('meter 变化处分小节', () => {
    const ticks = generateGridTicks(0, 2000, [red(0, 500, 4), red(2000, 250, 3)], 1);
    const measures = ticks.filter((t) => t.level === 0).map((t) => t.time);
    expect(measures).toEqual([0, 2000]); // 第一段小节 @0（@2000 归第二段），第二段 @2000（meter3 → 下一小节 2750 超出窗口）
  });
});

describe('generateGridTicks（退化输入）', () => {
  it('无红线：用默认 1000ms/4 网格', () => {
    const ticks = generateGridTicks(0, 2000, [], 1);
    expect(ticks.map((t) => t.time)).toEqual([0, 1000, 2000]);
    expect(ticks.map((t) => t.level)).toEqual([0, 1, 1]); // meter4 → 小节在 0（下一节 4000 出窗）
  });

  it('空窗口返回空数组', () => {
    expect(generateGridTicks(500, 100, [red(0, 500)], 4)).toEqual([]);
  });

  it('非法 beatLength 的段被跳过', () => {
    expect(generateGridTicks(0, 1000, [red(0, 0)], 4)).toEqual([]);
    expect(generateGridTicks(0, 1000, [red(0, Number.NaN)], 4)).toEqual([]);
  });
});

describe('stepDivisor（2026-10-08 Ctrl+滚轮切节奏细分；lazer BindableBeatDivisor.SelectNext / SelectPrevious）', () => {
  it('+1 = 下一档（更细），-1 = 上一档（更粗），按 EDITOR_DIVISORS 顺序', () => {
    expect(stepDivisor(4, 1)).toBe(5);
    expect(stepDivisor(5, 1)).toBe(6);
    expect(stepDivisor(6, 1)).toBe(7);
    expect(stepDivisor(8, 1)).toBe(9);
    expect(stepDivisor(9, 1)).toBe(12);
    expect(stepDivisor(4, -1)).toBe(3);
    expect(stepDivisor(1, 1)).toBe(2);
    expect(stepDivisor(12, 1)).toBe(16);
  });

  it('两端停住不循环（lazer：没有下一档则保持）', () => {
    expect(stepDivisor(EDITOR_DIVISORS[EDITOR_DIVISORS.length - 1], 1)).toBe(16);
    expect(stepDivisor(1, -1)).toBe(1);
  });

  it('多步：一次滚多格按步数走，越界钳到端点', () => {
    expect(stepDivisor(2, 3)).toBe(5);
    expect(stepDivisor(8, -10)).toBe(1);
  });

  it('当前值不在列表里（谱面自带 10 / 24 / 32 等）：上一档 = 最近的更小值，下一档 = 最近的更大值', () => {
    expect(stepDivisor(10, 1)).toBe(12);
    expect(stepDivisor(10, -1)).toBe(9);
    expect(stepDivisor(24, -1)).toBe(16);
    expect(stepDivisor(32, -1)).toBe(16);
  });

  it('0 步原样', () => {
    expect(stepDivisor(4, 0)).toBe(4);
  });
});

describe('snapTimeToGridLine（2026-10-14 时间轴拖尾折返的指针吸附；lazer FindSnappedPositionAndTime 语义）', () => {
  it('吸附到所在段红线的最近细分线（divisor=4 → 每 125ms）', () => {
    const reds = [red(0, 500)];
    expect(snapTimeToGridLine(1024, reds, 4)).toBe(1000);
    expect(snapTimeToGridLine(1150, reds, 4)).toBe(1125);
    expect(snapTimeToGridLine(0, reds, 4)).toBe(0);
  });

  it('四舍五入取最近线（半格向上）', () => {
    const reds = [red(0, 500)];
    expect(snapTimeToGridLine(1062.5, reds, 4)).toBe(1125);
    expect(snapTimeToGridLine(1062, reds, 4)).toBe(1000);
  });

  it('多红线：取时间 ≤ t 的最后一条为当前段（第一段延伸到 −∞）', () => {
    const reds = [red(1000, 500), red(2000, 250)];
    expect(snapTimeToGridLine(1500, reds, 4)).toBe(1500);
    expect(snapTimeToGridLine(2000, reds, 4)).toBe(2000);
    expect(snapTimeToGridLine(2250, reds, 4)).toBe(2250);
    // 2000 之后按 beatLength 250 / 4 = 62.5 步进
    expect(snapTimeToGridLine(2260, reds, 4)).toBe(2250);
  });

  it('红线之前（负侧）按第一条红线向前推网格', () => {
    const reds = [red(0, 500)];
    expect(snapTimeToGridLine(-400, reds, 4)).toBe(-375);
    expect(snapTimeToGridLine(-1000, reds, 4)).toBe(-1000);
  });

  it('退化输入原样返回：空红线 / 非法 beatLength / divisor < 1 / 非有限时间', () => {
    expect(snapTimeToGridLine(1234, [], 4)).toBe(1234);
    expect(snapTimeToGridLine(1234, [red(0, 0)], 4)).toBe(1234);
    expect(snapTimeToGridLine(1234, [red(0, Number.NaN)], 4)).toBe(1234);
    expect(snapTimeToGridLine(1234, [red(0, 500)], 0)).toBe(1234);
    expect(snapTimeToGridLine(Number.NaN, [red(0, 500)], 4)).toBeNaN();
    expect(snapTimeToGridLine(Number.POSITIVE_INFINITY, [red(0, 500)], 4)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('tickStyle（osu! stable 风格底部对齐阶梯：大白/小白/红/蓝线清晰分层）', () => {
  it('高度比例（从底边向上）：大白线 1；1/1 = 0.62；1/2 = 0.42；1/3、1/4 = 0.26；1/6、1/8 = 0.18；更细 = 0.14', () => {
    expect(tickStyle(0).heightFrac).toBe(1);
    expect(tickStyle(1).heightFrac).toBe(0.62);
    expect(tickStyle(2).heightFrac).toBe(0.42);
    expect(tickStyle(3).heightFrac).toBe(0.26);
    expect(tickStyle(4).heightFrac).toBe(0.26);
    expect(tickStyle(6).heightFrac).toBe(0.18);
    expect(tickStyle(8).heightFrac).toBe(0.18);
    expect(tickStyle(12).heightFrac).toBe(0.14);
    expect(tickStyle(16).heightFrac).toBe(0.14);
  });

  it('粗细：大白线最粗，小白线、红线、蓝线逐级变细，1/6 及更细保持 1px', () => {
    expect(tickStyle(0).width).toBeGreaterThan(tickStyle(1).width);
    expect(tickStyle(1).width).toBeGreaterThan(tickStyle(2).width);
    expect(tickStyle(2).width).toBeGreaterThan(tickStyle(4).width);
    expect(tickStyle(4).width).toBeGreaterThan(tickStyle(8).width);
    expect(tickStyle(8).width).toBe(tickStyle(16).width);
  });

  it('透明度：在 0.4–0.95 区间内随级别单调递减，大白线最实', () => {
    for (const level of [0, 1, 2, 3, 4, 6, 8, 12, 16]) {
      const a = tickStyle(level).alpha;
      expect(a, String(level)).toBeGreaterThanOrEqual(0.4);
      expect(a, String(level)).toBeLessThanOrEqual(0.95);
    }
    expect(tickStyle(0).alpha).toBeGreaterThan(tickStyle(1).alpha);
    expect(tickStyle(1).alpha).toBeGreaterThan(tickStyle(2).alpha);
    expect(tickStyle(2).alpha).toBeGreaterThan(tickStyle(4).alpha);
    expect(tickStyle(4).alpha).toBeGreaterThan(tickStyle(8).alpha);
    expect(tickStyle(8).alpha).toBeGreaterThan(tickStyle(16).alpha);
  });
});

describe('generateGridTicks 极端拍长防护', () => {
  it('极小 beatLength 不会生成海量 tick（直接跳过该段）', () => {
    expect(generateGridTicks(0, 6000, [{ time: 0, beatLength: 0.001, meter: 4 }], 4)).toEqual([]);
    expect(generateGridTicks(0, 6000, [{ time: 0, beatLength: 1, meter: 4 }], 4).length).toBeLessThan(30000);
  });
});

it('uses the first segment before its start and the last same-time red line at the boundary', async () => {
  const { activeRedLineIndex, snapTimeToGridLine } = await import('@/editor/timeline/grid');
  const reds = [100, 400, 400, 900].map((time, i) => ({ time, beatLength: 100 + i * 100, meter: 4 }));
  expect(activeRedLineIndex(0, reds)).toBe(0);
  expect(activeRedLineIndex(399, reds)).toBe(0);
  expect(activeRedLineIndex(400, reds)).toBe(2);
  expect(snapTimeToGridLine(552, reds, 1)).toBe(700);
});
