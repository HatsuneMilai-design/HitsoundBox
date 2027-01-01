import http from 'node:http';
import { Readable } from 'node:stream';
import { applyCorsHeaders, resolveCorsOrigin } from './auth';
import type { LiveServerConfig } from './config';

const ID_RE = /^\d{1,10}$/;
const MAX_ID = 2_147_483_647;
const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024;
const MAX_METADATA_BYTES = 1024 * 1024;
const MAX_CONCURRENT_DOWNLOADS = 32;
const MAX_REDIRECTS = 5;
const LOOKUP_TIMEOUT_MS = 8_000;
const FIRST_BYTE_TIMEOUT_MS = 3_500;
const RATE_WINDOW_MS = 60_000;
const DOWNLOAD_SET_LIMIT_PER_WINDOW = 20;
const DOWNLOAD_RAW_REQUEST_LIMIT_PER_WINDOW = 160;
const LOOKUP_LIMIT_PER_WINDOW = 60;
const MAX_TRACKED_IPS = 4_096;
const SAYO_CDN_HOST_RE = /^[a-z0-9-]+\.sayobot\.cn$/i;

interface RateBucket {
  windowStart: number;
  count: number;
}

interface MirrorUpstream {
  name: string;
  url: string;
}

export interface MirrorRelayOptions {
  fetchImpl?: typeof fetch;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(payload)),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function parsePositiveId(raw: string): number | null {
  if (!ID_RE.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 && n <= MAX_ID ? n : null;
}

function clientIpOf(req: http.IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string') {
      const first = xff.split(',')[0]?.trim();
      if (first) return first.slice(0, 64);
    }
  }
  return (req.socket?.remoteAddress ?? 'unknown').slice(0, 64);
}

function isAllowedUpstreamUrl(rawUrl: string): boolean {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (host === 'osu.direct' || host === 'storage.osu.direct') return !u.port;
  if (host === 'catboy.best' || host === 'api.nerinyan.moe' || host === 'api.sayobot.cn') return !u.port;
  if (host === 'txy1.sayobot.cn') return !u.port;
  if (SAYO_CDN_HOST_RE.test(host) && (u.port === '' || u.port === '25225')) return true;
  if (host === 'chimu.moe' || host === 'api.chimu.moe') return !u.port;
  if (host.endsWith('.r2.cloudflarestorage.com') || host.endsWith('.b-cdn.net') || host.endsWith('.catboy.best')) {
    return !u.port;
  }
  return false;
}

const ZIP_MAGIC = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);

function matchesZipMagicPrefix(buf: Uint8Array): boolean {
  const len = Math.min(4, buf.byteLength);
  if (len === 0) return false;
  for (let i = 0; i < len; i++) {
    if (buf[i] !== ZIP_MAGIC[i]) return false;
  }
  return true;
}

function parseRequestedRange(rangeHeader: string | undefined): { start: number; end: number | null } | null {
  if (!rangeHeader) return null;
  const m = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader.trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = m[2] ? Number(m[2]) : null;
  if (!Number.isSafeInteger(start) || start < 0) return null;
  if (end !== null && (!Number.isSafeInteger(end) || end < start)) return null;
  return { start, end };
}

