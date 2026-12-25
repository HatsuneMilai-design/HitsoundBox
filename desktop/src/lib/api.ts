import { cachedFetchJson, invalidateCachedJson } from './cachedJson';
import { invalidateAudioCache } from './audioCache';
import { STABLE_BASE_URL, STABLE_INDEX_PREFIX } from './officialStable';
import type { BeatmapsetLookup, AdminCommentRow, AdminDashboard, AdminFileRow, AdminLibraryRow, AdminLogRow, AdminSettings, AdminUserRow, BeatmapRecommendation, CommentRow, CommunityLibrary, FavoriteGroups, LibraryDetail, LibraryRevisionDetail, LibraryVersion, LiveRoomStatusResponse, NotificationItem, NotificationPreferences, PublicSettings, PublicUserProfile, ReportKind, ReportRow, SearchResults, SoundsIndex, StorageInfo, TreeNode, User, UserRole, UserStatus } from '@/types';
import type { OfficialBeatmapSearchPage } from '@/types';

/** Encode each URL path segment separately (folder names contain #, &, spaces). */
export function soundUrl(relPath: string): string {
  if (relPath.startsWith(STABLE_INDEX_PREFIX)) {
    return STABLE_BASE_URL + '/' + relPath.slice(STABLE_INDEX_PREFIX.length).split('/').map(encodeURIComponent).join('/');
  }
  return '/sounds/' + relPath.split('/').map(encodeURIComponent).join('/');
}

export function downloadUrl(relPath: string): string {
  return '/api/download?path=' + encodeURIComponent(relPath);
}

/**
 * Generic sound fetch URL: community/registry entries may carry an absolute
 * path (`/community/<id>/…`) or full URL; plain relative paths resolve
 * against the official /sounds root.
 */
export function resolveSoundFetchUrl(pathOrUrl: string): string {
  if (pathOrUrl.startsWith('//')) throw new Error('Invalid sound URL');
  if (pathOrUrl.startsWith('/') || /^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return soundUrl(pathOrUrl);
}

/** Stream URL for a SoundEntry (community entries carry baseUrl). */
export function entryUrl(s: { path: string; baseUrl?: string }): string {
  // Phase I2: official-overlay rows are served from /sounds-extra
  if (s.path.startsWith('__extra__/')) {
    return (
      '/sounds-extra/' +
      s.path.slice('__extra__/'.length).split('/').map(encodeURIComponent).join('/')
    );
  }
  if (s.baseUrl) return s.baseUrl + '/' + s.path.split('/').map(encodeURIComponent).join('/');
  return soundUrl(s.path);
}

/** Download URL for a SoundEntry (community: same stream URL). */
export function entryDownloadUrl(s: { path: string; baseUrl?: string }): string {
  if (s.path.startsWith('__extra__/')) return entryUrl(s);
  return s.baseUrl ? entryUrl(s) : downloadUrl(s.path);
}

/**
 * 跨库唯一标识：不同音效库可含同名同路径文件（如官方库与社区库都有
 * taiko-normal-hitclap.wav），仅用 path 做 React key / 播放状态标识会碰撞。
 */
export function entryKey(s: { path: string; baseUrl?: string }): string {
  return (s.baseUrl ?? '') + '|' + s.path;
}

/** entryKey（baseUrl + '|' + path）→ 可 fetch 的 URL；畸形（无分隔符/空路径）返回 null。 */
export function entryKeyUrl(key: string): string | null {
  const sep = key.indexOf('|');
  if (sep < 0) return null;
  const baseUrl = key.slice(0, sep);
  const path = key.slice(sep + 1);
  const localBase = /^\/(?:community\/\d+|sounds|sounds-extra|samples(?:\/[\w.-]+)*)$/;
  const dotSegment = (value: string) => value.split('/').some((segment) => segment === '..' || segment === '.');
  if (!path || dotSegment(baseUrl) || baseUrl.includes('://') || (baseUrl && !localBase.test(baseUrl))) return null;
  // eslint-disable-next-line no-control-regex
  if (dotSegment(path) || /[\u0000-\u001f\u007f]/.test(path)) return null;
  return entryUrl({ path, baseUrl: baseUrl || undefined });
}

async function responseError(res: Response): Promise<never> {
  let hint: string | undefined;
  let fields: Record<string, string> | undefined;
  try {
    const body = await res.json();
    hint = body.hint || body.error;
    fields = body.fields;
  } catch {
    /* ignore */
  }
  const err = new Error(hint || `HTTP ${res.status}`) as Error & {
    status?: number;
    fields?: Record<string, string>;
  };
  err.status = res.status;
  err.fields = fields;
  throw err;
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const writing = !['GET', 'HEAD'].includes((init?.method ?? 'GET').toUpperCase()) &&
    /^\/api\/(?:libraries(?:\/|$)|files\/tag(?:\/|$)|admin\/(?:libraries|files|official\/files|review|reports|reindex|backup\/restore)(?:\/|$))/.test(url);
  if (writing) invalidateLibraryMutation(url);
  try {
    const res = await fetch(url, init);
    if (!res.ok) return await responseError(res);
    return await res.json() as T;
  } finally {
    // 失败或响应丢失也可能已有写入；写入期间返回的旧列表不能成为后续缓存。
    if (writing) invalidateLibraryMutation(url);
  }
}

// 仅首页的两类元数据读取设上限；不改变编辑器的长请求、写请求或重放语义。
function fetchHomeMetadata<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error('加载超时，请重试')), 15_000);
  return fetchJson<T>(url, { signal: controller.signal }).finally(() => clearTimeout(timeout));
}

