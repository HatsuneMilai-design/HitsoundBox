import { afterEach, describe, expect, it, vi } from 'vitest';
import { backfillBeatmapMetadata, ensureBeatmapMetadataSchema, storeOfficialBeatmapMetadata } from '../../cloud/src/beatmapMetadata';
import { apiUserBeatmaps } from '../../cloud/src/profileBeatmaps';
import { getRecommendation, listRecommendations } from '../../cloud/src/db';
import { quotaFixture } from './quotaFixture';

const fixtures: ReturnType<typeof quotaFixture>[] = [];
function fixture() {
  const f = quotaFixture(); fixtures.push(f);
  f.sqlite.exec(`CREATE TABLE beatmap_recommendations(id INTEGER PRIMARY KEY,beatmapset_id INTEGER);
    CREATE TABLE favorite_beatmap_snapshots(favorite_id INTEGER PRIMARY KEY,beatmapset_id INTEGER,tags TEXT);
    CREATE TABLE favorites(id INTEGER PRIMARY KEY,target_type TEXT,target_id TEXT);
    CREATE TABLE users(id INTEGER PRIMARY KEY,osu_id INTEGER,is_system_user INTEGER DEFAULT 0);`);
  Object.assign(f.env, { OSU_CLIENT_ID: 'tags-client', OSU_CLIENT_SECRET: 'test-secret', RATE_LIMITS: 'off' });
  return f;
}
const official = (id: number) => ({ id, user_id: 101, status: 'ranked', title: `Song ${id}`, artist: 'Artist', creator: 'Mapper',
  tags: 'liquid drum and bass', genre_id: 10, language_id: 5, beatmaps: [] });
