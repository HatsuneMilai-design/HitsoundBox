// 细分线快速加红 / 绿线（2026-10-09 用户要求：光标停在节奏细分线下方弹出 + 小浮窗，在这条线上快速加红线 / 绿线）。
// 纯逻辑：最近细分线拾取、新线参数（沿用当前位置的设置）、同类线去重、+ 的纵向位置。

import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { createCircle } from '@/editor/objects/hitObject';
import type { GridTick } from '@/editor/timeline/grid';
import {
  buildQuickTimingRow,
  existingTimingAt,
  nearestTick,
  pickQuickTarget,
  QUICK_ADD_GAP_PX,
  QUICK_ADD_TOLERANCE_PX,
  quickMatchMs,
  quickTimingState,
} from '@/editor/timeline/quickTiming';

function row(time: number, beatLength: number, over: Partial<TimingPointRow> = {}): TimingPointRow {
  return {
    time,
    beatLength,
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 60,
    uninherited: beatLength > 0,
    effects: 0,
    ...over,
  };
}

function beatmapWith(rows: TimingPointRow[]) {
  const data = createEmptyBeatmapData();
  data.timingPoints = rows;
  return new EditorBeatmap(data);
}

describe('nearestTick', () => {
  const ticks: GridTick[] = [
    { time: 1000, level: 0, color: '#fff' },
    { time: 1125, level: 8, color: '#fc2' },
    { time: 1250, level: 4, color: '#6cf' },
  ];
  const toX = (t: number) => (t - 1000) / 2; // 1000ms → 0px，每 px 2ms

  it('左右容差内取最近的那条', () => {
    expect(nearestTick(ticks, 61, toX, 5)?.time).toBe(1125); // 1125 → 62.5px
    expect(nearestTick(ticks, 2, toX, 5)?.time).toBe(1000);
  });

  it('2026-10-09 用户反馈「触发范围小」：默认容差 10px，离线 9px 仍算停在线上；「+」离时间轴下边缘 6px', () => {
    expect(QUICK_ADD_TOLERANCE_PX).toBe(10);
    expect(nearestTick(ticks, 9, toX, QUICK_ADD_TOLERANCE_PX)?.time).toBe(1000);
    expect(nearestTick(ticks, 53.5, toX, QUICK_ADD_TOLERANCE_PX)?.time).toBe(1125);
    expect(QUICK_ADD_GAP_PX).toBe(6);
  });

  it('容差外 / 空列表 → null', () => {
    expect(nearestTick(ticks, 30, toX, 5)).toBeNull();
    expect(nearestTick([], 0, toX, 5)).toBeNull();
  });
});

describe('buildQuickTimingRow', () => {
  it('绿线：SV / 音效组 / 序号 / 音量 / kiai 沿用当前生效的那条，拍号取当前红线；取整到毫秒', () => {
    const bm = beatmapWith([
      row(0, 500, { meter: 3 }),
      row(800, -50, { sampleSet: 'soft', sampleIndex: 2, volume: 40, effects: 1 }),
    ]);
    const g = buildQuickTimingRow(bm, 'green', 1166.667);
    expect(g).toEqual({
      time: 1167,
      beatLength: -50,
      meter: 3,
      sampleSet: 'soft',
      sampleIndex: 2,
      volume: 40,
      uninherited: false,
      effects: 1,
    });
  });

  it('绿线：这条细分线上正好有物件（±2ms）→ 对齐到物件时间', () => {
    const bm = beatmapWith([row(0, 500)]);
    bm.addObject(createCircle({ x: 0, y: 0, time: 1166 }));
    expect(buildQuickTimingRow(bm, 'green', 1166.667).time).toBe(1166);
  });

  it('绿线：当前生效的是红线 → SV 1.0（beatLength -100）', () => {
    const bm = beatmapWith([row(0, 500, { sampleSet: 'drum', volume: 70 })]);
    const g = buildQuickTimingRow(bm, 'green', 1000);
    expect(g.beatLength).toBe(-100);
    expect(g.sampleSet).toBe('drum');
    expect(g.volume).toBe(70);
  });

  it('红线：放在细分线的精确时间；BPM / 拍号沿用当前红线；音效设置沿用当前生效；去掉「省略首小节线」位', () => {
    const bm = beatmapWith([
      row(0, 375, { meter: 4, effects: 8 }),
      row(500, -80, { sampleSet: 'soft', sampleIndex: 3, volume: 55, effects: 1 }),
    ]);
    const r = buildQuickTimingRow(bm, 'red', 1125.5);
    expect(r).toEqual({
      time: 1125.5,
      beatLength: 375,
      meter: 4,
      sampleSet: 'soft',
      sampleIndex: 3,
      volume: 55,
      uninherited: true,
      effects: 1,
    });
  });

  it('谱面还没有任何红绿线 → 默认 1000ms / 4 拍、SV 1.0、音效组取谱面默认', () => {
    const bm = beatmapWith([]);
    bm.data.general.sampleSet = 'soft';
    expect(buildQuickTimingRow(bm, 'red', 0)).toMatchObject({ beatLength: 1000, meter: 4, sampleSet: 'soft', uninherited: true });
    expect(buildQuickTimingRow(bm, 'green', 0)).toMatchObject({ beatLength: -100, meter: 4, sampleSet: 'soft', uninherited: false });
  });
});

