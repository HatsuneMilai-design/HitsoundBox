import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { drawDerivedObject, type RenderMode } from '@/editor/playfield/objectRenderer';
import type { SliderBodyCache } from '@/editor/playfield/sliderBody';

function render(time: number, spans = 2, mode: RenderMode = 'editor', radiusScale = 1) {
  const data = createEmptyBeatmapData();
  data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 }];
  data.difficulty.sliderMultiplier = 1.4;
  data.hitObjects = [createSlider({ id: 'follow', x: 80, y: 180, time: 1000, spanCount: spans, pixelLength: 280, curvePoints: [{ x: 80, y: 180, type: 'L' }, { x: 360, y: 180 }] })];
  const derived = new EditorDerivedState(new EditorBeatmap(data)), object = derived.objects[0];
  const radius = derived.circleRadius * radiusScale;
  const draws: { kind: string; arc: number[]; alpha: number; blend: string; paint: unknown; width: number }[] = [];
  const gradients: { from: number[]; stops: [number, string][] }[] = [];
  let arc: number[] = [];
  const stack: { globalAlpha: number; globalCompositeOperation: string; fillStyle: unknown; strokeStyle: unknown; lineWidth: number }[] = [];
  const ctx = {
    globalAlpha: 1, globalCompositeOperation: 'source-over', fillStyle: '' as unknown, strokeStyle: '' as unknown, lineWidth: 1,
    beginPath() { arc = []; }, arc(...values: number[]) { arc = values; },
    fill() { draws.push({ kind: 'fill', arc: [...arc], alpha: this.globalAlpha, blend: this.globalCompositeOperation, paint: this.fillStyle, width: this.lineWidth }); },
    stroke() { draws.push({ kind: 'stroke', arc: [...arc], alpha: this.globalAlpha, blend: this.globalCompositeOperation, paint: this.strokeStyle, width: this.lineWidth }); },
    save() { stack.push({ globalAlpha: this.globalAlpha, globalCompositeOperation: this.globalCompositeOperation, fillStyle: this.fillStyle, strokeStyle: this.strokeStyle, lineWidth: this.lineWidth }); },
    restore() { Object.assign(this, stack.pop()); },
    createLinearGradient(...from: number[]) { const value = { from, stops: [] as [number, string][], addColorStop(offset: number, colour: string) { this.stops.push([offset, colour]); } }; gradients.push(value); return value; },
    translate() {}, rotate() {}, moveTo() {}, lineTo() {}, closePath() {}, drawImage() {}, fillText() {},
  };
  drawDerivedObject({ ctx: ctx as unknown as CanvasRenderingContext2D, time, preempt: derived.preempt, fadeIn: derived.fadeIn,
    radius, scale: derived.circleScale, bodyCache: { get: () => null } as unknown as SliderBodyCache,
    comboColourOf: () => [255, 96, 150], comboNumberOf: () => 1, mode }, object);
  return { draws, gradients, radius, endTime: object.endTime, ctx,
    ring: draws.find(draw => draw.blend === 'lighter' && draw.kind === 'stroke'),
    ball: draws.find(draw => draw.kind === 'fill' && draw.paint === '#ffffff' && Math.abs(draw.arc[2] - radius * .9) < 1e-6) };
}

describe('Argon 跟随圈接入实际物件绘制', () => {
  it.each(['editor', 'gameplay'] as const)('%s 模式：圈和白球同心，圈在白球下方，状态不泄漏', mode => {
    const { ring, ball, draws, ctx } = render(1500, 2, mode);
    expect(ring).toBeDefined(); expect(ball).toBeDefined();
    expect(ring!.arc.slice(0, 2)).toEqual([220, 180]);
    expect(ring!.arc.slice(0, 2)).toEqual(ball!.arc.slice(0, 2));
    expect(draws.indexOf(ring!)).toBeLessThan(draws.indexOf(ball!));
    expect(ball!.blend).toBe('source-over'); expect(ball!.alpha).toBe(1);
    expect(ctx.globalCompositeOperation).toBe('source-over'); expect(ctx.globalAlpha).toBe(1);
  });

  it('内部完全透明，只保留 Argon 尺寸和上下渐变的边框', () => {
    const { ring, draws, gradients, radius } = render(2500);
    expect(draws.filter(draw => draw.blend === 'lighter' && draw.kind === 'fill')).toEqual([]);
    expect(ring!.arc[2] + ring!.width / 2).toBeCloseTo(radius * 2.4);
    expect(ring!.width).toBeCloseTo(radius * 2.4 * 4 / 64);
    expect(ring!.alpha).toBe(1);
    expect(gradients[0].stops).toEqual([[0, 'rgb(255,96,150)'], [1, 'rgb(170,64,100)']]);
    expect(gradients[0].from).toEqual([220, 180 - radius * 2.4, 220, 180 + radius * 2.4]);
  });

  it('折返边界及最终落点与白球共用时间轨迹，不因倒退跳转改变', () => {
    for (const [time, x] of [[1999.9, 359.972], [2000, 360], [2000.1, 359.972], [2500, 220], [3000, 80]]) {
      const a = render(time); render(3300); const b = render(time);
      expect(a.ring!.arc[0]).toBeCloseTo(x, 3);
      expect(a.ring!.arc.slice(0, 2)).toEqual(a.ball!.arc.slice(0, 2));
      expect(JSON.stringify(b.draws)).toEqual(JSON.stringify(a.draws));
    }
    for (const spans of [1, 2, 3]) {
      const end = render(1000).endTime - 1000;
      const result = render(1000 + end / 2 * spans + 50, spans);
      expect(result.ring!.arc[0]).toBe(spans % 2 ? 360 : 80); expect(result.ball).toBeUndefined();
    }
  });

  it('开始前没有圈；结束后只在最终位置收缩淡出，150ms后清除', () => {
    expect(render(999).ring).toBeUndefined(); expect(render(1000).ring).toBeUndefined();
    const during = render(1500), end = during.endTime;
    const ending = render(end + 75);
    expect(ending.ring!.alpha).toBeGreaterThan(0); expect(ending.ring!.alpha).toBeLessThan(1);
    expect(ending.ring!.arc[0]).toBe(80); expect(ending.ball).toBeUndefined();
    expect(render(end + 150).ring).toBeUndefined();
  });

  it('CS／显示尺寸缩放保持圈和描边比例', () => {
    const a = render(1500, 2, 'editor'), b = render(1500, 2, 'editor', .6);
    expect(b.ring!.arc[2]).toBeCloseTo(a.ring!.arc[2] * .6); expect(b.ring!.width).toBeCloseTo(a.ring!.width * .6);
  });

  it('普通播放结束继承父层240ms淡出，编辑器保持圈自身的结束曲线', () => {
    const editor = render(3075, 2, 'editor'), gameplay = render(3075, 2, 'gameplay');
    expect(editor.ring!.alpha).toBeCloseTo(1 / 32);
    expect(gameplay.ring!.alpha).toBeCloseTo(editor.ring!.alpha * (1 - 75 / 240));
    expect(gameplay.ring!.arc).toEqual(editor.ring!.arc);
  });
});
