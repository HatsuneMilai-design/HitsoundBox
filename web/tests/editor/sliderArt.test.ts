// 滑条美术整改（A1）测试：
// 1. sliderBody.ts：SLIDER_BODY_RADIUS_FACTOR = 0.9——body 半径 = 物件半径 × 0.9，
//    rim 与全部描边层等比缩（stub document + 记录式 fake ctx 记录 stroke 时的 lineWidth）。
// 2. objectRenderer.ts：绘制顺序（ppy DrawableSlider 对齐）——body → 尾圈 → tick 点 →
//    折返圈 → 折返箭头 → 头圈 → 球（最上；节点圈按时间降序 = 早节点压晚节点）。
//    用记录式 fake ctx 断言调用序；滚动球两模式统一 editor 款（0.9R 半透明纯白，
//    白球无描边；2026-11-07 增加 Argon 跟随圈（在白球之下）。
//    2026-10-06 命中爆炸规格：爆炸窗内头圈两层缩放渐隐（无大球），
//    故绘制顺序按三阶段断言——命中前（头圈在、球未出）、爆炸窗内（头槽两层小炸、数字在）、
//    爆炸后（头槽零绘制、其余顺序不变）。

import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderedCircleRadius } from '@/editor/playfield/circleSize';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState, type DerivedObject } from '@/editor/playfield/derivedState';
import { drawDerivedObject, type DrawParams } from '@/editor/playfield/objectRenderer';
import { circleSkin, rgbCss } from '@/editor/playfield/objectSkin';
import { CustomSkinRenderer } from '@/editor/skin/skinRenderer';
import { DEFAULT_SKIN_CONFIG } from '@/editor/skin/types';
import {
  renderSliderBody,
  SLIDER_BODY_RADIUS_FACTOR,
  SliderBodyCache,
} from '@/editor/playfield/sliderBody';

// ---------------------------------------------------------------------------
// 记录式 fake ctx（stroke 时快照 lineWidth）
// ---------------------------------------------------------------------------

interface DrawCall {
  m: string;
  args: number[];
  /** stroke 调用时的 lineWidth 快照。 */
  lineWidth?: number;
  /** fill 调用时的 fillStyle 快照（命中爆炸黑球断言用）。 */
  fillStyle?: string;
  /** stroke 调用时的 strokeStyle 快照。 */
  strokeStyle?: string;
  imageKey?: string;
}

function makeRecordingCtx() {
  const calls: DrawCall[] = [];
  const ctx = {
    calls,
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
    stroke: () => calls.push({ m: 'stroke', args: [], lineWidth: ctx.lineWidth, strokeStyle: ctx.strokeStyle }),
    fillText: (...args: number[]) => calls.push({ m: 'fillText', args }),
    drawImage: (image: { testKey?: string }, ...args: number[]) => calls.push({ m: 'drawImage', args: [image as unknown as number, ...args], imageKey: image.testKey }),
    moveTo: (...args: number[]) => calls.push({ m: 'moveTo', args }),
    lineTo: (...args: number[]) => calls.push({ m: 'lineTo', args }),
    save: () => calls.push({ m: 'save', args: [] }),
    restore: () => calls.push({ m: 'restore', args: [] }),
    translate: (...args: number[]) => calls.push({ m: 'translate', args }),
    rotate: (...args: number[]) => calls.push({ m: 'rotate', args }),
    scale: (...args: number[]) => calls.push({ m: 'scale', args }),
  };
  return ctx;
}

// ---------------------------------------------------------------------------
// sliderBody：半径因子
// ---------------------------------------------------------------------------