// Legacy directories follow library visibility. Never persist them across browser sessions.
let indexRevision = 0;
export const legacyIndexRevision = () => indexRevision;
export const fetchSounds = () => fetchJson<SoundsIndex>('/api/sounds', { cache: 'no-store' });
export const fetchTree = () => fetchJson<TreeNode>('/api/tree', { cache: 'no-store' });
export function invalidateIndexCache() {
  indexRevision++;
  invalidateCachedJson('/api/sounds');
  invalidateCachedJson('/api/tree');
}
// Remove entries left by clients that used a shared persistent index.
invalidateIndexCache();

// ── Phase C: auth + community API ────────────────────────────────────────────

export const fetchMeApi = () =>
  fetchJson<{ user: User | null; banned?: boolean; reason?: string }>('/api/me');

export const logoutApi = () => fetchJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });

export const patchBioApi = (bio: string) =>
  fetchJson<{ user: User }>('/api/me', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bio }),
  });

/** 同身份、同查询合并在途请求；结果仅在内存保留30秒，写入／刷新立即失效。 */
const LIBRARY_LIST_TTL_MS = 30_000;
const libraryListCache = new Map<string, { data: { libraries: CommunityLibrary[] }; expires: number }>();
const libraryListInFlight = new Map<string, Promise<{ libraries: CommunityLibrary[] }>>();
let libraryListGeneration = 0;
export const libraryListRevision = () => libraryListGeneration;
export function invalidateLibraryLists(): void {
  indexRevision++;
  libraryListGeneration++; libraryListCache.clear(); libraryListInFlight.clear();
}
/** 直接fetch的工坊保存也沿用写前／写后失效，避免不确定提交结果留下旧缓存。 */
export function invalidateLibraryMutation(url: string): void {
  invalidateLibraryLists();
  const libraryId = /^\/api\/(?:admin\/)?libraries\/(\d+)(?:\/|$)/.exec(url)?.[1];
  if (libraryId && !/\/(?:comments|rating)(?:\/|$)/.test(url)) {
    const id = Number(libraryId);
    libraryDetailRevisions.set(id, libraryDetailRevision(id) + 1);
    libraryDetailsInFlight.delete(id);
    invalidateAudioCache(`/community/${libraryId}/`);
    invalidateAudioCache('/sounds/'); // 旧Lasse URL仍可能指向被更新的普通库。
  } else if (url.startsWith('/api/admin/')) {
    for (const [id, revision] of libraryDetailRevisions) libraryDetailRevisions.set(id, revision + 1);
    libraryDetailsInFlight.clear(); invalidateAudioCache();
  }
}
const libraryDetailsInFlight = new Map<number, Promise<LibraryDetail>>();
const libraryDetailRevisions = new Map<number, number>();
const favoritesInFlight = new Map<string, Promise<FavoriteGroups & { keys?: string[] }>>();
const favoriteTogglesInFlight = new Map<string, Promise<{ favorited: boolean; count: number }>>();
let favoritesRevision = 0;
let sessionVersion = 0;

/** 登录身份变化时隔离在途请求；已发出的调用仍正常结束。 */
export function resetApiSession(): void {
  sessionVersion++;
  invalidateLibraryLists();
  invalidateAudioCache();
  libraryDetailsInFlight.clear();
  libraryDetailRevisions.clear();
  favoritesInFlight.clear();
  favoriteTogglesInFlight.clear();
  favoritesRevision++;
}
export const apiSessionVersion = () => sessionVersion;
export const libraryDetailRevision = (id: number) => libraryDetailRevisions.get(id) ?? 0;

export const fetchCommunityLibraries = (query = '', { force = false }: { force?: boolean } = {}) => {
  if (force) invalidateLibraryLists();
  const q = query.trim();
  const key = `${sessionVersion}:${libraryListGeneration}:${q}`;
  const cached = libraryListCache.get(key);
  if (cached && Date.now() < cached.expires) return Promise.resolve(cached.data);
  libraryListCache.delete(key);
  const pending = libraryListInFlight.get(key);
  if (pending) return pending;
  const req = fetchHomeMetadata<{ libraries: CommunityLibrary[] }>(
    '/api/libraries' + (q ? `?query=${encodeURIComponent(q)}` : ''),
  ).then(data => {
    if (libraryListInFlight.get(key) === req) {
      libraryListCache.set(key, { data, expires: Date.now() + LIBRARY_LIST_TTL_MS });
      if (libraryListCache.size > 20) libraryListCache.delete(libraryListCache.keys().next().value!);
    }
    return data;
  }).finally(() => {
    if (libraryListInFlight.get(key) === req) libraryListInFlight.delete(key);
  });
  libraryListInFlight.set(key, req);
  return req;
};