describe('existingTimingAt', () => {
  it('同类线 ±1ms 内已存在 → 返回那条；另一类不算', () => {
    const rows = [row(0, 500), row(1000, -100)];
    expect(existingTimingAt(rows, 'green', 1000.4)).toBe(rows[1]);
    expect(existingTimingAt(rows, 'red', 1000)).toBeNull();
    expect(existingTimingAt(rows, 'red', 0.5)).toBe(rows[0]);
    expect(existingTimingAt(rows, 'green', 1002)).toBeNull();
  });
});

describe('quickTimingState（2026-10-09 用户追加：这条细分线上已有线 → + 变成 −，可以删掉它）', () => {
  it('分别报这条细分线上已有的红线 / 绿线（绿线按「新线会落的时间」认：对齐物件或取整）', () => {
    const bm = beatmapWith([row(0, 500), row(1000, 500), row(1167, -100)]);
    bm.addObject(createCircle({ x: 0, y: 0, time: 1500 }));
    expect(quickTimingState(bm, 1000).red?.time).toBe(1000);
    expect(quickTimingState(bm, 1000).green).toBeNull();
    const s = quickTimingState(bm, 1166.667);
    expect(s.red).toBeNull();
    expect(s.green?.time).toBe(1167);
    expect(quickTimingState(bm, 1250)).toEqual({ red: null, green: null });
  });

  it('红绿同时在 → 两条都报', () => {
    const bm = beatmapWith([row(1000, 500), row(1000, -80)]);
    const s = quickTimingState(bm, 1000);
    expect(s.red?.time).toBe(1000);
    expect(s.green?.time).toBe(1000);
  });
});

describe('按屏幕距离认「这条细分线上的线」（2026-10-09 用户反馈：有绿线的地方还显示 +）', () => {
  // 绿线常放在物件上，物件可能偏离网格几毫秒：屏幕上重合，原先 ±1ms 判定认不出 → 显示 +、还会加出重叠的线。
  it('quickMatchMs：4px 换算成毫秒，但不超过细分线间距的一半（不碰到隔壁那条），至少 1ms', () => {
    expect(quickMatchMs(0.5, 100)).toBe(8); // 4px ÷ 0.5px/ms
    expect(quickMatchMs(0.5, 10)).toBeLessThan(5);
    expect(quickMatchMs(100, 100)).toBe(1);
  });

  it('偏离细分线几毫秒的绿线（屏幕上重合）也认得出 → −；默认（不传范围）仍是精确判定', () => {
    const bm = beatmapWith([row(0, 500), row(1162, -80)]);
    bm.addObject(createCircle({ x: 0, y: 0, time: 1162 }));
    expect(quickTimingState(bm, 1166.667).green).toBeNull();
    expect(quickTimingState(bm, 1166.667, 8).green?.time).toBe(1162);
  });

  it('红线同理；范围内有两条取离细分线最近的', () => {
    const bm = beatmapWith([row(0, 500), row(1003, 500), row(1250, -100), row(1255, -90)]);
    expect(quickTimingState(bm, 1000, 6).red?.time).toBe(1003);
    expect(quickTimingState(bm, 1252, 6).green?.time).toBe(1250);
    expect(existingTimingAt(bm.controlPoints.rows, 'green', 1254, 6)?.time).toBe(1255);
  });

  it('新加绿线对齐物件也按这个范围：物件偏离细分线 4ms 仍对齐到物件', () => {
    const bm = beatmapWith([row(0, 500)]);
    bm.addObject(createCircle({ x: 0, y: 0, time: 1163 }));
    expect(buildQuickTimingRow(bm, 'green', 1166.667).time).toBe(1167);
    expect(buildQuickTimingRow(bm, 'green', 1166.667, 8).time).toBe(1163);
  });
});

