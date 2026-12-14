import { it, expect, vi } from 'vitest';
import { fetchLatestDesktopRelease } from '../src/lib/desktopRelease';

it('retries after a transient HTTP error and caches the recovered version', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, {status:503}))
    .mockResolvedValueOnce(Response.json({version:'2.0', downloadUrl:'/setup.exe'}));
  vi.stubGlobal('fetch', fetch);
  try {
    expect(await fetchLatestDesktopRelease()).toBeNull();
    expect((await fetchLatestDesktopRelease())?.version).toBe('2.0');
    expect((await fetchLatestDesktopRelease())?.version).toBe('2.0');
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally { vi.unstubAllGlobals(); }
});

it('releases all joined callers after a stalled metadata body and lets the next visit retry', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn().mockImplementationOnce(async (_url, init: RequestInit) => ({
    ok: true,
    json: () => new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted')), {once:true})),
  })).mockResolvedValueOnce(Response.json({version:'3.0', downloadUrl:'/ok'}));
  vi.stubGlobal('fetch', fetch);
  try {
    const calls = [fetchLatestDesktopRelease(true), fetchLatestDesktopRelease(true)];
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(Promise.all(calls)).resolves.toEqual([null, null]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await fetchLatestDesktopRelease(true))?.version).toBe('3.0');
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});
