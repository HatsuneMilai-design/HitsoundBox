// Offset 语义锁定：红线时间（= 谱面 offset）↑ → 拍网格整体往后移；↓ → 前移。
// 物件（HitObject.time）与波形不受影响（网格只是显示/吸附层）。
import { describe, expect, it } from 'vitest';
import { generateGridTicks } from '@/editor/timeline/grid';

const W: [number, number] = [0, 3000];

describe('Offset 语义：红线时间 ↑ → 网格往后移；↓ → 前移', () => {
  it('time=500 → beats at 0（前伸）/500/1000/…', () => {
    const ticks = generateGridTicks(...W, [{ time: 500, beatLength: 500, meter: 4 }], 1);
    expect(ticks.map((t) => t.time)).toEqual([0, 500, 1000, 1500, 2000, 2500, 3000]);
  });
  it('Offset +100（time=600）：整体往后移 100ms', () => {
    const ticks = generateGridTicks(...W, [{ time: 600, beatLength: 500, meter: 4 }], 1);
    expect(ticks.map((t) => t.time)).toEqual([100, 600, 1100, 1600, 2100, 2600]);
  });
  it('Offset −100（time=400）：整体往前移 100ms', () => {
    const ticks = generateGridTicks(...W, [{ time: 400, beatLength: 500, meter: 4 }], 1);
    expect(ticks.map((t) => t.time)).toEqual([400, 900, 1400, 1900, 2400, 2900]);
  });
  it('首条红线之前的网格也随 Offset 移动（首段前伸 −∞ 语义）', () => {
    const before = generateGridTicks(0, 499, [{ time: 500, beatLength: 500, meter: 4 }], 1);
    const shifted = generateGridTicks(0, 499, [{ time: 600, beatLength: 500, meter: 4 }], 1);
    expect(before.map((t) => t.time)).toEqual([0]);
    expect(shifted.map((t) => t.time)).toEqual([100]);
  });
  it('小节线（meter=4）同样随 Offset 移动', () => {
    const ticks = generateGridTicks(...W, [{ time: 600, beatLength: 500, meter: 4 }], 1);
    const measure = ticks.filter((t) => t.level === 0).map((t) => t.time);
    expect(measure).toEqual([600, 2600]);
  });
});
