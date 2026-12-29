import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  MapPin,
  RefreshCw,
  Undo2,
  Wrench,
  X,
} from 'lucide-react';
import {
  AppSelect,
  Button,
  EmptyState,
  HsbCheckbox,
  HsbSwitch,
  SegmentedControl,
  StatusBadge,
} from '../components/ui';
import { formatEditorTimestamp } from '../lib/formatEditorTimestamp';
import type {
  MapsetBeatmapIssue,
  MapsetToolsApplyResult,
  MapsetToolsOperation,
  MapsetToolsPreview,
  MapsetToolsProposal,
  MapsetToolsRollbackToken,
  MapsetToolsGeneralSyncField,
  MapsetToolsMetadataSyncField,
} from './beatmap/mapsetToolsTypes';
import {
  clampMapsetToolsRect,
  computeResizedMapsetToolsRect,
  defaultMapsetToolsRect,
  type MapsetToolsRect,
  type MapsetToolsResizeEdge,
} from './mapsetToolsWindowLayout';
import './MapsetToolsDialog.css';

const RESIZE_EDGES: readonly MapsetToolsResizeEdge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
const DRAG_IGNORE_SELECTOR = 'button, a, input, select, textarea, [role="button"]';

export interface MapsetToolDifficultyItem {
  id: string;
  version: string;
  mode: number;
  isCurrent: boolean;
}

export interface MapsetToolsDialogProps {
  open: boolean;
  onClose: () => void;
  currentDifficultyVersion: string;
  difficulties: readonly MapsetToolDifficultyItem[];
  issues: readonly MapsetBeatmapIssue[];
  editMode: 'sound' | 'objects';
  selectedCount: number;
  liveReadOnly: boolean;
  editContextSignature?: string;
  onJumpToIssue: (timeMs: number, objectId?: string) => void;
  onSwitchToObjectsMode: () => boolean;
  onPreviewProposal: (proposal: MapsetToolsProposal) => Promise<MapsetToolsPreview>;
  onClearPreview?: () => void;
  onApplyProposal: (proposal: MapsetToolsProposal) => Promise<MapsetToolsApplyResult>;
  onRollbackEdit: (token: MapsetToolsRollbackToken) => Promise<{ ok: boolean; message: string }>;
}

type TabId = 'inspect' | 'sync';
type TargetMode = 'other' | 'all' | 'custom';

const SNAP_DIVISOR_CHOICES = [1, 2, 3, 4, 6, 8, 12, 16] as const;

const METADATA_FIELD_OPTIONS: readonly { field: MapsetToolsMetadataSyncField; label: string }[] = [
  { field: 'artist', label: 'Artist' },
  { field: 'artistUnicode', label: 'ArtistUnicode' },
  { field: 'title', label: 'Title' },
  { field: 'titleUnicode', label: 'TitleUnicode' },
  { field: 'creator', label: 'Creator' },
  { field: 'source', label: 'Source' },
  { field: 'tags', label: 'Tags' },
];

const GENERAL_FIELD_OPTIONS: readonly { field: MapsetToolsGeneralSyncField; label: string }[] = [
  { field: 'audioLeadIn', label: 'AudioLeadIn' },
  { field: 'previewTime', label: 'PreviewTime' },
  { field: 'stackLeniency', label: 'StackLeniency' },
  { field: 'sampleSet', label: 'SampleSet' },
  { field: 'sampleVolume', label: 'SampleVolume' },
  { field: 'countdown', label: 'Countdown' },
  { field: 'letterboxInBreaks', label: 'LetterboxInBreaks' },
  { field: 'widescreenStoryboard', label: 'WidescreenStoryboard' },
  { field: 'epilepsyWarning', label: 'EpilepsyWarning' },
  { field: 'samplesMatchPlaybackRate', label: 'SamplesMatchPlaybackRate' },
];

function issueBadgeTone(kind: MapsetBeatmapIssue['kind']): 'danger' | 'warning' {
  if (kind === 'missing-red-line' || kind === 'offscreen-objects') return 'danger';
  return 'warning';
}

