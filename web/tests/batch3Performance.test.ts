import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { act, createElement, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { FrameGate } from '@/editor/core/frameGate';
import { PlayfieldCanvas } from '@/editor/playfield/PlayfieldCanvas';
import { computeWaveformPeaks, EditorWaveform } from '@/editor/audio/waveform';
import type { WaveformWorkerRequest, WaveformWorkerResponse } from '@/editor/audio/waveform.worker';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('preserves scheduler ticks, seek frames and auto-pause behind MIDI, then redraws immediately', () => {
  const gate = new FrameGate();
  gate.shouldDraw('same', 999);
  const evaluate = vi.spyOn(gate, 'evaluate');
  vi.spyOn(performance, 'now').mockReturnValue(1000);
  const clock = { currentTime: 100, isPlaying: true, seekAnimating: false, pause() { this.isPlaying = false; } };
  let hidden = true;
  const onTimeChange = vi.fn();
  const field = Object.assign(Object.create(PlayfieldCanvas.prototype), {
    clock, gate, options: { isVisuallyOccluded: () => hidden }, derived: { maxEndTime: 100 },
    callbacks: { onTimeChange }, frameSignature: () => 'same', ensureArrowAtlas: vi.fn(),
    scheduleFrame: vi.fn(), scheduleIdlePoll: vi.fn(), render: vi.fn(),
  });
  field.frame();
  expect(field.scheduleFrame).toHaveBeenCalledOnce();
  clock.currentTime = 800;
  field.frame();
  expect(clock.isPlaying).toBe(false);
  expect(field.scheduleIdlePoll).toHaveBeenCalledOnce();
  clock.seekAnimating = true;
  field.frame();
  expect(field.scheduleFrame).toHaveBeenCalledTimes(2);
  expect(onTimeChange.mock.calls).toEqual([[100], [800], [800]]);
  expect(evaluate).not.toHaveBeenCalled();
  expect(field.render).not.toHaveBeenCalled();
  hidden = false;
  field.frame();
  expect(field.render).toHaveBeenCalledOnce();
});

it.each(['isPlaying', 'seekAnimating'] as const)('wakes an occluded idle playfield on %s by the next frame', active => {
  vi.useFakeTimers();
  const request = vi.fn((callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 16));
  vi.stubGlobal('requestAnimationFrame', request);
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('document', { createElement: () => ({ style: {}, remove: vi.fn() }) });
  const host = { appendChild: vi.fn() } as unknown as HTMLElement;
  const derived = new EditorDerivedState(new EditorBeatmap(createEmptyBeatmapData()));
  const listeners = new Set<() => void>();
  const clock = {
    currentTime: 0, isPlaying: false, seekAnimating: false,
    play: vi.fn(), pause: vi.fn(), seek: vi.fn(),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const onTimeChange = vi.fn();
  const field = new PlayfieldCanvas(host, derived, clock, { onTimeChange }, { isVisuallyOccluded: () => true });
  const render = vi.spyOn(field as unknown as { render(): void }, 'render').mockImplementation(() => {});
  try {
    vi.advanceTimersByTime(16);
    expect(onTimeChange).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(149);
    expect(onTimeChange).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    expect(onTimeChange).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledOnce();
    clock[active] = true;
    clock.currentTime = 42;
    for (const listener of listeners) listener();
    vi.advanceTimersByTime(16);
    expect(onTimeChange).toHaveBeenLastCalledWith(42);
    expect(onTimeChange).toHaveBeenCalledTimes(3);
    expect(render).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    expect(listeners.size).toBe(1);
  } finally {
    field.dispose();
    derived.dispose();
  }
  expect(listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps the revision stable when the same completed buffer is reported again', () => {
  vi.stubGlobal('Worker', undefined);
  const buffer = { duration: 0.001, sampleRate: 1000, numberOfChannels: 1, getChannelData: vi.fn(() => Float32Array.of(0.5)) };
  const wave = new EditorWaveform();
  wave.setBuffer(buffer);
  const revision = wave.revision;
  expect(wave.ready).toBe(true);
  wave.setBuffer(buffer);
  expect(wave.revision).toBe(revision);
  expect(buffer.getChannelData).toHaveBeenCalledOnce();
});

it('evicts cached peaks before reusing an edited PCM buffer after setPeaks(null)', () => {
  vi.stubGlobal('Worker', undefined);
  const pcm = Float32Array.of(0.5);
  const buffer = { duration: 0.001, sampleRate: 1000, numberOfChannels: 1, getChannelData: () => pcm };
  const wave = new EditorWaveform();
  wave.setBuffer(buffer);
  expect(wave.peaksData?.max[0]).toBe(0.5);
  wave.setPeaks(null);
  pcm[0] = -0.75;
  wave.setBuffer(buffer);
  expect(wave.peaksData?.min[0]).toBe(-0.75);
  expect(wave.peaksData?.max[0]).toBe(-0.75);
});

it('streams bounded transfers through the real worker and reuses completed peaks across instances', async () => {
  vi.useFakeTimers();
  let receive!: (event: { data: WaveformWorkerRequest }) => void;
  const reply = vi.fn();
  vi.stubGlobal('self', {
    addEventListener: (_: string, handler: typeof receive) => { receive = handler; },
    postMessage: reply,
  });
  await import('@/editor/audio/waveform.worker');
  const messages: WaveformWorkerRequest[] = [];
  const created = vi.fn();
  class WorkerStub {
    constructor() { created(); }
    onmessage?: (event: { data: WaveformWorkerResponse }) => void;
    postMessage(data: WaveformWorkerRequest, transfer: ArrayBuffer[] = []) {
      messages.push(data);
      receive({ data: structuredClone(data, { transfer }) });
      if (reply.mock.calls.length) this.onmessage?.({ data: reply.mock.calls[0][0] });
    }
    terminate = vi.fn();
  }
  vi.stubGlobal('Worker', WorkerStub);
  const pcm = Float32Array.from({ length: 661607 }, (_, i) => (i % 81 - 40) / 40);
  const channels = [pcm, pcm.slice().reverse()];
  const buffer = { duration: pcm.length / 44100, sampleRate: 44100, numberOfChannels: 2, getChannelData: vi.fn((i: number) => channels[i]) };
  const expected = computeWaveformPeaks(buffer);
  const wave = new EditorWaveform();
  wave.setBuffer(buffer);
  expect(messages).toHaveLength(2);
  expect(messages[0]).toMatchObject({ type: 'init', bucketCount: 15003 });
  expect(messages[1]).toMatchObject({ type: 'chunk', startBucket: 0, endBucket: 15000 });
  expect(wave.ready).toBe(false);
  vi.runAllTimers();
  expect(messages[2]).toMatchObject({ type: 'chunk', sampleOffset: 661500, endBucket: 15003 });
  expect(messages[3]).toMatchObject({ type: 'finish' });
  expect(pcm.byteLength).toBe(661607 * 4);
  expect(wave.peaksData).toEqual(expected);
  expect(reply.mock.calls[0][1].transfer).toEqual([wave.peaksData?.min.buffer, wave.peaksData?.max.buffer]);
  buffer.getChannelData.mockClear();
  const other = new EditorWaveform();
  other.setBuffer(buffer);
  expect(other.peaksData).toBe(wave.peaksData);
  expect(created).toHaveBeenCalledOnce();
  expect(buffer.getChannelData).not.toHaveBeenCalled();
  receive({ data: { id: 99, sampleRate: 44100, channels, durationMs: buffer.duration * 1000 } });
  expect(reply.mock.calls[1][0]).toEqual({ id: 99, ...expected });
});

it('cancels timers, ignores stale replies and terminates on replacement, manual peaks or disposal', () => {
  vi.useFakeTimers();
  const workers: Stub[] = [];
  class Stub {
    constructor() { workers.push(this); }
    onmessage?: (event: { data: WaveformWorkerResponse }) => void;
    postMessage = vi.fn();
    terminate = vi.fn();
  }
  vi.stubGlobal('Worker', Stub);
  const buffer = { duration: 31, sampleRate: 1000, numberOfChannels: 1, getChannelData: () => new Float32Array(31000) };
  const wave = new EditorWaveform();
  wave.setBuffer(buffer);
  expect(vi.getTimerCount()).toBe(1);
  wave.setBuffer({ ...buffer });
  workers[0].onmessage?.({ data: { id: 1, ...computeWaveformPeaks(buffer) } });
  expect(wave.ready).toBe(false);
  expect(vi.getTimerCount()).toBe(1);
  wave.setPeaks(null);
  expect(vi.getTimerCount()).toBe(0);
  wave.setBuffer(buffer);
  wave.dispose();
  expect(vi.getTimerCount()).toBe(0);
  for (const worker of workers) {
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
  }
});

it('scales and blurs with padding, revoking late and replaced URLs even after unmount', async () => {
  const { useBlurredBackground, buildPreblurredBackgroundUrl } = await import('@/editor/blurredBackground');
  const { JSDOM } = createRequire(import.meta.url)('jsdom');
  const dom = new JSDOM('');
  for (const key of ['window', 'document', 'MutationObserver']) vi.stubGlobal(key, dom.window[key]);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const close = vi.fn();
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1280, height: 720, close }));
  const ctx = { filter: 'none', drawImage: vi.fn() };
  const pending: BlobCallback[] = [];
  const proto = dom.window.HTMLCanvasElement.prototype;
  proto.getContext = () => ctx;
  proto.toBlob = function (cb: BlobCallback, mime: string, quality: number) {
    expect([this.width, this.height, mime, quality]).toEqual([320, 180, 'image/jpeg', 0.86]);
    pending.push(cb);
  };
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  let n = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:test-' + ++n);
  const host = document.createElement('div');
  const root = createRoot(host);
  function Probe({ blob }: { blob: Blob }) {
    return useBlurredBackground(blob, useRef(0));
  }
  const change = () => act(async () => { root.render(createElement(Probe, { blob: new Blob() })); });
  await change();
  await change();
  expect(ctx.filter).toBe('blur(8px)');
  expect(ctx.drawImage.mock.calls.length).toBeGreaterThan(2);
  await act(async () => { pending[1](new Blob()); });
  await act(async () => { pending[0](new Blob()); });
  expect(host.textContent).toBe('blob:test-1');
  expect(revoke).toHaveBeenCalledWith('blob:test-2');
  await change();
  expect(revoke).toHaveBeenCalledWith('blob:test-1');
  act(() => root.unmount());
  await act(async () => { pending[2](new Blob()); });
  expect(revoke).toHaveBeenCalledWith('blob:test-3');
  expect(close).toHaveBeenCalledTimes(3);
  vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error('decode')));
  expect(await buildPreblurredBackgroundUrl(new Blob())).toBeNull();
  dom.window.close();
});

const css = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

it('keeps only static outer blur and disables fallback blur in performance mode', () => {
  const midi = css('../../packages/shared/src/editor/midi/MidiPianoRoll.css');
  expect(midi).not.toMatch(/(?:^|\s)filter(?::\s*blur|\s+\d+ms)/m);
  expect(midi.match(/backdrop-filter:\s*blur/g)).toHaveLength(1);
  const editor = css('../../packages/shared/src/editor/ui/tokens.css');
  expect(editor).toMatch(/data-preblurred=['"]false['"]\][^{]*\{[^}]*blur\(24px\)/);
  expect(editor).toMatch(/data-performance-mode=['"]true['"][^{]*editor-bg-layer[^{]*\{[^}]*filter: none !important;[^}]*transform: none !important/);
});
