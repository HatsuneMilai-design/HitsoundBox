import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CustomSkinRenderer } from '@/editor/skin/skinRenderer';
import { DEFAULT_SKIN_CONFIG, type SkinConfig } from '@/editor/skin/types';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { drawDerivedObject, type DrawParams } from '@/editor/playfield/objectRenderer';
import { PlayfieldCanvas } from '@/editor/playfield/PlayfieldCanvas';
import { EditorClock } from '@/editor/core/editorClock';
import type { SliderBodyCache } from '@/editor/playfield/sliderBody';
import * as repeatDimming from '@shared/editor/playfield/repeatDimming';

const image = (key: string, width = 128, height = width) => ({ key, naturalWidth: width, naturalHeight: height, width, height }) as unknown as HTMLImageElement;
const config = (values: Partial<SkinConfig> = {}): SkinConfig => ({ ...DEFAULT_SKIN_CONFIG, comboColours: [], ...values });

function context() {
  const calls: { kind: string; args: unknown[]; alpha: number; composite?: string }[] = [];
  const transforms: { kind: string; args: unknown[] }[] = [];
  const stack: string[] = [];
  const ctx = {
    globalAlpha: 1, globalCompositeOperation: 'source-over', lineWidth: 1, fillStyle: '', strokeStyle: '',
    drawImage: (...args: unknown[]) => calls.push({ kind: 'image', args, alpha: ctx.globalAlpha, composite: ctx.globalCompositeOperation }),
    fill: () => calls.push({ kind: 'fill', args: [], alpha: ctx.globalAlpha }),
    stroke: () => calls.push({ kind: 'stroke', args: [], alpha: ctx.globalAlpha }),
    fillText: (...args: unknown[]) => calls.push({ kind: 'text', args, alpha: ctx.globalAlpha }),
    save: () => { stack.push(ctx.globalCompositeOperation); transforms.push({ kind: 'save', args: [] }); },
    restore: () => { ctx.globalCompositeOperation = stack.pop() ?? 'source-over'; transforms.push({ kind: 'restore', args: [] }); },
    translate: (...args: unknown[]) => transforms.push({ kind: 'translate', args }),
    rotate: (...args: unknown[]) => transforms.push({ kind: 'rotate', args }),
    beginPath() {}, arc() {}, moveTo() {}, lineTo() {}, closePath() {},
    clearRect: vi.fn(), setTransform() {}, strokeRect() {}, fillRect() {},
  };
  return { calls, transforms, ctx: ctx as unknown as CanvasRenderingContext2D };
}

function render(skin: CustomSkinRenderer | null, time = 900, slider = false, mode: 'editor' | 'gameplay' = 'editor', rimStyle?: string, spanCount = 2) {
  const data = createEmptyBeatmapData();
  data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 }];
  data.hitObjects = [slider
    ? createSlider({ id: 's', x: 80, y: 180, time: 1000, spanCount, pixelLength: 280, curvePoints: [{ x: 80, y: 180, type: 'L' }, { x: 360, y: 180 }] })
    : createCircle({ id: 'c', x: 120, y: 180, time: 1000 })];
  const derived = new EditorDerivedState(new EditorBeatmap(data));
  const recording = context();
  const body = vi.fn(() => null);
  const params: DrawParams = { ctx: recording.ctx, time, skin, mode, preempt: derived.preempt, fadeIn: derived.fadeIn,
    radius: 32 * .92, scale: derived.circleScale, bodyRimStyleOf: () => rimStyle, comboColourOf: () => [255, 255, 255], comboNumberOf: () => 12,
    bodyCache: { get: body } as unknown as SliderBodyCache };
  drawDerivedObject(params, derived.objects[0]);
  derived.dispose();
  return { ...recording, body };
}

afterEach(() => vi.unstubAllGlobals());

