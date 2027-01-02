import { afterEach, describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import {
  BEATMAP_DOWNLOAD_MAX_BYTES,
  BEATMAP_DOWNLOAD_TIMEOUT_MS,
  BEATMAP_FIRST_BYTE_TIMEOUT_MS,
  BEATMAP_METADATA_MAX_BYTES,
  BEATMAP_METADATA_TIMEOUT_MS,
  beatmapDownloadSourceLabel,
  beatmapDownloadUrl,
  buildWebSourcePlan,
  cloudRelayDownloadUrl,
  downloadBeatmapArchive,
  hasNativeBeatmapSourcePrefController,
  osuDirectDownloadUrl,
  parseBeatmapDownloadLink,
  readNativeBeatmapSourcePref,
  readWebBeatmapSourcePref,
  registerNativeBeatmapDownloader,
  registerNativeBeatmapSourcePrefController,
  sayobotDownloadUrl,
  subscribeNativeBeatmapSourcePref,
  subscribeWebBeatmapSourcePref,
  writeNativeBeatmapSourcePref,
  writeWebBeatmapSourcePref,
} from '@/lib/beatmapDownload';

const archive = zipSync({ 'map.osu': strToU8('osu file format v14\n[General]\nMode:0') });
const largeArchive = zipSync({ 'map.osu': new Uint8Array(1_600_000).fill(65) }, { level: 0 });
const target = () => parseBeatmapDownloadLink('https://osu.ppy.sh/beatmapsets/39804#osu/126645');
const osuDirectUrl = osuDirectDownloadUrl(39804);
const osuDirectStorageUrl = 'https://storage.osu.direct/osudirect/osz/39804%20Artist%20-%20Title.osz?X-Amz-Signature=sig1';
const osuDirectStorageUrl2 = 'https://storage.osu.direct/osudirect/osz/39804%20Artist%20-%20Title.osz?X-Amz-Signature=sig2';
const osuDirectNoVideoUrl = 'https://storage.osu.direct/osudirect/oszn/39804%20Artist%20-%20Title%20%5Bno%20video%5D.osz?X-Amz-Signature=sig3';
const osuDirectMetaUrl = 'https://osu.direct/api/v2/b/126645';
const sayoUrl = sayobotDownloadUrl(39804);
const cloudRelayUrl = cloudRelayDownloadUrl(39804);
const cloudRelayMetaUrl = 'https://live.hitsoundbox.com/api/mirror/beatmaps/126645';
const sayoCdnUrl = 'https://cmcc.sayobot.cn:25225/beatmaps/3/9804/novideo';
const sayoMetaUrl = 'https://api.sayobot.cn/v2/beatmapinfo?K=126645&T=1';

function trustedFinalUrlFor(requestUrl: string): string {
  if (requestUrl === sayoUrl) return sayoCdnUrl;
  if (requestUrl === osuDirectUrl) return osuDirectStorageUrl;
  return requestUrl;
}

function metaRes(url: string, data: unknown) {
  const res = new Response(JSON.stringify(data));
  Object.defineProperty(res, 'url', { value: url, configurable: true });
  return res;
}

function responseAt(url: string, bytes: Uint8Array = archive, headers: Record<string, string> = {}, status = 200) {
  const res = new Response(bytes.slice(), { status, headers });
  Object.defineProperty(res, 'url', { value: url, configurable: true });
  return res;
}

function streamResponse(
  url: string,
  chunks: Uint8Array[],
  headers: Record<string, string> = {},
  cancel = vi.fn(),
  status = 200,
) {
  let cursor = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (cursor < chunks.length) controller.enqueue(chunks[cursor++]);
      else controller.close();
    },
    cancel,
  });
  const res = new Response(body, { status, headers });
  Object.defineProperty(res, 'url', { value: url, configurable: true });
  return { res, body, cancel };
}

afterEach(() => {
  vi.useRealTimers();
  registerNativeBeatmapDownloader(null);
  registerNativeBeatmapSourcePrefController(null);
});

