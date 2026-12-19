import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { OfficialBeatmapHit, SearchBeatmapHit, SearchFileHit, SearchLibraryHit, SearchResults, SearchUserHit, TreeNode } from '@/types';
import { useStore, type LibraryScope } from '@/store';
import { communityFileDownloadUrl, entryDownloadUrl, entryUrl, searchApi, apiSessionVersion, type SearchFilters } from '@/lib/api';
import { createLatestRequest } from '@/lib/latestRequest';
import { stopAllAuditions } from '@/lib/audio/auditionGate';
import { auditionLibrarySound, stopLibraryAudition } from '@/lib/audio/audition';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import {
  AlertCircle, Check, ChevronDown, ChevronRight, Download, ExternalLink, FileAudio, Folder, FolderOpen,
  Loader2, Play, Search, SlidersHorizontal, X,
} from 'lucide-react';
import { OFFICIAL_STABLE_SOUNDS, OFFICIAL_STABLE_TREE, STABLE_INDEX_PREFIX, STABLE_LIBRARY_NAME } from '@/lib/officialStable';
import { DRUM_LIBRARY_ROOT, SITE_LIBRARY_NAME, useBuiltinDrums } from '@/lib/builtinDrums';
import { groupUserLibraries, userLibraryTree, type UserLibraryGroup } from '@/lib/sounds/userLibraryTree';
import { getLocalCachedUserInfo, localSoundCacheBadge, reconcileUserFolderIfPresent, useLocalSoundCache } from '@/lib/localSoundCache';
import { isNativeUserSoundDownloadAvailable, startUserSoundDownload, useUserSoundDownload } from '@/lib/userSoundDownload';
import { toast } from 'sonner';
import { BeatmapCard } from '@/components/BeatmapCard';
import SoundSourceAttribution from './SoundSourceAttribution';
import { useOfficialBeatmapSearch } from './useOfficialBeatmapSearch';
import './BeatmapSearchResults.css';
import { AppSelect } from '@/components/ui/app-select';

// ── shared bits ──────────────────────────────────────────────────────────────

