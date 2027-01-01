import { Pagination } from '@/components/ui';
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Disc3,
  ExternalLink,
  FilePenLine,
  Folder,
  FolderOpen,
  User,
  HardDrive,
  ListFilter,
  Loader2,
  Music2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Wand2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useStore } from '@/store';
import { claimAudition, releaseAudition } from '@/lib/audio/auditionGate';
import { musicDucking } from '@/lib/audio/musicDucking';
import { emitDesktopHostMessage, localBeatmapSaveRevision, subscribeLocalBeatmapSaves } from '@/lib/desktopBridge';
import { requestLeave } from '@/lib/leaveGuard';
import { difficultyColor } from './beatmapColors';
import { buildLocalBeatmapWebUrl } from './beatmapWebUrl';
import {
  useDesktopStore,
  type BeatmapLibrarySource,
  type BeatmapSortKey as SortKey,
} from './desktopStore';
import {
  cancelBeatmapScan,
  detectOsuSongsFolder,
  getSavedSongsFolder,
  listenTauriEvent,
  localBeatmapMediaUrl,
  openExternalUrl,
  openLocalBeatmapInEditor,
  pickDirectoryDialog,
  queryLocalBeatmapPage,
  queryLocalBeatmapDifficultyPage,
  type LocalCatalogQuery,
  saveSettings,
  scanLocalBeatmaps,
  type BeatmapPageResponse,
  type BeatmapScanProgressEvent,
  type BeatmapSetGroup,
  type LocalBeatmapDifficulty,
} from './tauriApi';
import { catalogAppendDecision, catalogExpression, difficultyListHeight, difficultyTop, difficultyWindow } from './beatmapSetWindow';
import { BeatmapDifficultyPages, DIFFICULTY_PAGE_SIZE } from './beatmapDifficultyPages';
import { VirtualBeatmapSets } from './VirtualBeatmapSets';
import './LocalBeatmapLibraryPage.css';

const MODE_OPTIONS: Array<{ value: number; label: string }> = [
  { value: -1, label: '全部玩法' },
  { value: 0, label: 'osu!' },
  { value: 1, label: 'osu!taiko' },
  { value: 2, label: 'osu!catch' },
  { value: 3, label: 'osu!mania' },
];

const STATUS_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: '全部状态' },
  { value: 4, label: 'Ranked' },
  { value: 5, label: 'Approved' },
  { value: 6, label: 'Qualified' },
  { value: 7, label: 'Loved' },
  { value: 2, label: '待审核' },
  { value: 1, label: '未提交' },
  { value: 3, label: '未知' },
];

let latestScanRequest = 0;
const PAGE_CHUNK = 40;
const LIST_THUMB_WIDTH = 256;
const DETAIL_COVER_WIDTH = 640;

function modeName(mode: number): string {
  switch (mode) {
    case 0:
      return 'osu!';
    case 1:
      return 'osu!taiko';
    case 2:
      return 'osu!catch';
    case 3:
      return 'osu!mania';
    default:
      return '未知';
  }
}

function statusLabel(code: number): string {
  switch (code) {
    case 4:
      return 'Ranked';
    case 5:
      return 'Approved';
    case 6:
      return 'Qualified';
    case 7:
      return 'Loved';
    case 2:
      return '待审核';
    case 1:
      return '未提交';
    case 3:
      return '未知';
    default:
      return '—';
  }
}

function statusChipStyle(code: number): { label: string; bg: string; fg: string } | null {
  if (code === 4 || code === 5) return { label: statusLabel(code), bg: '#122c27', fg: '#6ee7b7' };
  if (code === 6) return { label: 'Qualified', bg: '#142d3c', fg: '#7dd3fc' };
  if (code === 7) return { label: 'Loved', bg: '#38202d', fg: '#ff66ab' };
  if (code === 2) return { label: '待审核', bg: '#332a19', fg: '#fcd34d' };
  return null;
}

function difficultyTextColor(stars: number | null): string {
  if (stars === null || !Number.isFinite(stars)) return '#a5a0c0';
  return stars >= 6.5 ? '#ffd966' : '#1b1420';
}

function formatStars(stars: number | null): string {
  return stars !== null && Number.isFinite(stars) ? `${stars.toFixed(2)} ★` : '— ★';
}

function displayTitle(row: LocalBeatmapDifficulty): string {
  return row.titleUnicode || row.title || '未命名谱面';
}

function displayArtist(row: LocalBeatmapDifficulty): string {
  return row.artistUnicode || row.artist || '未知艺术家';
}

function formatStatNumber(v: number): string {
  if (!Number.isFinite(v)) return '—';
  return Number(v.toFixed(2)).toString();
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  const rounded = Math.round(seconds);
  const m = Math.floor(rounded / 60);
  const s = rounded % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatBpm(row: LocalBeatmapDifficulty): string {
  if (!Number.isFinite(row.bpm) || row.bpm <= 0) return '—';
  const fmt = (n: number) => Number(n.toFixed(1)).toString();
  if (row.bpmMin > 0 && row.bpmMax - row.bpmMin >= 0.05) {
    return `${fmt(row.bpmMin)}–${fmt(row.bpmMax)}`;
  }
  return fmt(row.bpm);
}

function buildFilterSignature(
  songsFolder: string,
  trimmedQuery: string,
  modeFilter: number,
  statusFilter: number,
  sortBy: SortKey,
): string {
  return `${songsFolder}\0${trimmedQuery}\0${modeFilter}\0${statusFilter}\0${sortBy}`;
}

interface DifficultyContext extends LocalCatalogQuery { revision: number; snapshot: string }
interface BeatmapSetCardItemProps {
  context: DifficultyContext | null;
  refreshStale: (manual: boolean) => void;
  firstY: number;
  lastY: number;
  focusedDifficulty: number | null;
  group: BeatmapSetGroup;
  isExpanded: boolean;
  isSetSelected: boolean;
  activeDiffPath: string | null;
  isPlaying: boolean;
  libraryCovers: boolean;
  onToggleExpand: (setKey: string) => void;
  onSelectSetAndToggle: (group: BeatmapSetGroup) => void;
  onSelectDiff: (setKey: string, diff: LocalBeatmapDifficulty) => void;
  onOpenInEditor: (diff: LocalBeatmapDifficulty, group?: BeatmapSetGroup) => void;
  onToggleAudio: (audioPath: string) => void;
}

const BeatmapSetCardItem = memo(function BeatmapSetCardItem({
  firstY, lastY, focusedDifficulty, context, refreshStale,
  group,
  isExpanded,
  isSetSelected,
  activeDiffPath,
  isPlaying,
  libraryCovers,
  onToggleExpand,
  onSelectSetAndToggle,
  onSelectDiff,
  onOpenInEditor,
  onToggleAudio,
}: BeatmapSetCardItemProps) {
  const rep = group.representative;
  const coverUrl =
    libraryCovers && group.coverDiff.backgroundPath
      ? localBeatmapMediaUrl(group.coverDiff.backgroundPath, LIST_THUMB_WIDTH)
      : null;
  const chip = statusChipStyle(rep.statusCode);

  return (
    <div className="hsb-bml-set-block">
      <div className="hsb-bml-set-row">
        <button
          type="button"
          className={`hsb-bml-branch ${isExpanded ? 'is-expanded' : ''} ${
            isSetSelected ? 'is-selected' : ''
          }`}
          aria-label={isExpanded ? '收起难度' : '展开难度'}
          onClick={() => onToggleExpand(group.setKey)}
        >
          {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>

        <article
          role="button"
          tabIndex={0}
          className={`hsb-bml-set-card ${isSetSelected ? 'is-selected' : ''}`}
          onClick={() => onSelectSetAndToggle(group)}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onSelectSetAndToggle(group);
            }
          }}
        >
          <div className="hsb-bml-thumb">
            {coverUrl ? (
              <img src={coverUrl} alt="" loading="lazy" decoding="async" />
            ) : (
              <Music2 size={22} />
            )}
            {rep.audioPath && (
              <button
                type="button"
                className={`hsb-bml-play-btn ${isPlaying ? 'is-playing' : ''}`}
                title={isPlaying ? '停止试听' : '试听音频'}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleAudio(rep.audioPath);
                }}
              >
                {isPlaying ? <Pause size={12} /> : <Play size={12} />}
              </button>
            )}
          </div>

          <div className="hsb-bml-set-info">
            <div className="hsb-bml-set-top">
              <h3 className="hsb-bml-set-title" title={displayTitle(rep)}>
                {displayTitle(rep)}
              </h3>
              {chip && (
                <span
                  className="hsb-bml-status-chip"
                  style={{ background: chip.bg, color: chip.fg }}
                >
                  {chip.label}
                </span>
              )}
            </div>

            <div className="hsb-bml-set-artist" title={displayArtist(rep)}>
              {displayArtist(rep)}
            </div>

            <div className="hsb-bml-set-bottom">
              <span className="hsb-bml-set-creator">谱师 {rep.creator || '—'}</span>
              <span className="hsb-bml-set-diffs-meta">
                <span className="hsb-bml-diff-dots">
                  {group.previewStars.map((stars, index) => (
                    <span
                      key={index}
                      className="hsb-bml-diff-dot"
                      style={{ background: difficultyColor(stars) }}
                      title={`${group.previewVersions[index]}${stars !== null ? ` (${stars.toFixed(2)} ★)` : ''}`}
                    />
                  ))}
                </span>
              </span>
            </div>
          </div>
        </article>
      </div>

      {isExpanded && context && <ExpandedDifficultyRows group={group} context={context} refreshStale={refreshStale}
        firstY={firstY} lastY={lastY} focusedDifficulty={focusedDifficulty} activeDiffPath={activeDiffPath}
        onSelectDiff={onSelectDiff} onOpenInEditor={onOpenInEditor} />}
    </div>
  );
});

