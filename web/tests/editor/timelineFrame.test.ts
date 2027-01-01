import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SliderBodyCache } from '@/editor/playfield/sliderBody';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import type { EditorClockLike } from '@/editor/core/editorClock';
import { EditorSelection } from '@/editor/core/selection';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { CustomSkinRenderer } from '@/editor/skin/skinRenderer';
import { DEFAULT_SKIN_CONFIG } from '@/editor/skin/types';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import type { GeometryPreview } from '@/editor/playfield/geometryEditing';
import { TimelineCanvas, type TimelineCanvasOptions } from '@/editor/timeline/TimelineCanvas';
import { COLOURS, type WaveformSource } from '@/editor/timeline/lanes';
import type { QuickAddHit } from '@/editor/timeline/quickTiming';
import type { GhostState, SliderGhost } from '@/editor/input/tools';
import { TimelineViewport } from '@/editor/timeline/viewport';

class ControlledClock implements EditorClockLike {
  time = 1000;
  isPlaying = true;
  seekAnimating = false;
  seekSerial = 0;
  minTime = Number.NEGATIVE_INFINITY;
  maxTime = Number.POSITIVE_INFINITY;

  get currentTime(): number { return this.time; }
  play(): void { this.isPlaying = true; }
  pause(): void { this.isPlaying = false; }
  seek(time: number): void {
    this.time = Math.max(this.minTime, Math.min(this.maxTime, time));
    this.seekAnimating = false;
  }
  subscribe(): () => void { return () => {}; }
}

beforeEach(() => vi.spyOn(SliderBodyCache.prototype, 'get').mockReturnValue({ canvas: {} as HTMLCanvasElement, minX: -14, minY: -14, width: 100, height: 28 }));

interface Point { x: number; y: number }
interface Stroke { colour: string | CanvasGradient | CanvasPattern; path: Point[]; width: number }

function recordingContext() {
  const strokes: Stroke[] = [];
  let path: Point[] = [];
  const ctx = {
    fillStyle: '' as string | CanvasGradient | CanvasPattern,
    strokeStyle: '' as string | CanvasGradient | CanvasPattern,
    globalAlpha: 1,
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'middle',
    shadowBlur: 0,
    shadowColor: '',
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: () => { path = []; },
    closePath: vi.fn(),
    moveTo: (x: number, y: number) => { path.push({ x, y }); },
    lineTo: (x: number, y: number) => { path.push({ x, y }); },
    arc: vi.fn(),
    arcTo: vi.fn(),
    roundRect: vi.fn(),
    setLineDash: vi.fn(),
    fill: vi.fn(),
    stroke: () => { strokes.push({ colour: ctx.strokeStyle, path: [...path], width: ctx.lineWidth }); },
    rect: vi.fn(), clip: vi.fn(),
    fillText: vi.fn(),
    measureText: (text: string) => ({ width: text.length * 6 }),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    createLinearGradient: () => ({ addColorStop: vi.fn() }),
    createRadialGradient: () => ({ addColorStop: vi.fn() }),
  };
  return { ctx, strokes };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** 最小 DOM 树保留真实父子关系，检查独立标记与宿主生命周期。 */
class FakeElement {
  readonly tagName: string;
  parentElement: FakeElement | null = null;
  readonly children: FakeElement[] = [];
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, EventListener>();
  className = '';
  title = '';
  width = 0;
  height = 0;
  ownWidth = 1000;
  ownHeight = 160;
  readonly setPointerCapture = vi.fn();
  readonly releasePointerCapture = vi.fn();
  constructor(tagName: string) { this.tagName = tagName.toUpperCase(); }
  get clientWidth(): number { return this.parentElement?.clientWidth ?? this.ownWidth; }
  get clientHeight(): number { return this.parentElement?.clientHeight ?? this.ownHeight; }
  appendChild(child: FakeElement): FakeElement { child.parentElement = this; this.children.push(child); return child; }
  append(...children: FakeElement[]): void { for (const child of children) this.appendChild(child); }
  remove(): void {
    const parent = this.parentElement;
    if (parent) parent.children.splice(parent.children.indexOf(this), 1);
    this.parentElement = null;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'class') this.className = value;
    if (name === 'data-testid') this.dataset.testid = value;
  }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  addEventListener(name: string, listener: EventListener): void { this.listeners.set(name, listener); }
  removeEventListener(name: string): void { this.listeners.delete(name); }
  getBoundingClientRect() { return { left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight }; }
}

/** 只替换浏览器宿主：真实 rAF 入口、视口及全部时间轴渲染阶段照常执行。 */
function timelineFixture(withTiming = false, options: Partial<TimelineCanvasOptions> = {}) {
  const clock = new ControlledClock();
  const viewport = new TimelineViewport();
  viewport.setContentRange(0, 60000);
  viewport.setVisibleMs(500);
  const { ctx, strokes } = recordingContext();
  const container = new FakeElement('section');
  const existingChild = container.appendChild(new FakeElement('span'));
  const elements: FakeElement[] = [];
  const windowListeners = new Map<string, Set<EventListener>>();
  const windowStub = {
    devicePixelRatio: 1,
    addEventListener(name: string, listener: EventListener): void {
      const listeners = windowListeners.get(name) ?? new Set<EventListener>();
      listeners.add(listener);
      windowListeners.set(name, listeners);
    },
    removeEventListener(name: string, listener: EventListener): void {
      windowListeners.get(name)?.delete(listener);
    },
  };
  const createElement = (tag: string) => {
    const element = tag === 'canvas'
      ? Object.assign(new FakeElement(tag), { getContext: () => ctx, ownerDocument: document })
      : new FakeElement(tag);
    elements.push(element);
    return element;
  };
  let perfTime = 100;
  let nextRafId = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const documentElement = new FakeElement('html');
  vi.stubGlobal('document', Object.assign(new EventTarget(), { createElement, documentElement, defaultView: windowStub }));
  vi.stubGlobal('window', windowStub);
  let onResize: () => void = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { onResize = callback; }
    observe(): void {}
    disconnect(): void { disconnect(); }
  });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++nextRafId, callback);
    return nextRafId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
  vi.spyOn(performance, 'now').mockImplementation(() => perfTime);
  const renderErrors = vi.spyOn(console, 'error').mockImplementation(() => {});
  let duringWaveform: () => void = () => {};
  const waveform: WaveformSource = {
    peaks: vi.fn(() => {
      duringWaveform();
      return { min: [-0.5], max: [0.5] };
    }),
  };
  const data = createEmptyBeatmapData();
  data.timingPoints = withTiming ? [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 }] : [];
  const beatmap = new EditorBeatmap(data);
  const derived = new EditorDerivedState(beatmap);
  const selection = new EditorSelection(beatmap);
  const onQuickAddHover = vi.fn<(hit: QuickAddHit | null) => void>();
  const onTimingClick = vi.fn();
  const timeline = new TimelineCanvas(container as unknown as HTMLElement, { clock, viewport, derived, selection, waveform, onQuickAddHover, onTimingClick, ...options });
  const canvas = elements.find((element) => element.tagName === 'CANVAS');
  if (!canvas) throw new Error('Timeline did not create its content canvas');
  cleanups.push(() => { timeline.dispose(); derived.dispose(); selection.dispose(); });

  const frame = () => {
    perfTime += 16;
    const scheduled = frames.entries().next().value as [number, FrameRequestCallback] | undefined;
    expect(scheduled, '时间轴必须继续安排 rAF').toBeDefined();
    if (!scheduled) throw new Error('Missing scheduled timeline frame');
    frames.delete(scheduled[0]);
    scheduled[1](perfTime);
    expect(renderErrors, '真实渲染阶段不能因 fake canvas 不完整而被跳过').not.toHaveBeenCalled();
  };
  const marker = () => {
    const found = elements.find((element) => element.dataset.testid === 'timeline-centre-marker');
    expect(found, '中央标记必须为独立 DOM 层').toBeDefined();
    if (!found) throw new Error('Missing fixed centre marker');
    return found;
  };
  const pointer = (name: string, x: number, y = 70, overrides: Partial<PointerEvent> = {}) => {
    const listener = canvas.listeners.get(name);
    expect(listener).toBeDefined();
    listener?.({ type: name, clientX: x, clientY: y, button: 0, pointerId: 1, ctrlKey: false, metaKey: false, ...overrides } as unknown as Event);
  };
  const windowEvent = (name: string, overrides: Record<string, unknown> = {}) => {
    const listeners = windowListeners.get(name);
    expect(listeners?.size, `window ${name} listener`).toBeGreaterThan(0);
    for (const listener of listeners ?? []) listener({ type: name, ...overrides } as unknown as Event);
  };
  return {
    clock, viewport, beatmap, selection, derived, ctx, waveform, frame, marker, pointer, windowEvent, container, existingChild, canvas, elements,
    onQuickAddHover, onTimingClick, frames, disconnect, strokes,
    resize: (width: number, height: number, dpr: number) => {
      container.ownWidth = width; container.ownHeight = height; windowStub.devicePixelRatio = dpr; onResize();
    },
    wheel: (x: number, deltaY: number) => {
      canvas.listeners.get('wheel')?.({ clientX: x, deltaY, deltaMode: 0, altKey: true, ctrlKey: false, metaKey: false, preventDefault: vi.fn() } as unknown as Event);
    },
    dispose: () => timeline.dispose(),
    cancelInteraction: () => timeline.cancelInteraction(),
    expectNoCanvasPlayhead: () => expect(strokes.filter((s) =>
      s.colour === COLOURS.playhead && s.path.length === 2 && s.path[0].y === 0 && s.path[1].y === canvas.clientHeight,
    )).toEqual([]),
    duringWaveform: (callback: () => void) => { duringWaveform = callback; },
  };
}

