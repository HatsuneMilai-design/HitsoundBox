import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchBeatmapInfo, fetchOfficialBeatmapOwnership, lookupBeatmapset } from '../../cloud/src/beatmapInfo';

const config = { configured: true, clientId: 'metadata-timeout-client', clientSecret: 'test-secret' };
const metadata = { id: 7, user_id: 101, title: 'Song', artist: 'Artist', creator: 'Mapper', bpm: 180,
  beatmaps: [{ id: 70, beatmapset_id: 7, mode: 'osu', version: 'Insane', difficulty_rating: 5 }] };
const ids = { beatmapsetId: 7, beatmapId: 70 };
const bodyStalled = (signal: AbortSignal, aborted: () => void) => new Response(new ReadableStream({
  start(controller) {
    signal.addEventListener('abort', () => { aborted(); controller.error(new DOMException('Aborted', 'AbortError')); }, { once: true });
  },
}));
const pathOf = (input: RequestInfo | URL) => new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).pathname;
beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('beatmap metadata full-response timeout', () => {
  it('aborts a stalled set JSON body, clears its timer, and succeeds on retry', async () => {
    let stalled = true; const aborted = vi.fn(); const signals: AbortSignal[] = [];
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      if (pathOf(input) === '/oauth/token') return Response.json({ access_token: 'test', expires_in: 3600 });
      const signal = init!.signal!; signals.push(signal);
      return stalled ? bodyStalled(signal, aborted) : Response.json(metadata);
    });
    const result = fetchBeatmapInfo(ids, fetcher, config).catch(error => error);
    await vi.advanceTimersByTimeAsync(9_999); expect(aborted).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({ status: 502 }); expect(aborted).toHaveBeenCalledOnce(); expect(signals[0].aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0); stalled = false;
    expect(await fetchBeatmapInfo(ids, fetcher, config)).toMatchObject({ beatmapsetId: 7, beatmapId: 70, title: 'Song' });
    expect(signals[1].aborted).toBe(false); expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts a stalled beatmap-ID lookup before starting a set request and permits retry', async () => {
    let stalled = true; const aborted = vi.fn(); const paths: string[] = [];
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const path = pathOf(input); paths.push(path);
      if (path === '/oauth/token') return Response.json({ access_token: 'test', expires_in: 3600 });
      if (path === '/api/v2/beatmaps/70') return stalled ? bodyStalled(init!.signal!, aborted) : Response.json({ beatmapset_id: 7 });
      return Response.json(metadata);
    });
    const result = fetchBeatmapInfo({ beatmapsetId: null, beatmapId: 70 }, fetcher, config).catch(error => error);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toMatchObject({ status: 502 }); expect(aborted).toHaveBeenCalledOnce();
    expect(paths).toEqual(['/oauth/token', '/api/v2/beatmaps/70']); expect(vi.getTimerCount()).toBe(0);
    stalled = false;
    expect(await fetchBeatmapInfo({ beatmapsetId: null, beatmapId: 70 }, fetcher, config)).toMatchObject({ beatmapsetId: 7, beatmapId: 70 });
    expect(paths.slice(-2)).toEqual(['/api/v2/beatmaps/70', '/api/v2/beatmapsets/7']); expect(vi.getTimerCount()).toBe(0);
  });

  it('shares one total metadata budget across delayed beatmap lookup and stalled set body', async () => {
    let stalled = true; const aborted = vi.fn(); const signals: AbortSignal[] = [];
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const path = pathOf(input);
      if (path === '/oauth/token') return Response.json({ access_token: 'test', expires_in: 3600 });
      signals.push(init!.signal!);
      if (path === '/api/v2/beatmaps/70') {
        if (stalled) await new Promise(resolve => setTimeout(resolve, 7_000));
        return Response.json({ beatmapset_id: 7 });
      }
      return stalled ? bodyStalled(init!.signal!, aborted) : Response.json(metadata);
    });
    const result = lookupBeatmapset({ beatmapsetId: null, beatmapId: 70 }, fetcher, config).catch(error => error);
    await vi.advanceTimersByTimeAsync(9_999); expect(aborted).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({ status: 502 }); expect(aborted).toHaveBeenCalledOnce();
    expect(signals[0]).toBe(signals[1]); expect(signals[1].aborted).toBe(true); expect(vi.getTimerCount()).toBe(0);
    stalled = false;
    expect(await lookupBeatmapset({ beatmapsetId: null, beatmapId: 70 }, fetcher, config)).toMatchObject({ beatmapsetId: 7, difficulties: [{ id: 70 }] });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts a stalled HTML body and preserves fallback metadata on retry', async () => {
    let stalled = true; const aborted = vi.fn(); const signals: AbortSignal[] = [];
    const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
      signals.push(init!.signal!);
      return stalled ? bodyStalled(init!.signal!, aborted) : new Response('<meta property="og:title" content="Artist - Song · beatmap info"><meta property="og:image" content="https://assets.ppy.sh/card.jpg">');
    });
    const result = fetchBeatmapInfo(ids, fetcher, { configured: false }).catch(error => error);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toMatchObject({ status: 502 }); expect(aborted).toHaveBeenCalledOnce(); expect(signals[0].aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0); stalled = false;
    expect(await fetchBeatmapInfo(ids, fetcher, { configured: false })).toMatchObject({ beatmapsetId: 7, beatmapId: null, artist: 'Artist', title: 'Song', background: 'https://assets.ppy.sh/card.jpg' });
    expect(signals[1].aborted).toBe(false); expect(vi.getTimerCount()).toBe(0);
  });

  it('retains the headers timeout and uses a fresh request controller on retry', async () => {
    let stalled = true; const signals: AbortSignal[] = [];
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      if (pathOf(input) === '/oauth/token') return Response.json({ access_token: 'test', expires_in: 3600 });
      const signal = init!.signal!; signals.push(signal);
      if (stalled) return new Promise<Response>((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
      return Response.json(metadata);
    });
    const result = fetchOfficialBeatmapOwnership(ids, fetcher, config).catch(error => error);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toMatchObject({ status: 502 }); expect(signals[0].aborted).toBe(true); expect(vi.getTimerCount()).toBe(0);
    stalled = false;
    expect(await fetchOfficialBeatmapOwnership(ids, fetcher, config)).toEqual({ beatmapsetId: 7, uploaderOsuId: 101, beatmapIds: [70] });
    expect(signals[1]).not.toBe(signals[0]); expect(signals[1].aborted).toBe(false); expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['http', 'json'])('clears the metadata timer immediately after %s failure', async failure => {
    const signals: AbortSignal[] = [];
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      if (pathOf(input) === '/oauth/token') return Response.json({ access_token: 'test', expires_in: 3600 });
      signals.push(init!.signal!);
      return failure === 'http' ? new Response('unavailable', { status: 503 }) : new Response('{invalid');
    });
    await expect(fetchBeatmapInfo(ids, fetcher, config)).rejects.toBeInstanceOf(Error);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000); expect(signals[0].aborted).toBe(false);
  });
});
