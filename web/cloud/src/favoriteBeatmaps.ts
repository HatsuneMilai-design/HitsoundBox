/** 收藏自己的谱面元数据快照，不随原推荐删除；列表仅访问 D1，不逐卡请求 osu!。 */
import { ensureSchemaOnce } from './schemaOnce';

export const FAVORITE_BEATMAP_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS favorite_beatmap_snapshots (
    favorite_id INTEGER PRIMARY KEY REFERENCES favorites(id) ON DELETE CASCADE,
    beatmapset_id INTEGER NOT NULL,
    beatmap_id INTEGER,
    title TEXT,
    artist TEXT,
    mapper TEXT,
    difficulty TEXT,
    background TEXT,
    preview_url TEXT,
    bpm REAL,
    stars REAL,
    osu_url TEXT
  )`,
  'CREATE INDEX IF NOT EXISTS idx_recommendations_set_id ON beatmap_recommendations(beatmapset_id, id)',
] as const;

export const ensureFavoriteBeatmaps = (db: D1Database) =>
  ensureSchemaOnce(db, 'favorite-beatmap-snapshots', 1, FAVORITE_BEATMAP_SCHEMA);

export interface FavoriteBeatmapSource {
  beatmapset_id: number;
  beatmap_id: number | null;
  title: string | null;
  artist: string | null;
  mapper: string | null;
  difficulty: string | null;
  background: string | null;
  preview_url: string | null;
  bpm: number | null;
  stars: number | null;
  osu_url: string | null;
}

/** 校验请求时已读到的服务器元数据在内存中保留，避免并发删除推荐造成空快照。 */
export function favoriteBeatmapSourceStatement(db: D1Database, userId: number, targetId: string, source: FavoriteBeatmapSource) {
  return db.prepare(`INSERT OR IGNORE INTO favorite_beatmap_snapshots
    (favorite_id, beatmapset_id, beatmap_id, title, artist, mapper, difficulty, background, preview_url, bpm, stars, osu_url)
    SELECT f.id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM favorites f
    WHERE f.user_id = ? AND f.target_type = 'beatmap' AND f.target_id = ?`)
    .bind(source.beatmapset_id, source.beatmap_id ?? null, source.title ?? null, source.artist ?? null,
      source.mapper ?? null, source.difficulty ?? null, source.background ?? null, source.preview_url ?? null,
      source.bpm ?? null, source.stars ?? null, source.osu_url ?? null, userId, targetId);
}

/** 只从服务器的推荐行提取谱面数据；不复制推荐人、推荐语。 */
export function favoriteBeatmapSnapshotStatement(db: D1Database, where: string, args: (number | string)[], recommendationId?: number) {
  const recommendation = recommendationId == null
    ? 'r.id = (SELECT id FROM beatmap_recommendations WHERE beatmapset_id = CAST(f.target_id AS INTEGER) ORDER BY id DESC LIMIT 1)'
    : 'r.id = ? AND r.beatmapset_id = CAST(f.target_id AS INTEGER)';
  return db.prepare(`INSERT OR IGNORE INTO favorite_beatmap_snapshots
    (favorite_id, beatmapset_id, beatmap_id, title, artist, mapper, difficulty, background, preview_url, bpm, stars, osu_url)
    SELECT f.id, r.beatmapset_id, r.beatmap_id, r.title, r.artist, r.mapper, r.difficulty,
      r.background, r.preview_url, r.bpm, r.stars, r.osu_url
    FROM favorites f JOIN beatmap_recommendations r ON ${recommendation}
    WHERE f.target_type = 'beatmap' AND ${where}
      AND NOT EXISTS (SELECT 1 FROM favorite_beatmap_snapshots s WHERE s.favorite_id = f.id)`)
    .bind(...(recommendationId == null ? args : [recommendationId, ...args]));
}

/** 旧收藏按本人懒回填；缺少原推荐时留最小卡片，可照常试听、下载、取消。 */
export async function listFavoriteBeatmaps(db: D1Database, userId: number) {
  await ensureFavoriteBeatmaps(db);
  await favoriteBeatmapSnapshotStatement(db, 'f.user_id = ?', [userId]).run();
  const result = await db.prepare(`SELECT f.id, f.user_id, f.target_type, f.target_id, f.created_at,
    COALESCE(s.beatmapset_id, CAST(f.target_id AS INTEGER)) AS beatmapset_id,
    s.beatmap_id, s.title, s.artist, s.mapper, s.difficulty,
    COALESCE(s.background, 'https://assets.ppy.sh/beatmaps/' || CAST(f.target_id AS INTEGER) || '/covers/card.jpg') AS background,
    COALESCE(s.preview_url, 'https://b.ppy.sh/preview/' || CAST(f.target_id AS INTEGER) || '.mp3') AS preview_url,
    s.bpm, s.stars,
    COALESCE(s.osu_url, 'https://osu.ppy.sh/beatmapsets/' || CAST(f.target_id AS INTEGER)) AS osu_url
    FROM favorites f LEFT JOIN favorite_beatmap_snapshots s ON s.favorite_id = f.id
    WHERE f.user_id = ? AND f.target_type = 'beatmap'
    ORDER BY f.created_at DESC, f.id DESC LIMIT 500`).bind(userId).all();
  return result.results;
}