describe('时间轴固定中央标记与内容滚动', () => {
  it.each(['pointercancel','lostpointercapture'])('时间轴空白起拖后%s不会关闭书签讨论', event => {
    const close = vi.fn(), f = timelineFixture(false, { onEmptyClick: close }); f.frame();
    f.pointer('pointerdown',100,145); f.pointer(event,100,145); f.pointer('pointerup',100,145); expect(close).not.toHaveBeenCalled();
  });
  it('物件轨点选、长按、Ctrl加选与持续框选不关闭讨论；空白单击才关闭', () => {
    const close = vi.fn(), f = timelineFixture(false, { onEmptyClick: close });
    f.beatmap.addObject(createCircle({ x: 100, y: 100, time: 1100 })); f.frame();
    f.pointer('pointerdown', 700, 145); expect(close).not.toHaveBeenCalled(); f.pointer('pointerup', 700,145);
    f.pointer('pointerdown', 700,145,{ctrlKey:true}); f.pointer('pointerup',700,145,{ctrlKey:true});
    f.pointer('pointerdown',100,145); expect(close).not.toHaveBeenCalled(); f.pointer('pointermove',850,145); f.frame(); f.pointer('pointerup',850,145);
    expect(close).not.toHaveBeenCalled(); f.pointer('pointerdown',100,145); f.pointer('pointerup',100,145); expect(close).toHaveBeenCalledOnce();
  });
  it.each([0.5, 4, -12, 64])('绘制期间时钟变化 %sms，播放条仍固定居中', (delta) => {
    const f = timelineFixture();
    f.duringWaveform(() => { f.clock.time += delta; });
    f.frame();
    expect(f.viewport.centerTime).toBe(1000);
    expect(f.waveform.peaks).toHaveBeenCalledWith(750, 1250, 1000);
    expect(f.marker().parentElement).toBe(f.canvas.parentElement);
    f.expectNoCanvasPlayhead();
  });

  it('下一帧采样新时间，而非沿用上一帧的快照', () => {
    const f = timelineFixture();
    f.duringWaveform(() => { f.clock.time += 3; });
    f.frame();
    f.clock.time = 1200;
    f.frame();
    expect(f.viewport.centerTime).toBe(1200);
    expect(f.waveform.peaks).toHaveBeenLastCalledWith(950, 1450, 1000);
    f.expectNoCanvasPlayhead();
    expect(f.waveform.peaks).toHaveBeenCalledTimes(2);
  });

  it('暂停且初始视口偏移时，内容当前时间仍对准固定中央标记', () => {
    const f = timelineFixture();
    f.clock.pause();
    f.viewport.setCenterTime(900);
    f.frame();
    expect(f.viewport.centerTime).toBe(1000);
    expect(f.waveform.peaks).toHaveBeenCalledWith(750, 1250, 1000);
    f.marker();
  });

  it('暂停直接 seek 无需动画序号，下一帧内容也跟随新时间', () => {
    const f = timelineFixture();
    f.clock.pause();
    f.frame();
    f.clock.seek(2000);
    f.frame();
    expect(f.viewport.centerTime).toBe(2000);
    expect(f.waveform.peaks).toHaveBeenLastCalledWith(1750, 2250, 1000);
    f.marker();
  });

  it('scrub 拖动内容并使用时钟实际 clamp 值，松手按原状态恢复播放', () => {
    const f = timelineFixture();
    f.frame();
    f.pointer('pointerdown', 500);
    f.pointer('pointermove', 700);
    expect(f.clock.currentTime).toBe(900);
    expect(f.viewport.centerTime).toBe(900);
    f.clock.minTime = 0;
    f.pointer('pointermove', 5000);
    expect(f.clock.currentTime).toBe(0);
    expect(f.viewport.centerTime).toBe(0);
    f.frame();
    expect(f.clock.isPlaying).toBe(false);
    f.marker();
    f.pointer('pointerup', 5000);
    expect(f.clock.isPlaying).toBe(true);
  });

  it('暂停状态 scrub 从中央命中，不使用旧的时间映射位置', () => {
    const f = timelineFixture();
    f.clock.pause();
    f.viewport.setCenterTime(900);
    f.pointer('pointerdown', 500);
    f.pointer('pointermove', 700);
    expect(f.clock.currentTime).toBe(900);
    expect(f.viewport.centerTime).toBe(900);
    f.pointer('pointercancel', 700);
    expect(f.clock.isPlaying).toBe(false);
  });

  it('scrub 中外部开始播放时，帧内暂停并保留原恢复状态', () => {
    const f = timelineFixture();
    f.clock.pause();
    f.frame();
    f.pointer('pointerdown', 500);
    f.clock.play();
    f.frame();
    expect(f.clock.isPlaying).toBe(false);
    f.pointer('pointermove', 700);
    expect(f.clock.isPlaying).toBe(false);
    expect(f.clock.currentTime).toBe(900);
    f.pointer('lostpointercapture', 700);
    expect(f.clock.isPlaying).toBe(false);
  });

  it('scrub 中外部 seek 动画不会拉走内容，并被取消到拖动中心', () => {
    const f = timelineFixture();
    f.clock.pause();
    f.frame();
    f.pointer('pointerdown', 500);
    f.pointer('pointermove', 700);
    expect(f.viewport.centerTime).toBe(900);
    f.clock.seek(1200);
    f.clock.seekAnimating = true;
    f.frame();
    expect(f.clock.seekAnimating).toBe(false);
    expect(f.clock.currentTime).toBe(900);
    expect(f.viewport.centerTime).toBe(900);
    expect(f.waveform.peaks).toHaveBeenLastCalledWith(650, 1150, 1000);
    f.pointer('pointerup', 700);
    expect(f.clock.isPlaying).toBe(false);
  });

  it.each([494, 500, 506])('中央抓取区 x=%s 与细分线重叠时显示加线，同时保留拖动光标', (x) => {
    const f = timelineFixture(true);
    f.clock.pause();
    f.frame();
    f.pointer('pointermove', 750);
    f.frame();
    expect(f.onQuickAddHover).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'add' }));
    f.viewport.setCenterTime(875);
    f.pointer('pointermove', x);
    expect(f.canvas.style.cursor).toBe('ew-resize');
    f.frame();
    expect(f.onQuickAddHover).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'add', time: 1000, x: 500, y: 160 }));
  });

  it.each([
    { name: '红线', red: true, green: false },
    { name: '绿线', red: false, green: true },
    { name: '同时间红绿线', red: true, green: true },
  ])('中央已有$name时显示对应删除入口', ({ red, green }) => {
    const f = timelineFixture(true);
    for (const uninherited of [true, false]) {
      if (uninherited ? red : green) f.beatmap.addTimingPoint({
        time: 1000, beatLength: uninherited ? 500 : -100, meter: 4,
        sampleSet: 'normal', sampleIndex: 0, volume: 70, uninherited, effects: 0,
      });
    }
    f.clock.pause();
    f.frame();
    f.pointer('pointermove', 500);
    f.frame();
    expect(f.canvas.style.cursor).toBe('ew-resize');
    expect(f.onQuickAddHover).toHaveBeenLastCalledWith(expect.objectContaining({
      mode: 'remove', time: 1000, x: 500,
      targets: { red: red ? 'r|1000' : null, green: green ? 'g|1000' : null },
    }));
  });

  it.each(['add', 'remove'] as const)('中央显示 %s 后仍可直接拖动跳转，按住期间隐藏，松手恢复', (mode) => {
    const f = timelineFixture(true);
    if (mode === 'remove') f.beatmap.addTimingPoint({
      time: 1000, beatLength: -100, meter: 4, sampleSet: 'normal',
      sampleIndex: 0, volume: 70, uninherited: false, effects: 0,
    });
    const beforeRows = [...f.beatmap.controlPoints.rows];
    f.clock.pause();
    f.frame();
    f.pointer('pointermove', 500);
    f.frame();
    expect(f.onQuickAddHover).toHaveBeenLastCalledWith(expect.objectContaining({ mode }));
    f.pointer('pointerdown', 500);
    f.frame();
    expect(f.onQuickAddHover).toHaveBeenLastCalledWith(null);
    f.pointer('pointermove', 750);
    f.frame();
    expect(f.clock.currentTime).toBe(875);
    expect(f.viewport.centerTime).toBe(875);
    expect(f.onQuickAddHover).toHaveBeenLastCalledWith(null);
    expect(f.beatmap.controlPoints.rows).toEqual(beforeRows);
    f.pointer('pointerup', 750);
    expect(f.clock.isPlaying).toBe(false);
    f.pointer('pointermove', 500);
    f.frame();
    expect(f.onQuickAddHover).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'add', time: 875, x: 500 }));
  });

  it('中央没有细分线或控制点时不显示入口', () => {
    const f = timelineFixture(true);
    f.clock.pause();
    f.frame();
    f.pointer('pointermove', 500);
    f.frame();
    expect(f.onQuickAddHover).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'add' }));
    f.clock.seek(1030);
    f.frame();
    expect(f.onQuickAddHover).toHaveBeenLastCalledWith(null);
  });

  it.each(['playing', 'seekAnimation', 'timingLabel'] as const)('中央加线仍在 %s 时隐藏', (reason) => {
    const f = timelineFixture(true);
    f.clock.pause();
    f.frame();
    f.pointer('pointermove', 500);
    f.frame();
    expect(f.onQuickAddHover).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'add' }));
    if (reason === 'playing') f.clock.play();
    if (reason === 'seekAnimation') f.clock.seekAnimating = true;
    if (reason === 'timingLabel') {
      f.clock.seek(0);
      f.frame();
      f.pointer('pointermove', 500, 15);
      expect(f.canvas.style.cursor).toBe('pointer');
    }
    f.frame();
    expect(f.onQuickAddHover).toHaveBeenLastCalledWith(null);
  });

  it('中央红线短引线仍优先打开设置，不显示加删入口或开始拖动时间', () => {
    const f = timelineFixture(true);
    f.clock.pause();
    f.clock.seek(0);
    f.frame();
    f.pointer('pointermove', 500);
    f.frame();
    expect(f.onQuickAddHover).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'remove' }));
    // 标签道以下但仍在短引线内，单独验证 marker 命中优先于中央线。
    f.pointer('pointermove', 500, 45);
    f.frame();
    expect(f.canvas.style.cursor).toBe('pointer');
    expect(f.onQuickAddHover).toHaveBeenLastCalledWith(null);
    f.pointer('pointerdown', 500, 45);
    expect(f.onTimingClick).toHaveBeenLastCalledWith(expect.objectContaining({ row: f.beatmap.controlPoints.rows[0] }));
    expect(f.canvas.setPointerCapture).not.toHaveBeenCalled();
    f.pointer('pointermove', 700);
    f.pointer('pointerup', 700);
    expect(f.clock.currentTime).toBe(0);
  });

  it('暂停 Alt 滚轮以中央缩放，位置与时钟值保持不变', () => {
    const f = timelineFixture();
    f.clock.pause();
    f.frame();
    f.wheel(100, 100);
    expect(f.viewport.visibleDuration).toBeGreaterThan(500);
    expect(f.viewport.centerTime).toBe(1000);
    expect(f.clock.currentTime).toBe(1000);
    f.frame();
    expect(f.viewport.centerTime).toBe(1000);
    f.marker();
  });

  it('平滑跳转中及结束补帧仍跟随当帧时间', () => {
    const f = timelineFixture();
    f.clock.pause();
    f.clock.seekAnimating = true;
    f.duringWaveform(() => { f.clock.time -= 12; });
    f.frame();
    expect(f.viewport.centerTime).toBe(1000);
    f.clock.seekAnimating = false;
    f.clock.time = 1300;
    f.frame();
    expect(f.viewport.centerTime).toBe(1300);
    expect(f.waveform.peaks).toHaveBeenLastCalledWith(1050, 1550, 1000);
    f.marker();
  });

  it('整段跳转动画无帧，seekSerial 变化后补帧仍共用当前时间快照', () => {
    const f = timelineFixture();
    f.clock.pause();
    f.viewport.setCenterTime(1000);
    f.frame();
    // 后台标签页期间完成跳转：下一帧已不在动画中，只有请求序号变化。
    f.clock.seek(2000);
    f.clock.seekSerial = 1;
    f.duringWaveform(() => { f.clock.time += 4; });
    f.frame();
    expect(f.viewport.centerTime).toBe(2000);
    expect(f.waveform.peaks).toHaveBeenLastCalledWith(1750, 2250, 1000);
    // 固定中央标记之后，暂停内容也持续取当前时间。
    f.duringWaveform(() => {});
    f.frame();
    expect(f.viewport.centerTime).toBe(2004);
    f.marker();
  });

  it('跟随合法时钟可超出手动滚动范围，当前时间仍对准中央标记', () => {
    const f = timelineFixture();
    f.viewport.setContentRange(0, 1000);
    f.clock.time = 1300;
    f.duringWaveform(() => { f.clock.time -= 12; });
    f.frame();
    expect(f.viewport.centerTime).toBe(1300);
    const marker = f.marker();
    expect(marker.parentElement).toBe(f.canvas.parentElement);
    f.expectNoCanvasPlayhead();
    // 新帧继续采样当前时间，内容与中央标记保持同步。
    f.duringWaveform(() => {});
    f.frame();
    expect(f.viewport.centerTime).toBe(1288);
    expect(f.marker()).toBe(marker);
  });

  it('无音轨且空内容范围，自由播放时间仍能进入内容中心', () => {
    const f = timelineFixture();
    f.viewport.setContentRange(0, 0);
    f.clock.time = 10000;
    f.frame();
    expect(f.viewport.centerTime).toBe(10000);
    expect(f.waveform.peaks).toHaveBeenLastCalledWith(9750, 10250, 1000);
    f.marker();
    f.expectNoCanvasPlayhead();
  });

  it('无音轨空范围的 scrub 只受时钟限制，拖动目标不被旧内容边界夹紧', () => {
    const f = timelineFixture();
    f.viewport.setContentRange(0, 0);
    f.clock.time = 10000;
    f.frame();
    f.pointer('pointerdown', 500);
    f.pointer('pointermove', 700);
    expect(f.clock.isPlaying).toBe(false);
    expect(f.clock.currentTime).toBe(9900);
    expect(f.viewport.centerTime).toBe(9900);
    f.frame();
    expect(f.waveform.peaks).toHaveBeenLastCalledWith(9650, 10150, 1000);
    f.marker();
    f.pointer('pointerup', 700);
    expect(f.clock.isPlaying).toBe(true);
  });

  it('暂停时输入没变化，空闲帧仍可跳过', () => {
    const f = timelineFixture();
    f.clock.pause();
    f.viewport.setCenterTime(1000);
    f.frame();
    f.frame();
    expect(f.ctx.clearRect).toHaveBeenCalledTimes(1);
    expect(f.waveform.peaks).toHaveBeenCalledTimes(1);
    expect(f.marker().parentElement).toBe(f.canvas.parentElement);
  });

  it('独立标记与内容共用自建 surface，重画不更新标记属性或样式', () => {
    const f = timelineFixture();
    const marker = f.marker();
    const surface = marker.parentElement;
    expect(surface?.className).toBe('editor-timeline-surface');
    expect(surface?.parentElement).toBe(f.container);
    expect(marker.className).toBe('editor-timeline-centre-marker');
    expect(marker.getAttribute('aria-hidden')).toBe('true');
    const markerStyle = { ...marker.style };
    const markerAttributes = [...marker.attributes];
    f.frame();
    f.clock.time = 2000;
    f.frame();
    expect(marker.style).toEqual(markerStyle);
    expect([...marker.attributes]).toEqual(markerAttributes);
    f.expectNoCanvasPlayhead();
  });

  it('尺寸和 DPR 变化仍读取原宿主，卸载只移除自建 surface 并停止帧和监听', () => {
    const f = timelineFixture();
    const marker = f.marker();
    f.resize(801, 180, 1.25);
    expect(f.viewport.viewWidth).toBe(801);
    expect(f.canvas.width).toBe(1001);
    expect(f.canvas.height).toBe(225);
    f.frame();
    expect(marker.parentElement).toBe(f.canvas.parentElement);
    f.dispose();
    expect(f.container.children).toEqual([f.existingChild]);
    expect(f.canvas.listeners.size).toBe(0);
    expect(f.frames.size).toBe(0);
    expect(f.disconnect).toHaveBeenCalled();
  });
});

