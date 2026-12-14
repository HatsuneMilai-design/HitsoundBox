import { describe, expect, it } from 'vitest';
import { fetchBeatmapInfo, readOfficialBeatmapMetadata } from '../../cloud/src/beatmapInfo';

const config = { configured: true, clientId: 'tags-client', clientSecret: 'test-secret' };
const set = { id: 7, title: 'Song', artist: 'Artist', creator: 'Mapper', tags: 'drum and bass liquid 日本語',
  genre: { id: 10, name: '电子' }, language: { id: 5, name: '器乐' },
  beatmaps: [{ id: 70, mode: 'osu', version: 'Insane', difficulty_rating: 5 }] };

describe('official beatmap tags and classifications', () => {
  it('keeps the complete official tags and normalizes localized genre/language by stable ID', async () => {
    const fetcher: typeof fetch = async input => String(input).endsWith('/oauth/token')
      ? Response.json({ access_token: 'token', expires_in: 3600 }) : Response.json(set);
    expect(await fetchBeatmapInfo({ beatmapsetId: 7, beatmapId: 70 }, fetcher, config)).toMatchObject({
      tags: set.tags, genre_id: 10, genre: 'Electronic', language_id: 5, language: 'Instrumental', officialMetadataSource: 'osu-api',
    });
  });

  it('reads the official HTML initial JSON, preserving entities and selected difficulty', async () => {
    const official = { ...set, tags: 'r&b <music> 日本語' };
    const fetcher: typeof fetch = async () => new Response(`<script type="application/json" id='json-beatmapset'>${JSON.stringify(official)}</script>`);
    expect(await fetchBeatmapInfo({ beatmapsetId: 7, beatmapId: 70, strictBeatmap: true }, fetcher, { configured: false })).toMatchObject({
      title: 'Song', beatmapId: 70, tags: official.tags, genre: 'Electronic', language: 'Instrumental', officialMetadataSource: 'osu-html',
    });
  });

  it('rejects a mismatched set in API and HTML instead of attaching its tags to another map', async () => {
    const api: typeof fetch = async input => String(input).endsWith('/oauth/token')
      ? Response.json({ access_token: 'token' }) : Response.json({ ...set, id: 8 });
    await expect(fetchBeatmapInfo({ beatmapsetId: 7 }, api, config)).rejects.toMatchObject({ status: 502 });
    const html: typeof fetch = async () => new Response(`<script id="json-beatmapset">${JSON.stringify({ ...set, id: 8 })}</script>`);
    await expect(fetchBeatmapInfo({ beatmapsetId: 7 }, html)).rejects.toMatchObject({ status: 502 });
  });

  it.each([undefined, 0, -7, '7', Number.MAX_SAFE_INTEGER + 1])('rejects a missing or invalid official API set ID: %s', async id => {
    const fetcher: typeof fetch = async input => String(input).endsWith('/oauth/token')
      ? Response.json({ access_token: 'token' }) : Response.json({ ...set, id });
    await expect(fetchBeatmapInfo({ beatmapsetId: 7 }, fetcher, config)).rejects.toMatchObject({ status: 502 });
  });

  it('keeps a missing/invalid initial JSON as minimal OG metadata without declaring official tags fetched', async () => {
    const fetcher: typeof fetch = async () => new Response('<script id="json-beatmapset">bad JSON</script><meta property="og:title" content="Artist - Song">');
    const info = await fetchBeatmapInfo({ beatmapsetId: 7 }, fetcher);
    expect(info).toMatchObject({ title: 'Song', officialMetadataSource: null });
    expect(info).not.toHaveProperty('tags');
  });

  it('keeps explicitly empty tags, excludes unknown classifications, and never guesses genres from tags', () => {
    expect(readOfficialBeatmapMetadata({ tags: '', genre_id: 10, language_id: 5 })).toEqual({ tags: '', genre: 'Electronic', genre_id: 10, language: 'Instrumental', language_id: 5 });
    expect(readOfficialBeatmapMetadata({ tags: 'rock jazz', genre: { id: 999, name: 'Rock' }, language_id: '5' })).toEqual({ tags: 'rock jazz' });
    expect(readOfficialBeatmapMetadata({ tags: ['rock'] })).toEqual({});
  });
});
