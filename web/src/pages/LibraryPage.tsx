import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { OFFICIAL_STABLE_SOUNDS } from '@/lib/officialStable';
import { DRUM_LIBRARY_ROOT, useBuiltinDrums } from '@/lib/builtinDrums';
import { firstSoundCategory, groupUserLibraries, userLibraryFiles } from '@/lib/sounds/userLibraryTree';
import { useStore } from '@/store';
import { useActivePageRefresh } from '@/lib/siteEvents';
import TopBar from '@/components/TopBar';
import CategoryTree from '@/components/CategoryTree';
import SoundList from '@/components/SoundList';
import { BeatmapCard } from '@/components/BeatmapCard';
import { SidebarHandle } from '@/components/ResizableSidebar';
import { useSidebarWidth } from '@/lib/useSidebarWidth';
import { useLibraryUrlState } from '@/lib/useLibraryUrlState';
import { ArrowRight, ArrowUpRight, Download, FolderOpen, ChevronDown, Loader2, Monitor, Music2, Scale, X } from 'lucide-react';
import { usePageReady } from '@/lib/pageTransition';
import './LibraryPage.css';

const DESKTOP_BANNER_DISMISSED_KEY = 'hsb.homeDesktopBannerDismissed.v1';

function isDesktopBannerDismissed(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(DESKTOP_BANNER_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export default function LibraryPage() {
  const officialSounds = OFFICIAL_STABLE_SOUNDS;
  const libraryScope = useStore((s) => s.libraryScope);
  const communityLibraries = useStore((s) => s.communityLibraries);
  const communityLibrariesStatus = useStore((s) => s.communityLibrariesStatus) ?? 'idle';
  const communityFiles = useStore((s) => s.communityFiles);
  const fetchCommunityFiles = useStore((s) => s.fetchCommunityFiles);
  const silentRefreshCommunityFiles = useStore((s) => s.silentRefreshCommunityFiles);
  const fetchLibraries = useStore((s) => s.fetchLibraries);
  const selectedCategory = useStore((s) => s.selectedCategory);
  const setSelectedCategory = useStore((s) => s.setSelectedCategory);
  const user = useStore((s) => s.user);
  const recommendations = useStore((s) => s.recommendations);
  const recommendationsStatus = useStore((s) => s.recommendationsStatus) ?? 'idle';
  const recommendationsError = useStore((s) => s.recommendationsError);
  const fetchRecommendations = useStore((s) => s.fetchRecommendations);
  const view = useStore((s) => s.view);
  const isActive = view === 'library';
  const setView = useStore((s) => s.setView);
  const directoryDialog = useRef<HTMLDialogElement>(null);
  const [searchTarget, setSearchTarget] = useState<HTMLDivElement | null>(null);
  const [resultsTarget, setResultsTarget] = useState<HTMLDivElement | null>(null);
  const searchIdentity = JSON.stringify([user?.id, user?.role, user?.status]);
  const [searchState, setSearchState] = useState({ identity: searchIdentity, active: false });
  const searchActive = searchState.identity === searchIdentity && searchState.active;
  const [scopeError, setScopeError] = useState<{ identity: string; key: string; msg: string } | null>(null);
  const [revealState, setRevealState] = useState({ identity: searchIdentity, revealed: false });
  const [desktopBannerDismissed, setDesktopBannerDismissed] = useState(isDesktopBannerDismissed);
  const sidebar = useSidebarWidth({
    storageKey: 'osu-sound-lib.sidebarWidth.library', defaultWidth: 248, min: 210, max: 380,
  });

  const communityId = libraryScope !== 'official' && libraryScope.kind === 'community' ? libraryScope.id : null;
  const userId = libraryScope !== 'official' && libraryScope.kind === 'user' ? libraryScope.id : null;
  const isBuiltinDrums = libraryScope === 'official' && Boolean(selectedCategory?.startsWith(DRUM_LIBRARY_ROOT));
  const builtinDrums = useBuiltinDrums(isBuiltinDrums);
  const scopeKey = libraryScope === 'official' ? 'official' : `${libraryScope.kind}:${libraryScope.id}`;
  const userGroup = useMemo(
    () => userId === null ? undefined : groupUserLibraries(communityLibraries).find((entry) => entry.id === userId),
    [communityLibraries, userId],
  );
  const libraryIds = useMemo(
    () => communityId !== null ? [communityId] : (userGroup?.libraries.map((library) => library.id) ?? []),
    [communityId, userGroup],
  );

  // 只取选中用户／库的清单；初始首页不预取普通库音效。
  useEffect(() => {
    if (libraryIds.length === 0) return;
    let current = true;
    // 所选目录也须有可见终态；不让全局遮罩的12秒兜底之后仍无限等待文件清单。
    const timeout = setTimeout(() => {
      if (current) setScopeError({ identity: searchIdentity, key: scopeKey, msg: '音效加载超时，请重新选择目录或刷新页面重试' });
    }, 15_000);
    Promise.all(libraryIds.map((id) => fetchCommunityFiles(id)))
      .then(() => {
        clearTimeout(timeout);
        if (current) setScopeError((error) => error?.identity === searchIdentity && error.key === scopeKey ? null : error);
      })
      .catch((error: unknown) => {
        clearTimeout(timeout);
        if (current) setScopeError({ identity: searchIdentity, key: scopeKey, msg: error instanceof Error ? error.message : String(error) });
      });
    return () => { current = false; clearTimeout(timeout); };
  }, [libraryIds, scopeKey, fetchCommunityFiles, searchIdentity]);
  useEffect(() => {
    void fetchLibraries('');
  }, [fetchLibraries, user?.id, user?.role, user?.status]);
  useEffect(() => {
    void fetchRecommendations();
  }, [fetchRecommendations, user?.id, user?.role, user?.status]);

  useActivePageRefresh({
    active: isActive,
    scopes: ['libraries', 'library_files', 'official_sounds'],
    onRefresh: async () => {
      await fetchLibraries('', { force: true, silent: true });
      if (libraryIds.length > 0) {
        await Promise.all(libraryIds.map((id) => silentRefreshCommunityFiles(id)));
      }
    },
  });
  useActivePageRefresh({
    active: isActive,
    scopes: ['recommendations'],
    onRefresh: () => fetchRecommendations(undefined, { silent: true }),
  });

  const sounds = useMemo(() => {
    if (libraryScope === 'official') {
      return isBuiltinDrums ? (builtinDrums.loaded ? builtinDrums.sounds : null) : officialSounds;
    }
    if (communityId !== null) return communityFiles[communityId] ?? null;
    if (!userGroup) return [];
    if (userGroup.libraries.some((library) => communityFiles[library.id] === undefined)) return null;
    return userLibraryFiles(userGroup, communityFiles);
  }, [libraryScope, isBuiltinDrums, builtinDrums.loaded, builtinDrums.sounds, communityId, communityFiles, userGroup, officialSounds]);
  // 从个人页 / 他人主页 / 通知 / 搜索结果「打开音效库」进来时只带库 id、不带目录：
  // 文件到了就默认选中第一个目录，右侧直接列出音效（2026-10-11 交互审查）。
  useEffect(() => {
    if (communityId === null || selectedCategory !== null || !sounds) return;
    const first = firstSoundCategory(sounds);
    if (first !== null) setSelectedCategory(first);
  }, [communityId, selectedCategory, sounds, setSelectedCategory]);
  const scopeErrorMsg = isBuiltinDrums
    ? builtinDrums.error
    : (sounds === null && scopeError?.identity === searchIdentity && scopeError.key === scopeKey ? scopeError.msg : null);
  const metadataReady = (communityLibrariesStatus === 'ready' || communityLibrariesStatus === 'error') &&
    (recommendationsStatus === 'ready' || recommendationsStatus === 'error');
  const initialContentReady = metadataReady && (sounds !== null || scopeErrorMsg !== null);
  // 同身份首次一起展示；之后的后台刷新沿用可见页面，不闪回整页加载。
  const homeVisible = (revealState.identity === searchIdentity && revealState.revealed) || initialContentReady;
  if (revealState.identity !== searchIdentity || (initialContentReady && !revealState.revealed)) {
    setRevealState({ identity: searchIdentity, revealed: initialContentReady });
  }
  usePageReady(homeVisible);
  // 放在既有数据 effects 之后：URL 同步的 effect 不改变“第 0 个 effect 负责拉文件”的既有顺序。
  const { globalQuery, setGlobalQuery, searchFilters, setSearchFilters } = useLibraryUrlState();
  useEffect(() => { if (selectedCategory !== null) directoryDialog.current?.close(); }, [selectedCategory, scopeKey]);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const media = window.matchMedia('(min-width: 760px)');
    const closeOnDesktop = () => { if (media.matches) directoryDialog.current?.close(); };
    media.addEventListener('change', closeOnDesktop);
    return () => media.removeEventListener('change', closeOnDesktop);
  }, []);

  return (
    <div className="home-page flex h-dvh w-screen flex-col overflow-hidden text-white">
      <TopBar />
      <main className="home-content osu-scroll min-h-0 flex-1 overflow-y-auto" aria-busy={!homeVisible}>
        {!homeVisible && <div className="home-page-loading" role="status" data-testid="home-initial-loading">
          <Loader2 size={22} className="animate-spin" aria-hidden="true" />
          <p>正在加载音效目录和推荐谱面…</p>
        </div>}
        <div className="home-sections mx-auto w-full" hidden={!homeVisible} inert={!homeVisible ? true : undefined} aria-hidden={!homeVisible}>
          {!desktopBannerDismissed && (
            <aside className="home-desktop-banner" aria-label="Windows 桌面客户端下载">
              <div className="home-desktop-banner-info">
                <span className="home-desktop-banner-icon" aria-hidden="true">
                  <Monitor size={17} />
                </span>
                <div className="home-desktop-banner-text">
                  <strong>
                    HitsoundBox Windows 桌面客户端现已发布
                  </strong>
                  <span>本地 Songs 秒级索引、直接保存写回谱面目录、支持自动检查更新</span>
                </div>
              </div>
              <div className="home-desktop-banner-actions">
                <a
                  href="/api/desktop/download"
                  download
                  className="home-desktop-banner-dl"
                >
                  <Download size={14} />
                  <span>立即下载</span>
                </a>
                <button
                  type="button"
                  className="home-desktop-banner-more"
                  onClick={() => setView('download')}
                >
                  查看介绍
                </button>
                <button
                  type="button"
                  className="home-desktop-banner-close"
                  aria-label="关闭客户端推广横幅"
                  onClick={() => {
                    setDesktopBannerDismissed(true);
                    try {
                      window.localStorage.setItem(DESKTOP_BANNER_DISMISSED_KEY, '1');
                    } catch {
                      /* ignore */
                    }
                  }}
                >
                  <X size={15} />
                </button>
              </div>
            </aside>
          )}
          <div className="home-global-search" ref={setSearchTarget} />
          <section className="home-section home-library-section" data-home-section="library" data-tour="home-library" aria-labelledby="home-library-title">
            <header className="home-section-heading home-library-heading">
              <div className="home-library-intro">
                <span className="hsb-card-eyebrow home-section-eyebrow">SOUND LIBRARY</span>
                <h1 id="home-library-title">音效库</h1>
              </div>
            </header>
            <button className="home-directory-trigger" data-tour="home-directory-trigger" onClick={() => directoryDialog.current?.showModal()} aria-haspopup="dialog"><FolderOpen size={18} /><span>{selectedCategory?.split('/').at(-1) || '选择音效目录'}</span><ChevronDown size={17} /></button>
            <div className={`home-library-split${searchActive ? ' home-search-active' : ''}`} style={{ '--home-tree-width': `${sidebar.width}px` } as CSSProperties}>
              <dialog
                ref={directoryDialog}
                className="home-directory-dialog"
                aria-label="声音目录"
                onClick={(e) => {
                  if (e.target === e.currentTarget) directoryDialog.current?.close();
                }}
              >
                <div className="home-directory-handle" aria-hidden="true" />
                <button className="home-directory-close" onClick={() => directoryDialog.current?.close()} aria-label="关闭声音目录"><X size={20} /></button>
              <CategoryTree key={searchIdentity} embedded loadLibraries={false} searchTarget={searchTarget} resultsTarget={resultsTarget} initialQuery={globalQuery} onQueryChange={setGlobalQuery} initialFilters={searchFilters} onFiltersChange={setSearchFilters} onSearchActiveChange={active => setSearchState({ identity: searchIdentity, active })} />
              </dialog>
              <div className="home-sidebar-resizer"><SidebarHandle handleProps={sidebar.handleProps} /></div>
              <div className="home-file-workspace">
                <div className="home-search-results-target" ref={setResultsTarget} hidden={!searchActive} />
                <div className="home-directory-files" hidden={searchActive}>
                  <SoundList sounds={sounds} error={scopeErrorMsg} />
                </div>
              </div>
            </div>
          </section>

          <section className="home-section home-recommendations-section" data-home-section="recommendations" data-tour="beatmap-recs" aria-labelledby="home-recommendations-title">
            <header className="home-section-heading">
              <div className="home-section-title-group">
                <span className="hsb-card-eyebrow home-section-eyebrow">CURATED BEATMAPS</span>
                <h2 id="home-recommendations-title">玩家推荐谱面</h2>
              </div>
              {user && <button className="home-manage-recommendations" onClick={() => setView('profile')}>在个人主页管理推荐<ArrowRight size={16} /></button>}
            </header>
            {(recommendationsStatus === 'idle' || recommendationsStatus === 'loading') && <div className="home-recommendations-status" role="status"><Loader2 size={16} className="animate-spin" aria-hidden="true" />推荐谱面加载中…</div>}
            {recommendationsStatus === 'error' && <div className="home-recommendations-status home-recommendations-status-error" role="status">
              <p>{recommendationsError || '推荐谱面暂时无法加载'}</p>
              <button type="button" onClick={() => void fetchRecommendations()}>重试推荐谱面</button>
            </div>}
            <div className="home-recommendations-content">
              {recommendations.length === 0 ? recommendationsStatus === 'ready' ? (
                <div className="home-recommendations-empty">
                  <Music2 size={25} />
                  <p>还没有推荐谱面</p>
                  <span>在个人主页推荐你喜欢的谱面</span>
                </div>
              ) : null : (
                <div className="home-recommendation-grid">
                  {recommendations.map((recommendation) => (
                    <BeatmapCard key={recommendation.id} rec={recommendation} variant="home" />
                  ))}
                </div>
              )}
            </div>
          </section>
          <footer className="home-footer">
            <div><strong>HitsoundBox</strong><span>每一个好声音，都值得被听见。</span></div>
            <div className="home-footer-actions">
              <button type="button" onClick={() => setView('download')}><Download size={14} />下载客户端</button>
              <button type="button" onClick={() => setView('licenses')} data-testid="footer-licenses"><Scale size={14} />版权声明</button>
              <button type="button" onClick={() => setView('changelog')}>更新日志<ArrowUpRight size={14} /></button>
            </div>
          </footer>
        </div>
      </main>
    </div>
  );
}
