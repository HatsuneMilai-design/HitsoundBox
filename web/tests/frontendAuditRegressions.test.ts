import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { parseUtcDate } from '@/lib/format';
import { invalidateAudioCache } from '@/lib/audioCache';
import { getPeaks, putPeaks } from '@/lib/audio/peaksCache';
import { entryDownloadUrl, entryUrl } from '@/lib/api';

describe('前端与 PWA 审计回归测试', () => {
  it('parseUtcDate 兼容 SQLite 空格时间、ISO Z 及显式时区偏移', () => {
    const expected = Date.UTC(2026, 10, 21, 4, 45, 28);
    expect(parseUtcDate('2026-11-21 04:45:28').getTime()).toBe(expected);
    expect(parseUtcDate('2026-11-21T04:45:28Z').getTime()).toBe(expected);
    expect(parseUtcDate('2026-11-21T12:45:28+08:00').getTime()).toBe(expected);
  });

  it('peaksCache 对私有库仅走内存并随 invalidateAudioCache 失效', async () => {
    const privateUrl = '/community/42/secret.wav';
    const otherUrl = '/community/99/other.wav';
    await putPeaks(privateUrl, { peaks: [[0.5, -0.5]], duration: 1.2, normGain: 0.8 });
    await putPeaks(otherUrl, { peaks: [[0.3, -0.3]], duration: 0.9, normGain: 0.9 });

    expect((await getPeaks(privateUrl))?.normGain).toBe(0.8);
    expect((await getPeaks(otherUrl))?.normGain).toBe(0.9);

    // 替换单库文件只清该库前缀
    invalidateAudioCache('/community/42/');
    expect(await getPeaks(privateUrl)).toBeUndefined();
    expect((await getPeaks(otherUrl))?.normGain).toBe(0.9);

    // 身份切换清空所有非静态库峰值
    invalidateAudioCache();
    expect(await getPeaks(otherUrl)).toBeUndefined();
  });

  it('官方覆盖文件 __extra__/ 经 entryUrl 与 entryDownloadUrl 正确走 /sounds-extra', () => {
    expect(entryUrl({ path: '__extra__/extras/hit.wav' })).toBe('/sounds-extra/extras/hit.wav');
    expect(entryDownloadUrl({ path: '__extra__/extras/hit.wav' })).toBe('/sounds-extra/extras/hit.wav');
  });

  it('Service Worker 导航返回非 HTML 时不污染根缓存 /，返回 HTML 时正常更新且纳入 waitUntil', async () => {
    const listeners = new Map<string, (event: unknown) => void>();
    const stored: string[] = [];
    const waited: Promise<unknown>[] = [];
    let next = new Response('');
    const cache = {
      put: async (key: Request | string) => {
        stored.push(typeof key === 'string' ? key : new URL(key.url).pathname);
      },
      addAll: async () => {},
    };
    runInNewContext(readFileSync('public/sw.js', 'utf8'), {
      URL,
      Response,
      fetch: async () => next,
      caches: { open: async () => cache, match: async () => undefined, keys: async () => [], delete: async () => true },
      self: {
        location: { origin: 'https://hitsoundbox.com' },
        addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
        skipWaiting: async () => {},
        clients: { claim: async () => {} },
      },
    });
    const navigate = async (pathname: string, response: Response) => {
      next = response;
      let responded: Promise<Response> | undefined;
      listeners.get('fetch')!({
        request: { method: 'GET', mode: 'navigate', url: `https://hitsoundbox.com${pathname}` },
        respondWith: (p: Promise<Response>) => { responded = p; },
        waitUntil: (w: Promise<unknown>) => { waited.push(w); },
      });
      await responded!;
      await Promise.all(waited.splice(0));
    };

    await navigate('/manifest.webmanifest', new Response('{}', { headers: { 'content-type': 'application/manifest+json' } }));
    expect(stored).toEqual([]);

    await navigate('/editor', new Response('<!doctype html>', { headers: { 'content-type': 'text/html; charset=utf-8' } }));
    expect(stored).toEqual(['/']);
  });
});
