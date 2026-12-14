/**
 * beatmapInfo.ts — server/beatmapInfo.mjs 的逐字移植（osu! 谱面链接解析 + 元数据抓取）。
 *
 * Pure-ish & testable: every network call goes through an injectable fetch.
 *   parseBeatmapUrl(url)          → { beatmapsetId, beatmapId } or throws {status:422}
 *   fetchBeatmapInfo(ids, fetchImpl, config)
 *     → OAuth client-credentials API path when config.configured,
 *       else public-page HTML fallback (og:title / og:image).
 * Errors: thrown Error with .status (422 bad link / 502 osu-side failure).
 *
 * 注：原实现的进程内 client-credentials token 缓存（cachedToken）在 Workers 里
 * 每个 isolate 各自缓存（语义等价；冷启动多换一次 token，可接受）。
 */

const OSU_HOSTS = new Set(['osu.ppy.sh', 'www.osu.ppy.sh', 'old.ppy.sh']);

// IDs are stable; names in the website JSON can be translated by the current locale.
// https://github.com/ppy/osu-api/wiki and osu! wiki Beatmap/Genre_and_language.
export const OSU_GENRES: Readonly<Record<number, string>> = {
  1: 'Unspecified', 2: 'Video Game', 3: 'Anime', 4: 'Rock', 5: 'Pop', 6: 'Other',
  7: 'Novelty', 9: 'Hip Hop', 10: 'Electronic', 11: 'Metal', 12: 'Classical', 13: 'Folk', 14: 'Jazz',
};
export const OSU_LANGUAGES: Readonly<Record<number, string>> = {
  1: 'Unspecified', 2: 'English', 3: 'Japanese', 4: 'Chinese', 5: 'Instrumental', 6: 'Korean',
  7: 'French', 8: 'German', 9: 'Swedish', 10: 'Spanish', 11: 'Italian', 12: 'Russian', 13: 'Polish', 14: 'Other',
};
export interface OfficialBeatmapMetadata {
  tags?: string | null;
  genre?: string | null;
  genre_id?: number | null;
  language?: string | null;
  language_id?: number | null;
}
interface BeatmapInfoIds { beatmapId?: number | null; strictBeatmap?: boolean }

/** Only call with an official API/page response, never a favorite/recommendation request body. */
export function readOfficialBeatmapMetadata(value: unknown): OfficialBeatmapMetadata {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const data = value as Record<string, unknown>;
  const result: OfficialBeatmapMetadata = {};
  // Do not truncate official tags: a tail tag must remain searchable too.
  if (typeof data.tags === 'string' && data.tags.length <= 65_536) result.tags = data.tags;
  for (const kind of ['genre', 'language'] as const) {
    const nested = data[kind];
    const id = data[`${kind}_id`] ?? (nested && typeof nested === 'object' ? (nested as Record<string, unknown>).id : undefined);
    const names = kind === 'genre' ? OSU_GENRES : OSU_LANGUAGES;
    if (typeof id === 'number' && Number.isSafeInteger(id) && names[id]) {
      result[`${kind}_id`] = id;
      result[kind] = names[id];
    }
  }
  return result;
}