export const fetchMyLibraries = () =>
  fetchJson<{ libraries: CommunityLibrary[]; totalCount?: number }>('/api/libraries/mine');

export function fetchLibraryDetail(id: number, { force = false }: { force?: boolean } = {}): Promise<LibraryDetail> {
  const pending = libraryDetailsInFlight.get(id);
  if (pending && !force) return pending;
  libraryDetailRevisions.set(id, libraryDetailRevision(id) + 1);
  const request = fetchJson<LibraryDetail>(`/api/libraries/${id}`).finally(() => {
    if (libraryDetailsInFlight.get(id) === request) libraryDetailsInFlight.delete(id);
  });
  libraryDetailsInFlight.set(id, request);
  return request;
}

export const deleteLibraryApi = (id: number) =>
  fetchJson<{ ok: boolean }>(`/api/libraries/${id}`, { method: 'DELETE' });

// ── Phase G: provenance / versions / library edit ────────────────────────────

export const patchLibraryApi = (
  id: number,
  patch: { name?: string; tags?: string; visibility?: 'public' | 'private' },
) =>
  fetchJson<{ library: CommunityLibrary }>(`/api/libraries/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });

export const fetchVersionsApi = (id: number) =>
  fetchJson<{ versions: LibraryVersion[]; current: string }>(`/api/libraries/${id}/versions`);

export const createVersionApi = (id: number, body: { version: string; notes: string; uploadId: string }) =>
  fetchJson<{ library: CommunityLibrary; diff: VersionDiff; versions: LibraryVersion[]; pending: boolean; revisionId: string | null }>(
    `/api/libraries/${id}/versions`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );

/** 工坊只追加一个WAV；服务端保留原文件并拒绝同名覆盖。 */
export const appendWorkshopSoundApi = (id: number, body: { uploadId: string; sourceType: 'original' | 'derived'; originalCreator?: string; originalCreatorId?: number; sourceUrl?: string; licenseInfo?: string }, signal?: AbortSignal) =>
  fetchJson<{ library: CommunityLibrary; pending: boolean; revisionId: string | null }>(`/api/libraries/${id}/versions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, append: true }), signal,
  });

export const restoreVersionApi = (id: number, version: string) =>
  fetchJson<{ library: CommunityLibrary; fileCount: number; versions: LibraryVersion[]; pending: boolean; revisionId: string | null }>(
    `/api/libraries/${id}/versions/${encodeURIComponent(version)}/restore`,
    { method: 'POST' },
  );

export const fetchRevisionApi = (id: number, revisionId: string) =>
  fetchJson<LibraryRevisionDetail>(`/api/libraries/${id}/revisions/${encodeURIComponent(revisionId)}`);

export const revisionFileUrl = (id: number, revisionId: string, path: string, download = false) =>
  `/api/libraries/${id}/revisions/${encodeURIComponent(revisionId)}/file?path=${encodeURIComponent(path)}${download ? '&download=1' : ''}`;

export const cancelRevisionApi = (id: number, revisionId: string) =>
  fetchJson<{ ok: boolean }>(`/api/libraries/${id}/revisions/${encodeURIComponent(revisionId)}`, { method: 'DELETE' });

export async function cancelScanUploadApi(uploadId: string): Promise<{ ok: boolean }> {
  try {
    return await fetchJson<{ ok: boolean }>(`/api/uploads/${encodeURIComponent(uploadId)}`, { method: 'DELETE' });
  } catch (error) {
    if ((error as { status?: number }).status === 404) return { ok: true };
    throw error;
  }
}

export interface VersionDiff {
  added: string[];
  removed: string[];
  changed: string[];
  total: number;
}

// ── Phase D: beatmap recommendations ─────────────────────────────────────────

export const fetchRecommendationsApi = (userId?: number) =>
  fetchHomeMetadata<{ recommendations: BeatmapRecommendation[]; totalCount?: number }>(
    '/api/recommendations' + (userId != null ? `?user_id=${userId}` : ''),
  );

export interface AddRecommendationInput {
  url: string;
  /** 选定的难度；不给 = 原样式（链接自带难度或自动选最高星 osu! 难度） */
  beatmapId?: number | null;
  comment?: string | null;
}

export const addRecommendationApi = ({ url, beatmapId, comment }: AddRecommendationInput) =>
  fetchJson<{ recommendation: BeatmapRecommendation; partial: boolean }>('/api/recommendations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, ...(beatmapId != null ? { beatmap_id: beatmapId } : {}), ...(comment ? { comment } : {}) }),
  });

/** 推荐前查询谱面集难度列表（链接需带谱面集 ID）。 */
export const lookupBeatmapsetApi = (setId: number, signal?: AbortSignal) =>
  fetchJson<BeatmapsetLookup>(`/api/beatmapset/${setId}/difficulties`, { signal });