function ExpandedDifficultyRows({ group, context, refreshStale, firstY, lastY, focusedDifficulty, activeDiffPath, onSelectDiff, onOpenInEditor }:
  Pick<BeatmapSetCardItemProps, 'group' | 'refreshStale' | 'firstY' | 'lastY' | 'focusedDifficulty' | 'activeDiffPath' | 'onSelectDiff' | 'onOpenInEditor'> & { context: DifficultyContext }) {
  const cache = useMemo(() => new BeatmapDifficultyPages(group.difficultyCount, context.revision, offset =>
    queryLocalBeatmapDifficultyPage(group, { ...context, offset, limit: DIFFICULTY_PAGE_SIZE }), refreshStale), [group, context, refreshStale]);
  const indices = useMemo(() => difficultyWindow(group.difficultyCount, firstY, lastY, focusedDifficulty),
    [group.difficultyCount, firstY, lastY, focusedDifficulty]);
  useEffect(() => { cache.watch(indices); return () => cache.watch([]); }, [cache, indices]);
  useSyncExternalStore(cache.subscribe, cache.snapshot);
  return <div className="hsb-bml-diff-children">
    <div style={{ position: 'relative', height: difficultyListHeight(group.difficultyCount) }}>
      {indices.map(index => {
        const d = cache.row(index);
        if (!d) {
          const error = cache.error(index);
          return <button key={index} type="button" data-difficulty-index={index} data-difficulty-state={error ? 'error' : 'loading'}
            aria-busy={!error} className="hsb-bml-diff-row" style={{ position: 'absolute', top: difficultyTop(index), left: 0 }}
            title={error} onClick={() => { if (error) cache.retry(index); }}>
            {error ? '加载难度失败，点击重试' : '正在加载难度…'}
          </button>;
        }
        const isDiffSelected = activeDiffPath === d.path;
        const starBg = d.stars !== null ? difficultyColor(d.stars) : '#28243c';
        const starFg = difficultyTextColor(d.stars);
        const starBorder = d.stars !== null && d.stars >= 6.7 ? '1px solid #484365' : 'none';
        return (
          <button
            key={index}
            data-difficulty-state="ready"
            data-difficulty-index={index}
            style={{ position: 'absolute', top: difficultyTop(index), left: 0 }}
            type="button"
            className={`hsb-bml-diff-row ${isDiffSelected ? 'is-selected' : ''}`}
            onClick={() => onSelectDiff(group.setKey, d)}
            onDoubleClick={() => onOpenInEditor(d, group)}
          >
            <span
              className="hsb-bml-star-pill"
              style={{ background: starBg, color: starFg, border: starBorder }}
            >
              {formatStars(d.stars)}
            </span>
            <span className="hsb-bml-diff-name" title={d.version}>
              {d.version || '未命名难度'}
            </span>
            <span className="hsb-bml-diff-stats">
              {modeName(d.mode)} · {formatBpm(d)} BPM · {formatDuration(d.lengthSeconds)}
            </span>
          </button>
        );
      })}
    </div>
  </div>;
}

/** Isolated status bar subscriber so throttled scan ticks never re-render the beatmap list. */
const BeatmapStatusBar = memo(function BeatmapStatusBar({ songsFolder }: { songsFolder: string }) {
  const scanning = useDesktopStore((s) => s.beatmapScanning);
  const silentSyncing = useDesktopStore((s) => s.beatmapSilentSyncing);
  const scannedCount = useDesktopStore((s) => s.beatmapScannedCount);

  if (!((scanning && !silentSyncing) || !songsFolder || silentSyncing)) {
    return null;
  }

  return (
    <footer className="hsb-bml-status-bar">
      {scanning && !silentSyncing ? (
        <span className="inline-flex items-center gap-1.5 text-[#ff8bbf]">
          <Loader2 size={12} className="animate-spin" />
          正在扫描 · 已处理 {scannedCount} 个 .osu 文件
        </span>
      ) : !songsFolder ? (
        <span>选择谱面文件夹后即可浏览</span>
      ) : (
        <span className="inline-flex items-center gap-1 text-[#a5a0c0]">
          <Loader2 size={11} className="animate-spin" />
          正在检查更新…
        </span>
      )}
    </footer>
  );
});

