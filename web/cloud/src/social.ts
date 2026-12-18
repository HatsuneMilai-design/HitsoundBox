/**
 * social.ts — server/social.mjs 的 Worker 移植（Phase H1 社交：收藏/评分/评论/
 * 关注/通知/文件标签/试听板）。
 *
 * 每个导出函数对应一条原 Express 路由，响应形状逐字一致。
 * 通知触发点（comment / comment_reply）原样保留。
 */
import {
  getLibrary,
  getUserByOsuId,
  queryOne,
  queryAll,
  toggleFavorite,
  listFavorites,
  upsertRating,
  insertComment,
  getComment,
  deleteComment,
  toggleFollow,
  listFollowees,
  listNotifications,
  markNotificationsRead,
  notifyUsers,
  insertBoard,
  listBoards,
  getBoard,
  deleteBoard,
  addFileTag,
  removeFileTag,
  FILE_TAG_MAX,
  BOARDS_PER_USER_MAX,
  fileTagsMap,
} from './db';
import { commentsEnabled, ratingsEnabled } from './settings';
import {
  json,
  requireAuth,
  requireWriter,
  statusGuard,
  isAdmin,
  canSeeLibrary,
  errorResponse,
  type AuthResult,
} from './guards';
import { getOsuOAuthConfig, type Env } from './env';
import { normalizeBoardMapping } from './boardMapping';
import { listFavoriteBeatmaps, type FavoriteBeatmapSource } from './favoriteBeatmaps';
import { fetchBeatmapInfo } from './beatmapInfo';
import { readBoundedBody } from './bodyLimit';
import { syncChangelogNotifications } from './changelogNotifications';
import { STABLE_INDEX_PREFIX } from '../../src/lib/officialStable';
import {
  SITE_LIBRARY_NAME,
  lookupBuiltinFavorite,
  parseBuiltinFavoriteTarget,
  resolveBuiltinFavorites,
} from './builtinFavorites';

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/** 读 JSON body（解析失败按 {} 处理；统一 64KiB 上限，避免无界解析）。 */
async function bodyJson(request: Request): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 64 * 1024)));
  } catch {
    return {};
  }
}

/** 组合 requireAuth + statusGuard（原路由里的 requireAuth, statusGuard 链）。 */
async function writeAuth(request: Request, env: Env): Promise<AuthResult> {
  const a = await requireAuth(request, env);
  if ('res' in a) return a;
  const deny = statusGuard(a.user);
  if (deny) return { res: deny };
  return a;
}

// ── favorites ────────────────────────────────────────────────────────────────

const FAVORITE_TYPES = new Set(['library', 'file', 'beatmap']);

/**
 * Validate + normalize a favorite target.
 * library → '<id>'; file → '<libraryId>:<path>'; beatmap → '<beatmapsetId>'.
 * Throws err.status on bad input / missing library.
 */
function favoriteTargetSyntax(targetType: unknown, targetId: unknown): string {
  const type = typeof targetType === 'string' ? targetType : '';
  if (!FAVORITE_TYPES.has(type)) {
    throw fail(422, 'targetType 只能是 library / file / beatmap');
  }
  const raw = typeof targetId === 'string' || typeof targetId === 'number' ? String(targetId) : '';
  if (type === 'library' || type === 'beatmap') {
    if (raw.length > 20 || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) <= 0) throw fail(422, 'targetId 格式非法');
    return String(Number(raw));
  }
  // file: '<libraryId>:<path>' | 'drums:<packId>/<file>' | 'instruments:<packId>/<file>'
  const builtin = parseBuiltinFavoriteTarget(raw);
  if (builtin) return `${builtin.kind}:${builtin.path}`;
  if (/^(drums|instruments):/.test(raw)) throw fail(422, '文件路径非法');
  const m = /^(\d+):(.+)$/.exec(raw);
  if (!m) throw fail(422, "文件收藏 targetId 需为 '<libraryId>:<path>'");
  if (!Number.isSafeInteger(Number(m[1])) || Number(m[1]) <= 0) throw fail(422, 'targetId 格式非法');
  const p = m[2];
  if (p.length < 1 || p.length > 500 || p.includes('..')) throw fail(422, '文件路径非法');
  return `${m[1]}:${p}`;
}

