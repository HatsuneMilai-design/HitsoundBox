import { describe, expect, it } from 'vitest';
import {
  DOWNLOAD_PROGRESS_MAX,
  computeDownloadLoadProgress,
  readResponseBlobWithProgress,
} from '../../src/editor/queueLoadProgress';

function makeChunkedResponse(
  chunks: Uint8Array[],
  headers: Record<string, string> = {},
): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  return new Response(stream, { headers });
}

describe('computeDownloadLoadProgress', () => {
  it('scales valid loaded/total ratios into [0, DOWNLOAD_PROGRESS_MAX]', () => {
    expect(computeDownloadLoadProgress(0, 100)).toEqual({ phase: 'downloading', ratio: 0 });
    expect(computeDownloadLoadProgress(50, 100).ratio).toBeCloseTo(DOWNLOAD_PROGRESS_MAX * 0.5, 6);
    expect(computeDownloadLoadProgress(100, 100)).toEqual({
      phase: 'downloading',
      ratio: DOWNLOAD_PROGRESS_MAX,
    });
    expect(computeDownloadLoadProgress(250, 100)).toEqual({
      phase: 'downloading',
      ratio: DOWNLOAD_PROGRESS_MAX,
    });
    expect(computeDownloadLoadProgress(-10, 100)).toEqual({ phase: 'downloading', ratio: 0 });
  });

  it('returns null ratio when total is missing or non-positive', () => {
    expect(computeDownloadLoadProgress(512, null)).toEqual({ phase: 'downloading', ratio: null });
    expect(computeDownloadLoadProgress(512, 0)).toEqual({ phase: 'downloading', ratio: null });
    expect(computeDownloadLoadProgress(512, -1)).toEqual({ phase: 'downloading', ratio: null });
    expect(computeDownloadLoadProgress(512, Number.NaN)).toEqual({ phase: 'downloading', ratio: null });
  });
});

describe('readResponseBlobWithProgress', () => {
  it('reports streamed chunk progress with declared Content-Length', async () => {
    const res = makeChunkedResponse(
      [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6, 7])],
      { 'Content-Length': '7', 'Content-Type': 'application/octet-stream' },
    );
    const events: Array<{ loaded: number; total: number | null }> = [];
    const blob = await readResponseBlobWithProgress(res, new AbortController().signal, (p) => {
      events.push(p);
    });
    expect(blob.size).toBe(7);
    expect(blob.type).toBe('application/octet-stream');
    expect(events).toEqual([
      { loaded: 0, total: 7 },
      { loaded: 3, total: 7 },
      { loaded: 7, total: 7 },
    ]);
  });

  it('emits null total when Content-Length is absent', async () => {
    const res = makeChunkedResponse([new Uint8Array([1, 2]), new Uint8Array([3, 4])]);
    const events: Array<{ loaded: number; total: number | null }> = [];
    const blob = await readResponseBlobWithProgress(res, new AbortController().signal, (p) => {
      events.push(p);
    });
    expect(blob.size).toBe(4);
    expect(events).toEqual([
      { loaded: 0, total: null },
      { loaded: 2, total: null },
      { loaded: 4, total: null },
    ]);
  });

  it('clears total to null when received bytes exceed declared Content-Length', async () => {
    const res = makeChunkedResponse(
      [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])],
      { 'Content-Length': '4' },
    );
    const events: Array<{ loaded: number; total: number | null }> = [];
    const blob = await readResponseBlobWithProgress(res, new AbortController().signal, (p) => {
      events.push(p);
    });
    expect(blob.size).toBe(5);
    expect(events).toEqual([
      { loaded: 0, total: 4 },
      { loaded: 3, total: 4 },
      { loaded: 5, total: null },
    ]);
  });

  it('rejects with AbortError when signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const res = makeChunkedResponse([new Uint8Array([1, 2, 3])], { 'Content-Length': '3' });
    await expect(readResponseBlobWithProgress(res, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('falls back to blob() when response.body is null', async () => {
    const fakeResponse = {
      headers: new Headers({ 'Content-Length': '3', 'Content-Type': 'application/x-osu-beatmap-archive' }),
      body: null,
      blob: async () => new Blob([new Uint8Array([1, 2, 3])]),
    } as unknown as Response;
    const events: Array<{ loaded: number; total: number | null }> = [];
    const blob = await readResponseBlobWithProgress(fakeResponse, new AbortController().signal, (p) => {
      events.push(p);
    });
    expect(blob.size).toBe(3);
    expect(events).toEqual([
      { loaded: 0, total: 3 },
      { loaded: 3, total: 3 },
    ]);
  });

  it('rejects immediately with AbortError when aborted while read is pending and stream later closes', async () => {
    const controller = new AbortController();
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const res = new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          streamController = c;
        },
      }),
      { headers: { 'Content-Length': '10' } },
    );
    const pending = readResponseBlobWithProgress(res, controller.signal);
    controller.abort();
    await expect(
      Promise.race([
        pending,
        new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), 100)),
      ]),
    ).rejects.toMatchObject({ name: 'AbortError' });
    try {
      streamController?.close();
    } catch {
      void 0;
    }
  });

  it('ignores Content-Length when Content-Encoding is compressed', async () => {
    const res = makeChunkedResponse(
      [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6])],
      { 'Content-Length': '4', 'Content-Encoding': 'gzip' },
    );
    const events: Array<{ loaded: number; total: number | null }> = [];
    const blob = await readResponseBlobWithProgress(res, new AbortController().signal, (p) => {
      events.push(p);
    });
    expect(blob.size).toBe(6);
    expect(events).toEqual([
      { loaded: 0, total: null },
      { loaded: 3, total: null },
      { loaded: 6, total: null },
    ]);
  });

  it('skips zero-length chunks without emitting redundant progress updates', async () => {
    const res = makeChunkedResponse(
      [new Uint8Array(0), new Uint8Array([1, 2]), new Uint8Array(0), new Uint8Array([3])],
      { 'Content-Length': '3' },
    );
    const events: Array<{ loaded: number; total: number | null }> = [];
    const blob = await readResponseBlobWithProgress(res, new AbortController().signal, (p) => {
      events.push(p);
    });
    expect(blob.size).toBe(3);
    expect(events).toEqual([
      { loaded: 0, total: 3 },
      { loaded: 2, total: 3 },
      { loaded: 3, total: 3 },
    ]);
  });

  it('releases reader lock if the initial progress callback throws', async () => {
    const res = makeChunkedResponse([new Uint8Array([1, 2])], { 'Content-Length': '2' });
    await expect(
      readResponseBlobWithProgress(res, new AbortController().signal, () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(res.body?.locked).toBe(false);
  });

  it('rejects immediately on pre-aborted cloned stream without waiting on unread branch', async () => {
    const controller = new AbortController();
    controller.abort();
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const res = new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          streamController = c;
        },
      }),
    );
    res.clone();
    await expect(
      Promise.race([
        readResponseBlobWithProgress(res, controller.signal),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), 100)),
      ]),
    ).rejects.toMatchObject({ name: 'AbortError' });
    try {
      streamController?.close();
    } catch {
      void 0;
    }
  });
});