describe('谱面下载链接', () => {
  it('识别完整链接并保留所选osu难度；去掉无关查询与尾斜杠', () => {
    expect(parseBeatmapDownloadLink(' https://osu.ppy.sh/beatmapsets/39804/?utm=x#osu/114631 ')).toEqual({
      url: 'https://osu.ppy.sh/beatmapsets/39804#osu/114631', setId: 39804, beatmapId: 114631,
    });
  });

  it('归一旧set链接、旧域与http链接', () => {
    expect(parseBeatmapDownloadLink('http://old.ppy.sh/s/39804')).toEqual({
      url: 'https://osu.ppy.sh/beatmapsets/39804', setId: 39804, beatmapId: null,
    });
    expect(parseBeatmapDownloadLink('https://www.osu.ppy.sh/beatmapsets/39804')).toEqual({
      url: 'https://osu.ppy.sh/beatmapsets/39804', setId: 39804, beatmapId: null,
    });
  });

  it('识别只有难度ID的两种链接', () => {
    for (const path of ['beatmaps', 'b']) {
      expect(parseBeatmapDownloadLink(`https://osu.ppy.sh/${path}/114631`)).toEqual({
        url: 'https://osu.ppy.sh/beatmaps/114631', setId: null, beatmapId: 114631,
      });
    }
  });

  it('其他模式片段不作为编辑器预选难度', () => {
    expect(parseBeatmapDownloadLink('https://osu.ppy.sh/beatmapsets/39804#mania/114631').beatmapId).toBeNull();
  });

  it.each([
    '', '39804', 'https://evil.test/beatmapsets/39804', 'https://osu.ppy.sh.evil.test/beatmapsets/39804',
    'ftp://osu.ppy.sh/beatmapsets/39804', 'https://u:p@osu.ppy.sh/beatmapsets/39804',
    'https://osu.ppy.sh:444/beatmapsets/39804', 'https://osu.ppy.sh/beatmapsets/0',
    'https://osu.ppy.sh/beatmapsets/9007199254740992', 'https://osu.ppy.sh/beatmapsets/39804/download',
    'https://osu.ppy.sh/b/0', 'https://osu.ppy.sh/beatmapsets/39804#osu/0',
    'https://osu.ppy.sh/beatmapsets/39804#osu/9007199254740992',
  ])('拒绝不合法或不安全链接：%s', (url) => expect(() => parseBeatmapDownloadLink(url)).toThrow());

  it('默认下载主源为 Sayo，并支持构造直连源链接与三源优先级序列', () => {
    expect(beatmapDownloadUrl(target())).toBe(sayoUrl);
    expect(beatmapDownloadUrl(target(), 'sayobot')).toBe(sayoUrl);
    expect(beatmapDownloadUrl(target(), 'cloud_relay')).toBe(cloudRelayUrl);
    expect(beatmapDownloadUrl(target(), 'osu_direct')).toBe(osuDirectUrl);
    expect(buildWebSourcePlan('auto')).toEqual(['sayobot', 'cloud_relay', 'osu_direct']);
    expect(buildWebSourcePlan('cloud_relay_first')).toEqual(['cloud_relay', 'sayobot', 'osu_direct']);
    expect(buildWebSourcePlan('osu_direct_first')).toEqual(['osu_direct', 'cloud_relay', 'sayobot']);
    expect(beatmapDownloadSourceLabel('sayobot')).toBe('Sayo');
    expect(beatmapDownloadSourceLabel('cloud_relay')).toBe('云端镜像');
    expect(beatmapDownloadSourceLabel('osu_direct')).toBe('直连');
    expect(() => beatmapDownloadUrl(parseBeatmapDownloadLink('https://osu.ppy.sh/b/126645'))).toThrow('先解析');
    expect(() => beatmapDownloadUrl({ url: target().url, setId: -1, beatmapId: null })).toThrow();
  });

  it('浏览器拒绝访问 localStorage 属性时偏好读取回退，写入不抛错且仍通知订阅者', () => {
    const denied = vi.fn(() => { throw new DOMException('blocked', 'SecurityError'); });
    const listener = vi.fn();
    const unsubscribe = subscribeWebBeatmapSourcePref(listener);
    vi.stubGlobal('window', Object.defineProperty({}, 'localStorage', { get: denied }));
    try {
      expect(readWebBeatmapSourcePref()).toBe('auto');
      expect(writeWebBeatmapSourcePref('osu_direct_first')).toBe('osu_direct_first');
      expect(denied).toHaveBeenCalledTimes(2);
      expect(listener).toHaveBeenCalledOnce();
    } finally {
      unsubscribe();
      vi.unstubAllGlobals();
    }
  });

  it('读写网页端下载源偏好时归一化并迁移旧值到 auto', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };
    expect(readWebBeatmapSourcePref(storage)).toBe('auto');
    for (const legacy of ['sayobot_first', 'mino_first', 'nekoha_first']) {
      map.set('hsb.beatmapDownload.webSourcePref.v1', legacy);
      expect(readWebBeatmapSourcePref(storage)).toBe('auto');
    }
    expect(writeWebBeatmapSourcePref('osu_direct_first', storage)).toBe('osu_direct_first');
    expect(readWebBeatmapSourcePref(storage)).toBe('osu_direct_first');
    expect(writeWebBeatmapSourcePref('cloud_relay_first', storage)).toBe('cloud_relay_first');
    expect(readWebBeatmapSourcePref(storage)).toBe('cloud_relay_first');
    expect(writeWebBeatmapSourcePref('auto', storage)).toBe('auto');
    expect(readWebBeatmapSourcePref(storage)).toBe('auto');
  });

  it('注册桌面端原生下载源偏好控制器后可读写、归一旧值并触发订阅同步', () => {
    expect(hasNativeBeatmapSourcePrefController()).toBe(false);
    expect(readNativeBeatmapSourcePref()).toBe('auto');

    let current = 'auto' as ReturnType<typeof readNativeBeatmapSourcePref>;
    const storeListeners = new Set<() => void>();
    const uiListener = vi.fn();
    const unsubUi = subscribeNativeBeatmapSourcePref(uiListener);

    registerNativeBeatmapSourcePrefController({
      read: () => current,
      write: (pref) => {
        current = pref;
        storeListeners.forEach((fn) => fn());
      },
      subscribe: (fn) => {
        storeListeners.add(fn);
        return () => { storeListeners.delete(fn); };
      },
    });

    expect(hasNativeBeatmapSourcePrefController()).toBe(true);
    expect(uiListener).toHaveBeenCalledTimes(1);

    expect(writeNativeBeatmapSourcePref('osu_direct_first')).toBe('osu_direct_first');
    expect(readNativeBeatmapSourcePref()).toBe('osu_direct_first');
    expect(uiListener).toHaveBeenCalledTimes(2);

    expect(writeNativeBeatmapSourcePref('beatconnect_first' as unknown as ReturnType<typeof readNativeBeatmapSourcePref>)).toBe('auto');
    expect(readNativeBeatmapSourcePref()).toBe('auto');
    expect(uiListener).toHaveBeenCalledTimes(3);

    current = 'cloud_relay_first';
    storeListeners.forEach((fn) => fn());
    expect(readNativeBeatmapSourcePref()).toBe('cloud_relay_first');
    expect(uiListener).toHaveBeenCalledTimes(4);

    registerNativeBeatmapSourcePrefController(null);
    expect(hasNativeBeatmapSourcePrefController()).toBe(false);
    expect(readNativeBeatmapSourcePref()).toBe('auto');
    expect(uiListener).toHaveBeenCalledTimes(5);
    unsubUi();
  });
});