export async function normalizeFavoriteTarget(
  env: Env,
  targetType: unknown,
  targetId: unknown,
  viewer: unknown = null,
  origin?: string,
) {
  const raw = favoriteTargetSyntax(targetType, targetId);
  if (targetType === 'beatmap') return raw;
  if (targetType === 'file' && parseBuiltinFavoriteTarget(raw)) {
    if (!(await lookupBuiltinFavorite(env, raw, origin))) throw fail(404, '音效文件不存在');
    return raw;
  }
  const libraryId = Number(targetType === 'file' ? raw.slice(0, raw.indexOf(':')) : raw);
  // 新收藏必须沿用可见性门禁；既有失效收藏的取消在 API 中单独处理。
  const lib = await getLibrary(env.DB, libraryId);
  if (!canSeeLibrary(env, lib, viewer)) throw fail(404, '音效库不存在');
  if (targetType === 'file') {
    const path = raw.slice(raw.indexOf(':') + 1);
    if (!(await favoriteFile(env.DB, lib, libraryId, path))) throw fail(404, '音效文件不存在');
    return `${libraryId}:${favoriteFilePath(path, !!lib?.is_system)}`;
  }
  return raw;
}

const favoriteFilePath = (path: string, official: boolean) =>
  official && !path.startsWith(STABLE_INDEX_PREFIX) && !path.startsWith('__extra__/') ? STABLE_INDEX_PREFIX + path : path;

/** 早期 stable 卡片曾收藏裸路径；查询原收藏时回到静态索引路径。 */
async function favoriteFile(db: D1Database, lib: { is_system?: number | boolean } | null, libraryId: number, path: string) {
  const select = 'SELECT filename, path, category, format, size, duration FROM library_files WHERE library_id = ? AND path = ?';
  const file = await queryOne(db, select, [libraryId, path]);
  if (file || !lib?.is_system || path.startsWith(STABLE_INDEX_PREFIX) || path.startsWith('__extra__/')) return file;
  return queryOne(db, select, [libraryId, STABLE_INDEX_PREFIX + path]);
}