function UserAvatar({ username, avatar, size = 'h-5 w-5' }: { username: string; avatar: string; size?: string }) {
  return (
    <Avatar className={`${size} shrink-0`}>
      <AvatarImage src={avatar || undefined} alt={username} />
      <AvatarFallback className="bg-[#28243c] text-[9px] text-white">
        {username.slice(0, 1).toUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}

/** Hover user card: big avatar / username / osu id / profile + 查看主页 buttons. */
export function UserHoverCard({ username, osuId, avatar, children }: {
  username: string;
  osuId: number;
  avatar: string;
  children: React.ReactNode;
}) {
  const setViewUser = useStore((s) => s.setViewUser);
  return (
    <HoverCard openDelay={200}>
      <HoverCardTrigger asChild>
        <span onClick={(e) => e.stopPropagation()} className="shrink-0">
          {children}
        </span>
      </HoverCardTrigger>
      <HoverCardContent side="right" align="start" className="w-56 border-[#28243c] bg-[#181628] text-zinc-200">
        <div className="flex items-center gap-3">
          <UserAvatar username={username} avatar={avatar} size="h-10 w-10" />
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{username}</div>
            <div className="text-[11px] text-zinc-500">osu! id: {osuId}</div>
            <div className="mt-1 flex gap-2">
              <a
                href={`https://osu.ppy.sh/users/${osuId}`}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1 text-[11px] text-[#FF66AB] transition-opacity hover:underline active:opacity-75"
              >
                <ExternalLink className="h-3 w-3" />
                osu! 主页
              </a>
              <button
                className="text-[11px] text-zinc-300 transition-colors cursor-pointer hover:text-white hover:underline active:opacity-75"
                onClick={() => setViewUser(osuId)}
              >
                查看主页
              </button>
            </div>
          </div>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}

// ── library category tree ──────────────────────────────────────────────────

function IndentGuides({ depth }: { depth: number }) {
  if (depth <= 0) return null;
  const guides: React.ReactNode[] = [];
  for (let level = 0; level < depth; level++) {
    guides.push(
      <span
        key={level}
        className="home-tree-indent-guide"
        aria-hidden="true"
        style={{ left: `${level * 14 + 13}px` }}
      />,
    );
  }
  return <>{guides}</>;
}

function TreeRow({ node, depth, scope = 'official' }: { node: TreeNode; depth: number; scope?: LibraryScope }) {
  const [open, setOpen] = useState(false); // 所有文件夹默认收起
  const selectedCategory = useStore((s) => s.selectedCategory);
  const setSelectedCategory = useStore((s) => s.setSelectedCategory);
  const setLibraryScope = useStore((s) => s.setLibraryScope);
  const libraryScope = useStore((s) => s.libraryScope);
  const scopeMatches = typeof scope === 'string' ? libraryScope === scope
    : typeof libraryScope === 'object' && libraryScope.kind === scope.kind && libraryScope.id === scope.id;
  const selected = scopeMatches && selectedCategory === node.path;
  const hasChildren = node.children.length > 0;
  const isSiteFolder = scope === 'official' && node.path.startsWith(`${DRUM_LIBRARY_ROOT}/`);
  const downloadState = useUserSoundDownload();
  const siteDownloadKey = `site:${node.path}`;
  const isDownloadingFolder =
    isSiteFolder &&
    downloadState.activeKey === siteDownloadKey &&
    (downloadState.phase === 'preparing' ||
      downloadState.phase === 'downloading' ||
      downloadState.phase === 'packaging');
  // 父目录只展开；末级目录才选择音效。鼠标和键盘使用同一操作。
  const activate = () => {
    if (hasChildren) return setOpen(!open);
    setLibraryScope(scope);
    setSelectedCategory(selected ? null : node.path);
  };

  return (
    <div>
      <div
        className="home-tree-folder group flex items-center cursor-pointer focus-visible:outline-2 focus-visible:outline-[#FF66AB] focus-visible:outline-offset-1"
        data-open={open ? 'true' : undefined}
        style={{ paddingLeft: `${depth * 14 + 6}px` }}
        role="button"
        tabIndex={0}
        aria-expanded={hasChildren ? open : undefined}
        aria-pressed={hasChildren ? undefined : selected}
        // §8.1.2：父级文件夹点击只展开/收起，不改变右侧列表；
        // 只有末级（无子文件夹）目录点击才在右侧列出文件。
        // osu!stable 官方音效条目挂在官方索引下，点击时确保 scope 归位。
        onClick={activate}
        onKeyDown={(e) => {
          if (!isRowActivation(e)) return;
          e.preventDefault();
          activate();
        }}
        title={node.path}
      >
        <IndentGuides depth={depth} />
        <button
          type="button"
          className={`home-tree-chevron ${
            hasChildren ? 'opacity-100' : 'opacity-0'
          }`}
          onClick={(e) => {
            e.stopPropagation();
            if (hasChildren) setOpen(!open);
          }}
          tabIndex={-1}
        >
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
        {open ? <FolderOpen size={13} className="home-folder-icon is-open" /> : <Folder size={13} className="home-folder-icon" />}
        <span className="truncate flex-1">{node.name}</span>
        {isSiteFolder && (
          <button
            type="button"
            className={`shrink-0 flex h-5 w-5 items-center justify-center rounded text-zinc-400 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-[#FF66AB]/15 hover:text-[#FF66AB] active:scale-90 ${
              isDownloadingFolder
                ? 'opacity-100 text-[#FF66AB]'
                : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100'
            }`}
            title={
              isNativeUserSoundDownloadAvailable()
                ? `下载「${node.name}」的音效到 Hitsound 文件夹`
                : `打包下载「${node.name}」的音效 (ZIP)`
            }
            aria-label={`下载 ${node.name} 的音效`}
            onClick={(e) => {
              e.stopPropagation();
              void startUserSoundDownload({
                kind: 'site',
                username: node.name,
                categoryPrefix: node.path,
              });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
            }}
          >
            {isDownloadingFolder ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
          </button>
        )}
      </div>
      {open &&
        node.children.map((child) => <TreeRow key={child.path} node={child} depth={depth + 1} scope={scope} />)}
    </div>
  );
}

// ── hierarchy nodes ──────────────────────────────────────────────────────────

function NodeRow({ depth, open, onToggle, onClick, active, variant = 'user', children }: {
  depth: number;
  open: boolean;
  onToggle: () => void;
  onClick?: () => void;
  active?: boolean;
  variant?: 'official' | 'user';
  children: React.ReactNode;
}) {
  const activate = onClick ?? onToggle;
  return (
    <div
      className={`home-tree-node ${variant === 'official' ? 'is-official' : 'is-user'}${active ? ' is-active' : ''} group flex items-center cursor-pointer focus-visible:outline-2 focus-visible:outline-[#FF66AB] focus-visible:outline-offset-1`}
      style={depth > 0 ? { paddingLeft: `${depth * 14 + 8}px` } : undefined}
      role="button"
      tabIndex={0}
      aria-expanded={open}
      onClick={activate}
      onKeyDown={(e) => {
        if (!isRowActivation(e)) return;
        e.preventDefault();
        activate();
      }}
    >
      <button
        type="button"
        className="home-tree-chevron"
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        tabIndex={-1}
      >
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {children}
    </div>
  );
}

/** 用户直接挂分类；多次上传的库合并目录，文件仍保留各自来源。 */
function UserCategorySection({ user }: { user: UserLibraryGroup }) {
  const [open, setOpen] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const communityFiles = useStore((s) => s.communityFiles);
  const fetchFiles = useStore((s) => s.fetchCommunityFiles);
  const tree = useMemo(() => userLibraryTree(user, communityFiles), [user, communityFiles]);
  const loaded = user.libraries.every((library) => communityFiles[library.id] !== undefined);
  const loadFiles = useCallback(() => Promise.all(user.libraries.map((library) => fetchFiles(library.id))), [user, fetchFiles]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void loadFiles().catch((error: unknown) => {
      if (live) setLoadError(error instanceof Error ? error.message : String(error));
    });
    return () => { live = false; };
  }, [open, loadFiles]);
  const toggle = () => {
    setOpen(!open);
    if (!open) setLoadError(null);
  };
  const downloadState = useUserSoundDownload();
  const localCacheState = useLocalSoundCache();
  const localInfo = getLocalCachedUserInfo(user.id, user.username, localCacheState, user.count);
  const badge = localSoundCacheBadge(localInfo, user.count, '；点击右侧下载可增量同步更新');
  useEffect(() => {
    if (!open || !loaded) return;
    const info = getLocalCachedUserInfo(user.id, user.username, undefined, user.count);
    if (info.folderExists && (!info.cached || info.partial) && !info.reconciling) {
      void reconcileUserFolderIfPresent(user).catch(() => {});
    }
  }, [open, loaded, user, localInfo.folderExists, localInfo.cached, localInfo.partial]);
  const isDownloadingThisUser =
    downloadState.activeKey === `user:${user.id}` &&
    (downloadState.phase === 'preparing' ||
      downloadState.phase === 'downloading' ||
      downloadState.phase === 'packaging');
  const avatar = <UserAvatar username={user.username} avatar={user.avatar} />;
  return (
    <div className="home-tree-user">
      <NodeRow depth={0} open={open} onToggle={toggle} variant="user">
        {user.osuId === null ? avatar : (
          <UserHoverCard username={user.username} osuId={user.osuId} avatar={user.avatar}>
            {avatar}
          </UserHoverCard>
        )}
        <span className="truncate flex-1 font-medium">{user.username}</span>
        {(localInfo.cached || localInfo.folderExists) && (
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
        )}
        <button
          type="button"
          className={`shrink-0 flex h-5 w-5 items-center justify-center rounded text-zinc-400 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-[#FF66AB]/15 hover:text-[#FF66AB] active:scale-90 ${
            isDownloadingThisUser
              ? 'opacity-100 text-[#FF66AB]'
              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100'
          }`}
          title={
            isNativeUserSoundDownloadAvailable()
              ? localInfo.cached
                ? `增量同步 ${user.username} 的本地音效`
                : `下载 ${user.username} 的全部音效到 Hitsound 文件夹`
              : `打包下载 ${user.username} 的全部音效 (ZIP)`
          }
          aria-label={`下载 ${user.username} 的全部音效`}
          onClick={(e) => {
            e.stopPropagation();
            void startUserSoundDownload({
              kind: 'user',
              username: user.username,
              libraries: user.libraries,
            });
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
          }}
        >
          {isDownloadingThisUser ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <Download size={12} />
          )}
        </button>
      </NodeRow>
      {open && (loaded ? tree.children.map((node) => (
        <TreeRow key={node.path} node={node} depth={1} scope={{ kind: 'user', id: user.id }} />
      )) : loadError ? (
        <button className="py-1 pl-9 text-[11px] text-[#FF66AB] transition-colors cursor-pointer hover:text-[#ff8fc2] hover:underline active:opacity-75" title={loadError} onClick={() => {
          setLoadError(null);
          void loadFiles().catch((error: unknown) => setLoadError(error instanceof Error ? error.message : String(error)));
        }}>加载失败，点击重试</button>
      ) : <div className="py-1 pl-9 text-[11px] text-zinc-500">正在加载音效…</div>)}
    </div>
  );
}

/** osu!音效库徽章：不绑定任何用户、无 hover 卡片。 */
function OfficialLibraryAvatar({ size = 'h-5 w-5' }: { size?: string }) {
  return (
    <Avatar className={`${size} shrink-0`}>
      <AvatarImage src="/official-library-badge.svg" alt={STABLE_LIBRARY_NAME} />
      <AvatarFallback className="bg-[#FF66AB] text-[8px] font-bold text-[var(--hsb-on-accent,#2a0f1f)]">osu!</AvatarFallback>
    </Avatar>
  );
}

/** 站内音效库徽章：不绑定任何用户、无 hover 卡片。 */
function SiteLibraryAvatar({ size = 'h-5 w-5' }: { size?: string }) {
  return (
    <Avatar className={`${size} shrink-0`}>
      <AvatarImage src="/site-library-badge.svg" alt={SITE_LIBRARY_NAME} />
      <AvatarFallback className="bg-[#34242f] text-[8px] font-bold text-[#ffadd3]">站</AvatarFallback>
    </Avatar>
  );
}

/** osu!stable 官方默认音效（emersion/osu-skin-default）——静态树，随站点打包。 */
function StableOfficialSection() {
  const [open, setOpen] = useState(false); // 默认收起
  const downloadState = useUserSoundDownload();
  const isDownloadingOfficial =
    downloadState.activeKey === 'official' &&
    (downloadState.phase === 'preparing' ||
      downloadState.phase === 'downloading' ||
      downloadState.phase === 'packaging');
  return (
    <div className="home-tree-group">
      <NodeRow depth={0} open={open} onToggle={() => setOpen(!open)} variant="official">
        <OfficialLibraryAvatar />
        <span className="truncate flex-1 font-medium">{OFFICIAL_STABLE_TREE.name}</span>
        <span
          className="shrink-0 inline-flex items-center text-emerald-400/85"
          title="客户端内置音效（本地直出，离线可用）"
          aria-label="客户端内置音效"
        >
          <Check size={12} strokeWidth={2.5} />
        </span>
        <button
          type="button"
          className={`shrink-0 flex h-5 w-5 items-center justify-center rounded text-zinc-400 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-[#FF66AB]/15 hover:text-[#FF66AB] active:scale-90 ${
            isDownloadingOfficial
              ? 'opacity-100 text-[#FF66AB]'
              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100'
          }`}
          title={
            isNativeUserSoundDownloadAvailable()
              ? `下载${STABLE_LIBRARY_NAME}的全部音效到 Hitsound 文件夹`
              : `打包下载${STABLE_LIBRARY_NAME}的全部音效 (ZIP)`
          }
          aria-label={`下载${STABLE_LIBRARY_NAME}的全部音效`}
          onClick={(e) => {
            e.stopPropagation();
            void startUserSoundDownload({
              kind: 'official',
              username: STABLE_LIBRARY_NAME,
            });
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
          }}
        >
          {isDownloadingOfficial ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <Download size={12} />
          )}
        </button>
      </NodeRow>
      {open &&
        OFFICIAL_STABLE_TREE.children.map((node) => (
          <TreeRow key={node.path} node={node} depth={1} />
        ))}
    </div>
  );
}

/** 站内音效库（包含真实鼓组与乐器采样等内置合集），客户端默认提前加载目录清单。 */
function BuiltinDrumsSection() {
  const [open, setOpen] = useState(false);
  const { tree, error, reload } = useBuiltinDrums(true);
  const downloadState = useUserSoundDownload();
  const isDownloadingSite =
    downloadState.activeKey === 'site' &&
    (downloadState.phase === 'preparing' ||
      downloadState.phase === 'downloading' ||
      downloadState.phase === 'packaging');
  return (
    <div className="home-tree-group">
      <NodeRow depth={0} open={open} onToggle={() => setOpen(!open)} variant="official">
        <SiteLibraryAvatar />
        <span className="truncate flex-1 font-medium">{SITE_LIBRARY_NAME}</span>
        <span
          className="shrink-0 inline-flex items-center text-emerald-400/85"
          title="客户端内置音效（本地直出，离线可用）"
          aria-label="客户端内置音效"
        >
          <Check size={12} strokeWidth={2.5} />
        </span>
        <button
          type="button"
          className={`shrink-0 flex h-5 w-5 items-center justify-center rounded text-zinc-400 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-[#FF66AB]/15 hover:text-[#FF66AB] active:scale-90 ${
            isDownloadingSite
              ? 'opacity-100 text-[#FF66AB]'
              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100'
          }`}
          title={
            isNativeUserSoundDownloadAvailable()
              ? `下载${SITE_LIBRARY_NAME}的全部音效到 Hitsound 文件夹`
              : `打包下载${SITE_LIBRARY_NAME}的全部音效 (ZIP)`
          }
          aria-label={`下载${SITE_LIBRARY_NAME}的全部音效`}
          onClick={(e) => {
            e.stopPropagation();
            void startUserSoundDownload({
              kind: 'site',
              username: SITE_LIBRARY_NAME,
            });
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
          }}
        >
          {isDownloadingSite ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
        </button>
      </NodeRow>
      {open && (tree ? (
        tree.children.map((node) => (
          <TreeRow key={node.path} node={node} depth={1} />
        ))
      ) : error ? (
        <button
          type="button"
          className="py-1 pl-9 text-[11px] text-[#FF66AB] transition-colors cursor-pointer hover:text-[#ff8fc2] hover:underline active:opacity-75"
          title={error}
          onClick={reload}
        >
          加载失败，点击重试
        </button>
      ) : (
        <div className="py-1 pl-9 text-[11px] text-zinc-500">正在加载鼓组音效…</div>
      ))}
    </div>
  );
}

/** 官方独立置顶，所有普通用户共用同一层级；库名不作为文件夹。 */
export function LibraryBrowseTree({ autoLoad = true }: { autoLoad?: boolean } = {}) {
  const currentUser = useStore((s) => s.user);
  const libraries = useStore((s) => s.communityLibraries);
  const fetchLibraries = useStore((s) => s.fetchLibraries);
  const status = useStore((s) => s.communityLibrariesStatus) ?? 'idle';
  const error = useStore((s) => s.communityLibrariesError);
  const users = useMemo(() => groupUserLibraries(libraries), [libraries]);
  useEffect(() => {
    if (!autoLoad) return;
    void fetchLibraries('').catch(() => toast.error('加载音效库失败'));
  }, [autoLoad, fetchLibraries, currentUser?.id, currentUser?.role, currentUser?.status]);
  return (
    <>
      <div className="home-tree-official">
        <StableOfficialSection />
        <BuiltinDrumsSection />
      </div>
      {(status === 'idle' || status === 'loading') && <div className="home-library-status" role="status"><Loader2 size={13} className="animate-spin" aria-hidden="true" />社区音效库加载中…</div>}
      {status === 'error' && <div className="home-library-status home-library-status-error" role="status">
        <p>{error || '社区音效库暂时无法加载'}</p>
        <button type="button" onClick={() => void fetchLibraries('', { force: true })}>重试社区音效库</button>
      </div>}
      {users.map((user) => <UserCategorySection key={user.id} user={user} />)}
    </>
  );
}

// ── search results ───────────────────────────────────────────────────────────

function isRowActivation(e: React.KeyboardEvent<HTMLElement>) {
  return e.target === e.currentTarget && !e.defaultPrevented && !e.repeat && !e.nativeEvent?.isComposing
    && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'Enter' || e.key === ' ');
}

let searchNavigationSerial = 0;
function FileHitRow({ hit, onNavigate }: { hit: SearchFileHit; onNavigate?: () => void }) {
  const [loading, setLoading] = useState(false);
  const pending = useRef(false);
  const alive = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const setLibraryScope = useStore((s) => s.setLibraryScope);
  const setSelectedCategory = useStore((s) => s.setSelectedCategory);
  const setSelectedSound = useStore((s) => s.setSelectedSound);
  const fetchCommunityFiles = useStore((s) => s.fetchCommunityFiles);

  const url = hit.official ? undefined : `/community/${hit.libraryId}/${hit.path.split('/').map(encodeURIComponent).join('/')}`;

  const select = async () => {
    const request = ++searchNavigationSerial, session = apiSessionVersion(), view = useStore.getState().view;
    if (hit.official) {
      setLibraryScope('official');
      setSelectedCategory(hit.category);
      const stable = hit.path.startsWith(STABLE_INDEX_PREFIX)
        ? OFFICIAL_STABLE_SOUNDS.find((s) => s.path === hit.path.slice(STABLE_INDEX_PREFIX.length))
        : undefined;
      setSelectedSound(stable ?? {
        name: hit.filename, path: hit.path, category: hit.category,
        format: hit.format, size: hit.size, duration: null,
        sha256: hit.sha256, source: hit.source,
      });
      onNavigate?.();
    } else {
      const scope: LibraryScope = { kind: 'community', id: hit.libraryId };
      setLibraryScope(scope);
      try {
        const files = await fetchCommunityFiles(hit.libraryId);
        if (!alive.current || session !== apiSessionVersion() || request !== searchNavigationSerial || useStore.getState().view !== view || useStore.getState().libraryScope !== scope) return;
        setSelectedCategory(hit.category);
        setSelectedSound(
          files.find((f) => f.path === hit.path) ?? {
            name: hit.filename, path: hit.path, category: hit.category,
            format: hit.format, size: hit.size, duration: null,
            baseUrl: `/community/${hit.libraryId}`,
            sha256: hit.sha256, source: hit.source,
          },
        );
        onNavigate?.();
      } catch {
        toast.error('打开音效库失败');
      }
    }
  };

  return (
    <div
      className="group flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-zinc-300 transition-colors hover:bg-[#28243c] hover:text-white active:bg-[#312d4c] focus-visible:outline-2 focus-visible:outline-[#FF66AB] focus-visible:outline-offset-1"
      role="button"
      tabIndex={0}
      onClick={() => void select()}
      onKeyDown={(e) => {
        if (!isRowActivation(e)) return;
        e.preventDefault();
        void select();
      }}
      title={`${hit.libraryName} / ${hit.path}`}
    >
      <button
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#FF66AB]/15 text-[#FF66AB] transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-[#FF66AB] hover:text-[var(--hsb-on-accent,#2a0f1f)] active:scale-90"
        title="试听"
        onClick={(e) => {
          e.stopPropagation();
          if (pending.current) return;
          pending.current = true;
          setLoading(true);
          // Revision previews share the library audition owner.
          stopAllAuditions();
          // 跟随顶栏音量 / 静音（原先写死 0.8，2026-10-11 交互审查）；官方覆盖文件 __extra__/ 经 entryUrl 走 /sounds-extra。
          void auditionLibrarySound(hit.official ? entryUrl({ path: hit.path }) : url!, useStore.getState().volume)
            .catch(() => { if (alive.current) toast.error('试听失败'); })
            .finally(() => {
              pending.current = false;
              if (alive.current) setLoading(false);
            });
        }}
      >
        {loading ? <Loader2 size={10} className="animate-spin" /> : <Play size={10} className="ml-px" />}
      </button>
      <FileAudio size={12} className="shrink-0 text-zinc-500" />
      <div className="min-w-0 flex-1">
        <div className="truncate">{hit.filename}</div>
        <div className="truncate text-[10px] text-zinc-500">
          {hit.libraryName} · {hit.ownerName}
          {hit.category ? ` · ${hit.category}` : ''}
        </div>
        <SoundSourceAttribution source={hit.source} currentLibraryId={hit.libraryId} onNavigate={onNavigate} />
        {/* H2-4: file_tags annotation chips */}
        {hit.tags && (
          <div className="mt-0.5 flex flex-wrap gap-0.5">
            {hit.tags
              .split(',')
              .slice(0, 3)
              .map((t) => (
                <span
                  key={t}
                  className="rounded-full bg-[#28243c] px-1 py-px text-[9px] text-zinc-500"
                >
                  {t}
                </span>
              ))}
          </div>
        )}
      </div>
      <a
        href={hit.official ? entryDownloadUrl({ path: hit.path }) : communityFileDownloadUrl(hit.libraryId, hit.path)}
        download
        title="下载"
        className="shrink-0 text-zinc-600 hover:text-[#FF66AB] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        onClick={(e) => e.stopPropagation()}
      >
        <Download size={12} />
      </a>
    </div>
  );
}

/**
 * 搜索结果行可用键盘操作（2026-10-11 交互审查：原先是不可聚焦的 div，Tab / Enter 都用不了）：
 * 可 Tab 聚焦，Enter / Space 等同点击；行内按钮自己的按键不冒泡触发整行。
 */
function activateProps(activate: () => void) {
  return {
    role: 'button' as const,
    tabIndex: 0,
    onClick: activate,
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (!isRowActivation(e)) return;
      e.preventDefault();
      activate();
    },
  };
}

function LibraryHitRow({ hit, onNavigate }: { hit: SearchLibraryHit; onNavigate?: () => void }) {
  const setLibraryScope = useStore((s) => s.setLibraryScope);
  const [coverOk, setCoverOk] = useState(true);
  return (
    <div
      className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs text-zinc-300 transition-colors hover:bg-[#28243c] hover:text-white active:bg-[#312d4c] focus-visible:outline-2 focus-visible:outline-[#FF66AB] focus-visible:outline-offset-1"
      {...activateProps(() => {
        if (hit.is_system) setLibraryScope('official');
        else setLibraryScope({ kind: 'community', id: hit.id });
        onNavigate?.();
      })}
    >
      {!hit.is_system && hit.cover_image && coverOk ? (
        <img
          src={`/api/libraries/${hit.id}/cover`}
          alt=""
          className="h-6 w-6 shrink-0 rounded object-cover"
          onError={() => setCoverOk(false)}
        />
      ) : (
        <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-linear-to-br/srgb from-[#FF66AB]/40 to-[#28243c] text-[9px] font-bold text-white/80">
          {hit.name.slice(0, 1).toUpperCase()}
        </div>
      )}
      <UserAvatar username={hit.owner.username} avatar={hit.owner.avatar} size="h-4 w-4" />
      <span className="truncate flex-1">{hit.name}</span>
      <span className="shrink-0 text-[10px] tabular-nums text-zinc-500">{hit.file_count}</span>
    </div>
  );
}

function UserHitRow({ hit }: { hit: SearchUserHit }) {
  const setViewUser = useStore((s) => s.setViewUser);
  return (
    <div
      className="group flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs text-zinc-300 transition-colors hover:bg-[#28243c] hover:text-white active:bg-[#312d4c] focus-visible:outline-2 focus-visible:outline-[#FF66AB] focus-visible:outline-offset-1"
      {...activateProps(() => setViewUser(hit.osu_id))}
    >
      <UserAvatar username={hit.username} avatar={hit.avatar} />
      <div className="min-w-0 flex-1">
        <div className="truncate">{hit.username}</div>
        <div className="text-[10px] text-zinc-500">
          id {hit.osu_id}
        </div>
      </div>
      {/^https?:\/\//i.test(hit.profile_url) && (
        <a
          href={hit.profile_url}
          target="_blank"
          rel="noreferrer"
          title="osu! 主页"
          className="shrink-0 text-zinc-600 hover:text-[#FF66AB] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
          onClick={(e) => e.stopPropagation()}
        >
          <ExternalLink size={12} />
        </a>
      )}
    </div>
  );
}

function BeatmapSearchHit({ hit }: { hit: SearchBeatmapHit }) {
  const tags = [...new Set((hit.tags ?? '').split(/\s+/).filter(Boolean))];
  const source = hit.search_source === 'favorite' ? '我的收藏' : hit.search_source === 'profile' ? '玩家公开作品' : '玩家推荐';
  return <article className="beatmap-search-item" data-beatmapset-id={hit.beatmapset_id}>
    <BeatmapCard rec={hit.search_source === 'favorite' ? { ...hit, owner_username: '我的收藏' } : hit}
      variant="home" initialFavorited={hit.favorited ?? hit.search_source === 'favorite'}
      previewKey={`search:${hit.beatmapset_id}`} />
    <div className="beatmap-search-metadata" aria-label="osu! 官方谱面信息">
      <div className="beatmap-search-label">{source} · osu! 官方分类</div>
      <div className="beatmap-search-tags">
        {hit.genre && <span className="beatmap-search-genre">{hit.genre}</span>}
        {hit.language && <span>{hit.language}</span>}
        {tags.slice(0, 10).map(tag => <span key={tag} title="osu! 官方标签">{tag}</span>)}
        {tags.length > 10 && <span title={tags.join(' ')}>+{tags.length - 10}</span>}
      </div>
      {!hit.official_metadata_complete && <div className="beatmap-search-pending">官方标签待补全，仍可按标题搜索</div>}
      {hit.official_metadata_complete && !tags.length && !hit.genre && !hit.language && <div className="beatmap-search-pending">官网暂未提供标签或分类</div>}
    </div>
  </article>;
}

const OFFICIAL_STATUS_LABELS: Record<string, string> = {
  ranked: 'Ranked', approved: 'Approved', qualified: 'Qualified', loved: 'Loved',
  pending: 'Pending', wip: 'WIP', graveyard: 'Graveyard',
};

function OfficialBeatmapSearchHit({ hit }: { hit: OfficialBeatmapHit }) {
  const tags = [...new Set((hit.tags ?? '').split(/\s+/).filter(Boolean))];
  const rec = { ...hit, owner_username: 'osu! 官网' };
  // An upstream uploader is not necessarily registered on this site.
  delete rec.owner_osu_id;
  delete rec.owner_avatar;
  return <article className="beatmap-search-item official-beatmap-search-item" data-search-source="official" data-beatmapset-id={hit.beatmapset_id}>
    <BeatmapCard rec={rec} variant="home" previewKey={'official-search:' + hit.beatmapset_id} />
    <div className="beatmap-search-metadata" aria-label="osu! 官网谱面信息">
      <div className="beatmap-search-label">osu! 官网 · <span className="official-beatmap-status">{Object.hasOwn(OFFICIAL_STATUS_LABELS, hit.status) ? OFFICIAL_STATUS_LABELS[hit.status] : hit.status}</span></div>
      <div className="beatmap-search-tags">
        {hit.genre && <span className="beatmap-search-genre">{hit.genre}</span>}
        {hit.language && <span>{hit.language}</span>}
        {tags.slice(0, 10).map(tag => <span key={tag} title="osu! 官方标签">{tag}</span>)}
        {tags.length > 10 && <span title={tags.join(' ')}>+{tags.length - 10}</span>}
      </div>
      {(!hit.genre || !hit.language || !hit.official_metadata_complete) && <div className="beatmap-search-pending">官网未提供完整分类</div>}
    </div>
  </article>;
}

function ResultSection({ title, count, more = false, emptyText = '无结果', children }: { title: string; count: number; more?: boolean; emptyText?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="pt-1">
      <div className="px-1.5 pb-0.5 text-xs font-medium text-zinc-400">
        {title}（{count}{more ? '+' : ''}）
      </div>
      {count > 0 ? children : <div className="px-1.5 py-1 text-[11px] text-zinc-500">{emptyText}</div>}
    </div>
  );
}

function scrollToSearchGroup(target: HTMLElement | null) {
  const viewport = target?.closest<HTMLElement>('[data-radix-scroll-area-viewport]');
  if (!target || !viewport) return;
  const navigation = viewport.querySelector<HTMLElement>('.beatmap-search-group-nav');
  const top = viewport.scrollTop + target.getBoundingClientRect().top - viewport.getBoundingClientRect().top
    - (navigation?.offsetHeight ?? 0) - 8;
  viewport.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
}

// ── main panel ───────────────────────────────────────────────────────────────

/** Phase H2-4 filter form state (strings; converted on submit). */
interface FilterForm {
  format: string;
  minSizeKb: string;
  maxSizeKb: string;
  minDur: string;
  maxDur: string;
  tag: string;
  sort: string;
  minRating: string;
  libSort: string;
}

const EMPTY_FILTERS: FilterForm = {
  format: '',
  minSizeKb: '',
  maxSizeKb: '',
  minDur: '',
  maxDur: '',
  tag: '',
  sort: '',
  minRating: '',
  libSort: '',
};

function toApiFilters(f: FilterForm): SearchFilters {
  const out: SearchFilters = {};
  if (f.format) out.format = f.format;
  const kb = (v: string) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 1024) : undefined;
  };
  const minS = kb(f.minSizeKb);
  const maxS = kb(f.maxSizeKb);
  if (minS !== undefined) out.minSize = minS;
  if (maxS !== undefined) out.maxSize = maxS;
  const seconds = (v: string) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  const minD = seconds(f.minDur);
  const maxD = seconds(f.maxDur);
  if (minD !== undefined) out.minDur = minD;
  if (maxD !== undefined) out.maxDur = maxD;
  if (f.tag.trim()) out.tag = f.tag.trim();
  if (f.sort) out.sort = f.sort;
  if (f.minRating) out.minRating = Number(f.minRating);
  if (f.libSort) out.libSort = f.libSort;
  return out;
}

