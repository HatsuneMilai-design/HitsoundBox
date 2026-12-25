import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  MapPin,
  RefreshCw,
  Undo2,
  Wrench,
  X,
} from 'lucide-react';
import type { MascotBeatmapIssue } from '../components/mascot/mascotTypes';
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
  MascotEditApplyResult,
  MascotEditOperation,
  MascotEditPreview,
  MascotEditProposal,
  MascotEditRollbackToken,
  MascotGeneralSyncField,
  MascotMetadataSyncField,
} from './beatmap/mascotEditTypes';
import './MapsetToolsDialog.css';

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
  issues: readonly MascotBeatmapIssue[];
  editMode: 'sound' | 'objects';
  selectedCount: number;
  liveReadOnly: boolean;
  onJumpToIssue: (timeMs: number, objectId?: string) => void;
  onSwitchToObjectsMode: () => boolean;
  onPreviewProposal: (proposal: MascotEditProposal) => Promise<MascotEditPreview>;
  onApplyProposal: (proposal: MascotEditProposal) => Promise<MascotEditApplyResult>;
  onRollbackEdit: (token: MascotEditRollbackToken) => Promise<{ ok: boolean; message: string }>;
}

type TabId = 'inspect' | 'sync';
type TargetMode = 'other' | 'all' | 'custom';

const SNAP_DIVISOR_CHOICES = [1, 2, 3, 4, 6, 8, 12, 16] as const;

const METADATA_FIELD_OPTIONS: readonly { field: MascotMetadataSyncField; label: string }[] = [
  { field: 'artist', label: 'Artist' },
  { field: 'artistUnicode', label: 'ArtistUnicode' },
  { field: 'title', label: 'Title' },
  { field: 'titleUnicode', label: 'TitleUnicode' },
  { field: 'creator', label: 'Creator' },
  { field: 'source', label: 'Source' },
  { field: 'tags', label: 'Tags' },
];

const GENERAL_FIELD_OPTIONS: readonly { field: MascotGeneralSyncField; label: string }[] = [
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

function issueBadgeTone(kind: MascotBeatmapIssue['kind']): 'danger' | 'warning' {
  if (kind === 'missing-red-line' || kind === 'offscreen-objects') return 'danger';
  return 'warning';
}

function issueBadgeLabel(kind: MascotBeatmapIssue['kind']): string {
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
  onJumpToIssue,
  onSwitchToObjectsMode,
  onPreviewProposal,
  onApplyProposal,
  onRollbackEdit,
}: MapsetToolsDialogProps) {
  const [tab, setTab] = useState<TabId>('inspect');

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
  const [metadataFields, setMetadataFields] = useState<MascotMetadataSyncField[]>(['source', 'tags']);
  const [doSyncGeneral, setDoSyncGeneral] = useState(false);
  const [generalFields, setGeneralFields] = useState<MascotGeneralSyncField[]>(['audioLeadIn', 'previewTime', 'stackLeniency']);
  const [doSyncBackground, setDoSyncBackground] = useState(false);
  const [doCopyHitsounds, setDoCopyHitsounds] = useState(false);
  const [hsIncludeTiming, setHsIncludeTiming] = useState(true);
  const [hsIncludeObjects, setHsIncludeObjects] = useState(true);
  const [hsOverwrite, setHsOverwrite] = useState(false);

  // 预览 / 应用 / 撤销状态
  const [busy, setBusy] = useState(false);
  const [activeProposal, setActiveProposal] = useState<MascotEditProposal | null>(null);
  const [preview, setPreview] = useState<MascotEditPreview | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [appliedInfo, setAppliedInfo] = useState<{ summary: string; token?: MascotEditRollbackToken } | null>(null);

  const wasOpenRef = useRef(false);
  useEffect(() => {
    const opened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!opened) return;
    setSourceDiffId(currentDiff?.id ?? difficulties[0]?.id ?? '');
    setPreview(null);
    setActiveProposal(null);
    setApplyError(null);
    setAppliedInfo(null);
  }, [open, currentDiff?.id, difficulties]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  const hasMultipleDiffs = difficulties.length >= 2;
  const effectiveSource = sourceDiffId || currentDiff?.id || '';
  const hasOverlappingGreenLines = issues.some((i) => i.kind === 'overlapping-green-lines');

  const clearPreview = () => {
    setPreview(null);
    setActiveProposal(null);
    setApplyError(null);
  };

  const runPreview = async (proposal: MascotEditProposal) => {
    setBusy(true);
    setApplyError(null);
    setAppliedInfo(null);
    try {
      const nextPreview = await onPreviewProposal(proposal);
      setActiveProposal(proposal);
      setPreview(nextPreview);
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : '预览失败');
    } finally {
      setBusy(false);
    }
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
      setAppliedInfo({ summary: res.summary, token: res.rollbackToken });
      setPreview(null);
      setActiveProposal(null);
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

  const buildFixGreenLinesProposal = (): MascotEditProposal => ({
    id: `mt_gl_${Date.now().toString(36)}`,
    title: '清理重叠绿线',
    summary: ['合并当前难度同一时刻重叠的继承控制点'],
    operations: [{ op: 'fix_issues', issueKinds: ['overlapping_green_lines'], targetDifficulties: 'current' }],
  });

  const buildSnapProposal = (): MascotEditProposal => ({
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

  const buildSyncProposal = (): MascotEditProposal | null => {
    const targetDifficulties: 'other' | 'all' | string[] =
      targetMode === 'all' ? 'all' : targetMode === 'other' ? 'other' : customTargetIds;
    if (targetMode === 'custom' && customTargetIds.length === 0) {
      setApplyError('请至少勾选一个目标难度');
      return null;
    }

    const operations: MascotEditOperation[] = [];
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
    <div
      className="hsb-mt-backdrop"
      data-editor-modal="true"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="hsb-mt-dialog" role="dialog" aria-modal="true" aria-label="图集工具与自检">
        <div className="hsb-mt-head">
          <div className="hsb-mt-title-group">
            <Wrench size={18} className="hsb-mt-title-icon" />
            <div>
              <h2 className="hsb-mt-title">图集工具与自检</h2>
              <p className="hsb-mt-subtitle">
                当前难度：{currentDifficultyVersion || '当前难度'} · 共 {difficulties.length} 个难度
              </p>
            </div>
          </div>
          <button type="button" className="hsb-mt-close" aria-label="关闭图集工具与自检" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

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
                          onClick={() => {
                            onJumpToIssue(issue.firstTimeMs, issue.firstObjectId);
                            onClose();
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
                        if (onSwitchToObjectsMode() && activeProposal) {
                          void runPreview(activeProposal);
                        }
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
                        if (onSwitchToObjectsMode()) void runPreview(activeProposal);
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
            {preview?.canApply && activeProposal && (
              <Button disabled={busy || liveReadOnly} onClick={() => void runApply()}>
                <Check size={14} />
                <span>{busy ? '应用中…' : '确认应用'}</span>
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