export const patchRecommendationCommentApi = (id: number, comment: string | null) =>
  fetchJson<{ recommendation: BeatmapRecommendation }>(`/api/recommendations/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ comment }),
  });

export const deleteRecommendationApi = (id: number) =>
  fetchJson<{ ok: boolean }>(`/api/recommendations/${id}`, { method: 'DELETE' });

// ── Phase E: global search + public profiles ─────────────────────────────────

export interface SearchFilters {
  format?: string;
  minSize?: number;
  maxSize?: number;
  minDur?: number;
  maxDur?: number;
  sort?: string;
  minRating?: number;
  minDownloads?: number;
  tag?: string;
  libSort?: string;
  /** 文件结果分页偏移（服务端固定每页 50 条）。 */
  offset?: number;
  /** 谱面结果独立分页偏移（每页20条）。 */
  beatmapOffset?: number;
}

export interface SearchRequestOptions {
  scope?: 'all' | 'files' | 'beatmaps';
  signal?: AbortSignal;
}

export const searchApi = (q: string, filters: SearchFilters = {}, options: SearchRequestOptions = {}) => {
  const params = new URLSearchParams({ q });
  for (const [k, v] of Object.entries(filters)) {
    if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
  }
  if (options.scope) params.set('scope', options.scope);
  return fetchJson<SearchResults>(`/api/search?${params.toString()}`, options.signal ? { signal: options.signal } : undefined);
};

/** 官网搜索与站内查询分别请求，迟到响应和失败不会阻塞站内结果。 */
export const searchOfficialBeatmapsApi = (q: string, cursor: string | null = null, options: { signal?: AbortSignal } = {}) => {
  const params = new URLSearchParams({ q });
  if (cursor !== null) params.set('cursor', cursor);
  return fetchJson<OfficialBeatmapSearchPage>(`/api/beatmaps/search?${params}`, options.signal ? { signal: options.signal } : undefined);
};

export const fetchPublicUserApi = (
  osuId: number,
  options?: { librariesOffset?: number; librariesLimit?: number; signal?: AbortSignal },
) => {
  const qs = new URLSearchParams();
  if (options?.librariesOffset !== undefined) qs.set('libraries_offset', String(options.librariesOffset));
  if (options?.librariesLimit !== undefined) qs.set('libraries_limit', String(options.librariesLimit));
  const suffix = qs.toString();
  return fetchJson<PublicUserProfile>(
    `/api/users/${osuId}${suffix ? `?${suffix}` : ''}`,
    options?.signal ? { signal: options.signal } : undefined,
  );
};

// ── Phase H: social + stats ──────────────────────────────────────────────────

const post = <T>(url: string, body?: unknown) =>
  fetchJson<T>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });

/** 写入开始/结束与身份切换都使旧列表失效；消费者可用它拒绝迟到结果。 */
export const favoriteRequestRevision = () => favoritesRevision;
export const favoriteTogglePending = (targetType: string, targetId: string) =>
  favoriteTogglesInFlight.has(`${sessionVersion}:${targetType}:${targetId}`);
const invalidateFavoritesRequests = () => { favoritesRevision++; favoritesInFlight.clear(); };

export const toggleFavoriteApi = (targetType: string, targetId: string, recommendationId?: number) => {
  const session = sessionVersion;
  const key = `${session}:${targetType}:${targetId}`;
  const pending = favoriteTogglesInFlight.get(key);
  if (pending) return pending;
  invalidateFavoritesRequests();
  const request = post<{ favorited: boolean; count: number }>('/api/favorites/toggle', {
    targetType, targetId, ...(recommendationId == null ? {} : { recommendationId }),
  }).finally(() => {
    if (favoriteTogglesInFlight.get(key) === request) favoriteTogglesInFlight.delete(key);
    if (sessionVersion === session) invalidateFavoritesRequests();
  });
  favoriteTogglesInFlight.set(key, request);
  return request;
};

/** 同一身份、同一类型只合并在途请求；结果和失败都不长期缓存。 */
export const fetchMyFavoritesApi = (type?: string, options?: { includeCounts?: boolean; keysOnly?: boolean }) => {
  const params = new URLSearchParams();
  if (type) params.set('type', type);
  if (options?.includeCounts) params.set('include_counts', '1');
  if (options?.keysOnly) params.set('keys_only', '1');
  const query = params.toString();
  const key = `${sessionVersion}:${favoritesRevision}:${query}`;
  const pending = favoritesInFlight.get(key);
  if (pending) return pending;
  const request = fetchJson<FavoriteGroups & { keys?: string[] }>(`/api/favorites/mine${query ? `?${query}` : ''}`)
    .finally(() => { if (favoritesInFlight.get(key) === request) favoritesInFlight.delete(key); });
  favoritesInFlight.set(key, request);
  return request;
};

export const fetchMyFavoriteKeysApi = () => fetchMyFavoritesApi(undefined, { keysOnly: true });

export const rateLibraryApi = (id: number, score: number) =>
  post<{ avg: number | null; count: number }>(`/api/libraries/${id}/rating`, { score });

export const fetchCommentsApi = (id: number) =>
  fetchJson<{ comments: CommentRow[] }>(`/api/libraries/${id}/comments`);

/** 新建评论返回数据库行（有 user_id，未联表作者）；列表接口才带 user。 */
export const postCommentApi = (id: number, body: { content: string; parentId?: number }) =>
  post<{ comment: Omit<CommentRow, 'user'> & { user_id: number } }>(`/api/libraries/${id}/comments`, body);

export const deleteCommentApi = (id: number) =>
  fetchJson<{ ok: boolean }>(`/api/comments/${id}`, { method: 'DELETE' });

/** 文件标签：仅库主或管理员可写；返回该文件的最新完整标签。 */
export const ownerFileRenameApi = (libraryId: number, path: string, newPath: string) =>
  fetchJson<{ ok: true }>(`/api/libraries/${libraryId}/file/rename`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, newPath }),
  });

export const ownerFileDeleteApi = (libraryId: number, path: string) =>
  fetchJson<{ ok: true }>(`/api/libraries/${libraryId}/file`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });

export const ownerFileReplaceApi = (libraryId: number, path: string, file: File) => {
  const form = new FormData();
  form.set('path', path);
  form.set('file', file);
  return fetchJson<{ ok: true }>(`/api/libraries/${libraryId}/file/replace`, { method: 'POST', body: form });
};

export const ownerFileAddApi = (libraryId: number, file: File, folder = '') => {
  const form = new FormData();
  form.set('file', file);
  if (folder.trim()) form.set('folder', folder.trim());
  return fetchJson<{ ok: true }>(`/api/libraries/${libraryId}/file/add`, { method: 'POST', body: form });
};

export const ownerFilesOrganizeApi = (
  libraryId: number,
  payload: {
    moves?: Array<{ from: string; to: string }>;
    deletes?: string[];
    expectedManifestSha256?: string;
  },
) =>
  fetchJson<{ ok: true; moved: number; deleted: number }>(`/api/libraries/${libraryId}/files/organize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

export const addFileTagApi = (libraryId: number, path: string, tag: string) =>
  post<{ ok: true; tags: string[] }>('/api/files/tag', { libraryId, path, tag });

export const removeFileTagApi = (libraryId: number, path: string, tag: string) =>
  fetchJson<{ ok: true; tags: string[] }>('/api/files/tag', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ libraryId, path, tag }),
  });

