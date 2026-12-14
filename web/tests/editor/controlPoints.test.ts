import { describe, expect, it } from 'vitest';
import type { TimingPointRow } from '@/editor/beatmap/types';
import { ControlPoints } from '@/editor/beatmap/controlPoints';

function row(time: number, beatLength: number, overrides: Partial<TimingPointRow> = {}): TimingPointRow {
  return {
    time,
    beatLength,
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 0,
    uninherited: beatLength > 0,
    effects: 0,
    ...overrides,
  };
}

// 公共 fixture：120BPM 红线 → SV0.5 绿线 → 240BPM 红线(3/4) → SV1 绿线 → SV2 绿线(kiai)
function makeControlPoints(): ControlPoints {
  return new ControlPoints([
    row(0, 500, { effects: 1 }),
    row(1000, -200, { sampleSet: 'soft', volume: 55 }),
    row(2000, 250, { meter: 3 }),
    row(3000, -100),
    row(4000, -50, { effects: 1 }),
  ]);
}

describe('timingPointAt（红线查询）', () => {
  const cps = makeControlPoints();

  it('取最后一个 ≤t 的红线', () => {
    expect(cps.timingPointAt(1500).beatLength).toBe(500);
    expect(cps.timingPointAt(2000).beatLength).toBe(250);
  });

  it('t 早于所有红线时回退到第一条红线', () => {
    expect(cps.timingPointAt(-5).time).toBe(0);
    expect(cps.timingPointAt(-5).beatLength).toBe(500);
  });

  it('meter 跟随红线：t=2500 → 3，t=500 → 4', () => {
    expect(cps.timingPointAt(2500).meter).toBe(3);
    expect(cps.timingPointAt(500).meter).toBe(4);
  });

  it('无红线时回退默认（beatLength=1000, meter=4）', () => {
    const empty = new ControlPoints([row(500, -200)]);
    expect(empty.timingPointAt(0).beatLength).toBe(1000);
    expect(empty.timingPointAt(0).meter).toBe(4);
    expect(empty.timingPointAt(99999).beatLength).toBe(1000);
  });
});

describe('timingPointAfter', () => {
  const cps = makeControlPoints();

  it('返回严格大于 t 的第一条红线', () => {
    expect(cps.timingPointAfter(0)?.time).toBe(2000);
    expect(cps.timingPointAfter(1999)?.time).toBe(2000);
  });

  it('之后没有红线时返回 null', () => {
    expect(cps.timingPointAfter(2000)).toBeNull();
    expect(cps.timingPointAfter(9999)).toBeNull();
  });
});

describe('svAt（绿线查询）', () => {
  const cps = makeControlPoints();

  it('取最后一个 ≤t 的绿线，SV = -100/beatLength', () => {
    expect(cps.svAt(1000)).toBe(0.5);
    expect(cps.svAt(4000)).toBe(2);
  });

  it('t 早于所有绿线时回退 1（无首行回退）', () => {
    expect(cps.svAt(999)).toBe(1);
    expect(cps.svAt(-100)).toBe(1);
  });

  it('红线把 SV 重置为 1（ppy flushPendingPoints：红线创建 SV=1 的难度点）', () => {
    // 见 ppy fixture timingpoint-speedmultiplier-reset.osu / TestTimingPointResetsSpeedMultiplier。
    expect(cps.svAt(1999)).toBe(0.5);
    expect(cps.svAt(2000)).toBe(1);
    expect(cps.svAt(2999)).toBe(1);
    expect(cps.svAt(3000)).toBe(1);
  });

  it('同刻红绿行：绿行赢 SV/样本/kiai（与文件序无关），首条红线赢 timing', () => {
    // ppy fixture overlapping-control-points.osu 的两组等时排列。
    const redThenGreen = new ControlPoints([
      row(0, 500, { sampleSet: 'soft', effects: 0 }),
      row(0, -66.6666666666667, { sampleSet: 'drum', effects: 1 }),
    ]);
    const greenThenRed = new ControlPoints([
      row(0, -66.6666666666667, { sampleSet: 'drum', effects: 1 }),
      row(0, 500, { sampleSet: 'soft', effects: 0 }),
    ]);
    for (const c of [redThenGreen, greenThenRed]) {
      expect(c.svAt(0)).toBeCloseTo(1.5, 5);
      expect(c.kiaiAt(0)).toBe(true);
      expect(c.samplePointAt(0).sampleSet).toBe('drum');
      expect(c.timingPointAt(0).beatLength).toBe(500);
    }
  });

  it('SV clamp 到 [0.1, 10]', () => {
    const extreme = new ControlPoints([row(0, -5), row(1000, -2000)]);
    expect(extreme.svAt(0)).toBe(10);
    expect(extreme.svAt(1000)).toBe(0.1);
  });

  it('beatLength 为 NaN 时 SV=1（复刻比较全 false 的稳定语义）', () => {
    const nan = new ControlPoints([row(0, Number.NaN, { uninherited: false })]);
    expect(nan.svAt(0)).toBe(1);
  });
});

