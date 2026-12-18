// 编辑器音效库面板（FL Studio 风格单目录树浏览器）。
// 紧凑三件套：搜索框（防抖全局搜索）/ 单一展开式目录树（官方置顶 + 用户直接挂分类，展开文件夹直接在树内列出音效）/
// 虚拟化渲染（VirtualList，固定行高 TREE_ROW_HEIGHT）保证上千条音效展开仍保持 60fps。
// 动作：点击试听、拖拽到时间轴音轨、可选＋加入、缺失重绑模式。

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  Heart,
  Library,
  Link2,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { entryKey, soundFavoriteTargetId } from '@/lib/api';
import { getLocalCachedUserInfo, localSoundCacheBadge, reconcileUserFolderIfPresent, useLocalSoundCache } from '@/lib/localSoundCache';
import { SOUND_ENTRY_DRAG_TYPE, encodeSoundEntryDrag } from './hitsound/addSample';
import { OFFICIAL_STABLE_SOUNDS, OFFICIAL_STABLE_TREE, STABLE_LIBRARY_NAME } from '@/lib/officialStable';
import { SITE_LIBRARY_NAME, useBuiltinDrums } from '@/lib/builtinDrums';
import {
  buildCategoryTree,
  soundLibraryService,
  type LibrarySearchHit,
} from '@/lib/sounds/soundLibraryService';
import { groupUserLibraries, userLibraryFiles, type UserLibraryGroup } from '@/lib/sounds/userLibraryTree';
import { useStore } from '@/store';
import { useSiteEvents } from '@/lib/siteEvents';
import { useMyFavorites } from '@/lib/useMyFavorites';
import { favoriteSoundEntry } from '@/lib/profileFavorites';
import type { CommunityLibrary, SoundEntry, TreeNode } from '@/types';
import { VirtualList } from './VirtualList';
import { FavoriteButton } from '@/components/social/widgets';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { UserHoverCard } from '@/components/CategoryTree';
import './SoundLibraryPanel.css';

/** 搜索结果双行条目高度。 */
export const ENTRY_ROW_HEIGHT = 58;
/** 单目录树分层行高（根库卡片 / 子文件夹 / 紧凑音效行 / 状态行）。 */
export const TREE_ROW_HEIGHTS = {
  firstRoot: 40,
  root: 46,
  folder: 30,
  entry: 28,
  status: 30,
} as const;

/** 仅在有效正时长时返回紧凑文本，缺省时长返回 null（不渲染刺眼的 --:--）。 */
function formatCompactDuration(seconds: number | null | undefined): string | null {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds < 1) return `${seconds.toFixed(2)}s`;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}

export interface SoundLibraryPanelProps {
  /** 当前选中物件数（绑定动作文案/提示用）。 */
  selectionCount: number;
  /** entryKey → 绑定物件数（「已绑定 N」徽记）。 */
  boundCounts: Map<string, number>;
  /** 重绑模式：缺失条目的旧 entryKey；非 null 时绑定动作 = 改写全部旧引用。 */
  rebindTarget: string | null;
  onCancelRebind: () => void;
  /** 缺失清单跳转请求（携带搜索词；ts 保证重复点击也触发；focus=true 聚焦搜索框）。 */
  focusRequest: { query: string; ts: number; focus?: boolean } | null;
  onAudition: (entry: SoundEntry) => void;
  /** 绑定（仅重绑模式点「重绑」）。 */
  onBind: (entry: SoundEntry) => void;
  /** 工坊复用浏览／搜索；显式编辑副本，不绑定或覆盖谱面／源库。 */
  onEdit?: (entry: SoundEntry) => void;
  /** 编辑器：条目上的＋按钮（触屏／键盘不必依赖拖拽）。工坊不传。 */
  onAdd?: (entry: SoundEntry) => void;
}

const rowBtn = 'sls-control';

function shortName(key: string): string {
  const path = key.slice(key.indexOf('|') + 1);
  return path.split('/').pop() ?? path;
}

// ── 树节点扁平化模型 ──────────────────────────────────────────────────────────

type FlatTreeItem =
  | {
      kind: 'folder';
      key: string;
      depth: number;
      label: string;
      open: boolean;
      leading?: ReactNode;
      trailing?: ReactNode;
      testid: string;
      isRoot?: boolean;
      isOfficial?: boolean;
      isMySounds?: boolean;
      hasTopDivider?: boolean;
      favLibId?: number;
      user?: UserLibraryGroup;
      onToggle?: () => void;
    }
  | {
      kind: 'entry';
      key: string;
      depth: number;
      entry: SoundEntry;
      favoriteTargetId?: string;
    }
  | {
      kind: 'status';
      key: string;
      depth: number;
      error?: string;
      testid?: string;
      favLibId?: number;
      user?: UserLibraryGroup;
      onRetry?: () => void;
    };

// ── 搜索结果条目行 ────────────────────────────────────────────────────────────