const selCls =
  'h-6 w-full rounded border border-[#28243c] bg-[#12111f] px-1 text-[10px] text-zinc-300 focus:outline-hidden focus:ring-1 focus:ring-[#FF66AB]/50';
const numCls =
  'h-6 w-full rounded border border-[#28243c] bg-[#12111f] px-1 text-[10px] text-zinc-300 placeholder:text-zinc-700 focus:outline-hidden focus:ring-1 focus:ring-[#FF66AB]/50';

interface CategoryTreeProps {
  width?: number;
  embedded?: boolean;
  loadLibraries?: boolean;
  searchTarget?: HTMLElement | null;
  resultsTarget?: HTMLElement | null;
  /** 地址栏恢复的全站搜索词（初始值 / 前进后退）。 */
  initialQuery?: string;
  onQueryChange?: (query: string) => void;
  /** 地址栏恢复的搜索筛选条件。 */
  initialFilters?: FilterForm;
  onFiltersChange?: (filters: FilterForm) => void;
  onSearchActiveChange?: (active: boolean) => void;
}

export default function CategoryTree({ width, embedded = false, loadLibraries = true, searchTarget, resultsTarget, initialQuery, onQueryChange, initialFilters, onFiltersChange, onSearchActiveChange }: CategoryTreeProps) {
  const [q, setQ] = useState(initialQuery ?? '');
  const [results, setResults] = useState<SearchResults | null>(null);
  const [searching, setSearching] = useState(false);
  const [moreFiles, setMoreFiles] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [filt, setFilt] = useState<FilterForm>(() => initialFilters ?? EMPTY_FILTERS);
  const [showFilters, setShowFilters] = useState(false);
  const [loadingMoreBeatmaps, setLoadingMoreBeatmaps] = useState(false);
  const searchAccount = useStore(s => s.user?.id ?? null);
  const officialSearch = useOfficialBeatmapSearch(q, searchAccount);
  const localResultsRef = useRef<HTMLElement | null>(null);
  const officialResultsRef = useRef<HTMLElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 只认最后一次搜索：输入一变就中止上一次，晚回来的旧结果不覆盖新结果（2026-10-11 交互审查）。
  const latestSearch = useRef(createLatestRequest());
  const latestBeatmaps = useRef(createLatestRequest());
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    latestSearch.current.cancel();
    latestBeatmaps.current.cancel();
    stopLibraryAudition();
  }, []);

  // 全站搜索快捷键：/ 或 Ctrl/Cmd+K；输入框、弹窗和编辑器面板内不抢键。
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey) return;
      const target = event.target instanceof Element ? event.target : null;
      const typing = target?.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]');
      if (typing || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const searchKey = (event.key === '/' && !event.ctrlKey && !event.metaKey) || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k');
      if (!searchKey) return;
      const input = document.getElementById('home-global-query') as HTMLInputElement | null;
      if (!input) return;
      event.preventDefault();
      input.focus();
      input.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const scheduleSearch = (v: string, f: FilterForm) => {
    if (timer.current) clearTimeout(timer.current);
    latestSearch.current.cancel();
    latestBeatmaps.current.cancel();
    setMoreFiles(false);
    setLoadingMore(false);
    setLoadingMoreBeatmaps(false);
    setResults(null);
    if (!v.trim()) {
      setResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    timer.current = setTimeout(async () => {
      try {
        const r = await latestSearch.current.run((signal) => searchApi(v.trim(), toApiFilters(f), { signal }));
        if (!r.current) return;
        setResults(r.value);
        setMoreFiles(r.value.files.length >= 50);
        setSearching(false);
      } catch {
        toast.error('搜索失败');
        setSearching(false);
        setMoreFiles(false);
      }
    }, 250);
  };

  const filtRef = useRef(filt);
  const scheduleRef = useRef(scheduleSearch);
  const queryChangeRef = useRef(onQueryChange);
  const activeChangeRef = useRef(onSearchActiveChange);
  const filtersChangeRef = useRef(onFiltersChange);
  const queryRef = useRef(q);
  useEffect(() => {
    filtRef.current = filt;
    scheduleRef.current = scheduleSearch;
    queryChangeRef.current = onQueryChange;
    activeChangeRef.current = onSearchActiveChange;
    filtersChangeRef.current = onFiltersChange;
    queryRef.current = q;
  });

  // 搜索词和筛选是同一份地址状态，只调度一次，避免后一个 effect 用旧词取消前一个。
  const searchInitialized = useRef(false);
  const previousSearchAccount = useRef(searchAccount);
  useEffect(() => {
    const nextQuery = initialQuery ?? queryRef.current;
    const nextFilters = initialFilters ?? filtRef.current;
    const changed = nextQuery !== queryRef.current || JSON.stringify(nextFilters) !== JSON.stringify(filtRef.current)
      || previousSearchAccount.current !== searchAccount;
    if (searchInitialized.current && !changed) return;
    searchInitialized.current = true;
    previousSearchAccount.current = searchAccount;
    queryRef.current = nextQuery;
    filtRef.current = nextFilters;
    setQ(nextQuery);
    setFilt(nextFilters);
    activeChangeRef.current?.(nextQuery.trim().length > 0);
    scheduleRef.current(nextQuery, nextFilters);
  }, [initialQuery, initialFilters, searchAccount]);

  const onQuery = (v: string) => {
    queryRef.current = v;
    setQ(v);
    queryChangeRef.current?.(v);
    activeChangeRef.current?.(v.trim().length > 0);
    scheduleSearch(v, filtRef.current);
  };

  const loadMore = async () => {
    if (!results || loadingMore || !moreFiles) return;
    const term = q.trim();
    if (!term) return;
    setLoadingMore(true);
    try {
      const r = await latestSearch.current.run((signal) => searchApi(term, {
        ...toApiFilters(filtRef.current),
        offset: results.files.length,
      }, { signal, scope: 'files' }));
      if (!r.current) return;
      setResults((current) => {
        if (!current) return r.value;
        // 数据变化时 offset 可能返回重叠行；按库 + 路径去重，避免 React key 冲突。
        const files = new Map(current.files.map((file) => [`${file.libraryId}/${file.path}`, file]));
        for (const file of r.value.files) files.set(`${file.libraryId}/${file.path}`, file);
        return { ...current, files: [...files.values()] };
      });
      setMoreFiles(r.value.files.length >= 50);
    } catch {
      toast.error('加载更多失败');
    } finally {
      setLoadingMore(false);
    }
  };

  const onFilter = (patch: Partial<FilterForm>) => {
    const next = { ...filtRef.current, ...patch };
    filtRef.current = next;
    setFilt(next);
    filtersChangeRef.current?.(next);
    scheduleSearch(queryRef.current, next);
  };

  const loadMoreBeatmaps = async () => {
    const offset = results?.beatmapNextOffset ?? (results?.beatmapsError ? 0 : null);
    if (offset == null || loadingMoreBeatmaps || latestBeatmaps.current.pending || !q.trim()) return;
    setLoadingMoreBeatmaps(true);
    try {
      const r = await latestBeatmaps.current.run(signal => searchApi(q.trim(), { beatmapOffset: offset }, { signal, scope: 'beatmaps' }));
      if (!r.current) return;
      setResults(current => {
        if (!current) return current;
        const maps = new Map((current.beatmaps ?? []).map(map => [map.beatmapset_id, map]));
        for (const map of r.value.beatmaps ?? []) maps.set(map.beatmapset_id, map);
        return { ...current, beatmaps: [...maps.values()], beatmapNextOffset: r.value.beatmapNextOffset ?? null, beatmapsError: undefined };
      });
      setLoadingMoreBeatmaps(false);
    } catch {
      setResults(current => current ? { ...current, beatmapsError: '谱面搜索暂时不可用，请稍后重试' } : current);
      setLoadingMoreBeatmaps(false);
    }
  };

  const activeFilterCount = Object.values(filt).filter((v) => v !== '').length;
  const active = q.trim().length > 0;
  const beatmapSearchNotice = results?.beatmapsError ? <div className="beatmap-search-error" role="status">
    <p>{results.beatmapsError}</p>
    <button type="button" className="beatmap-search-more beatmap-search-retry" disabled={loadingMoreBeatmaps}
      onClick={() => void loadMoreBeatmaps()}>{loadingMoreBeatmaps ? '重试中…' : '重试谱面搜索'}</button>
  </div> : null;

  const searchControl = (
      <div className="home-global-search-control px-2 pt-2 pb-1.5" data-tour="search-input">
        {searchTarget && <label htmlFor="home-global-query" className="home-search-label">全站搜索</label>}
        <div className="relative">
          <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-zinc-500" />
          <input
            id={searchTarget ? "home-global-query" : undefined}
            value={q}
            onKeyDown={event => event.stopPropagation()}
            onChange={(e) => onQuery(e.target.value)}
            placeholder={searchTarget ? "音效、谱面、曲风或官方标签" : "搜索音效 / 谱面 / 曲风 / 玩家…"}
            aria-label="搜索音效、谱面官方标签或曲风、玩家名或 ID"
            aria-keyshortcuts="/ Control+K Meta+K"
            className="h-7 w-full rounded-md border border-[#28243c] bg-[#0e0d18] pl-7 pr-6 text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:outline-hidden focus:ring-1 focus:ring-[#FF66AB]/50"
          />
          {searchTarget && !q && <kbd className="home-search-shortcut" aria-hidden="true">Ctrl K</kbd>}
          {q && (
            <button
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white"
              onClick={() => onQuery('')}
              aria-label="清除搜索"
            >
              <X size={12} />
            </button>
          )}
        </div>

      </div>
  );
  const filterControls = (
    <div className="home-search-filters" onKeyDown={event => event.stopPropagation()}>
        {/* H2-4: collapsible filters (only while searching) */}
        {active && (
          <div className="mt-1">
            <button
              onClick={() => setShowFilters((s) => !s)}
              aria-expanded={showFilters}
              className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition-colors cursor-pointer ${
                showFilters ? 'bg-[#FF66AB]/12 text-[#FF66AB]' : 'text-zinc-500 hover:text-[#FF66AB]'
              }`}
            >
              <SlidersHorizontal size={10} />
              音效筛选
              {activeFilterCount > 0 && (
                <span className="rounded-full bg-[#FF66AB]/20 px-1 tabular-nums text-[#FF66AB]">
                  {activeFilterCount}
                </span>
              )}
              {showFilters ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
            </button>
            {showFilters && (
              <div className="mt-1 space-y-1.5 rounded-md border border-[#28243c] bg-[#0e0d18] p-2">
                <div className="flex items-center gap-1.5">
                  <span className="w-9 shrink-0 text-[10px] text-zinc-500">格式</span>
                  <AppSelect
                    value={filt.format}
                    onChange={(e) => onFilter({ format: e.target.value })}
                    className={selCls}
                  >
                    <option value="">不限</option>
                    <option value="wav">wav</option>
                    <option value="ogg">ogg</option>
                    <option value="mp3">mp3</option>
                  </AppSelect>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="w-9 shrink-0 text-[10px] text-zinc-500">大小KB</span>
                  <input
                    type="number"
                    min={0}
                    placeholder="最小"
                    value={filt.minSizeKb}
                    onChange={(e) => onFilter({ minSizeKb: e.target.value })}
                    className={numCls}
                  />
                  <input
                    type="number"
                    min={0}
                    placeholder="最大"
                    value={filt.maxSizeKb}
                    onChange={(e) => onFilter({ maxSizeKb: e.target.value })}
                    className={numCls}
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="w-9 shrink-0 text-[10px] text-zinc-500">时长秒</span>
                  <input
                    type="number"
                    min={0}
                    step="0.1"
                    placeholder="最短"
                    aria-label="最短时长（秒）"
                    value={filt.minDur}
                    onChange={(e) => onFilter({ minDur: e.target.value })}
                    className={numCls}
                  />
                  <input
                    type="number"
                    min={0}
                    step="0.1"
                    placeholder="最长"
                    aria-label="最长时长（秒）"
                    value={filt.maxDur}
                    onChange={(e) => onFilter({ maxDur: e.target.value })}
                    className={numCls}
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="w-9 shrink-0 text-[10px] text-zinc-500">库标签</span>
                  <input
                    type="text"
                    placeholder="如 hitsound"
                    aria-label="库标签筛选"
                    value={filt.tag}
                    onChange={(e) => onFilter({ tag: e.target.value })}
                    className={numCls}
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="w-9 shrink-0 text-[10px] text-zinc-500">排序</span>
                  <AppSelect
                    value={filt.sort}
                    onChange={(e) => onFilter({ sort: e.target.value })}
                    className={selCls}
                  >
                    <option value="">相关（官方优先）</option>
                    <option value="downloads">下载最多</option>
                    <option value="plays">播放最多</option>
                    <option value="size">大小</option>
                    <option value="duration">时长最长</option>
                  </AppSelect>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="w-9 shrink-0 text-[10px] text-zinc-500">库评分</span>
                  <AppSelect
                    value={filt.minRating}
                    onChange={(e) => onFilter({ minRating: e.target.value })}
                    className={selCls}
                  >
                    <option value="">不限</option>
                    <option value="3">≥ 3 ★</option>
                    <option value="4">≥ 4 ★</option>
                    <option value="4.5">≥ 4.5 ★</option>
                  </AppSelect>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="w-9 shrink-0 text-[10px] text-zinc-500">库排序</span>
                  <AppSelect
                    value={filt.libSort}
                    onChange={(e) => onFilter({ libSort: e.target.value })}
                    className={selCls}
                  >
                    <option value="">相关（官方优先）</option>
                    <option value="rating">评分最高</option>
                    <option value="downloads">下载最多</option>
                    <option value="newest">最新发布</option>
                  </AppSelect>
                </div>
                {activeFilterCount > 0 && (
                  <button
                    onClick={() => {
                      onFilter(EMPTY_FILTERS);
                    }}
                    className="rounded px-1.5 py-0.5 text-[10px] text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-[#FF66AB]/10 hover:text-[#FF66AB] active:scale-95"
                  >
                    清空筛选
                  </button>
                )}
              </div>
            )}
          </div>
        )}

    </div>
  );
  const officialResults = <section ref={officialResultsRef} className="official-beatmap-search-section" aria-label="osu! 官网谱面" aria-busy={officialSearch.loading}>
    <div className="official-beatmap-search-heading">osu! 官网谱面（{officialSearch.beatmaps.length}{officialSearch.nextCursor !== null ? '+' : ''}）</div>
    {officialSearch.beatmaps.length > 0 && <div className="beatmap-search-grid">
      {officialSearch.beatmaps.map(hit => <OfficialBeatmapSearchHit key={hit.beatmapset_id} hit={hit} />)}
    </div>}
    {officialSearch.loading && <div className="official-beatmap-search-notice" role="status"><Loader2 size={12} className="animate-spin" />正在搜索 osu! 官网…</div>}
    {officialSearch.error && <div className="beatmap-search-error" role="status">
      <p>{officialSearch.error}</p>
      <button type="button" className="beatmap-search-more official-beatmap-search-retry" disabled={officialSearch.loading}
        onClick={() => void officialSearch.loadMore()}>重试官网谱面搜索</button>
    </div>}
    {!officialSearch.loading && !officialSearch.error && officialSearch.loaded && officialSearch.beatmaps.length === 0 &&
      <p className="official-beatmap-search-notice">{officialSearch.nextCursor === null ? '官网暂无匹配谱面，试试曲名、歌手或其他官方标签。' : '当前页暂无匹配谱面，可继续加载官网结果。'}</p>}
    {officialSearch.nextCursor !== null && !officialSearch.error && <button type="button" className="beatmap-search-more official-beatmap-search-more"
      disabled={officialSearch.loading} onClick={() => void officialSearch.loadMore()}>
      {officialSearch.loading ? '加载官网谱面中…' : '加载更多官网谱面（已显示 ' + officialSearch.beatmaps.length + '）'}
    </button>}
  </section>;
  const browserContent = (
      <ScrollArea className="home-tree-scroll flex-1 min-h-0">
        <div className="home-tree-content px-2 pb-4 space-y-0.5">
          {active ? <>
            <nav className="beatmap-search-group-nav" aria-label="搜索结果分组">
              <button type="button" onClick={() => scrollToSearchGroup(localResultsRef.current)}>站内结果</button>
              <button type="button" onClick={() => scrollToSearchGroup(officialResultsRef.current)}>osu! 官网谱面</button>
            </nav>
            <section ref={localResultsRef} className="local-search-results-section" aria-label="站内搜索结果">
            {searching && !results ? (
              <div className="flex items-center gap-2 px-1.5 py-2 text-[11px] text-zinc-500">
                <Loader2 size={12} className="animate-spin" /> 搜索中…
              </div>
            ) : results ? (
              <>
                <ResultSection title="谱面" count={results.beatmaps?.length ?? 0} more={results.beatmapNextOffset != null}
                  emptyText={beatmapSearchNotice ?? '暂无匹配谱面，试试标题、官方标签或其他曲风。'}>
                  <div className="beatmap-search-grid">{(results.beatmaps ?? []).map(hit => <BeatmapSearchHit key={hit.beatmapset_id} hit={hit} />)}</div>
                  {beatmapSearchNotice}
                  {results.beatmapNextOffset != null && !results.beatmapsError && <button type="button" className="beatmap-search-more"
                    disabled={loadingMoreBeatmaps} onClick={() => void loadMoreBeatmaps()}>
                    {loadingMoreBeatmaps ? '加载谱面中…' : `加载更多谱面（已显示 ${results.beatmaps?.length ?? 0}）`}
                  </button>}
                </ResultSection>
                <ResultSection title="音效" count={results.files.length} more={moreFiles}>
                  {results.files.map((f) => (
                    <FileHitRow key={`${f.libraryId}/${f.path}`} hit={f} onNavigate={resultsTarget ? () => onQuery('') : undefined} />
                  ))}
                  {(moreFiles || loadingMore) && (
                    <button
                      type="button"
                      className="mt-1 w-full rounded-md border border-[#28243c] py-2 text-[10px] text-zinc-400 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:border-[#FF66AB]/40 hover:bg-[#FF66AB]/8 hover:text-[#FF66AB] active:scale-[0.99] disabled:opacity-50"
                      disabled={loadingMore}
                      onClick={() => void loadMore()}
                    >
                      {loadingMore ? '加载中…' : `加载更多（已显示 ${results.files.length}）`}
                    </button>
                  )}
                </ResultSection>
                <ResultSection title="音效库" count={results.libraries.length}>
                  {results.libraries.map((l) => (
                    <LibraryHitRow key={l.id} hit={l} onNavigate={resultsTarget ? () => onQuery('') : undefined} />
                  ))}
                </ResultSection>
                <ResultSection title="用户" count={results.users.length}>
                  {results.users.map((u) => (
                    <UserHitRow key={u.osu_id} hit={u} />
                  ))}
                </ResultSection>
              </>
            ) : <p className="official-beatmap-search-notice" role="status">站内搜索暂时不可用，可继续查看官网结果或更换关键词重试。</p>}
            </section>
            {officialResults}
          </> : (
            <>
              <LibraryBrowseTree autoLoad={loadLibraries} />
            </>
          )}
        </div>
      </ScrollArea>
  );

  return (
    <aside
      data-tour="category-tree"
      className={embedded ? 'home-browser-panel home-tree-panel flex min-h-0 min-w-0 flex-col' : 'shrink-0 border-r border-[#28243c] bg-[#12111f] flex flex-col min-h-0'}
      style={width ? { width } : undefined}
      aria-label="音效库目录"
    >
      {searchTarget ? createPortal(searchControl, searchTarget) : searchControl}
      {active && resultsTarget ? <>
        <ScrollArea className="home-tree-scroll flex-1 min-h-0">
          <div className="home-tree-content px-2 pb-4 space-y-0.5"><LibraryBrowseTree autoLoad={loadLibraries} /></div>
        </ScrollArea>
        {createPortal(<section className="home-global-results home-browser-panel" aria-label="全站搜索结果">
          <div className="home-results-heading"><h2>全站搜索</h2><button onClick={() => onQuery('')}>返回目录浏览</button></div>
          {filterControls}
          {browserContent}
        </section>, resultsTarget)}
      </> : <>{filterControls}{browserContent}</>}
    </aside>
  );
}