/** POST /api/favorites/toggle */
export async function apiFavoriteToggle(request: Request, env: Env) {
  const a = await writeAuth(request, env);
  if ('res' in a) return a.res;
  try {
    const body = await bodyJson(request);
    const targetType = typeof body?.targetType === 'string' ? body.targetType : '';
    const raw = favoriteTargetSyntax(targetType, body?.targetId);
    const origin = new URL(request.url).origin;
    let canonical = raw;
    let equivalentFileTargetId: string | undefined;
    if (targetType === 'file' && !parseBuiltinFavoriteTarget(raw)) {
      const [id, path] = [raw.slice(0, raw.indexOf(':')), raw.slice(raw.indexOf(':') + 1)];
      const lib = await getLibrary(env.DB, Number(id));
      if (lib?.is_system) {
        const normalized = favoriteFilePath(path, true);
        canonical = `${id}:${normalized}`;
        if (normalized.startsWith(STABLE_INDEX_PREFIX)) equivalentFileTargetId = `${id}:${normalized.slice(STABLE_INDEX_PREFIX.length)}`;
      }
    }
    const existing = await queryOne(env.DB, 'SELECT id FROM favorites WHERE user_id = ? AND target_type = ? AND target_id IN (?, ?)', [a.user.id, targetType, canonical, equivalentFileTargetId ?? canonical]);
    const targetId = existing ? canonical : await normalizeFavoriteTarget(env, targetType, canonical, a.user, origin);
    let recommendationId: number | undefined;
    let sourceRecommendation: FavoriteBeatmapSource | undefined;
    if (!existing && targetType === 'beatmap' && body.recommendationId != null) {
      if (typeof body.recommendationId !== 'number' || !Number.isSafeInteger(body.recommendationId) || body.recommendationId <= 0) throw fail(422, '推荐 ID 非法');
      const source = await queryOne(env.DB, 'SELECT * FROM beatmap_recommendations WHERE id = ? AND beatmapset_id = ?', [body.recommendationId, Number(targetId)]);
      if (!source) throw fail(422, '推荐不属于该谱面集或已删除');
      recommendationId = body.recommendationId;
      sourceRecommendation = source;
    }
    if (!existing && targetType === 'beatmap' && body.recommendationId == null) {
      // 官网作品卡没有推荐 ID；优先保留已有服务器元数据，否则在收藏事务前取得官网快照。
      // 取消收藏不进入此分支，官网不可用或原图删除时仍能取消。
      sourceRecommendation = await queryOne(env.DB, 'SELECT * FROM beatmap_recommendations WHERE beatmapset_id = ? ORDER BY id DESC LIMIT 1', [Number(targetId)]) ?? undefined;
      if (!sourceRecommendation) {
        let info: Awaited<ReturnType<typeof fetchBeatmapInfo>>;
        try {
          info = await fetchBeatmapInfo({ beatmapsetId: Number(targetId), beatmapId: null }, fetch, getOsuOAuthConfig(env));
        } catch {
          throw fail(502, '暂时无法获取官网谱面信息，请稍后重试收藏');
        }
        if (typeof info.title !== 'string' || !info.title.trim()) throw fail(502, '官网谱面信息不完整，请稍后重试收藏');
        sourceRecommendation = {
          beatmapset_id: Number(targetId),
          beatmap_id: info.beatmapId,
          title: info.title,
          artist: info.artist,
          mapper: info.mapper,
          difficulty: info.difficulty,
          background: info.background ?? `https://assets.ppy.sh/beatmaps/${targetId}/covers/card.jpg`,
          preview_url: info.preview_url,
          bpm: info.bpm,
          stars: info.stars,
          osu_url: `https://osu.ppy.sh/beatmapsets/${targetId}`,
        };
      }
    }
    const r = await toggleFavorite(env.DB, a.user.id, targetType, targetId, recommendationId, equivalentFileTargetId, sourceRecommendation);
    return json(r);
  } catch (err) {
    return errorResponse(err, 'social');
  }
}