function network(handler: (id: number, signal: AbortSignal) => Response | Promise<Response>) {
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    return url.pathname === '/oauth/token' ? Response.json({ access_token: 'token', expires_in: 3600 })
      : handler(Number(url.pathname.split('/').at(-1)), init!.signal!);
  });
}
afterEach(() => { for (const f of fixtures.splice(0)) f.sqlite.close(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('persistent official metadata', () => {
  it('keeps existing recommendations readable if the optional metadata schema cannot be written', async () => {
    const f = fixture();
    f.sqlite.exec(`ALTER TABLE users ADD COLUMN username TEXT; ALTER TABLE users ADD COLUMN avatar TEXT;
      ALTER TABLE beatmap_recommendations ADD COLUMN user_id INTEGER; ALTER TABLE beatmap_recommendations ADD COLUMN created_at TEXT;
      INSERT INTO users VALUES(1,101,0,'Player','avatar'); INSERT INTO beatmap_recommendations VALUES(1,7,1,'2026-11-05');`);
    const db = { ...f.env.DB, prepare(sql: string) {
      if (sql.includes('CREATE TABLE IF NOT EXISTS schema_meta')) throw new Error('schema write unavailable');
      return f.env.DB.prepare(sql);
    } } as D1Database;
    expect(await getRecommendation(db, 1)).toMatchObject({ id: 1, beatmapset_id: 7, owner_username: 'Player' });
    expect(await listRecommendations(db)).toMatchObject([{ id: 1, beatmapset_id: 7 }]);
    expect(f.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='osu_beatmap_metadata'").get()).toBeUndefined();
  });

  it('creates its schema once and does not let partial official listings erase completed detail metadata', async () => {
    const f = fixture();
    await Promise.all([ensureBeatmapMetadataSchema(f.env.DB), ensureBeatmapMetadataSchema(f.env.DB)]);
    await storeOfficialBeatmapMetadata(f.env.DB, 7, { tags: '', genre: 'Electronic', genre_id: 10, language: 'Instrumental', language_id: 5 }, 'osu-api');
    const before = f.sqlite.prepare('SELECT * FROM osu_beatmap_metadata').get();
    await storeOfficialBeatmapMetadata(f.env.DB, 7, {}, 'osu-api-list');
    expect(f.sqlite.prepare('SELECT * FROM osu_beatmap_metadata').get()).toEqual(before);
    expect(before).toMatchObject({ tags: '', genre: 'Electronic', official_metadata_complete: 1, failure_count: 0, fetched_from: 'osu-api' });
  });

  it('backfills distinct recommendation and favorite IDs, including old favorite targets, with >=1 second between sets', async () => {
    vi.useFakeTimers(); const f = fixture();
    f.sqlite.exec(`INSERT INTO beatmap_recommendations VALUES(1,7),(2,7);
      INSERT INTO favorite_beatmap_snapshots VALUES(1,8,'forged rock');
      INSERT INTO favorites VALUES(1,'beatmap','9'),(2,'beatmap','9garbage'),(3,'library','10');`);
    const times: number[] = [];
    const fetcher = network(id => { times.push(Date.now()); return Response.json(official(id)); });
    const work = backfillBeatmapMetadata(f.env, fetcher);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await work).toEqual({ attempted: 3, succeeded: 3, failed: 0, skipped: false });
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(1000); expect(times[2] - times[1]).toBeGreaterThanOrEqual(1000);
    expect(f.sqlite.prepare('SELECT beatmapset_id,tags FROM osu_beatmap_metadata ORDER BY beatmapset_id').all()).toEqual([
      { beatmapset_id: 7, tags: 'liquid drum and bass' }, { beatmapset_id: 8, tags: 'liquid drum and bass' }, { beatmapset_id: 9, tags: 'liquid drum and bass' },
    ]);
    expect(await backfillBeatmapMetadata(f.env, fetcher)).toMatchObject({ attempted: 0 });
  });

  it('bounds each scheduled batch to eight and leaves the remaining IDs resumable', async () => {
    vi.useFakeTimers(); const f = fixture();
    for (let id = 1; id <= 9; id++) f.sqlite.prepare('INSERT INTO beatmap_recommendations VALUES(?,?)').run(id, id);
    const fetcher = network(id => Response.json(official(id)));
    const work = backfillBeatmapMetadata(f.env, fetcher); await vi.advanceTimersByTimeAsync(8_000);
    expect(await work).toMatchObject({ attempted: 8, succeeded: 8 });
    expect(await backfillBeatmapMetadata(f.env, fetcher)).toMatchObject({ attempted: 1, succeeded: 1 });
  });

  it('holds a cross-run lease, survives a body timeout, and retries the failed item after persistent backoff', async () => {
    vi.useFakeTimers(); const f = fixture(); f.sqlite.exec('INSERT INTO beatmap_recommendations VALUES(1,7)');
    let stuck = true; let aborted = false;
    const fetcher = network((id, signal) => stuck ? new Response(new ReadableStream({ start(controller) {
      signal.addEventListener('abort', () => { aborted = true; controller.error(new Error('aborted')); });
    } })) : Response.json(official(id)));
    const work = backfillBeatmapMetadata(f.env, fetcher); await vi.advanceTimersByTimeAsync(1);
    expect(await backfillBeatmapMetadata(f.env, fetcher)).toMatchObject({ skipped: true, attempted: 0 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await work).toMatchObject({ failed: 1 }); expect(aborted).toBe(true);
    expect(f.sqlite.prepare('SELECT failure_count,last_error FROM osu_beatmap_metadata').get()).toEqual({ failure_count: 1, last_error: 'official metadata unavailable' });
    expect(await backfillBeatmapMetadata(f.env, fetcher)).toMatchObject({ attempted: 0 });
    stuck = false; await vi.advanceTimersByTimeAsync(60_000);
    expect(await backfillBeatmapMetadata(f.env, fetcher)).toMatchObject({ succeeded: 1 });
    expect(f.sqlite.prepare('SELECT failure_count,last_error FROM osu_beatmap_metadata').get()).toEqual({ failure_count: 0, last_error: null });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('honors upstream Retry-After and stops the batch on 429 without hammering subsequent maps', async () => {
    vi.useFakeTimers(); const f = fixture(); f.sqlite.exec('INSERT INTO beatmap_recommendations VALUES(1,7),(2,8)');
    const fetcher = network(() => new Response('limited', { status: 429, headers: { 'Retry-After': '120' } }));
    const start = Date.now();
    expect(await backfillBeatmapMetadata(f.env, fetcher)).toMatchObject({ attempted: 1, failed: 1 });
    expect(f.sqlite.prepare('SELECT next_attempt_at,last_error FROM osu_beatmap_metadata WHERE beatmapset_id=7').get()).toEqual({ next_attempt_at: start + 120_000, last_error: 'osu HTTP 429' });
    expect(await backfillBeatmapMetadata(f.env, fetcher)).toMatchObject({ skipped: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('does not claim OG-only pages have fetched official tags', async () => {
    const f = fixture(); delete f.env.OSU_CLIENT_SECRET; f.sqlite.exec('INSERT INTO beatmap_recommendations VALUES(1,7)');
    const fetcher: typeof fetch = async () => new Response('<meta property="og:title" content="Artist - Song">');
    expect(await backfillBeatmapMetadata(f.env, fetcher)).toMatchObject({ failed: 1, succeeded: 0 });
    expect(f.sqlite.prepare('SELECT tags,official_metadata_complete FROM osu_beatmap_metadata').get()).toEqual({ tags: null, official_metadata_complete: 0 });
  });

  it('persists only verified owner/status works from official profile lists, without creating recommendations', async () => {
    const f = fixture(); f.sqlite.exec('INSERT INTO users VALUES(1,101,0)');
    const fetcher: typeof fetch = async input => String(input).endsWith('/oauth/token') ? Response.json({ access_token: 'token' })
      : Response.json([official(7), { ...official(8), user_id: 202 }, { ...official(9), status: 'pending' }]);
    const response = await apiUserBeatmaps(new Request('https://local/api/users/101/beatmaps?type=ranked'), f.env, '101', fetcher);
    expect(response.status).toBe(200);
    expect(f.sqlite.prepare('SELECT beatmapset_id,owner_osu_id,title,status FROM osu_profile_beatmaps').all()).toEqual([
      { beatmapset_id: 7, owner_osu_id: 101, title: 'Song 7', status: 'ranked' },
    ]);
    expect(f.sqlite.prepare('SELECT tags,genre FROM osu_beatmap_metadata').get()).toEqual({ tags: 'liquid drum and bass', genre: 'Electronic' });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS c FROM beatmap_recommendations').get()).toEqual({ c: 0 });
  });
});
