/** Shared, official set metadata. A metadata row alone never makes a set publicly searchable. */
import { fetchBeatmapInfo, type OfficialBeatmapMetadata } from './beatmapInfo';
import { getOsuOAuthConfig, type Env } from './env';
import { ensureSchemaOnce } from './schemaOnce';
export { OSU_GENRES, OSU_LANGUAGES } from './beatmapInfo';

const REFRESH_MS = 30 * 24 * 60 * 60_000;
const LEASE_MS = 5 * 60_000;
const BATCH_SIZE = 8;
const positiveId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;

export const BEATMAP_METADATA_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS osu_beatmap_metadata (
    beatmapset_id INTEGER PRIMARY KEY, tags TEXT, genre TEXT, genre_id INTEGER,
    language TEXT, language_id INTEGER, fetched_from TEXT, updated_at INTEGER,
    official_metadata_complete INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL DEFAULT 0, failure_count INTEGER NOT NULL DEFAULT 0, last_error TEXT
  )`,
  'CREATE INDEX IF NOT EXISTS idx_osu_metadata_due ON osu_beatmap_metadata(next_attempt_at, beatmapset_id)',
  `CREATE TABLE IF NOT EXISTS osu_beatmap_metadata_sync (
    job_key TEXT PRIMARY KEY, lease_token TEXT NOT NULL, lease_until INTEGER NOT NULL
  )`,
  // This catalog is populated only from verified official user works, never a favorite POST body.
  `CREATE TABLE IF NOT EXISTS osu_profile_beatmaps (
    beatmapset_id INTEGER PRIMARY KEY, owner_osu_id INTEGER NOT NULL, status TEXT NOT NULL,
    beatmap_id INTEGER, title TEXT, artist TEXT, mapper TEXT, difficulty TEXT,
    stars REAL, bpm REAL, background TEXT, preview_url TEXT, osu_url TEXT, updated_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_osu_profile_owner ON osu_profile_beatmaps(owner_osu_id, status)',
] as const;

export const ensureBeatmapMetadataSchema = (db: D1Database) =>
  ensureSchemaOnce(db, 'osu-beatmap-metadata', 1, BEATMAP_METADATA_SCHEMA);

function isComplete(metadata: OfficialBeatmapMetadata) {
  return typeof metadata.tags === 'string' && typeof metadata.genre_id === 'number' && typeof metadata.language_id === 'number';
}

function metadataStatement(db: D1Database, setId: number, metadata: OfficialBeatmapMetadata, source: string, now: number) {
  const complete = isComplete(metadata) ? 1 : 0;
  return db.prepare(`INSERT INTO osu_beatmap_metadata
    (beatmapset_id,tags,genre,genre_id,language,language_id,fetched_from,updated_at,
     official_metadata_complete,next_attempt_at,failure_count,last_error)
    VALUES(?,?,?,?,?,?,?,?,?,?,0,NULL)
    ON CONFLICT(beatmapset_id) DO UPDATE SET
      tags=COALESCE(excluded.tags,osu_beatmap_metadata.tags),
      genre=COALESCE(excluded.genre,osu_beatmap_metadata.genre),
      genre_id=COALESCE(excluded.genre_id,osu_beatmap_metadata.genre_id),
      language=COALESCE(excluded.language,osu_beatmap_metadata.language),
      language_id=COALESCE(excluded.language_id,osu_beatmap_metadata.language_id),
      fetched_from=CASE WHEN excluded.official_metadata_complete=1 OR osu_beatmap_metadata.official_metadata_complete=0
        THEN excluded.fetched_from ELSE osu_beatmap_metadata.fetched_from END,
      updated_at=CASE WHEN excluded.official_metadata_complete=1 OR osu_beatmap_metadata.official_metadata_complete=0
        THEN excluded.updated_at ELSE osu_beatmap_metadata.updated_at END,
      official_metadata_complete=MAX(osu_beatmap_metadata.official_metadata_complete,excluded.official_metadata_complete),
      next_attempt_at=CASE WHEN excluded.official_metadata_complete=1 THEN excluded.next_attempt_at ELSE osu_beatmap_metadata.next_attempt_at END,
      failure_count=CASE WHEN excluded.official_metadata_complete=1 THEN 0 ELSE osu_beatmap_metadata.failure_count END,
      last_error=CASE WHEN excluded.official_metadata_complete=1 THEN NULL ELSE osu_beatmap_metadata.last_error END`)
    .bind(setId, metadata.tags ?? null, metadata.genre ?? null, metadata.genre_id ?? null,
      metadata.language ?? null, metadata.language_id ?? null, source, now, complete, complete ? now + REFRESH_MS : 0);
}