describe('kiaiAt', () => {
  const cps = makeControlPoints();

  it('取最后一个 ≤t 的行（不分红绿）的 effects bit0', () => {
    expect(cps.kiaiAt(500)).toBe(true);
    expect(cps.kiaiAt(1500)).toBe(false);
    expect(cps.kiaiAt(4500)).toBe(true);
  });

  it('t 早于所有行时为 false', () => {
    expect(cps.kiaiAt(-1)).toBe(false);
  });

  it('effects 仅含 omitFirstBarLine(bit3) 时不是 kiai', () => {
    const c = new ControlPoints([row(0, 500, { effects: 8 })]);
    expect(c.kiaiAt(0)).toBe(false);
  });
});

describe('samplePointAt', () => {
  const cps = makeControlPoints();

  it('取最后一个 ≤t 的行给出 sampleSet/sampleIndex/volume', () => {
    const s = cps.samplePointAt(1500);
    expect(s.sampleSet).toBe('soft');
    expect(s.volume).toBe(55);
    expect(s.sampleIndex).toBe(0);
  });

  // 2026-10-09 用户反馈：老图红绿线音量写成 0（stable 编辑器 bug 显示为 0），stable 实际按最低 5% 播放；
  // 原先回退 General.SampleVolume（默认 100）= 当成最大音量。General.SampleVolume 只在那行没写音量字段时用（解析器处理）。
  it('volume=0 按 stable 最低 5% 播放，不回退 General.SampleVolume', () => {
    const s = cps.samplePointAt(2500, { sampleSet: 'drum', sampleVolume: 80 });
    expect(s.volume).toBe(5);
  });

  it('音量限制在 5–100：1–4 也按 5%，范围内原样', () => {
    const c = new ControlPoints([row(0, 500, { volume: 3 }), row(1000, -100, { volume: 5 }), row(2000, -100, { volume: 70 }), row(3000, -100, { volume: 100 })]);
    expect(c.samplePointAt(0).volume).toBe(5);
    expect(c.samplePointAt(1000).volume).toBe(5);
    expect(c.samplePointAt(2000).volume).toBe(70);
    expect(c.samplePointAt(3000).volume).toBe(100);
  });

  it('t 早于所有行时回退到第一行（第一行音量 0 → 5%）', () => {
    const s = cps.samplePointAt(-5, { sampleSet: 'normal', sampleVolume: 100 });
    expect(s.sampleSet).toBe('normal');
    expect(s.volume).toBe(5);
  });

  it('无任何行时使用 General 兜底（默认 normal / 100）', () => {
    const empty = new ControlPoints([]);
    expect(empty.samplePointAt(0)).toEqual({ sampleSet: 'normal', sampleIndex: 0, volume: 100 });
    expect(empty.samplePointAt(0, { sampleSet: 'soft', sampleVolume: 60 })).toEqual({
      sampleSet: 'soft',
      sampleIndex: 0,
      volume: 60,
    });
  });

  it('sampleIndex 透传（自定义槽）', () => {
    const c = new ControlPoints([row(0, 500, { sampleIndex: 3 })]);
    expect(c.samplePointAt(0).sampleIndex).toBe(3);
  });
});

