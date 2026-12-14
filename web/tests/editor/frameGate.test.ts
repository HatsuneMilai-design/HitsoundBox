import { describe, expect, it } from 'vitest';
import { FrameGate, FRAME_GATE_MAX_IDLE_MS } from '@/editor/core/frameGate';

describe('FrameGate 画布空闲跳帧', () => {
  it('第一帧总是画', () => {
    expect(new FrameGate().shouldDraw('a', 0)).toBe(true);
  });

  it('签名不变 → 跳过；签名变了 → 画', () => {
    const g = new FrameGate();
    g.shouldDraw('a', 0);
    expect(g.shouldDraw('a', 16)).toBe(false);
    expect(g.shouldDraw('a', 33)).toBe(false);
    expect(g.shouldDraw('b', 50)).toBe(true);
    expect(g.shouldDraw('b', 66)).toBe(false);
  });

  it('签名不变但超过兜底间隔 → 重画一次，之后重新计时', () => {
    const g = new FrameGate();
    g.shouldDraw('a', 0);
    expect(g.shouldDraw('a', FRAME_GATE_MAX_IDLE_MS - 1)).toBe(false);
    expect(g.shouldDraw('a', FRAME_GATE_MAX_IDLE_MS)).toBe(true);
    expect(g.shouldDraw('a', FRAME_GATE_MAX_IDLE_MS + 16)).toBe(false);
  });

  it('invalidate → 下一帧无条件重画', () => {
    const g = new FrameGate();
    g.shouldDraw('a', 0);
    g.invalidate();
    expect(g.shouldDraw('a', 1)).toBe(true);
    expect(g.shouldDraw('a', 2)).toBe(false);
  });
});
