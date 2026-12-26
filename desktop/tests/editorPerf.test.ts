import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorClock } from '@/editor/core/editorClock';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { approachPreempt } from '@/editor/core/difficulty';
import { EditorDerivedState, type DerivedObject } from '@/editor/playfield/derivedState';
import { OverviewCanvas } from '@/editor/timeline/OverviewCanvas';
import { TimelineCanvas } from '@/editor/timeline/TimelineCanvas';
import { TimelineViewport } from '@/editor/timeline/viewport';
import { EditorSelection } from '@/editor/core/selection';
import type { GeometryPreview } from '@/editor/playfield/geometryEditing';

function linearVisibleAt(
  objects: readonly DerivedObject[],
  t: number,
  preempt: number,
  mode: 'gameplay' | 'editor',
): DerivedObject[] {
  const out: DerivedObject[] = [];
  if (mode === 'editor') {
    for (const d of objects) {
      if (t < d.object.time - preempt) continue;
      if (t - d.endTime > 700) continue;
      out.push(d);
    }
    return out.reverse();
  }
  for (const d of objects) {
    if (d.object.time - preempt <= t && t <= d.endTime + 700) {
      out.push(d);
    }
  }
  return out.reverse();
}

function makeMockCanvasElement() {
  const attrs = new Map<string, string>();
  const ctx = new Proxy<Record<string, unknown>>(
    {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      lineWidth: 1,
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
          return () => ({ addColorStop: () => {} });
        }
        if (prop === 'measureText') {
          return () => ({ width: 20 });
        }
        return () => {};
      },
    },
  );
  const el = {
    style: {} as Record<string, string>,
    dataset: {} as Record<string, string>,
    tabIndex: 0,
    width: 400,
    height: 32,
    clientWidth: 400,
    parentElement: { clientWidth: 400, clientHeight: 32 },
    setAttribute: vi.fn((k: string, v: string) => attrs.set(k, v)),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getContext: vi.fn(() => ctx),
    remove: vi.fn(),
    attrs,
  };
  return el;
}

