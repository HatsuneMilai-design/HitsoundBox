import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import type { EditorClockLike } from '@/editor/core/editorClock';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { OverviewCanvas, type OverviewCanvasOptions } from '@/editor/timeline/OverviewCanvas';
import { COLOURS } from '@/editor/timeline/lanes';
import { TimelineViewport } from '@/editor/timeline/viewport';

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()?.();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture(options: Partial<OverviewCanvasOptions> = {}) {
  let width = 1000, height = 32, duration = 10_000, dpr = 1, now = 0;
  const left = 40, top = 500;
  const clockListeners = new Set<() => void>();
  const emitClock = () => { for (const fn of clockListeners) fn(); };
  const clock: EditorClockLike & { time: number } = {
    time: 1000,
    get currentTime() { return this.time; },
    isPlaying: true,
    play() { this.isPlaying = true; emitClock(); },
    pause() { this.isPlaying = false; emitClock(); },
    seek(t: number) { this.time = t; emitClock(); },
    subscribe: (fn) => { clockListeners.add(fn); return () => clockListeners.delete(fn); },
  };
  const strokes: Array<{ colour: string; width: number; path: Array<[number, number]> }> = [];
  function makeContext() {
    let path: Array<[number, number]> = [];
    const ctx = {
      strokeStyle: '', fillStyle: '', lineWidth: 1, globalAlpha: 1,
      font: '', textAlign: '', textBaseline: '',
      drawImage: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(), fillText: vi.fn(), setTransform: vi.fn(), fill: vi.fn(), closePath: vi.fn(),
      beginPath() { path = []; },
      moveTo(x: number, y: number) { path.push([x, y]); },
      lineTo(x: number, y: number) { path.push([x, y]); },
      stroke() { strokes.push({ colour: ctx.strokeStyle, width: ctx.lineWidth, path: [...path] }); },
    };
    return ctx;
  }
  const ctx = makeContext();
  const listeners = new Map<string, (event: PointerEvent) => void>();
  const parent = { get clientWidth() { return width; }, get clientHeight() { return height; }, appendChild: vi.fn() };
  const canvas = {
    width: 0, height: 0, parentElement: parent,
    tabIndex: 0, setAttribute: vi.fn(),
    get clientWidth() { return width; }, get clientHeight() { return height; },
    style: { cursor: '' }, dataset: {},
    getBoundingClientRect: () => ({ left, top, right: left + width, bottom: top + height }),
    getContext: () => ctx,
    setPointerCapture: vi.fn(), remove: vi.fn(),
    addEventListener: (name: string, listener: (event: PointerEvent) => void) => listeners.set(name, listener),
    removeEventListener: (name: string) => listeners.delete(name),
  };
  let resize = () => {};
  const disconnect = vi.fn();
  const frames = new Map<number, FrameRequestCallback>();
  let raf = 0;
  let createdMain = false;
  vi.stubGlobal('document', Object.assign(new EventTarget(), { createElement: () => {
    if (createdMain) { const layer = makeContext(); return { width: 0, height: 0, getContext: () => layer }; }
    createdMain = true; return canvas;
  } }));
  vi.stubGlobal('window', { get devicePixelRatio() { return dpr; } });
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() { disconnect(); }
  });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++raf, callback); return raf; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const renderErrors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const data = createEmptyBeatmapData();
  data.editor.bookmarks = [2500];
  const beatmap = new EditorBeatmap(data);
  const derived = new EditorDerivedState(beatmap);
  const viewport = new TimelineViewport();
  viewport.setContentRange(0, 10_000);
  viewport.setVisibleMs(500);
  const onScrub = vi.fn();
  const overview = new OverviewCanvas(parent as unknown as HTMLElement, {
    derived, clock, viewport, getTrackLength: () => duration, onScrub, ...options,
  });
  cleanup.push(() => { overview.dispose(); derived.dispose(); });
  const frame = () => {
    const next = frames.entries().next().value;
    expect(next).toBeDefined();
    if (!next) throw new Error('Missing overview frame');
    frames.delete(next[0]);
    now += 16;
    next[1](now);
    expect(renderErrors).not.toHaveBeenCalled();
  };
  const pointer = (name: string, x: number, y = 12, button = 0) => listeners.get(name)?.({ type: name, clientX: left + x, clientY: top + y, pointerId: 1, button } as PointerEvent);
  const bookmarkLines = () => strokes.filter(s => s.colour === COLOURS.bookmark).flatMap(s =>
    s.path.flatMap((point, i) => i % 2 === 0 && point[1] === 0 && s.path[i + 1]?.[1] === height
      ? [{ ...s, path: [point, s.path[i + 1]] }] : []));
  return {
    overview, beatmap, clock, viewport, canvas, ctx, frame, pointer, bookmarkLines, strokes, onScrub, frames, listeners, disconnect,
    setDuration: (value: number) => { duration = value; },
    resize: (w: number, h: number, ratio = 1) => { width = w; height = h; dpr = ratio; resize(); },
    dispose: () => overview.dispose(),
  };
}

