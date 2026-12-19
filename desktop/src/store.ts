import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { toast } from 'sonner';
import type { BeatmapRecommendation, CommunityLibrary, LibraryDetail, SoundEntry, User } from './types';
import {
  fetchMeApi,
  logoutApi,
  fetchCommunityLibraries,
  fetchMyLibraries,
  fetchLibraryDetail,
  apiSessionVersion,
  libraryDetailRevision,
  libraryListRevision,
  resetApiSession,
  fetchRecommendationsApi,
  addRecommendationApi,
  deleteRecommendationApi,
  patchRecommendationCommentApi,
  type AddRecommendationInput,
  fetchMyFavoriteKeysApi,
  favoriteRequestRevision,
} from './lib/api';
import { routeFromPath, type AdminTab, type ModQueueTab, type Route } from './lib/route';
import { requestLeave } from './lib/leaveGuard';
import { clearSignedInCookie, hasSignedInCookie } from './lib/signedIn';
import { authGetState, authLogout } from './desktop/tauriApi';
import { useDesktopStore } from './desktop/desktopStore';
import { setDesktopBridgeIdentity, getDesktopBridge, getDesktopUser, postDesktopMessage, syncDesktopSignedInCookie } from './lib/desktopBridge';
import { invalidateAudioCache } from './lib/audioCache';
import { buildLibraryQuery } from './lib/libraryUrl';
import { buildChangelogUrl, normalizeChangelogEntryId, parseChangelogEntryFromSearch } from './lib/changelog';

export type View = 'library' | 'profile' | 'user' | 'admin' | 'editor' | 'changelog' | 'workshop' | 'beatmaps' | 'settings' | 'modqueue';
export type HomeDataStatus = 'idle' | 'loading' | 'ready' | 'error';

/** Which file collection the center list shows. */
export type LibraryScope = 'official' | { kind: 'community'; id: number } | { kind: 'user'; id: number };

/** 库 detail → SoundEntry 列表（fetchCommunityFiles / refreshCommunityFiles 共用映射）。 */
function detailToSoundEntries(id: number, detail: LibraryDetail): SoundEntry[] {
  return detail.files.map((f) => ({
    name: f.filename,
    path: f.path,
    category: f.category,
    format: f.format,
    size: f.size,
    duration: f.duration ?? null,
    baseUrl: `/community/${id}`,
    tags: f.tags ?? [],
    ...(Number.isSafeInteger(f.id) ? { fileId: f.id } : {}),
    ...(f.sha256 ? { sha256: f.sha256 } : {}),
    ...(f.source ? { source: f.source } : {}),
  }));
}

interface AppState {
  volume: number;
  setVolume: (v: number) => void;

  view: View;
  setView: (v: View) => void;

  /** public user page target (osu_id), view==='user' */
  viewUserId: number | null;
  setViewUser: (osuId: number) => void;
  /**
   * 按地址切页面（浏览器前进 / 后退；2026-10-08 页面地址，见 lib/route.ts 与 App 的地址同步）。
   * 返回 false = 被离开守卫拦下（编辑器有未保存修改，弹窗询问中），调用方负责把地址栏退回当前页面。
   */
  setRoute: (r: Route) => boolean;
  /** 后台分页（进地址：/admin/<分页>；从菜单进后台时回到仪表盘）。 */
  adminTab: AdminTab;
  setAdminTab: (t: AdminTab) => void;
  /** 协同直播房间短码（/l/<code>，非 null 时在编辑器中进入/保持对应直播间）。 */
  liveRoomCode: string | null;
  setLiveRoomCode: (code: string | null) => void;
  /** Mod Queue 目标队列主 osu! id（null = 大厅页）。 */
  modQueueOsuId: number | null;
  /** 活动页分页（'events' = 活动动态，'queues' = 投稿队列）。 */
  modQueueTab: ModQueueTab;
  eventPostId: string | null;
  openEventPost: (postId: string | null) => boolean;
  openModQueue: (osuId?: number | null, tab?: ModQueueTab, eventPostId?: string | null) => boolean;

  // ── user + community ───────────────────────────────────────────────────────
  user: User | null;
  /** 登录状态已查过（fetchMe 结束，含匿名直接跳过）；页面据此报「内容好了」（2026-10-09 跳转加载动画）。 */
  meChecked: boolean;
  fetchMe: () => Promise<void>;
  logout: () => Promise<void>;

