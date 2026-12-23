import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, Cloud, FolderOpen, Music2, RefreshCw, Search, Trash2, X } from 'lucide-react';
import type { CloudApi, CloudSaveList, CloudSaveMeta, CloudSaveSummary } from './cloud/cloudApi';
import { CloudThumbnailCache } from './cloud/cloudThumbnail';
import { useCloudVersions } from './useCloudVersions';
import './CloudHistory.css';

interface Props {
  api: CloudApi;
  userId: number;
  files: CloudSaveList | null;
  error: string | null;
  busy: boolean;
  onOpen: (id: string) => void;
  onDelete: (id: string, fileKey: string) => void;
  onDeleteFile: (fileKey: string, title: string, versionCount?: number, expectedLatestId?: string) => Promise<boolean>;
  onRefresh: () => Promise<void>;
  onLoadMore: () => Promise<void>;
}

const FLYOUT_WIDTH = 460;
const FLYOUT_GAP = 6;
const HOVER_GRACE_MS = 160;

function formatMb(bytes: number): string {
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

function displayMapTitle(file: CloudSaveSummary, meta?: CloudSaveMeta | null): string {
  if (meta) {
    const title = meta.titleUnicode?.trim() || meta.title?.trim();
    if (title) return title;
  }
  return file.name;
}

function displayMapArtist(meta?: CloudSaveMeta | null): string | null {
  if (!meta) return null;
  const artist = meta.artistUnicode?.trim() || meta.artist?.trim();
  return artist || null;
}

interface CloudBeatmapCardProps {
  api: CloudApi;
  userId: number;
  file: CloudSaveSummary;
  meta: CloudSaveMeta | null;
  thumbCache: CloudThumbnailCache;
  expanded: boolean;
  busy: boolean;
  confirmDeleteId: string | null;
  onToggleExpand: (fileKey: string) => void;
  onOpen: (id: string) => void;
  onRequestDelete: (id: string, fileKey: string) => void;
  onDeleteFile: (fileKey: string, title: string, versionCount?: number, expectedLatestId?: string) => Promise<boolean>;
}

function CloudBeatmapCard({
  api,
  userId,
  file,
  meta,
  thumbCache,
  expanded,
  busy,
  confirmDeleteId,
  onToggleExpand,
  onOpen,
  onRequestDelete,
  onDeleteFile,
}: CloudBeatmapCardProps) {
  const versions = useCloudVersions(api, userId, expanded ? file.fileKey : null, `${file.id}:${file.versionCount ?? ''}`);
  const thumbSha = meta?.thumbSha ?? meta?.backgroundSha ?? null;
  const [loadedThumb, setLoadedThumb] = useState<{ sha: string; url: string | null } | null>(null);

  useEffect(() => {
    let alive = true;
    if (!thumbSha || thumbCache.get(userId, thumbSha)) return;
    void thumbCache.getOrLoad(userId, thumbSha, (sha) => api.getBlob(sha)).then((url) => {
      if (alive) setLoadedThumb({ sha: thumbSha, url });
    });
    return () => {
      alive = false;
    };
  }, [api, thumbCache, thumbSha, userId]);

  const thumbUrl = thumbSha
    ? (thumbCache.get(userId, thumbSha) ?? (loadedThumb?.sha === thumbSha ? loadedThumb.url : null))
    : null;

  const title = displayMapTitle(file, meta);
  const artist = displayMapArtist(meta);
  const creator = meta?.creator?.trim() || '—';
  const diffCount = meta?.difficultyCount ?? 1;

  return (
    <div className="hsb-cloud-set-block" data-testid="cloud-history-file">
      <div className="hsb-cloud-set-row">
        <button
          type="button"
          className={`hsb-cloud-branch ${expanded ? 'is-expanded' : ''}`}
          aria-label={expanded ? '收起历史版本' : '展开历史版本'}
          aria-expanded={expanded}
          onClick={() => onToggleExpand(file.fileKey)}
          data-testid="cloud-history-versions"
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>

        <div
          role="button"
          tabIndex={0}
          className={`hsb-cloud-set-card ${expanded ? 'is-expanded' : ''}`}
          onClick={() => onToggleExpand(file.fileKey)}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onToggleExpand(file.fileKey);
            }
          }}
        >
          <div className="hsb-cloud-thumb">
            {thumbUrl ? <img src={thumbUrl} alt="" loading="lazy" decoding="async" /> : <Music2 size={20} />}
          </div>

          <div className="hsb-cloud-set-info">
            <div className="hsb-cloud-set-top">
              <h4 className="hsb-cloud-set-title" title={title}>{title}</h4>
              <div className="hsb-cloud-set-actions">
                <button
                  type="button"
                  className="hsb-cloud-open-latest"
                  disabled={busy}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpen(file.id);
                  }}
                  title={`打开最新版本：${title}`}
                  data-testid="cloud-history-item"
                >
                  <FolderOpen size={11} />
                  打开最新
                </button>
                <button
                  type="button"
                  className="hsb-cloud-delete-file-btn"
                  disabled={busy}
                  onClick={(e) => {
                    e.stopPropagation();
                    void onDeleteFile(file.fileKey, title, file.versionCount, file.id);
                  }}
                  title={`删除「${title}」全部云端版本`}
                  aria-label={`删除 ${title} 全部云端版本`}
                  data-testid="cloud-history-delete-file"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>

            {artist && (
              <div className="hsb-cloud-set-artist" title={artist}>{artist}</div>
            )}

            <div className="hsb-cloud-set-bottom">
              <span className="hsb-cloud-set-creator" title={creator}>谱师 {creator}</span>
              <span className="hsb-cloud-set-meta-pills">
                <span>{diffCount} 难度</span>
                {file.versionCount ? <span>{file.versionCount} 版</span> : null}
                <span>{new Date(file.createdAt).toLocaleDateString('zh-CN')}</span>
              </span>
            </div>
          </div>
        </div>
      </div>

      {expanded && (
        <div className="hsb-cloud-versions" data-testid="cloud-history-version-list">
          {versions.saves.map((save) => {
            const confirming = confirmDeleteId === save.id;
            return (
              <div key={save.id} className="hsb-cloud-version-row">
                <button
                  type="button"
                  className="hsb-cloud-version-btn"
                  disabled={busy}
                  onClick={() => onOpen(save.id)}
                  data-testid="cloud-history-version"
                  title="点击恢复该历史版本及当时全部谱面文件"
                >
                  <span className="hsb-cloud-version-time">{new Date(save.createdAt).toLocaleString('zh-CN')}</span>
                  <span className="hsb-cloud-version-size">{formatMb(save.size)}</span>
                </button>
                <button
                  type="button"
                  className={`hsb-cloud-delete-btn ${confirming ? 'is-confirming' : ''}`}
                  disabled={busy}
                  onClick={() => onRequestDelete(save.id, file.fileKey)}
                  data-testid="cloud-history-delete"
                >
                  {confirming ? '确认删除' : '删除'}
                </button>
              </div>
            );
          })}
          {versions.error && (
            <p className="px-2 py-1 text-[11px] text-red-300">
              {versions.error}{' '}
              <button
                type="button"
                className="underline hover:text-white"
                onClick={() => void (versions.nextCursor ? versions.loadMore() : versions.refresh())}
              >
                重试
              </button>
            </p>
          )}
          {versions.loading && <p className="px-2 py-1 text-[11px] text-zinc-500">正在读取历史版本…</p>}
          {versions.nextCursor && (
            <button
              type="button"
              className="hsb-cloud-version-btn justify-center text-zinc-400"
              disabled={versions.loading || busy}
              onClick={() => void versions.loadMore()}
              data-testid="cloud-history-more-versions"
            >
              加载更早版本
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function CloudHistory(props: Props) {
  const [flyoutOpen, setFlyoutOpen] = useState(false);
  const [reading, setReading] = useState(false);
  const [query, setQuery] = useState('');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [lazyMeta, setLazyMeta] = useState<Record<string, CloudSaveMeta>>({});
  const [flyoutPos, setFlyoutPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const flyoutRef = useRef<HTMLDivElement>(null);
  const leaveTimerRef = useRef<number | null>(null);
  const confirmTimerRef = useRef<number | null>(null);
  const fetchedMetaIdsRef = useRef<Set<string>>(new Set());
  const [thumbCache] = useState<CloudThumbnailCache>(() => new CloudThumbnailCache(80));

  useEffect(() => {
    return () => {
      thumbCache.revokeAll();
    };
  }, [thumbCache]);

  useEffect(() => {
    return () => {
      if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current);
      if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
    };
  }, []);

  const clearLeaveTimer = () => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  };

  const scheduleClose = () => {
    clearLeaveTimer();
    leaveTimerRef.current = window.setTimeout(() => {
      setFlyoutOpen(false);
    }, HOVER_GRACE_MS);
  };

  const openFlyout = () => {
    clearLeaveTimer();
    setFlyoutOpen(true);
  };

  useLayoutEffect(() => {
    if (!flyoutOpen || !triggerRef.current) return;
    const updatePosition = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const triggerRect = trigger.getBoundingClientRect();
      const menuPanel = trigger.closest('[role="menu"]');
      const menuRect = menuPanel ? menuPanel.getBoundingClientRect() : triggerRect;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(FLYOUT_WIDTH, vw - 24);
      let left = menuRect.right + FLYOUT_GAP;
      if (left + width > vw - 12) {
        left = Math.max(12, menuRect.left - width - FLYOUT_GAP);
      }
      const maxTop = Math.max(12, vh - 420);
      const top = Math.min(Math.max(12, triggerRect.top - 8), maxTop);
      setFlyoutPos({ left, top });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    return () => window.removeEventListener('resize', updatePosition);
  }, [flyoutOpen]);

  // 老存档按需懒读取元数据与缩略图
  useEffect(() => {
    if (!flyoutOpen || !props.files?.saves.length) return;
    let alive = true;
    const missing = props.files.saves.filter((s) => !s.meta && !lazyMeta[s.id] && !fetchedMetaIdsRef.current.has(s.id));
    if (missing.length === 0) return;

    for (const item of missing.slice(0, 12)) {
      fetchedMetaIdsRef.current.add(item.id);
      void props.api
        .getSaveMeta(item.id)
        .then((meta) => {
          if (alive && meta) {
            setLazyMeta((prev) => ({ ...prev, [item.id]: meta }));
          }
        })
        .catch(() => {});
    }
    return () => {
      alive = false;
    };
  }, [flyoutOpen, props.api, props.files, lazyMeta]);

  const read = async (more: boolean) => {
    if (reading) return;
    setReading(true);
    try {
      await (more ? props.onLoadMore() : props.onRefresh());
    } finally {
      setReading(false);
    }
  };

  const handleToggleExpand = (fileKey: string) => {
    setConfirmDeleteId(null);
    setExpandedKey((prev) => (prev === fileKey ? null : fileKey));
  };

  const handleRequestDelete = (saveId: string, fileKey: string) => {
    if (confirmDeleteId === saveId) {
      if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
      setConfirmDeleteId(null);
      props.onDelete(saveId, fileKey);
      return;
    }
    setConfirmDeleteId(saveId);
    if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
    confirmTimerRef.current = window.setTimeout(() => {
      setConfirmDeleteId((cur) => (cur === saveId ? null : cur));
    }, 3000);
  };

  const handleDeleteFile = async (fileKey: string, title: string, versionCount?: number, expectedLatestId?: string): Promise<boolean> => {
    const ok = await props.onDeleteFile(fileKey, title, versionCount, expectedLatestId);
    if (ok) {
      setConfirmDeleteId(null);
      setExpandedKey((prev) => (prev === fileKey ? null : prev));
    }
    return ok;
  };

  const filteredSaves = useMemo(() => {
    const list = props.files?.saves ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((file) => {
      const m = file.meta ?? lazyMeta[file.id];
      const hay = [
        file.name,
        m?.title,
        m?.titleUnicode,
        m?.artist,
        m?.artistUnicode,
        m?.creator,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [props.files, lazyMeta, query]);

  const usedBytes = props.files?.usedBytes ?? 0;
  const capBytes = props.files?.capBytes ?? 100 * 1048576;
  const quotaPct = capBytes > 0 ? Math.min(100, (usedBytes / capBytes) * 100) : 0;

  return (
    <div data-testid="cloud-history">
      <button
        ref={triggerRef}
        type="button"
        role="menuitem"
        aria-haspopup="true"
        aria-expanded={flyoutOpen}
        className={`flex h-9 w-full items-center gap-3 rounded-md px-3 text-left text-[13px] transition-colors cursor-pointer ${
          flyoutOpen ? 'bg-[#28243c] text-white' : 'text-zinc-200 hover:bg-[#28243c]'
        }`}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse') openFlyout();
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') scheduleClose();
        }}
        onClick={() => setFlyoutOpen((v) => !v)}
        data-testid="cloud-history-trigger"
      >
        <Cloud size={14} className="shrink-0 text-[#ff66ab]" />
        <span className="flex-1">云端图谱</span>
        {props.files?.saves.length ? (
          <span className="text-[11px] text-zinc-400">{props.files.saves.length}</span>
        ) : null}
        <ChevronRight size={14} className="shrink-0 text-zinc-400" />
      </button>

      {flyoutOpen &&
        createPortal(
          <div
            ref={flyoutRef}
            className="hsb-cloud-flyout"
            style={{ left: `${flyoutPos.left}px`, top: `${flyoutPos.top}px` }}
            data-editor-submenu="true"
            data-editor-modal="true"
            data-wheel-scroll
            data-testid="cloud-history-flyout"
            onPointerEnter={(e) => {
              if (e.pointerType === 'mouse') clearLeaveTimer();
            }}
            onPointerLeave={(e) => {
              if (e.pointerType === 'mouse') scheduleClose();
            }}
          >
            <div className="hsb-cloud-flyout-header">
              <div className="hsb-cloud-quota-row">
                <span className="shrink-0">
                  {props.files
                    ? `云端已用 ${(usedBytes / 1048576).toFixed(1)} / ${(capBytes / 1048576).toFixed(1)} MB`
                    : '读取中…'}
                </span>
                <div className="hsb-cloud-quota-bar" aria-hidden="true">
                  <div className="hsb-cloud-quota-fill" style={{ width: `${quotaPct}%` }} />
                </div>
                <button
                  type="button"
                  className="hsb-cloud-refresh-btn"
                  disabled={reading || props.busy}
                  onClick={() => void read(false)}
                  data-testid="cloud-history-refresh"
                >
                  <RefreshCw size={11} className={reading ? 'animate-spin' : ''} />
                  刷新
                </button>
              </div>

              <div className="hsb-cloud-search-box">
                <Search size={13} />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索已上传图谱（曲名 / 曲师 / 谱师）"
                  aria-label="搜索云端图谱"
                  data-testid="cloud-history-search"
                />
                {query && (
                  <button
                    type="button"
                    className="hsb-cloud-search-clear"
                    onClick={() => setQuery('')}
                    aria-label="清空搜索"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            </div>

            {props.error && <p className="px-3 pt-2 text-[11px] text-red-300">读取失败：{props.error}</p>}

            <div className="hsb-cloud-list">
              {props.files?.saves.length === 0 ? (
                <div className="hsb-cloud-empty" data-testid="cloud-history-empty">
                  还没有云端图谱——点击「保存到云端」后将出现在这里
                </div>
              ) : filteredSaves.length === 0 && props.files ? (
                <div className="hsb-cloud-empty">没有匹配的云端图谱</div>
              ) : (
                filteredSaves.map((file) => (
                  <CloudBeatmapCard
                    key={file.fileKey}
                    api={props.api}
                    userId={props.userId}
                    file={file}
                    meta={file.meta ?? lazyMeta[file.id] ?? null}
                    thumbCache={thumbCache}
                    expanded={expandedKey === file.fileKey}
                    busy={props.busy}
                    confirmDeleteId={confirmDeleteId}
                    onToggleExpand={handleToggleExpand}
                    onOpen={props.onOpen}
                    onRequestDelete={handleRequestDelete}
                    onDeleteFile={handleDeleteFile}
                  />
                ))
              )}

              {props.files?.nextCursor && (
                <button
                  type="button"
                  className="hsb-cloud-version-btn mt-1 justify-center text-zinc-400"
                  disabled={reading || props.busy}
                  onClick={() => void read(true)}
                  data-testid="cloud-history-more-files"
                >
                  {reading ? '正在读取…' : '加载更多图谱'}
                </button>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
