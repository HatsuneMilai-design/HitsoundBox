// numberFont（combo 位图数字字体）测试：
// 1. parseBmFontBin：BMFont v3 二进制解析（手工构造最小二进制：info/common/pages/
//    chars/kerning 五块）+ 真实资源 ComboNumerals-Bold.bin 完整性（public/fonts/combo/）。
// 2. layoutDigits：advance 推进 / kerning 生效 / baseline 相对包围盒。
// 3. BitmapNumberFont.drawNumber：缩放（pxHeight/fontSize）、水平居中、垂直居中、
//    按 colour 染色缓存（同色只染一次）、缺字符跳过。
// 4. 集成：objectRenderer.drawDerivedObject / objectRowRender.drawTimelineObjectRow
//    在 numberFont 存在时走 sprite（不再 fillText），缺失时 Trebuchet 回退不变。

import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { createCircle } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import {
  BitmapNumberFont,
  layoutDigits,
  parseBmFontBin,
} from '@/editor/playfield/numberFont';
import { drawDerivedObject, type DrawParams } from '@/editor/playfield/objectRenderer';
import type { SliderBodyCache } from '@/editor/playfield/sliderBody';
import { drawTimelineObjectRow, type ObjectRowDrawParams } from '@/editor/timeline/objectRowRender';

// ---------------------------------------------------------------------------
// 最小 BMFont v3 二进制构造（fontSize=100, lineHeight=100, base=75, 1 页 "f_0.png"；
// 字符 '1'/'2'；kerning ('1','2') = -2）
// ---------------------------------------------------------------------------

function u16(v: number): number[] {
  return [v & 0xff, (v >> 8) & 0xff];
}
function i16(v: number): number[] {
  return u16(v & 0xffff);
}
function u32(v: number): number[] {
  return [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff];
}
function block(type: number, payload: number[]): number[] {
  return [type, ...u32(payload.length), ...payload];
}

function buildTestFontBin(): Uint8Array {
  const info = [
    ...i16(100), // fontSize
    0, 0, // bitField, charSet
    ...u16(100), // stretchH
    0, // aa
    0, 0, 0, 0, // padding
    0, 0, // spacing
    0, // outline
    ...Array.from('TestFont\0', (c) => c.charCodeAt(0)),
  ];
  const common = [
    ...u16(100), // lineHeight
    ...u16(75), // base
    ...u16(64), // scaleW
    ...u16(64), // scaleH
    ...u16(1), // pages
    0, // bitField
    0, 0, 0, 0, // channels
  ];
  const pageName = Array.from('f_0.png\0', (c) => c.charCodeAt(0));
  // 字符记录 20B：id u32, x/y/w/h u16, xoff/yoff/xadv i16, page u8, chnl u8
  const charRec = (id: number, x: number, y: number, w: number, h: number, xo: number, yo: number, xa: number): number[] => [
    ...u32(id), ...u16(x), ...u16(y), ...u16(w), ...u16(h), ...i16(xo), ...i16(yo), ...i16(xa), 0, 0,
  ];
  const chars = [
    ...charRec(49, 1, 2, 10, 20, 3, 4, 15), // '1'
    ...charRec(50, 20, 2, 12, 20, 1, 4, 16), // '2'
  ];
  const kerning = [...u32(49), ...u32(50), ...i16(-2)];

  return new Uint8Array([
    0x42, 0x4d, 0x46, 3, // "BMF" v3
    ...block(1, info),
    ...block(2, common),
    ...block(3, pageName),
    ...block(4, chars),
    ...block(5, kerning),
  ]);
}

// ---------------------------------------------------------------------------
// 1. 解析
// ---------------------------------------------------------------------------