describe('书签移至底部全览条', () => {
  it('详细时间轴不再绘制或命中书签，中央 scrub 与 quick add 保留', () => {
    const f = timelineFixture(true);
    f.clock.pause();
    f.beatmap.data.editor.bookmarks = [1000, 1125];
    f.frame();
    expect(f.strokes.some((stroke) => stroke.colour === COLOURS.bookmark)).toBe(false);
    f.pointer('pointermove', 750, 80);
    f.frame();
    expect(f.canvas.style.cursor).toBe('default');
    expect(f.onQuickAddHover).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'add', time: 1125 }));
    f.pointer('pointerdown', 500, 80);
    f.pointer('pointermove', 700, 80);
    expect(f.clock.currentTime).toBe(900);
  });
});

function sliderDraft(pixelLength = 35): SliderGhost {
  const head = { x: 100, y: 100, type: 'L' as const };
  const tail = { x: 100 + pixelLength, y: 100 };
  return {
    kind: 'slider', time: 900, valid: true, pixelLength,
    points: [head], anchors: [{ x: head.x, y: head.y }], cursor: tail,
    curvePoints: [head, tail],
  };
}

describe('时间轴实时绘制草稿', () => {
  it('暂停时滑条草稿长度变化立即重画，并按吸附时长移动尾标记', () => {
    let ghost: GhostState = sliderDraft(35);
    const f = timelineFixture(true, { ghostProvider: () => ghost });
    f.clock.pause();
    f.frame();
    expect(f.ctx.clearRect).toHaveBeenCalledTimes(1);
    // SM 1.4、500ms 每拍：35px = 125ms，900ms 起点 → 1025ms 尾，x=550。
    expect(f.ctx.arc.mock.calls.some(([x]) => Math.abs(x - 550) < 0.001)).toBe(true);
    f.ctx.arc.mockClear();
    ghost = sliderDraft(70);
    f.frame();
    expect(f.ctx.clearRect).toHaveBeenCalledTimes(2);
    expect(f.ctx.arc.mock.calls.some(([x]) => Math.abs(x - 800) < 0.001)).toBe(true);
    expect(f.beatmap.objects).toHaveLength(0);
    expect(f.derived.objects).toHaveLength(0);
  });

  it('暂停且草稿不变时仍然跳过空闲帧，不每帧重绘波形', () => {
    const ghost = sliderDraft();
    const f = timelineFixture(true, { ghostProvider: () => ghost });
    f.clock.pause();
    f.frame();
    const arcs = f.ctx.arc.mock.calls.length;
    expect(arcs).toBeGreaterThan(0);
    f.frame();
    f.frame();
    expect(f.ctx.clearRect).toHaveBeenCalledTimes(1);
    expect(f.waveform.peaks).toHaveBeenCalledTimes(1);
    expect(f.ctx.arc).toHaveBeenCalledTimes(arcs);
  });

  it('取消草稿后下一帧清除预览，随后恢复空闲跳帧', () => {
    let ghost: GhostState = sliderDraft();
    const f = timelineFixture(true, { ghostProvider: () => ghost });
    f.clock.pause();
    f.frame();
    expect(f.ctx.arc).toHaveBeenCalled();
    f.ctx.arc.mockClear();
    ghost = null;
    f.frame();
    expect(f.ctx.clearRect).toHaveBeenCalledTimes(2);
    expect(f.ctx.arc).not.toHaveBeenCalled();
    f.frame();
    expect(f.ctx.clearRect).toHaveBeenCalledTimes(2);
    expect(f.beatmap.objects).toHaveLength(0);
  });

  it('草稿本身不参加单击、框选、右键快速音效或右键删除命中', () => {
    const onPartHit = vi.fn();
    const onQuickHitsound = vi.fn();
    const onDeleteObject = vi.fn();
    let quick = false;
    const f = timelineFixture(true, {
      ghostProvider: () => sliderDraft(70), onPartHit, onQuickHitsound, onDeleteObject,
      isQuickHitsoundEnabled: () => quick, onSecondaryAction: () => false,
    });
    f.clock.pause(); f.frame();
    f.pointer('pointerdown', 800, 145);
    f.pointer('pointerup', 800, 145);
    expect(f.selection.size).toBe(0);
    f.pointer('pointerdown', 250, 145);
    f.pointer('pointermove', 900, 145);
    f.pointer('pointerup', 900, 145);
    expect(f.selection.size).toBe(0);
    f.pointer('pointerdown', 800, 145, { button: 2 });
    f.pointer('pointerup', 800, 145, { button: 2 });
    quick = true;
    f.pointer('pointerdown', 800, 145, { button: 2 });
    f.pointer('pointerup', 800, 145, { button: 2 });
    f.pointer('pointerdown', 250, 145, { button: 2 });
    f.pointer('pointermove', 900, 145, { button: 2 });
    f.pointer('pointerup', 900, 145, { button: 2 });
    expect(onPartHit).not.toHaveBeenCalled();
    expect(onQuickHitsound).not.toHaveBeenCalled();
    expect(onDeleteObject).not.toHaveBeenCalled();
    expect(f.selection.size).toBe(0);
    expect(f.beatmap.objects).toHaveLength(0);
  });

  it('草稿覆盖已有物件时仍选中真实物件，快速音效也只收到真实ID', () => {
    const onPartHit = vi.fn();
    const onQuickHitsound = vi.fn();
    const f = timelineFixture(true, {
      ghostProvider: () => sliderDraft(70), onPartHit, onQuickHitsound,
      isQuickHitsoundEnabled: () => true, onSecondaryAction: () => false,
    });
    const circle = createCircle({ x: 100, y: 100, time: 1100 });
    f.beatmap.addObject(circle);
    f.clock.pause(); f.frame();
    f.pointer('pointerdown', 700, 145);
    f.pointer('pointerup', 700, 145);
    expect([...f.selection.ids]).toEqual([circle.id]);
    expect(onPartHit).toHaveBeenCalledWith({ objectId: circle.id, part: { kind: 'whole' } }, false);
    f.pointer('pointerdown', 700, 145, { button: 2 });
    f.pointer('pointerup', 700, 145, { button: 2 });
    expect(onQuickHitsound).toHaveBeenCalledExactlyOnceWith({ kind: 'part', hit: { objectId: circle.id, part: { kind: 'whole' } } });
    expect(f.beatmap.objects).toEqual([circle]);
    expect(f.derived.objects).toHaveLength(1);
  });
});

