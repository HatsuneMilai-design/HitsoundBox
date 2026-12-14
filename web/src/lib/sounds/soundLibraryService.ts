// Sound Library 联动服务层（EDITOR_MIGRATION_PLAN §F.1）。
// 薄封装，不复制数据：官方 stable 索引/树取静态清单，旧 Lasse 引用惰性拉取索引，
// 社区库文件一律走 store.ts 的 communityFiles 缓存——LibraryPage 与编辑器读同一份。
// 消费方：编辑器音效面板（浏览/搜索/绑定）与 hitsound resolver 的 exists 注入。
//
// exists 三态：yes/no 只依据「已加载目录」判定；未加载 → unknown，
// 由 loadExists 惰性拉取后重判（拉取失败保持 unknown，不误判缺失）。

import { entryKey, entryKeyUrl, fetchSounds, fetchTree, legacyIndexRevision, searchApi } from '@/lib/api';
import { OFFICIAL_STABLE_SOUNDS, OFFICIAL_STABLE_TREE, STABLE_BASE_URL, STABLE_INDEX_PREFIX } from '@/lib/officialStable';
import { useStore } from '@/store';
import { matchesSiteEventScopes, subscribeSiteEvents, subscribeSiteEventsReconnect } from '@/lib/siteEvents';
import type { CommunityLibrary, SearchResults, SoundEntry, SoundsIndex, TreeNode } from '@/types';

export type ExistsResult = 'yes' | 'no' | 'unknown';

export interface SoundLibraryServiceDeps {
  getCommunityFiles(id: number): SoundEntry[] | undefined;
  /** 同 store.fetchCommunityFiles：缓存命中不发网络请求。 */
  fetchCommunityFiles(id: number): Promise<SoundEntry[]>;
  /** 绕过缓存强制重拉（store.refreshCommunityFiles）。 */
  refreshCommunityFiles(id: number): Promise<SoundEntry[]>;
  getCommunityLibraries(): CommunityLibrary[];
  fetchLibraries(force?: boolean): Promise<void>;
  /** 订阅 store 库数据切片（communityFiles / communityLibraries）变化。 */
  subscribeStore(listener: () => void): () => void;
  legacyRevision?(): number;
  subscribeLegacyChanges?(listener: () => void): () => void;
  fetchSoundsIndex(): Promise<SoundsIndex>;
  fetchOfficialTree(): Promise<TreeNode>;
  searchFiles(q: string, signal?: AbortSignal): Promise<SearchResults>;
}

/** 全局搜索命中 → 面板行（entry 可直接试听/绑定）。 */
export interface LibrarySearchHit {
  entryKey: string;
  name: string;
  path: string;
  category: string;
  format: string;
  duration: number | null;
  libraryName: string;
  official: boolean;
  entry: SoundEntry;
}

/** 官方 stable 静态清单内的相对路径集合（同步 exists 判定用）。 */
const STABLE_PATHS: ReadonlySet<string> = new Set(OFFICIAL_STABLE_SOUNDS.map((s) => s.path));

const COMMUNITY_BASE_RE = /^\/community\/(\d+)$/;

/** entryKey → { baseUrl, path }；畸形返回 null。 */
export function splitEntryKey(key: string): { baseUrl: string; path: string } | null {
  const sep = key.indexOf('|');
  if (sep < 0) return null;
  const path = key.slice(sep + 1);
  if (!path) return null;
  return { baseUrl: key.slice(0, sep), path };
}