describe('parseBmFontBin', () => {
  it('解析 info/common/pages/chars/kerning 五块', () => {
    const m = parseBmFontBin(buildTestFontBin());
    expect(m.fontSize).toBe(100);
    expect(m.lineHeight).toBe(100);
    expect(m.base).toBe(75);
    expect(m.scaleW).toBe(64);
    expect(m.scaleH).toBe(64);
    expect(m.pages).toEqual(['f_0.png']);
    expect(m.chars.get(49)).toEqual({ x: 1, y: 2, w: 10, h: 20, xoffset: 3, yoffset: 4, xadvance: 15, page: 0 });
    expect(m.chars.get(50)).toEqual({ x: 20, y: 2, w: 12, h: 20, xoffset: 1, yoffset: 4, xadvance: 16, page: 0 });
    expect(m.kernings.get(49 * 2 ** 32 + 50)).toBe(-2);
  });

  it('magic/版本不对 → 抛错', () => {
    expect(() => parseBmFontBin(new Uint8Array([0, 1, 2, 3]))).toThrow();
    expect(() => parseBmFontBin(new Uint8Array([0x42, 0x4d, 0x46, 2]))).toThrow();
  });

  it('真实资源 ComboNumerals-Bold.bin：数字 0-9 齐全、fontSize=100、单页 ComboNumerals-Bold_0.png', () => {
    const bin = readFileSync('public/fonts/combo/ComboNumerals-Bold.bin');
    const m = parseBmFontBin(new Uint8Array(bin.buffer, bin.byteOffset, bin.byteLength));
    expect(m.fontSize).toBe(100);
    expect(m.pages).toEqual(['ComboNumerals-Bold_0.png']);
    for (let code = 48; code <= 57; code++) {
      const g = m.chars.get(code);
      expect(g).toBeDefined();
      expect(g!.w).toBeGreaterThan(0);
      expect(g!.h).toBeGreaterThan(0);
      expect(g!.xadvance).toBeGreaterThan(0);
    }
    const png = readFileSync('public/fonts/combo/ComboNumerals-Bold_0.png');
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  });
});

// ---------------------------------------------------------------------------
// 2. 布局
// ---------------------------------------------------------------------------

describe('layoutDigits', () => {
  const m = parseBmFontBin(buildTestFontBin());

  it('单字符：width = xadvance；dx = xoffset；dy = yoffset − base（baseline 相对）', () => {
    const l = layoutDigits(m, 1);
    expect(l).not.toBeNull();
    expect(l!.width).toBe(15);
    expect(l!.placements).toHaveLength(1);
    expect(l!.placements[0].dx).toBe(3);
    expect(l!.placements[0].dy).toBe(4 - 75); // -71
    expect(l!.top).toBe(-71);
    expect(l!.bottom).toBe(-71 + 20);
  });

  it('两字符：kerning (1,2)=-2 生效（总宽 15−2+16=29），第二字符 dx = 13+1', () => {
    const l = layoutDigits(m, 12)!;
    expect(l.width).toBe(29);
    expect(l.placements).toHaveLength(2);
    expect(l.placements[1].dx).toBe(14);
  });

  it('缺失字符：跳过并按半个 fontSize 推进', () => {
    const l = layoutDigits(m, 19)!; // '9' 不在测试字体里
    expect(l.placements).toHaveLength(1);
    expect(l.width).toBe(15 + 50); // '1' + 半个 fontSize
  });
});

// ---------------------------------------------------------------------------
// 3. drawNumber（记录式 ctx + 可注入 tint 计数）
// ---------------------------------------------------------------------------