export const toggleFollowApi = (osuId: number) =>
  post<{ following: boolean; followerCount: number }>('/api/follows/toggle', { osuId });

export const fetchNotificationsApi = () =>
  fetchJson<{ notifications: NotificationItem[]; unreadCount: number }>('/api/notifications');

export const markNotificationsReadApi = (body: { ids?: number[] } | { all: true }) =>
  post<{ ok: boolean; unreadCount: number }>('/api/notifications/read', body);

export const fetchNotificationPrefsApi = () =>
  fetchJson<NotificationPreferences>('/api/notifications/preferences', { cache: 'no-store' });

export const saveNotificationPrefsApi = (patch: Partial<NotificationPreferences>) =>
  fetchJson<NotificationPreferences>('/api/notifications/preferences', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
    cache: 'no-store',
  });

export const fetchLiveRoomStatusApi = (code: string) =>
  fetchJson<LiveRoomStatusResponse>(`/api/live/rooms/${encodeURIComponent(code)}/status`, {
    cache: 'no-store',
  });

export const fetchChangelogApi = (options?: { entryId?: string | null; force?: boolean }) => {
  const qs = options?.entryId ? `?entry=${encodeURIComponent(options.entryId)}` : '';
  return fetchJson<{ changelog: unknown[]; deletedIds?: string[] }>(
    `/api/changelog${qs}`,
    options?.force ? { cache: 'no-cache' } : undefined,
  );
};


// 播放计数（2026-10-09）：改为攒批发送，见 lib/playStats.ts recordPlay（原 statsPlayApi 每播一次 POST 一次已删）

/** Whole-library zip download (community only). */
export const libraryZipUrl = (id: number) => `/api/libraries/${id}/download.zip`;

/** Counted community file download (streaming audition stays on baseUrl). */
export const communityFileDownloadUrl = (id: number, path: string) =>
  `/api/libraries/${id}/file/download?path=${encodeURIComponent(path)}`;

/**
 * Resolve a SoundEntry to its library id.
 * Community entries carry baseUrl "/community/<id>"; official entries resolve
 * to the system library id (passed in, null when not loaded yet).
 */
export function soundLibraryId(
  s: { baseUrl?: string },
  officialId: number | null,
): number | null {
  if (s.baseUrl === STABLE_BASE_URL) return officialId;
  if (s.baseUrl) {
    const m = /^\/community\/(\d+)/.exec(s.baseUrl);
    return m ? Number(m[1]) : null;
  }
  return officialId;
}

/** Resolve a SoundEntry to its cloud favorite targetId for targetType="file". */
export function soundFavoriteTargetId(
  s: { baseUrl?: string; path: string },
  officialId: number | null,
): string | null {
  if (s.baseUrl === '/samples/drums') return `drums:${s.path}`;
  if (s.baseUrl === '/samples/instruments') return `instruments:${s.path}`;
  const libraryId = soundLibraryId(s, officialId);
  if (libraryId === null) return null;
  const favoritePath = s.baseUrl === STABLE_BASE_URL ? STABLE_INDEX_PREFIX + s.path : s.path;
  return `${libraryId}:${favoritePath}`;
}