/** GET /api/favorites/mine — grouped favorites with resolved names. */
export async function apiFavoritesMine(request: Request, env: Env, url: URL) {
  const a = await requireAuth(request, env);
  if ('res' in a) return a.res;
  if (url.searchParams.get('keys_only') === '1') {
    const rows = await queryAll<{ key: string }>(env.DB, `
      SELECT DISTINCT target_type || ':' || CASE
        WHEN target_type = 'file' AND sep > 1 AND sep < length(target_id)
          AND substr(target_id, sep + 1, length(?)) <> ?
          AND substr(target_id, sep + 1, length(?)) <> ?
          AND EXISTS (
            SELECT 1 FROM libraries l
            WHERE substr(target_id, 1, sep - 1) NOT GLOB '*[^0-9]*'
              AND l.id = CAST(substr(target_id, 1, sep - 1) AS INTEGER) AND l.is_system = 1
          )
        THEN substr(target_id, 1, sep) || ? || substr(target_id, sep + 1)
        ELSE target_id END AS key
      FROM (
        SELECT target_type, target_id, instr(target_id, ':') AS sep
        FROM favorites WHERE user_id = ?
      )`, [STABLE_INDEX_PREFIX, STABLE_INDEX_PREFIX, '__extra__/', '__extra__/', STABLE_INDEX_PREFIX, a.user.id]);
    return json({ keys: rows.map(r => r.key) });
  }
  const typeQ = url.searchParams.get('type');
  const type = typeQ && FAVORITE_TYPES.has(typeQ) ? typeQ : null;
  const includeCounts = url.searchParams.get('include_counts') === '1';
  const [libraries, files, beatmaps] = await Promise.all([
    !type || type === 'library' ? listFavorites(env.DB, a.user.id, 'library', 500) : [],
    !type || type === 'file' ? listFavorites(env.DB, a.user.id, 'file', 25) : [],
    !type || type === 'beatmap' ? listFavoriteBeatmaps(env.DB, a.user.id) : [],
  ]);
  type FavoriteFile = { target_id: string; libraryId: number | null; path: string; available: boolean };
  const grouped: Record<string, unknown[]> & { file: FavoriteFile[] } = { library: [], file: [], beatmap: beatmaps };
  const fileTargets = (files ?? []).map(f => {
    const builtin = parseBuiltinFavoriteTarget(f.target_id);
    if (builtin) return { f, builtin, rawPrefix: null, libraryId: null, rawPath: builtin.path };
    const match = /^(\d+):(.+)$/.exec(f.target_id);
    return { f, builtin: null, rawPrefix: match?.[1] ?? null, libraryId: match ? Number(match[1]) : null, rawPath: match?.[2] ?? '' };
  });
  const builtinTargetIds = fileTargets.flatMap(item => item.builtin ? [item.f.target_id] : []);
  const builtinMeta = builtinTargetIds.length
    ? await resolveBuiltinFavorites(env, builtinTargetIds, url.origin)
    : new Map();
  const ids = new Set((libraries ?? []).map(f => Number(f.target_id)));
  for (const { libraryId } of fileTargets) if (libraryId !== null) ids.add(libraryId);
  const pageLibraries = ids.size ? await queryAll(env.DB,
    'SELECT * FROM libraries WHERE id IN (SELECT value FROM json_each(?))', [JSON.stringify([...ids])]) : [];
  const visible = new Map(pageLibraries.filter(lib => canSeeLibrary(env, lib, a.user)).map(lib => [lib.id, lib]));
  for (const f of libraries ?? []) {
    const lib = visible.get(Number(f.target_id));
    grouped.library.push({
      ...f,
      name: lib?.library_name ?? null,
      cover_image: lib?.cover_image ?? null,
      owner_id: lib?.owner_id ?? null,
      available: !!lib,
      is_system: !!lib?.is_system,
    });
  }

  // Fetch only visible targets. Prefer a legacy exact path before its stable alias.
  const lookups: [number, string][] = [];
  for (const { libraryId, rawPath } of fileTargets) {
    if (libraryId === null || !visible.has(libraryId)) continue;
    lookups.push([libraryId, rawPath]);
    const path = favoriteFilePath(rawPath, !!visible.get(libraryId)?.is_system);
    if (path !== rawPath) lookups.push([libraryId, path]);
  }
  const pageFiles = lookups.length ? await queryAll(env.DB, `
    SELECT f.library_id, f.filename, f.path, f.category, f.format, f.size, f.duration
    FROM json_each(?) AS t JOIN library_files AS f
      ON f.library_id = json_extract(t.value, '$[0]') AND f.path = json_extract(t.value, '$[1]')`,
    [JSON.stringify(lookups)]) : [];
  const byPath = new Map(pageFiles.map(file => [`${file.library_id}:${file.path}`, file]));
  const resolvedFiles = new Set<string>();
  for (const { f, builtin, rawPrefix, libraryId, rawPath } of fileTargets) {
    if (builtin) {
      if (resolvedFiles.has(f.target_id)) continue;
      resolvedFiles.add(f.target_id);
      const meta = builtinMeta.get(f.target_id) ?? null;
      grouped.file.push({
        ...f,
        target_id: f.target_id,
        libraryId: null,
        path: meta?.path ?? builtin.path,
        filename: meta?.filename ?? builtin.path.split('/').pop() ?? '',
        libraryName: SITE_LIBRARY_NAME,
        is_system: true,
        available: !!meta,
        size: meta?.size ?? null,
        format: meta?.format ?? 'wav',
        duration: meta?.duration ?? null,
        category: meta?.category ?? null,
        ...(meta?.sha256 ? { sha256: meta.sha256 } : {}),
      });
      continue;
    }
    const lib = libraryId === null ? null : visible.get(libraryId);
    const path = favoriteFilePath(rawPath, !!lib?.is_system);
    const targetId = rawPrefix === null ? f.target_id : `${rawPrefix}:${path}`;
    if (resolvedFiles.has(targetId)) continue;
    resolvedFiles.add(targetId);
    const file = byPath.get(`${libraryId}:${rawPath}`) ?? byPath.get(`${libraryId}:${path}`);
    grouped.file.push({
      ...f,
      target_id: targetId,
      libraryId,
      path: file?.path ?? path,
      filename: file?.filename ?? rawPath.split('/').pop() ?? '',
      libraryName: lib?.library_name ?? null,
      is_system: !!lib?.is_system,
      available: !!file,
      size: file?.size ?? null,
      format: file?.format ?? null,
      duration: file?.duration ?? null,
      category: file?.category ?? null,
    });
  }
  const { withSearchSoundMetadata }=await import('./soundContents');
  const available = grouped.file.filter((f): f is FavoriteFile & { libraryId: number } => f.available && f.libraryId !== null);
  const enriched = await withSearchSoundMetadata(env, available, a.user);
  const metadata=new Map(enriched.map(f=>[f.target_id,f]));
  grouped.file=grouped.file.map(f=>metadata.get(f.target_id) ?? f);
  const result = type ? { [type]: grouped[type] } : grouped;
  if (!includeCounts) return json(result);
  const totals = await queryAll<{ target_type: 'library' | 'beatmap'; total: number }>(env.DB,
    "SELECT target_type, COUNT(*) AS total FROM favorites WHERE user_id = ? AND target_type IN ('library','beatmap') GROUP BY target_type", [a.user.id]);
  const counts = { library: 0, file: 0, beatmap: 0 };
  for (const row of totals) counts[row.target_type] = row.total;
  // Match the list's digit-only library lookup while preserving the original prefix in each ID.
  const fileCount = await queryOne<{ total: number }>(env.DB, `
    SELECT COUNT(DISTINCT CASE
      WHEN sep > 1 AND sep < length(target_id)
        AND substr(target_id, sep + 1, length(?)) <> ?
        AND substr(target_id, sep + 1, length(?)) <> ?
        AND EXISTS (
          SELECT 1 FROM libraries l
          WHERE substr(target_id, 1, sep - 1) NOT GLOB '*[^0-9]*'
            AND l.id = CAST(substr(target_id, 1, sep - 1) AS INTEGER) AND l.is_system = 1
        )
      THEN substr(target_id, 1, sep) || ? || substr(target_id, sep + 1)
      ELSE target_id END) AS total
    FROM (
      SELECT target_id, instr(target_id, ':') AS sep
      FROM favorites WHERE user_id = ? AND target_type = 'file'
    )`, [STABLE_INDEX_PREFIX, STABLE_INDEX_PREFIX, '__extra__/', '__extra__/', STABLE_INDEX_PREFIX, a.user.id]);
  counts.file = fileCount?.total ?? 0;
  return json({ ...result, counts });
}