function recordingCtx() {
  const calls: { args: unknown[] }[] = [];
  const ctx = {
    globalAlpha: 1,
    drawImage: (...args: unknown[]) => calls.push({ args }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

function makeNumberFont(tintCounter: { n: number }) {
  const metrics = parseBmFontBin(buildTestFontBin());
  const fakeImage = { width: 64, height: 64 } as HTMLImageElement;
  const tint = (image: CanvasImageSource, colour: string): CanvasImageSource => {
    tintCounter.n += 1;
    return { tinted: true, image, colour } as unknown as CanvasImageSource;
  };
  return new BitmapNumberFont(metrics, fakeImage, tint);
}

describe('BitmapNumberFont.drawNumber', () => {
  it('pxHeight=fontSize → scale 1：源矩形原样，目标位置水平/垂直居中', () => {
    const font = makeNumberFont({ n: 0 });
    const { ctx, calls } = recordingCtx();
    // value=12：width=29，top=-71，bottom=-51（中点 -61）；cx=100, cy=50 → x0=85.5，baselineY=111。
    font.drawNumber(ctx, 12, 100, 50, 100, '#0b0b11');
    expect(calls).toHaveLength(2);
    // 字符 '1'：src (1,2,10,20) → dst (85.5+3, 111−71, 10, 20)。
    expect(calls[0].args.slice(1)).toEqual([1, 2, 10, 20, 88.5, 40, 10, 20]);
    // 字符 '2'：src (20,2,12,20) → dst (85.5+14, 40)。
    expect(calls[1].args.slice(1)).toEqual([20, 2, 12, 20, 99.5, 40, 12, 20]);
  });

  it('pxHeight=50 → scale 0.5（尺寸与位置同缩放）', () => {
    const font = makeNumberFont({ n: 0 });
    const { ctx, calls } = recordingCtx();
    font.drawNumber(ctx, 1, 0, 0, 50, '#fff');
    // width=15 → x0 = −3.75；mid = −61 → baselineY = 30.5；dst = (−3.75+1.5, 30.5−35.5, 5, 10)。
    expect(calls[0].args.slice(5)).toEqual([-2.25, -5, 5, 10]);
  });

  it('染色缓存：同 colour 两次调用只 tint 一次，不同 colour 各染一次', () => {
    const counter = { n: 0 };
    const font = makeNumberFont(counter);
    const { ctx } = recordingCtx();
    font.drawNumber(ctx, 1, 0, 0, 100, '#0b0b11');
    font.drawNumber(ctx, 2, 0, 0, 100, '#0b0b11');
    font.drawNumber(ctx, 1, 0, 0, 100, '#ffffff');
    expect(counter.n).toBe(2);
  });
});

describe('BitmapNumberFont 图集与染色缓存', () => {
  const metrics = parseBmFontBin(buildTestFontBin());
  const image = { width: 64, height: 64 } as HTMLImageElement;

  afterEach(() => { vi.unstubAllGlobals(); });

  it.each(['#ffffff', ' #FFF ', 'rgb(255, 255, 255)', 'white', 'RGBA(255, 255, 255, 1)', ' rgba( 255 , 255 , 255 , 1.00 ) '])(
    'defaultTint：纯白 %s 直接绘制原图，不创建 canvas',
    (colour) => {
      const createElement = vi.fn(() => ({ getContext: () => null }));
      vi.stubGlobal('document', { createElement });
      const { ctx, calls } = recordingCtx();
      new BitmapNumberFont(metrics, image).drawNumber(ctx, 1, 0, 0, 100, colour);
      expect(createElement).not.toHaveBeenCalled();
      expect(calls[0].args[0]).toBe(image);
    },
  );

  it.each(['wh ite', '#f ff'])('defaultTint：内部空白不能让 %s 匹配纯白', (colour) => {
    const createElement = vi.fn(() => ({ getContext: () => null }));
    vi.stubGlobal('document', { createElement });
    new BitmapNumberFont(metrics, image).drawNumber(recordingCtx().ctx, 1, 0, 0, 100, colour);
    expect(createElement).toHaveBeenCalledWith('canvas');
  });

  it('纯白原图不注册 contextlost 监听器', () => {
    const addEventListener = vi.fn();
    const original = { width: 64, height: 64, addEventListener } as unknown as HTMLImageElement;
    new BitmapNumberFont(metrics, original).drawNumber(recordingCtx().ctx, 1, 0, 0, 100, '#fff');
    expect(addEventListener).not.toHaveBeenCalled();
  });

  it('非 canvas 图源即使宽高为零也继续复用缓存', () => {
    const tint = vi.fn(() => ({ width: 0, height: 0 }) as HTMLImageElement);
    const font = new BitmapNumberFont(metrics, image, tint);
    const { ctx } = recordingCtx();
    font.drawNumber(ctx, 1, 0, 0, 100, '#16161e');
    font.drawNumber(ctx, 2, 0, 0, 100, '#16161e');
    expect(tint).toHaveBeenCalledOnce();
  });

  it.each([false, true])('defaultTint：非白色优先请求 willReadFrequently，首次返回 null = %s', (fallback) => {
    const offscreen = { drawImage: vi.fn(), fillRect: vi.fn() };
    const getContext = vi.fn((): typeof offscreen | null => offscreen);
    if (fallback) getContext.mockReturnValueOnce(null);
    const canvas = { getContext };
    const createElement = vi.fn(() => canvas);
    vi.stubGlobal('document', { createElement });
    const { ctx, calls } = recordingCtx();
    new BitmapNumberFont(metrics, image).drawNumber(ctx, 1, 0, 0, 100, '#16161e');
    expect(createElement).toHaveBeenCalledWith('canvas');
    expect(getContext).toHaveBeenNthCalledWith(1, '2d', { willReadFrequently: true });
    expect(getContext).toHaveBeenCalledTimes(fallback ? 2 : 1);
    if (fallback) expect(getContext).toHaveBeenNthCalledWith(2, '2d');
    expect(calls[0].args[0]).toBe(canvas);
  });

  it.each(['isContextLost', 'width', 'height', 'contextlost'])('缓存失效后重新染色：%s', (reason) => {
    const isContextLost = vi.fn(() => false);
    const first = Object.assign(new EventTarget(), {
      width: 64, height: 64, getContext: () => ({ isContextLost }),
    });
    const replacement = { width: 64, height: 64 } as HTMLCanvasElement;
    const tint = vi.fn(() => replacement).mockReturnValueOnce(first as unknown as HTMLCanvasElement);
    const font = new BitmapNumberFont(metrics, image, tint);
    const { ctx, calls } = recordingCtx();
    const draw = () => font.drawNumber(ctx, 1, 0, 0, 100, '#16161e');
    draw();
    draw();
    expect(tint).toHaveBeenCalledTimes(1);
    if (reason === 'isContextLost') isContextLost.mockReturnValue(true);
    if (reason === 'width') first.width = 0;
    if (reason === 'height') first.height = 0;
    if (reason === 'contextlost') first.dispatchEvent(new Event('contextlost'));
    draw();
    expect(tint).toHaveBeenCalledTimes(2);
    expect(calls[2].args[0]).toBe(replacement);
    // 旧画布的延迟事件不能清掉新缓存。
    first.dispatchEvent(new Event('contextlost'));
    draw();
    expect(tint).toHaveBeenCalledTimes(2);
  });

  it('decode 同步抛错时 onload 正常结束且字体加载完成', async () => {
    const img = {
      onload: vi.fn(),
      decode: vi.fn(() => { throw new Error('decode failed'); }),
    };
    vi.stubGlobal('document', {});
    vi.stubGlobal('Image', function () { return img; });
    vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: () => buildTestFontBin().buffer }));
    const loading = BitmapNumberFont.load('f.bin', 'f_0.png');
    await img.onload();
    expect(img.decode).toHaveBeenCalledOnce();
    await expect(loading).resolves.toBeInstanceOf(BitmapNumberFont);
  });

  it('load 等待图集解码，decode 拒绝时仍可使用已加载的图片', async () => {
    let rejectDecode!: () => void;
    const pending = new Promise<void>((_, reject) => { rejectDecode = reject; });
    const decode = vi.fn(() => pending);
    vi.stubGlobal('document', {});
    vi.stubGlobal('Image', class {
      onload!: () => void;
      decode = decode;
      constructor() { queueMicrotask(() => this.onload()); }
    });
    vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: () => buildTestFontBin().buffer }));
    const loaded = vi.fn();
    const loading = BitmapNumberFont.load('f.bin', 'f_0.png').then(loaded);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(decode).toHaveBeenCalledOnce();
    expect(loaded).not.toHaveBeenCalled();
    rejectDecode();
    await loading;
    expect(loaded).toHaveBeenCalledWith(expect.any(BitmapNumberFont));
  });
});