function issueBadgeLabel(kind: MapsetBeatmapIssue['kind']): string {
  switch (kind) {
    case 'missing-red-line': return '红线';
    case 'offscreen-objects': return '出界';
    case 'overlapping-green-lines': return '绿线重叠';
    case 'overlapping-objects': return '叠物';
    case 'unsnapped-objects': return '脱拍';
  }
}

export function MapsetToolsDialog({
  open,
  onClose,
  currentDifficultyVersion,
  difficulties,
  issues,
  editMode,
  selectedCount,
  liveReadOnly,
  editContextSignature,
  onJumpToIssue,
  onSwitchToObjectsMode,
  onPreviewProposal,
  onClearPreview,
  onApplyProposal,
  onRollbackEdit,
}: MapsetToolsDialogProps) {
  const [tab, setTab] = useState<TabId>('inspect');
  const [collapsed, setCollapsed] = useState(false);
  const [rect, setRect] = useState<MapsetToolsRect>(() =>
    defaultMapsetToolsRect(
      typeof window !== 'undefined' ? window.innerWidth : 1280,
      typeof window !== 'undefined' ? window.innerHeight : 800,
    ),
  );
  const rectRef = useRef(rect);
  const collapsedRef = useRef(collapsed);
  const pointerCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    rectRef.current = rect;
  }, [rect]);

  useEffect(() => {
    collapsedRef.current = collapsed;
  }, [collapsed]);

  // Tab 1: Snap 选项
  const [snapScope, setSnapScope] = useState<'all' | 'selected'>('all');
  const [snapDivisors, setSnapDivisors] = useState<number[]>([4, 3]);
  const [includeSliderTails, setIncludeSliderTails] = useState(true);
  const [includeSpinnerEnds, setIncludeSpinnerEnds] = useState(true);

  // Tab 2: 跨难度同步选项
  const currentDiff = useMemo(() => difficulties.find((d) => d.isCurrent), [difficulties]);
  const [sourceDiffId, setSourceDiffId] = useState<string>(currentDiff?.id ?? '');
  const [targetMode, setTargetMode] = useState<TargetMode>('other');
  const [customTargetIds, setCustomTargetIds] = useState<string[]>([]);

  const [doSyncColours, setDoSyncColours] = useState(true);
  const [includeSliderColours, setIncludeSliderColours] = useState(true);
  const [doSyncMetadata, setDoSyncMetadata] = useState(false);
  const [metadataFields, setMetadataFields] = useState<MapsetToolsMetadataSyncField[]>(['source', 'tags']);
  const [doSyncGeneral, setDoSyncGeneral] = useState(false);
  const [generalFields, setGeneralFields] = useState<MapsetToolsGeneralSyncField[]>(['audioLeadIn', 'previewTime', 'stackLeniency']);
  const [doSyncBackground, setDoSyncBackground] = useState(false);
  const [doCopyHitsounds, setDoCopyHitsounds] = useState(false);
  const [hsIncludeTiming, setHsIncludeTiming] = useState(true);
  const [hsIncludeObjects, setHsIncludeObjects] = useState(true);
  const [hsOverwrite, setHsOverwrite] = useState(false);

  // 预览 / 应用 / 撤销状态
  const [busy, setBusy] = useState(false);
  const [activeProposal, setActiveProposal] = useState<MapsetToolsProposal | null>(null);
  const [preview, setPreview] = useState<MapsetToolsPreview | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [appliedInfo, setAppliedInfo] = useState<{ summary: string; token?: MapsetToolsRollbackToken } | null>(null);

  const wasOpenRef = useRef(false);
  const prevEditContextRef = useRef('');
  const previewSeqRef = useRef(0);
  const pendingRepreviewRef = useRef<MapsetToolsProposal | null>(null);
  const onClearPreviewRef = useRef(onClearPreview);
  const onPreviewProposalRef = useRef(onPreviewProposal);
  useEffect(() => {
    onClearPreviewRef.current = onClearPreview;
    onPreviewProposalRef.current = onPreviewProposal;
  }, [onClearPreview, onPreviewProposal]);
  const runPreview = useCallback(async (proposal: MapsetToolsProposal) => {
    const seq = ++previewSeqRef.current;
    setBusy(true);
    setApplyError(null);
    setAppliedInfo(null);
    try {
      const nextPreview = await onPreviewProposalRef.current(proposal);
      if (seq !== previewSeqRef.current) return;
      setActiveProposal(proposal);
      setPreview(nextPreview);
    } catch (err) {
      if (seq !== previewSeqRef.current) return;
      setApplyError(err instanceof Error ? err.message : '预览失败');
    } finally {
      if (seq === previewSeqRef.current) setBusy(false);
    }
  }, []);
  const editContextKey = `${currentDiff?.id ?? ''}|${currentDifficultyVersion}|${editMode}|${selectedCount}|${liveReadOnly}|${editContextSignature ?? ''}`;
  useEffect(() => {
    const opened = open && !wasOpenRef.current;
    const closed = !open && wasOpenRef.current;
    wasOpenRef.current = open;
    if (closed) {
      previewSeqRef.current += 1;
      pendingRepreviewRef.current = null;
      setBusy(false);
      onClearPreviewRef.current?.();
      return;
    }
    if (!opened) return;
    prevEditContextRef.current = editContextKey;
    previewSeqRef.current += 1;
    pendingRepreviewRef.current = null;
    setBusy(false);
    setCollapsed(false);
    setSourceDiffId(currentDiff?.id ?? difficulties[0]?.id ?? '');
    setPreview(null);
    setActiveProposal(null);
    setApplyError(null);
    setAppliedInfo(null);
    onClearPreviewRef.current?.();
  }, [open, currentDiff?.id, difficulties, editContextKey]);

  useEffect(() => {
    if (!open) return;
    if (prevEditContextRef.current === editContextKey) return;
    prevEditContextRef.current = editContextKey;
    previewSeqRef.current += 1;
    setBusy(false);
    setPreview(null);
    setActiveProposal(null);
    setApplyError(null);
    onClearPreviewRef.current?.();
    const pending = pendingRepreviewRef.current;
    if (editMode === 'objects' && pending) {
      pendingRepreviewRef.current = null;
      void runPreview(pending);
    }
  }, [open, editMode, editContextKey, runPreview]);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth <= 0 || window.innerHeight <= 0) return;
      setRect((prev) =>
        clampMapsetToolsRect(prev, window.innerWidth, window.innerHeight, collapsedRef.current),
      );
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!open) {
      pointerCleanupRef.current?.();
      pointerCleanupRef.current = null;
    }
  }, [open]);

  useEffect(() => () => {
    pointerCleanupRef.current?.();
    pointerCleanupRef.current = null;
    previewSeqRef.current += 1;
    pendingRepreviewRef.current = null;
    onClearPreviewRef.current?.();
  }, []);

  if (!open) return null;

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      setRect((curr) => clampMapsetToolsRect(curr, window.innerWidth, window.innerHeight, next));
      return next;
    });
  };

  const startPointerInteraction = (
    e: ReactPointerEvent<HTMLElement>,
    onMove: (startRect: MapsetToolsRect, dx: number, dy: number) => void,
  ) => {
    if (e.button !== 0) return;
    pointerCleanupRef.current?.();
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const activePointerId = e.pointerId;
    const startRect = rectRef.current;
    const handleMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== activePointerId) return;
      onMove(startRect, moveEvent.clientX - startX, moveEvent.clientY - startY);
    };
    const handleEnd = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== activePointerId) return;
      cleanup();
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleEnd);
      window.removeEventListener('pointercancel', handleEnd);
      if (pointerCleanupRef.current === cleanup) {
        pointerCleanupRef.current = null;
      }
    };
    pointerCleanupRef.current = cleanup;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleEnd);
    window.addEventListener('pointercancel', handleEnd);
  };

  const handleHeaderPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.target instanceof Element && e.target.closest(DRAG_IGNORE_SELECTOR)) return;
    startPointerInteraction(e, (startRect, dx, dy) => {
      setRect(
        clampMapsetToolsRect(
          { ...startRect, x: startRect.x + dx, y: startRect.y + dy },
          window.innerWidth,
          window.innerHeight,
          collapsedRef.current,
        ),
      );
    });
  };

  const handleResizePointerDown = (edge: MapsetToolsResizeEdge, e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    startPointerInteraction(e, (startRect, dx, dy) => {
      setRect(
        computeResizedMapsetToolsRect(
          startRect,
          edge,
          dx,
          dy,
          window.innerWidth,
          window.innerHeight,
        ),
      );
    });
  };

  const hasMultipleDiffs = difficulties.length >= 2;
  const effectiveSource = difficulties.some((d) => d.id === sourceDiffId)
    ? sourceDiffId
    : (currentDiff?.id ?? difficulties[0]?.id ?? '');
  const hasOverlappingGreenLines = issues.some((i) => i.kind === 'overlapping-green-lines');

  const clearPreview = () => {
    previewSeqRef.current += 1;
    pendingRepreviewRef.current = null;
    setBusy(false);
    setPreview(null);
    setActiveProposal(null);
    setApplyError(null);
    onClearPreviewRef.current?.();
  };

  const runApply = async () => {
    if (!activeProposal) return;
    setBusy(true);
    setApplyError(null);
    try {
      const res = await onApplyProposal(activeProposal);
      if (!res.ok) {
        setApplyError(res.error);
        return;
      }
      previewSeqRef.current += 1;
      pendingRepreviewRef.current = null;
      setAppliedInfo({ summary: res.summary, token: res.rollbackToken });
      setPreview(null);
      setActiveProposal(null);
      onClearPreviewRef.current?.();
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : '应用失败');
    } finally {
      setBusy(false);
    }
  };

  const runRollback = async () => {
    if (!appliedInfo?.token) return;
    setBusy(true);
    setApplyError(null);
    try {
      const res = await onRollbackEdit(appliedInfo.token);
      if (!res.ok) {
        setApplyError(res.message);
        return;
      }
      setAppliedInfo({ summary: res.message });
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : '撤销失败');
    } finally {
      setBusy(false);
    }
  };

  const buildFixGreenLinesProposal = (): MapsetToolsProposal => ({
    id: `mt_gl_${Date.now().toString(36)}`,
    title: '清理重叠绿线',
    summary: ['合并当前难度同一时刻重叠的继承控制点'],
    operations: [{ op: 'fix_issues', issueKinds: ['overlapping_green_lines'], targetDifficulties: 'current' }],
  });

  const buildSnapProposal = (): MapsetToolsProposal => ({
    id: `mt_snap_${Date.now().toString(36)}`,
    title: '一键对齐节拍（Snap）',
    summary: [`按 ${snapDivisors.map((d) => `1/${d}`).join('、')} 对齐${snapScope === 'selected' ? '当前选中物件' : '当前难度全部物件'}`],
    operations: [
      {
        op: 'snap_objects',
        targetDifficulties: 'current',
        target: snapScope === 'selected' ? { kind: 'selected' } : { kind: 'all' },
        divisors: snapDivisors,
        includeSliderTails,
        includeSpinnerEnds,
      },
    ],
  });

  const buildSyncProposal = (): MapsetToolsProposal | null => {
    const validCustomTargets = customTargetIds.filter((id) => difficulties.some((d) => d.id === id));
    const targetDifficulties: 'other' | 'all' | string[] =
      targetMode === 'all' ? 'all' : targetMode === 'other' ? 'other' : validCustomTargets;
    if (targetMode === 'custom' && validCustomTargets.length === 0) {
      setApplyError('请至少勾选一个目标难度');
      return null;
    }

    const operations: MapsetToolsOperation[] = [];
    const summary: string[] = [];
    if (doSyncColours) {
      operations.push({
        op: 'sync_colours',
        sourceDifficulty: effectiveSource || undefined,
        targetDifficulties,
        includeSliderColours,
      });
      summary.push('同步 Combo 颜色');
    }
    if (doSyncMetadata && metadataFields.length > 0) {
      operations.push({
        op: 'sync_metadata',
        sourceDifficulty: effectiveSource || undefined,
        targetDifficulties,
        fields: metadataFields,
      });
      summary.push(`同步元数据（${metadataFields.length} 项）`);
    }
    if (doSyncGeneral && generalFields.length > 0) {
      operations.push({
        op: 'sync_general',
        sourceDifficulty: effectiveSource || undefined,
        targetDifficulties,
        fields: generalFields,
      });
      summary.push(`同步常规设置（${generalFields.length} 项）`);
    }
    if (doSyncBackground) {
      operations.push({
        op: 'sync_background',
        sourceDifficulty: effectiveSource || undefined,
        targetDifficulties,
      });
      summary.push('同步背景图');
    }
    if (doCopyHitsounds && (hsIncludeTiming || hsIncludeObjects)) {
      operations.push({
        op: 'copy_hitsounds',
        sourceDifficulty: effectiveSource || undefined,
        targetDifficulties,
        includeTimingPoints: hsIncludeTiming,
        includeObjects: hsIncludeObjects,
        overwriteExisting: hsOverwrite,
      });
      summary.push('跨难度复制音效');
    }

    if (operations.length === 0) {
      setApplyError('请至少勾选一项要执行的同步操作');
      return null;
    }
    return {
      id: `mt_sync_${Date.now().toString(36)}`,
      title: '跨难度同步与批处理',
      summary,
      operations,
    };
  };

  return (
    <section
      className={`hsb-mt-window${collapsed ? ' is-collapsed' : ''}`}
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: collapsed ? 'auto' : rect.h,
      }}
      role="dialog"
      aria-modal="false"
      aria-label="图集工具与自检"
      data-wheel-scroll=""
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        if (e.target instanceof HTMLElement && e.target.closest('[data-hsb-select-content], select')) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        className="hsb-mt-head"
        onPointerDown={handleHeaderPointerDown}
        onDoubleClick={(e) => {
          if (e.target instanceof Element && e.target.closest(DRAG_IGNORE_SELECTOR)) return;
          toggleCollapsed();
        }}
      >
        <div className="hsb-mt-title-group">
          <Wrench size={16} className="hsb-mt-title-icon" />
          <div className="hsb-mt-title-text">
            <h2 className="hsb-mt-title">图集工具与自检</h2>
            <p className="hsb-mt-subtitle">
              当前难度：{currentDifficultyVersion || '当前难度'} · 共 {difficulties.length} 个难度
            </p>
          </div>
        </div>
        <div className="hsb-mt-head-actions">
          {collapsed && (
            <StatusBadge tone={issues.length === 0 ? 'success' : 'warning'} size="sm">
              {issues.length === 0 ? '无问题' : `${issues.length} 类问题`}
            </StatusBadge>
          )}
          <button
            type="button"
            className="hsb-mt-icon-btn"
            aria-label={collapsed ? '展开图集工具与自检' : '折叠图集工具与自检'}
            aria-expanded={!collapsed}
            onClick={toggleCollapsed}
          >
            {collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </button>
          <button
            type="button"
            className="hsb-mt-icon-btn"
            aria-label="关闭图集工具与自检"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {!collapsed && (
        <>
          <div className="hsb-mt-tabs">
          <SegmentedControl<TabId>
            value={tab}
            onValueChange={(next) => {
              setTab(next);
              clearPreview();
            }}
            fullWidth
            options={[
              { value: 'inspect', label: `谱面自检与修复${issues.length > 0 ? ` (${issues.length})` : ''}` },
              { value: 'sync', label: '跨难度同步与批处理' },
            ]}
          />
        </div>

        <div className="hsb-mt-body osu-scroll">
          {liveReadOnly && (
            <div className="hsb-mt-readonly">
              <AlertTriangle size={15} />
              <span>当前处于协同直播观看只读模式，仅可查看自检结果，无法执行修复或同步写入。</span>
            </div>
          )}

          {tab === 'inspect' ? (
            <>
              <div className="hsb-mt-section">
                <div className="hsb-mt-section-head">
                  <h3 className="hsb-mt-section-title">当前难度实时自检</h3>
                  <StatusBadge tone={issues.length === 0 ? 'success' : 'warning'} size="sm">
                    {issues.length === 0 ? '未发现问题' : `${issues.length} 类问题`}
                  </StatusBadge>
                </div>
                {issues.length === 0 ? (
                  <EmptyState
                    icon={<CheckCircle2 size={22} />}
                    title="谱面很干净"
                    description="未检测到绿线重叠、超屏物件、叠物、缺少红线或脱拍问题。"
                  />
                ) : (
                  <div className="hsb-mt-issue-list">
                    {issues.map((issue) => (
                      <div key={issue.signature} className="hsb-mt-issue-row">
                        <div className="hsb-mt-issue-info">
                          <StatusBadge tone={issueBadgeTone(issue.kind)} size="sm">
                            {issueBadgeLabel(issue.kind)}
                          </StatusBadge>
                          <span>{issue.summary}</span>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={(e) => {
                            onJumpToIssue(issue.firstTimeMs, issue.firstObjectId);
                            e.currentTarget.blur();
                          }}
                        >
                          <MapPin size={12} />
                          <span>{formatEditorTimestamp(issue.firstTimeMs)}</span>
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="hsb-mt-section">
                <div className="hsb-mt-section-head">
                  <h3 className="hsb-mt-section-title">清理重叠绿线</h3>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || liveReadOnly || !hasOverlappingGreenLines}
                    onClick={() => void runPreview(buildFixGreenLinesProposal())}
                  >
                    预览清理
                  </Button>
                </div>
                <p className="hsb-mt-subtitle">合并同一时刻（≤ 0.5ms）重复堆叠的继承控制点，避免 SV / 音效组冲突。</p>
              </div>

              <div className="hsb-mt-section">
                <div className="hsb-mt-section-head">
                  <h3 className="hsb-mt-section-title">一键对齐节拍（Snap）</h3>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || liveReadOnly || snapDivisors.length === 0 || (snapScope === 'selected' && selectedCount === 0)}
                    onClick={() => void runPreview(buildSnapProposal())}
                  >
                    预览对齐
                  </Button>
                </div>
                <div className="hsb-mt-grid">
                  <div className="hsb-mt-field-label">
                    <span>作用范围</span>
                    <SegmentedControl<'all' | 'selected'>
                      value={snapScope}
                      onValueChange={(next) => {
                        setSnapScope(next);
                        clearPreview();
                      }}
                      size="sm"
                      options={[
                        { value: 'all', label: '全部物件' },
                        { value: 'selected', label: `当前选中 (${selectedCount})`, disabled: selectedCount === 0 },
                      ]}
                    />
                  </div>
                  <div className="hsb-mt-field-label">
                    <span>目标拍分（至少选 1 项）</span>
                    <div className="hsb-mt-divisor-pills">
                      {SNAP_DIVISOR_CHOICES.map((d) => {
                        const active = snapDivisors.includes(d);
                        return (
                          <button
                            key={d}
                            type="button"
                            className={`hsb-mt-pill${active ? ' is-active' : ''}`}
                            onClick={() => {
                              clearPreview();
                              setSnapDivisors((prev) =>
                                prev.includes(d)
                                  ? prev.length > 1 ? prev.filter((x) => x !== d) : prev
                                  : [...prev, d].sort((a, b) => a - b),
                              );
                            }}
                          >
                            1/{d}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
                <div className="hsb-mt-switch-row">
                  <span>包含滑条尾（调整滑条长度以贴齐节拍）</span>
                  <HsbSwitch
                    size="sm"
                    checked={includeSliderTails}
                    onCheckedChange={(v) => {
                      setIncludeSliderTails(v);
                      clearPreview();
                    }}
                  />
                </div>
                <div className="hsb-mt-switch-row">
                  <span>包含转盘结束时间</span>
                  <HsbSwitch
                    size="sm"
                    checked={includeSpinnerEnds}
                    onCheckedChange={(v) => {
                      setIncludeSpinnerEnds(v);
                      clearPreview();
                    }}
                  />
                </div>
                {editMode === 'sound' && (
                  <div className="hsb-mt-blocked">
                    <span>当前为「音效专注模式」，执行 Snap 对齐前需要切至「物件编辑模式」。</span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={liveReadOnly}
                      onClick={() => {
                        if (activeProposal) {
                          pendingRepreviewRef.current = activeProposal;
                        }
                        onSwitchToObjectsMode();
                      }}
                    >
                      切到物件编辑模式
                    </Button>
                  </div>
                )}
              </div>
            </>
          ) : !hasMultipleDiffs ? (
            <EmptyState
              icon={<RefreshCw size={22} />}
              title="当前图集只有 1 个难度"
              description="导入包含多个难度的 .osz 或新建难度后，即可在这里跨难度同步颜色、元数据、常规设置、背景和音效。"
            />
          ) : (
            <>
              <div className="hsb-mt-section">
                <div className="hsb-mt-grid">
                  <label className="hsb-mt-field-label">
                    <span>源难度（以该难度为准）</span>
                    <AppSelect
                      value={effectiveSource}
                      onChange={(e) => {
                        setSourceDiffId(e.target.value);
                        clearPreview();
                      }}
                    >
                      {difficulties.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.version}{d.isCurrent ? ' (当前)' : ''}
                        </option>
                      ))}
                    </AppSelect>
                  </label>
                  <div className="hsb-mt-field-label">
                    <span>目标难度</span>
                    <SegmentedControl<TargetMode>
                      value={targetMode}
                      onValueChange={(next) => {
                        setTargetMode(next);
                        clearPreview();
                      }}
                      size="sm"
                      options={[
                        { value: 'other', label: '其他全部' },
                        { value: 'all', label: '全部难度' },
                        { value: 'custom', label: '指定难度' },
                      ]}
                    />
                  </div>
                </div>
                {targetMode === 'custom' && (
                  <div className="hsb-mt-checks">
                    {difficulties.map((d) => (
                      <label key={d.id} className="hsb-mt-check-item">
                        <HsbCheckbox
                          checked={customTargetIds.includes(d.id)}
                          onCheckedChange={(checked) => {
                            clearPreview();
                            setCustomTargetIds((prev) =>
                              checked ? (prev.includes(d.id) ? prev : [...prev, d.id]) : prev.filter((id) => id !== d.id),
                            );
                          }}
                        />
                        <span>{d.version}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div className="hsb-mt-section">
                <label className="hsb-mt-check-item">
                  <HsbCheckbox
                    checked={doSyncColours}
                    onCheckedChange={(v) => { setDoSyncColours(v); clearPreview(); }}
                  />
                  <strong>同步 Combo 颜色</strong>
                </label>
                {doSyncColours && (
                  <div className="hsb-mt-switch-row">
                    <span>同时同步滑条轨道色 / 边框色</span>
                    <HsbSwitch size="sm" checked={includeSliderColours} onCheckedChange={(v) => { setIncludeSliderColours(v); clearPreview(); }} />
                  </div>
                )}
              </div>

              <div className="hsb-mt-section">
                <label className="hsb-mt-check-item">
                  <HsbCheckbox
                    checked={doSyncMetadata}
                    onCheckedChange={(v) => { setDoSyncMetadata(v); clearPreview(); }}
                  />
                  <strong>同步元数据（Metadata）</strong>
                </label>
                {doSyncMetadata && (
                  <div className="hsb-mt-checks">
                    {METADATA_FIELD_OPTIONS.map((opt) => (
                      <label key={opt.field} className="hsb-mt-check-item">
                        <HsbCheckbox
                          checked={metadataFields.includes(opt.field)}
                          onCheckedChange={(checked) => {
                            clearPreview();
                            setMetadataFields((prev) =>
                              checked ? [...prev, opt.field] : prev.filter((f) => f !== opt.field),
                            );
                          }}
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div className="hsb-mt-section">
                <label className="hsb-mt-check-item">
                  <HsbCheckbox
                    checked={doSyncGeneral}
                    onCheckedChange={(v) => { setDoSyncGeneral(v); clearPreview(); }}
                  />
                  <strong>同步常规设置（General）</strong>
                </label>
                {doSyncGeneral && (
                  <div className="hsb-mt-checks">
                    {GENERAL_FIELD_OPTIONS.map((opt) => (
                      <label key={opt.field} className="hsb-mt-check-item">
                        <HsbCheckbox
                          checked={generalFields.includes(opt.field)}
                          onCheckedChange={(checked) => {
                            clearPreview();
                            setGeneralFields((prev) =>
                              checked ? [...prev, opt.field] : prev.filter((f) => f !== opt.field),
                            );
                          }}
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div className="hsb-mt-section">
                <label className="hsb-mt-check-item">
                  <HsbCheckbox
                    checked={doSyncBackground}
                    onCheckedChange={(v) => { setDoSyncBackground(v); clearPreview(); }}
                  />
                  <strong>同步背景图</strong>
                </label>
              </div>

              <div className="hsb-mt-section">
                <label className="hsb-mt-check-item">
                  <HsbCheckbox
                    checked={doCopyHitsounds}
                    onCheckedChange={(v) => { setDoCopyHitsounds(v); clearPreview(); }}
                  />
                  <strong>跨难度复制音效</strong>
                </label>
                {doCopyHitsounds && (
                  <>
                    <div className="hsb-mt-switch-row">
                      <span>包含绿线音效组与音量</span>
                      <HsbSwitch size="sm" checked={hsIncludeTiming} onCheckedChange={(v) => { setHsIncludeTiming(v); clearPreview(); }} />
                    </div>
                    <div className="hsb-mt-switch-row">
                      <span>包含物件打击音效</span>
                      <HsbSwitch size="sm" checked={hsIncludeObjects} onCheckedChange={(v) => { setHsIncludeObjects(v); clearPreview(); }} />
                    </div>
                    <div className="hsb-mt-switch-row">
                      <span>覆盖目标难度已有音效</span>
                      <HsbSwitch size="sm" checked={hsOverwrite} onCheckedChange={(v) => { setHsOverwrite(v); clearPreview(); }} />
                    </div>
                  </>
                )}
              </div>
            </>
          )}

          {applyError && (
            <div className="hsb-mt-blocked" role="alert">
              <span>{applyError}</span>
            </div>
          )}

          {preview && activeProposal && (
            <div className="hsb-mt-preview-box">
              <div className="hsb-mt-section-head">
                <h3 className="hsb-mt-section-title">预览：{activeProposal.title}</h3>
                <StatusBadge tone={preview.canApply ? 'accent' : 'danger'} size="sm">
                  {preview.canApply ? '可应用' : '暂不可应用'}
                </StatusBadge>
              </div>
              {preview.affectedDifficulties.length > 0 ? (
                <ul className="hsb-mt-preview-list">
                  {preview.affectedDifficulties.map((d) => (
                    <li key={d.id}>
                      「{d.version}」{d.isRaw ? '（原文安全同步）' : ''}{d.changes.join('、')}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="hsb-mt-subtitle">没有检测到需要修改的内容。</p>
              )}
              {preview.warnings.length > 0 && (
                <div className="hsb-mt-warn">{preview.warnings.join('；')}</div>
              )}
              {preview.blockedMessage && (
                <div className="hsb-mt-blocked">
                  <span>{preview.blockedMessage}</span>
                  {preview.blockedReason === 'sound_mode_locked' && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={liveReadOnly}
                      onClick={() => {
                        if (editMode === 'objects') {
                          void runPreview(activeProposal);
                        } else {
                          pendingRepreviewRef.current = activeProposal;
                          onSwitchToObjectsMode();
                        }
                      }}
                    >
                      切到物件编辑模式
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}

          {appliedInfo && (
            <div className="hsb-mt-result">
              <span>{appliedInfo.summary}</span>
              {appliedInfo.token && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void runRollback()}>
                  <Undo2 size={12} />
                  <span>撤销本次修改</span>
                </Button>
              )}
            </div>
          )}
        </div>

        <div className="hsb-mt-foot">
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
          <div className="hsb-mt-foot-actions">
            {tab === 'sync' && hasMultipleDiffs && (
              <Button
                variant="outline"
                disabled={busy || liveReadOnly}
                onClick={() => {
                  const p = buildSyncProposal();
                  if (p) void runPreview(p);
                }}
              >
                预览变更
              </Button>
            )}
            {preview && activeProposal && (
              <Button variant="outline" disabled={busy} onClick={clearPreview}>
                取消预览
              </Button>
            )}
            {preview?.canApply && activeProposal && (
              <Button disabled={busy || liveReadOnly} onClick={() => void runApply()}>
                <Check size={14} />
                <span>{busy ? '应用中…' : '确认应用'}</span>
              </Button>
            )}
          </div>
        </div>
        {RESIZE_EDGES.map((edge) => (
          <div
            key={edge}
            className={`hsb-mt-resize-handle hsb-mt-resize-${edge}`}
            data-edge={edge}
            aria-hidden="true"
            onPointerDown={(e) => handleResizePointerDown(edge, e)}
          />
        ))}
        </>
      )}
    </section>
  );
}
