import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { PRODUCTION_PUBLIC_FILES } from '../scripts/productionArtifacts.mjs';

type FetchEvent = { request: Request; respondWith: (response: Promise<Response>) => void };

function loadServiceWorker(origin: string) {
  const listeners = new Map<string, (event: FetchEvent) => void>();
  const stored: string[] = [];
  let next = new Response('');
  const cache = {
    put: async (request: Request) => { stored.push(new URL(request.url).pathname); },
    addAll: async () => {},
  };
  runInNewContext(readFileSync('public/sw.js', 'utf8'), {
    URL,
    Response,
    fetch: async () => next,
    caches: { open: async () => cache, match: async () => undefined, keys: async () => [], delete: async () => true },
    self: {
      location: { origin },
      addEventListener: (type: string, listener: (event: FetchEvent) => void) => listeners.set(type, listener),
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    },
  });
  const request = async (pathname: string, response: Response) => {
    next = response;
    let responded: Promise<Response> | undefined;
    listeners.get('fetch')!({ request: new Request(origin + pathname), respondWith: (promise) => { responded = promise; } });
    const result = await responded!;
    await new Promise((resolve) => setTimeout(resolve, 0));
    return result;
  };
  return { request, stored };
}

describe('PWA 壳与离线边界', () => {
  it('manifest 是独立可安装应用，图标与主题色齐全', () => {
    const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8'));
    expect(manifest).toMatchObject({
      name: 'HitsoundBox',
      short_name: 'HitsoundBox',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: '#0b0b11',
      theme_color: '#0b0b11',
    });
    expect(manifest.icons).toEqual(expect.arrayContaining([
      expect.objectContaining({ src: '/icons/pwa-192.png', sizes: '192x192', type: 'image/png' }),
      expect.objectContaining({ src: '/icons/pwa-512.png', sizes: '512x512', type: 'image/png' }),
    ]));
    expect(readFileSync('index.html', 'utf8')).toContain('rel="manifest"');
  });

  it('service worker 只缓存静态壳，不碰 API、音频和跨域资源', () => {
    const sw = readFileSync('public/sw.js', 'utf8');
    expect(sw).toContain("const VERSION = 'osl-pwa-v72'");
    for (const prefix of ['/api/', '/community/', '/sounds/', '/samples/']) expect(sw).toContain(prefix);
    expect(sw).toContain("request.mode === 'navigate'");
    expect(sw).toContain("url.origin !== self.location.origin");
    expect(sw).toContain("caches.match('/')");
  });

  it('已下线分包被兜底成 index.html 时不写进缓存，正常静态资源照常缓存', async () => {
    const sw = loadServiceWorker('https://hitsoundbox.com');
    const fallback = await sw.request('/assets/EditorView-CAkOsrWy.js', new Response('<!doctype html>', { headers: { 'content-type': 'text/html; charset=utf-8' } }));
    expect(fallback.headers.get('content-type')).toContain('text/html');
    expect(sw.stored).toEqual([]);
    await sw.request('/assets/EditorView-Next0000.js', new Response('export {};', { headers: { 'content-type': 'text/javascript' } }));
    await sw.request('/assets/missing.css', new Response('', { status: 404, headers: { 'content-type': 'text/css' } }));
    expect(sw.stored).toEqual(['/assets/EditorView-Next0000.js']);
  });

  it('非哈希静态资源走 stale-while-revalidate，命中缓存时仍后台更新且不忽略查询参数', async () => {
    const listeners = new Map<string, (event: FetchEvent & { waitUntil?: (p: Promise<unknown>) => void }) => void>();
    const stored: string[] = [];
    const matchedOptions: Array<unknown> = [];
    const bg: Promise<unknown>[] = [];
    const cachedMap = new Map<string, Response>([
      ['https://hitsoundbox.com/favicon.svg', new Response('<svg>old</svg>', { headers: { 'content-type': 'image/svg+xml' } })],
    ]);
    const cache = {
      put: async (request: Request) => { stored.push(request.url); },
      addAll: async () => {},
    };
    runInNewContext(readFileSync('public/sw.js', 'utf8'), {
      URL,
      Response,
      fetch: async () => new Response('<svg>new</svg>', { headers: { 'content-type': 'image/svg+xml' } }),
      caches: {
        open: async () => cache,
        match: async (req: Request, opts?: unknown) => {
          matchedOptions.push(opts);
          return cachedMap.get(req.url);
        },
        keys: async () => [],
        delete: async () => true,
      },
      self: {
        location: { origin: 'https://hitsoundbox.com' },
        addEventListener: (type: string, listener: (event: FetchEvent & { waitUntil?: (p: Promise<unknown>) => void }) => void) => listeners.set(type, listener),
        skipWaiting: async () => {},
        clients: { claim: async () => {} },
      },
    });
    let responded: Promise<Response> | undefined;
    listeners.get('fetch')!({
      request: new Request('https://hitsoundbox.com/favicon.svg'),
      respondWith: (p) => { responded = p; },
      waitUntil: (p) => { bg.push(p); },
    });
    const res = await responded!;
    expect(await res.text()).toBe('<svg>old</svg>');
    await Promise.all(bg);
    expect(matchedOptions[0]).toBeUndefined();
    expect(stored).toContain('https://hitsoundbox.com/favicon.svg');
  });

  it('新版本激活后清除v25..v71旧缓存并接管页面，保留当前缓存', async () => {
    const listeners = new Map<string, (event: { waitUntil: (work: Promise<unknown>) => void }) => void>();
    const oldCaches = Array.from({ length: 71 - 25 + 1 }, (_, i) => `osl-pwa-v${25 + i}`);
    const deleted: string[] = [];
    let claimed = false;
    runInNewContext(readFileSync('public/sw.js', 'utf8'), {
      caches: {
        keys: async () => [...oldCaches, 'osl-pwa-v72', 'hsb-midi-timbres-v1', 'hsb-midi-timbres-v2'],
        delete: async (key: string) => { deleted.push(key); return true; },
      },
      self: {
        addEventListener: (name: string, listener: (event: { waitUntil: (work: Promise<unknown>) => void }) => void) => listeners.set(name, listener),
        clients: { claim: async () => { claimed = true; } },
      },
    });
    let completion: Promise<unknown> | undefined;
    listeners.get('activate')!({ waitUntil: work => { completion = work; } });
    await completion;
    expect(deleted).toEqual(oldCaches);
    expect(deleted).not.toContain('hsb-midi-timbres-v1');
    expect(claimed).toBe(true);
  });

  it('只在生产构建注册 service worker，开发环境不干扰 HMR', () => {
    const main = readFileSync('src/main.tsx', 'utf8');
    expect(main).toContain('import.meta.env.PROD');
    expect(main).toContain("navigator.serviceWorker.register('/sw.js')");
    expect(PRODUCTION_PUBLIC_FILES).toEqual(expect.arrayContaining(['manifest.webmanifest', 'sw.js']));
  });
});
