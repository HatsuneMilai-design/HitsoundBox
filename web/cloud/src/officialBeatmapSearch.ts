/** Public osu! search proxy. Query/page caches are ephemeral; no local content index is written.
 * Public scope/cursor: https://osu.ppy.sh/docs/index.html#search-beatmapset
 * Query/filter contract: ppy/osu-web app/Libraries/Search/BeatmapsetSearchRequestParams.php.
 */
import { getClientToken, readOfficialBeatmapMetadata, type OfficialBeatmapMetadata } from './beatmapInfo';
import { getOsuOAuthConfig, type Env } from './env';
import { json } from './guards';
import { hit } from './rateLimit';

export interface OfficialBeatmapHit extends OfficialBeatmapMetadata {
  id: 0; user_id: 0; created_at: ''; comment: null;
  beatmapset_id: number; beatmap_id: number | null; uploader_osu_id: number;
  title: string | null; artist: string | null; mapper: string | null; difficulty: string | null;
  stars: number | null; bpm: number | null; background: string; preview_url: string; osu_url: string;
  search_source: 'official'; owner_username: 'osu! 官网'; status: string;
  official_metadata_complete: boolean;
}
export interface OfficialBeatmapSearchPage { beatmaps: OfficialBeatmapHit[]; nextCursor: string | null }
const CACHE_MS = 5 * 60_000;
const MAX_CACHED_PAGES = 128;
const MAX_CACHE_BYTES = 8 * 1024 * 1024;
const MAX_IN_FLIGHT = 2;
const REQUEST_TIMEOUT_MS = 12_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_COOLDOWN_MS = 24 * 60 * 60_000;
const CURSOR_PATTERN = /^[A-Za-z0-9+/_-]+={0,2}$/;
const UNAVAILABLE = 'osu! 官网谱面搜索暂时不可用，请稍后重试';
const LIMITED = 'osu! 官网谱面搜索请求过于频繁，请稍后重试';
class SearchError extends Error {
  constructor(readonly status: number, message = UNAVAILABLE, readonly retryAfter?: number) { super(message); }
}
interface SearchCache {
  credentials: string; cooldownUntil: number; bytes: number;
  pages: Map<string, { expires: number; bytes: number; page: OfficialBeatmapSearchPage }>;
  inFlight: Set<{ expiresAt: number }>;
}
const caches = new WeakMap<D1Database, SearchCache>();
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const positiveId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const text = (value: unknown): string | null => typeof value === 'string' && value.length <= 1024 ? value : null;
const number = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const validCursor = (value: unknown): value is string => typeof value === 'string' && value.length <= 2048 && CURSOR_PATTERN.test(value);

// Only an entire Chinese category alias changes filters. Mixed/advanced queries retain official search syntax.
const aliases = new Map<string, readonly [string, number]>();
for (const [id, names] of [
  [1, ['未指定']], [2, ['游戏', '游戏音乐', '遊戲', '电子游戏', '電子遊戲']], [3, ['动漫', '动画', '動漫', '動畫']],
  [4, ['摇滚', '搖滾']], [5, ['流行']], [6, ['其他']], [7, ['新奇']], [9, ['嘻哈', '说唱', '說唱']],
  [10, ['电子', '电子乐', '電子', '電子樂']], [11, ['金属', '金屬']], [12, ['古典']], [13, ['民谣', '民謠']], [14, ['爵士']],
] as const) for (const name of names) aliases.set(name, ['g', id]);
for (const [id, names] of [
  [2, ['英语', '英文']], [3, ['日语', '日文']], [4, ['中文', '汉语', '漢語']], [5, ['纯音乐', '器乐', '純音樂']],
  [6, ['韩语', '韩文', '韓語']], [7, ['法语']], [8, ['德语']], [9, ['瑞典语', '瑞典語']],
  [10, ['西班牙语']], [11, ['意大利语', '意大利語']], [12, ['俄语']], [13, ['波兰语', '波蘭語']],
] as const) for (const name of names) aliases.set(name, ['l', id]);