describe('sliderBody：SLIDER_BODY_RADIUS_FACTOR', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('常量 = 0.9', () => {
    expect(SLIDER_BODY_RADIUS_FACTOR).toBe(0.9);
  });

  it('body 全部描边层（含 rim）按 0.9 等比缩', () => {
    const rec = makeRecordingCtx();
    const fakeCanvas = { width: 0, height: 0, getContext: () => rec };
    vi.stubGlobal('document', { createElement: () => fakeCanvas });

    const radius = 50;
    const sprite = renderSliderBody(
      [
        { x: 0, y: 0 },
        { x: 200, y: 0 },
      ],
      radius,
      [255, 128, 192],
    );
    expect(sprite).not.toBeNull();

    const strokeWidths = rec.calls.filter((c) => c.m === 'stroke').map((c) => c.lineWidth!);
    // 2026-10-06：内部改纯色后只余两层——rim + 纯色填充（2026-10-08 扁平皮肤：combo 色 rim + 深核心）。
    expect(strokeWidths.length).toBe(2);
    const rim = Math.max(2, radius * SLIDER_BODY_RADIUS_FACTOR * 0.12);
    const bodyR = radius * SLIDER_BODY_RADIUS_FACTOR;
    // rim 线宽 = 2×(bodyRadius+rim)；纯色内部线宽 = 2×bodyRadius。
    expect(strokeWidths[0]).toBeCloseTo(2 * (bodyR + rim), 6);
    expect(strokeWidths[1]).toBeCloseTo(2 * bodyR, 6);
    // 2026-10-08 扁平皮肤：rim = combo 色、内部 = 与圆圈同款深核心（纯色，非多层渐变）。
    const styles = rec.calls.filter((c) => c.m === 'stroke').map((c) => c.strokeStyle);
    expect(styles).toEqual([rgbCss([255, 128, 192]), rgbCss(circleSkin([255, 128, 192], false).core)]);
  });

  it('rim 的 2px 下限仍生效（小半径不破图）', () => {
    const rec = makeRecordingCtx();
    const fakeCanvas = { width: 0, height: 0, getContext: () => rec };
    vi.stubGlobal('document', { createElement: () => fakeCanvas });

    const sprite = renderSliderBody(
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ],
      5, // 极小半径：rim 按下限 2px
      [255, 128, 192],
    );
    expect(sprite).not.toBeNull();
    const strokeWidths = rec.calls.filter((c) => c.m === 'stroke').map((c) => c.lineWidth!);
    // 最外层 = 2 × (0.9·5 + 2)。
    expect(strokeWidths[0]).toBeCloseTo(2 * (5 * SLIDER_BODY_RADIUS_FACTOR + 2), 6);
  });
});

// ---------------------------------------------------------------------------
// objectRenderer：绘制顺序
// ---------------------------------------------------------------------------

function redLine(partial: Partial<TimingPointRow> = {}): TimingPointRow {
  return {
    time: 0,
    beatLength: 500,
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 100,
    uninherited: true,
    effects: 0,
    ...partial,
  };
}

