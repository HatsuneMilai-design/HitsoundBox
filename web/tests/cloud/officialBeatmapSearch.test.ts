import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiOfficialBeatmapSearch } from '../../cloud/src/officialBeatmapSearch';
import { quotaFixture } from './quotaFixture';

const fixtures: ReturnType<typeof quotaFixture>[] = [];
function fixture() {
  const f = quotaFixture(); fixtures.push(f);
  Object.assign(f.env, { OSU_CLIENT_ID: 'official-search-client', OSU_CLIENT_SECRET: 'test-server-only-secret', RATE_LIMITS: 'off' });
  return f;
}
function req(query = 'Camellia', cursor?: string, signal?: AbortSignal, ip = '192.0.2.1') {
  const url = new URL('https://local/api/beatmaps/search'); url.searchParams.set('q', query);
  if (cursor !== undefined) url.searchParams.set('cursor', cursor);
  return new Request(url, { signal, headers: { 'CF-Connecting-IP': ip, Cookie: 'untrusted=ignored' } });
}
const set = (id = 101) => ({ id, user_id: 202, status: 'ranked', title: 'Bright Night', artist: 'Artist', creator: 'Mapper',
  tags: 'liquid drum and bass', genre_id: 10, language_id: 5, bpm: 180,
  covers: { card: 'https://attacker.invalid/tracker' }, preview_url: 'https://attacker.invalid/audio',
  beatmaps: [{ id: id + 1000, beatmapset_id: id, mode: 'osu', version: 'Expert', difficulty_rating: 6.3 }] });
const page = (beatmapsets = [set()], cursor_string: string | null = null) => Response.json({ beatmapsets, cursor_string });
function network(handler: (url: URL, init: RequestInit) => Response | Promise<Response> = () => page()) {
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    return url.pathname === '/oauth/token' ? Response.json({ access_token: 'server-only-token', expires_in: 3600 }) : handler(url, init!);
  });
}
afterEach(() => { fixtures.splice(0).forEach(f => f.sqlite.close()); vi.useRealTimers(); vi.restoreAllMocks(); });