// ── Phase I1: admin API ──────────────────────────────────────────────────────

export const fetchAdminDashboardApi = () => fetchJson<AdminDashboard>('/api/admin/dashboard');

export const fetchAdminLogsApi = (limit = 200) =>
  fetchJson<{ logs: AdminLogRow[] }>(`/api/admin/logs?limit=${limit}`);

export const fetchAdminUsersApi = (opts: { q?: string; status?: string; page?: number } = {}) => {
  const params = new URLSearchParams();
  if (opts.q?.trim()) params.set('q', opts.q.trim());
  if (opts.status) params.set('status', opts.status);
  if (opts.page && opts.page > 1) params.set('page', String(opts.page));
  const qs = params.toString();
  return fetchJson<{ users: AdminUserRow[]; total: number; page: number; pageSize: number }>(
    `/api/admin/users${qs ? `?${qs}` : ''}`,
  );
};

export const setUserRoleApi = (id: number, role: UserRole) =>
  post<{ user: AdminUserRow }>(`/api/admin/users/${id}/role`, { role });

export const setUserStatusApi = (id: number, status: UserStatus, reason = '') =>
  post<{ user: AdminUserRow }>(`/api/admin/users/${id}/status`, { status, reason });

// ── Phase I2: admin ops + public settings ────────────────────────────────────

const DEFAULT_PUBLIC_SETTINGS: PublicSettings = {
  uploadMaxMB: 200,
  allowedFormats: ['wav', 'ogg', 'mp3'],
  commentsEnabled: true,
  ratingsEnabled: true,
  reviewMode: 'reupload',
};
const PUBLIC_SETTINGS_TTL_MS = 5 * 60 * 1000;
/** Public ops switches (TTL-memoized; no auth). 2026-10-09：另加 5 分钟 localStorage 缓存（跨页面加载不发请求）。 */
let publicSettingsMemo: { value: PublicSettings; expiresAt: number } | null = null;
let publicSettingsInFlight: Promise<PublicSettings> | null = null;
let publicSettingsEpoch = 0;
export function fetchPublicSettings(): Promise<PublicSettings> {
  if (publicSettingsMemo && Date.now() < publicSettingsMemo.expiresAt) {
    return Promise.resolve(publicSettingsMemo.value);
  }
  if (!publicSettingsInFlight) {
    const epoch = publicSettingsEpoch;
    const req = cachedFetchJson<PublicSettings>('/api/settings', {
      ttlMs: PUBLIC_SETTINGS_TTL_MS,
      fetcher: () => fetchJson<PublicSettings>('/api/settings'),
    })
      .then((settings) => {
        if (epoch === publicSettingsEpoch) {
          publicSettingsMemo = { value: settings, expiresAt: Date.now() + PUBLIC_SETTINGS_TTL_MS };
        }
        return settings;
      })
      .catch(() => ({ ...DEFAULT_PUBLIC_SETTINGS, allowedFormats: [...DEFAULT_PUBLIC_SETTINGS.allowedFormats] }))
      .finally(() => {
        if (publicSettingsInFlight === req) publicSettingsInFlight = null;
      });
    publicSettingsInFlight = req;
  }
  return publicSettingsInFlight;
}
/** Tests / post-save invalidation. */
export function invalidatePublicSettings() {
  publicSettingsEpoch++;
  publicSettingsMemo = null;
  publicSettingsInFlight = null;
  invalidateCachedJson('/api/settings');
}

export const submitReportApi = (body: {
  targetType: 'library' | 'comment';
  targetId: number;
  kind: ReportKind;
  description?: string;
}) => post<{ report: ReportRow }>('/api/reports', body);

export const fetchAdminLibrariesApi = (opts: { q?: string; status?: string; verification?: string } = {}) => {
  const params = new URLSearchParams();
  if (opts.q?.trim()) params.set('q', opts.q.trim());
  if (opts.status) params.set('status', opts.status);
  if (opts.verification) params.set('verification', opts.verification);
  const qs = params.toString();
  return fetchJson<{ libraries: AdminLibraryRow[]; total: number }>(
    `/api/admin/libraries${qs ? `?${qs}` : ''}`,
  );
};

export const setLibraryStatusApi = (id: number, status: 'visible' | 'hidden') =>
  post<{ library: AdminLibraryRow }>(`/api/admin/libraries/${id}/status`, { status });


export const fetchAdminFilesApi = (opts: { q?: string; libraryId?: number } = {}) => {
  const params = new URLSearchParams();
  if (opts.q?.trim()) params.set('q', opts.q.trim());
  if (opts.libraryId) params.set('libraryId', String(opts.libraryId));
  const qs = params.toString();
  return fetchJson<{ files: AdminFileRow[]; total: number }>(
    `/api/admin/files${qs ? `?${qs}` : ''}`,
  );
};

export const deleteAdminFileApi = (libraryId: number, path: string) =>
  fetchJson<{ ok: boolean }>('/api/admin/files', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ libraryId, path }),
  });