// ── ratings ──────────────────────────────────────────────────────────────────

/** POST /api/libraries/:id/rating */
export async function apiRating(request: Request, env: Env, seg: string) {
  const a = await writeAuth(request, env);
  if ('res' in a) return a.res;
  const id = Number(seg);
  const lib = Number.isInteger(id) ? await getLibrary(env.DB, id) : null;
  // 2026-10-08 安全自检 M4：私有 / 下架 / 待审统一 canSeeLibrary（原先只拦下架）
  if (!canSeeLibrary(env, lib, a.user)) return json({ error: '音效库不存在' }, 404);
  // Phase I2: ops kill switch
  if (!(await ratingsEnabled(env.DB))) return json({ error: '评分功能已暂时关闭' }, 403);
  if (lib.owner_id === a.user.id) return json({ error: '不能给自己的音效库评分' }, 403);
  const body = await bodyJson(request);
  const score = Number(body?.score);
  if (!Number.isInteger(score) || score < 1 || score > 5) {
    return json({ error: '评分需为 1–5 的整数' }, 422);
  }
  return json(await upsertRating(env.DB, a.user.id, lib.id, score));
}

// ── comments ─────────────────────────────────────────────────────────────────

/** POST /api/libraries/:id/comments（通知：库主收 comment、父评论作者收 comment_reply） */
export async function apiCommentPost(request: Request, env: Env, seg: string) {
  const a = await writeAuth(request, env);
  if ('res' in a) return a.res;
  const id = Number(seg);
  const lib = Number.isInteger(id) ? await getLibrary(env.DB, id) : null;
  // 2026-10-08 安全自检 M4：私有 / 下架 / 待审统一 canSeeLibrary（原先只拦下架）
  if (!canSeeLibrary(env, lib, a.user)) return json({ error: '音效库不存在' }, 404);
  // Phase I2: ops kill switch
  if (!(await commentsEnabled(env.DB))) return json({ error: '评论功能已暂时关闭' }, 403);
  const body = await bodyJson(request);
  const content = typeof body?.content === 'string' ? body.content.trim() : '';
  if (content.length < 1 || content.length > 1000) {
    return json({ error: '评论内容需为 1–1000 个字符' }, 422);
  }
  let parent: { id: number; library_id: number; user_id: number } | null = null;
  if (body?.parentId != null) {
    const parentId = Number(body.parentId);
    parent = Number.isSafeInteger(parentId) && parentId > 0 ? await getComment(env.DB, parentId) : null;
    if (!parent || parent.library_id !== lib.id) {
      return json({ error: '父评论不存在或不属于该音效库' }, 422);
    }
  }
  const comment = await insertComment(env.DB, {
    user_id: a.user.id,
    library_id: lib.id,
    parent_id: parent?.id ?? null,
    content,
  });

  // notifications: owner on comment, parent author on reply (one per recipient)
  const from = { username: a.user.username, osu_id: a.user.osu_id, avatar: a.user.avatar };
  const base = { from, libraryId: lib.id, libraryName: lib.library_name };
  const recipients = new Map<number, string>(); // userId → type
  if (lib.owner_id !== a.user.id) recipients.set(lib.owner_id, 'comment');
  if (parent && parent.user_id !== a.user.id) recipients.set(parent.user_id, 'comment_reply');
  for (const [uid, type] of recipients) await notifyUsers(env.DB, [uid], type, base);

  return json({ comment });
}