// No login/session/table initialization is required for public official results.
describe('official beatmap search input and public contract', () => {
  it.each(['', '?q=', '?q=%20%20', '?q=a&q=b', '?q=' + 'a'.repeat(201), '?q=a%00b', '?q=a%0Ab',
    '?q=a&cursor=', '?q=a&cursor=x&cursor=y', '?q=a&cursor=https%3A%2F%2Fbad', '?q=a&cursor=' + 'a'.repeat(2049)])('rejects invalid query/cursor before database or network: %s', async query => {
    const f = fixture(); const prepare = vi.spyOn(f.env.DB, 'prepare'); const fetcher = network();
    const response = await apiOfficialBeatmapSearch(new Request('https://local/api/beatmaps/search' + query), f.env, fetcher);
    expect(response.status).toBe(422); expect(prepare).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
  });

  it('HEAD validates parameters but has no quota, token or upstream side effects; other methods return 405', async () => {
    const f = fixture(); const prepare = vi.spyOn(f.env.DB, 'prepare'); const fetcher = network();
    const response = await apiOfficialBeatmapSearch(new Request(req().url, { method: 'HEAD' }), f.env, fetcher);
    expect(response.status).toBe(200); expect(await response.text()).toBe('');
    expect((await apiOfficialBeatmapSearch(new Request('https://local/api/beatmaps/search', { method: 'HEAD' }), f.env, fetcher)).status).toBe(422);
    expect((await apiOfficialBeatmapSearch(new Request(req().url, { method: 'POST' }), f.env, fetcher)).headers.get('Allow')).toBe('GET, HEAD');
    expect(prepare).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
  });

  it('returns anonymous public official cards, validates difficulty ownership and constructs trusted media URLs', async () => {
    const f = fixture(); const prepare = vi.spyOn(f.env.DB, 'prepare');
    const data = { ...set(), beatmaps: [
      { id: 8, beatmapset_id: 999, mode: 'osu', difficulty_rating: 99 },
      { id: Number.MAX_SAFE_INTEGER + 1, beatmapset_id: 101, mode: 'osu', difficulty_rating: 99 },
      { id: 12, beatmapset_id: 101, mode: 'taiko', difficulty_rating: 10 },
      ...set().beatmaps,
    ] };
    const fetcher = network(() => Response.json({ beatmapsets: [data], cursor_string: 'eyJpZCI6MX0' }));
    const response = await apiOfficialBeatmapSearch(req('artist=Camellia & rhythm'), f.env, fetcher);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ nextCursor: 'eyJpZCI6MX0', beatmaps: [{ id: 0, user_id: 0, created_at: '', comment: null,
      beatmapset_id: 101, beatmap_id: 1101, uploader_osu_id: 202, owner_username: 'osu! 官网', search_source: 'official',
      title: 'Bright Night', difficulty: 'Expert', stars: 6.3, genre: 'Electronic', language: 'Instrumental',
      tags: 'liquid drum and bass', official_metadata_complete: true, status: 'ranked',
      background: 'https://assets.ppy.sh/beatmaps/101/covers/card.jpg', preview_url: 'https://b.ppy.sh/preview/101.mp3',
      osu_url: 'https://osu.ppy.sh/beatmapsets/101' }] });
    expect(body.beatmaps[0]).not.toHaveProperty('owner_osu_id'); expect(body.beatmaps[0]).not.toHaveProperty('favorited');
    const outbound = new URL(String(fetcher.mock.calls[1][0]));
    expect(outbound.origin + outbound.pathname).toBe('https://osu.ppy.sh/api/v2/beatmapsets/search');
    expect(Object.fromEntries(outbound.searchParams)).toEqual({ q: 'artist=Camellia & rhythm', s: 'any', nsfw: 'false' });
    expect(fetcher.mock.calls[1][1]).toMatchObject({ redirect: 'manual', headers: { Authorization: 'Bearer server-only-token' } });
    expect(fetcher.mock.calls[1][1]?.headers).not.toHaveProperty('Cookie');
    expect(prepare).not.toHaveBeenCalled(); expect(JSON.stringify(body)).not.toMatch(/server-only|attacker/);
  });

  it('translates whole Chinese genre/language aliases to official filters and preserves mixed queries', async () => {
    const f = fixture(); const fetcher = network();
    for (const query of ['电子', '電子', '纯音乐', '电子 speedcore']) await apiOfficialBeatmapSearch(req(query), f.env, fetcher);
    const searches = fetcher.mock.calls.slice(1).map(([url]) => new URL(String(url)));
    expect(searches.map(url => Object.fromEntries(url.searchParams))).toEqual([
      { q: '', s: 'any', nsfw: 'false', g: '10' },
      { q: '', s: 'any', nsfw: 'false', l: '5' },
      { q: '电子 speedcore', s: 'any', nsfw: 'false' },
    ]);
  });

  it('propagates official cursors, deduplicates sets, filters NSFW and does not invent missing metadata or difficulties', async () => {
    const f = fixture(); const fetcher = network(url => Response.json({ cursor_string: url.searchParams.has('cursor_string') ? null : 'next-page',
      beatmapsets: [set(), set(), { ...set(102), nsfw: true }, { ...set(103), status: 'graveyard', tags: undefined,
        genre_id: undefined, language_id: undefined, beatmaps: [] }] }));
    const first = await (await apiOfficialBeatmapSearch(req(), f.env, fetcher)).json();
    expect(first.beatmaps.map((b: { beatmapset_id: number }) => b.beatmapset_id)).toEqual([101, 103]);
    expect(first.beatmaps[1]).toMatchObject({ status: 'graveyard', beatmap_id: null, official_metadata_complete: false });
    expect(first.beatmaps[1]).not.toHaveProperty('genre');
    expect((await (await apiOfficialBeatmapSearch(req('Camellia', first.nextCursor), f.env, fetcher)).json()).nextCursor).toBeNull();
    expect(new URL(String(fetcher.mock.calls[2][0])).searchParams.get('cursor_string')).toBe('next-page');
  });

  it.each([
    () => new Response('private upstream SQL/secret failure', { status: 503 }), () => new Response('{"beatmapsets":['),
    () => Response.json([]), () => Response.json({ beatmapsets: {} }),
    () => Response.json({ beatmapsets: Array.from({ length: 51 }, (_, id) => set(id + 1)) }),
    () => Response.json({ beatmapsets: [{ ...set(), id: 0 }] }),
    () => Response.json({ beatmapsets: [{ ...set(), id: '101' }] }),
    () => Response.json({ beatmapsets: [{ ...set(), id: Number.MAX_SAFE_INTEGER + 1 }] }),
    () => Response.json({ beatmapsets: [{ ...set(), user_id: -1 }] }),
    () => Response.json({ beatmapsets: [{ ...set(), status: '<script>' }] }),
    () => Response.json({ beatmapsets: [], cursor_string: 'https://attacker.invalid' }),
  ])('rejects malformed/upstream failure safely and allows retry', async makeBad => {
    const f = fixture(); let broken = true; const fetcher = network(() => broken ? makeBad() : page());
    const bad = await apiOfficialBeatmapSearch(req(), f.env, fetcher);
    expect(bad.status).toBe(502); expect(await bad.text()).not.toMatch(/private|secret|attacker|SQL/);
    broken = false; expect((await apiOfficialBeatmapSearch(req(), f.env, fetcher)).status).toBe(200); expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('rejects upstream redirects without following their Location or forwarding credentials', async () => {
    const f = fixture();
    const fetcher = network(() => new Response(null, { status: 302, headers: { Location: 'https://attacker.invalid/steal-token' } }));
    const response = await apiOfficialBeatmapSearch(req(), f.env, fetcher);
    expect(response.status).toBe(502); expect(await response.text()).not.toMatch(/server-only|attacker/);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1][1]).toMatchObject({ redirect: 'manual', headers: { Authorization: 'Bearer server-only-token' } });
    expect(fetcher.mock.calls.every(([url]) => new URL(String(url)).hostname === 'osu.ppy.sh')).toBe(true);
  });

  it('rejects a repeated cursor and missing configuration without leaking private error messages', async () => {
    const f = fixture(); const fetcher = network(() => page([], 'same'));
    expect((await apiOfficialBeatmapSearch(req('x', 'same'), f.env, fetcher)).status).toBe(502);
    delete f.env.OSU_CLIENT_SECRET;
    const noConfig = await apiOfficialBeatmapSearch(req(), f.env, fetcher);
    expect(noConfig.status).toBe(503); expect(await noConfig.text()).not.toContain('server-only'); expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe('bounded shared official search requests', () => {
  it('expires pages at five minutes and isolates queries, cursors and credentials', async () => {
    vi.useFakeTimers(); const f = fixture(); const fetcher = network();
    for (const [query, cursor] of [['one', undefined], ['one', undefined], ['two', undefined], ['one', 'next-page']] as const) {
      await apiOfficialBeatmapSearch(req(query, cursor), f.env, fetcher);
    }
    expect(fetcher).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1);
    await apiOfficialBeatmapSearch(req('one'), f.env, fetcher); expect(fetcher).toHaveBeenCalledTimes(5);
    f.env.OSU_CLIENT_SECRET = 'rotated-secret';
    await apiOfficialBeatmapSearch(req('one'), f.env, fetcher); expect(fetcher).toHaveBeenCalledTimes(7);
  });

  it('evicts beyond 128 pages and bounds retained bytes for unusually large tag responses', async () => {
    const f = fixture(); const fetcher = network();
    for (let index = 0; index < 129; index++) await apiOfficialBeatmapSearch(req('page' + index), f.env, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(130);
    await apiOfficialBeatmapSearch(req('page128'), f.env, fetcher); expect(fetcher).toHaveBeenCalledTimes(130);
    await apiOfficialBeatmapSearch(req('page0'), f.env, fetcher); expect(fetcher).toHaveBeenCalledTimes(131);
    const large = network(() => Response.json({ beatmapsets: Array.from({ length: 50 }, (_, index) => ({ ...set(index + 1), tags: 't'.repeat(60_000) })) }));
    const largeFixture = fixture();
    for (const query of ['large1', 'large2', 'large3']) expect((await apiOfficialBeatmapSearch(req(query), largeFixture.env, large)).status).toBe(200);
    await apiOfficialBeatmapSearch(req('large1'), largeFixture.env, large); expect(large).toHaveBeenCalledTimes(5);
  });

  it('caps in-flight pages at two without sharing cross-request Promises, caches completed pages, and releases capacity', async () => {
    const f = fixture(); const finish: (() => void)[] = [];
    const fetcher = network(() => new Promise(resolve => finish.push(() => resolve(page()))));
    const calls = [apiOfficialBeatmapSearch(req('one'), f.env, fetcher), apiOfficialBeatmapSearch(req('two'), f.env, fetcher)];
    await vi.waitFor(() => expect(finish).toHaveLength(2));
    const busy = await apiOfficialBeatmapSearch(req('three'), f.env, fetcher);
    expect(busy.status).toBe(503); expect(busy.headers.get('Retry-After')).toBe('5');
    finish.splice(0).forEach(done => done()); expect((await Promise.all(calls)).map(r => r.status)).toEqual([200, 200]);
    const callsAfterWarm = fetcher.mock.calls.length;
    expect((await apiOfficialBeatmapSearch(req('one'), f.env, fetcher)).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(callsAfterWarm);
    const next = apiOfficialBeatmapSearch(req('three'), f.env, fetcher);
    await vi.waitFor(() => expect(finish).toHaveLength(1)); finish[0](); expect((await next).status).toBe(200);
  });

  it('cancels an individual caller independently without affecting another concurrent request', async () => {
    const f = fixture(); const pending: { complete: () => void; signal: AbortSignal }[] = [];
    const fetcher = network((_url, init) => new Promise(resolve => { pending.push({ signal: init.signal!, complete: () => resolve(page()) }); }));
    const firstAbort = new AbortController(), secondAbort = new AbortController();
    const first = apiOfficialBeatmapSearch(req('shared', undefined, firstAbort.signal), f.env, fetcher);
    const second = apiOfficialBeatmapSearch(req('shared', undefined, secondAbort.signal), f.env, fetcher);
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    firstAbort.abort(); expect((await first).status).toBe(499);
    expect(pending[0].signal.aborted).toBe(true); expect(pending[1].signal.aborted).toBe(false);
    pending[1].complete(); expect((await second).status).toBe(200);
    const thirdAbort = new AbortController();
    const third = apiOfficialBeatmapSearch(req('new', undefined, thirdAbort.signal), f.env, fetcher);
    await vi.waitFor(() => expect(pending).toHaveLength(3));
    thirdAbort.abort(); expect((await third).status).toBe(499); expect(pending[2].signal.aborted).toBe(true);
    const retry = apiOfficialBeatmapSearch(req('new'), f.env, fetcher);
    await vi.waitFor(() => expect(pending).toHaveLength(4)); pending[3].complete(); expect((await retry).status).toBe(200);
  });

  it('does not start a request when it is already aborted', async () => {
    const f = fixture(); const controller = new AbortController(); controller.abort(); const fetcher = network();
    expect((await apiOfficialBeatmapSearch(req('x', undefined, controller.signal), f.env, fetcher)).status).toBe(499);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(['headers', 'body'] as const)('bounds a stalled %s phase to twelve seconds, aborts and permits retry', async phase => {
    vi.useFakeTimers(); const f = fixture(); let stuck = true; let aborted = false; let cancelled = false;
    const fetcher = network((_url, init) => {
      init.signal!.addEventListener('abort', () => { aborted = true; });
      return stuck ? phase === 'headers' ? new Promise<Response>(() => {}) : new Response(new ReadableStream({ start() {}, cancel() { cancelled = true; } })) : page();
    });
    const result = apiOfficialBeatmapSearch(req(), f.env, fetcher);
    await vi.advanceTimersByTimeAsync(12_001);
    expect((await result).status).toBe(502); expect(aborted).toBe(true); if (phase === 'body') expect(cancelled).toBe(true);
    stuck = false; expect((await apiOfficialBeatmapSearch(req(), f.env, fetcher)).status).toBe(200); expect(vi.getTimerCount()).toBe(0);
  });

  it('includes token acquisition in the total deadline and handles token failure without exposing server credentials', async () => {
    vi.useFakeTimers(); const f = fixture(); let pageAborted = false;
    const fetcher = vi.fn<typeof fetch>(async (input, init) => String(input).endsWith('/oauth/token')
      ? new Promise(resolve => setTimeout(() => resolve(Response.json({ access_token: 'server-only-token' })), 9000))
      : new Promise<Response>(() => { init!.signal!.addEventListener('abort', () => { pageAborted = true; }); }));
    const result = apiOfficialBeatmapSearch(req(), f.env, fetcher);
    await vi.advanceTimersByTimeAsync(12_001);
    expect((await result).status).toBe(502); expect(pageAborted).toBe(true); expect(vi.getTimerCount()).toBe(0);
    const failing = network(() => { throw Object.assign(new Error('test-server-only-secret'), { status: 422 }); });
    const bad = await apiOfficialBeatmapSearch(req('retry'), f.env, failing);
    expect(bad.status).toBe(502); expect(await bad.text()).not.toContain('server-only');
  });

  it.each(['declared', 'streamed', 'truncated', 'utf8'] as const)('rejects %s oversized/invalid responses and cancels reads safely', async kind => {
    const f = fixture(); let cancelled = false;
    const fetcher = network(() => kind === 'truncated' ? new Response('{"beatmapsets":[') : new Response(new ReadableStream({
      start(controller) {
        if (kind === 'utf8') { controller.enqueue(new Uint8Array([0xff])); controller.close(); }
        else if (kind === 'streamed') controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 1));
      }, cancel() { cancelled = true; },
    }), { headers: kind === 'declared' ? { 'Content-Length': String(4 * 1024 * 1024 + 1) } : {} }));
    expect((await apiOfficialBeatmapSearch(req(), f.env, fetcher)).status).toBe(502);
    if (kind === 'declared' || kind === 'streamed') expect(cancelled).toBe(true);
  });

  it('honors cross-query upstream Retry-After cooldown while retaining successful cached pages', async () => {
    vi.useFakeTimers(); const f = fixture(); let limited = false;
    const fetcher = network(() => limited ? new Response('private upstream body', { status: 429, headers: { 'Retry-After': '120' } }) : page());
    await apiOfficialBeatmapSearch(req('cached'), f.env, fetcher); limited = true;
    const denied = await apiOfficialBeatmapSearch(req('one'), f.env, fetcher);
    expect(denied.status).toBe(429); expect(denied.headers.get('Retry-After')).toBe('120');
    expect((await apiOfficialBeatmapSearch(req('cached'), f.env, fetcher)).status).toBe(200);
    await vi.advanceTimersByTimeAsync(60_000);
    const waiting = await apiOfficialBeatmapSearch(req('two'), f.env, fetcher);
    expect(waiting.headers.get('Retry-After')).toBe('60'); expect(fetcher).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(60_001); limited = false;
    expect((await apiOfficialBeatmapSearch(req('two'), f.env, fetcher)).status).toBe(200);
  });

  it('applies cooldown to token endpoint 429 errors and safely retries afterward', async () => {
    vi.useFakeTimers(); const f = fixture(); let limited = true;
    const fetcher = vi.fn<typeof fetch>(async input => String(input).endsWith('/oauth/token')
      ? limited ? new Response('test-server-only-secret', { status: 429, headers: { 'Retry-After': '75' } }) : Response.json({ access_token: 'safe' })
      : page());
    const denied = await apiOfficialBeatmapSearch(req(), f.env, fetcher);
    expect(denied.status).toBe(429); expect(denied.headers.get('Retry-After')).toBe('75'); expect(await denied.text()).not.toContain('server-only');
    expect((await apiOfficialBeatmapSearch(req('other'), f.env, fetcher)).status).toBe(429); expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(75_001); limited = false;
    expect((await apiOfficialBeatmapSearch(req(), f.env, fetcher)).status).toBe(200);
  });

  it('enforces per-IP quota even for cache hits and a separate 45/minute upstream miss budget without content writes', async () => {
    const f = fixture(); Object.assign(f.env, { RATE_LIMITS: 'on', RATE_LIMIT_SEARCH: '1' }); vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const fetcher = network();
    expect((await apiOfficialBeatmapSearch(req(), f.env, fetcher)).status).toBe(200);
    expect((await apiOfficialBeatmapSearch(req(), f.env, fetcher)).status).toBe(429); expect(fetcher).toHaveBeenCalledTimes(2);
    const globalFixture = fixture(); Object.assign(globalFixture.env, { RATE_LIMITS: 'on', RATE_LIMIT_SEARCH: '100' });
    const prepare = vi.spyOn(globalFixture.env.DB, 'prepare'); const globalFetcher = network();
    for (let index = 0; index < 45; index++) expect((await apiOfficialBeatmapSearch(req('q' + index, undefined, undefined, '192.0.2.' + (index + 2)), globalFixture.env, globalFetcher)).status).toBe(200);
    const over = await apiOfficialBeatmapSearch(req('q45', undefined, undefined, '192.0.2.99'), globalFixture.env, globalFetcher);
    expect(over.status).toBe(429); expect(globalFetcher).toHaveBeenCalledTimes(46);
    expect(prepare.mock.calls.every(([sql]) => /rate_limits/.test(String(sql)))).toBe(true);
    expect(globalFixture.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'osu_%'").all()).toEqual([]);
  });
});