it('backs off after 300ms and wakes immediately on input or invalidation', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const f = fixture();
    f.clock.pause();
    const idle = () => {
      f.frame();
      for (let i = 0; i < 19; i++) f.frame();
      expect(f.frames.size).toBe(0);
      expect(vi.getTimerCount()).toBe(1);
    };
    idle();
    vi.advanceTimersByTime(149);
    expect(f.frames.size).toBe(0);
    vi.advanceTimersByTime(1);
    expect(f.frames.size).toBe(1);
    f.frame();
    expect(f.frames.size).toBe(0);
    f.overview.invalidate();
    expect(vi.getTimerCount()).toBe(0);
    idle();
    f.resize(900, 32);
    idle();
    f.pointer('pointerdown', 300);
    expect(f.frames.size).toBe(1);
    f.pointer('pointerup', 300);
    idle();
    f.clock.seek(4000);
    expect(f.frames.size).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    idle();
    f.viewport.setVisibleMs(1500);
    expect(f.frames.size).toBe(1);
    idle();
    f.dispose();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('updates same-length in-place bookmark edits', () => {
  const f = fixture();
  f.frame();
  const before = f.beatmap.data.editor.bookmarks;
  f.beatmap.setBookmarks([4500]);
  expect(f.beatmap.data.editor.bookmarks).toBe(before);
  f.frame();
  expect(f.bookmarkLines().at(-1)?.path[0][0]).toBe(450);
});

describe('底部整曲全览标准书签（对齐 ppy）', () => {
  it('标准书签只画整曲蓝线，点击和拖动始终按比例 seek 并恢复播放状态', () => {
    const f = fixture();
    f.frame();
    expect(f.bookmarkLines()).toEqual([{ colour: COLOURS.bookmark, width: 1.5, path: [[250, 0], [250, 32]] }]);
    f.pointer('pointerdown', 250);
    expect(f.clock.currentTime).toBe(2500);
    expect(f.clock.isPlaying).toBe(false);
    expect(f.canvas.setPointerCapture).toHaveBeenCalledOnce();
    f.pointer('pointermove', 600);
    expect(f.clock.currentTime).toBe(6000);
    f.pointer('pointerup', 600);
    expect(f.clock.isPlaying).toBe(true);
    expect(f.onScrub).toHaveBeenLastCalledWith(6000);
  });

  it('原先暂停时松手不启动播放；右键和零长度不 seek', () => {
    const f = fixture();
    f.clock.pause();
    f.pointer('pointerdown', 600);
    f.pointer('pointerup', 600);
    expect(f.clock.isPlaying).toBe(false);
    f.pointer('pointerdown', 800, 12, 2);
    expect(f.clock.currentTime).toBe(6000);
    f.beatmap.setBookmarks([]);
    f.setDuration(0);
    f.frame();
    f.pointer('pointerdown', 900);
    expect(f.clock.currentTime).toBe(6000);
    expect(f.ctx.fillText).toHaveBeenCalled();
  });

  it('无音轨物件时标准书签仍可显示，末尾书签按真实时间扩展全览比例', () => {
    const f = fixture();
    f.setDuration(0);
    f.beatmap.setBookmarks([1000, 4000]);
    f.frame();
    expect(f.bookmarkLines().map((stroke) => stroke.path[0][0])).toEqual([250, 1000]);
    f.pointer('pointerdown', 500);
    expect(f.clock.currentTime).toBe(2000);
  });

  it('尺寸/DPR/轨长变化重算整曲比例，同时保留白播放头与可见窗细框', () => {
    const f = fixture();
    f.frame();
    f.resize(400, 28, 2);
    f.setDuration(20_000);
    f.frame();
    expect(f.canvas.width).toBe(800);
    expect(f.canvas.height).toBe(56);
    expect(f.bookmarkLines().at(-1)).toMatchObject({ path: [[50, 0], [50, 28]] });
    expect(f.strokes.filter((stroke) => stroke.colour === COLOURS.playhead).at(-1)).toMatchObject({ path: [[20, 0], [20, 28]], width: 1.5 });
    expect(f.ctx.strokeRect).toHaveBeenLastCalledWith(0, 0.5, 5, 27);
  });

  it('卸载停止绘制并解绑全部事件', () => {
    const f = fixture();
    f.frame();
    f.dispose();
    expect(f.frames.size).toBe(0);
    expect(f.listeners.size).toBe(0);
    expect(f.disconnect).toHaveBeenCalled();
    expect(f.canvas.remove).toHaveBeenCalled();
  });
});