/** DELETE /api/comments/:id（硬删；回复保留悬空 parent_id 按顶层渲染） */
export async function apiCommentDelete(request: Request, env: Env, seg: string) {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  const id = Number(seg);
  const comment = Number.isInteger(id) ? await getComment(env.DB, id) : null;
  if (!comment) return json({ error: '评论不存在' }, 404);
  if (comment.user_id !== a.user.id && !isAdmin(env, a.user)) {
    return json({ error: '只有评论作者或管理员可以删除' }, 403);
  }
  await deleteComment(env.DB, id);
  return json({ ok: true });
}

// ── follows ──────────────────────────────────────────────────────────────────

/** POST /api/follows/toggle */
export async function apiFollowToggle(request: Request, env: Env) {
  const a = await writeAuth(request, env);
  if ('res' in a) return a.res;
  const body = await bodyJson(request);
  const osuId = Number(body?.osuId);
  if (!Number.isInteger(osuId)) return json({ error: 'osuId 非法' }, 422);
  const target = await getUserByOsuId(env.DB, osuId);
  if (!target) return json({ error: '用户不存在' }, 404);
  if (target.id === a.user.id) return json({ error: '不能关注自己' }, 422);
  return json(await toggleFollow(env.DB, a.user.id, target.id));
}

/** GET /api/follows/mine */
export async function apiFollowsMine(request: Request, env: Env) {
  const a = await requireAuth(request, env);
  if ('res' in a) return a.res;
  return json({ following: await listFollowees(env.DB, a.user.id) });
}

