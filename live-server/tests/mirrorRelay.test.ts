import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLiveServer, type LiveServerInstance } from '../src/server';

const VALID_ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]);
const HTML_ERROR = new TextEncoder().encode('<html><body>rate limited</body></html>');

describe('tokyo multi-mirror beatmap relay', () => {
  let tmpDir = '';
  let server: LiveServerInstance;
  let baseUrl = '';
  let mockFetchImpl: typeof fetch;

  beforeEach(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'hsb-mirror-relay-'));
    mockFetchImpl = async () => new Response('not mocked', { status: 500 });
    server = createLiveServer(
      {
        port: 0,
        host: '127.0.0.1',
        secret: 'mirror-test-secret',
        corsOrigins: ['https://hitsoundbox.com'],
        allowLoopbackCors: false,
        blobDir: tmpDir,
        maxTotalBlobBytes: 1024 * 1024,
        roomSweepIntervalMs: 60_000,
        trustProxy: true,
      },
      { mirrorFetch: (input, init) => mockFetchImpl(input, init) },
    );
    const addr = await server.start();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    await server.stop();
    await fsp.rm(tmpDir, { recursive: true, force: true });
  });

  it('rejects requests without allowed Origin or desktop header', async () => {
    const anon = await fetch(`${baseUrl}/api/mirror/beatmapsets/39804`);
    expect(anon.status).toBe(403);

    const badOrigin = await fetch(`${baseUrl}/api/mirror/beatmapsets/39804`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('falls back across mirrors when first returns HTML instead of ZIP magic', async () => {
    const seenUrls: string[] = [];
    mockFetchImpl = async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.startsWith('https://osu.direct/')) {
        return new Response(HTML_ERROR, {
          status: 200,
          headers: { 'Content-Type': 'text/html', 'Content-Length': String(HTML_ERROR.byteLength) },
        });
      }
      if (url.startsWith('https://catboy.best/')) {
        return new Response(VALID_ZIP, {
          status: 200,
          headers: { 'Content-Length': String(VALID_ZIP.byteLength), 'Accept-Ranges': 'bytes' },
        });
      }
      return new Response(null, { status: 404 });
    };

    const res = await fetch(`${baseUrl}/api/mirror/beatmapsets/39804`, {
      headers: { Origin: 'https://hitsoundbox.com' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://hitsoundbox.com');
    expect(res.headers.get('x-mirror-upstream')).toBe('catboy.best');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(VALID_ZIP);
    expect(seenUrls).toEqual([
      'https://osu.direct/api/d/39804?noVideo=1',
      'https://catboy.best/d/39804n',
    ]);
  });

  it('resolves beatmap id with fallback across lookup mirrors for desktop client', async () => {
    mockFetchImpl = async (input) => {
      const url = String(input);
      if (url.startsWith('https://osu.direct/')) return new Response(null, { status: 503 });
      if (url.startsWith('https://catboy.best/')) {
        return new Response(JSON.stringify({ id: 126645, beatmapset_id: 39804 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(null, { status: 404 });
    };

    const res = await fetch(`${baseUrl}/api/mirror/beatmaps/126645`, {
      headers: { 'X-HSB-Client': 'desktop' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ beatmapsetId: 39804, upstream: 'catboy.best' });
  });

  it('rejects oversized archive responses and non-allowlisted redirects', async () => {
    mockFetchImpl = async (input) => {
      const url = String(input);
      if (url.startsWith('https://osu.direct/')) {
        return new Response(null, { status: 302, headers: { Location: 'https://127.0.0.1/secret' } });
      }
      if (url.startsWith('https://catboy.best/')) {
        return new Response(new Uint8Array(4), {
          status: 200,
          headers: { 'Content-Length': String(129 * 1024 * 1024) },
        });
      }
      return new Response(null, { status: 503 });
    };

    const res = await fetch(`${baseUrl}/api/mirror/beatmapsets/39804`, {
      headers: { 'X-HSB-Client': 'desktop' },
    });
    expect(res.status).toBe(502);
  });

  describe('segmented archive limits', () => {
    beforeEach(() => {
      mockFetchImpl = async (_, init) => {
        const range = new Headers(init?.headers).get('Range');
        const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '');
        if (!match) return new Response(VALID_ZIP);
        const start = Number(match[1]), end = Number(match[2]);
        return new Response(VALID_ZIP.slice(start, end + 1), {
          status: 206,
          headers: { 'Content-Range': `bytes ${start}-${end}/10`, 'Content-Length': String(end - start + 1) },
        });
      };
    });

    async function download(id: number, range = 'bytes=0-0', method = 'GET') {
      const res = await fetch(`${baseUrl}/api/mirror/beatmapsets/${id}`, {
        method,
        headers: { 'X-HSB-Client': 'desktop', 'X-Forwarded-For': '203.0.113.11', Range: range },
      });
      await res.arrayBuffer();
      return res.status;
    }

    it('allows eight parts for each of five sets from one IP', async () => {
      for (let id = 1; id <= 5; id++) {
        for (let part = 0; part < 8; part++) {
          expect(await download(id, `bytes=${part}-${part === 7 ? 9 : part}`)).toBe(206);
        }
      }
    });

    it('allows retries for seen sets at capacity but rejects the 21st distinct set', async () => {
      for (let id = 1; id <= 20; id++) expect(await download(id)).toBe(206);
      expect(await download(1)).toBe(206);
      expect(await download(21)).toBe(429);
    });

    it('limits even a single set to 160 raw Range requests', async () => {
      for (let i = 0; i < 160; i++) expect(await download(1)).toBe(206);
      expect(await download(1)).toBe(429);
    });

    it('shares HEAD and Range credit and charges malformed GET ranges each time', async () => {
      expect(await download(1, 'bytes=0-0', 'HEAD')).toBe(206);
      expect(await download(1)).toBe(206);
      for (let i = 0; i < 19; i++) expect(await download(1, 'bytes=invalid')).toBe(200);
      expect(await download(1, 'bytes=invalid')).toBe(429);
    });
  });

  it('enforces per-IP download rate limit', async () => {
    mockFetchImpl = async () =>
      new Response(VALID_ZIP, { status: 200, headers: { 'Content-Length': String(VALID_ZIP.byteLength) } });

    for (let i = 0; i < 20; i++) {
      const ok = await fetch(`${baseUrl}/api/mirror/beatmapsets/39804`, {
        headers: { 'X-HSB-Client': 'desktop', 'X-Forwarded-For': '203.0.113.10' },
      });
      expect(ok.status).toBe(200);
      await ok.arrayBuffer();
    }
    const limited = await fetch(`${baseUrl}/api/mirror/beatmapsets/39804`, {
      headers: { 'X-HSB-Client': 'desktop', 'X-Forwarded-For': '203.0.113.10' },
    });
    expect(limited.status).toBe(429);
  });

  it('rejects invalid numeric IDs cleanly', async () => {
    const res = await fetch(`${baseUrl}/api/mirror/beatmapsets/not-a-number`, {
      headers: { 'X-HSB-Client': 'desktop' },
    });
    expect(res.status).toBe(400);
  });

  it('exposes ETag and allows If-Range for CORS segmented downloads and sends Accept-Encoding identity', async () => {
    let seenHeaders: Record<string, string> = {};
    mockFetchImpl = async (_input, init) => {
      seenHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(VALID_ZIP.slice(0, 1), {
        status: 206,
        headers: {
          ETag: '"v1"',
          'Content-Range': 'bytes 0-0/10',
          'Content-Length': '1',
        },
      });
    };
    const res = await fetch(`${baseUrl}/api/mirror/beatmapsets/39804`, {
      headers: {
        Origin: 'https://hitsoundbox.com',
        Range: 'bytes=0-0',
        'If-Range': '"v1"',
      },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get('etag')).toBe('"v1"');
    expect(res.headers.get('access-control-expose-headers')).toContain('ETag');
    expect(res.headers.get('access-control-allow-headers')).toContain('If-Range');
    expect(seenHeaders['Accept-Encoding']).toBe('identity');
    expect(seenHeaders['If-Range']).toBe('"v1"');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(VALID_ZIP.slice(0, 1));
  });

  it('rejects upstream 200 HTML even when Range start > 0, mismatched 206 range, and oversized 206 total', async () => {
    mockFetchImpl = async (input) => {
      const url = String(input);
      if (url.startsWith('https://osu.direct/')) {
        return new Response(HTML_ERROR, { status: 200, headers: { 'Content-Type': 'text/html' } });
      }
      if (url.startsWith('https://catboy.best/')) {
        return new Response(VALID_ZIP.slice(0, 4), {
          status: 206,
          headers: { 'Content-Range': 'bytes 0-3/100', 'Content-Length': '4' },
        });
      }
      if (url.startsWith('https://api.nerinyan.moe/')) {
        return new Response(VALID_ZIP.slice(0, 4), {
          status: 206,
          headers: { 'Content-Range': 'bytes 4-7/200000000', 'Content-Length': '4' },
        });
      }
      return new Response(VALID_ZIP.slice(4, 8), {
        status: 206,
        headers: { 'Content-Range': 'bytes 4-7/10', 'Content-Length': '4' },
      });
    };
    const res = await fetch(`${baseUrl}/api/mirror/beatmapsets/39804`, {
      headers: { 'X-HSB-Client': 'desktop', Range: 'bytes=4-7' },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get('x-mirror-upstream')).toBe('sayobot');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(VALID_ZIP.slice(4, 8));
  });

  it('preserves 206 status and Content-Range for HEAD requests', async () => {
    mockFetchImpl = async () =>
      new Response(null, {
        status: 206,
        headers: { 'Content-Range': 'bytes 0-3/1000', 'Content-Length': '4', ETag: '"h1"' },
      });
    const res = await fetch(`${baseUrl}/api/mirror/beatmapsets/39804`, {
      method: 'HEAD',
      headers: { 'X-HSB-Client': 'desktop', Range: 'bytes=0-3' },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 0-3/1000');
    expect(res.headers.get('content-length')).toBe('4');
  });
});