describe('多镜像优先级、IDM 分段并发下载与自动回退', () => {
  it('默认（auto）优先从 Sayo 拉取且不带 Range', async () => {
    const calls: Array<{ url: string; hasRange: boolean }> = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers as Record<string, string> | undefined) ?? {};
      calls.push({ url, hasRange: 'Range' in headers });
      return responseAt(sayoCdnUrl, archive, { 'Content-Length': String(archive.length) });
    });

    const result = await downloadBeatmapArchive(target(), {
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(calls).toEqual([{ url: sayoUrl, hasRange: false }]);
    expect(result.source).toBe('sayobot');
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(archive);
  });

  it('默认按 Sayo -> 直连（osu.direct）依次容错回退', async () => {
    const calls: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === sayoUrl) return responseAt(sayoUrl, new Uint8Array(), {}, 503);
      if (url === osuDirectUrl) return responseAt(osuDirectStorageUrl, archive, { 'Content-Length': String(archive.length) });
      return responseAt(url, new Uint8Array(), {}, 404);
    });

    const result = await downloadBeatmapArchive(target(), {
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(calls).toEqual([sayoUrl, cloudRelayUrl, osuDirectUrl]);
    expect(result.source).toBe('osu_direct');
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(archive);
  });

  it('东京镜像优先失败后回退 Sayo', async () => {
    const calls: string[] = [];
    const result = await downloadBeatmapArchive(target(), {
      sourcePref: 'cloud_relay_first',
      fetcher: async input => {
        const url = String(input);
        calls.push(url);
        return url === sayoUrl ? responseAt(url, archive, {}) : responseAt(url, new Uint8Array(), {}, 503);
      },
    });
    expect(calls).toEqual([cloudRelayUrl, sayoUrl]);
    expect(result.source).toBe('sayobot');
  });

  it('Sayo 失败时优先自动回退至东京云端镜像中继', async () => {
    const calls: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === sayoUrl) return responseAt(sayoUrl, new Uint8Array(), {}, 503);
      if (url === cloudRelayUrl) return responseAt(cloudRelayUrl, archive, { 'Content-Length': String(archive.length) });
      return responseAt(url, new Uint8Array(), {}, 404);
    });
    const result = await downloadBeatmapArchive(target(), {
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(calls).toEqual([sayoUrl, cloudRelayUrl]);
    expect(result.source).toBe('cloud_relay');
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(archive);
  });

  it('Sayo 持续过慢时自动切换至直连（osu.direct）并附带动态提示', async () => {
    vi.useFakeTimers();
    let releaseSlowChunk!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(archive.slice(0, 10));
      },
      pull(controller) {
        return new Promise<void>((resolve) => {
          releaseSlowChunk = () => {
            controller.enqueue(archive.slice(10, 20));
            resolve();
          };
        });
      },
    });
    const slowRes = new Response(body, { status: 200 });
    Object.defineProperty(slowRes, 'url', { value: sayoCdnUrl, configurable: true });

    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === sayoUrl) return slowRes;
      if (url === cloudRelayUrl) return responseAt(cloudRelayUrl, new Uint8Array(), {}, 502);
      return responseAt(osuDirectStorageUrl, archive);
    });

    const pending = downloadBeatmapArchive(target(), {
      fetcher: fetcher as unknown as typeof fetch,
      firstByteTimeoutMs: 0,
    });
    await vi.advanceTimersByTimeAsync(6_100);
    releaseSlowChunk();
    const result = await pending;
    expect(result.source).toBe('osu_direct');
    expect(result.fallbackNotice).toBe('Sayo 速度较慢，已自动切换至 直连 下载');
  });

  it('选择直连优先时先请求 osu.direct，失败后回退 Sayo', async () => {
    const directCalls: string[] = [];
    const directOk = await downloadBeatmapArchive(target(), {
      sourcePref: 'osu_direct_first',
      fetcher: (async (input: RequestInfo | URL) => {
        const url = String(input);
        directCalls.push(url);
        if (url === osuDirectUrl) return responseAt(osuDirectStorageUrl, archive);
        return responseAt(sayoCdnUrl, archive);
      }) as typeof fetch,
    });
    expect(directCalls).toEqual([osuDirectUrl]);
    expect(directOk.source).toBe('osu_direct');

    const fallbackCalls: string[] = [];
    const fallbackOk = await downloadBeatmapArchive(target(), {
      sourcePref: 'osu_direct_first',
      fetcher: (async (input: RequestInfo | URL) => {
        const url = String(input);
        fallbackCalls.push(url);
        if (url === osuDirectUrl) return responseAt(osuDirectUrl, new Uint8Array(), {}, 502);
        if (url === cloudRelayUrl) return responseAt(cloudRelayUrl, new Uint8Array(), {}, 502);
        return responseAt(sayoCdnUrl, archive);
      }) as typeof fetch,
    });
    expect(fallbackCalls).toEqual([osuDirectUrl, cloudRelayUrl, sayoUrl]);
    expect(fallbackOk.source).toBe('sayobot');
  });

  it('osu.direct 接受 oszn 目录下带 [no video] 的谱面包', async () => {
    const result = await downloadBeatmapArchive(target(), {
      sourcePref: 'osu_direct_first',
      fetcher: async () => responseAt(osuDirectNoVideoUrl),
    });
    expect(result.source).toBe('osu_direct');
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(archive);
  });

  it('osu.direct 支持 206 Range 时自动分段并发拉取并完整拼接为有效 .osz', async () => {
    const rangeCalls: Array<{ url: string; range: string | null }> = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const range = (init?.headers as Record<string, string> | undefined)?.Range ?? null;
      rangeCalls.push({ url, range });
      const m = /^bytes=(\d+)-(\d+)$/.exec(range ?? '');
      if (!m) return responseAt(osuDirectStorageUrl, largeArchive);
      const start = Number(m[1]);
      const end = Math.min(largeArchive.byteLength - 1, Number(m[2]));
      const slice = largeArchive.slice(start, end + 1);
      return responseAt(
        osuDirectStorageUrl,
        slice,
        {
          ETag: '"archive-1"', 'Content-Range': `bytes ${start}-${end}/${largeArchive.byteLength}`,
          'Content-Length': String(slice.byteLength),
        },
        206,
      );
    });

    const onProgress = vi.fn();
    const result = await downloadBeatmapArchive(target(), {
      fetcher: fetcher as unknown as typeof fetch,
      onProgress,
      sourcePref: 'osu_direct_first',
    });

    expect(result.source).toBe('osu_direct');
    expect(result.filename).toBe('39804.osz');
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(largeArchive);
    // 入口仅请求 1 次，其余分段全部复用最终 S3 直链
    expect(rangeCalls.filter((c) => c.url === osuDirectUrl)).toHaveLength(1);
    expect(rangeCalls.filter((c) => c.url === osuDirectStorageUrl).length).toBeGreaterThanOrEqual(2);
    expect(onProgress).toHaveBeenLastCalledWith(
      expect.objectContaining({ loaded: largeArchive.byteLength, total: largeArchive.byteLength, source: 'osu_direct' }),
    );
  });

  it.each(['missing', 'weak', 'changed', 'changed-on-renewal', 'cors'] as const)(
    'restarts a full GET without retaining ranged bytes when the representation cannot be pinned (%s)', async (mode) => {
      let fullGets = 0;
      const conditionalRanges: string[] = [];
      const fetcher: typeof fetch = async (input, init) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        const range = headers.get('Range');
        if (!range) {
          expect(url).toBe(osuDirectUrl);
          fullGets++;
          return responseAt(osuDirectStorageUrl2, archive);
        }
        const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(range)!;
        const start = Number(a), end = Math.min(Number(b), largeArchive.byteLength - 1);
        const conditional = headers.get('If-Range');
        if (conditional) conditionalRanges.push(conditional);
        if (conditional && mode === 'cors') throw new TypeError('Preflight failed');
        if (conditional && mode === 'changed-on-renewal' && url === osuDirectStorageUrl) {
          return responseAt(url, archive, {}, 403);
        }
        const etag = mode === 'weak' ? 'W/"v1"' : conditional ? '"v2"' : '"v1"';
        return responseAt(osuDirectStorageUrl, largeArchive.slice(start, end + 1), {
          ...(mode !== 'missing' ? { ETag: etag } : {}),
          'Content-Range': `bytes ${start}-${end}/${largeArchive.byteLength}`,
        }, 206);
      };
      const result = await downloadBeatmapArchive(target(), { fetcher, sourcePref: 'osu_direct_first' });
      expect(fullGets).toBe(1);
      expect(conditionalRanges.every((tag) => tag === '"v1"')).toBe(true);
      if (mode === 'missing' || mode === 'weak') expect(conditionalRanges).toHaveLength(0);
      else expect(conditionalRanges.length).toBeGreaterThan(0);
      expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(archive);
    });

  it('分片长度正确但起始位置错误时放弃该源，避免拼出内容错位的谱面', async () => {
    let badRanges = 0;
    const fetcher: typeof fetch = async (input, init) => {
      if (String(input) === sayoUrl) return responseAt(sayoCdnUrl, archive);
      if (String(input) === cloudRelayUrl) return responseAt(cloudRelayUrl, new Uint8Array(), {}, 502);
      const range = new Headers(init?.headers).get('Range')!;
      const [, startText, endText] = /^bytes=(\d+)-(\d+)$/.exec(range)!;
      const start = Number(startText), end = Number(endText);
      const offset = start === 0 ? 0 : -1;
      if (offset) badRanges++;
      return responseAt(osuDirectStorageUrl, largeArchive.slice(start + offset, end + offset + 1), {
        ETag: '"archive-1"', 'Content-Range': `bytes ${start + offset}-${end + offset}/${largeArchive.length}`,
      }, 206);
    };
    const result = await downloadBeatmapArchive(target(), { fetcher, sourcePref: 'osu_direct_first' });
    expect(badRanges).toBeGreaterThan(0);
    expect(result.source).toBe('sayobot');
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(archive);
  });

  it('首段只有响应头而正文停住时取消读取并切换镜像', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const first = new Response(new ReadableStream({ cancel }), {
      status: 206, headers: { 'Content-Range': 'bytes 0-3/128' },
    });
    Object.defineProperty(first, 'url', { value: osuDirectStorageUrl });
    const fetcher: typeof fetch = async (input) =>
      String(input) === sayoUrl
        ? responseAt(sayoCdnUrl)
        : String(input) === cloudRelayUrl
          ? responseAt(cloudRelayUrl, new Uint8Array(), {}, 502)
          : first;
    const work = downloadBeatmapArchive(target(), {
      fetcher,
      sourcePref: 'osu_direct_first',
      firstByteTimeoutMs: 50,
    });
    await vi.advanceTimersByTimeAsync(51);
    expect((await work).source).toBe('sayobot');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([
    ['osz', osuDirectStorageUrl2],
    ['oszn', osuDirectNoVideoUrl],
  ])('S3 预签名直链中途过期（403）时单飞续签到 %s 并仅续传剩余分片', async (_, renewedUrl) => {
    let expiredOnce = false;
    let entryCount = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === sayoUrl) return responseAt(sayoCdnUrl);
      const range = (init?.headers as Record<string, string> | undefined)?.Range ?? '';
      const m = /^bytes=(\d+)-(\d+)$/.exec(range);
      if (url === osuDirectUrl) {
        entryCount++;
        const dest = entryCount === 1 ? osuDirectStorageUrl : renewedUrl;
        const start = m ? Number(m[1]) : 0;
        const end = m ? Math.min(largeArchive.byteLength - 1, Number(m[2])) : largeArchive.byteLength - 1;
        const slice = largeArchive.slice(start, end + 1);
        return responseAt(
          dest,
          slice,
          { ETag: '"archive-1"', 'Content-Range': `bytes ${start}-${end}/${largeArchive.byteLength}` },
          206,
        );
      }
      if (url === osuDirectStorageUrl && !expiredOnce) {
        expiredOnce = true;
        return responseAt(url, new Uint8Array(), {}, 403);
      }
      const start = Number(m![1]);
      const end = Math.min(largeArchive.byteLength - 1, Number(m![2]));
      const slice = largeArchive.slice(start, end + 1);
      return responseAt(
        url,
        slice,
        { ETag: '"archive-1"', 'Content-Range': `bytes ${start}-${end}/${largeArchive.byteLength}` },
        206,
      );
    });

    const result = await downloadBeatmapArchive(target(), {
      fetcher: fetcher as unknown as typeof fetch,
      sourcePref: 'osu_direct_first',
    });

    expect(result.source).toBe('osu_direct');
    expect(entryCount).toBe(2);
    expect(fetcher.mock.calls.some(([url]) => url === renewedUrl)).toBe(true);
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(largeArchive);
  });

  it('首包超时（8s）自动放弃慢源并切换备用源', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === sayoUrl) {
        return new Promise<Response>(() => {});
      }
      if (url === cloudRelayUrl) return Promise.resolve(responseAt(cloudRelayUrl, new Uint8Array(), {}, 502));
      return Promise.resolve(responseAt(osuDirectStorageUrl, archive));
    });

    const pending = downloadBeatmapArchive(target(), {
      fetcher: fetcher as unknown as typeof fetch,
      sourcePref: 'auto',
      firstByteTimeoutMs: BEATMAP_FIRST_BYTE_TIMEOUT_MS,
    });
    await vi.advanceTimersByTimeAsync(BEATMAP_FIRST_BYTE_TIMEOUT_MS + 10);
    const result = await pending;
    expect(result.source).toBe('osu_direct');
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(archive);
  });

  it('注册桌面原生下载器时，默认委托给原生引擎执行', async () => {
    const native = vi.fn(async (t) => ({
      blob: new Blob([archive], { type: 'application/x-osu-beatmap-archive' }),
      filename: '39804.osz',
      url: t.url,
      target: t,
      source: 'sayobot' as const,
      fallbackNotice: null,
    }));
    registerNativeBeatmapDownloader(native);
    const result = await downloadBeatmapArchive(target());
    expect(native).toHaveBeenCalledOnce();
    expect(result.source).toBe('sayobot');
  });
});