// ── notifications ────────────────────────────────────────────────────────────

/** GET /api/notifications */
export async function apiNotifications(request: Request, env: Env) {
  const a = await requireAuth(request, env);
  if ('res' in a) return a.res;
  // 网站部署带入新更新日志时自动同步一次全员通知（热实例内存缓存命中零 DB 开销，失败降级不影响正常读取）。
  await syncChangelogNotifications(env.DB, undefined, env).catch((err) => {
    console.error('[notifications] changelog sync failed', err);
  });
  const { items, unreadCount } = (await listNotifications(env.DB, a.user.id, 50))!;
  return json({ notifications: items, unreadCount });
}

/** POST /api/notifications/read — { all: true } 或 { ids: [...] } */
export async function apiNotificationsRead(request: Request, env: Env) {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  // 超限必须明确 413，不能经 bodyJson 退化成空对象后按“全部已读”清空通知。
  let bytes: Uint8Array;
  try {
    bytes = await readBoundedBody(request, 64 * 1024);
  } catch (err) {
    return errorResponse(err, 'notifications.read');
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json({ error: '请求参数不合法' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: '请求参数不合法' }, 400);
  const all = body.all === true;
  const raw = Array.isArray(body.ids) ? body.ids : null;
  if (!all && (!raw || raw.length === 0 || raw.length > 1000)) return json({ error: '请求参数不合法' }, 400);
  const ids = raw ? raw.map(Number).filter(Number.isInteger) : null;
  if (!all && (!ids || ids.length === 0)) return json({ error: '请求参数不合法' }, 400);
  const unreadCount = await markNotificationsRead(env.DB, a.user.id, all ? null : ids);
  return json({ ok: true, unreadCount });
}

// ── file tags ────────────────────────────────────────────────────────────────


const normTag = (t: unknown) => (typeof t === 'string' ? t.trim().toLowerCase() : '');

/** 解析标签请求体 + 库存在 + 库主/管理员鉴权（原 tagAuthz）。 */
async function fileTagTarget(env: Env, user: { id: number }, body: Record<string, unknown>) {
  const libId = Number(body?.libraryId);
  const lib = Number.isSafeInteger(libId) && libId > 0 ? await getLibrary(env.DB, libId) : null;
  if (!lib) throw fail(404, '音效库不存在');
  if (lib.owner_id !== user.id && !isAdmin(env, user)) {
    throw fail(403, '只有库主或管理员可以打标签');
  }
  const filePath = typeof body?.path === 'string' ? body.path : '';
  return { lib, filePath, tag: normTag(body?.tag) };
}

/** POST /api/files/tag — 加标签（trim+小写，1–24 字符，每文件 ≤20）。 */
export async function apiFileTagAdd(request: Request, env: Env) {
  const a = await writeAuth(request, env);
  if ('res' in a) return a.res;
  try {
    const { lib, filePath, tag } = await fileTagTarget(env, a.user, await bodyJson(request));
    if (tag.length < 1 || tag.length > 24) throw fail(422, '标签需为 1–24 个字符');
    const file = await queryOne(
      env.DB,
      'SELECT id FROM library_files WHERE library_id = ? AND path = ?',
      [lib.id, filePath],
    );
    if (!file) throw fail(404, '文件不存在');
    if (!await addFileTag(env.DB, lib.id, filePath, tag)) {
      throw fail(422, `每个文件最多 ${FILE_TAG_MAX} 个标签`);
    }
    return json({ ok: true, tags: (await fileTagsMap(env.DB, lib.id))?.[filePath] ?? [] });
  } catch (err) {
    return errorResponse(err, 'social');
  }
}

/** DELETE /api/files/tag — 删标签（同鉴权；不存在的标签静默成功，与原路由一致）。 */
export async function apiFileTagDelete(request: Request, env: Env) {
  const a = await writeAuth(request, env);
  if ('res' in a) return a.res;
  try {
    const { lib, filePath, tag } = await fileTagTarget(env, a.user, await bodyJson(request));
    await removeFileTag(env.DB, lib.id, filePath, tag);
    return json({ ok: true, tags: (await fileTagsMap(env.DB, lib.id))?.[filePath] ?? [] });
  } catch (err) {
    return errorResponse(err, 'social');
  }
}

// ── sound boards ─────────────────────────────────────────────────────────────

/** 试听板完整请求大小与每人试听板数量上限。 */
const BOARD_REQUEST_BYTES_MAX = 128 * 1024;

/**
 * 兼容纯校验调用者；保存层与 HTTP 入口使用同一白名单归一化规则。
 */
export function validateBoardMapping(mapping: unknown): string | null {
  return normalizeBoardMapping(mapping).error ?? null;
}

/** 不信任 Content-Length；逐块计真实正文，超限时停止读取后再做 JSON 解析。 */
async function boardBodyJson(request: Request): Promise<{ body: Record<string, unknown> } | { res: Response }> {
  const oversized = () => ({ res: json({ error: '试听板请求过大（≤128 KiB）' }, 413) });
  if (Number(request.headers.get('Content-Length')) > BOARD_REQUEST_BYTES_MAX) return oversized();
  if (!request.body) return { body: {} };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > BOARD_REQUEST_BYTES_MAX) {
        await reader.cancel().catch(() => undefined);
        return oversized();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const body: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return { body: typeof body === 'object' && body !== null ? body as Record<string, unknown> : {} };
  } catch {
    return { body: {} };
  }
}

