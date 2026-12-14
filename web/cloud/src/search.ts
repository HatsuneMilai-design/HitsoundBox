/**
 * search.ts — server/search.mjs 的 D1 异步移植（Phase E 全局搜索 + Phase H1 过滤）。
 *
 * buildSearchQueries 保持纯函数（返回 { sql, args }，便于测试）；
 * searchAll 改为 async，首参 db。路由层在 worker.ts。
 */
import { queryAll } from './db';
import { fileCountSql } from './fileCounts';
import { publicLibrarySql } from './publicLibraryPolicy';
import { ensureBeatmapMetadataSchema } from './beatmapMetadata';
import { ensureFavoriteBeatmaps } from './favoriteBeatmaps';

/** Escape LIKE metacharacters (with ESCAPE '\'). */
export function escapeLike(q: string) {
  return q.replace(/[\\%_]/g, (c) => '\\' + c);
}

const EMPTY = { files: [], libraries: [], users: [] };

type SqlPair = { sql: string; args: (string | number)[] };

const searchIndexAvailability = new WeakMap<D1Database, { ready: boolean; checkedAt: number }>();
const fileSearchPopularity = new WeakMap<D1Database, Map<string,{useIndex:boolean; until:number}>>();

function searchIndexTokens(q: string): string[] {
  return [...new Set(q.trim().split(/\s+/).slice(0,5))]
    .filter(word=>!word.includes('\0') && Array.from(word).length>=3)
    .sort((a,b)=>b.length-a.length);
}
const quotedPhrase = (token:string) => '"' + token.replace(/"/g,'""') + '"';

async function hasFileSearchIndex(db: D1Database): Promise<boolean> {
  const cached = searchIndexAvailability.get(db);
  if (cached && (cached.ready || Date.now() - cached.checkedAt < 60_000)) return cached.ready;
  const row = await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('sound_file_search','sound_tag_search')").first<{ n: number }>();
  const ready = row?.n === 2;
  searchIndexAvailability.set(db, { ready, checkedAt: Date.now() });
  return ready;
}

async function useFileSearchIndex(db: D1Database, token:string) {
  if (!await hasFileSearchIndex(db)) return false;
  let estimates = fileSearchPopularity.get(db);
  if (!estimates) fileSearchPopularity.set(db, estimates=new Map());
  const now = Date.now(), cached = estimates.get(token);
  if (cached && cached.until > now) return cached.useIndex;
  // For ubiquitous terms, building a union of nearly every row is slower than the original
  // query. Walk at most 1025 postings per index and cache only the plan choice, never results.
  const phrase = quotedPhrase(token);
  const broad = await db.prepare(`SELECT
    EXISTS(SELECT 1 FROM sound_file_search WHERE sound_file_search MATCH ? LIMIT 1 OFFSET 1024)
    OR EXISTS(SELECT 1 FROM sound_tag_search WHERE sound_tag_search MATCH ? LIMIT 1 OFFSET 1024) AS broad`)
    .bind(phrase,phrase).first<{broad:number}>();
  if (estimates.size>=128) estimates.delete(estimates.keys().next().value!);
  const useIndex = !broad?.broad;
  estimates.set(token,{useIndex,until:now+60_000});
  return useIndex;
}

// 官网曲风保持原值；中文常用称呼只扩展搜索，不替谱面推断额外曲风。
const BEATMAP_ALIASES: Record<string, { field: 'genre' | 'language'; value: string }> = {};
for (const [value, aliases] of [
  ['Video Game', ['游戏', '游戏音乐', '遊戲', '电子游戏', '電子遊戲']], ['Anime', ['动漫', '动画', '動漫', '動畫']],
  ['Rock', ['摇滚', '搖滾']], ['Pop', ['流行']], ['Other', ['其他']],
  ['Novelty', ['新奇']], ['Hip Hop', ['嘻哈', '说唱', '說唱', 'hiphop', 'hip-hop']],
  ['Electronic', ['电子', '电子乐', '電子', '電子樂']], ['Metal', ['金属', '金屬']],
  ['Classical', ['古典']], ['Folk', ['民谣', '民謠']], ['Jazz', ['爵士']],
  ['Unspecified', ['未指定']],
] as const) for (const alias of aliases) BEATMAP_ALIASES[alias] = { field: 'genre', value };
for (const [value, aliases] of [
  ['English', ['英语', '英文']], ['Japanese', ['日语', '日文']], ['Chinese', ['中文', '汉语', '漢語']],
  ['Instrumental', ['纯音乐', '器乐', '純音樂']], ['Korean', ['韩语', '韩文', '韓語']],
  ['French', ['法语']], ['German', ['德语']], ['Spanish', ['西班牙语']], ['Russian', ['俄语']],
  ['Swedish', ['瑞典语', '瑞典語']], ['Italian', ['意大利语', '意大利語']], ['Polish', ['波兰语', '波蘭語']],
] as const) for (const alias of aliases) BEATMAP_ALIASES[alias] = { field: 'language', value };

/** 独立于音效筛选；只读公开推荐和当前账号自己的收藏，不查询官网或浏览历史。 */
export function buildBeatmapSearchQuery(q: unknown, requesterId: number | null, offsetValue: unknown = 0): SqlPair {
  const tokens = String(q ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 5);
  const args: (string | number)[] = [requesterId ?? -1, requesterId ?? -1];
  const where = tokens.map(token => {
    const like = `%${escapeLike(token)}%`;
    args.push(like, like, like, like, like, like);
    const aliasKey = token.toLowerCase();
    const alias = Object.hasOwn(BEATMAP_ALIASES, aliasKey) ? BEATMAP_ALIASES[aliasKey] : undefined;
    if (alias) args.push(alias.value);
    return `(lower(c.title) LIKE lower(?) ESCAPE '\\'
      OR lower(c.artist) LIKE lower(?) ESCAPE '\\' OR lower(c.mapper) LIKE lower(?) ESCAPE '\\'
      OR lower(m.tags) LIKE lower(?) ESCAPE '\\' OR lower(m.genre) LIKE lower(?) ESCAPE '\\'
      OR lower(m.language) LIKE lower(?) ESCAPE '\\'${alias ? ` OR lower(m.${alias.field}) = lower(?)` : ''})`;
  });
  const value = Number(offsetValue);
  const offset = Number.isSafeInteger(value) && value >= 0 ? value : 0;
  args.push(offset);
  return {
    sql: `WITH candidates AS (
      SELECT r.id, r.user_id, r.beatmapset_id, r.beatmap_id, r.title, r.artist, r.mapper,
        r.difficulty, r.background, r.preview_url, r.bpm, r.stars, r.osu_url, r.created_at,
        u.username AS owner_username, u.avatar AS owner_avatar, u.osu_id AS owner_osu_id,
        'recommendation' AS search_source, 0 AS source_priority, r.id AS source_order
      FROM beatmap_recommendations r JOIN users u ON u.id = r.user_id
      WHERE r.beatmapset_id > 0 AND r.id = (SELECT MAX(r2.id) FROM beatmap_recommendations r2
        WHERE r2.beatmapset_id = r.beatmapset_id)
      UNION ALL
      SELECT 0, 0, COALESCE(s.beatmapset_id,CAST(f.target_id AS INTEGER)), s.beatmap_id, s.title, s.artist, s.mapper,
        s.difficulty,
        COALESCE(s.background,'https://assets.ppy.sh/beatmaps/' || f.target_id || '/covers/card.jpg'),
        COALESCE(s.preview_url,'https://b.ppy.sh/preview/' || f.target_id || '.mp3'),
        s.bpm, s.stars, s.osu_url, f.created_at,
        NULL, NULL, NULL, 'favorite', 2, f.id
      FROM favorites f LEFT JOIN favorite_beatmap_snapshots s ON s.favorite_id = f.id
      WHERE f.user_id = ? AND f.target_type = 'beatmap'
        AND f.target_id GLOB '[1-9]*' AND f.target_id NOT GLOB '*[^0-9]*'
        AND COALESCE(s.beatmapset_id,CAST(f.target_id AS INTEGER)) BETWEEN 1 AND 9007199254740991
        AND NOT EXISTS (SELECT 1 FROM beatmap_recommendations r3
          WHERE r3.beatmapset_id = COALESCE(s.beatmapset_id,CAST(f.target_id AS INTEGER)))
      UNION ALL
      SELECT 0, u.id, p.beatmapset_id, p.beatmap_id, p.title, p.artist, p.mapper,
        p.difficulty, p.background, p.preview_url, p.bpm, p.stars, p.osu_url, NULL,
        u.username, u.avatar, u.osu_id, 'profile', 1, p.updated_at
      FROM osu_profile_beatmaps p JOIN users u ON u.osu_id = p.owner_osu_id
      WHERE COALESCE(u.is_system_user, 0) = 0
        AND NOT EXISTS (SELECT 1 FROM beatmap_recommendations r4 WHERE r4.beatmapset_id = p.beatmapset_id)
    ), ranked AS (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY beatmapset_id ORDER BY source_priority, source_order DESC) AS rn
      FROM candidates
    ) SELECT c.id,c.user_id,c.beatmapset_id,c.beatmap_id,c.title,c.artist,c.mapper,c.difficulty,
      c.background,c.preview_url,c.bpm,c.stars,
      COALESCE(c.osu_url,'https://osu.ppy.sh/beatmapsets/' || c.beatmapset_id) AS osu_url,c.created_at,
      c.owner_username,c.owner_avatar,c.owner_osu_id,c.search_source,
      EXISTS (SELECT 1 FROM favorites own_f WHERE own_f.user_id = ? AND own_f.target_type = 'beatmap'
        AND own_f.target_id = CAST(c.beatmapset_id AS TEXT)) AS favorited,
      m.tags,m.genre,m.genre_id,m.language,m.language_id,m.updated_at AS metadata_updated_at,
      m.official_metadata_complete
    FROM ranked c LEFT JOIN osu_beatmap_metadata m ON m.beatmapset_id = c.beatmapset_id
    WHERE c.rn = 1${where.length ? ` AND ${where.join(' AND ')}` : ''}
    ORDER BY c.source_priority, c.source_order DESC, c.beatmapset_id DESC LIMIT 21 OFFSET ?`,
    args,
  };
}

/**
 * buildSearchQueries(q, requesterId, filters) → { files, libraries, users } of
 * { sql, args }, or null for empty query. Visibility: public libraries plus
 * the requester's own. Phase G: public scope additionally requires the
 * library to be system (official) or verified/approved — pending/rejected
 * reuploads are visible to the owner only. Numeric q matches osu_id.
 *
 * Phase H1 filters (all optional; existing behavior when absent):
 *   files:     format (wav/ogg/mp3), minSize/maxSize (bytes),
 *              minDur/maxDur (seconds, library_files.duration), offset (page size 50),
 *              sort ∈ relevance|downloads|plays|size|duration
 *   libraries: minRating, minDownloads, tag (library_tags exact),
 *              libSort ∈ relevance|rating|downloads|newest
 * Files match filename, full path (category directories) and file_tags; multiple
 * space-separated words are AND-ed. Libraries also match library_tags.
 */
export function buildSearchQueries(
  q: any,
  requesterId: number | null = null,
  filters: Record<string, any> = {},
  indexedFiles: boolean | string = false,
): { files: SqlPair; libraries: SqlPair; users: SqlPair } | null {
  const query = String(q ?? '').trim();
  if (!query) return null;
  const like = `%${escapeLike(query)}%`;
  const num = /^\d+$/.test(query) ? Number(query) : null;
  const vis = `((l.visibility = 'public' AND (l.is_system = 1 OR l.verification_status IN ('verified','approved')) AND (l.status IS NULL OR l.status != 'hidden')) OR l.owner_id = ?)`;
  const rid = requesterId ?? -1;

  const numOrNull = (v: any) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  // ── files ──
  const tokens = query.split(/\s+/).filter(Boolean).slice(0, 5);
  const fileWhere = [vis];
  const fileArgs: (string | number)[] = [rid];
  // One literal trigram phrase narrows the candidate set. The original predicate below
  // still checks all tokens, including short words and literal LIKE metacharacters.
  const indexedToken = typeof indexedFiles === 'string' ? indexedFiles : indexedFiles && searchIndexTokens(query)[0];
  if (indexedToken) {
    const phrase = quotedPhrase(indexedToken);
    fileWhere.push(`f.id IN (
      SELECT rowid FROM sound_file_search WHERE sound_file_search MATCH ?
      UNION
      SELECT tagged.id FROM sound_tag_search
      JOIN file_tags t ON t.id=sound_tag_search.rowid
      JOIN library_files tagged ON tagged.library_id=t.library_id AND tagged.path=t.path
      WHERE sound_tag_search MATCH ?)`);
    fileArgs.push(phrase, phrase);
  }
  for (const token of tokens) {
    const tokenLike = `%${escapeLike(token)}%`;
    fileWhere.push(`(lower(f.filename) LIKE lower(?) ESCAPE '\\'
      OR lower(f.path) LIKE lower(?) ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM file_tags ft
                 WHERE ft.library_id = f.library_id AND ft.path = f.path
                   AND ft.tag LIKE lower(?) ESCAPE '\\'))`);
    fileArgs.push(tokenLike, tokenLike, tokenLike);
  }
  const format = typeof filters.format === 'string' ? filters.format.toLowerCase() : null;
  if (format && ['wav', 'ogg', 'mp3'].includes(format)) {
    fileWhere.push('f.format = ?');
    fileArgs.push(format);
  }
  const minSize = numOrNull(filters.minSize);
  if (minSize != null) {
    fileWhere.push('f.size >= ?');
    fileArgs.push(minSize);
  }
  const maxSize = numOrNull(filters.maxSize);
  if (maxSize != null) {
    fileWhere.push('f.size <= ?');
    fileArgs.push(maxSize);
  }
  const minDur = numOrNull(filters.minDur);
  if (minDur != null) {
    fileWhere.push('f.duration >= ?');
    fileArgs.push(minDur);
  }
  const maxDur = numOrNull(filters.maxDur);
  if (maxDur != null) {
    fileWhere.push('f.duration IS NOT NULL AND f.duration <= ?');
    fileArgs.push(maxDur);
  }
  const offset = numOrNull(filters.offset);
  if (offset != null) fileArgs.push(Math.floor(offset));
  const FILE_SORTS: Record<string, string> = {
    relevance: 'l.is_system DESC, lower(f.filename)',
    downloads: 'COALESCE(fs.downloads, 0) DESC, lower(f.filename)',
    plays: 'COALESCE(fs.plays, 0) DESC, lower(f.filename)',
    size: 'f.size DESC, lower(f.filename)',
    duration: 'COALESCE(f.duration, -1) DESC, lower(f.filename)',
  };
  // Object.hasOwn：防 sort=constructor / __proto__ 取到原型链上的值拼进 ORDER BY（2026-10-08 安全自检 L1）
  const fileSort = Object.hasOwn(FILE_SORTS, filters.sort) ? FILE_SORTS[filters.sort] : FILE_SORTS.relevance;
  const files: SqlPair = {
    sql: `SELECT f.filename, f.path, f.category, f.format, f.size, f.duration,
                 COALESCE(fs.plays, 0) AS plays, COALESCE(fs.downloads, 0) AS downloads,
                 (SELECT GROUP_CONCAT(ft2.tag) FROM file_tags ft2
                   WHERE ft2.library_id = f.library_id AND ft2.path = f.path) AS tags,
                 l.id AS libraryId, l.library_name AS libraryName, l.is_system AS official,
                 u.username AS ownerName, u.avatar AS ownerAvatar, u.osu_id AS ownerOsuId
          FROM library_files f
          JOIN libraries l ON l.id = f.library_id
          JOIN users u ON u.id = l.owner_id
          LEFT JOIN file_stats fs ON fs.library_id = f.library_id AND fs.path = f.path
          WHERE ${fileWhere.join(' AND ')}
          ORDER BY ${fileSort} LIMIT 50${offset != null ? ' OFFSET ?' : ''}`,
    args: fileArgs,
  };

  // ── libraries ──
  const libWhere = [
    vis,
    `(lower(l.library_name) LIKE lower(?) ESCAPE '\\' OR lower(u.username) LIKE lower(?) ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM library_tags lt
                 WHERE lt.library_id = l.id AND lt.tag LIKE lower(?) ESCAPE '\\')
      ${num != null ? 'OR u.osu_id = ?' : ''})`,
  ];
  const libArgs: (string | number)[] =
    num != null ? [rid, like, like, like, num] : [rid, like, like, like];
  const minRating = numOrNull(filters.minRating);
  if (minRating != null) {
    libWhere.push(`(SELECT AVG(r.score) FROM ratings r WHERE r.library_id = l.id) >= ?`);
    libArgs.push(minRating);
  }
  const minDownloads = numOrNull(filters.minDownloads);
  if (minDownloads != null) {
    libWhere.push(
      `COALESCE((SELECT ls.downloads FROM library_stats ls WHERE ls.library_id = l.id), 0) >= ?`,
    );
    libArgs.push(minDownloads);
  }
  const tag = typeof filters.tag === 'string' ? filters.tag.trim().toLowerCase() : '';
  if (tag) {
    libWhere.push(`EXISTS (SELECT 1 FROM library_tags lt WHERE lt.library_id = l.id AND lt.tag = ?)`);
    libArgs.push(tag);
  }
  const LIB_SORTS: Record<string, string> = {
    relevance: 'l.is_system DESC, lower(l.library_name)',
    rating: 'avg_rating DESC NULLS LAST, rating_count DESC, lower(l.library_name)',
    downloads: 'lib_downloads DESC, lower(l.library_name)',
    newest: 'l.created_at DESC, l.id DESC',
  };
  const libSort = Object.hasOwn(LIB_SORTS, filters.libSort) ? LIB_SORTS[filters.libSort] : LIB_SORTS.relevance;
  const libraries: SqlPair = {
    sql: `SELECT l.id, l.library_name AS name, l.cover_image, l.visibility, l.is_system,
                 ${fileCountSql()} AS file_count,
                 (SELECT AVG(r.score) FROM ratings r WHERE r.library_id = l.id) AS avg_rating,
                 COALESCE((SELECT COUNT(*) FROM ratings r2 WHERE r2.library_id = l.id), 0) AS rating_count,
                 COALESCE((SELECT ls.downloads FROM library_stats ls WHERE ls.library_id = l.id), 0) AS lib_downloads,
                 COALESCE((SELECT COUNT(*) FROM favorites fv
                   WHERE fv.target_type = 'library' AND fv.target_id = CAST(l.id AS TEXT)), 0) AS favorite_count,
                 u.username AS owner_username, u.osu_id AS owner_osu_id, u.avatar AS owner_avatar
          FROM libraries l JOIN users u ON u.id = l.owner_id
          WHERE ${libWhere.join(' AND ')}
          ORDER BY ${libSort} LIMIT 20`,
    args: libArgs,
  };

  const users: SqlPair = {
    sql: `SELECT u.username, u.osu_id, u.avatar, u.profile_url, u.is_system_user,
                 (SELECT COUNT(*) FROM libraries l
                   WHERE l.owner_id = u.id AND ((${publicLibrarySql('l')}) OR u.id = ?))
                   AS library_count
          FROM users u
          WHERE u.osu_id IS NOT NULL AND (lower(u.username) LIKE lower(?) ESCAPE '\\'
          ${num != null ? 'OR u.osu_id = ?' : ''})
          ORDER BY u.is_system_user DESC, lower(u.username) LIMIT 10`,
    args: num != null ? [rid, like, num] : [rid, like],
  };

  return { files, libraries, users };
}

export type SearchScope = 'all' | 'files' | 'beatmaps';

/** 每次请求在其自身上下文内执行搜索，不跨请求共享在途 Promise。 */
export async function searchAll(
  db: D1Database,
  q: any,
  requesterId: number | null = null,
  filters: Record<string, any> = {},
  scope: SearchScope = 'all',
) {
  const text = String(q ?? '').trim();
  let indexedToken: string | false = false;
  if (scope !== 'beatmaps') {
    for (const token of searchIndexTokens(text)) if (await useFileSearchIndex(db,token)) {
      indexedToken=token;
      break;
    }
  }
  const built = buildSearchQueries(q, requesterId, filters, indexedToken);
  if (!built) return Promise.resolve(scope === 'files' ? { ...EMPTY } : { ...EMPTY, beatmaps: [], beatmapNextOffset: null });
  const beatmaps = scope === 'files' ? null : buildBeatmapSearchQuery(q, requesterId, filters.beatmapOffset);
  return executeSearch(db, built, scope, beatmaps);
}

async function executeSearch(db: D1Database, built: NonNullable<ReturnType<typeof buildSearchQueries>>, scope: SearchScope, beatmapQuery: SqlPair | null) {
  // 文件翻页不初始化谱面表，也不增加额外 SELECT。
  const beatmapResult = async () => {
    await ensureBeatmapMetadataSchema(db);
    await ensureFavoriteBeatmaps(db);
    const rows = await queryAll(db, beatmapQuery!.sql, beatmapQuery!.args);
    return { beatmaps: rows.slice(0, 20).map(row => ({ ...row,
      official_metadata_complete: Boolean(row.official_metadata_complete),
      favorited: Boolean(row.favorited),
    })), beatmapNextOffset: rows.length > 20 ? Number(beatmapQuery!.args.at(-1)) + 20 : null };
  };
  if (scope === 'beatmaps') return { files: [], libraries: [], users: [], ...await beatmapResult() };
  const files = (await queryAll(db, built.files.sql, built.files.args)).map((r: any) => ({
    ...r,
    official: Boolean(r.official),
  }));
  if (scope === 'files') return { files, libraries: [], users: [] };
  const libraries = (await queryAll(db, built.libraries.sql, built.libraries.args)).map(
    (r: any) => ({
      id: r.id,
      name: r.name,
      cover_image: r.cover_image,
      visibility: r.visibility,
      is_system: Boolean(r.is_system),
      file_count: r.file_count,
      avg_rating: r.avg_rating,
      rating_count: r.rating_count,
      downloads: r.lib_downloads,
      favorite_count: r.favorite_count,
      owner: { username: r.owner_username, osu_id: r.owner_osu_id, avatar: r.owner_avatar },
    }),
  );
  const users = (await queryAll(db, built.users.sql, built.users.args)).map((r: any) => ({
    ...r,
    is_system_user: Boolean(r.is_system_user),
  }));
  try {
    return { files, libraries, users, ...await beatmapResult() };
  } catch {
    // 谱面索引首次自建或读取失败时，原有三组结果仍可用；独立谱面请求保留失败语义以便重试。
    return { files, libraries, users, beatmaps: [], beatmapNextOffset: null,
      beatmapsError: '谱面搜索暂时不可用，请稍后重试' };
  }
}
