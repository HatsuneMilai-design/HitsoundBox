import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it.each([false, true])('P2-11 cancels underlying catalogs only for last waiter (both=%s)', async both => {
  const signals: AbortSignal[] = [];
  const finish: (() => void)[] = [];
  vi.stubGlobal('fetch', (path: string, { signal }: RequestInit) => new Promise((resolve, reject) => {
    signals.push(signal!);
    signal!.addEventListener('abort', () => reject(signal!.reason));
    finish.push(() => resolve(new Response(readFileSync('public' + path, 'utf8'))));
  }));
  const { loadBuiltinDrumsLibrary } = await import('@/lib/builtinDrums');
  const a = new AbortController(), b = new AbortController();
  const first = loadBuiltinDrumsLibrary(a.signal).catch(e => e.name);
  const second = loadBuiltinDrumsLibrary(b.signal).catch(e => e.name);
  a.abort();
  expect(signals.map(s => s.aborted)).toEqual([false, false]);
  expect(await first).toBe('AbortError');
  if (both) b.abort();
  expect(signals.map(s => s.aborted)).toEqual([both, both]);
  finish.forEach(f => f());
  if (both) expect(await second).toBe('AbortError');
  else expect((await second).sounds).toHaveLength(3947);
});