describe('安全边界、预算与取消约束', () => {
  it('缺少或偏小 Content-Length 时仍按实际字节校验', async () => {
    const onProgress = vi.fn();
    await downloadBeatmapArchive(target(), {
      fetcher: async () => responseAt(sayoCdnUrl, archive, { 'Content-Length': '1' }),
      onProgress,
    });
    expect(onProgress).toHaveBeenLastCalledWith(
      expect.objectContaining({ loaded: archive.length, total: null }),
    );
  });

  it('超过 128 MiB 在读取前或流读取中立即拒绝并取消响应', async () => {
    const { res, cancel, body } = streamResponse(
      sayoCdnUrl,
      [archive],
      { 'Content-Length': String(BEATMAP_DOWNLOAD_MAX_BYTES + 1) },
    );
    await expect(downloadBeatmapArchive(target(), { fetcher: async () => res })).rejects.toThrow('128 MiB');
    expect(cancel).toHaveBeenCalled();
    expect(body.locked).toBe(false);

    const chunk = new Uint8Array(1024 * 1024);
    chunk.set([0x50, 0x4b, 3, 4]);
    const big = streamResponse(sayoCdnUrl, Array.from({ length: 130 }, () => chunk));
    await expect(downloadBeatmapArchive(target(), { fetcher: async () => big.res })).rejects.toThrow('128 MiB');
    expect(big.cancel).toHaveBeenCalled();
    expect(big.body.locked).toBe(false);
  });

  it('拒绝非法来源主机/路径并关闭响应流，绝不掩盖来源异常', async () => {
    for (const badUrl of [
      'https://evil.test/a.osz',
      'https://storage.osu.direct/osudirect/osz/398041%20Other.osz',
      'https://storage.osu.direct/osudirect/oszn/398041%20Other.osz',
      'https://storage.osu.direct/osudirect/osz2/39804%20Artist.osz',
      'https://storage.osu.direct/osudirect/osznn/39804%20Artist.osz',
      'https://storage.osu.direct/other/39804%20A.osz',
      'https://evil.osu.direct/osudirect/osz/39804%20A.osz',
    ]) {
      const { res, cancel, body } = streamResponse(badUrl, [archive]);
      const fetcher = vi.fn(async () => res);
      await expect(
        downloadBeatmapArchive(target(), { fetcher, sourcePref: 'osu_direct_first' }),
      ).rejects.toThrow('下载来源异常');
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalled();
      expect(body.locked).toBe(false);
    }
    for (const badSayo of [
      'https://tc1.sayobot.cn.evil.test:25225/beatmaps/3/9804/novideo',
      'http://tc1.sayobot.cn:25225/beatmaps/3/9804/novideo',
      'https://tc1.sayobot.cn:25226/beatmaps/3/9804/novideo',
      'https://tc1.sayobot.cn:25225/beatmaps/3/9804/full',
    ]) {
      const { res, cancel, body } = streamResponse(badSayo, [archive]);
      const fetcher = vi.fn(async () => res);
      await expect(
        downloadBeatmapArchive(target(), { fetcher, sourcePref: 'auto' }),
      ).rejects.toThrow('下载来源异常');
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalled();
      expect(body.locked).toBe(false);
    }
  });

  it.each([strToU8('<html>login</html>'), new Uint8Array(), new Uint8Array([0x50, 0x4b, 3, 4, 0])])(
    '所有镜像均返回非有效 ZIP 时拒绝',
    async (bytes) => {
      await expect(
        downloadBeatmapArchive(target(), {
          fetcher: async (u) => responseAt(trustedFinalUrlFor(String(u)), bytes),
        }),
      ).rejects.toThrow('有效的 .osz');
    },
  );

  it('主动取消立即中止且不开始或释放流', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const fetcher = vi.fn();
    await expect(downloadBeatmapArchive(target(), { signal: preAborted.signal, fetcher })).rejects.toThrow('已取消调取');
    expect(fetcher).not.toHaveBeenCalled();

    const controller = new AbortController();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(archive.slice(0, 4)); }, cancel });
    const res = new Response(body);
    Object.defineProperty(res, 'url', { value: sayoCdnUrl });
    const pending = downloadBeatmapArchive(target(), {
      signal: controller.signal,
      fetcher: async () => res,
      onProgress: ({ loaded }) => { if (loaded) controller.abort(); },
    });
    await expect(pending).rejects.toThrow('已取消调取');
    expect(cancel).toHaveBeenCalled();
    expect(body.locked).toBe(false);
  });

  it('cancels immediately while range workers wait to retry a throttled source', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let throttled = 0;
    const fetcher = async (_input: RequestInfo | URL, init?: RequestInit) => {
      const range = new Headers(init?.headers).get('Range');
      if (range?.startsWith('bytes=0-')) {
        const end = Number(range.split('-')[1]);
        return responseAt(osuDirectStorageUrl, largeArchive.subarray(0, end + 1), {
          'Content-Range': `bytes 0-${end}/${largeArchive.length}`, ETag: '"one"',
        }, 206);
      }
      throttled++;
      return responseAt(osuDirectStorageUrl, new Uint8Array(), {}, 429);
    };
    const outcome = vi.fn();
    const work = downloadBeatmapArchive(target(), { fetcher, sourcePref: 'osu_direct_first', signal: controller.signal })
      .then(() => outcome('completed'), (error: Error) => outcome(error.name));
    await vi.advanceTimersByTimeAsync(1);
    expect(throttled).toBeGreaterThan(0);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).toHaveBeenCalledWith('AbortError');
    await work;
  });

  it('keeps receiving a large archive past 90s while bytes arrive every 5s', async () => {
    vi.useFakeTimers();
    const bytes = zipSync({ 'map.osu': new Uint8Array(4 * 1024 * 1024) }, { level: 0 });
    const chunk = Math.ceil(bytes.length / 20);
    let count = 0;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const timer = setInterval(() => {
          const start = count++ * chunk;
          controller.enqueue(bytes.subarray(start, start + chunk));
          if (count === 20) { clearInterval(timer); controller.close(); }
        }, 5000);
      },
    });
    const response = new Response(stream, { headers: { 'Content-Length': String(bytes.length) } });
    Object.defineProperty(response, 'url', { value: sayoCdnUrl });
    const fetcher = vi.fn(async () => response);
    const result = downloadBeatmapArchive(target(), { fetcher });
    await vi.advanceTimersByTimeAsync(100_000);
    const { blob, source } = await result;
    expect(source).toBe('sayobot');
    expect(blob.size).toBe(bytes.length);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('90s 无进展超时覆盖卡住的响应流', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(archive.slice(0, 4)); }, cancel });
    const res = new Response(body);
    Object.defineProperty(res, 'url', { value: sayoCdnUrl });
    const pending = downloadBeatmapArchive(target(), {
      fetcher: async () => res,
      firstByteTimeoutMs: 0,
    });
    const assertion = expect(pending).rejects.toThrow('调取超时');
    await vi.advanceTimersByTimeAsync(BEATMAP_DOWNLOAD_TIMEOUT_MS);
    await assertion;
    expect(cancel).toHaveBeenCalled();
    expect(body.locked).toBe(false);
  });
});