function toBeatmap(value: unknown): OfficialBeatmapHit | null {
  if (!record(value) || !positiveId(value.id) || !positiveId(value.user_id)
    || typeof value.status !== 'string' || !/^[a-z_]{1,40}$/.test(value.status)) throw new SearchError(502);
  if (value.nsfw === true) return null;
  if (value.beatmaps != null && (!Array.isArray(value.beatmaps) || value.beatmaps.length > 1000)) throw new SearchError(502);
  const diffs = (Array.isArray(value.beatmaps) ? value.beatmaps : []).filter((diff): diff is Record<string, unknown> =>
    record(diff) && positiveId(diff.id) && diff.beatmapset_id === value.id);
  const osuDiffs = diffs.filter(diff => diff.mode === 'osu' || diff.mode_int === 0);
  const selected = (osuDiffs.length ? osuDiffs : diffs).reduce<Record<string, unknown> | null>((best, diff) =>
    !best || (number(diff.difficulty_rating) ?? 0) > (number(best.difficulty_rating) ?? 0) ? diff : best, null);
  const metadata = readOfficialBeatmapMetadata(value);
  const complete = typeof metadata.tags === 'string' && typeof metadata.genre_id === 'number' && typeof metadata.language_id === 'number';
  return {
    id: 0, user_id: 0, created_at: '', comment: null, beatmapset_id: value.id,
    beatmap_id: selected ? selected.id as number : null, uploader_osu_id: value.user_id,
    title: text(value.title), artist: text(value.artist), mapper: text(value.creator),
    difficulty: text(selected?.version), stars: number(selected?.difficulty_rating), bpm: number(value.bpm),
    background: `https://assets.ppy.sh/beatmaps/${value.id}/covers/card.jpg`,
    preview_url: `https://b.ppy.sh/preview/${value.id}.mp3`, osu_url: `https://osu.ppy.sh/beatmapsets/${value.id}`,
    search_source: 'official', owner_username: 'osu! 官网', status: value.status,
    ...metadata, official_metadata_complete: complete,
  };
}

function retryDelay(value: string | null): number {
  const seconds = Number(value);
  const delay = value && Number.isFinite(seconds) ? seconds * 1000 : value ? Date.parse(value) - Date.now() : NaN;
  return Number.isFinite(delay) && delay > 0 ? Math.min(delay, MAX_COOLDOWN_MS) : 60_000;
}
function cooldown(cache: SearchCache, delay: number) {
  cache.cooldownUntil = Math.max(cache.cooldownUntil, Date.now() + Math.min(Math.max(delay, 1000), MAX_COOLDOWN_MS));
  return new SearchError(429, LIMITED, Math.ceil((cache.cooldownUntil - Date.now()) / 1000));
}

async function readBody(response: Response, signal: AbortSignal): Promise<string> {
  if (!response.body) throw new SearchError(502);
  if (Number(response.headers.get('Content-Length')) > MAX_RESPONSE_BYTES) {
    void response.body.cancel().catch(() => {}); throw new SearchError(502);
  }
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  let size = 0; let body = ''; const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
  try {
    while (true) {
      if (signal.aborted) throw new SearchError(499, '搜索已取消');
      const { done, value } = await reader.read();
      if (signal.aborted) throw new SearchError(499, '搜索已取消');
      if (done) return body + decoder.decode();
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) { cancel(); throw new SearchError(502); }
      body += decoder.decode(value, { stream: true });
    }
  } catch (error) { cancel(); throw error; }
  finally { signal.removeEventListener('abort', cancel); reader.releaseLock(); }
}