export const replaceAdminFileApi = (libraryId: number, path: string, file: File) => {
  const form = new FormData();
  form.append('libraryId', String(libraryId));
  form.append('path', path);
  form.append('file', file);
  return fetchJson<{ ok: boolean; file: AdminFileRow }>('/api/admin/files/replace', {
    method: 'POST',
    body: form,
  });
};

export const regenAdminFileApi = (libraryId: number, path: string) =>
  post<{ ok: boolean; duration: number | null }>('/api/admin/files/regen', { libraryId, path });

export const fetchReviewQueueApi = () =>
  fetchJson<{ libraries: AdminLibraryRow[] }>('/api/admin/review');

export const reviewActionApi = (id: number, action: 'approve' | 'reject', reason = '', revisionId?: string | null) =>
  post<{ library: AdminLibraryRow }>(`/api/admin/review/${id}`, { action, reason, ...(revisionId ? { revisionId } : {}) });

export const fetchAdminReportsApi = (status = '') =>
  fetchJson<{ reports: ReportRow[] }>(`/api/admin/reports${status ? `?status=${encodeURIComponent(status)}` : ''}`);

export const reportActionApi = (id: number, action: 'resolve' | 'dismiss' | 'hide') =>
  post<{ report: ReportRow }>(`/api/admin/reports/${id}`, { action });

export const fetchAdminCommentsApi = (q = '') =>
  fetchJson<{ comments: AdminCommentRow[] }>(
    `/api/admin/comments${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`,
  );

export const setCommentStatusApi = (id: number, status: 'visible' | 'hidden') =>
  post<{ comment: AdminCommentRow }>(`/api/admin/comments/${id}/status`, { status });

export const deleteAdminCommentApi = (id: number) =>
  fetchJson<{ ok: boolean }>(`/api/admin/comments/${id}`, { method: 'DELETE' });

export const fetchAdminSettingsApi = () =>
  fetchJson<{ settings: AdminSettings }>('/api/admin/settings');

export const putAdminSettingsApi = (settings: Partial<AdminSettings>) =>
  fetchJson<{ settings: AdminSettings }>('/api/admin/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings }),
  });

export const uploadOfficialFilesApi = (files: File[], relativePaths: string[]) => {
  const form = new FormData();
  files.forEach((f, i) => {
    form.append('files', f);
    form.append('relativePaths', relativePaths[i]);
  });
  return fetchJson<{ ok: boolean; files: string[] }>('/api/admin/official/files', {
    method: 'POST',
    body: form,
  });
};

export const deleteOfficialFileApi = (path: string) =>
  fetchJson<{ ok: boolean }>('/api/admin/official/files', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });

export const uploadLibraryCoverApi = (id: number, file: File) => {
  const form = new FormData();
  form.append('cover', file);
  return fetchJson<{ ok: boolean; cover: string }>(`/api/libraries/${id}/cover`, {
    method: 'POST',
    body: form,
  });
};

export const fetchAdminStorageApi = (refresh = false) =>
  fetchJson<StorageInfo>(`/api/admin/storage${refresh ? '?refresh=1' : ''}`);

export const cleanTmpApi = () =>
  post<{ ok: boolean; done: boolean; scanned: number; deleted: number; errors: number; tmp?: { bytes: number; files: number } }>(
    '/api/admin/storage/clean-tmp',
  );

export const reindexApi = () =>
  post<{ officialFiles: number; durationsFilled: number; remainingNull: number }>(
    '/api/admin/reindex',
  );

export const restoreBackupApi = (file: File) => {
  const form = new FormData();
  form.append('file', file);
  return fetchJson<{ restored: Record<string, number>; totalRows: number }>(
    '/api/admin/backup/restore',
    { method: 'POST', body: form },
  );
};

/** superadmin: downloads the latest existing backup (does not create one). */
export const adminBackupUrl = () => '/api/admin/backup';

/** 显式创建备份；JSON鉴权错误仍按其他API的方式显示。 */
export async function createAdminBackupApi(): Promise<{ blob: Blob; name: string }> {
  const response = await fetch('/api/admin/backup', { method: 'POST' });
  if (!response.ok) return responseError(response);
  const disposition = response.headers.get('Content-Disposition') ?? '';
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  const plain = /filename=(?:"([^"]+)"|([^;]+))/i.exec(disposition);
  let name = plain?.[1] ?? plain?.[2]?.trim() ?? 'osu-sound-library-backup.zip';
  if (encoded) {
    try { name = decodeURIComponent(encoded.trim()); } catch { /* use plain filename */ }
  }
  return { blob: await response.blob(), name };
}

export interface AdminChangelogEntry {
  id: string;
  date: string | null;
  time: string | null;
  timeSource: 'release' | 'record' | 'unknown';
  kind: 'feature' | 'improvement' | 'fix';
  areas: string[];
  title: string;
  items: string[];
  visibility?: 'public' | 'admin';
  source: 'builtin' | 'edited' | 'custom';
  updatedAt: string | null;
}