/** Internal server-only helper: metadata must have been parsed from an official response. */
export async function storeOfficialBeatmapMetadata(
  db: D1Database, setId: number, metadata: OfficialBeatmapMetadata, source: 'osu-api' | 'osu-html' | 'osu-api-list',
) {
  if (!positiveId(setId)) return;
  await ensureBeatmapMetadataSchema(db);
  await metadataStatement(db, setId, metadata, source, Date.now()).run();
}

interface OfficialProfileBeatmap extends OfficialBeatmapMetadata {
  beatmapset_id: number; beatmap_id: number | null; status: 'ranked' | 'pending' | 'graveyard';
  title: string | null; artist: string | null; mapper: string | null; difficulty: string | null;
  stars: number | null; bpm: number | null; background: string | null; preview_url: string | null; osu_url: string;
}

/** Called only after the official user-list response's owner and status have been checked. */
export async function recordOfficialProfileBeatmaps(db: D1Database, ownerOsuId: number, beatmaps: readonly OfficialProfileBeatmap[]) {
  if (!positiveId(ownerOsuId) || !beatmaps.length) return;
  await ensureBeatmapMetadataSchema(db);
  const now = Date.now();
  await db.batch(beatmaps.flatMap(b => [
    db.prepare(`INSERT INTO osu_profile_beatmaps
      (beatmapset_id,owner_osu_id,status,beatmap_id,title,artist,mapper,difficulty,stars,bpm,background,preview_url,osu_url,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(beatmapset_id) DO UPDATE SET
      owner_osu_id=excluded.owner_osu_id,status=excluded.status,beatmap_id=excluded.beatmap_id,
      title=excluded.title,artist=excluded.artist,mapper=excluded.mapper,difficulty=excluded.difficulty,
      stars=excluded.stars,bpm=excluded.bpm,background=excluded.background,preview_url=excluded.preview_url,
      osu_url=excluded.osu_url,updated_at=excluded.updated_at`)
      .bind(b.beatmapset_id, ownerOsuId, b.status, b.beatmap_id, b.title, b.artist, b.mapper, b.difficulty,
        b.stars, b.bpm, b.background, b.preview_url, b.osu_url, now),
    metadataStatement(db, b.beatmapset_id, b, 'osu-api-list', now),
  ]));
}

async function seedKnownSets(db: D1Database) {
  const tables = await db.prepare(`SELECT name FROM sqlite_master WHERE type='table'
    AND name IN ('beatmap_recommendations','favorite_beatmap_snapshots','favorites')`).all<{ name: string }>();
  const names = new Set((tables.results ?? []).map(t => t.name));
  const sources = ['SELECT beatmapset_id FROM osu_profile_beatmaps'];
  if (names.has('beatmap_recommendations')) sources.push('SELECT beatmapset_id FROM beatmap_recommendations');
  if (names.has('favorite_beatmap_snapshots')) sources.push('SELECT beatmapset_id FROM favorite_beatmap_snapshots');
  if (names.has('favorites')) sources.push(`SELECT CAST(target_id AS INTEGER) AS beatmapset_id FROM favorites
    WHERE target_type='beatmap' AND target_id GLOB '[1-9]*' AND target_id NOT GLOB '*[^0-9]*'`);
  await db.prepare(`INSERT OR IGNORE INTO osu_beatmap_metadata(beatmapset_id)
    SELECT beatmapset_id FROM (${sources.join(' UNION ')}) WHERE beatmapset_id>0 AND beatmapset_id<=9007199254740991`).run();
}