function EntryRow(props: {
  entry: SoundEntry;
  boundCount: number;
  rebind: boolean;
  favoriteTargetId: string | null;
  subtitle?: string;
  onAudition: () => void;
  onBind: () => void;
  onFavoriteConfirmed?: (favorited: boolean) => void;
  onEdit?: () => void;
  onAdd?: () => void;
}) {
  const { entry } = props;
  const label = entry.name.replace(/\.[^/.]+$/, '') || entry.name;
  const metaParts = [entry.name];
  const durationLabel = formatCompactDuration(entry.duration);
  if (durationLabel) metaParts.push(durationLabel);
  metaParts.push(entry.format.toUpperCase());
  if (props.subtitle) metaParts.push(props.subtitle);
  return (
    <div
      className="sls-entry-row"
      data-testid="sls-entry"
      title={entryKey(entry) + '\n' + (props.onEdit ? '编辑音效 → 在工坊创建独立副本' : '拖到右侧音轨或点＋ → 添加到物件')}
      draggable={!props.onEdit}
      onDragStart={(e) => {
        e.dataTransfer.setData(SOUND_ENTRY_DRAG_TYPE, encodeSoundEntryDrag({ entryKey: entryKey(entry), name: entry.name }));
        e.dataTransfer.setData('text/plain', entry.name);
        e.dataTransfer.effectAllowed = 'copy';
      }}
    >
      <button type="button" className="sls-entry-play" title="试听" data-testid="sls-play"
        aria-label={'试听音效 ' + entry.name} onClick={props.onAudition}>
        <Play size={14} />
      </button>
      <div className="sls-entry-label">
        <strong>{label}</strong>
        <span>{metaParts.join(' · ')}</span>
      </div>
      {props.boundCount > 0 && (
        <span className="sls-entry-bound" title={'已绑定 ' + props.boundCount + ' 个物件'} data-testid="sls-bound">
          绑{props.boundCount}
        </span>
      )}
      {props.favoriteTargetId !== null && (
        <FavoriteButton
          targetType="file"
          targetId={props.favoriteTargetId}
          showCount={false}
          iconSize={13}
          testId="sls-fav"
          className="sls-entry-fav"
          onToggleConfirmed={props.onFavoriteConfirmed}
        />
      )}
      {props.onAdd && (
        <button
          type="button"
          className="sls-entry-add"
          title="添加到选中物件"
          data-testid="sls-add"
          aria-label={'添加到选中物件 ' + entry.name}
          draggable={false}
          onClick={props.onAdd}
          onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }}
        >
          <Plus size={14} />
        </button>
      )}
      {props.onEdit && <button type="button" className="sls-entry-edit" title="载入编辑" data-testid="sls-edit"
        aria-label={'编辑音效 ' + entry.name} onClick={props.onEdit}><SlidersHorizontal size={14} /></button>}
      {props.rebind && (
        <button type="button" className="sls-entry-bind" data-testid="sls-bind" title="重绑：替换全部缺失引用"
          onClick={props.onBind}><Link2 size={12} />重绑</button>
      )}
    </div>
  );
}

// ── 层级引导线 & 树内紧凑音效行 ──────────────────────────────────────────────

function IndentGuides({ depth }: { depth: number }) {
  if (depth <= 0) return null;
  const guides: ReactNode[] = [];
  for (let level = 0; level < depth; level++) {
    guides.push(
      <span
        key={level}
        className="sls-indent-guide"
        aria-hidden="true"
        style={{ left: `${level * 14 + 13}px` }}
      />,
    );
  }
  return <>{guides}</>;
}

function TreeEntryRow(props: {
  depth: number;
  entry: SoundEntry;
  boundCount: number;
  rebind: boolean;
  favoriteTargetId: string | null;
  onAudition: () => void;
  onBind: () => void;
  onFavoriteConfirmed?: (favorited: boolean) => void;
  onEdit?: () => void;
  onAdd?: () => void;
}) {
  const { entry } = props;
  const label = entry.name.replace(/\.[^/.]+$/, '') || entry.name;
  return (
    <div
      className="sls-tree-entry"
      style={{ paddingLeft: `${props.depth * 14 + 6}px` }}
      data-testid="sls-entry"
      title={entryKey(entry) + '\n' + (props.onEdit ? '编辑音效 → 在工坊创建独立副本' : '拖到右侧时间轴音轨 · 点击试听')}
      draggable={!props.onEdit}
      onClick={props.onAudition}
      onDragStart={(e) => {
        e.dataTransfer.setData(SOUND_ENTRY_DRAG_TYPE, encodeSoundEntryDrag({ entryKey: entryKey(entry), name: entry.name }));
        e.dataTransfer.setData('text/plain', entry.name);
        e.dataTransfer.effectAllowed = 'copy';
      }}
    >
      <IndentGuides depth={props.depth} />
      <button
        type="button"
        className="sls-tree-entry-play"
        title="试听"
        data-testid="sls-play"
        aria-label={'试听音效 ' + entry.name}
        onClick={(e) => {
          e.stopPropagation();
          props.onAudition();
        }}
      >
        <Play size={11} />
      </button>
      <span className="sls-tree-entry-name">
        {label}
      </span>
      {props.favoriteTargetId !== null && (
        <FavoriteButton
          targetType="file"
          targetId={props.favoriteTargetId}
          showCount={false}
          iconSize={12}
          testId="sls-fav"
          className="sls-tree-entry-fav"
          onToggleConfirmed={props.onFavoriteConfirmed}
        />
      )}
      {props.boundCount > 0 && (
        <span className="sls-entry-bound" title={'已绑定 ' + props.boundCount + ' 个物件'} data-testid="sls-bound">
          绑{props.boundCount}
        </span>
      )}
      {props.onAdd && (
        <button
          type="button"
          className="sls-tree-entry-action"
          title="添加到选中物件"
          data-testid="sls-add"
          aria-label={'添加到选中物件 ' + entry.name}
          draggable={false}
          onClick={(e) => {
            e.stopPropagation();
            props.onAdd?.();
          }}
          onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }}
        >
          <Plus size={12} />
        </button>
      )}
      {props.onEdit && (
        <button
          type="button"
          className="sls-tree-entry-action"
          title="载入编辑"
          data-testid="sls-edit"
          aria-label={'编辑音效 ' + entry.name}
          onClick={(e) => {
            e.stopPropagation();
            props.onEdit?.();
          }}
        >
          <SlidersHorizontal size={12} />
        </button>
      )}
      {props.rebind && (
        <button
          type="button"
          className="sls-entry-bind"
          data-testid="sls-bind"
          title="重绑：替换全部缺失引用"
          onClick={(e) => {
            e.stopPropagation();
            props.onBind();
          }}
        >
          <Link2 size={11} />重绑
        </button>
      )}
    </div>
  );
}

// ── 面板 ─────────────────────────────────────────────────────────────────────