/** Parse an osu! beatmap link. Throws err.status=422 with Chinese message. */
export function parseBeatmapUrl(url: any): {
  beatmapsetId: number | null;
  beatmapId: number | null;
  needsLookup?: boolean;
} {
  if (typeof url !== 'string' || !url.trim()) {
    throw Object.assign(new Error('链接无法识别：请输入 osu! 谱面链接'), { status: 422 });
  }
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw Object.assign(new Error('链接无法识别：不是合法的 URL'), { status: 422 });
  }
  if (!OSU_HOSTS.has(u.hostname)) {
    throw Object.assign(new Error('链接无法识别：只支持 osu.ppy.sh 谱面链接'), { status: 422 });
  }
  const p = u.pathname.replace(/\/+$/, '');

  // /beatmapsets/<setid>  (+ optional #<mode>/<beatmapid> fragment)
  let m = p.match(/^\/beatmapsets\/(\d+)$/);
  if (m) {
    const fm = u.hash.match(/^#\w+\/(\d+)/);
    return { beatmapsetId: Number(m[1]), beatmapId: fm ? Number(fm[1]) : null };
  }
  // legacy /s/<setid>
  m = p.match(/^\/s\/(\d+)$/);
  if (m) return { beatmapsetId: Number(m[1]), beatmapId: null };
  // beatmap-only: /beatmaps/<id> or legacy /b/<id> — set id unknown
  m = p.match(/^\/(?:beatmaps|b)\/(\d+)$/);
  if (m) return { beatmapsetId: null, beatmapId: Number(m[1]), needsLookup: true };

  throw Object.assign(new Error('链接无法识别：不是 osu! 谱面链接'), { status: 422 });
}

const UA = 'osu-sound-library/1.0 (+local app)';

async function readWithTimeout<T>(
  read: (signal: AbortSignal) => Promise<T>,
  timeoutMs = 10_000,
): Promise<T> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error('osu 接口暂时不可用（谱面请求超时）'), { status: 502 }));
      ctrl.abort();
    }, timeoutMs);
  });
  try {
    // The budget includes headers, body decoding, and any dependent beatmap-to-set lookup.
    return await Promise.race([expired, read(ctrl.signal)]);
  } finally { clearTimeout(timer); }
}

// Per-isolate, credential-scoped cache of resolved token values (never caches in-flight Promises across requests).
type ClientTokenState = { token?: string; expiresAt?: number };
const clientTokens = new WeakMap<typeof fetch, Map<string, ClientTokenState>>();

export async function getClientToken(fetchImpl: typeof fetch, config: { clientId: string; clientSecret: string }): Promise<string> {
  let cache = clientTokens.get(fetchImpl);
  if (!cache) { cache = new Map(); clientTokens.set(fetchImpl, cache); }
  const key = JSON.stringify([config.clientId, config.clientSecret]);
  let state = cache.get(key);
  if (!state) {
    if (cache.size >= 8) cache.delete(cache.keys().next().value!);
    state = {}; cache.set(key, state);
  }
  if (state.token && (state.expiresAt ?? 0) > Date.now() + 30_000) return state.token;
  const { token, expiresAt } = await requestClientToken(fetchImpl, config);
  state.token = token;
  state.expiresAt = expiresAt;
  return token;
}

async function requestClientToken(fetchImpl: typeof fetch, config: { clientId: string; clientSecret: string }) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(Object.assign(new Error('osu 接口暂时不可用（token 请求超时）'), { status: 502 }));
    }, 10_000);
  });
  try {
    // The timeout covers the body too; otherwise a stalled JSON body would poison shared pending state.
    return await Promise.race([expired, (async () => {
      const res = await fetchImpl('https://osu.ppy.sh/oauth/token', {
        method: 'POST', signal: controller.signal,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'User-Agent': UA,
        },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: String(config.clientId),
          client_secret: String(config.clientSecret),
          scope: 'public',
        }).toString(),
      });
      if (!res.ok) {
        throw Object.assign(new Error(`osu 接口暂时不可用（token HTTP ${res.status}）`), {
          status: 502, upstreamStatus: res.status, retryAfterMs: retryAfterMs(res.headers.get('Retry-After')),
        });
      }
      const data = (await res.json()) as any;
      if (typeof data?.access_token !== 'string' || !data.access_token) {
        throw Object.assign(new Error('osu 接口暂时不可用（token 响应异常）'), { status: 502 });
      }
      return {
        token: data.access_token as string,
        expiresAt: Date.now() + Number(data.expires_in ?? 3600) * 1000,
      };
    })()]);
  } finally { clearTimeout(timer); }
}

