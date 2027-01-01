import { createHash } from 'node:crypto';
import { createServer, type RequestListener } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { zipSync } from 'fflate';
import { downloadBeatmapArchive, parseBeatmapDownloadLink } from '@/lib/beatmapDownload';

const bytes = Buffer.from(zipSync({ 'map.osu': new Uint8Array(850_000).fill(65) }, { level: 0 }));
const target = parseBeatmapDownloadLink('https://osu.ppy.sh/beatmapsets/39804');
const storage = 'https://storage.osu.direct/osudirect/osz/39804%20Artist%20-%20Title.osz?X-Amz-Signature=test';
const sayo = 'https://cmcc.sayobot.cn:25225/beatmaps/3/9804/novideo';
const shutdown: Array<() => Promise<void>> = [];
afterEach(async () => { await Promise.all(shutdown.splice(0).map((close) => close())); });

// Route only the test's public mirror names to loopback. HTTP redirects, body reads,
// socket errors and AbortSignal propagation still go through the actual fetch transport.
async function fixture(handler: RequestListener): Promise<typeof fetch> {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing loopback port');
  const origin = 'http://127.0.0.1:' + address.port;
  shutdown.push(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  return async (input, init) => {
    const url = new URL(String(input));
    const path = url.host === 'osu.direct' ? '/entry' : url.host === 'storage.osu.direct' ? '/storage' :
      url.host === 'live.hitsoundbox.com' ? '/relay' : url.host === 'txy1.sayobot.cn' ? '/sayo' : '/other';
    const response = await fetch(origin + path, init);
    const finalPath = new URL(response.url).pathname;
    Object.defineProperty(response, 'url', { value: finalPath === '/sayo' ? sayo : finalPath === '/storage' ? storage : String(input) });
    return response;
  };
}

it.each(['resume', '412', '416'] as const)('recovers a redirected HTTP range after a partial socket reset (%s)', async (mode) => {
  const ranges: number[] = [];
  let redirects = 0, fullGets = 0;
  const fetcher = await fixture((req, res) => {
    if (req.url === '/entry') {
      redirects++;
      res.writeHead(307, { Location: '/storage' }).end();
      return;
    }
    if (req.url !== '/storage') { res.writeHead(404).end(); return; }
    const tag = '"map-v1"';
    if (!req.headers.range) {
      fullGets++;
      res.writeHead(200, { 'Content-Length': bytes.length }).end(bytes);
      return;
    }
    const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range)!;
    const start = Number(match[1]), end = Number(match[2]);
    ranges.push(start);
    if (start > 0 && req.headers['if-range'] !== tag) { res.writeHead(400).end(); return; }
    if (ranges.length >= 3 && mode !== 'resume') { res.writeHead(Number(mode)).end(); return; }
    res.writeHead(206, { ETag: tag, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${bytes.length}` });
    if (ranges.length === 2) {
      res.write(bytes.subarray(start, start + 16384));
      setTimeout(() => res.destroy(), 30);
    } else res.end(bytes.subarray(start, end + 1));
  });
  const result = await downloadBeatmapArchive(target, { fetcher, sourcePref: 'osu_direct_first' });
  expect(result.source).toBe('osu_direct');
  expect(ranges).toEqual([0, 262144, 278528]);
  expect(fullGets).toBe(mode === 'resume' ? 0 : 1);
  expect(redirects).toBe(1 + fullGets);
  expect(createHash('sha256').update(new Uint8Array(await result.blob.arrayBuffer())).digest('hex'))
    .toBe(createHash('sha256').update(bytes).digest('hex'));
});

it.each(['cancel', 'idle-timeout'] as const)('releases a stalled HTTP response socket on %s', async (mode) => {
  const abort = new AbortController();
  const closed = vi.fn();
  let fallback = 0;
  const fetcher = await fixture((req, res) => {
    if (req.url === '/sayo') { fallback++; res.end(bytes); return; }
    res.writeHead(200, { 'Content-Length': bytes.length });
    res.on('close', closed);
    res.write(bytes.subarray(0, 4096));
  });
  const result = downloadBeatmapArchive(target, {
    fetcher, sourcePref: 'osu_direct_first', signal: abort.signal, firstByteTimeoutMs: mode === 'cancel' ? 3000 : 250,
    onProgress: ({ loaded }) => { if (mode === 'cancel' && loaded > 0) abort.abort(); },
  });
  if (mode === 'cancel') await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  else expect((await result).source).toBe('sayobot');
  await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(mode === 'cancel' ? 1 : 2));
  expect(fallback).toBe(mode === 'cancel' ? 0 : 1);
});

it('cancelling a parallel transfer closes all four live range responses', async () => {
  const large = Buffer.from(zipSync({ 'map.osu': new Uint8Array(3_500_000) }, { level: 0 }));
  const controller = new AbortController();
  let active = 0, peak = 0, started = 0;
  const fetcher = await fixture((req, res) => {
    if (req.url === '/entry') { res.writeHead(302, { Location: '/storage' }).end(); return; }
    const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range!)!;
    const start = Number(a), end = Number(b);
    res.writeHead(206, { ETag: '"same"', 'Content-Length': end - start + 1, 'Content-Range': `bytes ${a}-${b}/${large.length}` });
    if (start === 0) { res.end(large.subarray(0, end + 1)); return; }
    started++;
    peak = Math.max(peak, ++active);
    res.on('close', () => { active--; });
    res.write(large.subarray(start, start + 4096));
  });
  const outcome = downloadBeatmapArchive(target, { fetcher, sourcePref: 'osu_direct_first', signal: controller.signal })
    .then(() => null, (error: unknown) => error);
  try {
    await vi.waitFor(() => expect(active).toBe(4));
  } finally {
    controller.abort();
  }
  expect(await outcome).toMatchObject({ name: 'AbortError' });
  await vi.waitFor(() => expect(active).toBe(0));
  expect([started, peak]).toEqual([4, 4]);
});