describe('物件模式时间轴右键优先级', () => {
  it.each([false, true])('草稿收尾优先于删除和快速音效（快速音效=%s），Ctrl/Shift 不改优先级', (quick) => {
    const onSecondaryAction = vi.fn(() => true);
    const onDeleteObject = vi.fn();
    const onQuickHitsound = vi.fn();
    const f = timelineFixture(false, { onSecondaryAction, onDeleteObject, onQuickHitsound, isQuickHitsoundEnabled: () => quick });
    f.viewport.setCenterTime(1000);
    f.beatmap.addObject(createCircle({ x: 100, y: 100, time: 1000 }));
    f.pointer('pointerdown', 500, 145, { button: 2, ctrlKey: true, shiftKey: true });
    f.pointer('pointerup', 500, 145, { button: 2 });
    expect(onSecondaryAction).toHaveBeenCalledTimes(1);
    expect(onDeleteObject).not.toHaveBeenCalled();
    expect(onQuickHitsound).not.toHaveBeenCalled();
    expect(f.canvas.setPointerCapture).not.toHaveBeenCalled();
  });

  it('没有草稿且快速音效关闭时，物件轨右键删除命中物件', () => {
    const onSecondaryAction = vi.fn(() => false);
    const onDeleteObject = vi.fn();
    const onQuickHitsound = vi.fn();
    const f = timelineFixture(false, { onSecondaryAction, onDeleteObject, onQuickHitsound, isQuickHitsoundEnabled: () => false });
    f.viewport.setCenterTime(1000);
    const circle = createCircle({ x: 100, y: 100, time: 1000 });
    f.beatmap.addObject(circle);
    f.pointer('pointerdown', 500, 145, { button: 2 });
    f.pointer('pointerup', 500, 145, { button: 2 });
    expect(onSecondaryAction).toHaveBeenCalledTimes(1);
    expect(onDeleteObject).toHaveBeenCalledExactlyOnceWith(circle.id);
    expect(onQuickHitsound).not.toHaveBeenCalled();
  });

  it('快速音效开启时仍走原来的松手音效结算，不触发物件删除', () => {
    const onSecondaryAction = vi.fn(() => false);
    const onDeleteObject = vi.fn();
    const onQuickHitsound = vi.fn();
    const f = timelineFixture(false, { onSecondaryAction, onDeleteObject, onQuickHitsound, isQuickHitsoundEnabled: () => true });
    f.viewport.setCenterTime(1000);
    const circle = createCircle({ x: 100, y: 100, time: 1000 });
    f.beatmap.addObject(circle);
    f.pointer('pointerdown', 500, 145, { button: 2 });
    expect(onQuickHitsound).not.toHaveBeenCalled();
    f.pointer('pointerup', 500, 145, { button: 2 });
    expect(onDeleteObject).not.toHaveBeenCalled();
    expect(onQuickHitsound).toHaveBeenCalledExactlyOnceWith({ kind: 'part', hit: { objectId: circle.id, part: { kind: 'whole' } } });
  });

  it('标签道及空白区域不误删物件', () => {
    const onDeleteObject = vi.fn();
    const f = timelineFixture(false, { onDeleteObject, isQuickHitsoundEnabled: () => false });
    f.viewport.setCenterTime(1000);
    f.beatmap.addObject(createCircle({ x: 100, y: 100, time: 1000 }));
    f.pointer('pointerdown', 500, 10, { button: 2 });
    f.pointer('pointerdown', 900, 145, { button: 2 });
    expect(onDeleteObject).not.toHaveBeenCalled();
  });

  it('导入或弹窗阻止输入时，不提交草稿、不删除物件，也不启动音效手势', () => {
    const onSecondaryAction = vi.fn(() => true);
    const onDeleteObject = vi.fn();
    const onQuickHitsound = vi.fn();
    const f = timelineFixture(false, { onSecondaryAction, onDeleteObject, onQuickHitsound, isQuickHitsoundEnabled: () => true, isInputBlocked: () => true });
    f.pointer('pointerdown', 500, 145, { button: 2 });
    f.pointer('pointerup', 500, 145, { button: 2 });
    expect(onSecondaryAction).not.toHaveBeenCalled();
    expect(onDeleteObject).not.toHaveBeenCalled();
    expect(onQuickHitsound).not.toHaveBeenCalled();
    expect(f.canvas.setPointerCapture).not.toHaveBeenCalled();
  });

  it.each(['pointermove', 'pointerup', 'lostpointercapture'])('右键按下后弹窗接管，%s 取消旧手势且解禁后不补加音效', (interruption) => {
    let blocked = false;
    const onQuickHitsound = vi.fn();
    const f = timelineFixture(false, { onQuickHitsound, isQuickHitsoundEnabled: () => true, isInputBlocked: () => blocked });
    f.viewport.setCenterTime(1000);
    f.beatmap.addObject(createCircle({ x: 100, y: 100, time: 1000 }));
    f.pointer('pointerdown', 500, 145, { button: 2 });
    blocked = true;
    f.pointer(interruption, 500, 145, { button: 2 });
    expect(f.canvas.releasePointerCapture).toHaveBeenCalledWith(1);
    blocked = false;
    f.pointer('pointerup', 500, 145, { button: 2 });
    expect(onQuickHitsound).not.toHaveBeenCalled();
  });

  it.each([false, true])('scrub 中途被接管不继续 seek，恢复手势前播放状态=%s', (wasPlaying) => {
    let blocked = false;
    const f = timelineFixture(false, { isInputBlocked: () => blocked });
    f.clock.isPlaying = wasPlaying;
    f.viewport.setCenterTime(1000);
    f.pointer('pointerdown', 500, 80);
    f.pointer('pointermove', 700, 80);
    expect(f.clock.currentTime).toBe(900);
    blocked = true;
    f.pointer('pointermove', 900, 80);
    expect(f.clock.currentTime).toBe(900);
    expect(f.clock.isPlaying).toBe(wasPlaying);
    blocked = false;
    f.pointer('pointermove', 1100, 80);
    f.pointer('pointerup', 1100, 80);
    expect(f.clock.currentTime).toBe(900);
    expect(f.clock.isPlaying).toBe(wasPlaying);
  });

  it.each([false, true])('左键未松时右键的 pointermove 也先完成草稿（快速音效=%s）', (quick) => {
    const onSecondaryAction = vi.fn(() => true);
    const onQuickHitsound = vi.fn();
    const onDeleteObject = vi.fn();
    const f = timelineFixture(false, { onSecondaryAction, onQuickHitsound, onDeleteObject, isQuickHitsoundEnabled: () => quick });
    f.viewport.setCenterTime(1000);
    // 用实际浏览器的多按钮序列：已有左键时右键不会再触发 pointerdown。
    f.pointer('pointermove', 750, 145, { button: 2, buttons: 3, ctrlKey: true, shiftKey: true });
    f.pointer('pointermove', 800, 145, { button: -1, buttons: 3 });
    f.pointer('pointermove', 800, 145, { button: 2, buttons: 1 });
    f.pointer('pointerup', 800, 145, { button: 0, buttons: 0 });
    expect(onSecondaryAction).toHaveBeenCalledTimes(1);
    expect(onQuickHitsound).not.toHaveBeenCalled();
    expect(onDeleteObject).not.toHaveBeenCalled();
    expect(f.clock.currentTime).toBe(1000);
  });

  it('多按钮右键收尾同时取消旧 scrub，后续松手不会再次定位或结算', () => {
    const onSecondaryAction = vi.fn(() => true);
    const f = timelineFixture(false, { onSecondaryAction });
    f.viewport.setCenterTime(1000);
    f.pointer('pointerdown', 500, 80, { button: 0, buttons: 1 });
    expect(f.clock.isPlaying).toBe(false);
    f.pointer('pointermove', 750, 80, { button: 2, buttons: 3 });
    expect(f.clock.currentTime).toBe(1000);
    expect(f.clock.isPlaying).toBe(true);
    expect(f.canvas.releasePointerCapture).toHaveBeenCalledWith(1);
    f.pointer('pointermove', 900, 80, { button: -1, buttons: 1 });
    f.pointer('pointerup', 900, 80, { button: 0, buttons: 0 });
    expect(f.clock.currentTime).toBe(1000);
    expect(onSecondaryAction).toHaveBeenCalledTimes(1);
  });
});