export interface MetadataBackfillResult { attempted: number; succeeded: number; failed: number; skipped: boolean }

/** Small resumable batch for cron: no per-search upstream requests and no full-osu crawl. */
export async function backfillBeatmapMetadata(env: Env, fetchImpl: typeof fetch = fetch): Promise<MetadataBackfillResult> {
  const db = env.DB;
  const result: MetadataBackfillResult = { attempted: 0, succeeded: 0, failed: 0, skipped: false };
  await ensureBeatmapMetadataSchema(db);
  const token = crypto.randomUUID();
  const now = Date.now();
  await db.prepare(`INSERT INTO osu_beatmap_metadata_sync(job_key,lease_token,lease_until) VALUES('backfill',?,?)
    ON CONFLICT(job_key) DO UPDATE SET lease_token=excluded.lease_token,lease_until=excluded.lease_until
    WHERE osu_beatmap_metadata_sync.lease_until<=?`).bind(token, now + LEASE_MS, now).run();
  const lease = await db.prepare("SELECT lease_token FROM osu_beatmap_metadata_sync WHERE job_key='backfill'").first<{ lease_token: string }>();
  if (lease?.lease_token !== token) return { ...result, skipped: true };
  let pauseUntil = 0;
  try {
    await seedKnownSets(db);
    const rows = await db.prepare(`SELECT beatmapset_id,failure_count FROM osu_beatmap_metadata
      WHERE next_attempt_at<=? ORDER BY official_metadata_complete ASC,next_attempt_at ASC,beatmapset_id ASC LIMIT ?`)
      .bind(now, BATCH_SIZE).all<{ beatmapset_id: number; failure_count: number }>();
    for (const row of rows.results ?? []) {
      if (result.attempted) await new Promise(resolve => setTimeout(resolve, 1_000));
      // Renew before each bounded request. A different owner must never keep processing this batch.
      await db.prepare("UPDATE osu_beatmap_metadata_sync SET lease_until=? WHERE job_key='backfill' AND lease_token=?")
        .bind(Date.now() + LEASE_MS, token).run();
      const owner = await db.prepare("SELECT lease_token FROM osu_beatmap_metadata_sync WHERE job_key='backfill'").first<{ lease_token: string }>();
      if (owner?.lease_token !== token) break;
      result.attempted++;
      try {
        const info = await fetchBeatmapInfo({ beatmapsetId: row.beatmapset_id, beatmapId: null }, fetchImpl, getOsuOAuthConfig(env));
        if (!info.officialMetadataSource || !isComplete(info)) throw new Error('incomplete official metadata');
        await storeOfficialBeatmapMetadata(db, row.beatmapset_id, info, info.officialMetadataSource);
        result.succeeded++;
      } catch (error) {
        result.failed++;
        const failure = error as { upstreamStatus?: number; retryAfterMs?: number };
        const delay = Math.max(Math.min(60_000 * 2 ** Math.min(row.failure_count, 10), 24 * 60 * 60_000), failure.retryAfterMs ?? 0);
        // Persist only a safe category/status, never raw errors containing credentials or response bodies.
        await db.prepare(`UPDATE osu_beatmap_metadata SET failure_count=failure_count+1,next_attempt_at=?,last_error=? WHERE beatmapset_id=?`)
          .bind(Date.now() + delay, failure.upstreamStatus ? `osu HTTP ${failure.upstreamStatus}` : 'official metadata unavailable', row.beatmapset_id).run();
        if (failure.upstreamStatus === 429) { pauseUntil = Date.now() + Math.max(delay, 60_000); break; }
      }
    }
  } finally {
    await db.prepare("UPDATE osu_beatmap_metadata_sync SET lease_token='',lease_until=? WHERE job_key='backfill' AND lease_token=?")
      .bind(pauseUntil, token).run();
  }
  return result;
}
