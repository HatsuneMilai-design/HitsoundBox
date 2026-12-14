// 选中环精灵（2026-10-11 全选卡顿，参考 lazer 每物件一个固定尺寸 RingPiece）：同尺寸只描边一次，之后盖章。

import { describe, expect, it } from 'vitest';
import { SELECTION_BLUE, SELECTION_RING } from '@/editor/playfield/objectRenderer';
import { SelectionRingSprites, type RingSpriteCanvas } from '@/editor/playfield/selectionRingSprite';

type Call = { m: string; args: unknown[]; strokeStyle?: unknown; lineWidth?: unknown; dash?: unknown };

function fakeCanvasFactory() {
  const made: { px: number; calls: Call[] }[] = [];
  const create = (px: number): RingSpriteCanvas => {
    const calls: Call[] = [];
    made.push({ px, calls });
    let dash: number[] = [];
    const ctx = {
      strokeStyle: '' as unknown,
      lineWidth: 0 as unknown,
      setTransform: (...args: unknown[]) => calls.push({ m: 'setTransform', args }),
      beginPath: () => calls.push({ m: 'beginPath', args: [] }),
      arc: (...args: unknown[]) => calls.push({ m: 'arc', args }),
      setLineDash: (d: number[]) => { dash = d; },
      stroke() { calls.push({ m: 'stroke', args: [], strokeStyle: this.strokeStyle, lineWidth: this.lineWidth, dash }); },
    };
    return { width: px, height: px, getContext: () => ctx as unknown as CanvasRenderingContext2D };
  };
  return { made, create };
}

function targetCtx(scale: number) {
  const draws: number[][] = [];
  const ctx = {
    getTransform: () => ({ a: scale, b: 0 }),
    drawImage: (_img: unknown, ...args: number[]) => draws.push(args),
  } as unknown as CanvasRenderingContext2D;
  return { ctx, draws };
}

describe('SelectionRingSprites', () => {
  it('精灵按选中环规格描边一次：半径 ×1.2、线宽 2、虚线 [6, 4]、选中蓝', () => {
    const f = fakeCanvasFactory();
    const sprites = new SelectionRingSprites(f.create);
    const { ctx } = targetCtx(2);
    sprites.draw(ctx, 100, 100, 30);
    expect(f.made).toHaveLength(1);
    const arc = f.made[0].calls.find((c) => c.m === 'arc')!;
    expect(arc.args[2]).toBeCloseTo(30 * SELECTION_RING.radiusFactor);
    const stroke = f.made[0].calls.find((c) => c.m === 'stroke')!;
    expect(stroke.strokeStyle).toBe(SELECTION_BLUE);
    expect(stroke.lineWidth).toBe(SELECTION_RING.lineWidth);
    expect(stroke.dash).toEqual([...SELECTION_RING.dash]);
  });

  it('同半径同缩放：只画一次精灵，之后每个节点只 drawImage（以节点为中心）', () => {
    const f = fakeCanvasFactory();
    const sprites = new SelectionRingSprites(f.create);
    const { ctx, draws } = targetCtx(2);
    for (let i = 0; i < 500; i++) sprites.draw(ctx, i, 50, 30);
    expect(f.made).toHaveLength(1);
    expect(draws).toHaveLength(500);
    const [x, y, w, h] = draws[10];
    expect(w).toBe(h);
    expect(x + w / 2).toBeCloseTo(10);
    expect(y + h / 2).toBeCloseTo(50);
    expect(w).toBeGreaterThan(2 * 30 * SELECTION_RING.radiusFactor); // 含线宽余量，环不被裁
  });

  it('缩放 / 半径变化时重画对应尺寸（窗口缩放、DPR、CS 改变），且缓存有上限', () => {
    const f = fakeCanvasFactory();
    const sprites = new SelectionRingSprites(f.create);
    sprites.draw(targetCtx(2).ctx, 0, 0, 30);
    sprites.draw(targetCtx(3).ctx, 0, 0, 30);
    sprites.draw(targetCtx(3).ctx, 0, 0, 20);
    expect(f.made).toHaveLength(3);
    expect(f.made[1].px).toBeGreaterThan(f.made[0].px);
    for (let r = 1; r <= 20; r++) sprites.draw(targetCtx(2).ctx, 0, 0, r);
    expect(sprites.size).toBeLessThanOrEqual(8);
  });
});