/** 社区库平铺文件列表 → 目录树（category 为相对 POSIX 目录，'' = 根）。 */
export function buildCategoryTree(files: readonly SoundEntry[], rootName: string): TreeNode {
  const root: TreeNode = { name: rootName, path: '', count: 0, files: 0, children: [] };
  const dirs = new Map<string, TreeNode>([['', root]]);
  for (const f of files) {
    if (!f.category) {
      root.files++;
      continue;
    }
    let prefix = '';
    for (const seg of f.category.split('/')) {
      const p = prefix ? `${prefix}/${seg}` : seg;
      let node = dirs.get(p);
      if (!node) {
        node = { name: seg, path: p, count: 0, files: 0, children: [] };
        dirs.set(p, node);
        dirs.get(prefix)!.children.push(node);
      }
      prefix = p;
    }
    dirs.get(prefix)!.files++;
  }
  const computeCount = (n: TreeNode): number => {
    n.count = n.files + n.children.reduce((acc, c) => acc + computeCount(c), 0);
    return n.count;
  };
  computeCount(root);
  const sortRec = (n: TreeNode): void => {
    n.children.sort((a, b) => a.name.localeCompare(b.name));
    n.children.forEach(sortRec);
  };
  sortRec(root);
  return root;
}

export class SoundLibraryService {
  private readonly deps: SoundLibraryServiceDeps;
  private readonly listeners = new Set<() => void>();

  private officialSoundsCache: SoundEntry[] | null = null;
  private legacySoundsCache: SoundEntry[] | null = null;
  private legacyExpires = 0;
  private legacyRevision = -1;
  // Store refreshes publish a new file array. Release its index with the old snapshot.
  private readonly pathsByFiles = new WeakMap<SoundEntry[], Set<string>>();
  private containsPath(files: SoundEntry[], path: string): boolean {
    let paths = this.pathsByFiles.get(files);
    if (!paths) {
      paths = new Set(files.map(file => file.path));
      this.pathsByFiles.set(files, paths);
    }
    return paths.has(path);
  }
  private legacySoundsPromise: Promise<SoundEntry[]> | null = null;

  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSearchResolve: ((v: LibrarySearchHit[] | null) => void) | null = null;
  private searchController: AbortController | null = null;

  constructor(deps: SoundLibraryServiceDeps) {
    this.deps = deps;
  }

  // ── 官方库（stable 静态清单） ────────────────────────────────────────────

  /** 官方索引（stable 45 条）；Lasse 从普通用户库加载。 */
  getOfficialSounds(): Promise<SoundEntry[]> {
    if (!this.officialSoundsCache) {
      this.officialSoundsCache = OFFICIAL_STABLE_SOUNDS;
      this.notify();
    }
    return Promise.resolve(this.officialSoundsCache);
  }

  /** 已加载的官方索引（未加载 = null；exists 同步判定用）。 */
  get officialSoundsSync(): SoundEntry[] | null {
    return this.officialSoundsCache;
  }

  /** 官方目录树取 stable 静态树，不读取旧 Lasse /api/tree。 */
  getOfficialTree(): Promise<TreeNode> {
    return Promise.resolve(OFFICIAL_STABLE_TREE);
  }

  /** 空 baseUrl 的历史引用仍走 /sounds；只在检查旧引用时加载兼容索引。 */
  private currentLegacyCache(): SoundEntry[] | null {
    return this.legacyRevision === (this.deps.legacyRevision?.() ?? 0) && Date.now() < this.legacyExpires
      ? this.legacySoundsCache : null;
  }

  private getLegacySounds(): Promise<SoundEntry[]> {
    const cached = this.currentLegacyCache();
    if (cached) return Promise.resolve(cached);
    const revision = this.deps.legacyRevision?.() ?? 0;
    if (this.legacySoundsPromise && this.legacyRevision === revision) return this.legacySoundsPromise;
    this.legacyRevision = revision;
    this.legacySoundsCache = null;
    const request = this.deps.fetchSoundsIndex().then(idx => idx.sounds).catch((error: unknown) => {
      if ([401, 403, 404].includes((error as { status?: number })?.status ?? 0)) return [];
      throw error;
    }).then(sounds => {
      if (this.legacySoundsPromise === request && revision === (this.deps.legacyRevision?.() ?? 0)) {
        this.legacySoundsCache = sounds;
        this.legacyExpires = Date.now() + (sounds.length ? 600_000 : 30_000);
        this.notify();
      }
      return sounds;
    }).finally(() => { if (this.legacySoundsPromise === request) this.legacySoundsPromise = null; });
    this.legacySoundsPromise = request;
    return request;
  }

  // ── 社区库 ───────────────────────────────────────────────────────────────

