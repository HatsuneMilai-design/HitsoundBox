import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiUserBeatmaps, apiUserBeatmapCounts } from '../../cloud/src/profileBeatmaps';
import { getClientToken } from '../../cloud/src/beatmapInfo';
import { quotaFixture } from './quotaFixture';

const fixtures: ReturnType<typeof quotaFixture>[] = [];
function fixture() {
  const f = quotaFixture(); fixtures.push(f);
  f.sqlite.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY, osu_id INTEGER UNIQUE, is_system_user INTEGER DEFAULT 0);
    INSERT INTO users VALUES(1,101,0),(2,202,0),(3,303,1);`);
  Object.assign(f.env, { RATE_LIMITS: 'off', OSU_CLIENT_ID: 'test-client', OSU_CLIENT_SECRET: 'test-secret' });
  return f;
}
const req = (query = 'type=ranked', id = '101') => new Request(`https://local/api/users/${id}/beatmaps?${query}`);
const set = (id = 7, patch: Record<string, unknown> = {}) => ({
  id, user_id: 101, status: 'ranked', title: 'Song', artist: 'Artist', creator: 'Mapper', bpm: 180,
  beatmaps: [
    { id: id * 100 + 1, beatmapset_id: id, mode: 'osu', version: 'Easy', difficulty_rating: 2 },
    { id: id * 100 + 2, beatmapset_id: id, mode: 'osu', version: 'Insane', difficulty_rating: 5 },
    { id: id * 100 + 3, beatmapset_id: id, mode: 'taiko', version: 'Oni', difficulty_rating: 8 },
    { id: id * 100 + 4, beatmapset_id: 9999, mode: 'osu', version: 'Wrong set', difficulty_rating: 99 },
  ], ...patch,
});
function network(handler: (url: URL) => Response | Promise<Response>) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    return url.pathname === '/oauth/token' ? Response.json({ access_token: 'token', expires_in: 3600 }) : handler(url);
  }) as ReturnType<typeof vi.fn<typeof fetch>>;
}
afterEach(() => { for (const f of fixtures.splice(0)) f.sqlite.close(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('registered profile works', () => {
  it('returns only exact ranked status and official set uploader with no recommendation identity', async () => {
    const f = fixture(); const fetcher = network(() => Response.json([
      set(), set(8, { status: 'approved' }), set(9, { status: 'pending' }),
      set(10, { user_id: 202, creator: 'Mapper' }),
    ]));
    const res = await apiUserBeatmaps(req(), f.env, '101', fetcher);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ beatmaps: [{
      beatmapset_id: 7, beatmap_id: 702, osu_url: 'https://osu.ppy.sh/beatmapsets/7',
      title: 'Song', artist: 'Artist', mapper: 'Mapper', difficulty: 'Insane', stars: 5, bpm: 180,
      background: 'https://assets.ppy.sh/beatmaps/7/covers/card.jpg', preview_url: 'https://b.ppy.sh/preview/7.mp3',
      status: 'ranked', map_status: 'ranked',
      difficulties: [
        { id: 701, version: 'Easy', stars: 2, mode: 'osu', bpm: 180, length_seconds: null },
        { id: 702, version: 'Insane', stars: 5, mode: 'osu', bpm: 180, length_seconds: null },
        { id: 703, version: 'Oni', stars: 8, mode: 'taiko', bpm: 180, length_seconds: null },
      ],
    }], nextOffset: null });
    expect(fetcher.mock.calls.at(-1)?.[0]).toBe('https://osu.ppy.sh/api/v2/users/101/beatmapsets/ranked?limit=12&offset=0');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=60');
  });

  it('uses a separate graveyard endpoint and preserves nullable metadata without invented values', async () => {
    const f = fixture(); const fetcher = network(url => {
      expect(url.pathname).toBe('/api/v2/users/101/beatmapsets/graveyard');
      return Response.json([set(11, { status: 'graveyard', title: null, artist: null, creator: null, bpm: '180', beatmaps: [] }), set()]);
    });
    expect(await (await apiUserBeatmaps(req('type=graveyard'), f.env, '101', fetcher)).json()).toMatchObject({
      beatmaps: [{ beatmapset_id: 11, beatmap_id: null, title: null, artist: null, mapper: null, difficulty: null, stars: null, bpm: null, status: 'graveyard' }], nextOffset: null,
    });
  });

  it('uses the pending endpoint and accepts pending, wip, and qualified maps owned by the user', async () => {
    const f = fixture(); const fetcher = network(url => {
      expect(url.pathname).toBe('/api/v2/users/101/beatmapsets/pending');
      return Response.json([
        set(21, { status: 'pending' }),
        set(22, { status: 'wip' }),
        set(23, { status: 'qualified' }),
        set(24, { status: 'ranked' }),
        set(25, { status: 'graveyard' }),
        set(26, { status: 'pending', user_id: 202 }),
      ]);
    });
    const body = await (await apiUserBeatmaps(req('type=pending'), f.env, '101', fetcher)).json();
    expect(body.beatmaps.map((b: { beatmapset_id: number; status: string }) => [b.beatmapset_id, b.status])).toEqual([
      [21, 'pending'],
      [22, 'pending'],
      [23, 'pending'],
    ]);
    expect(body.nextOffset).toBeNull();
  });

  it('fetches guest beatmapsets across statuses, marks guest difficulties, and does not overwrite owner catalog', async () => {
    const f = fixture();
    const fetcher = network(url => {
      expect(url.pathname).toBe('/api/v2/users/101/beatmapsets/guest');
      return Response.json([
        set(31, {
          user_id: 202,
          creator: 'HostMapper',
          status: 'loved',
          beatmaps: [
            { id: 3101, beatmapset_id: 31, mode: 'osu', version: "101's Collab", difficulty_rating: 4.5, user_id: 101, total_length: 184, bpm: 170 },
            { id: 3102, beatmapset_id: 31, mode: 'osu', version: "Host's Extra", difficulty_rating: 6.2, user_id: 202, total_length: 190 },
            { id: 3103, beatmapset_id: 31, mode: 'taiko', version: 'Taiko Guest', difficulty_rating: 3.9, owners: [{ id: 101 }], hit_length: 150 },
          ],
        }),
        set(32, { user_id: 101, status: 'ranked' }),
      ]);
    });
    const res = await apiUserBeatmaps(req('type=guest'), f.env, '101', fetcher);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      beatmaps: [{
        beatmapset_id: 31,
        beatmap_id: 3101,
        osu_url: 'https://osu.ppy.sh/beatmapsets/31',
        title: 'Song',
        artist: 'Artist',
        mapper: 'HostMapper',
        difficulty: "101's Collab",
        stars: 4.5,
        bpm: 180,
        background: 'https://assets.ppy.sh/beatmaps/31/covers/card.jpg',
        preview_url: 'https://b.ppy.sh/preview/31.mp3',
        status: 'guest',
        map_status: 'loved',
        difficulties: [
          { id: 3101, version: "101's Collab", stars: 4.5, mode: 'osu', bpm: 170, length_seconds: 184, is_guest: true },
          { id: 3102, version: "Host's Extra", stars: 6.2, mode: 'osu', bpm: 180, length_seconds: 190 },
          { id: 3103, version: 'Taiko Guest', stars: 3.9, mode: 'taiko', bpm: 180, length_seconds: 150, is_guest: true },
        ],
      }],
      nextOffset: null,
    });
    const row = f.sqlite.prepare("SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type='table' AND name='osu_profile_beatmaps'").get() as { cnt: number };
    if (row.cnt > 0) {
      const stored = f.sqlite.prepare('SELECT COUNT(*) AS cnt FROM osu_profile_beatmaps WHERE beatmapset_id=31').get() as { cnt: number };
      expect(stored.cnt).toBe(0);
    }
  });

  it('advances by the raw upstream page despite owner/status filtering and duplicates', async () => {
    const f = fixture(); const fetcher = network(url => {
      if (url.searchParams.get('offset') === '0') return Response.json(Array.from({ length: 12 }, (_, i) => set(i + 1, { status: 'approved' })));
      return Response.json([set(77), set(77)]);
    });
    expect(await (await apiUserBeatmaps(req(), f.env, '101', fetcher)).json()).toEqual({ beatmaps: [], nextOffset: 12 });
    const page = await (await apiUserBeatmaps(req('type=ranked&offset=12'), f.env, '101', fetcher)).json();
    expect(page.beatmaps).toHaveLength(1); expect(page.nextOffset).toBeNull(); expect(page.beatmaps[0].beatmapset_id).toBe(77);
  });

  it.each(['type=other', '', 'type=ranked&offset=-1', 'type=ranked&offset=1', 'type=ranked&offset=12.0',
    'type=ranked&offset=1e2', 'type=ranked&offset=120012', 'type=ranked&offset=9007199254740992',
    'type=ranked&offset=', 'type=ranked&type=graveyard', 'type=ranked&offset=0&offset=12'])('rejects malformed pagination before upstream: %s', async query => {
    const f = fixture(); const fetcher = network(() => Response.json([]));
    expect((await apiUserBeatmaps(req(query), f.env, '101', fetcher)).status).toBe(422);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(['0', '-1', '101x', '1e2', '9007199254740992', '999', '303'])('rejects invalid, unregistered, or system users: %s', async id => {
    const f = fixture(); const fetcher = network(() => Response.json([]));
    expect((await apiUserBeatmaps(req('type=ranked', id), f.env, id, fetcher)).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('caches successful pages but still checks current local registration', async () => {
    const f = fixture(); const fetcher = network(() => Response.json([set()]));
    await apiUserBeatmaps(req(), f.env, '101', fetcher); await apiUserBeatmaps(req(), f.env, '101', fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
    f.sqlite.exec('DELETE FROM users WHERE osu_id=101');
    expect((await apiUserBeatmaps(req(), f.env, '101', fetcher)).status).toBe(404);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('expires the five-minute page cache and keeps account/type/page keys independent', async () => {
    vi.useFakeTimers(); const f = fixture(); const fetcher = network(() => Response.json([]));
    for (const [id, query] of [['101', 'type=ranked'], ['101', 'type=pending'], ['101', 'type=guest'], ['101', 'type=graveyard'], ['101', 'type=ranked&offset=12'], ['202', 'type=ranked']]) {
      await apiUserBeatmaps(req(query, id), f.env, id, fetcher);
    }
    expect(fetcher).toHaveBeenCalledTimes(7);
    await apiUserBeatmaps(req(), f.env, '101', fetcher); expect(fetcher).toHaveBeenCalledTimes(7);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1);
    await apiUserBeatmaps(req(), f.env, '101', fetcher); expect(fetcher).toHaveBeenCalledTimes(8);
  });

  it('handles concurrent page requests independently and reuses cached resolved pages and tokens', async () => {
    const f = fixture(); const fetcher = network(() => Response.json([]));
    const responses = await Promise.all([apiUserBeatmaps(req(), f.env, '101', fetcher), apiUserBeatmaps(req(), f.env, '101', fetcher), apiUserBeatmaps(req('type=graveyard'), f.env, '101', fetcher)]);
    expect(responses.map(r => r.status)).toEqual([200, 200, 200]);
    const callsAfterWarm = fetcher.mock.calls.length;
    expect((await apiUserBeatmaps(req(), f.env, '101', fetcher)).status).toBe(200);
    expect((await apiUserBeatmaps(req('type=graveyard'), f.env, '101', fetcher)).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(callsAfterWarm);
  });

  it.each([new Response('unavailable', { status: 503 }), new Response('bad JSON'), Response.json({ beatmaps: [] }), Response.json([{}]), Response.json(Array.from({ length: 13 }, (_, i) => set(i + 1)))])('does not represent failed/malformed upstream as an empty success', async response => {
    const f = fixture(); let failed = true;
    const fetcher = network(() => failed ? response.clone() : Response.json([set()]));
    const bad = await apiUserBeatmaps(req(), f.env, '101', fetcher);
    expect(bad.status).toBe(502); expect(await bad.json()).toHaveProperty('error');
    failed = false;
    expect((await apiUserBeatmaps(req(), f.env, '101', fetcher)).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('returns service failure without OAuth configuration rather than a false empty section', async () => {
    const f = fixture(); delete f.env.OSU_CLIENT_SECRET;
    const fetcher = network(() => Response.json([]));
    expect((await apiUserBeatmaps(req(), f.env, '101', fetcher)).status).toBe(503); expect(fetcher).not.toHaveBeenCalled();
  });

  it('times out a stuck response body and allows a subsequent retry', async () => {
    vi.useFakeTimers(); const f = fixture(); let stuck = true;
    const fetcher = network(() => stuck ? new Response(new ReadableStream({ start() {} })) : Response.json([]));
    const result = apiUserBeatmaps(req(), f.env, '101', fetcher);
    await vi.advanceTimersByTimeAsync(12_001);
    expect((await result).status).toBe(502); stuck = false;
    expect((await apiUserBeatmaps(req(), f.env, '101', fetcher)).status).toBe(200);
  });

  it('applies the existing fail-closed read quota', async () => {
    const f = fixture(); Object.assign(f.env, { RATE_LIMITS: 'on', RATE_LIMIT_SEARCH: '1' });
    const fetcher = network(() => Response.json([]));
    expect((await apiUserBeatmaps(req(), f.env, '101', fetcher)).status).toBe(200);
    const denied = await apiUserBeatmaps(req(), f.env, '101', fetcher);
    expect(denied.status).toBe(429); expect(denied.headers.get('Retry-After')).toBe('60'); expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('scopes cached resolved tokens to credentials without sharing in-flight Promises across requests', async () => {
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => Response.json({ access_token: new URLSearchParams(String(init?.body)).get('client_secret'), expires_in: 3600 }));
    const first = { clientId: 'one', clientSecret: 'secret-one' };
    expect(await getClientToken(fetcher, first)).toBe('secret-one');
    expect(await getClientToken(fetcher, first)).toBe('secret-one');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await getClientToken(fetcher, { ...first, clientSecret: 'secret-two' })).toBe('secret-two');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('expires a stalled token JSON body without poisoning subsequent retries', async () => {
    vi.useFakeTimers(); let stuck = true;
    const fetcher = vi.fn<typeof fetch>(async () => stuck ? new Response(new ReadableStream({ start() {} })) : Response.json({ access_token: 'recovered', expires_in: 3600 }));
    const config = { clientId: 'stalled', clientSecret: 'test' };
    const first = getClientToken(fetcher, config).catch((error: { status: number }) => error.status);
    const duplicate = getClientToken(fetcher, config).catch((error: { status: number }) => error.status);
    await vi.advanceTimersByTimeAsync(10_001);
    expect(await Promise.all([first, duplicate])).toEqual([502, 502]); expect(fetcher).toHaveBeenCalledTimes(2);
    stuck = false;
    expect(await getClientToken(fetcher, config)).toBe('recovered'); expect(fetcher).toHaveBeenCalledTimes(3);
  });
});

describe('profile beatmap counts', () => {
  it('reads all four upstream counts and refreshes at five minutes', async () => {
    vi.useFakeTimers();
    const { env } = fixture();
    const fetcher = network(url => {
      expect(url.href).toBe('https://osu.ppy.sh/api/v2/users/101?key=id');
      return Response.json({ ranked_beatmapset_count: 0, pending_beatmapset_count: 5,
        guest_beatmapset_count: 12, graveyard_beatmapset_count: 33 });
    });
    const read = () => apiUserBeatmapCounts(req(), env, '101', fetcher);
    const first = await read();
    expect(first.headers.get('Cache-Control')).toBe('public, max-age=60');
    expect(await first.json()).toEqual({ ranked: 0, pending: 5, guest: 12, graveyard: 33 });
    vi.advanceTimersByTime(299999);
    await read();
    expect(fetcher).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    await read();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('maps missing, negative, fractional and unsafe fields to null', async () => {
    const res = await apiUserBeatmapCounts(req(), fixture().env, '101', network(() =>
      Response.json({ pending_beatmapset_count: -1, guest_beatmapset_count: 1.5,
        graveyard_beatmapset_count: Number.MAX_SAFE_INTEGER + 1 })));
    expect(await res.json()).toEqual({ ranked: null, pending: null, guest: null, graveyard: null });
  });
  it('rejects invalid, unknown and system IDs before fetching and maps upstream failures to 502', async () => {
    const { env } = fixture();
    const fetcher = network(() => new Response(null, { status: 503 }));
    for (const id of ['0', '303', '404']) expect((await apiUserBeatmapCounts(req(), env, id, fetcher)).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
    expect((await apiUserBeatmapCounts(req(), env, '101', fetcher)).status).toBe(502);
    expect((await apiUserBeatmapCounts(req(), env, '101', network(() => Response.json([])))).status).toBe(502);
  });
});
