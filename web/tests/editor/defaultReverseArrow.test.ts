import { afterEach, describe, expect, it, vi } from 'vitest';

const cleanup: (() => void)[] = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

function fakeImages() {
  const images: FakeImage[] = [];
  class FakeImage {
    src = '';
    width = 1024; height = 1024; naturalWidth = 1024; naturalHeight = 1024;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() { images.push(this); }
  }
  vi.stubGlobal('Image', FakeImage);
  return images;
}

describe('default reverse-arrow atlas loading', () => {
  it('deduplicates an in-flight request, retries after error and retains the loaded image', async () => {
    vi.resetModules();
    const images = fakeImages();
    const loader = await import('@/editor/playfield/defaultReverseArrow');
    expect(loader.defaultReverseArrowAtlas()).toBeNull();
    const first = loader.loadDefaultReverseArrowAtlas();
    expect(loader.loadDefaultReverseArrowAtlas()).toBe(first);
    expect(images).toHaveLength(1);
    expect(images[0].src).toBe('/fonts/lazer/FontAwesome-Solid_7.png');
    images[0].onerror!();
    expect(await first).toBeNull();
    expect(loader.defaultReverseArrowAtlas()).toBeNull();

    const retry = loader.loadDefaultReverseArrowAtlas();
    expect(retry).not.toBe(first);
    expect(loader.loadDefaultReverseArrowAtlas()).toBe(retry);
    expect(images).toHaveLength(2);
    images[1].onload!();
    expect(await retry).toBe(images[1]);
    expect(loader.defaultReverseArrowAtlas()).toBe(images[1]);
    expect(await loader.loadDefaultReverseArrowAtlas()).toBe(images[1]);
    expect(images).toHaveLength(2);
  });

  it('an environment without Image does not poison a later browser load', async () => {
    vi.resetModules();
    vi.stubGlobal('Image', undefined);
    const loader = await import('@/editor/playfield/defaultReverseArrow');
    expect(await loader.loadDefaultReverseArrowAtlas()).toBeNull();
    const images = fakeImages(), promise = loader.loadDefaultReverseArrowAtlas();
    expect(images).toHaveLength(1);
    images[0].onload!();
    expect(await promise).toBe(images[0]);
  });
});

async function mountedCanvas() {
  vi.resetModules();
  const images = fakeImages();
  let wallTime = 5000;
  vi.spyOn(Date, 'now').mockImplementation(() => wallTime);
  // Keep performance time fixed so the FrameGate's 500ms fallback cannot
  // accidentally make a missing onload invalidation pass this regression.
  vi.spyOn(performance, 'now').mockReturnValue(0);
  const frames = new Map<number, FrameRequestCallback>();
  let serial = 0;
  const request = vi.fn((callback: FrameRequestCallback) => { frames.set(++serial, callback); return serial; });
  const cancel = vi.fn((id: number) => { frames.delete(id); });
  vi.stubGlobal('requestAnimationFrame', request);
  vi.stubGlobal('cancelAnimationFrame', cancel);
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const ctx = {
    clearRect: vi.fn(), setTransform() {}, fillRect() {}, strokeRect() {},
    globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1,
  };
  const host = { clientWidth: 800, clientHeight: 600, appendChild() {} };
  const element = { style: {}, width: 0, height: 0, parentElement: host, getContext: () => ctx, remove: vi.fn() };
  vi.stubGlobal('document', { createElement: () => element });
  const [{ PlayfieldCanvas }, { EditorDerivedState }, { EditorBeatmap }, { createEmptyBeatmapData }, { EditorClock }, loader] = await Promise.all([
    import('@/editor/playfield/PlayfieldCanvas'), import('@/editor/playfield/derivedState'),
    import('@/editor/beatmap/editorBeatmap'), import('@/editor/beatmap/types'),
    import('@/editor/core/editorClock'), import('@/editor/playfield/defaultReverseArrow'),
  ]);
  const derived = new EditorDerivedState(new EditorBeatmap(createEmptyBeatmapData())), clock = new EditorClock();
  const view = new PlayfieldCanvas(host as unknown as HTMLElement, derived, clock);
  cleanup.push(() => { view.dispose(); derived.dispose(); });
  const tick = () => {
    const entry = frames.entries().next().value;
    expect(entry).toBeDefined();
    const [id, callback] = entry!;
    frames.delete(id); callback(0);
  };
  return { images, frames, request, ctx, clock, view, loader, tick, setWallTime: (value: number) => { wallTime = value; } };
}

describe('PlayfieldCanvas atlas recovery', () => {
  it('retries at 1000ms, never duplicates pending loads, and repaints a paused frame immediately after success', async () => {
    const mounted = await mountedCanvas();
    const { images, ctx, clock, loader, tick, setWallTime } = mounted;
    expect(images).toHaveLength(1);
    tick(); expect(ctx.clearRect).toHaveBeenCalledTimes(1);
    images[0].onerror!(); await Promise.resolve();
    setWallTime(5999); tick();
    expect(images).toHaveLength(1); expect(ctx.clearRect).toHaveBeenCalledTimes(1);
    setWallTime(6000); tick();
    expect(images).toHaveLength(2);
    setWallTime(9000); tick(); tick();
    expect(images).toHaveLength(2); // A delayed request is still in flight.
    images[1].onload!(); await Promise.resolve();
    expect(loader.defaultReverseArrowAtlas()).toBe(images[1]);
    tick(); expect(ctx.clearRect).toHaveBeenCalledTimes(2);
    expect(clock.isPlaying).toBe(false); expect(clock.currentTime).toBe(0);
    tick(); expect(ctx.clearRect).toHaveBeenCalledTimes(2);
    expect(images).toHaveLength(2);
  });

  it('disposing cancels frames and an already queued callback cannot retry or repaint', async () => {
    const { images, frames, request, ctx, view, tick, setWallTime } = await mountedCanvas();
    tick();
    images[0].onerror!(); await Promise.resolve();
    const lateFrame = frames.values().next().value!;
    view.dispose();
    const requestCount = request.mock.calls.length;
    setWallTime(10000); lateFrame(0);
    expect(frames.size).toBe(0);
    expect(request).toHaveBeenCalledTimes(requestCount);
    expect(images).toHaveLength(1); expect(ctx.clearRect).toHaveBeenCalledTimes(1);
  });
});