/** GET /api/boards/mine */
export async function apiBoardsMine(request: Request, env: Env) {
  const a = await requireAuth(request, env);
  if ('res' in a) return a.res;
  return json({ boards: await listBoards(env.DB, a.user.id) });
}

/** POST /api/boards */
export async function apiBoardCreate(request: Request, env: Env) {
  const a = await writeAuth(request, env);
  if ('res' in a) return a.res;
  let parsed: Awaited<ReturnType<typeof boardBodyJson>>;
  try { parsed = await boardBodyJson(request); }
  catch (err) { return errorResponse(err, 'board.create'); }
  if ('res' in parsed) return parsed.res;
  const { body } = parsed;
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (name.length < 1 || name.length > 40) {
    return json({ error: '试听板名称需为 1–40 个字符' }, 422);
  }
  const normalized = normalizeBoardMapping(body?.mapping ?? {});
  if (normalized.error) return json({ error: normalized.error }, 422);
  const board = await insertBoard(env.DB, a.user.id, name, normalized.mapping);
  if (!board) {
    return json({ error: `试听板最多 ${BOARDS_PER_USER_MAX} 个，请先删除不用的` }, 422);
  }
  return json({ board });
}

/** DELETE /api/boards/:id */
export async function apiBoardDelete(request: Request, env: Env, seg: string) {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  const id = Number(seg);
  const board = Number.isInteger(id) ? await getBoard(env.DB, id) : null;
  if (!board) return json({ error: '试听板不存在' }, 404);
  if (board.user_id !== a.user.id) return json({ error: '只有创建者可以删除' }, 403);
  await deleteBoard(env.DB, id);
  return json({ ok: true });
}