  communityLibraries: CommunityLibrary[];
  communityLibrariesStatus: HomeDataStatus;
  communityLibrariesError: string | null;
  fetchLibraries: (query?: string, options?: { throwOnError?: boolean; force?: boolean; silent?: boolean }) => Promise<void>;
  myLibraries: CommunityLibrary[];
  myLibrariesTotal: number | null;
  fetchMine: () => Promise<void>;

  libraryScope: LibraryScope;
  setLibraryScope: (s: LibraryScope) => void;
  /** 完成离开守卫后，一次提交库目标、选中文件与深链；同页打开也清除旧全站搜索。 */
  navigateLibrary: (scope: LibraryScope, options?: { category?: string | null; sound?: SoundEntry | null }) => boolean;
  libraryNavigationRevision: number;
  /** 更新日志深链跳转目标条目 ID 与递增版本号（点击更新日志通知或历史导航触发）。 */
  changelogTargetId: string | null;
  changelogNavigationRevision: number;
  navigateChangelog: (entryId?: string | null) => boolean;
  syncChangelogTargetFromLocation: () => void;
  /** community library files cache, keyed by library id */
  communityFiles: Record<number, SoundEntry[]>;
  fetchCommunityFiles: (id: number) => Promise<SoundEntry[]>;
  /** 绕过缓存强制重拉（编辑器「刷新库」用；上传/删除后使引用方立即可见） */
  refreshCommunityFiles: (id: number) => Promise<SoundEntry[]>;
  /** 静默刷新已缓存社区库文件清单（不清空音频缓存、失败保留旧列表）。 */
  silentRefreshCommunityFiles: (id: number) => Promise<SoundEntry[]>;
  /** 从本地离线缓存预水合目录文件清单（零网络展开已下载用户目录）。 */
  hydrateCachedCommunityFiles: (filesByLibrary: Record<number, SoundEntry[]>) => void;

  // ── favorites / compare ────────────────────────────────────────────────────
  /** Set of "<type>:<targetId>" the user favorited; null = not loaded/guest */
  myFavoriteKeys: Set<string> | null;
  fetchMyFavoriteKeys: () => Promise<void>;
  applyFavoriteToggle: (targetType: string, targetId: string, favorited: boolean) => void;

  // ── beatmap recommendations ────────────────────────────────────────────────
  recommendations: BeatmapRecommendation[];
  recommendationsTotal: number | null;
  recommendationsStatus: HomeDataStatus;
  recommendationsError: string | null;
  fetchRecommendations: (userId?: number, options?: { silent?: boolean }) => Promise<void>;
  /** throws Error with Chinese message on failure */
  addRecommendation: (input: AddRecommendationInput) => Promise<BeatmapRecommendation>;
  deleteRecommendation: (id: number) => Promise<void>;
  updateRecommendationComment: (id: number, comment: string | null) => Promise<BeatmapRecommendation>;

  selectedCategory: string | null;
  setSelectedCategory: (c: string | null) => void;

  selectedSound: SoundEntry | null;
  setSelectedSound: (s: SoundEntry | null) => void;

  /** 音效库详情弹窗的目标（卡片上的「详情」入口；null = 关闭）。 */
  libraryDetail: CommunityLibrary | null;
  openLibraryDetail: (lib: CommunityLibrary) => void;
  closeLibraryDetail: () => void;

  search: string;
  setSearch: (q: string) => void;

  /** path of the sound currently playing (exclusive playback) */
  playingPath: string | null;
  setPlayingPath: (p: string | null) => void;

  /** one-shot request telling a card to start playback */
  playRequest: { path: string; ts: number } | null;
  requestPlay: (path: string) => void;
  /** 卡片卸载时撤销自己的播放请求（只在请求仍属于 path 时清掉），防止重新挂载时把旧请求当新的再播一遍。 */
  clearPlayRequest: (path: string) => void;
}

/** 启动时的页面：浏览器里按地址栏，其余环境（测试）为首页。 */
function initialRoute(): Required<Route> & { changelogTargetId: string | null } {
  const r: Route =
    typeof window === 'undefined' ? { view: 'library', viewUserId: null } : routeFromPath(window.location.pathname);
  const changelogTargetId =
    r.view === 'changelog' && typeof window !== 'undefined'
      ? parseChangelogEntryFromSearch(window.location.search, window.location.hash)
      : null;
  return {
    view: r.view,
    viewUserId: r.viewUserId,
    adminTab: r.adminTab ?? 'dashboard',
    liveRoomCode: r.liveRoomCode ?? null,
    modQueueOsuId: r.modQueueOsuId ?? null,
    eventPostId: r.eventPostId ?? null,
    modQueueTab: r.modQueueTab ?? 'events',
    changelogTargetId,
  };
}