describe('editor performance optimizations', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('binary-search visibleAt matches linear scan across circles, long sliders, spinners and boundary times', () => {
    const data = createEmptyBeatmapData();
    data.difficulty.ar = 9;
    data.difficulty.sliderMultiplier = 1.4;
    const objects = [
      createCircle({ x: 100, y: 100, time: 1000 }),
      // Very long slider that stays active past later short circles
      createSlider({
        x: 150,
        y: 150,
        time: 1500,
        curvePoints: [{ x: 150, y: 150 }, { x: 350, y: 150, type: 'L' }],
        spanCount: 6,
        pixelLength: 200,
      }),
      createCircle({ x: 200, y: 200, time: 2500 }),
      createSpinner({ time: 3200, endTime: 8200 }),
      createCircle({ x: 300, y: 300, time: 9000 }),
    ];
    data.hitObjects.push(...objects);
    const beatmap = new EditorBeatmap(data);
    const derived = new EditorDerivedState(beatmap);

    const preempt = approachPreempt(data.difficulty.ar);

    const probeTimes = [
      0,
      1000 - preempt - 1,
      1000 - preempt,
      1000,
      1500,
      1700,
      2500,
      3200,
      5500,
      8200,
      8900,
      9000,
      9700,
      9701,
    ];

    for (const mode of ['editor', 'gameplay'] as const) {
      for (const t of probeTimes) {
        const fast = derived.visibleAt(t, mode);
        const slow = linearVisibleAt(derived.objects, t, preempt, mode);
        expect(fast.map((d) => d.object.id)).toEqual(slow.map((d) => d.object.id));
      }
    }

    // Custom possibly-unsorted preview array falls back to safe linear scan
    const reversed = [...derived.objects].reverse();
    const customFast = derived.visibleAt(3200, 'editor', reversed);
    const customSlow = linearVisibleAt(reversed, 3200, preempt, 'editor');
    expect(customFast.map((d) => d.object.id)).toEqual(customSlow.map((d) => d.object.id));
  });

  it('OverviewCanvas throttles ARIA position writes to 1s while playing and pauses when inactive or hidden', () => {
    const canvases: ReturnType<typeof makeMockCanvasElement>[] = [];
    const docListeners = new Map<string, Set<() => void>>();
    let docHidden = false;
    const mockDocument = {
      get hidden() {
        return docHidden;
      },
      createElement: vi.fn((tag: string) => {
        if (tag === 'canvas') {
          const el = makeMockCanvasElement();
          canvases.push(el);
          return el;
        }
        return {};
      }),
      addEventListener: vi.fn((ev: string, fn: () => void) => {
        let set = docListeners.get(ev);
        if (!set) docListeners.set(ev, (set = new Set()));
        set.add(fn);
      }),
      removeEventListener: vi.fn((ev: string, fn: () => void) => {
        docListeners.get(ev)?.delete(fn);
      }),
    };
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    vi.stubGlobal('document', mockDocument);
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    vi.stubGlobal('ImageData', class {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray | number, width: number, height?: number) {
        if (typeof data === 'number') {
          this.width = data;
          this.height = width;
          this.data = new Uint8ClampedArray(this.width * this.height * 4);
        } else {
          this.data = data;
          this.width = width;
          this.height = height ?? Math.floor(data.length / (width * 4));
        }
      }
    });
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      rafQueue.delete(id);
    });

    let nowMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);

    const data = createEmptyBeatmapData();
    data.hitObjects.push(createCircle({ x: 256, y: 192, time: 5000 }));
    const beatmap = new EditorBeatmap(data);
    const derived = new EditorDerivedState(beatmap);

    let clockTime = 500;
    let isPlaying = true;
    const clock = {
      get currentTime() {
        return clockTime;
      },
      get targetTime() {
        return clockTime;
      },
      get isPlaying() {
        return isPlaying;
      },
      get seekAnimating() {
        return false;
      },
      get seekSerial() {
        return 0;
      },
      play: () => { isPlaying = true; },
      pause: () => { isPlaying = false; },
      seek: (t: number) => { clockTime = t; },
      setRate: () => {},
      subscribe: () => () => {},
    } as unknown as EditorClock;

    let active = false;
    const container = { appendChild: vi.fn() } as unknown as HTMLElement;
    const overview = new OverviewCanvas(container, {
      derived,
      clock,
      getTrackLength: () => 60000,
      isActive: () => active,
    });

    const flushNextFrame = () => {
      const first = rafQueue.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      rafQueue.delete(id);
      cb(nowMs);
      return true;
    };

    const mainCanvas = canvases[0];
    // An initially inactive or invalidated hidden route requests no frames at all.
    overview.invalidate();
    expect(flushNextFrame()).toBe(false);
    expect(mainCanvas.attrs.has('aria-valuenow')).toBe(false);

    // Activate & invalidate -> first render writes ARIA valuenow at now=1000
    active = true;
    overview.invalidate();
    expect(flushNextFrame()).toBe(true);
    expect(mainCanvas.attrs.get('aria-valuenow')).toBe('500');
    const writesAfterFirst = mainCanvas.setAttribute.mock.calls.filter(([k]) => k === 'aria-valuenow').length;
    expect(writesAfterFirst).toBe(1);

    // Within <1000ms while playing -> ARIA valuenow write is throttled
    nowMs = 1400;
    clockTime = 900;
    expect(flushNextFrame()).toBe(true);
    expect(mainCanvas.setAttribute.mock.calls.filter(([k]) => k === 'aria-valuenow').length).toBe(1);

    // After >=1000ms while playing -> ARIA valuenow updates
    nowMs = 2050;
    clockTime = 1550;
    expect(flushNextFrame()).toBe(true);
    expect(mainCanvas.attrs.get('aria-valuenow')).toBe('1550');
    expect(mainCanvas.setAttribute.mock.calls.filter(([k]) => k === 'aria-valuenow').length).toBe(2);

    active = false;
    expect(flushNextFrame()).toBe(true); // last frame queued while active
    expect(rafQueue.size).toBe(0);
    active = true;
    overview.invalidate();
    expect(rafQueue.size).toBe(1);

    // When document becomes hidden -> rAF stops queuing
    docHidden = true;
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    expect(rafQueue.size).toBe(0);

    overview.dispose();
  });

  it('TimelineCanvas redraws immediately on getGeometryPreview() updates while paused', () => {
    const canvases: ReturnType<typeof makeMockCanvasElement>[] = [];
    const mockDocument = {
      hidden: false,
      createElement: vi.fn((tag: string) => {
        if (tag === 'canvas') {
          const el = makeMockCanvasElement();
          canvases.push(el);
          return el;
        }
        return {
          className: '',
          dataset: {} as Record<string, string>,
          style: {} as Record<string, string>,
          setAttribute: vi.fn(),
          appendChild: vi.fn(),
          remove: vi.fn(),
        };
      }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    vi.stubGlobal('document', mockDocument);
    vi.stubGlobal('window', {
      devicePixelRatio: 1,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('ImageData', class {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray | number, width: number, height?: number) {
        if (typeof data === 'number') {
          this.width = data;
          this.height = width;
          this.data = new Uint8ClampedArray(this.width * this.height * 4);
        } else {
          this.data = data;
          this.width = width;
          this.height = height ?? Math.floor(data.length / (width * 4));
        }
      }
    });
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      rafQueue.delete(id);
    });
    let nowMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);

    const data = createEmptyBeatmapData();
    data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 }];
    data.difficulty.sliderMultiplier = 1.4;
    const slider = createSlider({
      x: 100,
      y: 100,
      time: 1000,
      curvePoints: [{ x: 100, y: 100 }, { x: 240, y: 100, type: 'L' }],
      spanCount: 1,
      pixelLength: 140,
    });
    data.hitObjects.push(slider);
    const beatmap = new EditorBeatmap(data);
    const derived = new EditorDerivedState(beatmap, { formatVersion: 14 });
    const clock = new EditorClock();
    clock.seek(1000);
    const viewport = new TimelineViewport();
    const selection = new EditorSelection(beatmap);

    let currentPreview: GeometryPreview | null = null;
    const host = {
      clientWidth: 600,
      clientHeight: 80,
      appendChild: vi.fn(),
    } as unknown as HTMLElement;

    const timeline = new TimelineCanvas(host, {
      derived,
      clock,
      viewport,
      selection,
      getGeometryPreview: () => currentPreview,
      isActive: () => true,
    });
    const ctx = canvases[0].getContext() as unknown as {
      clearRect: ReturnType<typeof vi.fn>;
      measureText: (text: string) => { width: number };
    };
    const clearSpy = vi.fn();
    ctx.clearRect = clearSpy;
    ctx.measureText = () => ({ width: 20 });

    const flushFrame = () => {
      const next = rafQueue.entries().next();
      if (next.done) return;
      const [id, cb] = next.value;
      rafQueue.delete(id);
      cb(nowMs);
    };

    // Initial render
    flushFrame();
    expect(clearSpy).toHaveBeenCalledTimes(1);

    // Idle frame within 2500ms gate -> skipped
    nowMs = 1016;
    flushFrame();
    expect(clearSpy).toHaveBeenCalledTimes(1);

    // Update geometryPreview while paused -> immediate redraw on next frame (16ms later)
    const longer = structuredClone(slider);
    longer.curvePoints = [{ x: 100, y: 100 }, { x: 380, y: 100, type: 'L' }];
    longer.pixelLength = 280;
    currentPreview = { objects: [longer] };
    nowMs = 1032;
    flushFrame();
    expect(clearSpy).toHaveBeenCalledTimes(2);

    // Clear geometryPreview -> immediate redraw on next frame
    currentPreview = null;
    nowMs = 1048;
    flushFrame();
    expect(clearSpy).toHaveBeenCalledTimes(3);

    timeline.dispose();
    selection.dispose();
    derived.dispose();
  });

  it('TimelineCanvas handles 120 drag frames across a 60s dense beatmap within budget and stops when idle', () => {
    const canvases: ReturnType<typeof makeMockCanvasElement>[] = [];
    const mockDocument = {
      hidden: false,
      createElement: vi.fn((tag: string) => {
        if (tag === 'canvas') {
          const el = makeMockCanvasElement();
          el.width = 1280;
          el.height = 120;
          el.clientWidth = 1280;
          canvases.push(el);
          return el;
        }
        return {
          className: '',
          dataset: {} as Record<string, string>,
          style: {} as Record<string, string>,
          setAttribute: vi.fn(),
          appendChild: vi.fn(),
          remove: vi.fn(),
        };
      }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    vi.stubGlobal('document', mockDocument);
    vi.stubGlobal('window', {
      devicePixelRatio: 1,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('ImageData', class {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray | number, width: number, height?: number) {
        if (typeof data === 'number') {
          this.width = data;
          this.height = width;
          this.data = new Uint8ClampedArray(this.width * this.height * 4);
        } else {
          this.data = data;
          this.width = width;
          this.height = height ?? Math.floor(data.length / (width * 4));
        }
      }
    });
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      rafQueue.delete(id);
    });

    const realNow = performance.now.bind(performance);
    let nowMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);

    const data = createEmptyBeatmapData();
    data.difficulty.ar = 9;
    data.difficulty.sliderMultiplier = 1.6;
    for (let t = 0; t <= 60_000; t += 2500) {
      data.timingPoints.push({
        time: t,
        beatLength: t % 5000 === 0 ? 400 : -50,
        meter: 4,
        sampleSet: 'normal',
        sampleIndex: 1,
        volume: 80,
        uninherited: t % 5000 === 0,
        effects: 0,
      });
    }
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let sampleSlider: ReturnType<typeof createSlider> | null = null;
    // ~1,200 objects spanning 0..60s (circles, multi-span sliders, periodic spinners)
    for (let i = 0; i < 1200; i += 1) {
      const time = i * 50;
      if (i % 60 === 30) {
        data.hitObjects.push(createSpinner({ time, endTime: time + 400 }));
      } else if (i % 6 === 0) {
        const slider = createSlider({
          x: 100 + (i % 5) * 40,
          y: 120,
          time,
          curvePoints: [{ x: 100, y: 120 }, { x: 260, y: 120, type: 'L' }],
          spanCount: 2,
          pixelLength: 160,
        });
        if (!sampleSlider) sampleSlider = slider;
        data.hitObjects.push(slider);
      } else {
        data.hitObjects.push(createCircle({ x: 80 + (i % 8) * 48, y: 160, time }));
      }
    }
    expect(sampleSlider).not.toBeNull();

    const beatmap = new EditorBeatmap(data);
    const derived = new EditorDerivedState(beatmap, { formatVersion: 14 });
    const clock = new EditorClock();
    const viewport = new TimelineViewport();
    viewport.setWidth(1280);
    viewport.setContentRange(0, 60_000);
    viewport.setCenterTime(0);
    const selection = new EditorSelection(beatmap);

    let currentPreview: GeometryPreview | null = null;
    const host = {
      clientWidth: 1280,
      clientHeight: 120,
      appendChild: vi.fn(),
    } as unknown as HTMLElement;

    const timeline = new TimelineCanvas(host, {
      derived,
      clock,
      viewport,
      selection,
      getGeometryPreview: () => currentPreview,
      isActive: () => true,
    });
    const ctx = canvases[0].getContext() as unknown as {
      clearRect: ReturnType<typeof vi.fn>;
      measureText: (text: string) => { width: number };
    };
    const clearSpy = vi.fn();
    ctx.clearRect = clearSpy;
    ctx.measureText = () => ({ width: 20 });

    const flushFrame = () => {
      const next = rafQueue.entries().next();
      if (next.done) return;
      const [id, cb] = next.value;
      rafQueue.delete(id);
      cb(nowMs);
    };

    // Initial draw
    flushFrame();
    expect(clearSpy).toHaveBeenCalledTimes(1);

    const wallStart = realNow();
    for (let frame = 1; frame <= 120; frame += 1) {
      nowMs += 16;
      const center = (frame / 120) * 60_000;
      viewport.setCenterTime(center);
      clock.seek(center);
      const previewObj = structuredClone(sampleSlider!);
      previewObj.time = center;
      currentPreview = { objects: [previewObj] };
      flushFrame();
    }
    const wallElapsedMs = realNow() - wallStart;

    expect(errorSpy).not.toHaveBeenCalled();
    expect(clearSpy).toHaveBeenCalledTimes(121);
    expect(wallElapsedMs).toBeLessThan(2000);

    // After drag ends, idle frame within 2500ms gate is skipped
    currentPreview = null;
    nowMs += 16;
    flushFrame();
    expect(clearSpy).toHaveBeenCalledTimes(122);

    nowMs += 16;
    flushFrame();
    expect(clearSpy).toHaveBeenCalledTimes(122);

    timeline.dispose();
    selection.dispose();
    derived.dispose();
  });
});