function parseContentRangeHeader(raw: string | null): { start: number; end: number; total: number } | null {
  if (!raw) return null;
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(raw.trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  const total = Number(m[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(total)) return null;
  if (start < 0 || end < start || total <= end) return null;
  return { start, end, total };
}

async function readBoundedJson(
  res: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<unknown | null> {
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      if (signal.aborted) {
        await reader.cancel().catch(() => {});
        return null;
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const merged = Buffer.concat(chunks, total);
    return JSON.parse(merged.toString('utf8'));
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  }
}

async function fetchWithAllowedRedirects(
  fetchImpl: typeof fetch,
  startUrl: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Response | null> {
  let current = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isAllowedUpstreamUrl(current)) return null;
    const res = await fetchImpl(current, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal,
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!loc) return null;
      try {
        current = new URL(loc, current).href;
      } catch {
        return null;
      }
      continue;
    }
    return res;
  }
  return null;
}

async function readFirstBytes(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  minBytes: number,
  signal: AbortSignal,
): Promise<{ prefix: Uint8Array; done: boolean } | null> {
  const parts: Uint8Array[] = [];
  let total = 0;
  while (total < minBytes) {
    if (signal.aborted) {
      await reader.cancel().catch(() => {});
      return null;
    }
    const { done, value } = await reader.read();
    if (done) {
      return { prefix: total === 0 ? new Uint8Array(0) : Buffer.concat(parts, total), done: true };
    }
    if (!value || value.byteLength === 0) continue;
    parts.push(value);
    total += value.byteLength;
  }
  return { prefix: Buffer.concat(parts, total), done: false };
}

export function createMirrorRelay(config: LiveServerConfig, opts: MirrorRelayOptions = {}) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const downloadRawBuckets = new Map<string, RateBucket>();
  const downloadSetBuckets = new Map<string, RateBucket & { seenSetIds: Set<number> }>();
  const lookupBuckets = new Map<string, RateBucket>();
  let activeDownloads = 0;

  function windowBucket<T extends RateBucket>(map: Map<string, T>, key: string, now: number, create: () => T): T | null {
    const current = map.get(key);
    if (current && now - current.windowStart < RATE_WINDOW_MS) return current;
    if (!current && map.size >= MAX_TRACKED_IPS) {
      for (const [k, v] of map) {
        if (now - v.windowStart >= RATE_WINDOW_MS) map.delete(k);
      }
      if (map.size >= MAX_TRACKED_IPS) return null;
    }
    const bucket = create();
    map.set(key, bucket);
    return bucket;
  }

  function allowRate(map: Map<string, RateBucket>, key: string, max: number, now = Date.now()): boolean {
    const bucket = windowBucket(map, key, now, () => ({ windowStart: now, count: 0 }));
    if (!bucket || bucket.count >= max) return false;
    bucket.count++;
    return true;
  }

  function allowDownload(ip: string, setId: number, deduplicate: boolean): boolean {
    const now = Date.now();
    if (!allowRate(downloadRawBuckets, ip, DOWNLOAD_RAW_REQUEST_LIMIT_PER_WINDOW, now)) return false;
    const bucket = windowBucket(downloadSetBuckets, ip, now, () => ({
      windowStart: now, count: 0, seenSetIds: new Set<number>(),
    }));
    if (!bucket) return false;
    if (deduplicate && bucket.seenSetIds.has(setId)) return true;
    if (bucket.count >= DOWNLOAD_SET_LIMIT_PER_WINDOW) return false;
    bucket.count++;
    if (deduplicate) bucket.seenSetIds.add(setId);
    return true;
  }

  function authorize(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const originHeader = req.headers.origin;
    const corsOrigin = resolveCorsOrigin(originHeader, config);
    applyCorsHeaders(res, corsOrigin);
    if (req.method === 'OPTIONS') {
      if (originHeader && !corsOrigin) {
        res.writeHead(403);
        res.end();
        return false;
      }
      res.writeHead(204);
      res.end();
      return false;
    }
    if (originHeader) {
      if (!corsOrigin) {
        sendJson(res, 403, { error: 'Origin not allowed' });
        return false;
      }
      return true;
    }
    const clientTag = typeof req.headers['x-hsb-client'] === 'string' ? req.headers['x-hsb-client'].trim() : '';
    if (clientTag !== 'desktop') {
      sendJson(res, 403, { error: 'Forbidden' });
      return false;
    }
    return true;
  }

  async function handleLookup(req: http.IncomingMessage, res: http.ServerResponse, beatmapId: number): Promise<void> {
    const ip = clientIpOf(req, config.trustProxy);
    if (!allowRate(lookupBuckets, ip, LOOKUP_LIMIT_PER_WINDOW)) {
      sendJson(res, 429, { error: '请求过于频繁，请稍后重试' });
      return;
    }
    const upstreams: Array<{ name: string; url: string; parse: (data: unknown) => number | null }> = [
      {
        name: 'osu.direct',
        url: `https://osu.direct/api/v2/b/${beatmapId}`,
        parse: (data) => {
          if (!data || typeof data !== 'object') return null;
          const row = data as { id?: unknown; beatmapset_id?: unknown };
          const sid = typeof row.beatmapset_id === 'number' ? row.beatmapset_id : 0;
          if (!Number.isSafeInteger(sid) || sid <= 0 || sid > MAX_ID) return null;
          if (row.id !== undefined && row.id !== beatmapId) return null;
          return sid;
        },
      },
      {
        name: 'catboy.best',
        url: `https://catboy.best/api/v2/b/${beatmapId}`,
        parse: (data) => {
          if (!data || typeof data !== 'object') return null;
          const row = data as { id?: unknown; beatmapset_id?: unknown };
          const sid = typeof row.beatmapset_id === 'number' ? row.beatmapset_id : 0;
          if (!Number.isSafeInteger(sid) || sid <= 0 || sid > MAX_ID) return null;
          if (row.id !== undefined && row.id !== beatmapId) return null;
          return sid;
        },
      },
      {
        name: 'sayobot',
        url: `https://api.sayobot.cn/v2/beatmapinfo?K=${beatmapId}&T=1`,
        parse: (data) => {
          if (!data || typeof data !== 'object') return null;
          const info = data as { status?: unknown; data?: { sid?: unknown; bid_data?: unknown } };
          if (info.status !== 0 || typeof info.data?.sid !== 'number') return null;
          const sid = info.data.sid;
          const diffs = info.data.bid_data;
          if (!Number.isSafeInteger(sid) || sid <= 0 || sid > MAX_ID) return null;
          if (!Array.isArray(diffs) || diffs.length > 5_000) return null;
          const hasBid = diffs.some(
            (row: unknown) => row !== null && typeof row === 'object' && (row as { bid?: unknown }).bid === beatmapId,
          );
          return hasBid ? sid : null;
        },
      },
    ];

    let clientClosed = false;
    req.once('close', () => {
      clientClosed = true;
    });

    for (const upstream of upstreams) {
      if (clientClosed) return;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), LOOKUP_TIMEOUT_MS);
      const onClose = () => ctrl.abort();
      req.once('close', onClose);
      try {
        const upRes = await fetchWithAllowedRedirects(
          fetchImpl,
          upstream.url,
          { Accept: 'application/json', 'User-Agent': 'HitsoundBox-Relay/1.0' },
          ctrl.signal,
        );
        if (!upRes) continue;
        const json = await readBoundedJson(upRes, MAX_METADATA_BYTES, ctrl.signal);
        const sid = upstream.parse(json);
        if (sid !== null) {
          sendJson(res, 200, { beatmapsetId: sid, upstream: upstream.name });
          return;
        }
      } catch {
        continue;
      } finally {
        clearTimeout(timer);
        req.off('close', onClose);
      }
    }
    if (!clientClosed && !res.headersSent) {
      sendJson(res, 404, { error: '未能在可用镜像中找到该谱面' });
    }
  }

  async function handleArchive(req: http.IncomingMessage, res: http.ServerResponse, setId: number): Promise<void> {
    const ip = clientIpOf(req, config.trustProxy);
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range.trim() : undefined;
    const requestedRange = parseRequestedRange(rangeHeader);
    if (!allowDownload(ip, setId, req.method === 'HEAD' || requestedRange !== null)) {
      sendJson(res, 429, { error: '下载过于频繁，请稍后重试' });
      return;
    }
    if (activeDownloads >= MAX_CONCURRENT_DOWNLOADS) {
      sendJson(res, 429, { error: '中继并发已满，请稍后重试' });
      return;
    }
    activeDownloads++;
    const ifRangeHeader = typeof req.headers['if-range'] === 'string' ? req.headers['if-range'].trim() : undefined;
    const upstreams: MirrorUpstream[] = [
      { name: 'osu.direct', url: `https://osu.direct/api/d/${setId}?noVideo=1` },
      { name: 'catboy.best', url: `https://catboy.best/d/${setId}n` },
      { name: 'nerinyan', url: `https://api.nerinyan.moe/d/${setId}?nv=1` },
      { name: 'sayobot', url: `https://txy1.sayobot.cn/beatmaps/download/novideo/${setId}` },
    ];

    let clientClosed = false;
    const onClientClose = () => {
      clientClosed = true;
    };
    req.once('close', onClientClose);

    try {
      for (const upstream of upstreams) {
        if (clientClosed) return;
        const ctrl = new AbortController();
        let timer: NodeJS.Timeout | null = setTimeout(() => ctrl.abort(), FIRST_BYTE_TIMEOUT_MS);
        const abortOnClose = () => ctrl.abort();
        req.once('close', abortOnClose);
        let committed = false;
        try {
          const headers: Record<string, string> = {
            'User-Agent': 'HitsoundBox-Relay/1.0',
            'Accept-Encoding': 'identity',
          };
          if (rangeHeader) {
            headers.Range = rangeHeader;
            if (ifRangeHeader) headers['If-Range'] = ifRangeHeader;
          }
          const upRes = await fetchWithAllowedRedirects(fetchImpl, upstream.url, headers, ctrl.signal);
          if (!upRes) continue;
          if (!(upRes.status === 200 || upRes.status === 206)) {
            await upRes.body?.cancel().catch(() => {});
            continue;
          }
          const declaredLen = Number(upRes.headers.get('content-length'));
          if (Number.isFinite(declaredLen) && declaredLen > MAX_ARCHIVE_BYTES) {
            await upRes.body?.cancel().catch(() => {});
            continue;
          }
          const contentRange = upRes.status === 206 ? parseContentRangeHeader(upRes.headers.get('content-range')) : null;
          if (upRes.status === 206) {
            if (!contentRange || contentRange.total > MAX_ARCHIVE_BYTES) {
              await upRes.body?.cancel().catch(() => {});
              continue;
            }
            if (requestedRange && (contentRange.start !== requestedRange.start ||
              (requestedRange.end !== null && contentRange.end !== Math.min(requestedRange.end, contentRange.total - 1)))) {
              await upRes.body?.cancel().catch(() => {});
              continue;
            }
          }

          if (req.method === 'HEAD') {
            clearTimeout(timer);
            timer = null;
            await upRes.body?.cancel().catch(() => {});
            const outHeaders: Record<string, string> = {
              'Content-Type': 'application/x-osu-beatmap-archive',
              'Content-Disposition': `attachment; filename="${setId}.osz"`,
              'X-Content-Type-Options': 'nosniff',
              'X-Mirror-Upstream': upstream.name,
              'Cache-Control': 'no-store',
            };
            const cl = upRes.headers.get('content-length');
            const cr = upRes.headers.get('content-range');
            const ar = upRes.headers.get('accept-ranges');
            const etag = upRes.headers.get('etag');
            if (cl) outHeaders['Content-Length'] = cl;
            if (cr) outHeaders['Content-Range'] = cr;
            if (ar) outHeaders['Accept-Ranges'] = ar;
            if (etag) outHeaders.ETag = etag;
            res.writeHead(upRes.status, outHeaders);
            res.end();
            committed = true;
            return;
          }

          if (!upRes.body) continue;
          const reader = upRes.body.getReader();
          let firstPrefix: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
          let firstDone = false;
          const actualStartsAtZero = upRes.status === 200 || contentRange?.start === 0;
          if (actualStartsAtZero) {
            const expectedMin = upRes.status === 206 && contentRange
              ? Math.min(4, contentRange.end - contentRange.start + 1)
              : 4;
            const first = await readFirstBytes(reader, expectedMin, ctrl.signal);
            if (!first || first.prefix.byteLength < expectedMin || !matchesZipMagicPrefix(first.prefix)) {
              await reader.cancel().catch(() => {});
              continue;
            }
            firstPrefix = first.prefix;
            firstDone = first.done;
          }

          clearTimeout(timer);
          timer = null;
          if (clientClosed) {
            await reader.cancel().catch(() => {});
            return;
          }

          const outHeaders: Record<string, string> = {
            'Content-Type': 'application/x-osu-beatmap-archive',
            'Content-Disposition': `attachment; filename="${setId}.osz"`,
            'X-Content-Type-Options': 'nosniff',
            'X-Mirror-Upstream': upstream.name,
            'Cache-Control': 'no-store',
          };
          const cl = upRes.headers.get('content-length');
          const cr = upRes.headers.get('content-range');
          const ar = upRes.headers.get('accept-ranges');
          const etag = upRes.headers.get('etag');
          if (cl) outHeaders['Content-Length'] = cl;
          if (cr) outHeaders['Content-Range'] = cr;
          if (ar) outHeaders['Accept-Ranges'] = ar;
          if (etag) outHeaders.ETag = etag;
          res.writeHead(upRes.status, outHeaders);
          committed = true;

          let streamed = 0;
          const nodeStream = Readable.from(
            (async function* () {
              try {
                if (firstPrefix.byteLength > 0) {
                  streamed += firstPrefix.byteLength;
                  if (streamed > MAX_ARCHIVE_BYTES) throw new Error('archive limit exceeded');
                  yield firstPrefix;
                }
                if (firstDone) return;
                for (;;) {
                  if (ctrl.signal.aborted) break;
                  const { done, value } = await reader.read();
                  if (done) break;
                  if (!value || value.byteLength === 0) continue;
                  streamed += value.byteLength;
                  if (streamed > MAX_ARCHIVE_BYTES) throw new Error('archive limit exceeded');
                  yield value;
                }
              } finally {
                await reader.cancel().catch(() => {});
              }
            })(),
          );
          await new Promise<void>((resolve) => {
            nodeStream.once('error', () => {
              res.destroy();
              resolve();
            });
            res.once('error', () => {
              nodeStream.destroy();
              resolve();
            });
            res.once('close', () => {
              nodeStream.destroy();
              resolve();
            });
            res.once('finish', resolve);
            nodeStream.pipe(res);
          });
          return;
        } catch {
          if (committed) {
            if (!res.writableEnded) res.destroy();
            return;
          }
          continue;
        } finally {
          if (timer) clearTimeout(timer);
          req.off('close', abortOnClose);
        }
      }
      if (!clientClosed && !res.headersSent) {
        sendJson(res, 502, { error: '所有谱面下载镜像均暂不可用，请重试' });
      }
    } finally {
      req.off('close', onClientClose);
      activeDownloads = Math.max(0, activeDownloads - 1);
    }
  }

  return {
    async handleRequest(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
      if (!authorize(req, res)) return;

      const lookupMatch = /^\/api\/mirror\/beatmaps\/([^/]+)$/.exec(url.pathname);
      if (lookupMatch) {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        const beatmapId = parsePositiveId(lookupMatch[1]);
        if (beatmapId === null) {
          sendJson(res, 400, { error: '无效的谱面 ID' });
          return;
        }
        await handleLookup(req, res, beatmapId);
        return;
      }

      const setMatch = /^\/api\/mirror\/beatmapsets\/([^/]+)$/.exec(url.pathname);
      if (setMatch) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        const setId = parsePositiveId(setMatch[1]);
        if (setId === null) {
          sendJson(res, 400, { error: '无效的谱面集 ID' });
          return;
        }
        await handleArchive(req, res, setId);
        return;
      }

      sendJson(res, 404, { error: 'not found' });
    },
  };
}
