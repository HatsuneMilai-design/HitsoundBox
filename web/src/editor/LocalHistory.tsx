import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, HardDrive, Music2, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { StatusBadge } from '@/components/ui';
import type { LocalProjectSummary } from './useProjectOps';
import './CloudHistory.css';

export interface LocalHistoryProps {
  label?: string;
  projects: readonly LocalProjectSummary[] | null;
  currentProjectId: string | null;
  busy: boolean;
  error: string | null;
  loadThumb: (projectId: string) => Promise<Blob | null>;
  onRefresh: () => Promise<void>;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  onClearOthers?: () => Promise<unknown> | void;
}

const FLYOUT_WIDTH = 460;
const FLYOUT_GAP = 6;
const HOVER_GRACE_MS = 160;

function formatUpdatedAt(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function statusMeta(
  status: LocalProjectSummary['status'],
  isCurrent: boolean,
): { label: string; tone: 'accent' | 'warning' | 'info' | 'success' } {
  if (isCurrent) return { label: '当前', tone: 'accent' };
  switch (status) {
    case 'unsaved':
      return { label: '未保存', tone: 'warning' };
    case 'saved':
      return { label: '已存本机', tone: 'info' };
    case 'cloud':
      return { label: '已同步云端', tone: 'success' };
  }
}

interface LocalProjectCardProps {
  title: string;
  project: LocalProjectSummary;
  isCurrent: boolean;
  busy: boolean;
  confirmingDelete: boolean;
  loadThumb: (projectId: string) => Promise<Blob | null>;
  onOpen: (id: string) => void;
  onRequestDelete: (id: string) => void;
}

function LocalProjectCard({
  title,
  project,
  isCurrent,
  busy,
  confirmingDelete,
  loadThumb,
  onOpen,
  onRequestDelete,
}: LocalProjectCardProps) {
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let objectUrl: string | null = null;
    void loadThumb(project.id)
      .then((blob) => {
        if (!alive || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setThumbUrl(objectUrl);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [loadThumb, project.id]);

  const badge = statusMeta(project.status, isCurrent);
  const canOpen = !isCurrent && !busy;

  return (
    <div className="hsb-cloud-set-block" data-testid="local-history-item">
      <div className="hsb-cloud-set-row">
        <div
          role="button"
          tabIndex={canOpen ? 0 : -1}
          aria-disabled={!canOpen}
          className={`hsb-cloud-set-card ${isCurrent ? 'is-expanded' : ''} ${canOpen ? '' : 'opacity-80'}`}
          onClick={() => {
            if (canOpen) onOpen(project.id);
          }}
          onKeyDown={(e) => {
            if (canOpen && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              onOpen(project.id);
            }
          }}
        >
          <div className="hsb-cloud-thumb">
            {thumbUrl ? (
              <img src={thumbUrl} alt="" loading="lazy" decoding="async" />
            ) : (
              <Music2 size={18} className="text-zinc-500" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0 flex-1 py-0.5 pr-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[12.5px] font-medium text-zinc-100" title={project.name}>
                {project.name}
              </span>
              <StatusBadge tone={badge.tone} size="sm" className="shrink-0">
                {badge.label}
              </StatusBadge>
            </div>
            <div className="mt-1 flex items-center gap-2 text-[11px] text-zinc-400 tabular-nums">
              <span>{formatUpdatedAt(project.updatedAt)}</span>
            </div>
          </div>
        </div>

        <button
          type="button"
          className={`ml-1 inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
            confirmingDelete
              ? 'border-red-400/70 bg-red-500/20 text-red-200 hover:bg-red-500/30'
              : 'border-[#312d4c] bg-[#1b192e] text-zinc-400 hover:border-red-400/50 hover:bg-red-500/10 hover:text-red-200'
          }`}
          disabled={isCurrent || busy}
          title={isCurrent ? '当前正在编辑中，请先切换其他图谱后再删除' : confirmingDelete ? '再次点击确认删除' : `删除此${title}`}
          aria-label={confirmingDelete ? `确认删除 ${project.name}` : `删除 ${project.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onRequestDelete(project.id);
          }}
          data-testid="local-history-delete"
        >
          {confirmingDelete ? (
            <span>确认删除?</span>
          ) : (
            <Trash2 size={13} aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
}

export function LocalHistory(props: LocalHistoryProps) {
  const title = props.label ?? '本地图谱';
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const flyoutRef = useRef<HTMLDivElement | null>(null);
  const leaveTimerRef = useRef<number | null>(null);
  const confirmTimerRef = useRef<number | null>(null);
  const hoverOpenedRef = useRef(false);
  const [flyoutOpen, setFlyoutOpen] = useState(false);
  const [flyoutPos, setFlyoutPos] = useState<{ left: number; top: number; maxHeight: number }>({
    left: 0,
    top: 0,
    maxHeight: 620,
  });
  const [query, setQuery] = useState('');
  const [reading, setReading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const clearLeaveTimer = () => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  };

  const openFlyout = () => {
    clearLeaveTimer();
    hoverOpenedRef.current = true;
    setFlyoutOpen(true);
  };

  const scheduleClose = () => {
    clearLeaveTimer();
    leaveTimerRef.current = window.setTimeout(() => {
      hoverOpenedRef.current = false;
      setFlyoutOpen(false);
      setConfirmDeleteId(null);
    }, HOVER_GRACE_MS);
  };

  useEffect(() => {
    return () => {
      clearLeaveTimer();
      if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
    };
  }, []);

  useLayoutEffect(() => {
    if (!flyoutOpen) return;
    const updatePosition = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const triggerRect = trigger.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(FLYOUT_WIDTH, vw - 24);
      let left = triggerRect.right + FLYOUT_GAP;
      if (left + width > vw - 12) {
        left = Math.max(12, triggerRect.left - width - FLYOUT_GAP);
      }
      const maxViewportHeight = Math.max(160, Math.min(620, vh - 24));
      const measuredHeight = flyoutRef.current?.offsetHeight || 0;
      const estimatedHeight = measuredHeight > 0 ? Math.min(measuredHeight, maxViewportHeight) : maxViewportHeight;
      const desiredTop = Math.max(12, triggerRect.top - 8);
      const top = Math.min(desiredTop, Math.max(12, vh - 12 - estimatedHeight));
      const maxHeight = Math.max(160, Math.min(620, vh - 12 - top));
      setFlyoutPos({ left, top, maxHeight });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    return () => window.removeEventListener('resize', updatePosition);
  }, [flyoutOpen, props.projects?.length, query]);

  const { onRefresh } = props;
  useEffect(() => {
    if (!flyoutOpen) return;
    void onRefresh();
  }, [flyoutOpen, onRefresh]);

  const handleRefresh = async () => {
    if (reading || clearing) return;
    setReading(true);
    try {
      await props.onRefresh();
    } finally {
      setReading(false);
    }
  };

  const handleClearOthers = async () => {
    if (!props.onClearOthers || clearing || reading || props.busy) return;
    setClearing(true);
    try {
      await props.onClearOthers();
    } finally {
      setClearing(false);
    }
  };

  const handleRequestDelete = (id: string) => {
    if (confirmDeleteId === id) {
      if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
      setConfirmDeleteId(null);
      props.onDelete(id);
      return;
    }
    setConfirmDeleteId(id);
    if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
    confirmTimerRef.current = window.setTimeout(() => {
      setConfirmDeleteId((cur) => (cur === id ? null : cur));
    }, 3000);
  };

  const otherCount = useMemo(
    () => (props.projects ?? []).filter((item) => item.id !== props.currentProjectId).length,
    [props.projects, props.currentProjectId],
  );

  const filtered = useMemo(() => {
    const list = props.projects ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((item) => item.name.toLowerCase().includes(q));
  }, [props.projects, query]);

  return (
    <div data-testid="local-history">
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
        onClick={() => {
          if (hoverOpenedRef.current && flyoutOpen) {
            hoverOpenedRef.current = false;
            return;
          }
          hoverOpenedRef.current = false;
          setFlyoutOpen((v) => !v);
        }}
        data-testid="local-history-trigger"
      >
        <HardDrive size={14} className="shrink-0 text-[#ff66ab]" />
        <span className="flex-1">{title}</span>
        {props.projects?.length ? (
          <span className="text-[11px] text-zinc-400">{props.projects.length}</span>
        ) : null}
        <ChevronRight size={14} className="shrink-0 text-zinc-400" />
      </button>

      {flyoutOpen &&
        createPortal(
          <div
            ref={flyoutRef}
            className="hsb-cloud-flyout"
            style={{ left: `${flyoutPos.left}px`, top: `${flyoutPos.top}px`, maxHeight: `${flyoutPos.maxHeight}px` }}
            data-editor-submenu="true"
            data-editor-modal="true"
            data-wheel-scroll
            data-testid="local-history-flyout"
            onPointerEnter={(e) => {
              if (e.pointerType === 'mouse') clearLeaveTimer();
            }}
            onPointerLeave={(e) => {
              if (e.pointerType === 'mouse') scheduleClose();
            }}
          >
            <div className="hsb-cloud-flyout-header">
              <div className="hsb-cloud-quota-row">
                <span className="flex-1">
                  {props.projects ? `共 ${props.projects.length} 个${title}` : '读取中…'}
                </span>
                {props.onClearOthers && (
                  <button
                    type="button"
                    className="hsb-cloud-refresh-btn hover:!border-red-400/60 hover:!bg-red-500/15 hover:!text-red-200"
                    disabled={clearing || reading || props.busy || otherCount === 0}
                    title={otherCount === 0 ? '没有可清理的其它图谱' : `清空除当前编辑外的所有${title}`}
                    onClick={() => void handleClearOthers()}
                    data-testid="local-history-clear-others"
                  >
                    <Trash2 size={11} aria-hidden="true" />
                    清空其它
                  </button>
                )}
                <button
                  type="button"
                  className="hsb-cloud-refresh-btn"
                  disabled={reading || clearing || props.busy}
                  onClick={() => void handleRefresh()}
                  data-testid="local-history-refresh"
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
                  placeholder={`搜索${title}名称`}
                  aria-label={`搜索${title}`}
                  data-testid="local-history-search"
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
              {props.projects?.length === 0 ? (
                <div className="hsb-cloud-empty" data-testid="local-history-empty">
                  还没有{title}——导入或编辑谱面后会自动缓存在这里
                </div>
              ) : filtered.length === 0 && props.projects ? (
                <div className="hsb-cloud-empty">没有匹配的{title}</div>
              ) : (
                filtered.map((project) => (
                  <LocalProjectCard
                    key={project.id}
                    title={title}
                    project={project}
                    isCurrent={project.id === props.currentProjectId}
                    busy={props.busy || clearing}
                    confirmingDelete={confirmDeleteId === project.id}
                    loadThumb={props.loadThumb}
                    onOpen={props.onOpen}
                    onRequestDelete={handleRequestDelete}
                  />
                ))
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