describe('snapTime（拍吸附，复刻 GetClosestSnappedTime）', () => {
  it('按 divisor 细分吸附到最近拍点', () => {
    const c = new ControlPoints([row(0, 500)]);
    expect(c.snapTime(130, 4)).toBe(125);
    expect(c.snapTime(190, 4)).toBe(250);
    expect(c.snapTime(300, 2)).toBe(250);
  });

  it('恰好半拍时向远离零方向取整', () => {
    const c = new ControlPoints([row(0, 500)]);
    expect(c.snapTime(250, 1)).toBe(500);
  });

  it('t<0 时按 max(t,0) 参与计算', () => {
    const c = new ControlPoints([row(0, 500)]);
    expect(c.snapTime(-50, 4)).toBe(0);
  });

  it('snapped<0 时 += beatLength 回到正时间', () => {
    // 红线 @250(bl500) 与 @400：t=0 → beats=-0.5 → roundAway=-1 → snapped=-250 → +500 = 250
    const c = new ControlPoints([row(250, 500), row(400, 500)]);
    expect(c.snapTime(0, 1)).toBe(250);
  });

  it('t 之后紧贴的下一条红线更近时吸到该红线', () => {
    // 红 @0(bl500) 与 @250(bl250)：t=240 div1 → 网格吸到 0，但红线 250 更近
    const c = new ControlPoints([row(0, 500), row(250, 250)]);
    expect(c.snapTime(240, 1)).toBe(250);
  });

  it('网格吸附比下一条红线更近时仍用网格', () => {
    const c = new ControlPoints([row(0, 500), row(1000, 500)]);
    expect(c.snapTime(110, 4)).toBe(125);
  });

  it('referenceTime 改变红线查找基准（ppy GetClosestSnappedTime 第三参）', () => {
    // 红 @0(bl500) 与 @800(bl250)：t=900 默认用 @800 的网格 → 800；
    // referenceTime=0 时用 @0 的网格 → 1000。
    const c = new ControlPoints([row(0, 500), row(800, 250)]);
    expect(c.snapTime(900, 1)).toBe(800);
    expect(c.snapTime(900, 1, 0)).toBe(1000);
  });

  it('referenceTime 存在时跳过「下一红线更近」检查', () => {
    // 红 @0(bl500) 与 @250(bl250)：t=240 div1 默认吸到红线 250；
    // 传 referenceTime 后只按网格 → 0。
    const c = new ControlPoints([row(0, 500), row(250, 250)]);
    expect(c.snapTime(240, 1)).toBe(250);
    expect(c.snapTime(240, 1, 240)).toBe(0);
  });

  it('referenceTime 省略时行为与原来一致', () => {
    const c = new ControlPoints([row(0, 500)]);
    expect(c.snapTime(130, 4, undefined)).toBe(125);
  });
});

describe('行集合的维护', () => {
  it('add 保持按 time 有序', () => {
    const c = new ControlPoints([]);
    c.add(row(2000, 250));
    c.add(row(0, 500));
    c.add(row(1000, -200));
    expect(c.rows.map((r) => r.time)).toEqual([0, 1000, 2000]);
  });

  it('remove 按引用移除，返回是否找到', () => {
    const r = row(0, 500);
    const c = new ControlPoints([r]);
    expect(c.remove(r)).toBe(true);
    expect(c.rows).toHaveLength(0);
    expect(c.remove(r)).toBe(false);
  });
});