// ---------------------------------------------------------------------------
// 4. 集成：Playfield / 时间轴行
// ---------------------------------------------------------------------------

interface Rec {
  calls: { m: string; args: unknown[]; fillStyle?: string; font?: string }[];
  ctx: CanvasRenderingContext2D;
}

function makeRec(): Rec {
  const calls: Rec['calls'] = [];
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: '',
    lineJoin: '',
    font: '',
    textAlign: '',
    textBaseline: '',
    beginPath: () => calls.push({ m: 'beginPath', args: [] }),
    closePath: () => calls.push({ m: 'closePath', args: [] }),
    arc: (...args: number[]) => calls.push({ m: 'arc', args }),
    fill: () => calls.push({ m: 'fill', args: [], fillStyle: ctx.fillStyle }),
    stroke: () => calls.push({ m: 'stroke', args: [] }),
    fillText: (...args: unknown[]) => calls.push({ m: 'fillText', args, fillStyle: ctx.fillStyle, font: ctx.font }),
    drawImage: (...args: unknown[]) => calls.push({ m: 'drawImage', args }),
    moveTo: () => {},
    lineTo: () => {},
    rect: () => {},
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    setLineDash: () => {},
  };
  return { calls, ctx: ctx as unknown as CanvasRenderingContext2D };
}

