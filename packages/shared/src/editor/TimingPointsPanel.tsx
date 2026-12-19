// 可停靠 / 浮出的时间点（红绿线）管理面板（参考 osu! stable F6）：
// - 列表：筛选（全部 / 红线 / 绿线）、单击选中（支持 Ctrl / Shift 多选）、双击跳时间、实时高亮当前播放头生效红/绿线；
// - 详情区：单选完整编辑红/绿线（时间、类型互转、BPM/拍号/忽略首小节线、SV 滑条速度、音效组/序号/音量、Kiai）；
// - 批量区：多选时统一修改 SV、音效组、序号、音量、Kiai 与时间偏移 ±ms；
// - 底栏：谱面预览点（PreviewTime）查看 / 设为当前时间 / 跳转 / 清除。

import { useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Crosshair, Plus, RotateCcw, Trash2 } from 'lucide-react';
import {
  EmptyState,
  HsbSlider,
  HsbSwitch,
  SampleSetPicker,
  SegmentedControl,
} from '../components/ui';
import { CommitNumberInput, DecimalCommitInput } from './CommitNumberInput';
import { formatTime } from './core/formatTime';
import {
  bpmFromBeatLength,
  buildBatchTimingUpdate,
  buildTimeOffsetUpdate,
  buildTimingListItems,
  buildTimingPointUpdate,
  buildToggleInheritedRow,
  clampBpm,
  clampMeter,
  clampSv,
  computeTimingBatchSummary,
  reconcileTimingSelection,
  resolveTimingSelectionClick,
  selectAllVisibleTimings,
  svFromBeatLength,
  type TimingBatchPatch,
  type TimingFilter,
  type TimingLinkedObjectLike,
  type TimingListItem,
  type TimingObjectTimeChange,
  type TimingPointRowLike,
  type TimingSampleSet,
  type TimingSinglePatch,
} from './timing/timingPanelModel';
import { TimingAnalyzerPanel } from './timing/TimingAnalyzerPanel';
import type { AnalyzerAudioBufferLike } from './timing/timingAnalyzerTypes';

export interface AddTimingOptions {
  bpm?: number;
  preserveSv?: boolean;
  label?: string;
}

export interface TimingPointsPanelProps {
  visible: boolean;
  rows: readonly TimingPointRowLike[];
  hitObjects?: readonly TimingLinkedObjectLike[];
  usedIndices: readonly number[];
  previewTime: number;
  getCurrentTimeMs: () => number;
  onSeekToTime: (timeMs: number) => void;
  onAddTiming: (kind: 'red' | 'green', timeMs: number, options?: AddTimingOptions) => TimingPointRowLike | null | void;
  onRemoveTimings: (rows: readonly TimingPointRowLike[]) => void;
  onUpdateTimings: (
    updates: readonly { before: TimingPointRowLike; after: TimingPointRowLike }[],
    label: string,
    objectChanges?: readonly TimingObjectTimeChange[],
  ) => void;
  onDragBegin: (label: string) => void;
  onDragEnd: () => void;
  onSetPreviewTime: (timeMs: number) => void;
  getAudioBuffer?: () => AnalyzerAudioBufferLike | null;
  audioGeneration?: number;
  audioOffsetMs?: number;
  readOnly?: boolean;
  getActiveSvAt?: (timeMs: number) => number;
}

type TimingPanelTab = 'points' | 'analyzer';

const TAB_OPTIONS: readonly { value: TimingPanelTab; label: string; 'data-testid': string }[] = [
  { value: 'points', label: '时间点', 'data-testid': 'tp-tab-points' },
  { value: 'analyzer', label: '测速分析', 'data-testid': 'tp-tab-analyzer' },
];

const BANK_SHORT: Record<TimingSampleSet, string> = { normal: 'N', soft: 'S', drum: 'D' };
const METER_PRESETS = [3, 4, 5, 6, 7] as const;

const FILTER_OPTIONS: readonly { value: TimingFilter; label: string; 'data-testid': string }[] = [
  { value: 'all', label: '全部', 'data-testid': 'tp-filter-all' },
  { value: 'red', label: '红线', 'data-testid': 'tp-filter-red' },
  { value: 'green', label: '绿线', 'data-testid': 'tp-filter-green' },
];

const KIND_OPTIONS: readonly { value: 'red' | 'green'; label: string; 'data-testid': string }[] = [
  { value: 'red', label: '红线 (非继承)', 'data-testid': 'tp-kind-red' },
  { value: 'green', label: '绿线 (继承)', 'data-testid': 'tp-kind-green' },
];

const inputCls =
  'h-7 rounded-[7px] border border-[#2b2842] bg-[#1b192e] px-2 text-[11px] tabular-nums text-zinc-100 outline-hidden [appearance:textfield] focus:border-[#ff66ab] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none';

