/**
 * recs.ts — server/recommendations.mjs 的 Worker 移植（Phase D 谱面推荐）。
 *
 *   GET    /api/recommendations            public，user_id 可选过滤，newest first
 *   POST   /api/recommendations            (auth) { url } → 卡片 JSON（外发 osu.ppy.sh 抓取）
 *   DELETE /api/recommendations/:id        仅作者本人
 *
 * 元数据抓取在 beatmapInfo.ts（注入式 fetch；smoke 用 miniflare outboundService 打桩）。
 */
import {
  findRecommendation,
  insertRecommendation,
  listRecommendations,
  countRecommendations,
  getRecommendation,
  deleteRecommendation,
  updateRecommendationComment,
  normalizeRecommendationComment,
} from './db';
import { getOsuOAuthConfig, type Env } from './env';
import { json, requireAuth, requireWriter, statusGuard, errorResponse, sessionUser } from './guards';
import { hit } from './rateLimit';
import { parseBeatmapUrl, fetchBeatmapInfo, lookupBeatmapset } from './beatmapInfo';
import { readBoundedBody } from './bodyLimit';
import { storeOfficialBeatmapMetadata } from './beatmapMetadata';

/** GET /api/recommendations?user_id= */
export async function apiRecommendationsList(_request: Request, env: Env, url: URL) {
  const raw = url.searchParams.get('user_id');
  const userId = raw === null ? null : Number(raw);
  if (raw !== null && !Number.isInteger(userId)) {
    return json({ error: 'user_id 非法' }, 400);
  }
  return json({
    recommendations: await listRecommendations(env.DB, { userId }),
    totalCount: await countRecommendations(env.DB, userId),
  });
}

/** POST /api/recommendations { url } */
export async function apiRecommendationCreate(request: Request, env: Env) {
  const a = await requireAuth(request, env);
  if ('res' in a) return a.res;
  const deny = statusGuard(a.user);
  if (deny) return deny;

  let body: any = null;
  try {
    body = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 64 * 1024)));
  } catch (error) {
    if ((error as { status?: number }).status === 413) return json({ error: '请求内容过大' }, 413);
    body = null;
  }
  const { url } = body ?? {};
  let ids: any;
  try {
    ids = parseBeatmapUrl(url);
  } catch (e: any) {
    return errorResponse(e, 'parseBeatmapUrl');
  }
  // 推荐时选的难度（2026-10-12）：可选；给了就严格按它取，不在谱面集里 → 422，不静默换成别的难度。
  const chosen = body?.beatmap_id;
  if (chosen != null) {
    if (!Number.isInteger(chosen) || chosen <= 0) return json({ error: '难度 ID 非法' }, 422);
    ids = { ...ids, beatmapId: chosen, strictBeatmap: true };
  }
  const config = getOsuOAuthConfig(env);
  if (ids.beatmapsetId == null && ids.needsLookup && !config.configured) {
    return json({ error: '链接无法识别：仅含难度 ID，请使用 beatmapsets 完整链接' }, 422);
  }

  // fetch metadata (resilient: fall back to a minimal card on osu-side failure)
  let info: any = null;
  let partial = false;
  try {
    info = await fetchBeatmapInfo(ids, fetch, config);
  } catch (e: any) {
    if (e.status === 422) return json({ error: e.message }, 422);
    partial = true; // 502 etc. → insert minimal card
  }
  const setId = info?.beatmapsetId ?? ids.beatmapsetId;
  if (setId == null) {
    return json({ error: 'osu 接口暂时不可用，且链接缺少 beatmapset ID' }, 502);
  }

  if (await findRecommendation(env.DB, a.user.id, setId)) {
    return json({ error: '已推荐过该谱面' }, 409);
  }

  let comment: string | null = null;
  try {
    comment = normalizeRecommendationComment(body?.comment);
  } catch (e: any) {
    return errorResponse(e, 'normalizeComment');
  }
  const id = await insertRecommendation(env.DB, {
    user_id: a.user.id,
    beatmapset_id: setId,
    beatmap_id: info?.beatmapId ?? ids.beatmapId ?? null,
    title: info?.title ?? `Beatmapset #${setId}`,
    artist: info?.artist ?? null,
    mapper: info?.mapper ?? null,
    difficulty: info?.difficulty ?? null,
    background: info?.background ?? `https://assets.ppy.sh/beatmaps/${setId}/covers/card.jpg`,
    preview_url: info?.preview_url ?? `https://b.ppy.sh/preview/${setId}.mp3`,
    bpm: info?.bpm ?? null,
    stars: info?.stars ?? null,
    osu_url: `https://osu.ppy.sh/beatmapsets/${setId}`,
    comment,
  });
  if (info?.officialMetadataSource) {
    await storeOfficialBeatmapMetadata(env.DB, setId, info, info.officialMetadataSource).catch(() => {});
  }
  const card = await getRecommendation(env.DB, id);
  return json({ recommendation: card, partial }, 201);
}

/** DELETE /api/recommendations/:id */
export async function apiRecommendationDelete(request: Request, env: Env, seg: string) {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  const id = Number(seg);
  const rec = Number.isInteger(id) ? await getRecommendation(env.DB, id) : null;
  if (!rec) return json({ error: '推荐不存在' }, 404);
  if ((rec as any).user_id !== a.user.id) return json({ error: '只能删除自己的推荐' }, 403);
  await deleteRecommendation(env.DB, id);
  return json({ ok: true });
}

/** GET /api/beatmapset/:setId/difficulties — 查询谱面集难度列表（2026-10-12，为推荐时选难度提供数据）。
 * 无 OAuth 凭据时 difficulties = null；前端此时不显示选择器。
 * 请求不需要登录（公开数据）。 */
export async function apiBeatmapsetDifficulties(request: Request, env: Env, setIdStr: string) {
  const setId = Number(setIdStr);
  if (!Number.isInteger(setId) || setId <= 0) return json({ error: 'setId 非法' }, 400);
  // 每次查询都会外发 osu! API：与搜索共用独立限流桶（账号 / 匿名 IP）。
  const viewer = await sessionUser(request, env);
  const who = viewer ? `u:${(viewer as any).id}` : `ip:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`;
  if (!(await hit(env, 'search', who))) {
    return json({ error: '查询过于频繁，请稍后重试' }, 429, { 'Retry-After': '60' });
  }
  const config = getOsuOAuthConfig(env);
  try {
    const result = await lookupBeatmapset({ beatmapsetId: setId, beatmapId: null }, fetch, config);
    return json(result);
  } catch (e: any) {
    return errorResponse(e, 'lookupBeatmapset');
  }
}

/** PATCH /api/recommendations/:id { comment } — 更新推荐语（仅推荐人本人，2026-10-12）。 */
export async function apiRecommendationPatch(request: Request, env: Env, seg: string) {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  const id = Number(seg);
  const rec = Number.isInteger(id) ? await getRecommendation(env.DB, id) : null;
  if (!rec) return json({ error: '推荐不存在' }, 404);
  if ((rec as any).user_id !== a.user.id) return json({ error: '只能修改自己的推荐' }, 403);
  let body: any = null;
  try { body = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 64 * 1024))); }
  catch (error) { if ((error as { status?: number }).status === 413) return json({ error: '请求内容过大' }, 413); body = null; }
  let comment: string | null;
  try {
    comment = normalizeRecommendationComment(body?.comment);
  } catch (e: any) {
    return errorResponse(e, 'normalizeComment');
  }
  await updateRecommendationComment(env.DB, id, comment);
  const updated = await getRecommendation(env.DB, id);
  return json({ recommendation: updated });
}
