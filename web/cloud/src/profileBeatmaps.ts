/** Public works uploaded by a registered profile's osu! account. No recommendation rows are created. */
import { getClientToken, readOfficialBeatmapMetadata, type OfficialBeatmapMetadata } from './beatmapInfo';
import { recordOfficialProfileBeatmaps } from './beatmapMetadata';
import { queryOne } from './db';
import { getOsuOAuthConfig, type Env } from './env';
import { errorResponse, json } from './guards';
import { hit, rateLimitsEnabled } from './rateLimit';

export type ProfileBeatmapType = 'ranked' | 'pending' | 'graveyard' | 'guest';
export type BeatmapMode = 'osu' | 'taiko' | 'fruits' | 'mania';
export interface ProfileBeatmapDifficulty {
  id: number;
  version: string;
  stars: number | null;
  mode: BeatmapMode;
  bpm: number | null;
  length_seconds: number | null;
  is_guest?: boolean;
}
const PENDING_STATUSES = new Set(['pending', 'wip', 'qualified']);
const MODE_BY_INT: Record<number, BeatmapMode> = { 0: 'osu', 1: 'taiko', 2: 'fruits', 3: 'mania' };
const MODE_ORDER: Record<BeatmapMode, number> = { osu: 0, taiko: 1, fruits: 2, mania: 3 };
const isProfileBeatmapType = (v: string | null): v is ProfileBeatmapType =>
  v === 'ranked' || v === 'pending' || v === 'graveyard' || v === 'guest';
const matchesProfileBeatmapType = (status: string, type: ProfileBeatmapType): boolean =>
  type === 'pending' ? PENDING_STATUSES.has(status) : status === type;
function readBeatmapMode(b: Record<string, unknown>): BeatmapMode {
  if (b.mode === 'osu' || b.mode === 'taiko' || b.mode === 'fruits' || b.mode === 'mania') return b.mode;
  if (typeof b.mode_int === 'number' && b.mode_int in MODE_BY_INT) return MODE_BY_INT[b.mode_int];
  return 'osu';
}
export interface ProfileBeatmap extends OfficialBeatmapMetadata {
  beatmapset_id: number;
  beatmap_id: number | null;
  osu_url: string;
  title: string | null;
  artist: string | null;
  mapper: string | null;
  difficulty: string | null;
  stars: number | null;
  bpm: number | null;
  background: string | null;
  preview_url: string | null;
  status: ProfileBeatmapType;
  map_status: string;
  difficulties: ProfileBeatmapDifficulty[];
}
export interface ProfileBeatmapCounts {
  ranked: number | null;
  pending: number | null;
  guest: number | null;
  graveyard: number | null;
}
export interface ProfileBeatmapPage { beatmaps: ProfileBeatmap[]; nextOffset: number | null }
const PAGE_SIZE = 12;
const MAX_OFFSET = 120_000;
const CACHE_MS = 5 * 60_000;
const MAX_CACHED_PAGES = 128;
const MAX_IN_FLIGHT = 32;
const REQUEST_TIMEOUT_MS = 12_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
interface PageCache {
  credentials: string;
  counts: Map<number, { expires: number; counts: ProfileBeatmapCounts }>;
  pages: Map<string, { expires: number; page: ProfileBeatmapPage }>;
  inFlight: Set<{ expiresAt: number }>;
}
const cachesByDatabase = new WeakMap<D1Database, PageCache>();
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const positiveId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const text = (s: unknown): string | null => typeof s === 'string' ? s : null;
const number = (n: unknown): number | null => typeof n === 'number' && Number.isFinite(n) ? n : null;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

async function readBody(response: Response, signal: AbortSignal): Promise<string> {
  if (Number(response.headers.get('Content-Length')) > MAX_RESPONSE_BYTES) throw fail(502, 'osu! 谱面列表响应过大，请稍后重试');
  if (!response.body) throw fail(502, 'osu! 谱面列表响应异常，请稍后重试');
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  let size = 0; let result = ''; const decoder = new TextDecoder();
  try {
    while (true) {
      if (signal.aborted) throw fail(502, 'osu! 谱面加载超时，请稍后重试');
      const { done, value } = await reader.read();
      if (done) return result + decoder.decode();
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) { cancel(); throw fail(502, 'osu! 谱面列表响应过大，请稍后重试'); }
      result += decoder.decode(value, { stream: true });
    }
  } finally { signal.removeEventListener('abort', cancel); reader.releaseLock(); }
}