  async listLibraries(force = false): Promise<CommunityLibrary[]> {
    await this.deps.fetchLibraries(force);
    return this.deps.getCommunityLibraries();
  }

  /** 社区库文件（走 store communityFiles 缓存，与 LibraryPage 同一份）。 */
  getLibraryFiles(id: number): Promise<SoundEntry[]> {
    return this.deps.fetchCommunityFiles(id);
  }

  /** 绕过缓存强刷（上传/删除后刷新引用处的 exists 判定）。 */
  refreshLibraryFiles(id: number): Promise<SoundEntry[]> {
    return this.deps.refreshCommunityFiles(id);
  }

  // ── entryKey 工具 ────────────────────────────────────────────────────────

  /** entryKey → URL（复用 lib/api 的 entryKeyUrl，不重复造）。 */
  entryUrl(key: string): string | null {
    return entryKeyUrl(key);
  }

  // ── exists 三态 ──────────────────────────────────────────────────────────

  exists(key: string): ExistsResult {
    const split = splitEntryKey(key);
    if (!split) return 'no';
    const { baseUrl, path } = split;
    if (baseUrl === STABLE_BASE_URL) return STABLE_PATHS.has(path) ? 'yes' : 'no';
    if (baseUrl === '') {
      if (path.startsWith(STABLE_INDEX_PREFIX)) {
        return STABLE_PATHS.has(path.slice(STABLE_INDEX_PREFIX.length)) ? 'yes' : 'no';
      }
      const sounds = this.currentLegacyCache();
      if (!sounds) return 'unknown';
      return this.containsPath(sounds, path) ? 'yes' : 'no';
    }
    const m = COMMUNITY_BASE_RE.exec(baseUrl);
    if (m) {
      const files = this.deps.getCommunityFiles(Number(m[1]));
      if (!files) return 'unknown';
      return this.containsPath(files, path) ? 'yes' : 'no';
    }
    return 'unknown';
  }

  /** unknown → 惰性拉取对应目录后重判；拉取失败保持 unknown（不误判缺失）。 */
  async loadExists(key: string): Promise<ExistsResult> {
    const r = this.exists(key);
    if (r !== 'unknown') return r;
    const split = splitEntryKey(key);
    if (!split) return 'no';
    try {
      if (split.baseUrl === '') {
        await this.getLegacySounds();
      } else {
        const m = COMMUNITY_BASE_RE.exec(split.baseUrl);
        if (!m) return 'unknown';
        await this.deps.fetchCommunityFiles(Number(m[1]));
      }
    } catch {
      return 'unknown';
    }
    return this.exists(key);
  }

  // ── 订阅（store 库数据变化 + 官方索引就绪） ──────────────────────────────

  subscribe(listener: () => void): () => void {
    const clearLegacy = () => {
      this.legacySoundsCache = null;
      this.legacySoundsPromise = null;
    };
    // Updates while no editor is mounted are not observed.
    if (!this.listeners.size) clearLegacy();
    const refresh = () => { clearLegacy(); listener(); };
    this.listeners.add(listener);
    const unsubscribeEvents = this.deps.subscribeLegacyChanges?.(refresh);
    const unsub = this.deps.subscribeStore(listener);
    // An offline lookup stays unknown. Let mounted editors retry it when connectivity returns.
    const target = globalThis.window;
    target?.addEventListener?.('online', refresh);
    return () => {
      target?.removeEventListener?.('online', refresh);
      unsubscribeEvents?.();
      this.listeners.delete(listener);
      unsub();
    };
  }

  private notify(): void {
    for (const l of this.listeners) l();
  }

  // ── 搜索（防抖 last-call-wins；被取代的调用以 null 落地） ────────────────

  /** 非防抖即时搜索（Phase 9 sampleMatch 批量回配用；面板交互仍走防抖 search）。 */
  async searchImmediate(query: string, signal?: AbortSignal): Promise<LibrarySearchHit[]> {
    const q = query.trim();
    if (!q) return [];
    return this.runSearch(q, signal);
  }