describe('时间轴二维物件命中', () => {
  it.each([[700, 70], [700, 158], [714, 136], [714, 148], [685, 142]])(
    '从空白点 (%i, %i) 直接起框，框边接触圆圈外缘即选中',
    (x, y) => {
      const onPartHit = vi.fn();
      const f = timelineFixture(false, { onPartHit });
      const circles = [1100, 1114, 1150].map(time => createCircle({ time, x: 100, y: 100 }));
      for (const circle of circles) f.beatmap.addObject(circle);
      f.frame();
      f.pointer('pointerdown', x, y);
      expect(onPartHit).not.toHaveBeenCalled();
      expect(f.selection.size).toBe(0);
      f.pointer('pointermove', 786, y);
      f.pointer('pointerup', 786, y);
      expect([...f.selection.ids]).toEqual(circles.map(circle => circle.id));
    },
  );

  it.each([false, true])('右键单击按按下时的局部坐标判定，缝隙无操作（快速音效=%s）', quick => {
    const onDeleteObject = vi.fn(), onQuickHitsound = vi.fn();
    const f = timelineFixture(false, { isQuickHitsoundEnabled: () => quick, onDeleteObject, onQuickHitsound });
    const circle = createCircle({ time: 1100, x: 100, y: 100 });
    f.beatmap.addObject(circle);
    f.viewport.setCenterTime(1000);
    const rect = f.canvas.getBoundingClientRect();
    vi.spyOn(f.canvas, 'getBoundingClientRect').mockReturnValue({ ...rect, top: 50, height: 0 });
    const click = (x: number, y: number) => {
      f.pointer('pointerdown', x, y + 50, { button: 2 });
      f.pointer('pointermove', x, y + 49, { button: 2 });
      f.pointer('pointerup', x, y + 49, { button: 2 });
    };
    click(700, 157);
    click(712, 152);
    expect(onDeleteObject).not.toHaveBeenCalled();
    expect(onQuickHitsound).not.toHaveBeenCalled();
    expect(f.selection.size).toBe(0);
    click(700, 142);
    if (quick) {
      expect(onQuickHitsound).toHaveBeenCalledWith({ kind: 'part', hit: { objectId: circle.id, part: { kind: 'whole' } } });
    } else {
      expect(onDeleteObject).toHaveBeenCalledWith(circle.id);
    }
  });

  it('中央播放头单击按物件行高度区分空白和圆内', () => {
    const onEmptyClick = vi.fn();
    const f = timelineFixture(false, { onEmptyClick });
    f.beatmap.addObject(createCircle({ time: 1000, x: 100, y: 100 }));
    f.frame();
    f.pointer('pointerdown', 500, 70);
    f.pointer('pointerup', 500, 70);
    expect(onEmptyClick).toHaveBeenCalledOnce();
    f.pointer('pointerdown', 500, 142);
    f.pointer('pointerup', 500, 142);
    expect(onEmptyClick).toHaveBeenCalledOnce();
  });

  it('默认转盘身子命中包含描边外半宽', () => {
    const onPartHit = vi.fn();
    const f = timelineFixture(false, { onPartHit });
    const spinner = createSpinner({ time: 1050, endTime: 1150 });
    f.beatmap.addObject(spinner);
    f.viewport.setCenterTime(1000);
    f.pointer('pointerdown', 700, 152);
    f.pointer('pointerup', 700, 152);
    expect(onPartHit).not.toHaveBeenCalled();
    f.pointer('pointerdown', 700, 151);
    f.pointer('pointerup', 700, 151);
    expect(onPartHit).toHaveBeenCalledExactlyOnceWith({ objectId: spinner.id, part: { kind: 'whole' } }, false);
  });

  it('转盘身子命中随当前皮肤切换', () => {
    let skin: CustomSkinRenderer | null = null;
    const onPartHit = vi.fn();
    const f = timelineFixture(false, { getSkin: () => skin, onPartHit });
    const spinner = createSpinner({ time: 1050, endTime: 1150 });
    f.beatmap.addObject(spinner);
    f.viewport.setCenterTime(1000);
    f.pointer('pointerdown', 700, 154);
    f.pointer('pointerup', 700, 154);
    expect(onPartHit).not.toHaveBeenCalled();
    skin = new CustomSkinRenderer({}, { ...DEFAULT_SKIN_CONFIG, comboColours: [] });
    f.pointer('pointerdown', 700, 154);
    f.pointer('pointerup', 700, 154);
    expect(onPartHit).toHaveBeenCalledWith({ objectId: spinner.id, part: { kind: 'whole' } }, false);
  });
});

describe('时间轴选中物件优先命中', () => {
  it('重叠时刻普通点击命中已选中物件，Ctrl 加选上层', () => {
    const onPartHit = vi.fn();
    const f = timelineFixture(false, { onPartHit });
    const lower = createCircle({ x: 100, y: 100, time: 1100 });
    const upper = createCircle({ x: 200, y: 100, time: 1100 });
    f.beatmap.addObject(lower);
    f.beatmap.addObject(upper);
    f.selection.select(lower.id);
    f.viewport.setCenterTime(1000);
    // pxPerMs = 1000/500 = 2，中心 500 = 1000ms → time 1100 在 x=700（避开中央播放头抓取区）。
    f.pointer('pointerdown', 700, 142);
    f.pointer('pointerup', 700, 142);
    expect(onPartHit).toHaveBeenCalledWith({ objectId: lower.id, part: { kind: 'whole' } }, true);
    expect(f.selection.has(upper.id)).toBe(false);
    f.pointer('pointerdown', 700, 142, { ctrlKey: true });
    f.pointer('pointerup', 700, 142, { ctrlKey: true });
    expect(f.selection.has(upper.id)).toBe(true);
    expect(f.selection.has(lower.id)).toBe(true);
  });
});

describe('物件轨时间移动', () => {
  function movingFixture(options: Partial<TimelineCanvasOptions> = {}) {
    let preview: GeometryPreview | null = null;
    const onObjectTimeMove = vi.fn(), onPartHit = vi.fn();
    const f = timelineFixture(true, { isObjectEditing: () => true, onObjectTimeMove, onPartHit,
      onGeometryPreview: value => { preview = value; }, getGeometryPreview: () => preview, ...options });
    const circle = createCircle({ time: 1125, x: 100, y: 100 });
    f.beatmap.addObject(circle); f.frame();
    return { ...f, circle, onObjectTimeMove, onPartHit, preview: () => preview };
  }
  it('保留抓取偏移并按细分吸附，拖动只预览，松手一次提交；不用先选中', () => {
    const f = movingFixture();
    f.pointer('pointerdown', 762, 145); f.pointer('pointermove', 1008, 145);
    expect(f.preview()?.objects[0].time).toBe(1250); expect(f.circle.time).toBe(1125);
    f.pointer('pointerup', 1008, 145);
    expect(f.onObjectTimeMove).toHaveBeenCalledExactlyOnceWith([{ id: f.circle.id, time: 1250 }]);
    expect(f.preview()).toBeNull(); expect(f.onPartHit).not.toHaveBeenCalled();
  });
  it('在中央线上的物件可从物件行拖动，行外仍优先scrub', () => {
    const f = movingFixture(); f.beatmap.setObjectTime(f.circle.id, 1000); f.frame();
    f.pointer('pointerdown', 500, 145); f.pointer('pointermove', 750, 145); f.pointer('pointerup', 750, 145);
    expect(f.onObjectTimeMove).toHaveBeenCalledWith([{ id: f.circle.id, time: 1125 }]);
    expect(f.clock.time).toBe(1000); expect(f.clock.isPlaying).toBe(true);
    f.pointer('pointerdown', 500, 70); f.pointer('pointermove', 600, 70);
    expect(f.clock.time).toBe(950); f.pointer('pointerup', 600, 70);
  });
  it('多选一起平移；点击仍发原部位聚焦，不拖不改时间', () => {
    const f = movingFixture(), spinner = createSpinner({ time: 1250, endTime: 1500 });
    f.beatmap.addObject(spinner); f.selection.setRange([f.circle.id, spinner.id]);
    f.pointer('pointerdown', 750, 145); f.pointer('pointermove', 1000, 145); f.pointer('pointerup', 1000, 145);
    expect(f.onObjectTimeMove).toHaveBeenCalledWith([{ id: f.circle.id, time: 1250 }, { id: spinner.id, time: 1375, endTime: 1625 }]);
    expect(f.selection.size).toBe(2);
    f.selection.select(f.circle.id); f.pointer('pointerdown', 750, 145); f.pointer('pointerup', 750, 145);
    expect(f.onPartHit).toHaveBeenCalledWith({ objectId: f.circle.id, part: { kind: 'whole' } }, true);
  });
  it.each(['pointercancel', 'lostpointercapture'] as const)('%s取消，不提交；迟到松手不复活', event => {
    const f = movingFixture(); f.pointer('pointerdown', 750, 145); f.pointer('pointermove', 1000, 145);
    expect(f.preview()).not.toBeNull(); f.pointer(event, 1000, 145); f.pointer('pointerup', 1000, 145);
    expect(f.preview()).toBeNull(); expect(f.onObjectTimeMove).not.toHaveBeenCalled();
  });
  it('输入屏障／模式切换／模型替换会清掉预览，松手不提交', () => {
    let editing = true; const f = movingFixture({ isObjectEditing: () => editing });
    f.pointer('pointerdown', 750, 145); f.pointer('pointermove', 1000, 145); editing = false; f.frame();
    expect(f.preview()).toBeNull(); f.pointer('pointerup', 1000, 145); expect(f.onObjectTimeMove).not.toHaveBeenCalled();
    editing = true; f.pointer('pointerdown', 750, 145); f.pointer('pointermove', 1000, 145);
    f.beatmap.replaceData(createEmptyBeatmapData()); f.frame();
    expect(f.preview()).toBeNull(); f.pointer('pointerup', 1000, 145); expect(f.onObjectTimeMove).not.toHaveBeenCalled();
  });
  it('音效专注和Ctrl加选不拖动时间；物件行外不能拖动物件', () => {
    const f = movingFixture({ isObjectEditing: () => false });
    f.pointer('pointerdown', 750, 145); f.pointer('pointermove', 1000, 145); f.pointer('pointerup', 1000, 145);
    expect(f.preview()).toBeNull(); expect(f.onObjectTimeMove).not.toHaveBeenCalled();
    const g = movingFixture(); g.pointer('pointerdown', 750, 145, { ctrlKey: true }); g.pointer('pointermove', 1000, 145); g.pointer('pointerup', 1000, 145);
    g.pointer('pointerdown', 750, 70); g.pointer('pointermove', 1000, 70); g.pointer('pointerup', 1000, 70);
    expect(g.onObjectTimeMove).not.toHaveBeenCalled();
  });
  it('播放中最后一帧至松手卡顿 500ms，按可见预览提交一次', () => {
    const f = movingFixture();
    f.pointer('pointerdown', 750, 145);
    f.pointer('pointermove', 1000, 145);
    f.clock.time = 1125;
    f.frame();
    expect(f.clock.isPlaying).toBe(true);
    expect(f.preview()?.objects[0].time).toBe(1375);
    f.clock.time += 500;
    f.pointer('pointerup', 1000, 145);
    expect(f.onObjectTimeMove).toHaveBeenCalledExactlyOnceWith([{ id: f.circle.id, time: 1375 }]);
    expect(f.preview()).toBeNull();
  });
  it.each(['pointerup', 'pointercancel', 'lostpointercapture'])('副指 %s 不提交也不取消主指预览', event => {
    const f = movingFixture();
    f.pointer('pointerdown', 750, 145);
    f.pointer('pointermove', 1000, 145);
    for (const type of ['pointerdown', 'pointermove', event]) f.pointer(type, 500, 145, { pointerId: 2 });
    expect(f.preview()?.objects[0].time).toBe(1250);
    expect(f.onObjectTimeMove).not.toHaveBeenCalled();
    f.pointer('pointerup', 1000, 145);
    expect(f.onObjectTimeMove).toHaveBeenCalledExactlyOnceWith([{ id: f.circle.id, time: 1250 }]);
  });
  it('播放帧更新静止指针预览，松手坐标变化按最后可见视口重新吸附', () => {
    const f = movingFixture(); f.pointer('pointerdown', 750, 145); f.pointer('pointermove', 1000, 145);
    f.clock.time = 1125; f.frame(); expect(f.preview()?.objects[0].time).toBe(1375);
    f.clock.time = 1250; f.pointer('pointerup', 750, 145);
    expect(f.onObjectTimeMove).toHaveBeenCalledWith([{ id: f.circle.id, time: 1250 }]);
  });
  it('低于阈值、落回原格或显式取消都不产生时间命令', () => {
    const f = movingFixture();
    f.pointer('pointerdown', 750, 145); f.pointer('pointermove', 770, 145); f.pointer('pointerup', 770, 145);
    expect(f.onObjectTimeMove).not.toHaveBeenCalled();
    f.pointer('pointerdown', 750, 145); f.pointer('pointermove', 1000, 145); f.cancelInteraction(); f.pointer('pointerup', 1000, 145);
    expect(f.preview()).toBeNull(); expect(f.onObjectTimeMove).not.toHaveBeenCalled();
  });
});