export function SoundLibraryPanel(props: SoundLibraryPanelProps) {
  const currentUser = useStore((s) => s.user);
  const communityLibraries = useStore((s) => s.communityLibraries);
  const communityFiles = useStore((s) => s.communityFiles);
  const myLibraries = useStore((s) => s.myLibraries);
  const fetchMine = useStore((s) => s.fetchMine);
  const fetchLibraries = useStore((s) => s.fetchLibraries);
  const silentRefreshCommunityFiles = useStore((s) => s.silentRefreshCommunityFiles);
  const fetchMyFavoriteKeys = useStore((s) => s.fetchMyFavoriteKeys);
  const favorites = useMyFavorites();
  const officialLibraryId = useMemo(() => communityLibraries.find((l) => l.is_system)?.id ?? null, [communityLibraries]);
  const localCacheState = useLocalSoundCache();
  const userGroups = useMemo(() => groupUserLibraries(communityLibraries), [communityLibraries]);
  const userViews = useMemo(() => userGroups.map((user) => {
    const files = userLibraryFiles(user, communityFiles);
    return {
      user,
      files,
      tree: buildCategoryTree(files, user.username),
      loaded: user.libraries.every((library) => communityFiles[library.id] !== undefined),
    };
  }), [userGroups, communityFiles]);
  const mySoundLibraries = useMemo<CommunityLibrary[]>(() => {
    if (!currentUser) return [];
    const byId = new Map<number, CommunityLibrary>();
    for (const lib of myLibraries ?? []) {
      if (!lib.is_system) byId.set(lib.id, lib);
    }
    for (const lib of communityLibraries) {
      if (!lib.is_system && lib.owner_id === currentUser.id && !byId.has(lib.id)) {
        byId.set(lib.id, lib);
      }
    }
    return [...byId.values()];
  }, [currentUser, myLibraries, communityLibraries]);
  const mySoundGroup = useMemo<UserLibraryGroup | null>(() => {
    if (!currentUser || mySoundLibraries.length === 0) return null;
    return {
      id: currentUser.id,
      username: currentUser.username,
      avatar: currentUser.avatar,
      osuId: currentUser.osu_id,
      libraries: mySoundLibraries,
      count: mySoundLibraries.reduce((sum, lib) => sum + (lib.file_count ?? 0), 0),
    };
  }, [currentUser, mySoundLibraries]);
  const mySoundView = useMemo(() => {
    if (!mySoundGroup) return null;
    const files = userLibraryFiles(mySoundGroup, communityFiles);
    return {
      user: mySoundGroup,
      files,
      tree: buildCategoryTree(files, mySoundGroup.username),
      loaded: mySoundGroup.libraries.every((library) => communityFiles[library.id] !== undefined),
    };
  }, [mySoundGroup, communityFiles]);
  const favSoundEntries = useMemo<Array<{ entry: SoundEntry; targetId: string }>>(() => {
    if (!currentUser || !favorites.groups) return [];
    const entries: Array<{ entry: SoundEntry; targetId: string }> = [];
    for (const fav of favorites.groups.file ?? []) {
      const entry = favoriteSoundEntry(fav);
      if (entry) entries.push({ entry, targetId: fav.target_id });
    }
    return entries;
  }, [currentUser, favorites.groups]);
  const favLibraries = useMemo(() => {
    if (!currentUser || !favorites.groups) return [];
    const libs: Array<{ id: number; name: string }> = [];
    for (const fav of favorites.groups.library ?? []) {
      const id = Number(fav.target_id);
      if (!fav.available || fav.is_system || !Number.isSafeInteger(id) || id <= 0) continue;
      libs.push({ id, name: fav.name ?? `音效库 #${id}` });
    }
    return libs;
  }, [currentUser, favorites.groups]);
  const showMyFavorites = Boolean(currentUser && (favSoundEntries.length > 0 || favLibraries.length > 0));
  const hasMySoundFiles = useMemo(() => mySoundLibraries.some((lib) => (
    communityFiles[lib.id] !== undefined ? communityFiles[lib.id].length > 0 : (lib.file_count ?? 0) > 0
  )), [mySoundLibraries, communityFiles]);
  const showMySounds = Boolean(currentUser && mySoundView !== null && hasMySoundFiles);

  const [query, setQuery] = useState('');
  const [searchHits, setSearchHits] = useState<LibrarySearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const identity = currentUser ? `${currentUser.id}:${currentUser.role}:${currentUser.status}` : '';
  const [searchIdentity, setSearchIdentity] = useState(identity);
  if (searchIdentity !== identity) {
    setSearchIdentity(identity);
    setSearchHits(null);
    setSearchError(false);
    setSearching(query.trim().length > 0);
  }
  const [openNodes, setOpenNodes] = useState<Record<string, boolean>>({ stable: true });
  useEffect(() => {
    if (mySoundView && openNodes['my-sounds'] && mySoundView.loaded) {
      const info = getLocalCachedUserInfo(mySoundView.user.id, mySoundView.user.username, undefined, mySoundView.user.count);
      if (info.folderExists && (!info.cached || info.partial) && !info.reconciling) {
        void reconcileUserFolderIfPresent(mySoundView.user).catch(() => {});
      }
    }
    for (const { user, loaded } of userViews) {
      if (!openNodes[`user${user.id}`] || !loaded) continue;
      const info = getLocalCachedUserInfo(user.id, user.username, undefined, user.count);
      if (info.folderExists && (!info.cached || info.partial) && !info.reconciling) {
        void reconcileUserFolderIfPresent(user).catch(() => {});
      }
    }
  }, [userViews, mySoundView, openNodes, localCacheState.existingFolderSet]);
  const [libErrors, setLibErrors] = useState<Record<number, { identity: string; message: string }>>({});
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [listError, setListError] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const loadingLibraryIds = useRef(new Set<number>());
  const failedLibraryIds = useRef(new Set<number>());
  const loadGeneration = useRef(0);

  const currentUserId = currentUser?.id ?? null;
  useEffect(() => {
    loadingLibraryIds.current = new Set();
    failedLibraryIds.current = new Set();
    const generation = ++loadGeneration.current;
    void soundLibraryService.listLibraries().then(
      () => { if (generation === loadGeneration.current) setListError(''); },
      (error) => { if (generation === loadGeneration.current) setListError(error instanceof Error ? error.message : '音效库目录加载失败'); },
    );
    if (currentUserId !== null && fetchMine) {
      void fetchMine();
    }
    return () => { loadGeneration.current = generation + 1; };
  }, [currentUserId, currentUser?.role, currentUser?.status, fetchMine]);

  useSiteEvents(['libraries', 'library_files', 'official_sounds'], () => {
    void fetchLibraries('', { force: true, silent: true });
    if (currentUser && fetchMine) {
      void fetchMine();
    }
    if (currentUser) {
      void favorites.refresh({ silent: true });
      void fetchMyFavoriteKeys?.();
    }
    const cachedLibIds = new Set<number>();
    for (const key of Object.keys(communityFiles)) {
      const id = Number(key);
      if (Number.isSafeInteger(id) && id > 0) cachedLibIds.add(id);
    }
    if (cachedLibIds.size > 0) {
      void Promise.all([...cachedLibIds].map((id) => silentRefreshCommunityFiles(id)));
    }
  });
  useSiteEvents(['favorites'], () => {
    if (currentUser) {
      void favorites.refresh({ silent: true });
      void fetchMyFavoriteKeys?.();
    }
  });

  useEffect(() => {
    const pendingIds = loadingLibraryIds.current;
    const failedIds = failedLibraryIds.current;
    const generation = loadGeneration.current;
    const loadMissingGroup = (group: UserLibraryGroup) => {
      const missing = group.libraries.filter((library) =>
        communityFiles[library.id] === undefined && !pendingIds.has(library.id) && !failedIds.has(library.id));
      if (missing.length === 0) return;
      void Promise.all(missing.map((library) => {
        pendingIds.add(library.id);
        return soundLibraryService.getLibraryFiles(library.id)
          .catch((error: unknown) => {
            if (generation !== loadGeneration.current) return;
            failedIds.add(library.id);
            setLibErrors((previous) => ({
              ...previous,
              [library.id]: { identity, message: error instanceof Error ? error.message : String(error) },
            }));
          })
          .finally(() => pendingIds.delete(library.id));
      }));
    };
    if (mySoundGroup && openNodes['my-sounds']) {
      loadMissingGroup(mySoundGroup);
    }
    if (openNodes['my-favorites']) {
      for (const favLib of favLibraries) {
        if (!openNodes[`my-favorites:lib-${favLib.id}`]) continue;
        if (communityFiles[favLib.id] !== undefined || pendingIds.has(favLib.id) || failedIds.has(favLib.id)) continue;
        pendingIds.add(favLib.id);
        void soundLibraryService.getLibraryFiles(favLib.id)
          .catch((error: unknown) => {
            if (generation !== loadGeneration.current) return;
            failedIds.add(favLib.id);
            setLibErrors((previous) => ({
              ...previous,
              [favLib.id]: { identity, message: error instanceof Error ? error.message : String(error) },
            }));
          })
          .finally(() => pendingIds.delete(favLib.id));
      }
    }
    for (const user of userGroups) {
      if (!openNodes[`user${user.id}`]) continue;
      loadMissingGroup(user);
    }
  }, [userGroups, mySoundGroup, favLibraries, communityFiles, openNodes, identity, loadAttempt]);

  const [lastFocusTs, setLastFocusTs] = useState(0);
  if (props.focusRequest && props.focusRequest.ts !== lastFocusTs) {
    setLastFocusTs(props.focusRequest.ts);
    setQuery(props.focusRequest.query); setSearchHits(null); setSearchError(false);
    setSearching(props.focusRequest.query.trim().length > 0);
  }

  const focusRequest = props.focusRequest;
  useEffect(() => {
    if (focusRequest?.focus) searchInputRef.current?.focus();
  }, [focusRequest]);

  const onQueryChange = (v: string) => {
    setQuery(v); setSearchError(false); setSearchHits(null);
    if (v.trim()) {
      setSearching(true);
    } else {
      setSearchHits(null);
      setSearching(false);
    }
  };

  useEffect(() => {
    const q = query.trim();
    if (!q) return;
    let live = true;
    void soundLibraryService
      .search(q)
      .then((hits) => {
        if (!live || hits === null) return;
        setSearchHits(hits);
        setSearchError(false); setSearching(false);
      })
      .catch(() => {
        if (!live) return;
        setSearchHits([]);
        setSearchError(true); setSearching(false);
      });
    return () => {
      live = false;
      soundLibraryService.cancelSearch();
    };
  }, [query, currentUser?.id, currentUser?.role, currentUser?.status, loadAttempt]);

  const searching_ = query.trim().length > 0;
  const drumsOpen = openNodes['drums'] ?? false;
  const builtinDrums = useBuiltinDrums(true);

  const toggleNode = (key: string) => setOpenNodes((previous) => {
    const next = { ...previous, [key]: !previous[key] };
    if (previous[key]) {
      const prefix = key.startsWith('my-favorites:lib-') && !key.includes(':', 17)
        ? `${key}:`
        : key.includes(':')
          ? `${key}/`
          : `${key}:`;
      for (const child of Object.keys(next)) if (child.startsWith(prefix)) delete next[child];
    }
    return next;
  });

  const retryLibraries = (ids: number[]) => {
    for (const id of ids) failedLibraryIds.current.delete(id);
    setLibErrors((previous) => {
      const next = { ...previous };
      for (const id of ids) delete next[id];
      return next;
    });
    setLoadAttempt((attempt) => attempt + 1);
  };

  const retryUser = (user: UserLibraryGroup) => {
    retryLibraries(user.libraries.map((library) => library.id));
  };

  const retryFavLib = (libraryId: number) => {
    retryLibraries([libraryId]);
  };

  const toggleUser = (user: UserLibraryGroup) => {
    if (!openNodes[`user${user.id}`]) retryUser(user);
    toggleNode(`user${user.id}`);
  };

  const toggleMySounds = (user: UserLibraryGroup) => {
    if (!openNodes['my-sounds']) retryUser(user);
    toggleNode('my-sounds');
  };

  const toggleFavLib = (libraryId: number, key: string) => {
    if (!openNodes[key]) retryFavLib(libraryId);
    toggleNode(key);
  };

  const doRefresh = () => {
    void soundLibraryService.listLibraries(true).then(() => setListError('')).catch(() => setListError('音效库目录加载失败，可点击刷新重试'));
    if (currentUser && fetchMine) void fetchMine();
    if (currentUser) {
      void favorites.refresh({ silent: true });
      void fetchMyFavoriteKeys?.();
    }
    const refreshIds = new Set<number>();
    for (const user of userGroups) {
      if (!openNodes[`user${user.id}`]) continue;
      for (const library of user.libraries) refreshIds.add(library.id);
    }
    if (mySoundGroup && openNodes['my-sounds']) {
      for (const library of mySoundGroup.libraries) refreshIds.add(library.id);
    }
    if (openNodes['my-favorites']) {
      for (const library of favLibraries) {
        if (openNodes[`my-favorites:lib-${library.id}`]) refreshIds.add(library.id);
      }
    }
    for (const id of refreshIds) {
      void soundLibraryService.refreshLibraryFiles(id).catch(() => {});
    }
  };

  // 按 category 索引官方音效、内置鼓组与用户音效，供单目录树展开时 O(1) 取出直属文件
  const officialByCategory = useMemo(() => {
    const map = new Map<string, SoundEntry[]>();
    for (const s of OFFICIAL_STABLE_SOUNDS) {
      const list = map.get(s.category) ?? [];
      list.push(s);
      map.set(s.category, list);
    }
    return map;
  }, []);

  const drumsByCategory = useMemo(() => {
    const map = new Map<string, SoundEntry[]>();
    for (const s of builtinDrums.sounds) {
      const list = map.get(s.category) ?? [];
      list.push(s);
      map.set(s.category, list);
    }
    return map;
  }, [builtinDrums.sounds]);

  const localDrumHits = useMemo<LibrarySearchHit[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q || !builtinDrums.loaded) return [];
    const out: LibrarySearchHit[] = [];
    for (const s of builtinDrums.sounds) {
      const sub = s.category.split('/').slice(1).join(' / ') || SITE_LIBRARY_NAME;
      if (
        s.name.toLowerCase().includes(q) ||
        sub.toLowerCase().includes(q) ||
        s.path.toLowerCase().includes(q)
      ) {
        out.push({
          entryKey: entryKey(s),
          name: s.name,
          path: s.path,
          category: s.category,
          format: s.format,
          duration: s.duration,
          libraryName: `${SITE_LIBRARY_NAME} · ${sub}`,
          official: true,
          entry: s,
        });
        if (out.length >= 100) break;
      }
    }
    return out;
  }, [query, builtinDrums.loaded, builtinDrums.sounds]);

  const displayedSearchHits = useMemo(() => {
    if (!searching_) return null;
    if (searchHits === null && localDrumHits.length === 0) return null;
    const merged = [...localDrumHits, ...(searchHits ?? [])];
    const seen = new Set<string>();
    return merged.filter((hit) => {
      if (seen.has(hit.entryKey)) return false;
      seen.add(hit.entryKey);
      return true;
    });
  }, [searching_, searchHits, localDrumHits]);

  const flatTreeItems = useMemo<FlatTreeItem[]>(() => {
    const items: FlatTreeItem[] = [];

    const groupError = (group: UserLibraryGroup): string | null => {
      for (const library of group.libraries) {
        const entry = libErrors[library.id];
        if (entry?.identity === identity) return entry.message;
      }
      return null;
    };
    const appendBranch = (
      nodes: readonly TreeNode[],
      depth: number,
      keyPrefix: string,
      filesByCategory: Map<string, SoundEntry[]>,
    ) => {
      for (const node of nodes) {
        const key = `${keyPrefix}:${node.path}`;
        const open = openNodes[key] ?? false;
        items.push({
          kind: 'folder',
          key,
          depth,
          label: node.name,
          open,
          testid: `sls-cat-${key}`,
          onToggle: () => toggleNode(key),
        });
        if (open) {
          if (node.children.length > 0) {
            appendBranch(node.children, depth + 1, keyPrefix, filesByCategory);
          }
          const direct = filesByCategory.get(node.path) ?? [];
          for (const entry of direct) {
            items.push({
              kind: 'entry',
              key: `${key}|${entryKey(entry)}`,
              depth: depth + 1,
              entry,
            });
          }
        }
      }
    };

    const builtinLocalBadge = (
      <span
        className="shrink-0 inline-flex items-center text-emerald-400/85"
        title="客户端内置音效（本地直出，离线可用）"
        aria-label="客户端内置音效"
      >
        <Check size={12} strokeWidth={2.5} />
      </span>
    );

    // 0. 【我的收藏】&【我的音效】（仅在登录且存在对应内容时显示于最顶部）
    if (showMyFavorites) {
      const favOpen = openNodes['my-favorites'] ?? false;
      items.push({
        kind: 'folder',
        key: 'my-favorites',
        depth: 0,
        label: '我的收藏',
        open: favOpen,
        leading: (
          <span className="sls-tree-personal-badge" aria-hidden="true">
            <Heart size={12} />
          </span>
        ),
        testid: 'sls-cat-my-favorites',
        isRoot: true,
        isOfficial: true,
        onToggle: () => toggleNode('my-favorites'),
      });
      if (favOpen) {
        for (const favLib of favLibraries) {
          const libKey = `my-favorites:lib-${favLib.id}`;
          const libOpen = openNodes[libKey] ?? false;
          items.push({
            kind: 'folder',
            key: libKey,
            depth: 1,
            label: favLib.name,
            open: libOpen,
            favLibId: favLib.id,
            testid: `sls-cat-${libKey}`,
          });
          if (libOpen) {
            const rawFiles = communityFiles[favLib.id];
            if (rawFiles === undefined) {
              const err = libErrors[favLib.id]?.identity === identity ? libErrors[favLib.id]?.message : undefined;
              items.push({
                kind: 'status',
                key: `${libKey}:status`,
                depth: 2,
                error: err,
                testid: err ? `sls-retry-fav-${favLib.id}` : undefined,
                favLibId: favLib.id,
              });
            } else {
              const scopedFiles = rawFiles.map((file) => ({ ...file, baseUrl: `/community/${favLib.id}` }));
              const libTree = buildCategoryTree(scopedFiles, favLib.name);
              const byCat = new Map<string, SoundEntry[]>();
              for (const file of scopedFiles) {
                const list = byCat.get(file.category) ?? [];
                list.push(file);
                byCat.set(file.category, list);
              }
              appendBranch(libTree.children, 2, libKey, byCat);
              for (const entry of byCat.get('') ?? []) {
                items.push({
                  kind: 'entry',
                  key: `${libKey}|${entryKey(entry)}`,
                  depth: 2,
                  entry,
                });
              }
            }
          }
        }
        for (const item of favSoundEntries) {
          items.push({
            kind: 'entry',
            key: `my-favorites|${item.targetId}|${entryKey(item.entry)}`,
            depth: 1,
            entry: item.entry,
            favoriteTargetId: item.targetId,
          });
        }
      }
    }

    if (showMySounds && mySoundView) {
      const myOpen = openNodes['my-sounds'] ?? false;
      const myUser = mySoundView.user;
      const myError = groupError(myUser);
      const localInfo = getLocalCachedUserInfo(myUser.id, myUser.username, localCacheState, myUser.count);
      const badge = localSoundCacheBadge(localInfo, myUser.count);
      const myLocalBadge = (localInfo.cached || localInfo.folderExists) ? (
        <span
          className={`shrink-0 inline-flex items-center ${badge.color}`}
          title={badge.title}
          aria-label="已本地缓存"
        >
          {badge.icon === 'check' ? (
            <Check size={12} strokeWidth={2.5} />
          ) : badge.icon === 'loading' ? (
            <Loader2 size={11} className="animate-spin" />
          ) : (
            <AlertCircle size={11} />
          )}
        </span>
      ) : undefined;
      items.push({
        kind: 'folder',
        key: 'my-sounds',
        depth: 0,
        label: '我的音效',
        open: myOpen,
        leading: (
          <span className="sls-tree-personal-badge" aria-hidden="true">
            <Folder size={12} />
          </span>
        ),
        trailing: myLocalBadge,
        testid: 'sls-cat-my-sounds',
        isRoot: true,
        isOfficial: true,
        isMySounds: true,
        user: myUser,
      });
      if (myOpen) {
        if (!mySoundView.loaded) {
          items.push({
            kind: 'status',
            key: 'my-sounds:status',
            depth: 1,
            error: myError ?? undefined,
            testid: myError ? 'sls-retry-my-sounds' : undefined,
            user: myError ? myUser : undefined,
          });
        } else {
          const byCat = new Map<string, SoundEntry[]>();
          for (const f of mySoundView.files) {
            const list = byCat.get(f.category) ?? [];
            list.push(f);
            byCat.set(f.category, list);
          }
          appendBranch(mySoundView.tree.children, 1, 'my-sounds', byCat);
          for (const entry of byCat.get('') ?? []) {
            items.push({
              kind: 'entry',
              key: `my-sounds|${entryKey(entry)}`,
              depth: 1,
              entry,
            });
          }
        }
      }
    }

    // 1. osu!音效库
    const stableOpen = openNodes['stable'] ?? false;
    items.push({
      kind: 'folder',
      key: 'stable',
      depth: 0,
      label: OFFICIAL_STABLE_TREE.name,
      open: stableOpen,
      leading: <Avatar className="sls-tree-avatar"><AvatarImage src="/official-library-badge.svg" alt={STABLE_LIBRARY_NAME} /><AvatarFallback>osu!</AvatarFallback></Avatar>,
      trailing: builtinLocalBadge,
      testid: 'sls-cat-stable',
      isRoot: true,
      isOfficial: true,
      hasTopDivider: showMyFavorites || showMySounds,
      onToggle: () => toggleNode('stable'),
    });
    if (stableOpen) {
      appendBranch(OFFICIAL_STABLE_TREE.children, 1, 'stable', officialByCategory);
    }

    // 1.5 站内音效库（包含真实鼓组）
    items.push({
      kind: 'folder',
      key: 'drums',
      depth: 0,
      label: SITE_LIBRARY_NAME,
      open: drumsOpen,
      leading: <Avatar className="sls-tree-avatar"><AvatarImage src="/site-library-badge.svg" alt={SITE_LIBRARY_NAME} /><AvatarFallback>站</AvatarFallback></Avatar>,
      trailing: builtinLocalBadge,
      testid: 'sls-cat-drums',
      isRoot: true,
      isOfficial: true,
      onToggle: () => toggleNode('drums'),
    });
    if (drumsOpen) {
      if (!builtinDrums.loaded) {
        items.push({
          kind: 'status',
          key: 'drums:status',
          depth: 1,
          error: builtinDrums.error ?? undefined,
          testid: builtinDrums.error ? 'sls-retry-drums' : undefined,
          onRetry: builtinDrums.reload,
        });
      } else {
        appendBranch(builtinDrums.tree!.children, 1, 'drums', drumsByCategory);
      }
    }

    // 2. 用户音效库（已展示在【我的音效】中的本人库去重）
    const otherUserViews = showMySounds && currentUser
      ? userViews.filter((view) => view.user.id !== currentUser.id)
      : userViews;
    for (let ui = 0; ui < otherUserViews.length; ui++) {
      const { user, files, tree, loaded } = otherUserViews[ui];
      const userKey = `user${user.id}`;
      const open = openNodes[userKey] ?? false;
      const error = groupError(user);
      const localInfo = getLocalCachedUserInfo(user.id, user.username, localCacheState, user.count);
      const badge = localSoundCacheBadge(localInfo, user.count);
      const avatar = <Avatar className="sls-tree-avatar"><AvatarImage src={user.avatar || undefined} alt={user.username} /><AvatarFallback>{user.username.slice(0, 1).toUpperCase()}</AvatarFallback></Avatar>;
      const localBadge = (localInfo.cached || localInfo.folderExists) ? (
        <span
          className={`shrink-0 inline-flex items-center ${badge.color}`}
          title={badge.title}
          aria-label="已本地缓存"
        >
          {badge.icon === 'check' ? (
            <Check size={12} strokeWidth={2.5} />
          ) : badge.icon === 'loading' ? (
            <Loader2 size={11} className="animate-spin" />
          ) : (
            <AlertCircle size={11} />
          )}
        </span>
      ) : undefined;

      items.push({
        kind: 'folder',
        key: userKey,
        depth: 0,
        label: user.username,
        open,
        leading: user.osuId === null ? avatar : <UserHoverCard username={user.username} osuId={user.osuId} avatar={user.avatar}>{avatar}</UserHoverCard>,
        trailing: localBadge,
        testid: `sls-user-${user.id}`,
        isRoot: true,
        hasTopDivider: ui === 0,
        user,
      });

      if (open) {
        if (!loaded) {
          items.push({
            kind: 'status',
            key: `${userKey}:status`,
            depth: 1,
            error: error ?? undefined,
            testid: error ? `sls-retry-${user.id}` : undefined,
            user: error ? user : undefined,
          });
        } else {
          const byCat = new Map<string, SoundEntry[]>();
          for (const f of files) {
            const list = byCat.get(f.category) ?? [];
            list.push(f);
            byCat.set(f.category, list);
          }
          appendBranch(tree.children, 1, userKey, byCat);
          // 根目录未分类文件（category === ''）
          const uncategorized = byCat.get('') ?? [];
          for (const entry of uncategorized) {
            items.push({
              kind: 'entry',
              key: `${userKey}|${entryKey(entry)}`,
              depth: 1,
              entry,
            });
          }
        }
      }
    }

    return items;
  }, [openNodes, officialByCategory, drumsOpen, builtinDrums.loaded, builtinDrums.error, builtinDrums.tree, builtinDrums.reload, drumsByCategory, userViews, showMyFavorites, favLibraries, favSoundEntries, showMySounds, mySoundView, communityFiles, libErrors, identity, localCacheState, currentUser]);

  const treeRowHeight = useCallback((item: FlatTreeItem) => {
    if (item.kind === 'folder') {
      if (item.isRoot) return item.hasTopDivider ? TREE_ROW_HEIGHTS.root : TREE_ROW_HEIGHTS.firstRoot;
      return TREE_ROW_HEIGHTS.folder;
    }
    if (item.kind === 'status') return TREE_ROW_HEIGHTS.status;
    return TREE_ROW_HEIGHTS.entry;
  }, []);

  return (
    <div className="editor-sound-library @container flex h-full min-h-0 flex-col text-xs" data-testid="sound-library-panel"
      onKeyDown={(e) => {
        if (e.key === 'Tab' || e.key === 'Enter' || e.key === ' ') e.stopPropagation();
      }}>
      {/* 重绑模式横幅 */}
      {props.rebindTarget && (
        <div className="mx-2 mb-1 shrink-0 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1" data-testid="sls-rebind-banner">
          <div className="truncate text-[10px] text-amber-300" title={props.rebindTarget}>
            重绑模式：替换「{shortName(props.rebindTarget)}」的全部引用
          </div>
          <div className="mt-0.5 flex items-center justify-between">
            <span className="text-[9px] text-amber-500/80">在条目上点「重绑」</span>
            <button className="text-[9px] sls-muted sls-text-hover" data-testid="sls-rebind-cancel" onClick={props.onCancelRebind}>
              取消
            </button>
          </div>
        </div>
      )}

      {/* 搜索框 */}
      <div className="sls-search-bar flex shrink-0 items-center gap-1 px-2 pb-1">
        <div className="relative min-w-0 flex-1">
          <Search size={11} className="absolute left-2 top-1/2 -translate-y-1/2 sls-muted" />
          <input
            ref={searchInputRef}
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="搜索音效库…"
            data-testid="sls-search"
            className="h-6 w-full rounded-md border pl-6 pr-5 text-[11px] focus:outline-hidden"
          />
          {query && (
            <button
              className="sls-search-clear absolute right-1 top-1/2 -translate-y-1/2"
              aria-label="清除搜索"
              onClick={() => onQueryChange('')}
            >
              <X size={11} />
            </button>
          )}
        </div>
        <button className={`${rowBtn} h-6`} title="刷新用户音效数据" data-testid="sls-refresh" onClick={doRefresh}>
          <RefreshCw size={11} />
        </button>
      </div>

      {listError && (
        <div className="mx-2 my-1 text-[11px] text-amber-300" role="alert">
          用户音效库加载失败，官方音效仍可浏览。<button className="ml-2 underline" onClick={doRefresh}>重试目录</button>
        </div>
      )}

      {searching_ ? (
        displayedSearchHits && displayedSearchHits.length > 0 ? (
          <VirtualList
            className="min-h-0 flex-1 overflow-y-auto px-1 pb-2"
            testId="sls-results"
            items={displayedSearchHits}
            rowHeight={ENTRY_ROW_HEIGHT}
            getKey={(h) => h.entryKey}
            renderRow={(h) => {
              const favId = soundFavoriteTargetId(h.entry, officialLibraryId);
              return (
                <EntryRow
                  entry={h.entry}
                  subtitle={h.libraryName}
                  boundCount={props.boundCounts.get(h.entryKey) ?? 0}
                  rebind={props.rebindTarget !== null}
                  favoriteTargetId={favId}
                  onAudition={() => props.onAudition(h.entry)}
                  onBind={() => props.onBind(h.entry)}
                  onFavoriteConfirmed={favId ? (favorited) => favorites.changed('file', favId, favorited) : undefined}
                  onEdit={props.onEdit ? () => props.onEdit!(h.entry) : undefined}
                  onAdd={props.onAdd ? () => props.onAdd!(h.entry) : undefined}
                />
              );
            }}
          />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2" data-testid="sls-results">
            {searching && !displayedSearchHits ? (
              <div className="flex items-center gap-1.5 px-2 py-2 text-[10px] sls-muted">
                <Loader2 size={11} className="animate-spin" /> 搜索中…
              </div>
            ) : (
              <div className="px-2 py-4 text-center text-[10px] sls-muted">
                {searchError ? (
                  <><span>音效搜索失败</span><button className="ml-2 underline" onClick={() => { setSearchError(false); setSearchHits(null); setSearching(true); setLoadAttempt(value => value + 1); }}>重试搜索</button></>
                ) : '无结果'}
              </div>
            )}
          </div>
        )
      ) : (
        /* FL Studio 风格单目录树（分层变高虚拟化列表，展开文件夹直接显示音效） */
        <VirtualList
          className="sls-tree-content min-h-0 flex-1 overflow-y-auto"
          testId="sls-tree"
          items={flatTreeItems}
          rowHeight={treeRowHeight}
          getKey={(item) => item.key}
          renderRow={(item) => {
            if (item.kind === 'folder') {
              if (item.isRoot) {
                return (
                  <div className={`sls-tree-slot ${item.hasTopDivider ? 'is-root-group' : 'is-first-root'}`}>
                    <div
                      className={`sls-tree-row sls-tree-node ${item.isOfficial ? 'is-official' : 'is-user'}`}
                      data-testid={item.testid}
                      title={item.label}
                      role="button"
                      tabIndex={0}
                      aria-expanded={item.open}
                      onClick={() => {
                        if (item.isMySounds && item.user) toggleMySounds(item.user);
                        else if (item.user) toggleUser(item.user);
                        else item.onToggle?.();
                      }}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
                        e.preventDefault();
                        e.stopPropagation();
                        if (!e.repeat) {
                          if (item.isMySounds && item.user) toggleMySounds(item.user);
                          else if (item.user) toggleUser(item.user);
                          else item.onToggle?.();
                        }
                      }}
                    >
                      <span className="sls-tree-chevron" aria-hidden="true">
                        {item.open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      </span>
                      {item.leading}
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {item.trailing && (
                        <span className="sls-tree-end">
                          {item.trailing}
                        </span>
                      )}
                    </div>
                  </div>
                );
              }
              return (
                <div
                  className="sls-tree-row sls-tree-folder"
                  data-open={item.open ? 'true' : undefined}
                  style={{ paddingLeft: `${item.depth * 14 + 6}px` }}
                  data-testid={item.testid}
                  title={item.label}
                  role="button"
                  tabIndex={0}
                  aria-expanded={item.open}
                  onClick={() => {
                    if (item.favLibId !== undefined) toggleFavLib(item.favLibId, item.key);
                    else item.onToggle?.();
                  }}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (!e.repeat) {
                      if (item.favLibId !== undefined) toggleFavLib(item.favLibId, item.key);
                      else item.onToggle?.();
                    }
                  }}
                >
                  <IndentGuides depth={item.depth} />
                  <span className="sls-tree-chevron" aria-hidden="true">
                    {item.open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </span>
                  {item.open ? <FolderOpen size={13} className="sls-folder-icon is-open" /> : <Folder size={13} className="sls-folder-icon" />}
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                </div>
              );
            }
            if (item.kind === 'status') {
              return (
                <div className="sls-tree-status-wrap" style={{ paddingLeft: `${item.depth * 14 + 20}px` }}>
                  <IndentGuides depth={item.depth} />
                  {item.error ? (
                    <button
                      type="button"
                      className="sls-tree-retry"
                      data-testid={item.testid}
                      title={item.error}
                      onClick={() => {
                        if (item.onRetry) item.onRetry();
                        else if (item.favLibId !== undefined) retryFavLib(item.favLibId);
                        else if (item.user) retryUser(item.user);
                      }}
                    >
                      加载失败，点击重试
                    </button>
                  ) : (
                    <div className="sls-tree-loading">
                      <Loader2 size={12} className="animate-spin" /> 正在加载音效…
                    </div>
                  )}
                </div>
              );
            }
            const favId = item.favoriteTargetId ?? soundFavoriteTargetId(item.entry, officialLibraryId);
            return (
              <TreeEntryRow
                depth={item.depth}
                entry={item.entry}
                boundCount={props.boundCounts.get(entryKey(item.entry)) ?? 0}
                rebind={props.rebindTarget !== null}
                favoriteTargetId={favId}
                onAudition={() => props.onAudition(item.entry)}
                onBind={() => props.onBind(item.entry)}
                onFavoriteConfirmed={favId ? (favorited) => favorites.changed('file', favId, favorited) : undefined}
                onEdit={props.onEdit ? () => props.onEdit!(item.entry) : undefined}
                onAdd={props.onAdd ? () => props.onAdd!(item.entry) : undefined}
              />
            );
          }}
        />
      )}

      {/* 底部状态行 */}
      {!props.onEdit && props.selectionCount > 0 && (
        <div className="shrink-0 border-t border-[var(--sls-line)] px-2 py-1 text-[9px] sls-muted" data-testid="sls-status">
          {`选中 ${props.selectionCount} 个物件`}
          <Library size={9} className="ml-1 inline" />
        </div>
      )}
    </div>
  );
}