// 首页与个人页共用一份可见列表；结果只属于当前页面范围和当前账号会话。
let communityLibraryRequest = 0;
let recommendationRequest = 0;
let recommendationScope: number | null | undefined;
function recommendationPageScope(state: Pick<AppState, 'view' | 'user' | 'viewUserId'>): number | null | undefined {
  if (state.view === 'library') return null;
  if (state.view === 'profile' || (state.view === 'user' && state.viewUserId === state.user?.osu_id)) return state.user?.id;
  return undefined;
}

const communityFileRevisions = new Map<number, number>();
let offlineLibrariesProvider: ((userId: number | null) => CommunityLibrary[]) | null = null;
export function registerOfflineLibrariesProvider(
  provider: ((userId: number | null) => CommunityLibrary[]) | null,
): void {
  offlineLibrariesProvider = provider;
}

export const useStore = create<AppState>()(
  persist(
    (set, get) => ({
      volume: 0.5,
      setVolume: (volume) => set({ volume }),

      // 初始页面取自地址栏（刷新留在原页面；2026-10-08 页面地址）
      // 换到别的页面前过离开守卫（lib/leaveGuard.ts：编辑器有未保存修改时弹窗）；同一页面内切换不问。
      ...initialRoute(),
      setView: (view) => {
        const apply = () =>
          set(
            view === 'admin'
              ? { view, adminTab: 'dashboard', liveRoomCode: null, modQueueOsuId: null, eventPostId: null, changelogTargetId: null }
              : view === 'editor'
                ? { view, modQueueOsuId: null, eventPostId: null, changelogTargetId: null }
                : { view, liveRoomCode: null, modQueueOsuId: null, eventPostId: null, changelogTargetId: null },
          );
        if (get().view === view) apply();
        else requestLeave(apply);
      },
      setViewUser: (osuId) => {
        const apply = () => set({ viewUserId: osuId, view: 'user', eventPostId: null, liveRoomCode: null, changelogTargetId: null });
        if (get().view === 'user') apply();
        else requestLeave(apply);
      },
      setRoute: (r) => {
        const apply = () =>
          set({
            view: r.view,
            viewUserId: r.viewUserId,
            adminTab: r.adminTab ?? 'dashboard',
            liveRoomCode: r.view === 'editor' ? (r.liveRoomCode ?? null) : null,
            modQueueOsuId: r.view === 'modqueue' ? (r.modQueueOsuId ?? null) : null,
            eventPostId: r.view === 'modqueue' ? r.eventPostId ?? null : null,
            ...(r.view === 'modqueue' ? { modQueueTab: r.modQueueTab ?? (r.modQueueOsuId ? 'queues' : 'events') } : {}),
            ...(r.view !== 'changelog' ? { changelogTargetId: null } : {}),
          });
        if (get().view === r.view) {
          apply();
          return true;
        }
        return requestLeave(apply);
      },
      setAdminTab: (adminTab) => set({ adminTab }),
      setLiveRoomCode: (liveRoomCode) => set({ liveRoomCode }),
      openEventPost: (postId) => get().openModQueue(null, 'events', postId),
      openModQueue: (osuId = null, tab, eventPostId = null) =>
        get().setRoute({
          view: 'modqueue',
          viewUserId: null,
          modQueueOsuId: osuId,
          eventPostId: osuId || tab === 'queues' ? null : eventPostId,
          modQueueTab: tab ?? (osuId ? 'queues' : 'events'),
        }),
      libraryNavigationRevision: 0,
      changelogNavigationRevision: 0,
      navigateChangelog: (entryId) => {
        const id = normalizeChangelogEntryId(entryId);
        const apply = () => {
          const url = buildChangelogUrl(id);
          if (typeof window !== 'undefined' && `${window.location.pathname}${window.location.search}${window.location.hash}` !== url) {
            window.history.pushState(null, '', url);
          }
          set({
            view: 'changelog',
            eventPostId: null,
            viewUserId: null,
            liveRoomCode: null,
            changelogTargetId: id,
            changelogNavigationRevision: get().changelogNavigationRevision + 1,
          });
        };
        if (get().view === 'changelog') { apply(); return true; }
        return requestLeave(apply);
      },
      syncChangelogTargetFromLocation: () => {
        if (typeof window === 'undefined') return;
        const id = parseChangelogEntryFromSearch(window.location.search, window.location.hash);
        set({
          changelogTargetId: id,
          changelogNavigationRevision: get().changelogNavigationRevision + 1,
        });
      },
      navigateLibrary: (scope, options) => {
        const category = options?.category ?? null;
        const apply = () => {
          const query = buildLibraryQuery({
            library: scope !== 'official' && scope.kind === 'community' ? scope.id : null,
            user: scope !== 'official' && scope.kind === 'user' ? scope.id : null,
            category,
          });
          const url = `/${query ? `?${query}` : ''}`;
          if (typeof window !== 'undefined' && `${window.location.pathname}${window.location.search}${window.location.hash}` !== url) {
            window.history.pushState(null, '', url);
          }
          set({
            view: 'library', viewUserId: null, eventPostId: null, libraryScope: scope, selectedCategory: category,
            selectedSound: options?.sound ?? null, search: '',
            libraryNavigationRevision: get().libraryNavigationRevision + 1,
          });
        };
        if (get().view === 'library') { apply(); return true; }
        return requestLeave(apply);
      },

      // ── user + community ───────────────────────────────────────────────────
      user: null,
      meChecked: false,
      fetchMe: async () => {
        const session = apiSessionVersion();
        const desktopBridge = getDesktopBridge();
        if (desktopBridge?.signedIn === true && typeof document !== 'undefined' && !hasSignedInCookie(document.cookie)) {
          syncDesktopSignedInCookie(true);
        }
        // 2026-10-09 省额度：没有「登录过」标记 cookie（lib/signedIn.ts）的匿名访客不问服务器
        if (typeof document !== 'undefined' && !hasSignedInCookie(document.cookie)) {
          set({ user: null, meChecked: true });
          return;
        }
        const retryDelays = desktopBridge?.shell?.localServer ? [250, 700] : [];
        for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
          try {
            const data = await fetchMeApi();
            if (session !== apiSessionVersion()) return;
            if (data.banned) {
              if (desktopBridge) desktopBridge.user = null;
              set({ user: null, meChecked: true });
              clearSignedInCookie();
              toast.error('账号已被封禁', { description: data.reason || undefined });
              if (desktopBridge) postDesktopMessage({ type: 'refreshIdentity' });
              return;
            }
            if (!data.user) {
              if (desktopBridge) desktopBridge.user = null;
              clearSignedInCookie();
              if (desktopBridge?.signedIn === true) postDesktopMessage({ type: 'refreshIdentity' });
            } else if (desktopBridge) {
              desktopBridge.user = data.user as unknown as Record<string, unknown>;
            }
            set({ user: data.user, meChecked: true });
            return;
          } catch {
            if (session !== apiSessionVersion()) return;
            if (attempt < retryDelays.length) {
              await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
              if (session !== apiSessionVersion()) return;
              continue;
            }
            const fallbackUser = desktopBridge?.signedIn === true ? getDesktopUser<User>() : null;
            set({ user: fallbackUser, meChecked: true });
          }
        }
      },
      logout: async () => {
        const session = apiSessionVersion();
        const clearLocal = () => {
          if (session !== apiSessionVersion()) return;
          setDesktopBridgeIdentity(false, null);
          useDesktopStore.getState().setUnreadCount(0);
          clearSignedInCookie();
          if (!get().user) resetApiSession(); // An identity change otherwise invalidates in-flight requests.
          set({ user: null, meChecked: true, myLibrariesTotal: null, myLibraries: [] });
        };
        if (getDesktopBridge()) {
          // Native logout owns the persisted credentials. Remote revocation may fail after local sign-out.
          let failure: unknown;
          const snapshot = await authLogout().catch((error: unknown) => {
            failure = error;
            return authGetState().catch(() => null);
          });
          if (snapshot && !snapshot.signedIn && session === apiSessionVersion()
            && snapshot.generation >= useDesktopStore.getState().auth.generation) {
            useDesktopStore.getState().setAuth(snapshot);
            clearLocal();
          }
          if (failure) throw failure;
          if (snapshot) return;
        }
        try {
          await logoutApi();
        } catch {
          throw new Error('退出登录时服务器连接失败，本地已登出');
        } finally {
          clearLocal();
        }
      },

      communityLibraries: [],
      communityLibrariesStatus: 'idle',
      communityLibrariesError: null,
      fetchLibraries: async (query = '', options) => {
        const request = ++communityLibraryRequest;
        const session = apiSessionVersion();
        const silent = Boolean(options?.silent && get().communityLibrariesStatus === 'ready');
        if (!silent) {
          set({ communityLibrariesStatus: 'loading', communityLibrariesError: null });
        }
        const pending = fetchCommunityLibraries(query, { force: options?.force });
        const revision = libraryListRevision();
        const current = () => request === communityLibraryRequest && session === apiSessionVersion();
        const invalidatedError = '音效库信息已更新，请重试加载';
        try {
          const { libraries } = await pending;
          if (!current()) {
            // If session rotated while this latest request was in flight without a newer request replacing it,
            // release the 'loading' spinner cleanly so the page can retry instead of deadlocking.
            if (request === communityLibraryRequest && get().communityLibrariesStatus === 'loading') {
              set({ communityLibrariesStatus: 'idle' });
            }
            return;
          }
          if (revision !== libraryListRevision()) {
            if (!silent) {
              set({ communityLibrariesStatus: 'error', communityLibrariesError: invalidatedError });
            }
            return;
          }
          set({ communityLibraries: libraries, communityLibrariesStatus: 'ready', communityLibrariesError: null });
        } catch (error) {
          if (silent && get().communityLibraries.length > 0) {
            return;
          }
          // 离线且本地已缓存用户音效目录时，降级展示已缓存的社区库列表，保证离线可用。
          const fallbackLibs =
            current() && get().communityLibraries.length === 0
              ? offlineLibrariesProvider?.(get().user?.id ?? null) ?? []
              : [];
          if (fallbackLibs.length > 0) {
            set({ communityLibraries: fallbackLibs, communityLibrariesStatus: 'ready', communityLibrariesError: null });
            return;
          }
          // 同身份重取保留旧列表；失效的最新读取须结束加载，但不能提交写入前快照。
          if (current()) {
            set({
              communityLibrariesStatus: 'error',
              communityLibrariesError: revision !== libraryListRevision() ? invalidatedError
                : error instanceof Error ? error.message : '音效库加载失败，请重试',
            });
          } else if (request === communityLibraryRequest && get().communityLibrariesStatus === 'loading') {
            set({ communityLibrariesStatus: 'idle' });
          }
          if (options?.throwOnError && session === apiSessionVersion()) throw error;
        }
      },
      myLibrariesTotal: null, myLibraries: [],
      fetchMine: async () => {
        const session = apiSessionVersion();
        if (!get().user) {
          set({ myLibrariesTotal: null, myLibraries: [] });
          return;
        }
        try {
          const { libraries, totalCount } = await fetchMyLibraries();
          if (session === apiSessionVersion()) set({ myLibraries: libraries, myLibrariesTotal: typeof totalCount === 'number' ? totalCount : libraries.length });
        } catch {
          /* keep stale list */
        }
      },

      libraryScope: 'official',
      setLibraryScope: (libraryScope) =>
        set({ libraryScope, selectedCategory: null, search: '', selectedSound: null }),
      communityFiles: {},
      fetchCommunityFiles: async (id) => {
        const cached = get().communityFiles[id];
        if (cached && communityFileRevisions.get(id) === libraryDetailRevision(id)) return cached;
        const session = apiSessionVersion();
        const pending = fetchLibraryDetail(id);
        const revision = libraryDetailRevision(id);
        const files = detailToSoundEntries(id, await pending);
        if (session !== apiSessionVersion()) return [];
        if (revision === libraryDetailRevision(id)) {
          communityFileRevisions.set(id, revision);
          set({ communityFiles: { ...get().communityFiles, [id]: files } });
        }
        return files;
      },
      refreshCommunityFiles: async (id) => {
        invalidateAudioCache(`/community/${id}/`);
        invalidateAudioCache('/sounds/');
        const session = apiSessionVersion();
        const pending = fetchLibraryDetail(id, { force: true });
        const revision = libraryDetailRevision(id);
        const files = detailToSoundEntries(id, await pending);
        if (session !== apiSessionVersion()) return [];
        if (revision === libraryDetailRevision(id)) {
          communityFileRevisions.set(id, revision);
          set({ communityFiles: { ...get().communityFiles, [id]: files } });
        }
        return files;
      },
      silentRefreshCommunityFiles: async (id) => {
        const session = apiSessionVersion();
        try {
          const pending = fetchLibraryDetail(id, { force: true });
          const revision = libraryDetailRevision(id);
          const files = detailToSoundEntries(id, await pending);
          if (session !== apiSessionVersion()) return get().communityFiles[id] ?? [];
          if (revision === libraryDetailRevision(id)) {
            communityFileRevisions.set(id, revision);
            set({ communityFiles: { ...get().communityFiles, [id]: files } });
          }
          return files;
        } catch {
          return get().communityFiles[id] ?? [];
        }
      },
      hydrateCachedCommunityFiles: (filesByLibrary) => {
        const cur = get().communityFiles;
        let next: Record<number, SoundEntry[]> | null = null;
        for (const [rawId, files] of Object.entries(filesByLibrary)) {
          const id = Number(rawId);
          if (!Number.isFinite(id) || cur[id] !== undefined) continue;
          next ??= { ...cur };
          next[id] = files;
          communityFileRevisions.set(id, libraryDetailRevision(id));
        }
        if (next) {
          set({ communityFiles: next });
        }
      },

      // ── favorites key cache (optimistic hearts) ────────────────────────────
      myFavoriteKeys: null,
      fetchMyFavoriteKeys: async () => {
        const session = apiSessionVersion();
        if (!get().user) {
          set({ myFavoriteKeys: null });
          return;
        }
        try {
          while (session === apiSessionVersion()) {
            const revision = favoriteRequestRevision();
            const res = await fetchMyFavoriteKeysApi();
            if (session !== apiSessionVersion()) return;
            if (revision !== favoriteRequestRevision()) continue;
            const keys = new Set<string>();
            if (Array.isArray(res.keys)) {
              for (const k of res.keys) keys.add(k);
            } else {
              for (const rows of [res.library, res.file, res.beatmap]) {
                for (const r of rows ?? []) keys.add(`${r.target_type}:${r.target_id}`);
              }
            }
            set({ myFavoriteKeys: keys });
            return;
          }
        } catch {
          /* keep stale */
        }
      },
      applyFavoriteToggle: (targetType, targetId, favorited) => {
        const cur = get().myFavoriteKeys;
        if (!cur) return;
        const next = new Set(cur);
        const key = `${targetType}:${targetId}`;
        if (favorited) next.add(key);
        else next.delete(key);
        set({ myFavoriteKeys: next });
      },

      // ── beatmap recommendations ────────────────────────────────────────────
      recommendationsTotal: null, recommendations: [],
      recommendationsStatus: 'idle',
      recommendationsError: null,
      fetchRecommendations: async (userId, options) => {
        const scope = userId ?? null;
        // 离开后的旧页面回调（例如推荐提交完成后重拉）不能抢占新页面的范围。
        if (recommendationPageScope(get()) !== scope) return;
        const request = ++recommendationRequest;
        const session = apiSessionVersion();
        const sameScope = recommendationScope === scope;
        if (!sameScope) {
          recommendationScope = scope;
          set({ recommendationsTotal: null, recommendations: [], recommendationsStatus: 'idle', recommendationsError: null });
        }
        const silent = Boolean(options?.silent && sameScope && get().recommendationsStatus === 'ready');
        if (!silent) {
          set({ recommendationsStatus: 'loading', recommendationsError: null });
        }
        const current = () => request === recommendationRequest && session === apiSessionVersion() &&
          recommendationScope === scope && recommendationPageScope(get()) === scope;
        try {
          const { recommendations, totalCount } = await fetchRecommendationsApi(userId);
          if (current()) {
            set({
              recommendations, recommendationsStatus: 'ready', recommendationsError: null,
              recommendationsTotal: typeof totalCount === 'number' ? totalCount : recommendations.length,
            });
          } else if (request === recommendationRequest && get().recommendationsStatus === 'loading') {
            set({ recommendationsStatus: 'idle' });
          }
        } catch (error) {
          if (silent && get().recommendations.length > 0) {
            return;
          }
          if (current()) {
            set({ recommendationsStatus: 'error', recommendationsError: error instanceof Error ? error.message : '推荐谱面加载失败，请重试' });
          } else if (request === recommendationRequest && get().recommendationsStatus === 'loading') {
            set({ recommendationsStatus: 'idle' });
          }
        }
      },
      addRecommendation: async (input) => {
        const session = apiSessionVersion();
        const scope = recommendationPageScope(get());
        const { recommendation } = await addRecommendationApi(input);
        if (scope !== undefined && session === apiSessionVersion() && recommendationPageScope(get()) === scope) {
          set(state => ({
            recommendations: [recommendation, ...state.recommendations],
            recommendationsTotal: state.recommendationsTotal === null ? null : state.recommendationsTotal + 1,
          }));
        }
        return recommendation;
      },
      deleteRecommendation: async (id) => {
        const session = apiSessionVersion();
        const scope = recommendationPageScope(get());
        await deleteRecommendationApi(id);
        if (scope !== undefined && session === apiSessionVersion() && recommendationPageScope(get()) === scope) {
          set(state => ({
            recommendations: state.recommendations.filter(r => r.id !== id),
            recommendationsTotal: state.recommendationsTotal === null ? null : Math.max(0, state.recommendationsTotal - 1),
          }));
        }
      },
      updateRecommendationComment: async (id, comment) => {
        const session = apiSessionVersion();
        const { recommendation } = await patchRecommendationCommentApi(id, comment);
        if (session === apiSessionVersion()) {
          // 只换 comment：列表里的作者头像 / 名字等联表字段保留。
          set({ recommendations: get().recommendations.map((r) => (r.id === id ? { ...r, comment: recommendation.comment ?? null } : r)) });
        }
        return recommendation;
      },

      selectedCategory: null,
      setSelectedCategory: (selectedCategory) => set({ selectedCategory }),

      selectedSound: null,
      setSelectedSound: (selectedSound) => set({ selectedSound }),

      libraryDetail: null,
      openLibraryDetail: (libraryDetail) => set({ libraryDetail }),
      closeLibraryDetail: () => set({ libraryDetail: null }),

      search: '',
      setSearch: (search) => set({ search }),

      playingPath: null,
      setPlayingPath: (playingPath) => set({ playingPath }),

      playRequest: null,
      requestPlay: (path) => set({ playRequest: { path, ts: Date.now() } }),
      clearPlayRequest: (path) => set((s) => (s.playRequest?.path === path ? { playRequest: null } : {})),
    }),
    {
      name: 'osu-sound-library',
      partialize: (s) => ({ volume: s.volume }),
    },
  ),
);