export interface AdminChangelogPayload {
  id?: string;
  title: string;
  kind: 'feature' | 'improvement' | 'fix';
  areas: string[];
  items: string[];
  date: string | null;
  time: string | null;
  timeSource: 'release' | 'record' | 'unknown';
  visibility?: 'public' | 'admin';
  notify?: boolean;
}

export interface AdminDesktopReleaseInfo {
  version: string;
  notes: string;
  adminNotes: string;
  hasPublicNotes: boolean;
  pubDate: string;
  minOs: string;
  arch: string;
  filename: string;
  size: number;
  sha256: string;
  downloadUrl: string;
  latestDownloadUrl: string;
}

export const fetchAdminDesktopReleaseApi = () =>
  fetchJson<AdminDesktopReleaseInfo>('/api/admin/desktop/latest', { cache: 'no-store' });

export const fetchAdminChangelogApi = () =>
  fetchJson<{ entries: AdminChangelogEntry[]; deletedBuiltins: Omit<AdminChangelogEntry, 'source' | 'updatedAt'>[] }>(
    '/api/admin/changelog',
  );

export const createAdminChangelogApi = (body: AdminChangelogPayload) =>
  post<{ entry: AdminChangelogEntry }>('/api/admin/changelog', body);

export const updateAdminChangelogApi = (id: string, body: Omit<AdminChangelogPayload, 'id' | 'notify'>) =>
  fetchJson<{ entry: AdminChangelogEntry }>(`/api/admin/changelog/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

export const deleteAdminChangelogApi = (id: string) =>
  fetchJson<{ ok: boolean; id: string; isBuiltin: boolean }>(`/api/admin/changelog/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });

export const restoreAdminChangelogApi = (id: string) =>
  post<{ entry: AdminChangelogEntry }>(`/api/admin/changelog/${encodeURIComponent(id)}/restore`, {});

import type { MascotEditorMapsetContext } from '@/editor/beatmap/mascotMapsetReader';
import type { MascotClarificationRequest, MascotEditProposal } from '@/editor/beatmap/mascotEditTypes';

export type MascotMood = 'normal' | 'happy' | 'shy' | 'speechless';

export interface MascotHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface MascotPlayableSound {
  filename: string;
  path: string;
  category: string;
  format: string;
  libraryId: number;
  libraryName: string;
  official: boolean;
  ownerName: string;
  entryKey: string;
  streamUrl: string;
  url: string;
}

export interface MascotDesktopContext {
  appVersion?: string | null;
  hasSongsFolder?: boolean;
  hasSkinsFolder?: boolean;
  cachedSoundCount?: number;
  activeSkinName?: string | null;
  online?: boolean;
}

export interface MascotChatContext {
  message: string;
  history: MascotHistoryMessage[];
  currentView?: string;
  editorContext?: {
    summary?: string;
    issueCount?: number;
    currentDifficulty?: string;
    switchedFromDifficulty?: string;
    mapset?: MascotEditorMapsetContext;
  };
  visitContext?: { absenceDays?: number | null; localHour?: number | null };
  platform?: 'web' | 'desktop';
  desktopContext?: MascotDesktopContext;
}

export interface MascotChatStageEvent {
  stage: string;
  label: string;
}

export interface MascotChatResponse {
  reply: string;
  mood: MascotMood;
  sounds?: MascotPlayableSound[];
  clarification?: MascotClarificationRequest;
  editProposal?: MascotEditProposal;
}

export async function mascotChatApi(
  body: MascotChatContext,
  signal?: AbortSignal,
  options?: { onStage?: (ev: MascotChatStageEvent) => void },
): Promise<MascotChatResponse> {
  const payload = options?.onStage ? { ...body, stream: true } : body;
  const res = await fetch('/api/mascot/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) return responseError(res);

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('text/event-stream') || !res.body) {
    return res.json();
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: MascotChatResponse | null = null;

  const processBlock = (block: string) => {
    const lines = block.split(/\r?\n/);
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawData) as Record<string, unknown>;
    } catch {
      return;
    }
    if (eventName === 'stage') {
      const stage = typeof parsed.stage === 'string' ? parsed.stage : 'thinking';
      const label = typeof parsed.label === 'string' ? parsed.label : '正在思考…';
      options?.onStage?.({ stage, label });
    } else if (eventName === 'done') {
      finalResult = parsed as unknown as MascotChatResponse;
    } else if (eventName === 'error') {
      const msg = typeof parsed.error === 'string' ? parsed.error : '对话服务暂时不可用。';
      const status = typeof parsed.status === 'number' ? parsed.status : 502;
      throw Object.assign(new Error(msg), { status });
    }
  };

  let streamDone = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (value) {
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split(/\r?\n\r?\n/);
        buffer = blocks.pop() ?? '';
        for (const b of blocks) {
          if (b.trim()) processBlock(b);
        }
      }
      if (done) {
        streamDone = true;
        break;
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) processBlock(buffer);
    if (!finalResult) {
      throw Object.assign(new Error('对话响应未正常结束。'), { status: 502 });
    }
    return finalResult;
  } finally {
    if (!streamDone) {
      await reader.cancel().catch(() => {});
    }
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
}