describe('难度链接反查 setId（Sayo 优先 + 直连兜底）', () => {
  const difficulty = () => parseBeatmapDownloadLink('https://osu.ppy.sh/b/126645');

  it('默认优先使用 Sayo API 反查 setId，并保留原始难度链接', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === sayoMetaUrl) return metaRes(sayoMetaUrl, { status: 0, data: { sid: 39804, bid_data: [{ bid: 126645 }] } });
      return responseAt(sayoCdnUrl, archive);
    });
    const downloaded = await downloadBeatmapArchive(difficulty(), { fetcher: fetcher as unknown as typeof fetch });
    expect(fetcher).toHaveBeenNthCalledWith(1, sayoMetaUrl, expect.objectContaining({ credentials: 'omit' }));
    expect(downloaded.url).toBe(difficulty().url);
    expect(downloaded.target).toEqual(target());
    expect(downloaded.filename).toBe('39804.osz');
  });

  it('Sayo 反查失败时回退至 osu.direct 元数据接口', async () => {
    const calls: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === sayoMetaUrl) return new Response('', { status: 404 });
      if (url === cloudRelayMetaUrl) return new Response('', { status: 404 });
      if (url === osuDirectMetaUrl) return metaRes(osuDirectMetaUrl, { id: 126645, beatmapset_id: 39804 });
      return responseAt(sayoCdnUrl, archive);
    });
    const downloaded = await downloadBeatmapArchive(difficulty(), { fetcher: fetcher as unknown as typeof fetch });
    expect(calls.slice(0, 3)).toEqual([sayoMetaUrl, cloudRelayMetaUrl, osuDirectMetaUrl]);
    expect(downloaded.target).toEqual(target());
    expect(downloaded.filename).toBe('39804.osz');
  });

  it('指定 osu_direct_first 时优先使用 osu.direct 元数据接口', async () => {
    const directFetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === osuDirectMetaUrl) return metaRes(osuDirectMetaUrl, { id: 126645, beatmapset_id: 39804 });
      return responseAt(osuDirectStorageUrl, archive);
    });
    await downloadBeatmapArchive(difficulty(), {
      fetcher: directFetcher as unknown as typeof fetch,
      sourcePref: 'osu_direct_first',
    });
    expect(directFetcher).toHaveBeenNthCalledWith(1, osuDirectMetaUrl, expect.objectContaining({ credentials: 'omit' }));
  });

  it('双源元数据均异常或超过 1 MiB 时拒绝且不下载档案', async () => {
    const oversized = strToU8(' '.repeat(BEATMAP_METADATA_MAX_BYTES + 1));
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      return streamResponse(url, [oversized]).res;
    });
    await expect(downloadBeatmapArchive(difficulty(), { fetcher: fetcher as unknown as typeof fetch })).rejects.toThrow('无法解析');
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('元数据请求在 15s 超时', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(() => new Promise<Response>(() => {}));
    const pending = downloadBeatmapArchive(difficulty(), { fetcher: fetcher as unknown as typeof fetch });
    const assertion = expect(pending).rejects.toThrow('解析超时');
    await vi.advanceTimersByTimeAsync(BEATMAP_METADATA_TIMEOUT_MS * 3 + 100);
    await assertion;
  });
});