  /** 清空查询或卸载时取消防抖与在途搜索，被取消的调用返回null。 */
  cancelSearch(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    if (this.pendingSearchResolve) {
      const superseded = this.pendingSearchResolve;
      this.pendingSearchResolve = null;
      superseded(null);
    }
    this.searchController?.abort();
    this.searchController = null;
  }

  search(query: string, debounceMs = 250): Promise<LibrarySearchHit[] | null> {
    this.cancelSearch();
    const q = query.trim();
    if (!q) return Promise.resolve([]);
    const controller = new AbortController();
    this.searchController = controller;
    return new Promise<LibrarySearchHit[] | null>((resolve, reject) => {
      this.pendingSearchResolve = resolve;
      this.searchTimer = setTimeout(() => {
        this.searchTimer = null;
        void this.runSearch(q, controller.signal).then(
          (hits) => resolve(controller.signal.aborted ? null : hits),
          (error: unknown) => {
            if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) resolve(null);
            else reject(error);
          },
        ).finally(() => {
          if (this.searchController === controller) {
            this.pendingSearchResolve = null;
            this.searchController = null;
          }
        });
      }, debounceMs);
    });
  }

  private async runSearch(q: string, signal?: AbortSignal): Promise<LibrarySearchHit[]> {
    const res = await this.deps.searchFiles(q, signal);
    return res.files.map((hit) => {
      // D1 的 __stable__/ 标记只用于索引；拖入、绑定计数与浏览列表沿用同一静态资源身份。
      const stable = hit.official && hit.path.startsWith(STABLE_INDEX_PREFIX)
        ? OFFICIAL_STABLE_SOUNDS.find((s) => s.path === hit.path.slice(STABLE_INDEX_PREFIX.length))
        : undefined;
      const entry: SoundEntry = {
        name: hit.filename,
        path: hit.path,
        category: hit.category,
        format: hit.format,
        size: hit.size,
        duration: hit.duration ?? null,
        ...(hit.sha256 ? { sha256: hit.sha256 } : {}),
        ...(hit.source ? { source: hit.source } : {}),
        ...(hit.official ? {} : { baseUrl: `/community/${hit.libraryId}` }),
        ...(stable ? { path: stable.path, category: stable.category, baseUrl: stable.baseUrl } : {}),
      };
      return {
        entryKey: entryKey(entry),
        name: hit.filename,
        path: hit.path,
        category: hit.category,
        format: hit.format,
        duration: hit.duration ?? null,
        libraryName: hit.libraryName,
        official: hit.official,
        entry,
      };
    });
  }
}

/** 生产默认依赖：store + lib/api（编辑器与 LibraryPage 共享同一缓存层）。 */
function createDefaultDeps(): SoundLibraryServiceDeps {
  return {
    getCommunityFiles: (id) => useStore.getState().communityFiles[id],
    fetchCommunityFiles: (id) => useStore.getState().fetchCommunityFiles(id),
    refreshCommunityFiles: (id) => useStore.getState().refreshCommunityFiles(id),
    getCommunityLibraries: () => useStore.getState().communityLibraries,
    fetchLibraries: (force) => useStore.getState().fetchLibraries('', { throwOnError: true, force }),
    subscribeStore: (listener) =>
      useStore.subscribe((state, prev) => {
        if (
          state.user !== prev.user || state.communityFiles !== prev.communityFiles ||
          state.communityLibraries !== prev.communityLibraries
        ) {
          listener();
        }
      }),
    legacyRevision: legacyIndexRevision,
    subscribeLegacyChanges: listener => {
      const off = subscribeSiteEvents(events => {
        if (matchesSiteEventScopes(events, ['libraries', 'library_files', 'official_sounds'])) listener();
      });
      const offReconnect = subscribeSiteEventsReconnect(listener);
      return () => { off(); offReconnect(); };
    },
    fetchSoundsIndex: fetchSounds,
    fetchOfficialTree: fetchTree,
    searchFiles: (q, signal) => searchApi(q, {}, { scope: 'files', signal }),
  };
}

export const soundLibraryService = new SoundLibraryService(createDefaultDeps());