describe('时间轴物件轨道拖尾折返（2026-10-14，lazer DragArea.OnDrag 语义）', () => {
  /** 直线滑条 time 1000、pixelLength 56（速度 0.28px/ms → 每段 200ms），红线 0/500ms、divisor 4 → 网格 125ms。 */
  function tailFixture(options: Partial<TimelineCanvasOptions> = {}) {
    const onPartHit = vi.fn();
    const onGeometryPreview = vi.fn();
    const onSliderTailAdjust = vi.fn();
    let preview: GeometryPreview | null = null;
    const f = timelineFixture(true, {
      onPartHit,
      onGeometryPreview: (value) => { preview = value; onGeometryPreview(value); },
      getGeometryPreview: () => preview,
      onSliderTailAdjust,
      isObjectEditing: () => true,
      ...options,
    });
    const slider = createSlider({ x: 100, y: 100, time: 1000, pixelLength: 56, curvePoints: [{ x: 100, y: 100, type: 'L' }, { x: 156, y: 100 }] });
    f.beatmap.addObject(slider);
    f.selection.select(slider.id);
    f.viewport.setCenterTime(1000);
    // 尾节点 time 1200 → x = 500 + (1200-1000)*2 = 900（物件行 y≥124）。
    return { ...f, sliderId: slider.id, onPartHit, onGeometryPreview, onSliderTailAdjust };
  }

  const lastPreview = (onGeometryPreview: ReturnType<typeof vi.fn>) =>
    onGeometryPreview.mock.calls.filter((call) => call[0] !== null).at(-1)?.[0] as
      | { objects: Array<{ id: string; spanCount: number; pixelLength: number; edgeSounds: unknown[] }> }
      | undefined;

  it('选中滑条身子与尾圈内可拖动，移到外缘缝隙恢复默认光标', () => {
    const f = tailFixture({ onObjectTimeMove: vi.fn() });
    f.pointer('pointermove', 700, 142);
    expect(f.canvas.style.cursor).toBe('grab');
    f.pointer('pointermove', 700, 156);
    expect(f.canvas.style.cursor).toBe('default');
    f.pointer('pointermove', 900, 142);
    expect(f.canvas.style.cursor).toBe('ew-resize');
    f.pointer('pointermove', 912, 152);
    expect(f.canvas.style.cursor).toBe('default');
    f.pointer('pointermove', 900, 158);
    expect(f.canvas.style.cursor).toBe('default');
  });

  it('已整选滑条在物件轨道按住尾向右拖：预览新增折返，松手回调提交，模型与像素长不变', () => {
    const f = tailFixture();
    const before = structuredClone(f.beatmap.getObject(f.sliderId));
    f.pointer('pointerdown', 900, 145);
    expect(f.onPartHit).not.toHaveBeenCalled(); // 已武装成拖尾手势，不当普通点选
    f.pointer('pointermove', 1250, 145); // time 1375（恰在网格上）→ elapsed 375 → round(1.875) = 2 段
    expect(lastPreview(f.onGeometryPreview)?.objects[0]).toMatchObject({ id: f.sliderId, spanCount: 2, pixelLength: 56 });
    expect(lastPreview(f.onGeometryPreview)?.objects[0].edgeSounds).toHaveLength(3);
    expect(f.beatmap.getObject(f.sliderId)).toEqual(before); // 预览不进模型
    f.frame();
    f.pointer('pointerup', 1250, 145);
    expect(f.onSliderTailAdjust).toHaveBeenCalledTimes(1);
    expect(f.onSliderTailAdjust).toHaveBeenCalledWith(f.sliderId, 2);
    expect(f.onGeometryPreview).toHaveBeenLastCalledWith(null);
    expect(f.beatmap.getObject(f.sliderId)).toEqual(before); // 提交经回调，测试夹具不执行历史
  });

  it('尾节点恰在下一条红线上时只能向左减少折返', () => {
    const f = tailFixture();
    f.beatmap.setSliderSpanCount(f.sliderId, 2);
    f.beatmap.addTimingPoint({ ...f.beatmap.controlPoints.rows[0], id: 'boundary', time: 1400 });
    f.pointer('pointermove', 1300, 145);
    expect(f.canvas.style.cursor).toBe('ew-resize');
    f.pointer('pointerdown', 1300, 145);
    f.pointer('pointermove', 2500, 145);
    f.pointer('pointerup', 2500, 145);
    expect(lastPreview(f.onGeometryPreview)).toBeUndefined();
    expect(f.onSliderTailAdjust).not.toHaveBeenCalled();
    f.pointer('pointerdown', 1300, 145);
    f.pointer('pointermove', 1000, 145);
    f.pointer('pointerup', 1000, 145);
    expect(f.onSliderTailAdjust).toHaveBeenCalledExactlyOnceWith(f.sliderId, 1);
  });

  it('拖尾时插入红线使原滑条跨线，指针静止也立即清除预览', () => {
    const f = tailFixture();
    f.pointer('pointerdown', 900, 145);
    f.pointer('pointermove', 1250, 145);
    expect(lastPreview(f.onGeometryPreview)?.objects[0].spanCount).toBe(2);
    f.beatmap.addTimingPoint({ ...f.beatmap.controlPoints.rows[0], id: 'inside', time: 1100 });
    expect(f.onGeometryPreview).toHaveBeenLastCalledWith(null);
    f.frame();
    f.pointer('pointerup', 1250, 145);
    expect(f.onSliderTailAdjust).not.toHaveBeenCalled();
  });

  it('向左拖回收折返：2 段拖回 1250ms = 1 段', () => {
    const f = tailFixture();
    f.beatmap.setSliderSpanCount(f.sliderId, 2); // 尾 time 1400 → x=1300
    f.onGeometryPreview.mockClear();
    f.pointer('pointerdown', 1300, 145);
    f.pointer('pointermove', 1000, 145); // time 1250 → elapsed 250 → round(1.25) = 1 段
    expect(lastPreview(f.onGeometryPreview)?.objects[0]).toMatchObject({ spanCount: 1, pixelLength: 56 });
    f.pointer('pointerup', 1000, 145);
    expect(f.onSliderTailAdjust).toHaveBeenCalledWith(f.sliderId, 1);
  });

  it('拖过头端钳到 1 段：只改折返数不截短路径，像素长不变', () => {
    const f = tailFixture();
    f.beatmap.setSliderSpanCount(f.sliderId, 2);
    f.onGeometryPreview.mockClear();
    f.pointer('pointerdown', 1300, 145);
    f.pointer('pointermove', 350, 145); // time 925 → 吸附 875 → elapsed −125 → 钳 1 段
    expect(lastPreview(f.onGeometryPreview)?.objects[0]).toMatchObject({ spanCount: 1, pixelLength: 56 });
    expect(lastPreview(f.onGeometryPreview)?.objects[0].edgeSounds).toHaveLength(2);
    f.pointer('pointerup', 350, 145);
    expect(f.onSliderTailAdjust).toHaveBeenCalledWith(f.sliderId, 1);
    expect(f.beatmap.getObject(f.sliderId)!.pixelLength).toBe(56);
  });

  it('同段内移动不发布预览也不提交（lazer 数值未变提前返回）', () => {
    const f = tailFixture();
    f.pointer('pointerdown', 900, 145);
    f.pointer('pointermove', 600, 145); // time 1050 → 吸附 1000 → elapsed 0 → 仍是 1 段
    expect(f.onGeometryPreview).not.toHaveBeenCalled();
    f.pointer('pointerup', 600, 145); // 松手只清预览（null），数值没变不提交
    expect(f.onGeometryPreview).not.toHaveBeenCalledWith(expect.objectContaining({ objects: expect.anything() }));
    expect(f.onSliderTailAdjust).not.toHaveBeenCalled();
    expect(f.onPartHit).not.toHaveBeenCalled();
  });

  it('音效专注模式不进入拖尾：点尾即部位聚焦', () => {
    const onPartHit = vi.fn();
    const onGeometryPreview = vi.fn();
    const onSliderTailAdjust = vi.fn();
    const f = tailFixture({ isObjectEditing: () => false, onPartHit, onGeometryPreview, onSliderTailAdjust });
    f.pointer('pointerdown', 900, 145);
    expect(onPartHit).toHaveBeenCalledTimes(1);
    expect(onPartHit).toHaveBeenCalledWith({ objectId: f.sliderId, part: { kind: 'tail' } }, true);
    f.pointer('pointermove', 1250, 145);
    f.pointer('pointerup', 1250, 145);
    expect(onGeometryPreview).not.toHaveBeenCalled();
    expect(onSliderTailAdjust).not.toHaveBeenCalled();
  });

  it('原地点尾不拖动 = 聚焦尾节点，不提交折返', () => {
    const f = tailFixture();
    f.pointer('pointerdown', 900, 145);
    f.pointer('pointerup', 900, 145);
    expect(f.onPartHit).toHaveBeenCalledTimes(1);
    expect(f.onPartHit).toHaveBeenCalledWith({ objectId: f.sliderId, part: { kind: 'tail' } }, true);
    expect(f.onSliderTailAdjust).not.toHaveBeenCalled();
  });

  it('播放中按下尾圈边缘，视口推进后原地松手仍聚焦尾节点', () => {
    const f = tailFixture();
    f.pointer('pointerdown', 900, 154);
    expect(f.onPartHit).not.toHaveBeenCalled();
    f.clock.time += 6;
    f.frame();
    expect(f.viewport.centerTime).toBe(1006);
    f.pointer('pointerup', 900, 154);
    expect(f.onPartHit).toHaveBeenCalledExactlyOnceWith({ objectId: f.sliderId, part: { kind: 'tail' } }, true);
    expect(f.onSliderTailAdjust).not.toHaveBeenCalled();
  });

  it('pointercancel 清预览不提交', () => {
    const f = tailFixture();
    f.pointer('pointerdown', 900, 145);
    f.pointer('pointermove', 1250, 145);
    expect(f.onGeometryPreview).toHaveBeenCalledTimes(1);
    f.pointer('pointercancel', 1250, 145);
    expect(f.onGeometryPreview).toHaveBeenLastCalledWith(null);
    expect(f.onSliderTailAdjust).not.toHaveBeenCalled();
  });

  it('上层工具条先取消手势再消费 Escape：后续松手不提交旧折返预览', () => {
    const f = tailFixture();
    f.pointer('pointerdown', 900, 145);
    f.pointer('pointermove', 1250, 145);
    expect(lastPreview(f.onGeometryPreview)?.objects[0].spanCount).toBe(2);
    f.cancelInteraction();
    expect(f.onGeometryPreview).toHaveBeenLastCalledWith(null);
    f.pointer('pointerup', 1250, 145);
    expect(f.onSliderTailAdjust).not.toHaveBeenCalled();
    expect(f.beatmap.getObject(f.sliderId)!.spanCount).toBe(1);
  });

  it.each([
    ['Escape', (f: ReturnType<typeof tailFixture>) => f.windowEvent('keydown', { key: 'Escape' })],
    ['window blur', (f: ReturnType<typeof tailFixture>) => f.windowEvent('blur')],
  ] as const)('%s 取消拖尾：清预览、松手不提交、下一次按下不 finalize 旧手势', (_, cancel) => {
    const f = tailFixture();
    f.pointer('pointerdown', 900, 145);
    f.pointer('pointermove', 1250, 145);
    expect(lastPreview(f.onGeometryPreview)?.objects[0].spanCount).toBe(2);
    cancel(f);
    expect(f.onGeometryPreview).toHaveBeenLastCalledWith(null);
    f.pointer('pointerup', 1250, 145);
    expect(f.onSliderTailAdjust).not.toHaveBeenCalled();
    expect(f.beatmap.getObject(f.sliderId)!.spanCount).toBe(1);
    // 已取消的手势不能在下一次按下时被当成待收尾拖拽提交。
    f.pointer('pointerdown', 900, 145);
    expect(f.onSliderTailAdjust).not.toHaveBeenCalled();
    expect(f.beatmap.getObject(f.sliderId)!.spanCount).toBe(1);
    f.pointer('pointerup', 900, 145);
    expect(f.onGeometryPreview).toHaveBeenLastCalledWith(null);
  });

  it('未选中滑条：直接点尾不拖动 = 只整选不进拖尾，Ctrl 点尾 = 加选，直接拖尾 = 自动选中并增减折返且锁定拖动光标', () => {
    const f = tailFixture();
    f.selection.clear();
    f.onPartHit.mockClear();
    f.pointer('pointerdown', 900, 145);
    expect(document.documentElement.dataset.hsbDragCursor).toBe('ew-resize');
    f.pointer('pointerup', 900, 145);
    expect(document.documentElement.dataset.hsbDragCursor).toBeUndefined();
    expect(f.selection.has(f.sliderId)).toBe(true);
    expect(f.onPartHit).toHaveBeenCalledWith({ objectId: f.sliderId, part: { kind: 'tail' } }, false);
    expect(f.onSliderTailAdjust).not.toHaveBeenCalled();

    // 未选中滑条直接按住尾部拖拉：自动选中并提交折返
    f.selection.clear();
    f.onPartHit.mockClear();
    f.pointer('pointerdown', 900, 145);
    expect(f.selection.has(f.sliderId)).toBe(true);
    expect(document.documentElement.dataset.hsbDragCursor).toBe('ew-resize');
    f.pointer('pointermove', 1250, 145);
    f.pointer('pointerup', 1250, 145);
    expect(document.documentElement.dataset.hsbDragCursor).toBeUndefined();
    expect(f.onSliderTailAdjust).toHaveBeenCalledWith(f.sliderId, 2);

    f.selection.clear();
    f.onPartHit.mockClear();
    f.onSliderTailAdjust.mockClear();
    f.pointer('pointerdown', 900, 145, { ctrlKey: true });
    f.pointer('pointerup', 900, 145, { ctrlKey: true });
    expect(f.selection.has(f.sliderId)).toBe(true);
    expect(f.onSliderTailAdjust).not.toHaveBeenCalled();
  });

  it('物件编辑模式下悬停任意滑条（含未选中）的尾均显示 ew-resize 光标，音效专注模式不显示', () => {
    const f = tailFixture();
    f.selection.clear();
    f.frame();
    f.pointer('pointermove', 900, 145);
    expect(f.canvas.style.cursor).toBe('ew-resize');
    expect(f.canvas.dataset.hsbCursor).toBe('ew-resize');
    f.pointer('pointermove', 820, 145); // 尾圈命中半径 8ms = 16px 之外
    expect(f.canvas.style.cursor).not.toBe('ew-resize');
    expect(f.canvas.dataset.hsbCursor).toBeUndefined();

    const soundMode = tailFixture({ isObjectEditing: () => false });
    soundMode.frame();
    soundMode.pointer('pointermove', 900, 145);
    expect(soundMode.canvas.style.cursor).not.toBe('ew-resize');
  });
});