const subtleBtnCls =
  'inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-[7px] border border-[#2b2842] bg-[#1b192e] px-2 text-[11px] text-zinc-200 transition-colors hover:border-[#3c375b] hover:bg-[#25223c] hover:text-white disabled:cursor-not-allowed disabled:opacity-40';

/** Items are sorted red-first at equal times. Keep the first red and last green. */
function buildActiveLookup(items: readonly TimingListItem[]) {
  const reds: TimingListItem[] = [];
  const effects: TimingListItem[] = [];
  for (const item of items) {
    if (item.kind === 'red' && reds.at(-1)?.row.time !== item.row.time) reds.push(item);
    if (effects.at(-1)?.row.time !== item.row.time) effects.push(item);
    else if (item.kind === 'green') effects[effects.length - 1] = item;
  }
  function at(list: TimingListItem[], time: number) {
    if (!Number.isFinite(time)) return null;
    let lo = 0, hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (list[mid].row.time <= time) lo = mid + 1;
      else hi = mid;
    }
    return list[Math.max(0, lo - 1)]?.id ?? null;
  }
  return (time: number) => ({ red: at(reds, time), effect: at(effects, time) });
}

function buildRowIdMap(
  rows: readonly TimingPointRowLike[],
  updates: readonly { before: TimingPointRowLike; after: TimingPointRowLike }[],
): Map<string, string> {
  const beforeItems = buildTimingListItems(rows, 'all');
  const idByBeforeRow = new Map<TimingPointRowLike, string>();
  for (const item of beforeItems) idByBeforeRow.set(item.row, item.id);

  const afterByBefore = new Map<TimingPointRowLike, TimingPointRowLike>();
  for (const u of updates) afterByBefore.set(u.before, u.after);

  const nextRows = rows.map((r) => afterByBefore.get(r) ?? r);
  const afterItems = buildTimingListItems(nextRows, 'all');
  const idByNextRow = new Map<TimingPointRowLike, string>();
  for (const item of afterItems) idByNextRow.set(item.row, item.id);

  const remap = new Map<string, string>();
  for (const u of updates) {
    const oldId = idByBeforeRow.get(u.before);
    const newId = idByNextRow.get(u.after);
    if (oldId && newId) remap.set(oldId, newId);
  }
  return remap;
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function TimingPointsPanel(props: TimingPointsPanelProps) {
  const {
    visible,
    rows,
    hitObjects,
    usedIndices,
    previewTime,
    getCurrentTimeMs,
    onSeekToTime,
    onAddTiming,
    onRemoveTimings,
    onUpdateTimings,
    onDragBegin,
    onDragEnd,
    onSetPreviewTime,
    getAudioBuffer,
    audioGeneration,
    audioOffsetMs,
    readOnly,
  } = props;

  const [activeTab, setActiveTab] = useState<TimingPanelTab>('points');
  const [filter, setFilter] = useState<TimingFilter>('all');
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [offsetDelta, setOffsetDelta] = useState<number>(0);
  const [activeIds, setActiveIds] = useState<{ red: string | null; effect: string | null }>({ red: null, effect: null });

  const pendingRemapRef = useRef<Map<string, string> | null>(null);
  const pendingSelectRowRef = useRef<TimingPointRowLike | null>(null);
  const getCurrentTimeRef = useRef(getCurrentTimeMs);
  useEffect(() => {
    getCurrentTimeRef.current = getCurrentTimeMs;
  }, [getCurrentTimeMs]);

  const allItems = useMemo(() => buildTimingListItems(rows, 'all'), [rows]);
  const visibleItems = useMemo(() => filter === 'all' ? allItems : allItems.filter(item => item.kind === filter), [allItems, filter]);
  const activeAt = useMemo(() => buildActiveLookup(allItems), [allItems]);

  // 仅在面板可见时低频检查当前播放头命中的红/绿线；仅在命中 ID 真正改变时触发重渲染。
  useEffect(() => {
    if (!visible || activeTab !== 'points') return;
    const sync = () => {
      const next = activeAt(getCurrentTimeRef.current());
      setActiveIds((prev) => (prev.red === next.red && prev.effect === next.effect ? prev : next));
    };
    sync();
    const timer = window.setInterval(sync, 120);
    return () => window.clearInterval(timer);
  }, [visible, activeTab, activeAt]);

  // 同步外部/内部变更后的选区（含重排 ID 重映射与新增自动选中）。
  useEffect(() => {
    if (pendingSelectRowRef.current) {
      const targetRow = pendingSelectRowRef.current;
      pendingSelectRowRef.current = null;
      const hit = allItems.find((item) => item.row === targetRow);
      if (hit) {
        setSelectedIds(new Set([hit.id]));
        setAnchorId(hit.id);
        return;
      }
    }
    const remap = pendingRemapRef.current ?? undefined;
    pendingRemapRef.current = null;
    setSelectedIds((prev) => {
      const next = reconcileTimingSelection(allItems, prev, remap);
      if (next.size === prev.size && [...next].every((id) => prev.has(id))) return prev;
      return next;
    });
    if (anchorId && remap?.has(anchorId)) {
      setAnchorId(remap.get(anchorId) ?? null);
    }
  }, [allItems, anchorId]);

  const selectedItems = useMemo(
    () => visibleItems.filter((item) => selectedIds.has(item.id)),
    [visibleItems, selectedIds],
  );
  const selectedRows = useMemo(() => selectedItems.map((item) => item.row), [selectedItems]);
  const singleItem: TimingListItem | null = selectedItems.length === 1 ? selectedItems[0] : null;
  const batchSummary = useMemo(
    () => (selectedRows.length >= 2 ? computeTimingBatchSummary(selectedRows) : null),
    [selectedRows],
  );

  const indexChips = useMemo(
    () => [0, ...usedIndices.filter((i) => i > 0)],
    [usedIndices],
  );

  const commitUpdates = (
    updates: readonly { before: TimingPointRowLike; after: TimingPointRowLike }[],
    label: string,
    objectChanges?: readonly TimingObjectTimeChange[],
  ) => {
    if (readOnly) return;
    if (updates.length === 0 && (!objectChanges || objectChanges.length === 0)) return;
    pendingRemapRef.current = updates.length > 0 ? buildRowIdMap(rows, updates) : null;
    onUpdateTimings(updates, label, objectChanges);
  };

  const applySinglePatch = (patch: TimingSinglePatch, label: string) => {
    if (!singleItem) return;
    const upd = buildTimingPointUpdate(singleItem.row, patch);
    if (upd) commitUpdates([upd], label);
  };

  const applyBatchPatch = (patch: TimingBatchPatch, label: string) => {
    if (selectedRows.length < 2) return;
    const updates = buildBatchTimingUpdate(selectedRows, patch);
    if (updates.length > 0) commitUpdates(updates, label);
  };

  const handleToggleKind = (nextKind: 'red' | 'green') => {
    if (!singleItem) return;
    const toRed = nextKind === 'red';
    if (toRed === singleItem.row.uninherited) return;
    const fallbackRed = allItems.find((item) => item.kind === 'red' && item.row.time <= singleItem.row.time)
      ?? allItems.find((item) => item.kind === 'red');
    const fallbackBpm = fallbackRed?.bpm ?? 120;
    const fallbackMeter = fallbackRed?.meter ?? 4;
    const upd = buildToggleInheritedRow(singleItem.row, toRed, fallbackBpm, fallbackMeter);
    commitUpdates([upd], toRed ? '转为红线' : '转为绿线');
  };

  const handleAdd = (kind: 'red' | 'green') => {
    if (readOnly) return;
    if (filter !== 'all' && filter !== kind) setFilter('all');
    const created = onAddTiming(kind, Math.round(getCurrentTimeRef.current()));
    if (created) pendingSelectRowRef.current = created;
  };

  const handleRowClick = (item: TimingListItem, e: React.MouseEvent<HTMLButtonElement>) => {
    const visibleIds = visibleItems.map((it) => it.id);
    const next = resolveTimingSelectionClick(visibleIds, selectedIds, anchorId, item.id, {
      ctrl: e.ctrlKey || e.metaKey,
      shift: e.shiftKey,
    });
    setSelectedIds(next.selected);
    setAnchorId(next.anchorId);
  };

  const handlePanelKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (activeTab !== 'points' || isEditableKeyboardTarget(e.target)) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      e.stopPropagation();
      const next = selectAllVisibleTimings(visibleItems.map((it) => it.id));
      setSelectedIds(next.selected);
      setAnchorId(next.anchorId);
      return;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'Delete' || e.key === 'Backspace')) {
      if (!readOnly && selectedRows.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        onRemoveTimings(selectedRows);
      }
    }
  };

  const singleRow = singleItem?.row ?? null;
  const singleBpm = singleRow?.uninherited ? clampBpm(bpmFromBeatLength(singleRow.beatLength)) : 120;
  const singleSv = singleRow && !singleRow.uninherited ? svFromBeatLength(singleRow.beatLength) : 1;
  const singleKiai = singleRow ? (singleRow.effects & 1) !== 0 : false;
  const singleOmitBar = singleRow ? (singleRow.effects & 8) !== 0 : false;

  return (
    <div
      tabIndex={-1}
      onKeyDown={handlePanelKeyDown}
      className="@container flex min-h-0 flex-1 flex-col text-xs outline-none"
      data-testid="timing-points-panel"
    >
      {/* 顶层 Tab 切换：时间点 / 测速分析 */}
      <div className="flex items-center justify-between gap-2 border-b border-[#28243c] bg-[#12101e] px-3 py-1.5">
        <SegmentedControl
          size="sm"
          value={activeTab}
          onValueChange={setActiveTab}
          options={TAB_OPTIONS}
          ariaLabel="时间点面板视图"
          data-testid="tp-panel-tabs"
        />
        {activeTab === 'analyzer' && (
          <span className="text-[10px] text-zinc-500">BPM · Offset</span>
        )}
      </div>

      {activeTab === 'analyzer' ? (
        <TimingAnalyzerPanel
          visible={visible}
          rows={rows}
          hitObjects={hitObjects}
          selectedRedRow={singleItem?.kind === 'red' ? singleItem.row : null}
          getAudioBuffer={getAudioBuffer}
          audioGeneration={audioGeneration}
          audioOffsetMs={audioOffsetMs}
          readOnly={readOnly}
          onAddRedTiming={(timeMs, bpm, preserveSv) => {
            if (readOnly) return;
            if (filter !== 'all' && filter !== 'red') setFilter('all');
            const created = onAddTiming('red', timeMs, {
              bpm,
              preserveSv,
              label: '应用测速结果',
            });
            if (created) pendingSelectRowRef.current = created;
            return created;
          }}
          onUpdateRedTiming={(updates, label, objectChanges) => {
            commitUpdates(updates, label, objectChanges);
          }}
        />
      ) : (
        <>
          {/* 顶部工具栏：筛选 + 增删 */}
          <div className="flex flex-wrap items-center gap-1.5 border-b border-[#28243c] px-3 py-2">
        <SegmentedControl
          size="sm"
          value={filter}
          onValueChange={setFilter}
          options={FILTER_OPTIONS}
          ariaLabel="时间点筛选"
          data-testid="tp-panel-filter"
        />
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            className={`${subtleBtnCls} border-[#ff6666]/35 text-[#ffb3b3] hover:border-[#ff6666]/70 hover:bg-[#ff6666]/15`}
            disabled={readOnly}
            onClick={() => handleAdd('red')}
            title="在当前播放时间添加红线"
            data-testid="tp-panel-add-red"
          >
            <Plus size={12} aria-hidden="true" />
            红线
          </button>
          <button
            type="button"
            className={`${subtleBtnCls} border-[#66cc66]/35 text-[#b6f2b6] hover:border-[#66cc66]/70 hover:bg-[#66cc66]/15`}
            disabled={readOnly}
            onClick={() => handleAdd('green')}
            title="在当前播放时间添加绿线"
            data-testid="tp-panel-add-green"
          >
            <Plus size={12} aria-hidden="true" />
            绿线
          </button>
          <button
            type="button"
            className={`${subtleBtnCls} hover:border-[#ff6b6b]/60 hover:bg-[#ff6b6b]/15 hover:text-[#ff9b9b]`}
            disabled={readOnly || selectedRows.length === 0}
            onClick={() => onRemoveTimings(selectedRows)}
            title="删除选中的红/绿线（Delete，Ctrl+Z 撤销）"
            data-testid="tp-panel-delete"
          >
            <Trash2 size={12} aria-hidden="true" />
            删除{selectedRows.length > 1 ? ` (${selectedRows.length})` : ''}
          </button>
        </div>
      </div>

      {/* 主体：窄屏上下堆叠，宽屏（≥520px）左右分栏 */}
      <div className="flex min-h-0 flex-1 flex-col @min-[520px]:flex-row">
        {/* 红绿线列表 */}
        <div
          className="osu-scroll flex min-h-0 flex-[1_1_48%] flex-col gap-0.5 overflow-y-auto border-b border-[#28243c] p-2 @min-[520px]:w-[48%] @min-[520px]:flex-none @min-[520px]:border-b-0 @min-[520px]:border-r"
          data-testid="tp-panel-list"
        >
          {visibleItems.length === 0 ? (
            <EmptyState
              icon={<Clock size={18} aria-hidden="true" />}
              title={rows.length === 0 ? '暂无时间点' : '当前筛选无匹配时间点'}
              description={rows.length === 0 ? '点击上方「+ 红线」或「+ 绿线」添加第一条控制点。' : '切换筛选条件或添加新控制点。'}
              className="py-6"
              data-testid="tp-panel-empty"
            />
          ) : (
            visibleItems.map((item) => {
              const selected = selectedIds.has(item.id);
              const isRed = item.kind === 'red';
              const isActiveRed = item.id === activeIds.red;
              const isActiveEffect = item.id === activeIds.effect;
              const accent = isRed ? '#ff6666' : '#66cc66';
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={(e) => handleRowClick(item, e)}
                  onDoubleClick={() => onSeekToTime(item.row.time)}
                  aria-selected={selected}
                  data-testid={`tp-panel-row-${item.id}`}
                  title="单击选中（Ctrl/Shift 多选），双击跳到该时间"
                  className={`flex w-full cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5 text-left transition-colors ${
                    selected
                      ? 'border-[#ff66ab]/70 bg-[#ff66ab]/14 text-zinc-100'
                      : isActiveRed || isActiveEffect
                        ? 'border-[#3c375b] bg-[#1c192d] text-zinc-100 hover:bg-[#231f38]'
                        : 'border-transparent bg-transparent text-zinc-300 hover:bg-[#1b182b]'
                  }`}
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{
                      background: accent,
                      boxShadow: isActiveRed || isActiveEffect ? `0 0 8px ${accent}` : undefined,
                    }}
                  />
                  <span className="w-[70px] shrink-0 font-mono text-[11px] tabular-nums text-zinc-200">
                    {formatTime(item.row.time)}
                  </span>
                  <span
                    className="min-w-0 flex-1 truncate font-medium tabular-nums"
                    style={{ color: isRed ? '#ffb3b3' : '#a8e6a8' }}
                  >
                    {isRed
                      ? `${Number((item.bpm ?? 60).toFixed(2))} BPM · ${item.meter}/4`
                      : `${(item.sv ?? 1).toFixed(2)}×`}
                  </span>
                  <span className="shrink-0 text-[10px] tabular-nums text-zinc-500">
                    {BANK_SHORT[item.row.sampleSet]}#{item.row.sampleIndex} · {item.row.volume}%
                  </span>
                  {item.kiai && (
                    <span className="shrink-0 rounded bg-[#ffaa33]/20 px-1 text-[9px] font-semibold text-[#ffcc66]" title="Kiai Time">
                      K
                    </span>
                  )}
                  {(isActiveRed || isActiveEffect) && (
                    <span
                      className="shrink-0 rounded bg-[#ff66ab]/20 px-1 text-[9px] font-medium text-[#ff9cc8]"
                      title="当前播放头正在生效"
                    >
                      生效
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>

        {/* 右侧 / 下方：详情 / 批量编辑区 */}
        <div
          className="osu-scroll flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3"
          data-testid="tp-panel-detail"
        >
          {singleItem && singleRow ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SegmentedControl
                  size="sm"
                  disabled={readOnly}
                  value={singleItem.kind}
                  onValueChange={handleToggleKind}
                  options={KIND_OPTIONS}
                  ariaLabel="控制点类型"
                  data-testid="tp-detail-kind"
                />
                <span className="text-[10px] text-zinc-500">单条编辑</span>
              </div>

              {/* 时间 (ms) */}
              <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                <span className="text-[11px] text-zinc-400">时间 (ms)</span>
                <div className="flex items-center gap-1.5">
                  <DecimalCommitInput
                    disabled={readOnly}
                    value={singleRow.time}
                    decimals={2}
                    step="any"
                    className={`${inputCls} min-w-0 flex-1`}
                    data-testid="tp-detail-time"
                    onCommit={(time) => applySinglePatch({ time }, '修改时间点时刻')}
                  />
                  <button
                    type="button"
                    className={subtleBtnCls}
                    title="对齐当前播放时间"
                    data-testid="tp-detail-use-current-time"
                    disabled={readOnly}
                    onClick={() => applySinglePatch({ time: Math.round(getCurrentTimeRef.current()) }, '对齐当前时间')}
                  >
                    <Crosshair size={11} aria-hidden="true" />
                    当前
                  </button>
                  <button
                    type="button"
                    className={subtleBtnCls}
                    title="跳转时间轴到此位置"
                    data-testid="tp-detail-jump"
                    onClick={() => onSeekToTime(singleRow.time)}
                  >
                    跳转
                  </button>
                </div>
              </div>

              {/* 红线专属：BPM / 拍号 / 忽略首小节线 */}
              {singleRow.uninherited ? (
                <>
                  <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                    <span className="text-[11px] text-zinc-400">BPM</span>
                    <div className="flex items-center gap-1.5">
                      <DecimalCommitInput
                        disabled={readOnly}
                        value={singleBpm}
                        decimals={3}
                        min={1}
                        max={10000}
                        step="any"
                        className={`${inputCls} min-w-0 flex-1`}
                        data-testid="tp-detail-bpm"
                        onCommit={(bpm) => applySinglePatch({ bpm }, '修改 BPM')}
                      />
                      <button
                        type="button"
                        className={subtleBtnCls}
                        title="BPM 减半"
                        data-testid="tp-detail-bpm-half"
                        disabled={readOnly}
                        onClick={() => applySinglePatch({ bpm: clampBpm(singleBpm / 2) }, 'BPM 减半')}
                      >
                        ÷2
                      </button>
                      <button
                        type="button"
                        className={subtleBtnCls}
                        title="BPM 加倍"
                        data-testid="tp-detail-bpm-double"
                        disabled={readOnly}
                        onClick={() => applySinglePatch({ bpm: clampBpm(singleBpm * 2) }, 'BPM 加倍')}
                      >
                        ×2
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                    <span className="text-[11px] text-zinc-400">拍号</span>
                    <div className="flex flex-wrap items-center gap-1">
                      {METER_PRESETS.map((m) => (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={singleRow.meter === m}
                          data-testid={`tp-detail-meter-${m}`}
                          className={`h-6 cursor-pointer rounded-[6px] border px-2 text-[11px] tabular-nums transition-colors ${
                            singleRow.meter === m
                              ? 'border-[#ff6666] bg-[#ff6666]/20 text-[#ffb3b3]'
                              : 'border-[#2b2842] bg-[#1b192e] text-zinc-300 hover:bg-[#25223c]'
                          }`}
                          disabled={readOnly}
                          onClick={() => applySinglePatch({ meter: m }, '修改拍号')}
                        >
                          {m}/4
                        </button>
                      ))}
                      <CommitNumberInput
                        disabled={readOnly}
                        min={1}
                        max={16}
                        value={singleRow.meter}
                        className={`${inputCls} h-6 w-12 text-center`}
                        title="自定义拍号分子 (1-16)"
                        data-testid="tp-detail-meter-input"
                        onCommit={(m) => applySinglePatch({ meter: clampMeter(m) }, '修改拍号')}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                    <span className="text-[11px] text-zinc-400">首小节线</span>
                    <label className="flex cursor-pointer items-center gap-2 text-[11px] text-zinc-300">
                      <HsbSwitch
                        disabled={readOnly}
                        size="sm"
                        checked={singleOmitBar}
                        data-testid="tp-detail-omit-bar"
                        onCheckedChange={(checked) => applySinglePatch({ omitFirstBarLine: checked }, '切换忽略首小节线')}
                      />
                      <span>忽略第一条小节线 (Omit First Bar Line)</span>
                    </label>
                  </div>
                </>
              ) : (
                /* 绿线专属：滑条速度 SV */
                <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                  <span className="text-[11px] text-zinc-400">滑条速度</span>
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center gap-2">
                      <HsbSlider
                        disabled={readOnly}
                        size="compact"
                        min={0.1}
                        max={10}
                        step={0.01}
                        wheelStep={0.05}
                        bipolar={false}
                        value={singleSv}
                        className="min-w-0 flex-1"
                        data-testid="tp-detail-sv-slider"
                        onPointerDown={readOnly ? undefined : () => onDragBegin('修改滑条速度')}
                        onPointerUp={onDragEnd}
                        onValueChange={(sv) => applySinglePatch({ sv }, '修改滑条速度')}
                      />
                      <DecimalCommitInput
                        disabled={readOnly}
                        value={singleSv}
                        decimals={2}
                        min={0.1}
                        max={10}
                        step={0.05}
                        className={`${inputCls} w-16 text-center`}
                        data-testid="tp-detail-sv-input"
                        onCommit={(sv) => applySinglePatch({ sv: clampSv(sv) }, '修改滑条速度')}
                      />
                      <button
                        type="button"
                        className={subtleBtnCls}
                        title="重置为 1.00×"
                        data-testid="tp-detail-sv-reset"
                        disabled={readOnly}
                        onClick={() => applySinglePatch({ sv: 1 }, '重置滑条速度')}
                      >
                        <RotateCcw size={11} aria-hidden="true" />
                        1.0×
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* 通用：音效组 / 序号 / 音量 / Kiai */}
              <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                <span className="text-[11px] text-zinc-400">音效组</span>
                <SampleSetPicker
                  disabled={readOnly}
                  size="sm"
                  value={singleRow.sampleSet}
                  onValueChange={(sampleSet) => applySinglePatch({ sampleSet }, '修改时间点音效组')}
                  testIdPrefix="tp-detail-bank"
                />
              </div>

              <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                <span className="text-[11px] text-zinc-400">序号</span>
                <div className="flex flex-wrap items-center gap-1">
                  {indexChips.map((idx) => (
                    <button
                      key={idx}
                      type="button"
                      aria-pressed={singleRow.sampleIndex === idx}
                      data-testid={`tp-detail-index-chip-${idx}`}
                      className={`h-6 cursor-pointer rounded-[6px] border px-2 text-[11px] tabular-nums transition-colors ${
                        singleRow.sampleIndex === idx
                          ? 'border-[#ff66ab] bg-[#ff66ab]/20 text-[#ff9cc8]'
                          : 'border-[#2b2842] bg-[#1b192e] text-zinc-300 hover:bg-[#25223c]'
                      }`}
                      disabled={readOnly}
                      onClick={() => applySinglePatch({ sampleIndex: idx }, '修改时间点序号')}
                    >
                      {idx === 0 ? '默认' : idx}
                    </button>
                  ))}
                  <CommitNumberInput
                    disabled={readOnly}
                    min={0}
                    value={singleRow.sampleIndex}
                    className={`${inputCls} h-6 w-14 text-center`}
                    data-testid="tp-detail-index-input"
                    onCommit={(idx) => applySinglePatch({ sampleIndex: Math.max(0, idx) }, '修改时间点序号')}
                  />
                </div>
              </div>

              <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                <span className="text-[11px] text-zinc-400">音量</span>
                <div className="flex items-center gap-2">
                  <HsbSlider
                    disabled={readOnly}
                    size="compact"
                    min={5}
                    max={100}
                    step={1}
                    wheelStep={5}
                    bipolar={false}
                    value={singleRow.volume}
                    className="min-w-0 flex-1"
                    data-testid="tp-detail-volume"
                    onPointerDown={readOnly ? undefined : () => onDragBegin('修改时间点音量')}
                    onPointerUp={onDragEnd}
                    onValueChange={(volume) => applySinglePatch({ volume }, '修改时间点音量')}
                  />
                  <span className="w-10 text-right text-[11px] tabular-nums text-zinc-200" data-testid="tp-detail-volume-text">
                    {singleRow.volume}%
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                <span className="text-[11px] text-zinc-400">Kiai</span>
                <label className="flex cursor-pointer items-center gap-2 text-[11px] text-zinc-300">
                  <HsbSwitch
                    disabled={readOnly}
                    size="sm"
                    checked={singleKiai}
                    data-testid="tp-detail-kiai"
                    onCheckedChange={(kiai) => applySinglePatch({ kiai }, '切换 Kiai Time')}
                  />
                  <span>Kiai Time 高潮高亮</span>
                </label>
              </div>
            </>
          ) : batchSummary ? (
            <>
              <div className="flex items-center justify-between rounded-md border border-[#2b2842] bg-[#1a182b] px-2.5 py-1.5">
                <span className="font-medium text-zinc-100" data-testid="tp-batch-summary">
                  批量编辑：{batchSummary.count} 条
                </span>
                <span className="text-[10px] text-zinc-400">
                  {batchSummary.redCount} 红 / {batchSummary.greenCount} 绿
                </span>
              </div>

              {/* 统一时间偏移 */}
              <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                <span className="text-[11px] text-zinc-400">时间偏移</span>
                <div className="flex items-center gap-1.5">
                  <CommitNumberInput
                    disabled={readOnly}
                    value={offsetDelta}
                    className={`${inputCls} w-20 text-center`}
                    title="输入偏移毫秒数（可为负数）"
                    data-testid="tp-batch-offset-input"
                    onCommit={(v) => setOffsetDelta(v)}
                  />
                  <span className="text-[11px] text-zinc-500">ms</span>
                  <button
                    type="button"
                    className={subtleBtnCls}
                    disabled={readOnly || offsetDelta === 0}
                    data-testid="tp-batch-offset-apply"
                    onClick={() => {
                      const updates = buildTimeOffsetUpdate(selectedRows, offsetDelta);
                      if (updates.length > 0) {
                        commitUpdates(updates, `批量偏移时间 ${offsetDelta > 0 ? '+' : ''}${offsetDelta}ms`);
                        setOffsetDelta(0);
                      }
                    }}
                  >
                    应用偏移
                  </button>
                </div>
              </div>

              {batchSummary.greenCount > 0 && (
                <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                  <span className="text-[11px] text-zinc-400">
                    滑条速度{batchSummary.sv === 'mixed' ? ' (混合)' : ''}
                  </span>
                  <div className="flex items-center gap-2">
                    <HsbSlider
                      disabled={readOnly}
                      size="compact"
                      min={0.1}
                      max={10}
                      step={0.01}
                      wheelStep={0.05}
                      bipolar={false}
                      value={typeof batchSummary.sv === 'number' ? batchSummary.sv : 1}
                      className="min-w-0 flex-1"
                      data-testid="tp-batch-sv-slider"
                      onPointerDown={readOnly ? undefined : () => onDragBegin('批量修改滑条速度')}
                      onPointerUp={onDragEnd}
                      onValueChange={(sv) => applyBatchPatch({ sv }, '批量修改滑条速度')}
                    />
                    <DecimalCommitInput
                      disabled={readOnly}
                      value={typeof batchSummary.sv === 'number' ? batchSummary.sv : 1}
                      decimals={2}
                      min={0.1}
                      max={10}
                      step={0.05}
                      className={`${inputCls} w-16 text-center`}
                      data-testid="tp-batch-sv-input"
                      onCommit={(sv) => applyBatchPatch({ sv: clampSv(sv) }, '批量修改滑条速度')}
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                <span className="text-[11px] text-zinc-400">
                  音效组{batchSummary.sampleSet === 'mixed' ? ' (混合)' : ''}
                </span>
                <SampleSetPicker
                  disabled={readOnly}
                  size="sm"
                  value={batchSummary.sampleSet === 'mixed' ? 'normal' : batchSummary.sampleSet}
                  onValueChange={(sampleSet) => applyBatchPatch({ sampleSet }, '批量修改音效组')}
                  testIdPrefix="tp-batch-bank"
                />
              </div>

              <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                <span className="text-[11px] text-zinc-400">
                  序号{batchSummary.sampleIndex === 'mixed' ? ' (混合)' : ''}
                </span>
                <div className="flex flex-wrap items-center gap-1">
                  {indexChips.map((idx) => (
                    <button
                      key={idx}
                      type="button"
                      aria-pressed={batchSummary.sampleIndex === idx}
                      className={`h-6 cursor-pointer rounded-[6px] border px-2 text-[11px] tabular-nums transition-colors ${
                        batchSummary.sampleIndex === idx
                          ? 'border-[#ff66ab] bg-[#ff66ab]/20 text-[#ff9cc8]'
                          : 'border-[#2b2842] bg-[#1b192e] text-zinc-300 hover:bg-[#25223c]'
                      }`}
                      disabled={readOnly}
                      onClick={() => applyBatchPatch({ sampleIndex: idx }, '批量修改序号')}
                    >
                      {idx === 0 ? '默认' : idx}
                    </button>
                  ))}
                  <CommitNumberInput
                    disabled={readOnly}
                    min={0}
                    value={typeof batchSummary.sampleIndex === 'number' ? batchSummary.sampleIndex : 0}
                    className={`${inputCls} h-6 w-14 text-center`}
                    data-testid="tp-batch-index-input"
                    onCommit={(idx) => applyBatchPatch({ sampleIndex: Math.max(0, idx) }, '批量修改序号')}
                  />
                </div>
              </div>

              <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                <span className="text-[11px] text-zinc-400">音量</span>
                <div className="flex items-center gap-2">
                  <HsbSlider
                    disabled={readOnly}
                    size="compact"
                    min={5}
                    max={100}
                    step={1}
                    wheelStep={5}
                    bipolar={false}
                    value={typeof batchSummary.volume === 'number' ? batchSummary.volume : 100}
                    className="min-w-0 flex-1"
                    data-testid="tp-batch-volume"
                    onPointerDown={readOnly ? undefined : () => onDragBegin('批量修改音量')}
                    onPointerUp={onDragEnd}
                    onValueChange={(volume) => applyBatchPatch({ volume }, '批量修改音量')}
                  />
                  <span className="w-10 text-right text-[11px] tabular-nums text-zinc-200">
                    {batchSummary.volume === 'mixed' ? '混合' : `${batchSummary.volume}%`}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                <span className="text-[11px] text-zinc-400">Kiai</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-pressed={batchSummary.kiai === true}
                    data-testid="tp-batch-kiai-on"
                    className={`${subtleBtnCls} ${batchSummary.kiai === true ? 'border-[#ff66ab] bg-[#ff66ab]/20 text-[#ff9cc8]' : ''}`}
                    disabled={readOnly}
                    onClick={() => applyBatchPatch({ kiai: true }, '批量开启 Kiai')}
                  >
                    全部开启
                  </button>
                  <button
                    type="button"
                    aria-pressed={batchSummary.kiai === false}
                    data-testid="tp-batch-kiai-off"
                    className={`${subtleBtnCls} ${batchSummary.kiai === false ? 'border-[#ff66ab] bg-[#ff66ab]/20 text-[#ff9cc8]' : ''}`}
                    disabled={readOnly}
                    onClick={() => applyBatchPatch({ kiai: false }, '批量关闭 Kiai')}
                  >
                    全部关闭
                  </button>
                  {batchSummary.kiai === 'mixed' && (
                    <span className="text-[10px] text-zinc-500">当前混合</span>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center text-center text-[11px] leading-5 text-zinc-500" data-testid="tp-detail-empty">
              单击选中时间点进行编辑，双击跳转到时间轴。
              <br />
              按住 Ctrl / Shift 可多选，Ctrl+A 全选当前筛选，Delete 删除选中项。
            </div>
          )}
        </div>
      </div>

      {/* 底栏：预览点设置 (PreviewTime) */}
      <div
        className="flex flex-wrap items-center gap-1.5 border-t border-[#28243c] bg-[#12101e] px-3 py-1.5 text-[11px]"
        data-testid="tp-preview-bar"
      >
        <span className="text-zinc-400">预览点</span>
        <span className="font-mono tabular-nums text-zinc-200" data-testid="tp-preview-value">
          {previewTime >= 0 ? formatTime(previewTime) : '未设置'}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            className={`${subtleBtnCls} h-6 px-2 text-[10px]`}
            data-testid="tp-preview-set"
            disabled={readOnly}
            onClick={() => onSetPreviewTime(Math.max(0, Math.round(getCurrentTimeRef.current())))}
          >
            设为当前
          </button>
          <button
            type="button"
            className={`${subtleBtnCls} h-6 px-2 text-[10px]`}
            disabled={previewTime < 0}
            data-testid="tp-preview-jump"
            onClick={() => {
              if (previewTime >= 0) onSeekToTime(previewTime);
            }}
          >
            跳转
          </button>
          <button
            type="button"
            className={`${subtleBtnCls} h-6 px-2 text-[10px] hover:text-[#ff9b9b]`}
            disabled={readOnly || previewTime < 0}
            data-testid="tp-preview-clear"
            onClick={() => onSetPreviewTime(-1)}
          >
            清除
          </button>
        </div>
      </div>
        </>
      )}
    </div>
  );
}
