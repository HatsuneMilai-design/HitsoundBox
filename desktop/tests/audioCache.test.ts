import { afterEach, expect, it, vi } from 'vitest';
import { getAudioBlob } from '@/lib/audioCache';

afterEach(() => vi.unstubAllGlobals());

it('fetches the original same-origin blob URL without opening persistent storage', async () => {
  const location = new URL('https://example.test/editor');
  const url = 'blob:https://example.test/sample-id';
  const open = vi.fn();
  const fetch = vi.fn(async () => new Response('sample'));
  vi.stubGlobal('window', { location });
  vi.stubGlobal('indexedDB', { open });
  vi.stubGlobal('fetch', fetch);
  expect(await (await getAudioBlob(url)).text()).toBe('sample');
  expect(fetch).toHaveBeenCalledWith(url, expect.anything());
  expect(open).not.toHaveBeenCalled();
});