function numberFontStub(log: unknown[][]) {
  return {
    drawNumber: (...args: unknown[]) => {
      log.push(args);
    },
  } as unknown as BitmapNumberFont;
}

function makeCircleDerived() {
  const data = createEmptyBeatmapData();
  data.difficulty = { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 };
  const tp: TimingPointRow = { time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 };
  data.timingPoints = [tp];
  data.hitObjects.push(createCircle({ id: 'c', x: 100, y: 100, time: 5000 }));
  const derived = new EditorDerivedState(new EditorBeatmap(data));
  return { derived, d: derived.objects[0] };
}

describe('drawDerivedObject：combo 数字字体接线', () => {
  const fakeBodyCache = { get: () => null, invalidate: () => {} } as unknown as SliderBodyCache;

  function params(rec: Rec, derived: EditorDerivedState, numberFont: BitmapNumberFont | null): DrawParams {
    return {
      ctx: rec.ctx,
      time: 4900,
      mode: 'gameplay',
      preempt: derived.preempt,
      fadeIn: derived.fadeIn,
      radius: derived.circleRadius,
      scale: derived.circleScale,
      bodyCache: fakeBodyCache,
      comboColourOf: () => [255, 192, 192],
      comboNumberOf: () => 7,
      numberFont,
    };
  }

  it('numberFont 存在 → sprite 绘制（value/cx/cy/pxHeight/colour 透传），不再 fillText', () => {
    const { derived, d } = makeCircleDerived();
    const rec = makeRec();
    const log: unknown[][] = [];
    drawDerivedObject(params(rec, derived, numberFontStub(log)), d);
    expect(log).toHaveLength(1);
    const [, value, x, y, pxHeight, colour] = log[0] as [unknown, number, number, number, number, string];
    expect(value).toBe(7);
    expect(x).toBe(100);
    expect(y).toBe(100);
    expect(pxHeight).toBeCloseTo(derived.circleRadius * 0.7, 6);
    expect(colour).toBe('#ffffff'); // 2026-10-08 扁平皮肤：深核心上白数字
    expect(rec.calls.some((c) => c.m === 'fillText')).toBe(false);
  });

  it('numberFont 缺失 → Trebuchet fillText 回退（旧行为不变）', () => {
    const { derived, d } = makeCircleDerived();
    const rec = makeRec();
    drawDerivedObject(params(rec, derived, null), d);
    const ft = rec.calls.find((c) => c.m === 'fillText');
    expect(ft).toBeDefined();
    expect(ft!.font).toContain('Trebuchet MS');
    expect(ft!.args[0]).toBe('7');
  });
});

describe('drawTimelineObjectRow：combo 数字字体接线', () => {
  it('numberFont 存在 → sprite 绘制（#ffffff）；缺失 → fillText 回退', () => {
    const { d } = makeCircleDerived();
    const base: Omit<ObjectRowDrawParams, 'numberFont'> = {
      ctx: makeRec().ctx,
      toX: (t) => t / 10,
      laneCy: 20,
      radius: 10,
      comboColourOf: () => [255, 192, 192],
      comboNumberOf: () => 3,
      isSelected: () => false,
    };

    const log: unknown[][] = [];
    const rec1 = makeRec();
    drawTimelineObjectRow({ ...base, ctx: rec1.ctx, numberFont: numberFontStub(log) }, [d]);
    expect(log).toHaveLength(1);
    expect((log[0] as unknown[])[5]).toBe('#ffffff');
    expect(rec1.calls.some((c) => c.m === 'fillText')).toBe(false);

    const rec2 = makeRec();
    drawTimelineObjectRow({ ...base, ctx: rec2.ctx }, [d]);
    expect(rec2.calls.some((c) => c.m === 'fillText' && c.args[0] === '3')).toBe(true);
  });
});
