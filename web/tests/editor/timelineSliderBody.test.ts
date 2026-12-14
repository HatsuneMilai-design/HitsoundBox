import { describe, expect, it, vi } from 'vitest';
import { defaultBodyRadius } from '@/editor/playfield/defaultSliderBody';
import { SKIN_VISUAL_SCALE } from '@/editor/playfield/objectSkin';
import { SliderBodyCache, type renderSliderBody } from '@/editor/playfield/sliderBody';
import { CustomSkinRenderer } from '@/editor/skin/skinRenderer';
import { DEFAULT_SKIN_CONFIG } from '@/editor/skin/types';
import { drawTimelineSliderBody } from '@/editor/timeline/timelineSliderBody';

function fixture() {
  const image = {} as HTMLCanvasElement;
  const render = vi.fn<typeof renderSliderBody>(() => ({ canvas: image, minX: -15, minY: -15, width: 200, height: 30 }));
  const cache = new SliderBodyCache({ render });
  const ctx = {
    globalAlpha: .4, shadowColor: 'red', shadowBlur: 10, shadowOffsetX: 5, shadowOffsetY: 6,
    canvas: { width: 1600, height: 400 },
    getTransform: () => ({ a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 }),
    save: vi.fn(), restore: vi.fn(), setLineDash: vi.fn(), drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D;
  const draw = (startX = 30, endX = 180, radius = 14, colour: [number, number, number] = [51, 102, 153]) => drawTimelineSliderBody(ctx, 'slider', startX, endX, 40, radius, colour, { bodyCache: cache });
  return { ctx, cache, render, draw, image };
}

describe('timeline straight slider body shares playfield material', () => {
  it('default cap is 1/1.02 of the unchanged row radius; only transport changes, not the material', () => {
    const f = fixture(); f.draw();
    const args = f.render.mock.calls[0];
    expect(args[0]).toEqual([{ x: 0, y: 0 }, { x: 150, y: 0 }]);
    expect(defaultBodyRadius(args[1] / SKIN_VISUAL_SCALE)).toBeCloseTo(14 / 1.02, 5);
    expect(args.slice(2)).toEqual([[51, 102, 153], undefined, undefined, 'default', undefined]);
    expect(f.ctx.drawImage).toHaveBeenCalledWith(f.image, 15, 25, 200, 30);
    expect(f.ctx.globalAlpha).toBe(.4);
  });

  it('panning, fractional cancellation noise, and new equal colour arrays reuse the same immutable local path', () => {
    const f = fixture(); f.draw(); const path = f.render.mock.calls[0][0];
    f.draw(-70, 80); f.draw(100.1, 250.1); f.draw();
    expect(f.render).toHaveBeenCalledOnce();
    expect(path).toEqual([{ x: 0, y: 0 }, { x: 150, y: 0 }]);
    expect(f.ctx.drawImage).toHaveBeenCalledTimes(4);
  });

  it('zoom, radius and colour changes invalidate the material sprite', () => {
    const f = fixture(); f.draw(); f.draw(30, 280); f.draw(30, 280, 16); f.draw(30, 280, 16, [200, 20, 30]);
    expect(f.render).toHaveBeenCalledTimes(4);
  });

  it('Legacy cap is also 1/1.02 of row radius, with config colours and explicit selection precedence', () => {
    const f = fixture();
    const skin = new CustomSkinRenderer({}, { ...DEFAULT_SKIN_CONFIG, sliderBorder: [1, 2, 3], sliderTrackOverride: [4, 5, 6] });
    drawTimelineSliderBody(f.ctx, 'legacy', 30, 180, 40, 14, [51, 102, 153], { bodyCache: f.cache, skin });
    expect(f.render.mock.calls[0].slice(1)).toEqual([14 / 1.02 * SKIN_VISUAL_SCALE, [51, 102, 153], 'rgb(1,2,3)', 'rgb(4,5,6)', 'legacy', undefined]);
    drawTimelineSliderBody(f.ctx, 'legacy', 30, 180, 40, 14, [51, 102, 153], { bodyCache: f.cache, skin }, '#4da3ff');
    expect(f.render.mock.calls[1][3]).toBe('#4da3ff');
  });

  it('long offscreen path clips output in local coordinates without introducing viewport end caps', () => {
    const f = fixture(); f.draw(-100000, 100000);
    const args = f.render.mock.calls[0];
    expect(args[0]).toEqual([{ x: 0, y: 0 }, { x: 200000, y: 0 }]);
    expect(args[6]).toEqual({ density: 2, clip: { minX: 100000, maxX: 100800, minY: -40, maxY: 160 } });
    // Cache origin is added to the original start; it never moves the centreline.
    expect(f.ctx.drawImage).toHaveBeenCalledWith(f.image, -100015, 25, 200, 30);
  });

  it('ordinary partly offscreen paths retain full sprites while scrolling', () => {
    const f = fixture(); f.draw(-100, 100); f.draw(-150, 50);
    expect(f.render).toHaveBeenCalledOnce();
    expect(f.render.mock.calls[0][6]).toBeUndefined();
  });

  it('zero duration is a genuine degenerate straight path; invalid and overflow input are ignored', () => {
    const f = fixture(); f.draw(30, 30);
    expect(f.render.mock.calls[0][0]).toEqual([{ x: 0, y: 0 }, { x: 0, y: 0 }]);
    f.draw(0, Infinity); f.draw(-Number.MAX_VALUE, Number.MAX_VALUE); f.draw(0, 1, 0);
    expect(f.render).toHaveBeenCalledOnce();
  });

  it('failed builds are negatively cached and never replaced by a flat rectangle', () => {
    const f = fixture(); f.render.mockReturnValue(null); f.draw(); f.draw();
    expect(f.render).toHaveBeenCalledOnce(); expect(f.ctx.drawImage).not.toHaveBeenCalled();
  });
});