describe('时间轴物件轨框选（外缘接触即选中 + 拖动实时结算）', () => {
  /** 视口 2000ms（pxPerMs=0.5）：x = 500 + 0.5×(t−1000)。
   *  转盘 700–1300（中点 1000 → x=500，命中区 x∈[344,656]）、圆圈 A 400（x=200）、B 1600（x=800）；
   *  物件命中区之外（如 x=700 / 950）才能起框。 */
  function boxFixture(options: Partial<TimelineCanvasOptions> = {}) {
    const f = timelineFixture(true, options);
    const circleA = createCircle({ x: 100, y: 100, time: 400 });
    const circleB = createCircle({ x: 300, y: 100, time: 1600 });
    const spinner = createSpinner({ time: 700, endTime: 1300 });
    f.beatmap.addObject(circleA);
    f.beatmap.addObject(circleB);
    f.beatmap.addObject(spinner);
    f.clock.pause();
    f.viewport.setVisibleMs(2000);
    f.viewport.setCenterTime(1000);
    f.frame();
    return { ...f, ids: { circleA: circleA.id, circleB: circleB.id, spinner: spinner.id } };
  }

  it.each(['circle', 'slider', 'spinner'] as const)('外缘入选帧：%s刚接触选框就选中，不等时间点或中点进入', (kind) => {
    const f = timelineFixture(true);
    const target = kind === 'circle'
      ? createCircle({ x: 100, y: 100, time: 1600 })
      : kind === 'spinner'
        ? createSpinner({ time: 1600, endTime: 2600 })
        : createSlider({ x: 100, y: 100, time: 1600, pixelLength: 280,
          curvePoints: [{ x: 100, y: 100, type: 'L' }, { x: 380, y: 100 }] });
    f.beatmap.addObject(target);
    f.viewport.setVisibleMs(2000);
    f.frame();
    const contactTime = target.time - 28; // 14 CSSpx / 0.5px每ms，不借用点击容差或选中环半径
    f.pointer('pointerdown', 700, 145); // 锚点1400ms，空白起拖
    f.pointer('pointermove', 750, 145); // 终点始终为当帧时间+500ms，之后不再发送指针事件
    f.clock.time = contactTime - 500 - 0.01;
    f.frame();
    expect(f.selection.has(target.id)).toBe(false);
    f.clock.time = contactTime - 500;
    f.frame();
    expect([...f.selection.ids]).toEqual([target.id]); // 精确含边界；没有pointerup
    const revision = f.selection.revision;
    f.frame();
    expect(f.selection.revision).toBe(revision); // 静止同一范围不重复发布选择
    f.pointer('pointerup', 750, 145);
    expect(f.selection.revision).toBe(revision);
  });

  it.each([1000, 2000, 4000].flatMap(visible => [1, 2].map(dpr => [visible, dpr] as const)))('缩放%sms、DPR%s：始终按14 CSSpx外缘接触，不按点击容差或选中蓝环', (visible, dpr) => {
    const f = timelineFixture(true);
    const target = createCircle({ x: 100, y: 100, time: 1600 });
    f.beatmap.addObject(target);
    f.resize(1000, 160, dpr);
    f.viewport.setVisibleMs(visible);
    f.frame();
    const scale = f.viewport.pxPerMs;
    const startX = 500 + 400 * scale;
    const curX = startX + 50;
    f.pointer('pointerdown', startX, 145);
    f.pointer('pointermove', curX, 145);
    const touchClock = target.time - (14 + curX - 500) / scale;
    f.clock.time = touchClock - 0.01;
    f.frame();
    expect(f.selection.has(target.id)).toBe(false);
    f.clock.time = touchClock;
    f.frame();
    expect(f.selection.has(target.id)).toBe(true);
    f.pointer('pointermove', curX - 0.1, 145); // 缩回0.1 CSSpx，原蓝环更大也不能让选择粘住
    f.frame();
    expect(f.selection.has(target.id)).toBe(false);
  });

  it.each([[-2, 30, 13, -1], [2002, 970, 987, 1001]])('圆心时间%s在视口外但外缘可见，框接触后同帧选中并绘制', (time, startX, endX, centreX) => {
    const f = timelineFixture(true);
    const target = createCircle({ x: 100, y: 100, time });
    f.beatmap.addObject(target);
    f.viewport.setVisibleMs(2000);
    f.frame();
    f.ctx.arc.mockClear();
    f.pointer('pointerdown', startX, 145);
    f.pointer('pointermove', endX, 145);
    f.frame();
    expect(f.selection.has(target.id)).toBe(true);
    expect(f.ctx.arc).toHaveBeenCalledWith(centreX, 142, 14, 0, Math.PI * 2);
  });

  it('框只接触转盘的一部分就选中，不再要求时间中点在框内', () => {
    const f = boxFixture();
    f.pointer('pointerdown', 700, 145); // t=1400，空白
    f.pointer('pointermove', 580, 145); // t=1160，转盘尾部相交，中点1000仍在框外
    f.frame();
    expect([...f.selection.ids]).toEqual([f.ids.spinner]); // 未松手已经选中
    f.pointer('pointerup', 580, 145);
    expect([...f.selection.ids]).toEqual([f.ids.spinner]);
  });

  it('框盖住转盘时间中点即选中（转盘整体仍在框外也不要求全包）', () => {
    const f = boxFixture();
    f.pointer('pointerdown', 700, 145); // t=1400
    f.pointer('pointermove', 450, 145); // t=900 → 窗 [900,1400]，转盘起点 700 在窗外但中点 1000 ∈
    f.frame();
    f.pointer('pointerup', 450, 145);
    expect([...f.selection.ids]).toEqual([f.ids.spinner]);
  });

  it('拖动中实时结算：入框即选、拖出框即移出，不等松手（ppy BlueprintContainer.Update）', () => {
    const f = boxFixture();
    f.pointer('pointerdown', 700, 145);
    f.pointer('pointermove', 450, 145); // 窗 [900,1400] → 选中转盘
    f.frame();
    expect([...f.selection.ids]).toEqual([f.ids.spinner]); // 松手前已选中
    f.pointer('pointermove', 680, 145); // 拖回到[1360,1400]，与转盘尾圈外缘1328脱离
    f.frame();
    expect(f.selection.size).toBe(0); // 实时移出
    f.pointer('pointerup', 680, 145);
    expect(f.selection.size).toBe(0);
  });

  it('Ctrl 起拖 = 并入已有选择（lazer selectionBeforeDrag），拖动中实时并入', () => {
    const f = boxFixture();
    f.pointer('pointerdown', 200, 145); // 点选圆圈 A
    f.pointer('pointerup', 200, 145);
    expect([...f.selection.ids]).toEqual([f.ids.circleA]);
    f.pointer('pointerdown', 700, 145, { ctrlKey: true });
    f.pointer('pointermove', 450, 145, { ctrlKey: true });
    f.frame();
    expect(new Set(f.selection.ids)).toEqual(new Set([f.ids.circleA, f.ids.spinner])); // 松手前已并入
    f.pointer('pointerup', 450, 145, { ctrlKey: true });
    expect(new Set(f.selection.ids)).toEqual(new Set([f.ids.circleA, f.ids.spinner]));
  });

  it('无 Ctrl 起拖 = 实时替换：框外的原选中物件被移出', () => {
    const f = boxFixture();
    f.pointer('pointerdown', 200, 145);
    f.pointer('pointerup', 200, 145);
    f.pointer('pointerdown', 700, 145);
    f.pointer('pointermove', 450, 145);
    f.frame();
    expect([...f.selection.ids]).toEqual([f.ids.spinner]); // A 被实时移出
    f.pointer('pointerup', 450, 145);
    expect([...f.selection.ids]).toEqual([f.ids.spinner]);
  });

  it('播放中起点固定在按下的1400ms：指针不动，框随内容向左延长并保留已框物件', () => {
    const f = boxFixture();
    const later = createCircle({ x: 400, y: 100, time: 2200 });
    f.beatmap.addObject(later);
    f.clock.play();
    f.pointer('pointerdown', 700, 145); // 固定起点 t=1400
    f.pointer('pointermove', 750, 145); // 当前终点 t=1500
    f.frame();
    expect(f.ctx.strokeRect).toHaveBeenLastCalledWith(700, 32, 50, 128);
    expect(f.selection.size).toBe(0);
    f.clock.seek(1200); // 指针不动；起点 x=600，终点 t=1700
    f.frame();
    expect(f.ctx.strokeRect).toHaveBeenLastCalledWith(600, 32, 150, 128);
    expect([...f.selection.ids]).toEqual([f.ids.circleB]);
    f.clock.seek(2000); // 仍从1400到2500，已框住的B不因内容滚动而退出
    f.frame();
    expect(f.ctx.strokeRect).toHaveBeenLastCalledWith(200, 32, 550, 128);
    expect(new Set(f.selection.ids)).toEqual(new Set([f.ids.circleB, later.id]));
    f.clock.seek(4000); // 起点已离屏，仍保留原时间范围；画布自然裁剪，不截断查询范围
    f.frame();
    expect(f.ctx.strokeRect).toHaveBeenLastCalledWith(-800, 32, 1550, 128);
    expect(new Set(f.selection.ids)).toEqual(new Set([f.ids.circleB, later.id]));
    f.pointer('pointerup', 750, 145);
    expect(new Set(f.selection.ids)).toEqual(new Set([f.ids.circleB, later.id]));
    expect(f.clock.isPlaying).toBe(true);
  });

  it('按下到首次移动之间播放已推进，起点仍取按下瞬间而不是起拖瞬间', () => {
    const f = boxFixture();
    const between = createCircle({ x: 200, y: 200, time: 1500 });
    f.beatmap.addObject(between);
    f.clock.play();
    f.pointer('pointerdown', 700, 145); // t=1400
    f.clock.seek(1200);
    f.frame();
    f.pointer('pointermove', 750, 145); // 终点1700；不能把起点重算为1600
    f.frame();
    expect(f.ctx.strokeRect).toHaveBeenLastCalledWith(600, 32, 150, 128);
    expect(new Set(f.selection.ids)).toEqual(new Set([between.id, f.ids.circleB]));
  });

  it('反向拖框后终点越过固定时间起点，左右自动交换而不丢失时间锚点', () => {
    const f = boxFixture();
    const later = createCircle({ x: 400, y: 100, time: 2100 });
    f.beatmap.addObject(later);
    f.clock.play();
    f.pointer('pointerdown', 950, 145); // 固定 t=1900
    f.pointer('pointermove', 800, 145); // t=1600，反拖
    f.frame();
    expect([...f.selection.ids]).toEqual([f.ids.circleB]);
    f.clock.seek(1200); // 终点1800，仍在起点左边
    f.frame();
    expect(f.ctx.strokeRect).toHaveBeenLastCalledWith(800, 32, 50, 128);
    expect(f.selection.size).toBe(0);
    f.clock.seek(1600); // 终点2200，现在在起点右边
    f.frame();
    expect(f.ctx.strokeRect).toHaveBeenLastCalledWith(650, 32, 150, 128);
    expect([...f.selection.ids]).toEqual([later.id]);
  });

  it('Ctrl时间锚定框选只保留起拖前选择，新增项随固定时间范围实时进出', () => {
    const f = boxFixture();
    f.selection.select(f.ids.circleA);
    f.clock.play();
    f.pointer('pointerdown', 700, 145, { ctrlKey: true }); // 起点1400
    f.pointer('pointermove', 750, 145, { ctrlKey: true });
    f.clock.seek(1200);
    f.frame();
    expect(new Set(f.selection.ids)).toEqual(new Set([f.ids.circleA, f.ids.circleB]));
    f.pointer('pointermove', 600, 145, { ctrlKey: true }); // 终点回到1400，B出框，A不动
    f.frame();
    expect([...f.selection.ids]).toEqual([f.ids.circleA]);
  });

  it('拖框中缩放与改画布宽度：固定起点仍为同一时间，不能按旧屏幕像素重算', () => {
    const f = boxFixture();
    f.pointer('pointerdown', 700, 145); // t=1400
    f.pointer('pointermove', 750, 145);
    f.viewport.setVisibleMs(1000);
    f.frame();
    expect(f.ctx.strokeRect).toHaveBeenLastCalledWith(750, 32, 150, 128); // 起点映射到900，终点1250
    expect([...f.selection.ids]).toEqual([f.ids.spinner]); // [1250,1400]已接触转盘尾部，不等中点
    f.resize(2000, 160, 1);
    f.frame();
    expect(f.ctx.strokeRect).toHaveBeenLastCalledWith(750, 32, 1050, 128); // 起点映射到1800，终点875
    expect([...f.selection.ids]).toEqual([f.ids.spinner]);
  });

  it('松手前没有新帧也按最新时钟和松手位置终算，不使用最后一帧的旧终点', () => {
    const f = boxFixture();
    const between = createCircle({ x: 200, y: 200, time: 1750 });
    f.beatmap.addObject(between);
    f.clock.play();
    f.pointer('pointerdown', 700, 145); // t=1400
    f.pointer('pointermove', 750, 145);
    f.frame();
    f.clock.seek(1200);
    f.pointer('pointerup', 800, 145); // 最新终点1800
    expect(new Set(f.selection.ids)).toEqual(new Set([f.ids.circleB, between.id]));
  });

  it('同帧重新起框且终点相同：起点时间也是跳帧签名的一部分', () => {
    const f = boxFixture();
    f.pointer('pointerdown', 700, 145);
    f.pointer('pointermove', 750, 145);
    f.frame();
    expect(f.ctx.strokeRect).toHaveBeenLastCalledWith(700, 32, 50, 128);
    f.pointer('pointerup', 750, 145);
    f.pointer('pointerdown', 720, 145);
    f.pointer('pointermove', 750, 145);
    f.frame();
    expect(f.ctx.strokeRect).toHaveBeenLastCalledWith(720, 32, 30, 128);
  });

  it('右键快速音效框同样固定按下时间，播放扩展后只在松手提交一次', () => {
    const onQuickHitsound = vi.fn();
    const f = boxFixture({ onQuickHitsound, isQuickHitsoundEnabled: () => true, onSecondaryAction: () => false });
    const later = createCircle({ x: 400, y: 100, time: 2200 });
    f.beatmap.addObject(later);
    f.clock.play();
    f.pointer('pointerdown', 700, 145, { button: 2 });
    f.pointer('pointermove', 750, 145, { button: 2 });
    f.clock.seek(2000);
    f.frame();
    expect(f.ctx.strokeRect).toHaveBeenLastCalledWith(200, 32, 550, 128);
    expect(onQuickHitsound).not.toHaveBeenCalled();
    f.pointer('pointerup', 750, 145, { button: 2 });
    expect(onQuickHitsound).toHaveBeenCalledExactlyOnceWith({ kind: 'box', objectIds: [f.ids.circleB, later.id] });
  });

  it('未拖动的空白点击仍清空选择；Ctrl 空白点击保留选择', () => {
    const f = boxFixture();
    f.pointer('pointerdown', 200, 145);
    f.pointer('pointerup', 200, 145);
    expect(f.selection.size).toBe(1);
    f.pointer('pointerdown', 950, 145); // t=1900 空白
    f.pointer('pointerup', 950, 145);
    expect(f.selection.size).toBe(0);
    f.pointer('pointerdown', 200, 145);
    f.pointer('pointerup', 200, 145);
    f.pointer('pointerdown', 950, 145, { ctrlKey: true });
    f.pointer('pointerup', 950, 145, { ctrlKey: true });
    expect([...f.selection.ids]).toEqual([f.ids.circleA]);
  });

  it('右键快速音效框与左键同样按外缘相交，仍只在松手应用', () => {
    const onQuickHitsound = vi.fn();
    const f = boxFixture({ onQuickHitsound, isQuickHitsoundEnabled: () => true, onSecondaryAction: () => false });
    f.pointer('pointerdown', 700, 145, { button: 2 });
    f.pointer('pointermove', 680, 145, { button: 2 }); // 没有接触
    f.pointer('pointerup', 680, 145, { button: 2 });
    expect(onQuickHitsound).not.toHaveBeenCalled();
    expect(f.selection.size).toBe(0);
    f.pointer('pointerdown', 700, 145, { button: 2 });
    f.pointer('pointermove', 580, 145, { button: 2 }); // 仅转盘尾部进入，中点还在框外
    f.frame();
    expect(onQuickHitsound).not.toHaveBeenCalled();
    f.pointer('pointerup', 580, 145, { button: 2 });
    expect(onQuickHitsound).toHaveBeenCalledExactlyOnceWith({ kind: 'box', objectIds: [f.ids.spinner] });
    expect([...f.selection.ids]).toEqual([f.ids.spinner]);
  });
});

