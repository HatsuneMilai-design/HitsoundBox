// 滑条 body 离屏画布缓存上限（2026-10-09 整蛊图排查：每个滑条一张 2× 超采样画布、原先从不淘汰，
// nora2r - B.B.K.K.B.K.K. [V] 播一遍累计约 300MB，手机可能崩）。改为按最近使用淘汰、像素总量封顶。

import { describe, expect, it } from 'vitest';
import { SLIDER_BODY_CACHE_MAX_PIXELS, SliderBodyCache, type SliderBodySprite } from '@/editor/playfield/sliderBody';

function fakeRender(w: number, h: number) {
  let calls = 0;
  const render = (): SliderBodySprite => {
    calls++;
    return { canvas: { width: w, height: h } as HTMLCanvasElement, minX: 0, minY: 0, width: w / 2, height: h / 2 };
  };
  return { render, calls: () => calls };
}

const path = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
];

describe('SliderBodyCache', () => {
  it('同一 key 只画一次', () => {
    const f = fakeRender(100, 100);
    const c = new SliderBodyCache({ render: f.render });
    c.get('a', path, 10, [1, 2, 3]);
    c.get('a', path, 10, [1, 2, 3]);
    expect(f.calls()).toBe(1);
    expect(c.pixels).toBe(10000);
  });

  it('超过像素上限 → 淘汰最久没用的；刚用过的留下', () => {
    const f = fakeRender(100, 100); // 每张 1 万像素
    const c = new SliderBodyCache({ render: f.render, maxPixels: 30000 });
    c.get('a', path, 10, [0, 0, 0]);
    c.get('b', path, 10, [0, 0, 0]);
    c.get('c', path, 10, [0, 0, 0]);
    c.get('a', path, 10, [0, 0, 0]); // a 最近用过
    c.get('d', path, 10, [0, 0, 0]); // 超限 → 淘汰最久没用的 b
    expect(c.pixels).toBeLessThanOrEqual(30000);
    expect(c.has('a')).toBe(true);
    expect(c.has('b')).toBe(false);
    expect(c.has('d')).toBe(true);
    c.get('b', path, 10, [0, 0, 0]); // 被淘汰的再用到 → 重画
    expect(f.calls()).toBe(5);
  });

  it('invalidate 清空并归零', () => {
    const f = fakeRender(10, 10);
    const c = new SliderBodyCache({ render: f.render });
    c.get('a', path, 10, [0, 0, 0]);
    c.invalidate();
    expect(c.pixels).toBe(0);
    expect(c.has('a')).toBe(false);
  });

  it('默认上限约 2400 万像素（≈96MB），远大于整蛊图同屏最多的约 350 万像素', () => {
    expect(SLIDER_BODY_CACHE_MAX_PIXELS).toBe(24_000_000);
  });
});