export function LocalBeatmapLibraryPage() {
  const ready = useDesktopStore((s) => s.ready);
  const settings = useDesktopStore((s) => s.settings);
  const setSettings = useDesktopStore((s) => s.setSettings);
  const sets = useDesktopStore((s) => s.beatmapSets);
  const totalSets = useDesktopStore((s) => s.beatmapTotalSets);
  const scanning = useDesktopStore((s) => s.beatmapScanning);
  const silentSyncing = useDesktopStore((s) => s.beatmapSilentSyncing);
  const beatmapError = useDesktopStore((s) => s.beatmapError);
  const setBeatmapState = useDesktopStore((s) => s.setBeatmapState);
  const appendBeatmapPage = useDesktopStore((s) => s.appendBeatmapPage);

  const queryText = useDesktopStore((s) => s.beatmapQueryText);
  const modeFilter = useDesktopStore((s) => s.beatmapModeFilter);
  const statusFilter = useDesktopStore((s) => s.beatmapStatusFilter);
  const sortBy = useDesktopStore((s) => s.beatmapSortBy);
  const myMapsOnly = useDesktopStore((s) => s.beatmapMyMapsOnly);
  const expandedSetList = useDesktopStore((s) => s.beatmapExpandedSets);
  const selectedSetKey = useDesktopStore((s) => s.beatmapSelectedSetKey);
  const selectedDiffPath = useDesktopStore((s) => s.beatmapSelectedDiffPath);
  const expandedSets = useMemo(() => new Set(expandedSetList), [expandedSetList]);

  const setQueryText = useCallback(
    (beatmapQueryText: string) => setBeatmapState({ beatmapQueryText }),
    [setBeatmapState],
  );
  const setModeFilter = useCallback(
    (beatmapModeFilter: number) => setBeatmapState({ beatmapModeFilter }),
    [setBeatmapState],
  );
  const setStatusFilter = useCallback(
    (beatmapStatusFilter: number) => setBeatmapState({ beatmapStatusFilter }),
    [setBeatmapState],
  );
  const setSortBy = useCallback(
    (beatmapSortBy: SortKey) => setBeatmapState({ beatmapSortBy }),
    [setBeatmapState],
  );
  const setMyMapsOnly = useCallback(
    (beatmapMyMapsOnly: boolean) => setBeatmapState({ beatmapMyMapsOnly }),
    [setBeatmapState],
  );

  const [queryError, setQueryError] = useState<string | null>(null);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [filterHelpOpen, setFilterHelpOpen] = useState(false);
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const [playingAudioPath, setPlayingAudioPath] = useState<string | null>(null);
  const [resolvedSavedSongsDir, setResolvedSavedSongsDir] = useState('');

  const beatmapSource = useDesktopStore((s) => s.beatmapSource);
  const setBeatmapSource = useDesktopStore((s) => s.setBeatmapSource);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playingAudioPathRef = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const autoDetectStartedRef = useRef(false);
  const unmountedRef = useRef(false);
  const pageReqIdRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const resolvedSavedSongsDirRef = useRef('');

  useEffect(() => {
    let alive = true;
    void getSavedSongsFolder()
      .then((dir) => {
        if (!alive) return;
        resolvedSavedSongsDirRef.current = dir;
        setResolvedSavedSongsDir(dir);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [settings.localSavedSongsFolder]);

  const volume = useStore((s) => s.volume);
  const isActive = useStore((s) => s.view === 'beatmaps');
  const loggedInUsername = useStore((s) => s.user?.username ?? '');
  const meChecked = useStore((s) => s.meChecked);
  useEffect(() => {
    if (meChecked && !loggedInUsername && myMapsOnly) {
      setMyMapsOnly(false);
    }
  }, [meChecked, loggedInUsername, myMapsOnly, setMyMapsOnly]);

  const isSavedSource = beatmapSource === 'saved';
  const songsFolder = (
    isSavedSource
      ? (settings.localSavedSongsFolder || resolvedSavedSongsDir)
      : settings.localSongsFolder
  ).trim();
  const saveRevision = useSyncExternalStore(
    subscribeLocalBeatmapSaves,
    () => localBeatmapSaveRevision(songsFolder),
    () => 0,
  );
  const trimmedQuery = queryText.trim();
  const effectiveMyMapsOnly = Boolean(myMapsOnly && loggedInUsername);
  const effectiveExpression = catalogExpression(trimmedQuery, myMapsOnly, loggedInUsername);

  const filterSignature = buildFilterSignature(
    songsFolder,
    effectiveExpression,
    modeFilter,
    statusFilter,
    sortBy,
  );
  const prevQueryRef = useRef(trimmedQuery);
  const prevNonQueryKeyRef = useRef(
    `${songsFolder}\0${modeFilter}\0${statusFilter}\0${sortBy}\0${effectiveMyMapsOnly ? loggedInUsername : ''}`,
  );

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);

  const stopPreviewAudio = useCallback(() => {
    playingAudioPathRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    releaseAudition('local-beatmap-preview');
    setPlayingAudioPath(null);
  }, []);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = Math.max(0, Math.min(1, volume));
    }
  }, [volume]);

  useEffect(() => {
    if (!isActive) return;
    return () => {
      stopPreviewAudio();
      setFilterHelpOpen(false);
    };
  }, [isActive, songsFolder, stopPreviewAudio]);

  // Ctrl+K focuses search input (matches LocalBeatmapLibraryPage.cpp)
  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === 'Escape' && filterHelpOpen) {
        e.preventDefault();
        setFilterHelpOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive, filterHelpOpen]);

  const fetchPage = useCallback(
    async function loadCatalogPage(opts: {
      folder: string;
      expression: string;
      mode: number;
      status: number;
      sort: SortKey;
      offset: number;
      limit: number;
      append: boolean;
      scanRequest?: number;
    }): Promise<BeatmapPageResponse | null> {
      const clean = opts.folder.trim();
      if (!clean) return null;

      const getActiveFolder = () => {
        const state = useDesktopStore.getState();
        return (
          state.beatmapSource === 'saved'
            ? (state.settings.localSavedSongsFolder || resolvedSavedSongsDirRef.current)
            : state.settings.localSongsFolder
        ).trim();
      };
      const generation = useDesktopStore.getState().beatmapFolderGeneration;
      const revision = localBeatmapSaveRevision(clean);
      const isCurrent = () => {
        const state = useDesktopStore.getState();
        return !unmountedRef.current && reqId === pageReqIdRef.current && revision === localBeatmapSaveRevision(clean) &&
          (opts.scanRequest === undefined || opts.scanRequest === latestScanRequest) &&
          state.beatmapFolderGeneration === generation && getActiveFolder() === clean &&
          opts.expression === catalogExpression(state.beatmapQueryText, state.beatmapMyMapsOnly, useStore.getState().user?.username ?? '') &&
          opts.mode === state.beatmapModeFilter && opts.status === state.beatmapStatusFilter && opts.sort === state.beatmapSortBy;
      };
      let reqId: number;
      if (opts.append) {
        reqId = pageReqIdRef.current;
      } else {
        pageReqIdRef.current += 1;
        reqId = pageReqIdRef.current;
      }

      try {
        const res = await queryLocalBeatmapPage({
          songsFolder: clean,
          expression: opts.expression,
          modeFilter: opts.mode,
          statusFilter: opts.status,
          sortBy: opts.sort,
          offset: opts.offset,
          limit: opts.limit,
        });
        if (!isCurrent()) {
          return null;
        }
        if (res.error) {
          setQueryError(res.error);
          if (!opts.append) {
            setBeatmapState({
              beatmapSets: [],
              beatmapTotalSets: 0,
              beatmapTotalDiffs: 0,
              beatmapLastFolder: clean,
              beatmapFilterSignature: buildFilterSignature(
                clean,
                opts.expression,
                opts.mode,
                opts.status,
                opts.sort,
              ),
            });
          }
          return res;
        }

        setQueryError(null);
        if (!res.cacheHit) {
          return res;
        }

        if (opts.append) {
          const current = useDesktopStore.getState();
          const decision = catalogAppendDecision(
            { length: current.beatmapSets.length, signature: current.beatmapFilterSignature, revision: current.beatmapRevision },
            { offset: opts.offset, signature: buildFilterSignature(clean, opts.expression, opts.mode, opts.status, opts.sort), revision: res.revision },
          );
          if (decision === 'stale') return null;
          if (decision === 'restart') {
            if (listRef.current) listRef.current.scrollTop = 0;
            return loadCatalogPage({ ...opts, offset: 0, limit: PAGE_CHUNK, append: false });
          }
          appendBeatmapPage(res.sets, res.totalSets, res.totalDiffs, res.revision, res.dbReady);
        } else {
          setBeatmapState({
            beatmapSets: res.sets,
            beatmapTotalSets: res.totalSets,
            beatmapTotalDiffs: res.totalDiffs,
            beatmapRevision: res.revision,
            // Commit save acknowledgement with the full catalog, never with a scan or preview alone.
            ...(opts.scanRequest !== undefined && !res.isPreview
              ? { beatmapSyncedFolder: clean, beatmapSyncedSaveRevision: revision } : {}),
            beatmapDbReady: res.dbReady,
            beatmapLastFolder: clean,
            beatmapFilterSignature: buildFilterSignature(
              clean,
              opts.expression,
              opts.mode,
              opts.status,
              opts.sort,
            ),
            beatmapError: null,
          });
        }
        return res;
      } catch (err) {
        if (!isCurrent()) {
          return null;
        }
        const msg = err instanceof Error ? err.message : String(err);
        setQueryError(msg);
        return null;
      }
    },
    [appendBeatmapPage, setBeatmapState],
  );

  const runScan = useCallback(
    async (folder: string, silent: boolean) => {
      const clean = folder.trim();
      if (!clean) return;

      const cur = useDesktopStore.getState();
      const curActiveFolder = (
        cur.beatmapSource === 'saved'
          ? (cur.settings.localSavedSongsFolder || resolvedSavedSongsDirRef.current)
          : cur.settings.localSongsFolder
      ).trim();
      if (curActiveFolder !== clean) return;
      const revision = localBeatmapSaveRevision(clean);
      const request = ++latestScanRequest;
      const isCurrent = () => request === latestScanRequest && revision === localBeatmapSaveRevision(clean) &&
        cur.beatmapFolderGeneration === useDesktopStore.getState().beatmapFolderGeneration;
      if (!silent) {
        stopPreviewAudio();
        setQueryError(null);
        const switchedFolder = cur.beatmapLastFolder !== clean;
        setBeatmapState({
          beatmapScanning: true,
          beatmapSilentSyncing: false,
          beatmapScannedCount: 0,
          beatmapLastFolder: clean,
          beatmapError: null,
          ...(switchedFolder
            ? {
                beatmapSets: [],
                beatmapTotalSets: 0,
                beatmapTotalDiffs: 0,
                beatmapRevision: 0,
                beatmapSyncedFolder: '',
                beatmapFilterSignature: '',
                beatmapDbReady: false,
                beatmapExpandedSets: [],
                beatmapSelectedSetKey: null,
                beatmapSelectedDiffPath: null,
              }
            : {}),
        });
      } else {
        setBeatmapState({
          beatmapScanning: true,
          beatmapSilentSyncing: true,
          beatmapScannedCount: 0,
          beatmapError: null,
        });
      }

      try {
        const res = await scanLocalBeatmaps(clean, request);
        if (!isCurrent()) return;
        if (res.cancelled) {
          setBeatmapState({ beatmapScanning: false, beatmapSilentSyncing: false });
          return;
        }
        if (res.error) {
          setBeatmapState({
            beatmapScanning: false,
            beatmapSilentSyncing: false,
            beatmapError: res.error,
          });
          if (!unmountedRef.current) toast.error(res.error);
          return;
        }

        const latest = useDesktopStore.getState();
        const expression = catalogExpression(latest.beatmapQueryText, latest.beatmapMyMapsOnly, useStore.getState().user?.username ?? '');
        const latestSig = buildFilterSignature(
          clean,
          expression,
          latest.beatmapModeFilter,
          latest.beatmapStatusFilter,
          latest.beatmapSortBy,
        );
        const needsRefresh =
          res.changed || latest.beatmapRevision !== res.revision || latest.beatmapSyncedSaveRevision !== revision ||
          latest.beatmapSets.length === 0 ||
          latest.beatmapFilterSignature !== latestSig;

        setBeatmapState({
          beatmapSkipped: res.skipped,
          beatmapScanning: false,
          beatmapSilentSyncing: false,
          beatmapScannedCount: res.totalDiffs,
          beatmapDbReady: res.dbReady,
          beatmapLastFolder: clean,
          beatmapSyncedFolder: needsRefresh ? '' : clean,
          beatmapError: null,
          // If the page unmounted while scan found changes, clear signature so re-entry refreshes cleanly.
          ...(unmountedRef.current && needsRefresh ? { beatmapFilterSignature: '' } : {}),
        });

        if (!unmountedRef.current && needsRefresh) {
          const keepCount = Math.max(PAGE_CHUNK, Math.min(200, latest.beatmapSets.length));
          await fetchPage({
            folder: clean,
            expression,
            mode: latest.beatmapModeFilter,
            status: latest.beatmapStatusFilter,
            sort: latest.beatmapSortBy,
            offset: 0,
            limit: keepCount,
            append: false,
            scanRequest: request,
          });
        }
      } catch (err) {
        if (!isCurrent()) return;
        const msg = err instanceof Error ? err.message : String(err);
        setBeatmapState({
          beatmapScanning: false,
          beatmapSilentSyncing: false,
          beatmapError: msg,
        });
        if (!unmountedRef.current) toast.error(msg);
      }
    },
    [fetchPage, setBeatmapState, stopPreviewAudio],
  );

  // Listen to throttled Rust scan progress and one-shot cold-scan previewReady ping
  useEffect(() => {
    let alive = true;
    const p = listenTauriEvent<BeatmapScanProgressEvent>('hsb://beatmap-scan-progress', (ev) => {
      const state = useDesktopStore.getState();
      const activeFolder = (
        state.beatmapSource === 'saved'
          ? (state.settings.localSavedSongsFolder || resolvedSavedSongsDirRef.current)
          : state.settings.localSongsFolder
      ).trim();
      if (!alive || !state.beatmapScanning || ev.requestId !== latestScanRequest || activeFolder.replaceAll('\\', '/') !== ev.songsFolder) return;
      if (ev.enumerated > 0) {
        setBeatmapState({ beatmapScannedCount: ev.enumerated });
      }
      if (ev.previewReady) {
        const s = useDesktopStore.getState();
        const folder = (
          s.beatmapSource === 'saved'
            ? (s.settings.localSavedSongsFolder || resolvedSavedSongsDirRef.current)
            : s.settings.localSongsFolder
        ).trim();
        if (folder && s.beatmapSets.length === 0) {
          void fetchPage({
            folder,
            expression: catalogExpression(s.beatmapQueryText, s.beatmapMyMapsOnly, useStore.getState().user?.username ?? ''),
            mode: s.beatmapModeFilter,
            status: s.beatmapStatusFilter,
            sort: s.beatmapSortBy,
            offset: 0,
            limit: PAGE_CHUNK,
            append: false,
          });
        }
      }
    });
    return () => {
      alive = false;
      void p.then((fn) => fn());
    };
  }, [fetchPage, setBeatmapState]);

  // Auto-detect osu! Songs folder once after bootstrap completes if none is configured yet
  useEffect(() => {
    if (!ready || isSavedSource || autoDetectStartedRef.current || settings.localSongsFolder) return;
    let disposed = false;
    void (async () => {
      try {
        const detected = await detectOsuSongsFolder();
        if (disposed) return;
        autoDetectStartedRef.current = true;
        if (!detected) return;
        try {
          const curSettings = useDesktopStore.getState().settings;
          if (curSettings.localSongsFolder) return;
          const saved = await saveSettings({ localSongsFolder: detected }, true);
          setSettings(saved);
        } catch {
          /* ignore */
        }
      } catch {
        /* ignore */
      }
    })();
    return () => {
      disposed = true;
    };
  }, [ready, isSavedSource, settings.localSongsFolder, setSettings]);

  // Two-phase load + reactive query/filter/sort pagination
  useEffect(() => {
    if (!songsFolder) return;

    const nonQueryKey = `${songsFolder}\0${modeFilter}\0${statusFilter}\0${sortBy}\0${effectiveMyMapsOnly ? loggedInUsername : ''}`;
    const queryOnlyChanged =
      prevQueryRef.current !== trimmedQuery && prevNonQueryKeyRef.current === nonQueryKey;
    prevQueryRef.current = trimmedQuery;
    prevNonQueryKeyRef.current = nonQueryKey;

    const cur = useDesktopStore.getState();
    // A successful save supersedes even a scan that was already running for this folder.
    if (saveRevision && (cur.beatmapSyncedFolder !== songsFolder || cur.beatmapSyncedSaveRevision !== saveRevision)) {
      let disposed = false;
      queueMicrotask(() => {
        if (!disposed) void runScan(songsFolder, true);
      });
      return () => { disposed = true; };
    }
    const alreadyHydrated =
      cur.beatmapLastFolder === songsFolder &&
      cur.beatmapFilterSignature === filterSignature &&
      cur.beatmapRevision > 0;

    if (alreadyHydrated) {
      if (cur.beatmapSyncedFolder !== songsFolder && !cur.beatmapScanning) {
        let disposed = false;
        queueMicrotask(() => {
          if (!disposed) void runScan(songsFolder, true);
        });
        return () => {
          disposed = true;
        };
      }
      return;
    }

    let cancelled = false;
    const execute = () => {
      void (async () => {
        const res = await fetchPage({
          folder: songsFolder,
          expression: effectiveExpression,
          mode: modeFilter,
          status: statusFilter,
          sort: sortBy,
          offset: 0,
          limit: PAGE_CHUNK,
          append: false,
        });
        if (cancelled || !res) return;
        if (listRef.current && listRef.current.scrollTop > 0) {
          listRef.current.scrollTop = 0;
          setShowScrollTop(false);
        }
        const after = useDesktopStore.getState();
        if (!res.cacheHit) {
          if (!after.beatmapScanning) {
            void runScan(songsFolder, false);
          }
        } else if (!res.isPreview && after.beatmapSyncedFolder !== songsFolder && !after.beatmapScanning) {
          void runScan(songsFolder, true);
        }
      })();
    };

    if (queryOnlyChanged) {
      const timer = window.setTimeout(execute, 115);
      return () => {
        cancelled = true;
        window.clearTimeout(timer);
      };
    }

    execute();
    return () => {
      cancelled = true;
    };
  }, [songsFolder, saveRevision, trimmedQuery, effectiveExpression, modeFilter, statusFilter, sortBy, effectiveMyMapsOnly, loggedInUsername, filterSignature, fetchPage, runScan]);

  const selectedGroup = useMemo(() => {
    if (!sets.length) return null;
    if (selectedSetKey) {
      const found = sets.find((g) => g.setKey === selectedSetKey);
      if (found) return found;
    }
    return sets[0];
  }, [sets, selectedSetKey]);

  const revision = useDesktopStore(s => s.beatmapRevision);
  const appliedSignature = useDesktopStore(s => s.beatmapFilterSignature);
  const generation = useDesktopStore(s => s.beatmapFolderGeneration);
  const remembered = useDesktopStore(s => s.beatmapSelectedDetail);
  const context = useMemo<DifficultyContext | null>(() =>
    isActive && appliedSignature === filterSignature && songsFolder ? {
      songsFolder, expression: effectiveExpression, modeFilter, statusFilter, sortBy, revision,
      snapshot: JSON.stringify([filterSignature, revision, generation]),
    } : null, [isActive, appliedSignature, filterSignature, songsFolder, effectiveExpression, modeFilter, statusFilter, sortBy, revision, generation]);
  const refreshed = useRef<string | null>(null);
  const refreshStale = useCallback((manual: boolean) => {
    if (!context || (!manual && refreshed.current === context.snapshot)) return;
    refreshed.current = context.snapshot;
    void fetchPage({ folder: songsFolder, expression: effectiveExpression, mode: modeFilter, status: statusFilter,
      sort: sortBy, offset: 0, limit: PAGE_CHUNK, append: false });
  }, [context, fetchPage, songsFolder, effectiveExpression, modeFilter, statusFilter, sortBy]);

  const targetPath = selectedGroup?.setKey === selectedSetKey ? selectedDiffPath : null;
  const known = selectedGroup && [selectedGroup.defaultDifficulty, selectedGroup.representative, selectedGroup.coverDiff]
    .find(row => row?.path === targetPath);
  const restored = context && remembered?.snapshot === context.snapshot && remembered.value.path === targetPath
    ? remembered.value : null;
  const selectedDiff = known ?? restored ?? selectedGroup?.defaultDifficulty ?? null;
  useEffect(() => {
    if (!context || !selectedGroup || !targetPath || known || restored) return;
    let active = true;
    void queryLocalBeatmapDifficultyPage(selectedGroup, { ...context, path: targetPath, limit: 1, offset: 0 })
      .then(page => {
        if (!active) return;
        if (page.error === 'stale_catalog' || page.revision !== context.revision) { refreshStale(false); return; }
        if (page.error) return;
        const value = page.difficulties.find(d => d.path === targetPath) ?? selectedGroup.defaultDifficulty;
        setBeatmapState({ beatmapSelectedDetail: { snapshot: context.snapshot, value }, beatmapSelectedDiffPath: value.path });
      }).catch(() => { /* Keep the summary preview available if restoring a selection fails. */ });
    return () => { active = false; };
  }, [context, selectedGroup, targetPath, known, restored, refreshStale, setBeatmapState]);

  const handleToggleExpand = useCallback(
    (setKey: string) => {
      const next = new Set(useDesktopStore.getState().beatmapExpandedSets);
      if (next.has(setKey)) next.delete(setKey);
      else next.add(setKey);
      setBeatmapState({ beatmapExpandedSets: [...next] });
    },
    [setBeatmapState],
  );

  const handleSelectSetAndToggle = useCallback(
    (group: BeatmapSetGroup) => {
      const next = new Set(useDesktopStore.getState().beatmapExpandedSets);
      if (next.has(group.setKey)) next.delete(group.setKey);
      else next.add(group.setKey);
      setBeatmapState({
        beatmapSelectedSetKey: group.setKey,
        beatmapSelectedDiffPath: group.defaultDifficulty.path,
        beatmapSelectedDetail: null,
        beatmapExpandedSets: [...next],
      });
    },
    [setBeatmapState],
  );

  const handleSelectDiff = useCallback(
    (setKey: string, diff: LocalBeatmapDifficulty) => {
      setBeatmapState({
        beatmapSelectedSetKey: setKey,
        beatmapSelectedDiffPath: diff.path,
        beatmapSelectedDetail: context ? { snapshot: context.snapshot, value: diff } : null,
      });
    },
    [setBeatmapState, context],
  );

  const handleSwitchSource = useCallback(
    (next: BeatmapLibrarySource) => {
      if (next === beatmapSource) return;
      stopPreviewAudio();
      void cancelBeatmapScan();
      setQueryError(null);
      setBeatmapSource(next);
    },
    [beatmapSource, setBeatmapSource, stopPreviewAudio],
  );

  const handleChooseFolder = async () => {
    if (isSavedSource) {
      const chosen = await pickDirectoryDialog('选择客户端本地保存（Songs）目录', songsFolder);
      if (!chosen) return;
      try {
        const saved = await saveSettings({ localSavedSongsFolder: chosen });
        setSettings(saved);
        if (saved.localSavedSongsFolder.replaceAll('\\', '/') === songsFolder.replaceAll('\\', '/')) {
          void runScan(saved.localSavedSongsFolder, false);
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '保存目录失败');
      }
      return;
    }
    const chosen = await pickDirectoryDialog('选择 osu! Songs 谱面目录', songsFolder);
    if (!chosen) return;
    try {
      const saved = await saveSettings({ localSongsFolder: chosen });
      setSettings(saved);
      if (saved.localSongsFolder === songsFolder) {
        void runScan(saved.localSongsFolder, false);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存目录失败');
    }
  };

  const handleAutoDetect = async () => {
    try {
      const detected = await detectOsuSongsFolder();
      if (!detected) {
        toast.info('未能自动检测到 osu! Songs 目录，请手动选择');
        return;
      }
      const saved = await saveSettings({ localSongsFolder: detected });
      setSettings(saved);
      if (detected === songsFolder) {
        void runScan(detected, false);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '自动检测失败');
    }
  };

  const handleToggleAudio = useCallback(
    (audioPath: string) => {
      if (!audioPath) return;
      if (playingAudioPathRef.current === audioPath) {
        stopPreviewAudio();
        return;
      }
      if (!audioRef.current) {
        audioRef.current = new Audio();
        audioRef.current.addEventListener('ended', () => {
          playingAudioPathRef.current = null;
          releaseAudition('local-beatmap-preview');
          setPlayingAudioPath(null);
        });
        audioRef.current.addEventListener('error', () => {
          // Ignore spurious MEDIA_ERR_SRC_NOT_SUPPORTED fired when stopPreviewAudio clears src.
          if (!playingAudioPathRef.current) return;
          playingAudioPathRef.current = null;
          releaseAudition('local-beatmap-preview');
          setPlayingAudioPath(null);
          toast.error('无法播放该谱面的本地音频预览');
        });
      }
      musicDucking.pauseBackgroundMusic();
      claimAudition('local-beatmap-preview', stopPreviewAudio);
      audioRef.current.volume = Math.max(0, Math.min(1, useStore.getState().volume));
      audioRef.current.src = localBeatmapMediaUrl(audioPath);
      playingAudioPathRef.current = audioPath;
      setPlayingAudioPath(audioPath);
      void audioRef.current.play().catch(() => {
        if (playingAudioPathRef.current !== audioPath) return;
        playingAudioPathRef.current = null;
        releaseAudition('local-beatmap-preview');
        setPlayingAudioPath(null);
      });
    },
    [stopPreviewAudio],
  );

  const openingInFlightRef = useRef(false);

  const handleOpenInEditor = useCallback(
    async (diff: LocalBeatmapDifficulty, group?: BeatmapSetGroup) => {
      if (openingInFlightRef.current) return;
      openingInFlightRef.current = true;
      stopPreviewAudio();
      setOpeningPath(diff.path);
      try {
        const starsPromise = (async (): Promise<Record<string, number> | undefined> => {
          const starsByKey: Record<string, number> = {};
          const recordStar = (row: LocalBeatmapDifficulty) => {
            if (typeof row.stars !== 'number' || !Number.isFinite(row.stars) || row.stars < 0) return;
            const base = row.path.replaceAll('\\', '/').split('/').pop()?.trim().toLowerCase();
            if (base) starsByKey[base] = row.stars;
          };
          recordStar(diff);
          const targetGroup = group ?? (selectedGroup?.setKey === selectedSetKey ? selectedGroup : null);
          if (context && targetGroup) {
            const loadPages = async (query: {
              expression: string;
              modeFilter: number;
              statusFilter: number;
            }) => {
              let offset = 0;
              for (let pageIndex = 0; pageIndex < 8; pageIndex++) {
                const page = await queryLocalBeatmapDifficultyPage(targetGroup, {
                  ...context,
                  ...query,
                  offset,
                  limit: DIFFICULTY_PAGE_SIZE,
                });
                if (page.error || page.revision !== context.revision || page.difficulties.length === 0) break;
                for (const row of page.difficulties) recordStar(row);
                offset = page.offset + page.difficulties.length;
                if (offset >= page.totalDiffs) break;
              }
            };
            try {
              const isFiltered =
                context.expression !== '' || context.modeFilter !== -1 || context.statusFilter !== 0;
              if (isFiltered) {
                await loadPages({ expression: '', modeFilter: -1, statusFilter: 0 });
              }
              await loadPages({
                expression: context.expression,
                modeFilter: context.modeFilter,
                statusFilter: context.statusFilter,
              });
            } catch {
              return Object.keys(starsByKey).length > 0 ? starsByKey : undefined;
            }
          }
          return Object.keys(starsByKey).length > 0 ? starsByKey : undefined;
        })();
        const [payload, difficultyStars] = await Promise.all([
          openLocalBeatmapInEditor(diff.path),
          starsPromise,
        ]);
        const openNow = () => {
          useStore.setState({ view: 'editor', modQueueOsuId: null, changelogTargetId: null });
          emitDesktopHostMessage({
            type: 'importLocalFile',
            url: payload.url,
            filename: payload.filename,
            ...(payload.preferredDifficulty ? { preferredDifficulty: payload.preferredDifficulty } : {}),
            ...(payload.localFolderPath ? { localFolderPath: payload.localFolderPath } : {}),
            ...(payload.localSourceFolder ? { localSourceFolder: payload.localSourceFolder, sourceGeneration: payload.sourceGeneration } : {}),
            ...(difficultyStars ? { difficultyStars } : {}),
          });
          toast.success(`正在打开「${displayTitle(diff)} [${diff.version}]」`);
        };
        if (useStore.getState().view === 'editor') openNow();
        else requestLeave(openNow);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '打开本地谱面失败');
      } finally {
        openingInFlightRef.current = false;
        setOpeningPath(null);
      }
    },
    [context, selectedGroup, selectedSetKey, stopPreviewAudio],
  );

  const handleOpenInEditorSync = useCallback(
    (diff: LocalBeatmapDifficulty, group?: BeatmapSetGroup) => {
      void handleOpenInEditor(diff, group);
    },
    [handleOpenInEditor],
  );

  const loadMore = useCallback(() => {
    if (
      !loadingMoreRef.current && songsFolder && sets.length < totalSets
    ) {
      loadingMoreRef.current = true;
      void fetchPage({
        folder: songsFolder,
        expression: effectiveExpression,
        mode: modeFilter,
        status: statusFilter,
        sort: sortBy,
        offset: sets.length,
        limit: PAGE_CHUNK,
        append: true,
      }).finally(() => {
        loadingMoreRef.current = false;
      });
    }
  }, [fetchPage, modeFilter, sets.length, songsFolder, sortBy, statusFilter, totalSets, effectiveExpression]);

  const handleListScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    setShowScrollTop(el.scrollTop > 360);
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 480) loadMore();
  }, [loadMore]);

  const detailCoverUrl =
    selectedDiff && settings.libraryCovers && selectedDiff.backgroundPath
      ? localBeatmapMediaUrl(selectedDiff.backgroundPath, DETAIL_COVER_WIDTH)
      : null;

  const beatmapWebUrl = useMemo(
    () => buildLocalBeatmapWebUrl(selectedDiff, selectedGroup?.representative.setId),
    [selectedDiff, selectedGroup],
  );

  const activeError = queryError || beatmapError;
  const foregroundScanning = scanning && !silentSyncing;

  return (
    <div className="hsb-bml-page" data-testid="local-beatmap-library-page">
      <div className="hsb-bml-container">
        {/* Header Row: Title + Subtitle on left, Folder selector on right */}
      <header className="hsb-bml-header">
        <div className="hsb-bml-title-block">
          <div className="hsb-bml-title-row">
            <h1>本地谱面库</h1>
            <div
              className="hsb-bml-source-tabs"
              role="tablist"
              aria-label="谱面目录来源"
              data-testid="beatmap-source-tabs"
            >
              {([
                { source: 'songs', label: 'osu! Songs', icon: Disc3 },
                { source: 'saved', label: '客户端谱面', icon: Folder },
              ] as const).map(({ source, label, icon: Icon }) => (
                <button
                  key={source}
                  id={`beatmap-source-${source}`}
                  type="button"
                  role="tab"
                  aria-selected={beatmapSource === source}
                  tabIndex={beatmapSource === source ? 0 : -1}
                  data-testid={`beatmap-source-${source}`}
                  onClick={() => handleSwitchSource(source)}
                  onKeyDown={(e) => {
                    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
                    e.preventDefault();
                    const next =
                      e.key === 'Home' ? 'songs' : e.key === 'End' ? 'saved' : source === 'songs' ? 'saved' : 'songs';
                    handleSwitchSource(next);
                    e.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`#beatmap-source-${next}`)?.focus();
                  }}
                >
                  <Icon size={14} aria-hidden="true" />
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="hsb-bml-folder-bar" data-tour="beatmaps-folder">
          <div
            className={`hsb-bml-folder-field ${songsFolder ? '' : 'is-empty'}`}
            title={songsFolder || (isSavedSource ? '选择客户端本地保存（Songs）目录' : '选择 osu! 的 Songs 或其他谱面文件夹')}
          >
            <HardDrive size={15} />
            <span>{songsFolder || (isSavedSource ? '选择客户端本地保存（Songs）目录' : '选择 osu! 的 Songs 或其他谱面文件夹')}</span>
          </div>
          <button type="button" className="hsb-bml-btn" onClick={() => void handleChooseFolder()}>
            <FolderOpen size={14} />
            选择文件夹
          </button>
          {foregroundScanning ? (
            <button type="button" className="hsb-bml-btn" onClick={() => void cancelBeatmapScan()}>
              <X size={14} />
              取消扫描
            </button>
          ) : (
            <button
              type="button"
              className="hsb-bml-btn"
              disabled={!songsFolder || silentSyncing}
              onClick={() => void runScan(songsFolder, false)}
            >
              <RefreshCw size={14} />
              重新扫描
            </button>
          )}
        </div>
      </header>

      {/* Search & Filter Row */}
      <div className="hsb-bml-toolbar" data-tour="beatmaps-toolbar">
        <div className={`hsb-bml-search ${queryError ? 'is-error' : ''}`}>
          <Search size={15} />
          <input
            ref={searchInputRef}
            type="text"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder="搜索标题、曲师、谱师、标签，或输入 ar>=9 bpm<200（Ctrl+K）"
            aria-label="搜索本地谱面"
          />
          {queryText && (
            <button
              type="button"
              className="hsb-bml-clear"
              onClick={() => setQueryText('')}
              aria-label="清空搜索"
            >
              <X size={14} />
            </button>
          )}
        </div>

        <div className="hsb-bml-controls">
          <Select value={String(modeFilter)} onValueChange={(v) => setModeFilter(Number(v))}>
            <SelectTrigger className="hsb-bml-select-trigger" aria-label="玩法">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="hsb-bml-select-content" position="popper">
              {MODE_OPTIONS.map((opt) => (
                <SelectItem
                  key={opt.value}
                  value={String(opt.value)}
                  className="hsb-bml-select-item"
                >
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={String(statusFilter)} onValueChange={(v) => setStatusFilter(Number(v))}>
            <SelectTrigger className="hsb-bml-select-trigger" aria-label="谱面状态">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="hsb-bml-select-content" position="popper">
              {STATUS_OPTIONS.map((opt) => (
                <SelectItem
                  key={opt.value}
                  value={String(opt.value)}
                  className="hsb-bml-select-item"
                >
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={sortBy} onValueChange={(v) => setSortBy(v as SortKey)}>
            <SelectTrigger className="hsb-bml-select-trigger" aria-label="排列方式">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="hsb-bml-select-content" position="popper">
              <SelectItem value="title" className="hsb-bml-select-item">按标题排序</SelectItem>
              <SelectItem value="artist" className="hsb-bml-select-item">按曲师排序</SelectItem>
              <SelectItem value="creator" className="hsb-bml-select-item">按谱师排序</SelectItem>
              <SelectItem value="bpm" className="hsb-bml-select-item">BPM 从高到低</SelectItem>
              <SelectItem value="length" className="hsb-bml-select-item">时长从长到短</SelectItem>
              <SelectItem value="stars" className="hsb-bml-select-item">星级从高到低</SelectItem>
              <SelectItem value="added" className="hsb-bml-select-item">最近添加优先</SelectItem>
              <SelectItem value="modified" className="hsb-bml-select-item">最近修改优先</SelectItem>
            </SelectContent>
          </Select>

          <button
            type="button"
            className={`hsb-bml-btn ${effectiveMyMapsOnly ? 'is-primary' : 'is-ghost'}`}
            disabled={!loggedInUsername}
            aria-pressed={effectiveMyMapsOnly}
            title={loggedInUsername ? `仅显示谱师为「${loggedInUsername}」的谱面` : '请先登录 osu! 账号后筛选「我做的图」'}
            onClick={() => setMyMapsOnly(!myMapsOnly)}
            data-testid="bml-my-maps-toggle"
          >
            <User size={14} />
            {loggedInUsername ? '我做的图' : '我做的图（需登录）'}
          </button>

          <button
            type="button"
            className="hsb-bml-btn is-ghost"
            onClick={() => setFilterHelpOpen(true)}
          >
            <ListFilter size={14} />
            筛选语法
          </button>
        </div>
      </div>

      {/* Filter / Scan Error Banner */}
      {activeError && <div className="hsb-bml-error-banner">{activeError}</div>}

      {/* Main Split: Expandable Set Tree + Rounded Detail Card */}
      <div className="hsb-bml-split">
        <div className="hsb-bml-list-wrap" data-tour="beatmaps-list">
          <div className="hsb-bml-list" ref={listRef} onScroll={handleListScroll}>
            {!songsFolder ? (
              <div className="hsb-bml-empty">
                <div className="hsb-bml-empty-circle">
                  <Music2 size={24} />
                </div>
                <p>选择 osu! 的 Songs 文件夹后即可浏览本地谱面</p>
                <div className="hsb-bml-empty-actions">
                  <button type="button" className="hsb-bml-btn" onClick={() => void handleChooseFolder()}>
                    <FolderOpen size={14} />
                    选择文件夹
                  </button>
                  <button type="button" className="hsb-bml-btn" onClick={() => void handleAutoDetect()}>
                    <Wand2 size={14} />
                    自动检测
                  </button>
                </div>
              </div>
            ) : sets.length === 0 && !scanning ? (
              <div className="hsb-bml-empty">
                <div className="hsb-bml-empty-circle">
                  <Music2 size={24} />
                </div>
                <p>
                  {isSavedSource && !trimmedQuery && modeFilter === -1 && statusFilter === 0
                    ? '客户端谱面目录暂无谱面，在编辑器中保存谱面到本地后会显示在这里'
                    : '没有匹配的本地谱面'}
                </p>
              </div>
            ) : (
              <VirtualBeatmapSets sets={sets} expanded={expandedSets}>
                {(group, firstY, lastY, focusedDifficulty) => {
                  const isExpanded = expandedSets.has(group.setKey);
                  const isSetSelected = selectedGroup?.setKey === group.setKey;
                  const isPlaying = Boolean(
                    group.representative.audioPath &&
                      playingAudioPath === group.representative.audioPath,
                  );
                  return (
                    <BeatmapSetCardItem
                      key={group.setKey}
                      context={context} refreshStale={refreshStale}
                      group={group}
                      firstY={isExpanded ? firstY : 0}
                      lastY={isExpanded ? lastY : 0}
                      focusedDifficulty={isExpanded ? focusedDifficulty : null}
                      isExpanded={isExpanded}
                      isSetSelected={isSetSelected}
                      activeDiffPath={isExpanded ? (selectedDiff?.path ?? null) : null}
                      isPlaying={isPlaying}
                      libraryCovers={settings.libraryCovers}
                      onToggleExpand={handleToggleExpand}
                      onSelectSetAndToggle={handleSelectSetAndToggle}
                      onSelectDiff={handleSelectDiff}
                      onOpenInEditor={handleOpenInEditorSync}
                      onToggleAudio={handleToggleAudio}
                    />
                  );
                }}
              </VirtualBeatmapSets>
            )}
            {songsFolder && sets.length > 0 && sets.length < totalSets && (
              <Pagination className="w-full" nextLabel="加载更多谱面" onLoadMore={loadMore} />
            )}
          </div>

          {showScrollTop && (
            <button
              type="button"
              className="hsb-bml-scrolltop"
              onClick={() => listRef.current?.scrollTo({ top: 0, behavior: 'smooth' })}
              title="跳转到最顶部"
            >
              <ArrowUp size={14} />
              回到顶部
            </button>
          )}
        </div>

        {/* Right Detail Card (always rendered cleanly like LocalBeatmapLibraryPage.cpp) */}
        <aside className="hsb-bml-detail" data-tour="beatmaps-detail">
          <div className="hsb-bml-detail-cover">
            {detailCoverUrl ? <img src={detailCoverUrl} alt="" decoding="async" /> : <span>无背景图</span>}
            {selectedDiff?.audioPath && (
              <button
                type="button"
                className={`hsb-bml-play-btn ${
                  playingAudioPath === selectedDiff.audioPath ? 'is-playing' : ''
                }`}
                title={playingAudioPath === selectedDiff.audioPath ? '停止试听' : '试听音频'}
                onClick={() => handleToggleAudio(selectedDiff.audioPath)}
              >
                {playingAudioPath === selectedDiff.audioPath ? (
                  <Pause size={12} />
                ) : (
                  <Play size={12} />
                )}
              </button>
            )}
          </div>

          <h2 className="hsb-bml-detail-title">
            {selectedDiff ? displayTitle(selectedDiff) : '未选择谱面'}
          </h2>
          <p className="hsb-bml-detail-artist">
            {selectedDiff ? displayArtist(selectedDiff) : '在左侧选择一套谱面或具体难度'}
          </p>
          {selectedDiff && (
            <p className="hsb-bml-detail-creator">谱师 {selectedDiff.creator || '—'}</p>
          )}

          <div className="hsb-bml-divider" />

          {selectedDiff && (
            <div className="hsb-bml-detail-diff-row">
              <span
                className="hsb-bml-star-pill is-detail"
                style={{
                  background:
                    selectedDiff.stars !== null ? difficultyColor(selectedDiff.stars) : '#28243c',
                  color: difficultyTextColor(selectedDiff.stars),
                  border:
                    selectedDiff.stars !== null && selectedDiff.stars >= 6.7
                      ? '1px solid #484365'
                      : 'none',
                }}
              >
                {formatStars(selectedDiff.stars)}
              </span>
              <span className="hsb-bml-detail-diff-name">
                {selectedDiff.version || '未命名难度'} · {modeName(selectedDiff.mode)}
              </span>
            </div>
          )}

          <div className="hsb-bml-stats-grid">
            <div className="hsb-bml-stat-tile">
              <span className="hsb-bml-stat-label">AR</span>
              <strong className="hsb-bml-stat-value">
                {selectedDiff ? formatStatNumber(selectedDiff.ar) : '—'}
              </strong>
            </div>
            <div className="hsb-bml-stat-tile">
              <span className="hsb-bml-stat-label">CS</span>
              <strong className="hsb-bml-stat-value">
                {selectedDiff ? formatStatNumber(selectedDiff.cs) : '—'}
              </strong>
            </div>
            <div className="hsb-bml-stat-tile">
              <span className="hsb-bml-stat-label">OD</span>
              <strong className="hsb-bml-stat-value">
                {selectedDiff ? formatStatNumber(selectedDiff.od) : '—'}
              </strong>
            </div>
            <div className="hsb-bml-stat-tile">
              <span className="hsb-bml-stat-label">HP</span>
              <strong className="hsb-bml-stat-value">
                {selectedDiff ? formatStatNumber(selectedDiff.hp) : '—'}
              </strong>
            </div>
            <div className="hsb-bml-stat-tile is-span-2">
              <span className="hsb-bml-stat-label">BPM</span>
              <strong className="hsb-bml-stat-value">
                {selectedDiff ? formatBpm(selectedDiff) : '—'}
              </strong>
            </div>
            <div className="hsb-bml-stat-tile is-span-2">
              <span className="hsb-bml-stat-label">时长</span>
              <strong className="hsb-bml-stat-value">
                {selectedDiff ? formatDuration(selectedDiff.lengthSeconds) : '—'}
              </strong>
            </div>
            <div className="hsb-bml-stat-tile is-span-2">
              <span className="hsb-bml-stat-label">状态</span>
              <strong className="hsb-bml-stat-value">
                {selectedDiff ? statusLabel(selectedDiff.statusCode) : '—'}
              </strong>
            </div>
            <div className="hsb-bml-stat-tile is-span-2">
              <span className="hsb-bml-stat-label">游玩</span>
              <strong className="hsb-bml-stat-value">
                {selectedDiff && selectedDiff.played !== null
                  ? selectedDiff.played
                    ? '玩过'
                    : '未玩过'
                  : '—'}
              </strong>
            </div>
          </div>

          {selectedDiff?.tags && <div className="hsb-bml-tags">{selectedDiff.tags}</div>}

          <div className="hsb-bml-detail-spacer" />

          <div className="hsb-bml-detail-actions">
            {beatmapWebUrl && (
              <button
                type="button"
                className="hsb-bml-btn is-detail-secondary"
                title={beatmapWebUrl}
                data-testid="bml-open-web-btn"
                onClick={() => {
                  void openExternalUrl(beatmapWebUrl).catch(() => {
                    toast.error('打开谱面网页失败');
                  });
                }}
              >
                <ExternalLink size={14} />
                打开谱面网页
              </button>
            )}

            <button
              type="button"
              className="hsb-bml-btn is-primary"
              disabled={!selectedDiff || openingPath !== null}
              onClick={() => selectedDiff && void handleOpenInEditor(selectedDiff, selectedGroup ?? undefined)}
            >
              {openingPath && selectedDiff && openingPath === selectedDiff.path ? (
                <Loader2 size={15} className="animate-spin" />
              ) : (
                <FilePenLine size={15} />
              )}
              在编辑器中打开
            </button>
          </div>
        </aside>
      </div>

        {/* Bottom Status Line (isolated subscriber) */}
        <BeatmapStatusBar songsFolder={songsFolder} />
      </div>

      {/* Filter Syntax Help Modal */}
      {filterHelpOpen && (
        <div
          className="hsb-bml-help-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="本地谱面筛选"
          onClick={() => setFilterHelpOpen(false)}
        >
          <div className="hsb-bml-help-dialog" onClick={(e) => e.stopPropagation()}>
            <h2>本地谱面筛选</h2>
            <p>
              直接输入标题、曲师、谱师、难度、来源或标签。多项条件以空格连接，含空格的词组用引号。
            </p>
            <div className="hsb-bml-help-code">
              {`artist="Hatsune Miku"  creator=mapper  difficulty=Insane\nar>=9  cs<=4  od>=8  hp<7  bpm>=180  length<3:30\nmode=mania  keys=4  tags=anime  source=game  id=12345  setid=456\nstars>=5  status=ranked  played=false`}
            </div>
            <p>星级、状态和游玩记录来自可读取的 osu!.db。有数值的谱面才会匹配这些条件。</p>
            <div className="mt-3 flex justify-end">
              <button
                type="button"
                className="hsb-bml-btn"
                onClick={() => setFilterHelpOpen(false)}
              >
                知道了
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