describe('osu! 自定义皮肤静态渲染', () => {
  it('dims only the cropped @2x arrow window and preserves destination geometry and alpha', () => {
    const arrow = image('wide', 800, 600), dimmed = image('dimmed', 512), { ctx, calls } = context();
    const tint = vi.spyOn(repeatDimming, 'repeatTextureRegion').mockReturnValue({ image: dimmed, x: 0, y: 0, width: 512, height: 512 });
    try {
      ctx.globalAlpha = .37;
      new CustomSkinRenderer({ reversearrow: arrow }, config(), { reversearrow: 2 }).draw(ctx, 'reversearrow', 100, 150, 32 * .92, undefined, 1.3, .6);
      expect(tint).toHaveBeenCalledWith(arrow, .6, { x: 144, y: 44, width: 512, height: 512 });
      expect(calls[0]).toEqual({ kind: 'image', args: [dimmed, 0, 0, 512, 512, 16.799999999999997, 66.8, 166.4, 166.4], alpha: .37, composite: 'source-over' });
      expect(ctx.globalAlpha).toBe(.37);
    } finally { tint.mockRestore(); }
  });

  it('small-arrow dimming keeps its shape while full brightness and other texture roles bypass it', () => {
    const arrow = image('arrow', 80, 30), circle = image('circle', 80, 30), dimmed = image('dimmed', 80, 30), result = context();
    const tint = vi.spyOn(repeatDimming, 'repeatTextureRegion').mockReturnValue({ image: dimmed, x: 0, y: 0, width: 80, height: 30 });
    try {
      const skin = new CustomSkinRenderer({ reversearrow: arrow, hitcircle: circle }, config());
      result.ctx.globalAlpha = .5;
      skin.draw(result.ctx, 'reversearrow', 0, 0, 32 * .92, undefined, 1, .6);
      expect(tint).toHaveBeenCalledWith(arrow, .6);
      expect(result.calls[0].args).toEqual([dimmed, 0, 0, 80, 30, -20, -7.5, 40, 15]);
      tint.mockClear();
      skin.draw(result.ctx, 'reversearrow', 0, 0, 32 * .92, undefined, 1, 1);
      skin.draw(result.ctx, 'hitcircle', 0, 0, 32 * .92, undefined, 1, .6);
      expect(tint).not.toHaveBeenCalled();
      expect(result.calls.slice(1).map(c => c.args)).toEqual([[arrow, -20, -7.5, 40, 15], [circle, -20, -7.5, 40, 15]]);
      expect(result.calls.every(c => c.alpha === .5)).toBe(true);
      expect(result.ctx.globalAlpha).toBe(.5);
    } finally { tint.mockRestore(); }
  });

  it('128px 纹理依CS绘制，@2x保留相同实际尺寸，不重复应用默认留白', () => {
    const normal = image('normal'), retina = image('retina', 256);
    const a = context(), b = context();
    new CustomSkinRenderer({ hitcircle: normal }, config()).draw(a.ctx, 'hitcircle', 100, 150, 32 * .92);
    new CustomSkinRenderer({ hitcircle: retina }, config(), { hitcircle: 2 }).draw(b.ctx, 'hitcircle', 100, 150, 32 * .92);
    expect(a.calls[0].args.slice(1)).toEqual([68, 118, 64, 64]);
    expect(b.calls[0].args.slice(1)).toEqual(a.calls[0].args.slice(1));
  });

  it('previously saved config without version uses latest without mutating the record', () => {
    const legacy = config(); delete legacy.legacyVersion;
    const skin = new CustomSkinRenderer({}, legacy);
    expect(skin.config.legacyVersion).toBe(2.7);
    expect(legacy).not.toHaveProperty('legacyVersion');
    expect(new CustomSkinRenderer({}, config({ legacyVersion: 1 })).config.legacyVersion).toBe(1);
  });

  it.each([
    [600, 100, 1, [172, 0, 256, 100, 36, 125, 128, 50]],
    [100, 600, 1, [0, 172, 100, 256, 75, 86, 50, 128]],
    [1024, 600, 2, [256, 44, 512, 512, 36, 86, 128, 128]],
    [600, 100, 2, [44, 0, 512, 100, 36, 137.5, 128, 25]],
  ] as const)('reversearrow %s×%s @%sx is center-cropped in display coordinates', (width, height, density, args) => {
    const arrow = image('arrow', width, height), result = context();
    const skin = new CustomSkinRenderer({ reversearrow: arrow }, config(), { reversearrow: density });
    expect(skin.draw(result.ctx, 'ReverseArrow', 100, 150, 32 * .92)).toBe(true);
    expect(result.calls[0].args).toEqual([arrow, ...args]);
    expect(result.calls[0].args).toHaveLength(9);
  });

  it('small reverse arrows retain aspect and original display size; maximum-size crop is arrow-only', () => {
    const result = context(), small = image('small', 80, 30), atLimit = image('limit', 512, 128), circle = image('circle', 600, 100);
    const skin = new CustomSkinRenderer({ reversearrow: small, hitcircle: circle }, config());
    skin.draw(result.ctx, 'reversearrow', 0, 0, 32 * .92);
    skin.draw(result.ctx, 'hitcircle', 0, 0, 32 * .92);
    new CustomSkinRenderer({ reversearrow: atLimit }, config(), { reversearrow: 2 }).draw(result.ctx, 'reversearrow', 0, 0, 32 * .92);
    expect(result.calls.map(call => call.args)).toEqual([
      [small, -20, -7.5, 40, 15], [circle, -150, -25, 300, 50], [atLimit, -64, -16, 128, 32],
    ]);
  });

  it('missing custom reversearrow keeps the complete default arrow fallback', () => {
    const skin = new CustomSkinRenderer({}, config({ legacyVersion: 1 })), result = context();
    expect(skin.has('reversearrow')).toBe(false);
    expect(skin.draw(result.ctx, 'reversearrow', 0, 0, 32)).toBe(false);
    expect(result.calls).toEqual([]);
    expect(render(skin, 1500, true).calls).toEqual(render(null, 1500, true).calls);
  });

  it('center-crops a bounded tinted bitmap using its actual pixels without changing logical size', () => {
    let tinted: { width: number; height: number } | undefined;
    vi.stubGlobal('document', { createElement() {
      const canvas = { width: 0, height: 0, getContext: () => ({ drawImage() {}, fillRect() {}, globalCompositeOperation: '', fillStyle: '' }) };
      tinted = canvas; return canvas;
    } });
    const result = context(), skin = new CustomSkinRenderer({ reversearrow: image('large', 4096) }, config());
    skin.draw(result.ctx, 'reversearrow', 0, 0, 32 * .92, [20, 40, 60]);
    const call = result.calls[0].args;
    expect(call[0]).toBe(tinted);
    const ratio = tinted!.width / 4096;
    expect(call.slice(1)).toEqual([1920 * ratio, 1920 * ratio, 256 * ratio, 256 * ratio, -64, -64, 128, 128]);
  });

  it('透明皮肤本体不另填实心底；overlay原色、数字顺序随配置切换', () => {
    const images = { hitcircle: image('base'), hitcircleoverlay: image('overlay'), 'default-1': image('one', 30, 50), 'default-2': image('two', 30, 50) };
    for (const above of [true, false]) {
      const result = render(new CustomSkinRenderer(images, config({ overlayAboveNumber: above })));
      const draws = result.calls.filter(call => call.kind === 'image').map(call => (call.args[0] as unknown as { key: string }).key);
      expect(draws).toEqual(above ? ['base', 'one', 'two', 'overlay'] : ['base', 'overlay', 'one', 'two']);
      expect(result.calls.filter(call => call.kind === 'fill')).toEqual([]);
      expect(result.ctx.globalAlpha).toBe(1);
    }
  });

  it('数字按自定义prefix、每张原尺寸和Overlap居中；缺一位则整串默认回退', () => {
    const skin = new CustomSkinRenderer({ 'font/n-1': image('one', 40, 60), 'font/n-2': image('two', 48, 60) }, config({ hitCirclePrefix: 'Font/N', hitCircleOverlap: 4 }));
    const result = context();
    expect(skin.drawNumber(result.ctx, 12, 100, 100, 32 * .92)).toBe(true);
    const rects = result.calls.map(call => call.args.slice(1) as number[]);
    expect(rects).toHaveLength(2);
    const expected = [[83.2, 88, 16, 24], [97.6, 88, 19.2, 24]];
    rects.forEach((rect, i) => rect.forEach((v, j) => expect(v).toBeCloseTo(expected[i][j], 6)));
    expect(skin.drawNumber(result.ctx, 13, 100, 100, 32)).toBe(false);
    expect(result.calls).toHaveLength(2);
    expect(render(skin).calls.filter(call => call.kind === 'image')).toHaveLength(2);
    const missing = render(new CustomSkinRenderer({ 'default-1': image('one') }, config()));
    expect(missing.calls.some(call => call.kind === 'text' && call.args[0] === '12')).toBe(true);
  });

  it('缺少任意图片独立回退；无皮肤保持原矢量圈、数字与缩圈', () => {
    const defaultResult = render(null);
    expect(defaultResult.calls.map(call => call.kind)).toEqual(['fill', 'text', 'stroke', 'stroke']);
    const partial = render(new CustomSkinRenderer({ hitcircleoverlay: image('overlay') }, config()));
    expect(partial.calls.map(call => call.kind)).toEqual(['fill', 'text', 'image', 'stroke']);
    const full = render(new CustomSkinRenderer({ hitcircle: image('circle'), approachcircle: image('approach') }, config()));
    expect(full.calls.filter(call => call.kind === 'image').map(call => (call.args[0] as unknown as { key: string }).key)).toEqual(['circle', 'approach']);
  });

  it.each(['editor', 'gameplay'] as const)('滑条尾与折返共用 sliderendcircle 优先级：存在时覆盖通用件且缺特有overlay不借hitcircleoverlay（%s）', mode => {
    const skin = new CustomSkinRenderer({
      hitcircle: image('base'), hitcircleoverlay: image('overlay'),
      sliderstartcircle: image('start'), sliderendcircle: image('end'),
      reversearrow: image('arrow'), sliderscorepoint: image('tick'),
    }, config());
    // 头命中前（t=900，2-span）：首折返用 sliderendcircle + reversearrow，头用 sliderstartcircle；
    // 绝不回退 hitcircle / hitcircleoverlay，尾圈（RepeatIndex=1）按 ppy SliderEndCircle 于头命中时刻（1000）出现。
    const pre = render(skin, 900, true, mode, undefined, 2);
    const preKeys = pre.calls.filter(call => call.kind === 'image').map(call => (call.args[0] as unknown as { key: string }).key).filter(key => key !== 'tick');
    expect(preKeys).toEqual(['end', 'start', 'arrow']);
    expect(pre.calls.filter(call => call.kind === 'fill')).toEqual([]);
    // 滑行中（t=1500，2-span）：尾与折返均用 sliderendcircle，不借 hitcircle / hitcircleoverlay。
    const mid = render(skin, 1500, true, mode, undefined, 2);
    const midKeys = mid.calls.filter(call => call.kind === 'image').map(call => (call.args[0] as unknown as { key: string }).key).filter(key => key !== 'tick');
    expect(midKeys.filter(key => key === 'end')).toHaveLength(2);
    expect(midKeys).toContain('arrow');
    expect(midKeys).not.toContain('base');
    expect(midKeys).not.toContain('overlay');
    // 纯透明 sliderendcircle + 有 hitcircle/hitcircleoverlay（常见“无滑条尾”皮肤）：头用 hitcircle+overlay，折返与尾均走透明 sliderendcircle 且不借 overlay。
    const transparentEnd = new CustomSkinRenderer({
      hitcircle: image('base'), hitcircleoverlay: image('overlay'),
      sliderendcircle: image('transparent-end', 1, 1), reversearrow: image('arrow'), sliderscorepoint: image('tick'),
    }, config());
    const tPre = render(transparentEnd, 900, true, mode, undefined, 3);
    const tPreKeys = tPre.calls.filter(call => call.kind === 'image').map(call => (call.args[0] as unknown as { key: string }).key).filter(key => key !== 'tick');
    expect(tPreKeys).toEqual(['transparent-end', 'base', 'arrow', 'overlay']);
    expect(tPre.calls.filter(call => call.kind === 'fill')).toEqual([]);
    // 同时提供 sliderendcircle 与 sliderendcircleoverlay：尾与折返都带 sliderendcircleoverlay。
    const withEndOverlay = new CustomSkinRenderer({
      hitcircle: image('base'), hitcircleoverlay: image('overlay'),
      sliderendcircle: image('end'), sliderendcircleoverlay: image('end-overlay'),
      reversearrow: image('arrow'), sliderscorepoint: image('tick'),
    }, config());
    const eoPre = render(withEndOverlay, 900, true, mode, undefined, 2);
    const eoKeys = eoPre.calls.filter(call => call.kind === 'image').map(call => (call.args[0] as unknown as { key: string }).key).filter(key => key !== 'tick');
    expect(eoKeys).toEqual(['end', 'end-overlay', 'base', 'arrow', 'overlay']);
    // 缺 sliderendcircle（含孤立 sliderendcircleoverlay）：尾与折返按 ppy 回退 hitcircle + hitcircleoverlay。
    const fallback = new CustomSkinRenderer({
      hitcircle: image('base'), hitcircleoverlay: image('overlay'),
      sliderendcircleoverlay: image('orphan-end-overlay'),
      reversearrow: image('arrow'), sliderscorepoint: image('tick'),
    }, config());
    const fbPre = render(fallback, 900, true, mode, undefined, 2);
    const fbKeys = fbPre.calls.filter(call => call.kind === 'image').map(call => (call.args[0] as unknown as { key: string }).key).filter(key => key !== 'tick');
    expect(fbKeys).toEqual(['base', 'overlay', 'base', 'arrow', 'overlay']);
    expect(fbKeys).not.toContain('orphan-end-overlay');
  });

  it('滑条球、跟随圈、折返箭头与tick使用皮肤图且循环倒退可复现', () => {
    const images = Object.fromEntries(['sliderb0', 'sliderfollowcircle', 'reversearrow', 'sliderscorepoint'].map(key => [key, image(key)]));
    const skin = new CustomSkinRenderer(images, config());
    const result = render(skin, 1500, true);
    const keys = result.calls.filter(call => call.kind === 'image').map(call => (call.args[0] as unknown as { key: string }).key);
    expect(keys).toContain('sliderb0'); expect(keys).toContain('sliderfollowcircle'); expect(keys).toContain('reversearrow'); expect(keys).toContain('sliderscorepoint');
    render(skin, 2200, true);
    expect(render(skin, 1500, true).calls).toEqual(result.calls);
    expect(result.ctx.globalAlpha).toBe(1);
    const ended = render(skin, 3075, true).calls.filter(call => call.kind === 'image').map(call => (call.args[0] as unknown as { key: string }).key);
    expect(ended).toContain('sliderfollowcircle'); expect(ended).not.toContain('sliderb0');
  });

  it('draws 3-layer slider ball with rolling frames, directional rotation, reverse flip, and additive spec highlight', () => {
    const keys = ['sliderfollowcircle', 'sliderb-nd', 'sliderb-spec', 'sliderb0', 'sliderb1', 'sliderb2', 'sliderb3'];
    const images = Object.fromEntries(keys.map(key => [key, image(key, 236)]));
    const densities = Object.fromEntries(keys.map(key => [key, 2]));
    const skin = new CustomSkinRenderer(images, config(), densities);
    expect(skin.sliderBallFrames()).toEqual(['sliderb0', 'sliderb1', 'sliderb2', 'sliderb3']);

    const forward = render(skin, 1500, true);
    const forwardImages = forward.calls.filter(call => call.kind === 'image');
    expect(forwardImages.map(call => (call.args[0] as unknown as { key: string }).key))
      .toEqual(['sliderfollowcircle', 'sliderb-nd', 'sliderb2', 'sliderb-spec']);
    expect(forwardImages[1].composite).toBe('source-over');
    expect(forwardImages[2].composite).toBe('source-over');
    expect(forwardImages[3].composite).toBe('lighter');
    expect(forward.ctx.globalCompositeOperation).toBe('source-over');
    const forwardAngle = forward.transforms.find(call => call.kind === 'rotate')!.args[0] as number;
    expect(forwardAngle).toBeCloseTo(0, 5);
    expect(forward.transforms.filter(call => call.kind === 'save')).toHaveLength(forward.transforms.filter(call => call.kind === 'restore').length);

    const frameAt1550 = render(skin, 1550, true).calls.filter(call => call.kind === 'image').map(call => (call.args[0] as unknown as { key: string }).key);
    expect(frameAt1550[2]).toBe('sliderb1');
    expect(render(skin, 1500, true).calls).toEqual(forward.calls);

    const reverse = render(skin, 2500, true);
    const reverseAngle = reverse.transforms.find(call => call.kind === 'rotate')!.args[0] as number;
    expect(Math.abs(reverseAngle)).toBeCloseTo(Math.PI, 5);
  });

  it('滑条配置进入body缓存，选中描边仍优先', () => {
    const result = render(new CustomSkinRenderer({}, config({ sliderBorder: [10, 20, 30], sliderTrackOverride: [40, 50, 60] })), 900, true);
    expect(result.body.mock.calls[0].slice(4, 7)).toEqual(['rgb(10,20,30)', 'rgb(40,50,60)', 'legacy']);
  });

  it.each(['editor', 'gameplay'] as const)('缺省颜色和图片的自定义皮肤仍选择 Legacy 身子，恢复默认后回到原样式（%s）', mode => {
    const custom = render(new CustomSkinRenderer({}, config()), 900, true, mode);
    const original = render(null, 900, true, mode);
    expect(custom.body.mock.calls[0].slice(4, 7)).toEqual([undefined, undefined, 'legacy']);
    expect(original.body.mock.calls[0].slice(4, 7)).toEqual([undefined, undefined, 'default']);
  });

  it('身子聚焦高亮优先覆盖皮肤边色，填充和 Legacy 材质保持', () => {
    const skin = new CustomSkinRenderer({}, config({ sliderBorder: [10, 20, 30], sliderTrackOverride: [40, 50, 60] }));
    const result = render(skin, 900, true, 'editor', 'rgba(255,80,80,0.9)');
    expect(result.body.mock.calls[0].slice(4, 7)).toEqual(['rgba(255,80,80,0.9)', 'rgb(40,50,60)', 'legacy']);
  });

  it('染色采用乘色及原始alpha遮罩，相同颜色复用且缓存有像素上限', () => {
    const operations: string[] = [];
    const canvases: unknown[] = [];
    vi.stubGlobal('document', { createElement() {
      const ctx = { drawImage() {}, fillRect() {}, fillStyle: '', set globalCompositeOperation(value: string) { operations.push(value); } };
      const canvas = { width: 0, height: 0, getContext: () => ctx };
      canvases.push(canvas); return canvas;
    } });
    const skin = new CustomSkinRenderer({ hitcircle: image('base', 2048) }, config());
    const { ctx } = context();
    skin.draw(ctx, 'hitcircle', 0, 0, 32, [100, 100, 100]);
    skin.draw(ctx, 'hitcircle', 0, 0, 32, [100, 100, 100]);
    expect(canvases).toHaveLength(1);
    expect(operations).toEqual(['multiply', 'destination-in']);
    skin.draw(ctx, 'hitcircle', 0, 0, 32, [200, 100, 100]);
    skin.draw(ctx, 'hitcircle', 0, 0, 32, [100, 100, 100]);
    expect(canvases).toHaveLength(3);
  });

  it('暂停时更换两个均已就绪的皮肤及恢复默认均下一帧更新', () => {
    let frame: FrameRequestCallback | null = null;
    const host = { clientWidth: 800, clientHeight: 600, appendChild() {} };
    const { ctx } = context();
    const canvasElement = { style: {}, parentElement: host, width: 0, height: 0, getContext: () => ctx, remove() {} };
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    vi.stubGlobal('document', { createElement: () => canvasElement });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frame = callback; return 1; });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const derived = new EditorDerivedState(new EditorBeatmap(createEmptyBeatmapData()));
    let skin: CustomSkinRenderer | null = null;
    const canvas = new PlayfieldCanvas(host as unknown as HTMLElement, derived, new EditorClock(), {}, { getSkin: () => skin });
    const tick = () => (frame as unknown as FrameRequestCallback)(0);
    const clear = vi.mocked(ctx.clearRect);
    tick(); expect(clear).toHaveBeenCalledTimes(1);
    tick(); expect(clear).toHaveBeenCalledTimes(1);
    skin = new CustomSkinRenderer({}, config()); tick(); expect(clear).toHaveBeenCalledTimes(2);
    skin = new CustomSkinRenderer({}, config()); tick(); expect(clear).toHaveBeenCalledTimes(3);
    skin = null; tick(); expect(clear).toHaveBeenCalledTimes(4);
    canvas.dispose(); derived.dispose();
  });

  it('keeps built-in sliderb-spec@2x.png identical and RGBA across web and desktop', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../../..');
    const webPng = fs.readFileSync(path.join(repoRoot, 'web/public/skins/osu-stable/sliderb-spec@2x.png'));
    const desktopPng = fs.readFileSync(path.join(repoRoot, 'desktop/public/skins/osu-stable/sliderb-spec@2x.png'));
    expect(desktopPng.equals(webPng)).toBe(true);
    expect(webPng.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
    expect(webPng[25]).toBe(6);
  });

  it('converts opaque-black sliderb-spec textures to alpha masks and leaves transparent ones untouched', () => {
    const makeCanvasMock = (initialPixels: number[]) => {
      const data = new Uint8ClampedArray(initialPixels);
      let putCount = 0;
      const canvases: { width: number; height: number }[] = [];
      vi.stubGlobal('document', {
        createElement() {
          const canvas = {
            width: 0,
            height: 0,
            getContext: () => ({
              drawImage() {},
              getImageData: () => ({ data }),
              putImageData: () => { putCount += 1; },
            }),
          };
          canvases.push(canvas);
          return canvas;
        },
      });
      return { data, getPutCount: () => putCount, canvases };
    };

    const opaqueMock = makeCanvasMock([0, 0, 0, 255, 68, 68, 68, 255]);
    const opaqueSpec = image('opaque-spec', 2, 1);
    const opaqueSkin = new CustomSkinRenderer({ 'sliderb-spec': opaqueSpec }, config());
    opaqueSkin.prewarm();
    expect(opaqueMock.getPutCount()).toBe(1);
    const opaqueResult = context();
    opaqueSkin.draw(opaqueResult.ctx, 'sliderb-spec', 0, 0, 32);
    opaqueSkin.draw(opaqueResult.ctx, 'sliderb-spec', 0, 0, 32);
    expect(opaqueMock.canvases).toHaveLength(1);
    expect(opaqueMock.getPutCount()).toBe(1);
    expect(Array.from(opaqueMock.data)).toEqual([0, 0, 0, 0, 255, 255, 255, 68]);
    expect(opaqueResult.calls[0].args[0]).toBe(opaqueMock.canvases[0]);
    expect(opaqueResult.calls[1].args[0]).toBe(opaqueMock.canvases[0]);

    const transparentMock = makeCanvasMock([255, 255, 255, 0, 255, 255, 255, 68]);
    const transparentSpec = image('transparent-spec', 2, 1);
    const transparentSkin = new CustomSkinRenderer({ 'sliderb-spec': transparentSpec }, config());
    const transparentResult = context();
    transparentSkin.draw(transparentResult.ctx, 'sliderb-spec', 0, 0, 32);
    transparentSkin.draw(transparentResult.ctx, 'sliderb-spec', 0, 0, 32);
    expect(transparentMock.canvases).toHaveLength(1);
    expect(transparentMock.canvases[0].width).toBe(0);
    expect(transparentMock.getPutCount()).toBe(0);
    expect(transparentResult.calls[0].args[0]).toBe(transparentSpec);
    expect(transparentResult.calls[1].args[0]).toBe(transparentSpec);

    const colouredMock = makeCanvasMock([0, 0, 0, 255, 64, 128, 32, 128]);
    const colouredSkin = new CustomSkinRenderer({ 'sliderb-spec': image('coloured-spec', 2, 1) }, config());
    colouredSkin.draw(context().ctx, 'sliderb-spec', 0, 0, 32);
    expect(Array.from(colouredMock.data)).toEqual([0, 0, 0, 0, 128, 255, 64, 64]);

    let reads = 0;
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          drawImage() {},
          getImageData: () => {
            reads += 1;
            throw new Error('tainted');
          },
          putImageData() {},
        }),
      }),
    });
    const taintedSpec = image('tainted-spec', 2, 1);
    const taintedSkin = new CustomSkinRenderer({ 'sliderb-spec': taintedSpec }, config());
    const taintedResult = context();
    taintedSkin.draw(taintedResult.ctx, 'sliderb-spec', 0, 0, 32);
    taintedSkin.draw(taintedResult.ctx, 'sliderb-spec', 0, 0, 32);
    expect(reads).toBe(1);
    expect(taintedResult.calls[0].args[0]).toBe(taintedSpec);
    expect(taintedResult.calls[1].args[0]).toBe(taintedSpec);
  });
});