describe('drawDerivedObject：滑条绘制顺序', () => {
  function makeSliderDerived() {
    const data = createEmptyBeatmapData();
    data.difficulty = { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 };
    data.timingPoints = [redLine({ time: 0 })];
    data.hitObjects.push(
      createSlider({
        id: 's1',
        x: 100,
        y: 100,
        time: 2000,
        spanCount: 2, // 折返滑条：repeat 在路径末端，尾回到路径起点。
        curvePoints: [
          { x: 100, y: 100, type: 'L' },
          { x: 300, y: 100 },
        ],
        pixelLength: 200,
      }),
    );
    const bm = new EditorBeatmap(data);
    const derived = new EditorDerivedState(bm);
    return { derived, d: derived.objects[0], radius: derived.circleRadius };
  }

  const bodyCache = {
    get: () => ({ canvas: {} as HTMLCanvasElement, minX: 0, minY: 0, width: 10, height: 10 }),
    invalidate: () => {},
  } as unknown as SliderBodyCache;

  function renderAt(derived: EditorDerivedState, d: DerivedObject, time: number) {
    const rec = makeRecordingCtx();
    const params: DrawParams = {
      ctx: rec as unknown as CanvasRenderingContext2D,
      time,
      preempt: derived.preempt,
      fadeIn: derived.fadeIn,
      radius: derived.circleRadius,
      scale: derived.circleScale,
      bodyCache,
      reverseArrowAtlas: { testKey: 'atlas' } as unknown as CanvasImageSource,
      comboColourOf: () => [255, 192, 0],
      comboNumberOf: () => 1,
    };
    drawDerivedObject(params, d);
    return rec;
  }

  function orderInfo(rec: ReturnType<typeof makeRecordingCtx>) {
    const calls = rec.calls;
    const arcs = calls
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => c.m === 'arc')
      .map(({ c, i }) => ({ i, x: c.args[0], y: c.args[1], r: c.args[2] }));
    const idxOf = (m: string) => calls.findIndex((c) => c.m === m);
    return { calls, arcs, idxOf };
  }

  it.each([true, false])('Legacy代理层：头底图在箭头下，数字与overlay在箭头上（overlayAboveNumber=%s）', overlayAboveNumber => {
    const { derived, d } = makeSliderDerived(), rec = makeRecordingCtx();
    const image = (testKey: string) => ({ testKey, naturalWidth: 128, naturalHeight: 128 }) as unknown as HTMLImageElement;
    const skin = new CustomSkinRenderer({ hitcircle: image('circle'), hitcircleoverlay: image('overlay'),
      sliderstartcircle: image('head-base'), sliderstartcircleoverlay: image('head-overlay'),
      reversearrow: image('arrow'), 'default-1': image('number') }, { ...DEFAULT_SKIN_CONFIG, overlayAboveNumber });
    drawDerivedObject({ ctx: rec as unknown as CanvasRenderingContext2D, time: 1900, mode: 'editor',
      preempt: derived.preempt, fadeIn: derived.fadeIn, radius: derived.circleRadius, scale: derived.circleScale,
      bodyCache, skin, comboColourOf: () => [255, 255, 255], comboNumberOf: () => 1 }, d);
    const index = (key: string) => rec.calls.findIndex(c => c.imageKey === key);
    for (const key of ['head-base', 'head-overlay', 'arrow', 'number']) expect(index(key), key).toBeGreaterThan(-1);
    expect(index('head-base')).toBeLessThan(index('arrow'));
    expect(index('arrow')).toBeLessThan(index('head-overlay'));
    expect(index('arrow')).toBeLessThan(index('number'));
    expect(index('number') < index('head-overlay')).toBe(overlayAboveNumber);
  });

  it('Default命中前：body → 尾圈 → tick → 折返圈 → 箭头 → 头圈；球未出现', () => {
    const { derived, d, radius } = makeSliderDerived();
    const circleRadius = renderedCircleRadius(radius);
    const rec = renderAt(derived, d, 1900);

    const { arcs, idxOf } = orderInfo(rec);
    const iBody = idxOf('drawImage');
    expect(iBody).toBeGreaterThanOrEqual(0);
    expect(Math.min(...arcs.map((a) => a.i))).toBeGreaterThan(iBody);

    const tickArcs = arcs.filter((a) => a.r < radius * 0.3);
    expect(tickArcs.length).toBeGreaterThan(0);

    // 节点圈按时间层级（晚节点先画、早节点在上）：尾圈 (100,100) → 折返圈 (300,100) → 头圈 (100,100)。
    // ppy 对齐：尾圈在 tick 点之前（tail proxied under repeats/ticks）。
    const startArcs = arcs.filter((a) => Math.abs(a.x - 100) < 1 && Math.abs(a.r - circleRadius) < 1e-6);
    expect(startArcs).toHaveLength(2); // 尾圈（先画） + 头圈（后画），两段滑条头尾同位。
    const tailArc = startArcs[0];
    const headArc = startArcs[1];
    const endArcs = arcs.filter((a) => Math.abs(a.x - 300) < 1 && Math.abs(a.r - circleRadius) < 1e-6);
    expect(endArcs).toHaveLength(1); // 远端只有折返圈。
    expect(tailArc.i).toBeLessThan(endArcs[0].i);
    expect(Math.min(...tickArcs.map((a) => a.i))).toBeGreaterThan(tailArc.i); // tick 在尾圈之上
    expect(headArc.i).toBeGreaterThan(endArcs[0].i); // 头圈（最早节点）最上
    expect(idxOf('fillText')).toBeGreaterThan(headArc.i);
    // 折返箭头贴折返圈（在头圈之下）。
    const iRotate = idxOf('rotate');
    expect(iRotate).toBeGreaterThan(endArcs[0].i);
    expect(iRotate).toBeLessThan(headArc.i);
    const glyph = rec.calls.find(c => c.imageKey === 'atlas')!;
    expect(glyph.args.slice(1, 5)).toEqual([742, 696, 49, 81]);
    // rotate 之后的弧都属于头部（头圈 + approach 缩圈）。
    expect(arcs.filter((a) => a.i > iRotate).every((a) => Math.abs(a.x - 100) < 1)).toBe(true);

    // 球/follow 未出现（t < time）；无命中爆炸黑球、无大球。
    expect(arcs.some((a) => Math.abs(a.r - radius * 1.6) < 1e-6)).toBe(false);
    expect(arcs.some((a) => Math.abs(a.r - radius * 0.5) < 1e-6)).toBe(false);
    expect(rec.calls.some((c) => c.m === 'fill' && c.fillStyle === 'rgb(20,20,24)')).toBe(false);
    expect(arcs.some((a) => Math.abs(a.r - radius * 1.7) < 1e-6)).toBe(false);
  });

  it('爆炸窗内（t=2120，p=0.5）：头圈两层 1.3R·α=0.5 缩放渐隐（无大球），尾/折返/箭头/球顺序不变', () => {
    const { derived, d, radius } = makeSliderDerived();
    const circleRadius = renderedCircleRadius(radius);
    const rec = renderAt(derived, d, 2120); // 命中后 120ms（HIT_FADE 半程）

    const { arcs, idxOf } = orderInfo(rec);
    const iBody = idxOf('drawImage');
    expect(iBody).toBeGreaterThanOrEqual(0);

    // 头圈两层同步缩放渐隐：r=1.3R combo fill α=0.5 at (100,100)；数字已于 65ms 先淡出（dt=120>65 不再画）。
    const headArc = arcs.find((a) => Math.abs(a.x - 100) < 1 && Math.abs(a.r - circleRadius * 1.3) < 1e-6);
    expect(headArc).toBeDefined();
    expect(idxOf('fillText')).toBe(-1); // 数字 65ms 渐隐已结束，两层继续缩放渐隐至 240ms
    const headFill = rec.calls.find((c) => c.m === 'fill' && c.fillStyle === rgbCss(circleSkin([255, 192, 0], false).core));
    expect(headFill).toBeDefined();

    // 大爆炸球整体移除：无 1.7R 弧（p=0.5 的旧球径）。
    expect(arcs.some((a) => Math.abs(a.x - 100) < 1 && Math.abs(a.r - radius * 1.7) < 1e-6)).toBe(false);

    // 节点圈时间层级：尾圈 (100,100) → 折返圈 (300,100) 在头圈之下；ppy：tick 在尾圈之上。
    const tickArcs = arcs.filter((a) => a.r < radius * 0.3);
    const tailArc = arcs.find((a) => Math.abs(a.x - 100) < 1 && Math.abs(a.r - circleRadius) < 1e-6);
    expect(tailArc).toBeDefined();
    const endArcs = arcs.filter((a) => Math.abs(a.x - 300) < 1 && Math.abs(a.r - circleRadius) < 1e-6);
    expect(endArcs).toHaveLength(1);
    expect(tailArc!.i).toBeLessThan(endArcs[0].i);
    expect(Math.min(...tickArcs.map((a) => a.i))).toBeGreaterThan(tailArc!.i); // tick 在尾圈之上
    expect(endArcs[0].i).toBeLessThan(headArc!.i);
    const iRotate = idxOf('rotate');
    expect(iRotate).toBeGreaterThan(endArcs[0].i);
    expect(iRotate).toBeLessThan(headArc!.i);

    // 滚动球仍为0.9R纯白；Argon跟随圈在白球之下，均在节点圈之后。
    const ball = arcs.find((a) => Math.abs(a.r - radius * 0.9) < 1e-6);
    expect(ball).toBeDefined();
    expect(ball!.i).toBeGreaterThan(headArc!.i);
    expect(arcs.some((a) => a.r > radius * 2)).toBe(true);
    expect(arcs.some((a) => Math.abs(a.r - radius * 0.5) < 1e-6)).toBe(false); // 旧 0.5R 球不再
  });

  it('爆炸后（t=2400）：头圈已消失、起点仅余尾圈；body/tick/尾圈/折返/球顺序不变（球最上）', () => {
    const { derived, d, radius } = makeSliderDerived();
    const circleRadius = renderedCircleRadius(radius);
    const rec = renderAt(derived, d, 2400); // 击打区间内（球可见）且 alpha=1，爆炸（240ms）已结束

    const { arcs, idxOf } = orderInfo(rec);

    // 1. body 最先（drawImage 在所有 arc 之前）。
    const iBody = idxOf('drawImage');
    expect(iBody).toBeGreaterThanOrEqual(0);
    expect(Math.min(...arcs.map((a) => a.i))).toBeGreaterThan(iBody);

    // 2. tick（ppy DrawableSliderTick：外半径 R/8 的白边圆，< 0.3R）在 body 之后。
    const tickArcs = arcs.filter((a) => a.r < radius * 0.3);
    expect(tickArcs.length).toBeGreaterThan(0);
    expect(Math.min(...tickArcs.map((a) => a.i))).toBeGreaterThan(iBody);

    // 3. 尾圈 (100,100) → 折返圈 (300,100)：晚节点尾先画。
    const startArcs = arcs.filter((a) => Math.abs(a.x - 100) < 1 && Math.abs(a.r - circleRadius) < 1e-6);
    expect(startArcs).toHaveLength(1); // 头圈已消失，起点只余尚未到点的尾圈。
    const endArcs = arcs.filter((a) => Math.abs(a.x - 300) < 1 && Math.abs(a.r - circleRadius) < 1e-6);
    expect(endArcs).toHaveLength(1);
    const iTailCircle = startArcs[0].i;
    const iReverseCircle = endArcs[0].i;

    // 4. 头圈及其数字不再绘制（爆炸 240ms 已结束；同位尾圈仍在，无大球）。
    expect(idxOf('fillText')).toBe(-1);
    expect(rec.calls.some((c) => c.m === 'fill' && c.fillStyle === 'rgb(20,20,24)')).toBe(false);
    expect(arcs.some((a) => Math.abs(a.r - radius * 1.7) < 1e-6)).toBe(false);

    // 5. 顺序（ppy）：尾圈 < tick < 折返圈 < 折返箭头 < 球/follow（最上）。
    expect(Math.min(...tickArcs.map((a) => a.i))).toBeGreaterThan(iTailCircle); // tick 在尾圈之上
    expect(iTailCircle).toBeLessThan(iReverseCircle);
    const iRotate = idxOf('rotate'); // 折返箭头绘制入口
    expect(iRotate).toBeGreaterThan(iReverseCircle);

    // 6. 白球仍最上，其下方增加 Argon 跟随圈。
    const ball = arcs.find((a) => Math.abs(a.r - radius * 0.9) < 1e-6);
    expect(ball).toBeDefined();
    expect(ball!.i).toBeGreaterThan(iRotate);
    expect(arcs.some((a) => a.r > radius * 2)).toBe(true);
    // 球心在路径中段（t=2400 → 首 span 进度 ≈0.56 → x 在 (100,300) 内）。
    expect(ball!.x).toBeGreaterThan(100);
    expect(ball!.x).toBeLessThan(300);
  });
});