function toBeatmap(value: unknown, osuId: number, type: ProfileBeatmapType): ProfileBeatmap | null {
  if (!record(value) || !positiveId(value.id) || !positiveId(value.user_id) || typeof value.status !== 'string') {
    throw fail(502, 'osu! 谱面列表响应异常，请稍后重试');
  }
  if (type === 'guest') {
    // Guest sets are hosted by someone else and can have any status (ranked, loved, pending, graveyard, etc.).
    if (value.user_id === osuId) return null;
  } else {
    // The ranked endpoint may include approved maps; the pending endpoint includes pending, wip, and qualified maps.
    // Guest authorship does not establish set ownership.
    if (value.user_id !== osuId || !matchesProfileBeatmapType(value.status, type)) return null;
  }
  const diffs = (Array.isArray(value.beatmaps) ? value.beatmaps : []).filter((b): b is Record<string, unknown> =>
    record(b) && positiveId(b.id) && b.beatmapset_id === value.id);
  const setBpm = number(value.bpm);
  const difficulties: ProfileBeatmapDifficulty[] = diffs.map((b) => {
    const mode = readBeatmapMode(b);
    const stars = number(b.difficulty_rating);
    const isGuestDiff = type === 'guest' && (
      b.user_id === osuId ||
      (Array.isArray(b.owners) && b.owners.some((o) => record(o) && o.id === osuId))
    );
    const entry: ProfileBeatmapDifficulty = {
      id: b.id as number,
      version: text(b.version) ?? '',
      stars,
      mode,
      bpm: number(b.bpm) ?? setBpm,
      length_seconds: number(b.total_length) ?? number(b.hit_length),
    };
    if (isGuestDiff) entry.is_guest = true;
    return entry;
  }).sort((a, b) =>
    MODE_ORDER[a.mode] - MODE_ORDER[b.mode] ||
    (a.stars ?? -1) - (b.stars ?? -1) ||
    a.id - b.id,
  );
  const guestDiffs = type === 'guest' ? difficulties.filter((d) => d.is_guest) : [];
  const candidatePool = guestDiffs.length ? guestDiffs : difficulties;
  const osuPool = candidatePool.filter((d) => d.mode === 'osu');
  const pool = osuPool.length ? osuPool : candidatePool;
  const selected = pool.reduce<ProfileBeatmapDifficulty | null>((best, d) =>
    !best || (d.stars ?? 0) > (best.stars ?? 0) ? d : best, null);
  return {
    beatmapset_id: value.id,
    beatmap_id: selected ? selected.id : null,
    osu_url: `https://osu.ppy.sh/beatmapsets/${value.id}`,
    title: text(value.title), artist: text(value.artist), mapper: text(value.creator),
    ...readOfficialBeatmapMetadata(value),
    difficulty: selected ? (selected.version || null) : null, stars: selected ? selected.stars : null, bpm: setBpm,
    background: `https://assets.ppy.sh/beatmaps/${value.id}/covers/card.jpg`,
    preview_url: `https://b.ppy.sh/preview/${value.id}.mp3`,
    status: type,
    map_status: value.status,
    difficulties,
  };
}