it.each(['hitcircle', 'sliderb-spec'])('rebuilds lost %s textures without double charging the cache', key => {
  const makeCanvas = () => {
    const ctx = { drawImage: vi.fn(), fillRect: vi.fn(), isContextLost: vi.fn(() => false),
      getImageData: () => ({ data: [0, 0, 0, 255] }), putImageData: vi.fn() };
    return Object.assign(new EventTarget(), { width: 0, height: 0, ctx,
      getContext: vi.fn((_type: string, options?: unknown) => options ? null : ctx) });
  };
  const createElement = vi.fn(makeCanvas);
  vi.stubGlobal('document', { createElement });
  const skin = new CustomSkinRenderer({ [key]: image(key, 8, 4) }, config());
  const { ctx, calls } = context();
  const draw = () => {
    skin.draw(ctx, key, 0, 0, 32, key === 'hitcircle' ? [1, 2, 3] : undefined);
    expect(skin).toHaveProperty('tintPixels', 32);
    return calls.at(-1)!.args[0] as ReturnType<typeof makeCanvas>;
  };
  const first = draw();
  expect(first.getContext.mock.calls).toEqual(key === 'hitcircle' ? [['2d']] : [['2d', { willReadFrequently: true }], ['2d']]);
  expect(draw()).toBe(first);
  first.ctx.isContextLost.mockReturnValue(true);
  expect(draw()).toBe(first);
  expect(first.ctx.isContextLost).not.toHaveBeenCalled();
  first.dispatchEvent(new Event('contextlost'));
  const second = draw();
  expect(second).not.toBe(first);
  first.dispatchEvent(new Event('contextlost'));
  expect(draw()).toBe(second);
  second.width = 0;
  const third = draw();
  expect(third).not.toBe(second);
  third.height = 0;
  const fourth = draw();
  expect(fourth).not.toBe(third);
  fourth.dispatchEvent(new Event('contextlost'));
  expect(skin).toHaveProperty('tintPixels', 0);
  const replacement = draw();
  expect(replacement).not.toBe(fourth);
  second.dispatchEvent(new Event('contextlost'));
  expect(draw()).toBe(replacement);
  skin.dispose();
  replacement.dispatchEvent(new Event('contextlost'));
  expect(skin).toHaveProperty('tintPixels', 0);
});

it('checks loss directly on canvases without event listeners', () => {
  const isContextLost = vi.fn(() => true);
  const createElement = vi.fn(() => ({
    width: 0, height: 0, getContext: () => ({ drawImage() {}, fillRect() {}, isContextLost }),
  }));
  vi.stubGlobal('document', { createElement });
  const skin = new CustomSkinRenderer({ hitcircle: image('circle', 8, 4) }, config());
  for (let i = 0; i < 2; i++) skin.draw(context().ctx, 'hitcircle', 0, 0, 32, [1, 2, 3]);
  expect(isContextLost).toHaveBeenCalledOnce();
  expect(createElement).toHaveBeenCalledTimes(2);
});