/**
 * Pick a difficulty: explicit beatmapId wins; else highest-star osu!-mode diff.
 * strict（2026-10-12 推荐时选难度）：用户明确选的难度不在该谱面集里 → 422，不静默换成别的难度。
 */
function pickDifficulty(beatmaps: any, beatmapId: number | null, strict = false) {
  if (!Array.isArray(beatmaps) || beatmaps.length === 0) return null;
  if (beatmapId != null) {
    const hit = beatmaps.find((b) => b.id === beatmapId);
    if (hit) return hit;
    if (strict) throw Object.assign(new Error('所选难度不属于这个谱面集'), { status: 422 });
  }
  const osuMode = beatmaps.filter((b) => b.mode === 'osu' || b.mode_int === 0);
  const pool = osuMode.length ? osuMode : beatmaps;
  return pool.reduce((a, b) => ((b.difficulty_rating ?? 0) > (a.difficulty_rating ?? 0) ? b : a));
}

/** 谱面集原始数据（OAuth API）；难度链接先解析出谱面集 ID。 */
async function fetchSetViaApi(ids: any, fetchImpl: typeof fetch, config: any, identityMismatchStatus: 422 | 502 = 502): Promise<{ setId: number; data: any }> {
  const token = await getClientToken(fetchImpl, config);
  return readWithTimeout(async signal => {
    let setId = ids.beatmapsetId;
    if (setId == null && ids.beatmapId != null) {
      // Both requests consume one metadata budget, including their response bodies.
      const res = await fetchImpl(
        `https://osu.ppy.sh/api/v2/beatmaps/${ids.beatmapId}`,
        { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': UA }, signal },
      );
      if (!res.ok) {
        throw Object.assign(new Error(`osu 接口暂时不可用（beatmap HTTP ${res.status}）`), {
          status: 502,
        });
      }
      const preset = (await res.json()) as any;
      setId = preset.beatmapset_id;
    }
    if (signal.aborted) throw Object.assign(new Error('osu 接口暂时不可用（谱面请求超时）'), { status: 502 });
    const res = await fetchImpl(
      `https://osu.ppy.sh/api/v2/beatmapsets/${setId}`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': UA }, signal },
    );
    if (!res.ok) {
      throw Object.assign(new Error(`osu 接口暂时不可用（beatmapset HTTP ${res.status}）`), {
        status: 502, upstreamStatus: res.status, retryAfterMs: retryAfterMs(res.headers.get('Retry-After')),
      });
    }
    const data = (await res.json()) as any;
    if (!Number.isSafeInteger(setId) || setId <= 0 || !Number.isSafeInteger(data?.id) || data.id <= 0) {
      throw Object.assign(new Error('osu 接口暂时不可用（谱面集响应不匹配）'), { status: 502 });
    }
    if (data.id !== setId) {
      throw Object.assign(new Error('官网谱面与难度归属不匹配'), { status: identityMismatchStatus });
    }
    return { setId, data };
  });
}

/** Ownership proof must come from the official set uploader, never creator text or guest difficulty owners. */
export async function fetchOfficialBeatmapOwnership(
  ids: { beatmapsetId: number | null; beatmapId: number },
  fetchImpl: typeof fetch = fetch,
  config: { configured: boolean; clientId: string; clientSecret: string },
): Promise<{ beatmapsetId: number; uploaderOsuId: number; beatmapIds: number[] }> {
  const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
  if (!config.configured || !positive(ids.beatmapId) || (ids.beatmapsetId !== null && !positive(ids.beatmapsetId))) {
    throw Object.assign(new Error('暂时无法核验官网谱面归属'), { status: 502 });
  }
  const { setId, data } = await fetchSetViaApi(ids, fetchImpl, config, 422);
  const beatmaps = Array.isArray(data?.beatmaps) ? data.beatmaps : [];
  const selected = beatmaps.find((b: { id?: unknown }) => b.id === ids.beatmapId);
  if (!positive(setId) || data?.id !== setId || !positive(data?.user_id) || !selected || selected.beatmapset_id !== setId) {
    throw Object.assign(new Error('官网谱面与难度归属不匹配'), { status: 422 });
  }
  const beatmapIds = beatmaps.filter((b: { id?: unknown; beatmapset_id?: unknown }) => positive(b.id) && b.beatmapset_id === setId).map((b: { id: number }) => b.id);
  if (beatmapIds.length > 10000) throw Object.assign(new Error('官网难度数量异常'), { status: 502 });
  return { beatmapsetId: setId, uploaderOsuId: data.user_id, beatmapIds };
}

async function fetchViaApi(ids: any, fetchImpl: typeof fetch, config: any) {
  const { setId, data } = await fetchSetViaApi(ids, fetchImpl, config);
  return infoFromOfficialSet(setId, data, ids, 'osu-api');
}

function infoFromOfficialSet(setId: number, data: Record<string, unknown>, ids: BeatmapInfoIds, source: 'osu-api' | 'osu-html') {
  const diff = pickDifficulty(data.beatmaps, ids.beatmapId ?? null, ids.strictBeatmap === true);
  const text = (value: unknown): string | null => typeof value === 'string' ? value : null;
  const covers = data.covers && typeof data.covers === 'object' ? data.covers as Record<string, unknown> : null;
  return {
    beatmapsetId: setId,
    beatmapId: diff?.id ?? ids.beatmapId ?? null,
    title: text(data.title),
    artist: text(data.artist),
    mapper: text(data.creator),
    difficulty: diff?.version ?? null,
    stars: typeof diff?.difficulty_rating === 'number' ? diff.difficulty_rating : null,
    bpm: typeof data.bpm === 'number' ? data.bpm : null,
    background: text(covers?.card),
    preview_url: `https://b.ppy.sh/preview/${setId}.mp3`,
    ...readOfficialBeatmapMetadata(data),
    officialMetadataSource: source,
  };
}

function retryAfterMs(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(delay) && delay > 0 ? Math.min(delay, 24 * 60 * 60_000) : undefined;
}

function parseOg(html: string, prop: string) {
  // tolerate attribute order: property/content in any order, single or double quotes
  const re = new RegExp(`<meta[^>]+property=["']${prop}["'][^>]*>`, 'i');
  const tag = html.match(re)?.[0];
  if (!tag) return null;
  const c = tag.match(/content=["']([^"']*)["']/i);
  return c ? c[1] : null;
}

async function fetchViaHtml(setId: number, fetchImpl: typeof fetch, ids: BeatmapInfoIds = {}) {
  const html = await readWithTimeout(async signal => {
    const res = await fetchImpl(`https://osu.ppy.sh/beatmapsets/${setId}`, {
      headers: { 'User-Agent': UA, Accept: 'text/html', 'Accept-Language': 'en' }, signal,
    });
    if (!res.ok) {
      throw Object.assign(new Error(`osu 接口暂时不可用（页面 HTTP ${res.status}）`), {
        status: 502, upstreamStatus: res.status, retryAfterMs: retryAfterMs(res.headers.get('Retry-After')),
      });
    }
    return res.text();
  });
  // Official show.blade.php embeds the same set JSON used by the public API.
  // json-genres is an editor-only options list and is not the selected genre.
  const initial = html.match(/<script\b(?=[^>]*\bid\s*=\s*["']json-beatmapset["'])[^>]*>([\s\S]*?)<\/script\s*>/i);
  if (initial) {
    let data: unknown;
    try { data = JSON.parse(initial[1]); } catch { /* retain the minimal OG fallback */ }
    if (data) {
      if (typeof data !== 'object' || Array.isArray(data) || (data as Record<string, unknown>).id !== setId) {
        throw Object.assign(new Error('osu 页面谱面集响应不匹配'), { status: 502 });
      }
      return infoFromOfficialSet(setId, data as Record<string, unknown>, ids, 'osu-html');
    }
  }
  const ogTitle = parseOg(html, 'og:title'); // "Artist - Title" (may carry " · beatmap info")
  let artist = null;
  let title = null;
  if (ogTitle) {
    const cleaned = ogTitle.replace(/\s*·\s*beatmap info\s*$/i, '');
    const i = cleaned.indexOf(' - ');
    if (i > 0) {
      artist = cleaned.slice(0, i).trim();
      title = cleaned.slice(i + 3).trim();
    } else {
      title = cleaned.trim();
    }
  }
  return {
    beatmapsetId: setId,
    beatmapId: null, // HTML fallback cannot resolve difficulty ids
    title,
    artist,
    mapper: null,
    difficulty: null,
    stars: null,
    bpm: null,
    background: parseOg(html, 'og:image'),
    preview_url: `https://b.ppy.sh/preview/${setId}.mp3`,
    officialMetadataSource: null,
  };
}

/**
 * Fetch beatmapset metadata.
 * ids: { beatmapsetId, beatmapId, needsLookup? }
 * config: { configured, clientId, clientSecret }（云端来自 env/secret）
 */
export async function fetchBeatmapInfo(
  ids: any,
  fetchImpl: typeof fetch = fetch,
  config: any = { configured: false },
) {
  if (config.configured) {
    return fetchViaApi(ids, fetchImpl, config);
  }
  if (ids.beatmapsetId == null) {
    // no credentials → cannot resolve beatmap-only links
    throw Object.assign(new Error('链接无法识别：仅含难度 ID，请使用 beatmapsets 完整链接'), {
      status: 422,
    });
  }
  return fetchViaHtml(ids.beatmapsetId, fetchImpl, ids);
}

export interface BeatmapDifficultyOption {
  id: number;
  version: string;
  stars: number | null;
  /** osu / taiko / fruits / mania */
  mode: string;
}

const MODE_ORDER = ['osu', 'taiko', 'fruits', 'mania'];

/**
 * 推荐前查询谱面集与难度列表（2026-10-12）。没有 OAuth 凭据时 difficulties = null（HTML 回退拿不到难度），
 * 前端此时不提供难度选择，按原样式（自动选最高星 osu! 难度）推荐。
 * 返回的难度按模式（osu → taiko → catch → mania）再按星级升序。
 */
export async function lookupBeatmapset(ids: any, fetchImpl: typeof fetch = fetch, config: any = { configured: false }) {
  if (!config.configured) {
    if (ids.beatmapsetId == null) {
      throw Object.assign(new Error('链接无法识别：仅含难度 ID，请使用 beatmapsets 完整链接'), { status: 422 });
    }
    const info = await fetchViaHtml(ids.beatmapsetId, fetchImpl);
    return { beatmapsetId: info.beatmapsetId, beatmapId: ids.beatmapId ?? null, title: info.title, artist: info.artist, difficulties: null };
  }
  const { setId, data } = await fetchSetViaApi(ids, fetchImpl, config);
  const list: BeatmapDifficultyOption[] = (Array.isArray(data.beatmaps) ? data.beatmaps : [])
    .filter((b: any) => Number.isInteger(b?.id))
    .map((b: any) => ({
      id: b.id,
      version: typeof b.version === 'string' ? b.version : `#${b.id}`,
      stars: typeof b.difficulty_rating === 'number' ? b.difficulty_rating : null,
      mode: typeof b.mode === 'string' ? b.mode : 'osu',
    }));
  const rank = (m: string) => { const i = MODE_ORDER.indexOf(m); return i < 0 ? MODE_ORDER.length : i; };
  list.sort((a, b) => rank(a.mode) - rank(b.mode) || (a.stars ?? 0) - (b.stars ?? 0) || a.id - b.id);
  return { beatmapsetId: setId, beatmapId: ids.beatmapId ?? null, title: data.title ?? null, artist: data.artist ?? null, difficulties: list };
}