async function fetchProfileJson(url: string, config: ReturnType<typeof getOsuOAuthConfig>, fetchImpl: typeof fetch): Promise<unknown> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | null = null;
  // Keep a bound over token acquisition, response headers, and body consumption.
  const expired = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => { controller.abort(); reject(fail(502, 'osu! 谱面加载超时，请稍后重试')); }, REQUEST_TIMEOUT_MS);
  });
  try {
    return await Promise.race([expired, (async () => {
      const token = await getClientToken(fetchImpl, config);
      if (controller.signal.aborted) throw fail(502, 'osu! 谱面加载超时，请稍后重试');
      const response = await fetchImpl(url, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` }, signal: controller.signal,
      });
      if (!response.ok) throw fail(502, 'osu! 谱面暂时无法加载，请稍后重试');
      const body = await readBody(response, controller.signal);
      return JSON.parse(body);
    })()]);
  } catch (err) {
    if (record(err) && typeof err.status === 'number') throw err;
    throw fail(502, 'osu! 谱面暂时无法加载，请稍后重试');
  } finally { clearTimeout(timeout); }
}

function parsePage(data: unknown, osuId: number, type: ProfileBeatmapType, offset: number): ProfileBeatmapPage {
  if (!Array.isArray(data) || data.length > PAGE_SIZE) throw fail(502, 'osu! 谱面列表响应异常，请稍后重试');
  const seen = new Set<number>();
  const beatmaps = data.map(value => toBeatmap(value, osuId, type)).filter((b): b is ProfileBeatmap => {
    if (!b || seen.has(b.beatmapset_id)) return false;
    seen.add(b.beatmapset_id); return true;
  });
  // Advance over the raw upstream page, including filtered statuses/owners and duplicate sets.
  return { beatmaps, nextOffset: data.length === PAGE_SIZE ? offset + data.length : null };
}

function parseCounts(data: unknown): ProfileBeatmapCounts {
  if (!record(data)) throw fail(502, 'osu! 谱面统计响应异常，请稍后重试');
  const count = (type: ProfileBeatmapType) => {
    const value = data[`${type}_beatmapset_count`];
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
  };
  return { ranked: count('ranked'), pending: count('pending'), guest: count('guest'), graveyard: count('graveyard') };
}

/** GET /api/users/:osuId/beatmaps?type=ranked|pending|graveyard|guest&offset=0 */
export async function apiUserBeatmaps(request: Request, env: Env, seg: string, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const osuId = parseProfileId(seg);
  if (!osuId) return json({ error: '用户不存在' }, 404);
  const params = new URL(request.url).searchParams;
  const type = params.get('type');
  const offsetText = params.get('offset') ?? '0';
  const offset = Number(offsetText);
  if (!isProfileBeatmapType(type) || !/^(0|[1-9]\d*)$/.test(offsetText) || !Number.isSafeInteger(offset) || offset > MAX_OFFSET || offset % PAGE_SIZE !== 0 || params.getAll('type').length !== 1 || params.getAll('offset').length > 1) {
    return json({ error: '谱面分类或分页参数无效' }, 422);
  }
  return profileResponse(request, env, osuId, fetchImpl, { type, offset });
}

function parseProfileId(seg: string) {
  const id = Number(seg);
  return /^[1-9]\d*$/.test(seg) && positiveId(id) ? id : null;
}

export async function apiUserBeatmapCounts(request: Request, env: Env, seg: string, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const osuId = parseProfileId(seg);
  if (!osuId) return json({ error: '用户不存在' }, 404);
  return profileResponse(request, env, osuId, fetchImpl);
}

async function profileResponse(request: Request, env: Env, osuId: number, fetchImpl: typeof fetch, pageParams?: { type: ProfileBeatmapType; offset: number }): Promise<Response> {
  try {
    if (rateLimitsEnabled(env) && !(await hit(env, 'search', `ip:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`))) {
      return json({ error: '谱面读取太频繁，请稍后再试' }, 429, { 'Retry-After': '60', 'Cache-Control': 'no-store' });
    }
    const user = await queryOne(env.DB, 'SELECT id FROM users WHERE osu_id = ? AND COALESCE(is_system_user, 0) = 0', [osuId]);
    if (!user) return json({ error: '用户不存在' }, 404);
    const config = getOsuOAuthConfig(env);
    if (!config.configured) return json({ error: 'osu! 谱面服务暂时不可用，请稍后重试' }, 503);
    const credentials = JSON.stringify([config.clientId, config.clientSecret]);
    let cache = cachesByDatabase.get(env.DB);
    if (!cache || cache.credentials !== credentials) {
      cache = { credentials, counts: new Map(), pages: new Map(), inFlight: new Set() }; cachesByDatabase.set(env.DB, cache);
    }
    const key = pageParams ? `${osuId}:${pageParams.type}:${pageParams.offset}` : '';
    const now = Date.now();
    const cached = pageParams ? cache.pages.get(key) : cache.counts.get(osuId);
    const headers = { 'Cache-Control': 'public, max-age=60' };
    if (cached && cached.expires > now) return json('page' in cached ? cached.page : cached.counts, 200, headers);
    for (const slot of cache.inFlight) { if (slot.expiresAt <= now) cache.inFlight.delete(slot); }
    if (cache.inFlight.size >= MAX_IN_FLIGHT) return json({ error: '谱面服务繁忙，请稍后重试' }, 503, { 'Retry-After': '5', 'Cache-Control': 'no-store' });
    const slot = { expiresAt: now + REQUEST_TIMEOUT_MS + 1_000 };
    cache.inFlight.add(slot);
    try {
      const base = `https://osu.ppy.sh/api/v2/users/${osuId}`;
      if (!pageParams) {
        const counts = parseCounts(await fetchProfileJson(base + '?key=id', config, fetchImpl));
        if (cache.counts.size >= MAX_CACHED_PAGES) cache.counts.delete(cache.counts.keys().next().value!);
        cache.counts.set(osuId, { expires: Date.now() + CACHE_MS, counts });
        return json(counts, 200, headers);
      }
      const { type, offset } = pageParams;
      const data = await fetchProfileJson(`${base}/beatmapsets/${type}?limit=${PAGE_SIZE}&offset=${offset}`, config, fetchImpl);
      const page = parsePage(data, osuId, type, offset);
      // A catalog write failure must not hide otherwise valid official profile works.
      // Never record guest sets under the guest mapper's owner_osu_id.
      if (type !== 'guest') {
        const ownedBeatmaps = page.beatmaps.filter(
          (b): b is ProfileBeatmap & { status: 'ranked' | 'pending' | 'graveyard' } => b.status !== 'guest',
        );
        await recordOfficialProfileBeatmaps(env.DB, osuId, ownedBeatmaps).catch(() => {});
      }
      if (cache.pages.size >= MAX_CACHED_PAGES) cache.pages.delete(cache.pages.keys().next().value!);
      cache.pages.set(key, { expires: Date.now() + CACHE_MS, page });
      return json(page, 200, headers);
    } finally {
      cache.inFlight.delete(slot);
    }
  } catch (err) { return errorResponse(err, 'profileBeatmaps'); }
}