describe('pickQuickTarget（2026-10-09 用户定：− 只对准红绿线本身，不看细分线——有些图的绿线错开了网格）', () => {
  const toX = (t: number) => t / 2; // 每 px 2ms
  const ticks: GridTick[] = [
    { time: 1000, level: 0, color: '#fff' },
    { time: 1250, level: 4, color: '#6cf' },
    { time: 1500, level: 0, color: '#fff' },
  ];
  const lines = (rs: TimingPointRow[]) => rs.map((r) => ({ row: r, x: toX(r.time) }));

  it('光标离红 / 绿线 4px 内 → −，对准那条线（错开网格的绿线也一样）', () => {
    const g = row(1100, -80); // x 550，不在任何细分线上
    const hit = pickQuickTarget(552, lines([row(0, 500), g]), ticks, toX, QUICK_ADD_TOLERANCE_PX);
    expect(hit).toEqual({ mode: 'remove', time: 1100, x: 550, red: null, green: g });
  });

  it('同一时刻红绿都在 → 两条都给；离得远的同类线不算', () => {
    const r = row(1500, 500);
    const g = row(1500, -100);
    const hit = pickQuickTarget(749, lines([r, g, row(1530, -90)]), ticks, toX, QUICK_ADD_TOLERANCE_PX);
    expect(hit).toMatchObject({ mode: 'remove', time: 1500, red: r, green: g });
  });

  it('细分线上正好有线 → −（线优先）；两条绿线挨着 → 取离光标近的', () => {
    const g = row(1250, -100);
    expect(pickQuickTarget(625, lines([g]), ticks, toX, QUICK_ADD_TOLERANCE_PX)).toMatchObject({ mode: 'remove', green: g });
    const a = row(1100, -100);
    const b = row(1104, -90); // 相距 2px
    expect(pickQuickTarget(553, lines([a, b]), ticks, toX, QUICK_ADD_TOLERANCE_PX)).toMatchObject({ green: b });
  });

  it('附近没有线 → 吸附到细分线出 +；都不在范围 / 细分线在 0 之前 → null', () => {
    expect(pickQuickTarget(620, lines([row(1100, -80)]), ticks, toX, QUICK_ADD_TOLERANCE_PX)).toEqual({ mode: 'add', time: 1250, x: 625 });
    expect(pickQuickTarget(580, lines([]), ticks, toX, QUICK_ADD_TOLERANCE_PX)).toBeNull();
    expect(pickQuickTarget(-2, lines([]), [{ time: -10, level: 0, color: '#fff' }], toX, QUICK_ADD_TOLERANCE_PX)).toBeNull();
  });

  it('光标停在已有红/绿线的细分线旁 5–10px 内，吸附到该细分线后仍出 − 而不是 +', () => {
    const g = row(1250, -100); // tick x = 625；光标在 x = 632（距线 7px > 4px，仍在 10px 细分线容差内）
    expect(pickQuickTarget(632, lines([g]), ticks, toX, QUICK_ADD_TOLERANCE_PX)).toEqual({
      mode: 'remove',
      time: 1250,
      x: 625,
      red: null,
      green: g,
    });
    const slightlyOffGreen = row(1254, -80); // 绿线偏离细分线 2px（<= 4px），光标在 x = 619（距细分线 6px）
    expect(pickQuickTarget(619, lines([slightlyOffGreen]), ticks, toX, QUICK_ADD_TOLERANCE_PX)).toEqual({
      mode: 'remove',
      time: 1254,
      x: 627,
      red: null,
      green: slightlyOffGreen,
    });
  });
});