// 清掉依赖身份的浏览缓存，避免退出或换号后复用私有库快照。
useStore.subscribe((state, previous) => {
  const identity = (user: User | null) => user ? `${user.id}:${user.role}:${user.status}` : '';
  const identityChanged = identity(state.user) !== identity(previous.user);
  const nextScope = recommendationPageScope(state);
  const prevScope = recommendationPageScope(previous);
  const scopeChanged = nextScope !== prevScope;
  if (!identityChanged) {
    if (!scopeChanged) return;
    // 从音效库切到不消费推荐谱面的页面（编辑器/工坊/本地谱面库/设置等）时，保留已就绪的首页推荐缓存，
    // 配合桌面端 Keep-Alive 实现切回音效库秒开，避免反复清空与重载。
    const keepReadyHomeRecs =
      (prevScope === null && nextScope === undefined && state.recommendationsStatus === 'ready') ||
      (nextScope === null && recommendationScope === null && state.recommendationsStatus === 'ready');
    if (keepReadyHomeRecs) {
      recommendationScope = null;
      return;
    }
    recommendationRequest++;
    recommendationScope = undefined;
    useStore.setState({ recommendationsTotal: null, recommendations: [], recommendationsStatus: 'idle', recommendationsError: null });
    return;
  }
  recommendationRequest++;
  recommendationScope = undefined;
  communityLibraryRequest++;
  resetApiSession();
  useStore.setState({
    communityFiles: {}, communityLibraries: [], communityLibrariesStatus: 'idle', communityLibrariesError: null, myLibrariesTotal: null, myLibraries: [], myFavoriteKeys: null,
    selectedCategory: null, selectedSound: null, libraryScope: 'official', libraryDetail: null,
    playingPath: null, playRequest: null, recommendationsTotal: null, recommendations: [], recommendationsStatus: 'idle', recommendationsError: null,
  });
});