async function fetchPage(env: Env, upstream: URL, cursor: string | null, cache: SearchCache,
  controller: AbortController, fetchImpl: typeof fetch): Promise<OfficialBeatmapSearchPage> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let aborted: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    aborted = () => reject(new SearchError(499, '搜索已取消'));
    controller.signal.addEventListener('abort', aborted, { once: true });
    timer = setTimeout(() => {
      reject(new SearchError(502, 'osu! 官网谱面搜索超时，请重试'));
      controller.abort();
    }, REQUEST_TIMEOUT_MS);
  });
  try {
    return await Promise.race([stopped, (async () => {
      if (!(await hit({ ...env, RATE_LIMIT_SEARCH: '45' }, 'search', 'osu:official-search'))) throw new SearchError(429, LIMITED, 60);
      if (controller.signal.aborted) throw new SearchError(499, '搜索已取消');
      const token = await getClientToken(fetchImpl, getOsuOAuthConfig(env));
      if (controller.signal.aborted) throw new SearchError(499, '搜索已取消');
      const response = await fetchImpl(upstream.href, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` }, signal: controller.signal, redirect: 'manual',
      });
      if (response.status === 429) {
        void response.body?.cancel().catch(() => {});
        throw cooldown(cache, retryDelay(response.headers.get('Retry-After')));
      }
      if (!response.ok) { void response.body?.cancel().catch(() => {}); throw new SearchError(502); }
      const data: unknown = JSON.parse(await readBody(response, controller.signal));
      if (!record(data) || !Array.isArray(data.beatmapsets) || data.beatmapsets.length > 50
        || (data.cursor_string != null && !validCursor(data.cursor_string))) throw new SearchError(502);
      const nextCursor = typeof data.cursor_string === 'string' ? data.cursor_string : null;
      if (cursor && nextCursor === cursor) throw new SearchError(502);
      const unique = new Map<number, OfficialBeatmapHit>();
      for (const value of data.beatmapsets) { const map = toBeatmap(value); if (map && !unique.has(map.beatmapset_id)) unique.set(map.beatmapset_id, map); }
      return { beatmaps: [...unique.values()], nextCursor };
    })()]);
  } catch (error) {
    if (error instanceof SearchError) throw error;
    // Token endpoint failures carry only these safe, structured fields into the shared cooldown.
    if (record(error) && error.upstreamStatus === 429) {
      throw cooldown(cache, typeof error.retryAfterMs === 'number' && Number.isFinite(error.retryAfterMs) ? error.retryAfterMs : 60_000);
    }
    throw new SearchError(502);
  } finally {
    clearTimeout(timer);
    if (aborted) controller.signal.removeEventListener('abort', aborted);
  }
}

function savePage(cache: SearchCache, key: string, page: OfficialBeatmapSearchPage) {
  for (const [cachedKey, entry] of cache.pages) {
    if (entry.expires <= Date.now()) { cache.bytes -= entry.bytes; cache.pages.delete(cachedKey); }
  }
  const bytes = new TextEncoder().encode(JSON.stringify(page)).byteLength;
  while (cache.pages.size && (cache.pages.size >= MAX_CACHED_PAGES || cache.bytes + bytes > MAX_CACHE_BYTES)) {
    const oldest = cache.pages.keys().next().value!;
    cache.bytes -= cache.pages.get(oldest)!.bytes; cache.pages.delete(oldest);
  }
  if (bytes <= MAX_CACHE_BYTES) { cache.pages.set(key, { page, bytes, expires: Date.now() + CACHE_MS }); cache.bytes += bytes; }
}

/** GET /api/beatmaps/search?q=...&cursor=...; client credentials provide public, anonymous results. */
export async function apiOfficialBeatmapSearch(request: Request, env: Env, fetchImpl: typeof fetch = fetch): Promise<Response> {
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: '不支持的请求方法' }, 405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' });
    const params = new URL(request.url).searchParams;
    const query = (params.get('q') ?? '').trim(); const cursor = params.get('cursor');
    if (params.getAll('q').length !== 1 || !query || query.length > 200 || [...query].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
      || params.getAll('cursor').length > 1 || (cursor !== null && !validCursor(cursor))) throw new SearchError(422, '搜索词或分页参数无效');
    if (request.method === 'HEAD') return new Response(null, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
    if (request.signal.aborted) throw new SearchError(499, '搜索已取消');
    if (!(await hit(env, 'search', `ip:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`))) throw new SearchError(429, LIMITED, 60);
    const config = getOsuOAuthConfig(env);
    if (!config.configured) throw new SearchError(503);
    if (request.signal.aborted) throw new SearchError(499, '搜索已取消');
    const credentials = JSON.stringify([config.clientId, config.clientSecret]);
    let cache = caches.get(env.DB);
    if (!cache || cache.credentials !== credentials) { cache = { credentials, cooldownUntil: 0, bytes: 0, pages: new Map(), inFlight: new Set() }; caches.set(env.DB, cache); }
    const upstream = new URL('https://osu.ppy.sh/api/v2/beatmapsets/search');
    upstream.searchParams.set('q', query); upstream.searchParams.set('s', 'any'); upstream.searchParams.set('nsfw', 'false');
    const alias = aliases.get(query);
    if (alias) { upstream.searchParams.set('q', ''); upstream.searchParams.set(alias[0], String(alias[1])); }
    if (cursor) upstream.searchParams.set('cursor_string', cursor);
    const key = upstream.search;
    const now = Date.now();
    const cached = cache.pages.get(key);
    if (cached && cached.expires > now) return json(cached.page, 200, { 'Cache-Control': 'public, max-age=60' });
    if (cached) { cache.bytes -= cached.bytes; cache.pages.delete(key); }
    if (cache.cooldownUntil > now) throw new SearchError(429, LIMITED, Math.ceil((cache.cooldownUntil - now) / 1000));
    for (const slot of cache.inFlight) { if (slot.expiresAt <= now) cache.inFlight.delete(slot); }
    if (cache.inFlight.size >= MAX_IN_FLIGHT) throw new SearchError(503, UNAVAILABLE, 5);
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    request.signal.addEventListener('abort', onAbort, { once: true });
    if (request.signal.aborted) controller.abort();
    const slot = { expiresAt: now + REQUEST_TIMEOUT_MS + 1_000 };
    cache.inFlight.add(slot);
    try {
      const page = await fetchPage(env, upstream, cursor, cache, controller, fetchImpl);
      if (!controller.signal.aborted) savePage(cache, key, page);
      return json(page, 200, { 'Cache-Control': 'public, max-age=60' });
    } finally {
      request.signal.removeEventListener('abort', onAbort);
      cache.inFlight.delete(slot);
    }
  } catch (error) {
    const safe = error instanceof SearchError ? error : new SearchError(502);
    return json({ error: safe.message }, safe.status, { 'Cache-Control': 'no-store', ...(safe.retryAfter ? { 'Retry-After': String(safe.retryAfter) } : {}) });
  }
}
