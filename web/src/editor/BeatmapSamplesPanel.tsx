// 谱面音效组面板：3x7 矩阵支持自定义格子/文件与音效库条目拖拽、短拖替换、自定义音效之间悬停 420ms 叠加为组合音效、
// 粉色圆点组合胶囊（单击预览全层 / 双击锁定展开 / 悬停渐进展开单层试听）以及右键移除单层或整格音效。

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { Pencil, Pin, PinOff, Plus, X } from 'lucide-react';
import './BeatmapSamplesPanel.css';
import type { BeatmapSampleLayer, BeatmapSampleSource, SampleSetName } from './beatmap/types';
import { decodeSoundEntryDrag, entryKeyExtension, SOUND_ENTRY_DRAG_TYPE } from './hitsound/addSample';
import { BEATMAP_SAMPLE_NAMES, parseSampleFileKey, sampleFileKey, type BeatmapSampleName } from './hitsound/beatmapSamples';
import {
  computeCompositeTrayPosition,
  computeDragPillPosition,
  exceedsDragThreshold,
  formatEmbeddedDisplayFilename,
  nextNewSampleIndex,
  resolveDropHitAtPoint,
  type CompositeTrayPosition,
  type SampleDragSource,
  type SampleTransferAction,
  type SampleTransferMode,
  type SampleTransferTarget,
} from './hitsound/beatmapSampleTransfer';
import {
  COMBINE_DWELL_MS,
  layersOfSampleSource,
  MAX_COMPOSITE_SAMPLE_LAYERS,
  sameSampleSource,
  sampleLayerLabel,
} from './hitsound/compositeSamples';
import {
  SAMPLE_GROUP_BANKS,
  type SampleFileEntry,
  type SampleGroupCell,
  type SampleGroupsView,
  type StashedSampleEntry,
} from './hitsound/sampleGroups';

const COMPOSITE_CLOSE_GRACE_MS = 120;
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface BeatmapSamplesPanelProps {
  view: SampleGroupsView;
  /** 试听某序号下某组某子音效实际会播放的声音（支持组合音效多层同时试听）。 */
  onPreviewCell: (bank: SampleSetName, name: BeatmapSampleName, index: number) => void;
  /** 试听文件表里的某个文件（查找键）。 */
  onPreviewFile: (key: string) => void;
  /** 从谱面音效组移除该文件或整格组合音效（可撤销）。 */
  onRemoveFile: (key: string) => void;
  /** 从上方 3×7 卸下某格音效并保留到下方列表（未传入时回退为 onRemoveFile）。 */
  onUnmountCell?: (key: string) => void;
  /** 试听保留在下方列表中的未挂载音效。 */
  onPreviewStashedSample?: (stashId: string) => void;
  /** 从下方列表中移除未挂载音效。 */
  onDismissStashedSample?: (stashId: string) => void;
  /** 跨序号 / 跨槽位拖拽转移或复制音效文件（兼容旧回调）。 */
  onTransferFile?: (sourceKey: string, target: SampleTransferTarget, mode: SampleTransferMode) => void;
  /** 组合感知转移 / 复制 / 叠加（包含音效库条目拖入，仅自定义音效之间触发叠加）。 */
  onTransferSample?: (
    source: SampleDragSource,
    target: SampleTransferTarget,
    mode: SampleTransferMode,
    action: SampleTransferAction,
  ) => void;
  /** 试听组合音效中的单层。 */
  onPreviewCompositeLayer?: (key: string, layerIndex: number) => void;
  /** 右键移除组合音效中的单层（仅剩 1 层时自动退回普通自定义）。 */
  onRemoveCompositeLayer?: (key: string, layerIndex: number) => void;
  /** Tab 圆盘与序号组自定义名称（按谱面保存）。 */
  sampleGroupNames?: Readonly<Record<string, string>>;
  /** 固定显示在 Tab 圆盘的常用序号列表。 */
  pinnedSampleIndices?: readonly number[];
  /** 重命名某个序号组。 */
  onRenameGroup?: (index: number) => void;
  /** 固定 / 取消固定某个序号到 Tab 圆盘。 */
  onTogglePinGroup?: (index: number) => void;
  /** 新增常用序号到 Tab 圆盘。 */
  onAddPinnedGroup?: () => void;
}

export interface BeatmapSamplesDragUiState {
  tracking?: boolean;
  panelId?: string;
  expandedTrayPos?: (CompositeTrayPosition & { key: string }) | null;
  dragPillRef?: Ref<HTMLDivElement>;
  dragPillSize?: { width: number; height: number } | null;
  draggingKey: string | null;
  draggingSource?: SampleDragSource | null;
  incomingLayerCount?: number;
  hoverTarget: string | null;
  dwellCombineTarget?: string | null;
  altCopy: boolean;
  pointerPos: { x: number; y: number } | null;
  onPointerDownSource: (e: React.PointerEvent, sourceKey: string, source?: SampleDragSource) => void;
  onCellDragEnter?: (targetId: string, e: React.DragEvent, canCombine?: boolean) => void;
  onCellDragOver?: (targetId: string, e: React.DragEvent, canCombine?: boolean) => void;
  onCellDragLeave?: (targetId: string, e: React.DragEvent) => void;
  onCellDrop?: (bank: SampleSetName, name: BeatmapSampleName, index: number, targetId: string, e: React.DragEvent) => void;
  hoveredCompositeKey?: string | null;
  pinnedCompositeKey?: string | null;
  onCompositeEnter?: (key: string) => void;
  onCompositeLeave?: (key: string) => void;
  onCompositeDoubleClick?: (key: string) => void;
  shouldSuppressClick: () => boolean;
}

const NOOP_DRAG_UI: BeatmapSamplesDragUiState = {
  draggingKey: null,
  draggingSource: null,
  hoverTarget: null,
  dwellCombineTarget: null,
  altCopy: false,
  pointerPos: null,
  onPointerDownSource: () => {},
  shouldSuppressClick: () => false,
};

const BANK_LABEL: Record<SampleSetName, string> = { normal: 'Normal', soft: 'Soft', drum: 'Drum' };

const miniBtn =
  'inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[10px] text-zinc-400 transition-colors hover:bg-[#28243c] hover:text-zinc-100';

/** 文件来源的显示名：内嵌 / 音效库 / 默认 / 组合。 */
function sourceDisplayLabel(source: BeatmapSampleSource): string {
  if (source.kind === 'embedded') return formatEmbeddedDisplayFilename(source.filename);
  if (source.kind === 'composite') return `组合音效（${source.layers.length} 个）`;
  if (source.kind === 'default') return `默认 · ${source.bank}-${source.name}`;
  const path = source.entryKey.slice(source.entryKey.indexOf('|') + 1);
  return `${path.split('/').pop() ?? path} · 音效库`;
}

function sourceLabel(entry: SampleFileEntry): string {
  if (entry.source.kind === 'library') return `${entry.key}${entryKeyExtension(entry.source.entryKey)}`;
  return sourceDisplayLabel(entry.source);
}

function compositeLayersOf(cell: SampleGroupCell): readonly BeatmapSampleLayer[] | null {
  return cell.state === 'custom' && cell.source?.kind === 'composite' ? cell.source.layers : null;
}

function isCustomCellInView(
  view: SampleGroupsView,
  bank: SampleSetName,
  name: BeatmapSampleName,
  index: number,
): boolean {
  const group = view.groups.find((g) => g.index === index);
  const cell = group?.cells.find((c) => c.bank === bank && c.name === name);
  return cell?.state === 'custom';
}

function renderPinkDots(count: number, testId?: string) {
  const capped = Math.max(1, Math.min(MAX_COMPOSITE_SAMPLE_LAYERS, count));
  const dotCount = capped <= 5 ? capped : 4;
  return (
    <span className="hsb-bs-dots" data-testid={testId} aria-hidden="true">
      {Array.from({ length: dotCount }, (_, i) => (
        <span key={i} className="hsb-bs-dot" />
      ))}
      {capped > 5 && <span className="hsb-bs-dot-more">+{capped - 4}</span>}
    </span>
  );
}

function cellTitle(cell: SampleGroupCell, index: number, layers: readonly BeatmapSampleLayer[] | null): string {
  const what = `序号 ${index} · ${BANK_LABEL[cell.bank]} · ${cell.name}`;
  if (layers) {
    return `${what}：组合音效（${layers.length} 个，单击试听全部，双击固定展开，右键卸下保留在下方，按住悬停 0.4s 可叠加）`;
  }
  if (cell.state === 'custom') {
    return `${what}：自定义文件 ${cell.key}（点击试听，右键卸下保留在下方，按住拖动可转移或悬停叠加）`;
  }
  return `${what}：默认音效（点击试听）`;
}

function trayAnchorAlignClass(bank: SampleSetName): string {
  if (bank === 'normal') return 'hsb-bs-tray-anchor--left';
  if (bank === 'drum') return 'hsb-bs-tray-anchor--right';
  return 'hsb-bs-tray-anchor--center';
}

function dragPillTitle(drag: BeatmapSamplesDragUiState): string {
  const source = drag.draggingSource;
  if (source?.kind === 'composite-layer' || source?.kind === 'stashed') {
    const sample = source.kind === 'stashed' ? source.source
      : source.expectedSource?.kind === 'composite' ? source.expectedSource.layers[source.layerIndex] : null;
    if (sample?.kind === 'embedded') return sourceDisplayLabel(sample);
    return source.label || drag.draggingKey || '';
  }
  return formatEmbeddedDisplayFilename(drag.draggingKey ?? '');
}

function dragPillModeText(drag: BeatmapSamplesDragUiState): string {
  if (drag.dwellCombineTarget) return '叠加';
  if (drag.altCopy) return '复制';
  return '移动';
}

function estimateDragPillSize(title: string): { width: number; height: number } {
  return {
    width: Math.min(236, Math.max(96, title.length * 7 + 58)),
    height: 28,
  };
}

function isCompositeLayerSnapshotValid(view: SampleGroupsView, source: SampleDragSource): boolean {
  if (source.kind !== 'composite-layer' || !source.expectedSource) return true;
  for (const g of view.groups) {
    const cell = g.cells.find((c) => c.key === source.sourceKey);
    if (cell) return sameSampleSource(cell.source, source.expectedSource);
  }
  return false;
}

const CELL_CLASS = {
  custom: 'bg-[#ff66ab]/20 text-[#ff9cc8] hover:bg-[#ff66ab]/30',
  empty: 'text-zinc-600 hover:bg-[#28243c] hover:text-zinc-300',
};

/** 文件行（纯渲染函数）。 */
function fileRow(entry: SampleFileEntry, props: BeatmapSamplesPanelProps, drag: BeatmapSamplesDragUiState) {
  const label = sourceLabel(entry);
  const canDrag = Boolean(props.onTransferSample || props.onTransferFile);
  const isDragging = drag.draggingKey === entry.key;
  return (
    <div
      key={entry.key}
      onPointerDown={
        canDrag ? (e) => drag.onPointerDownSource(e, entry.key, { kind: 'cell-key', sourceKey: entry.key }) : undefined
      }
      className={`flex items-center gap-1 rounded px-1 text-[10px] transition-opacity ${
        canDrag ? 'select-none cursor-grab active:cursor-grabbing hover:bg-[#1e1b30]' : ''
      } ${isDragging ? 'opacity-45' : ''}`}
      data-testid={`bs-file-${entry.key}`}
    >
      <span className="min-w-0 flex-1 truncate text-zinc-300" title={`${entry.key} ← ${label}`}>
        {label}
      </span>
      <button
        type="button"
        className={miniBtn}
        title="试听"
        data-bs-action="true"
        data-testid={`bs-file-play-${entry.key}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => props.onPreviewFile(entry.key)}
      >
        ▶
      </button>
      <button
        type="button"
        className={`${miniBtn} hover:text-[#ff6b6b]`}
        title="从谱面音效组移除（可撤销）"
        data-bs-action="true"
        data-testid={`bs-file-remove-${entry.key}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => props.onRemoveFile(entry.key)}
      >
        ×
      </button>
    </div>
  );
}

/** 暂存（已从上方 3×7 卸下但保留在下方）的音效行。 */
function stashedFileRow(entry: StashedSampleEntry, props: BeatmapSamplesPanelProps, drag: BeatmapSamplesDragUiState) {
  const displayLabel = entry.source.kind === 'library'
    ? `${entry.originKey}${entryKeyExtension(entry.source.entryKey)}`
    : sourceDisplayLabel(entry.source);
  const label = entry.source.kind === 'embedded' ? entry.source.filename : displayLabel;
  const canDrag = Boolean(props.onTransferSample);
  const isDragging = drag.draggingSource?.kind === 'stashed' && drag.draggingSource.stashId === entry.id;
  return (
    <div
      key={`stashed-${entry.id}`}
      onPointerDown={
        canDrag
          ? (e) =>
              drag.onPointerDownSource(e, entry.originKey, {
                kind: 'stashed',
                stashId: entry.id,
                originKey: entry.originKey,
                source: structuredClone(entry.source),
                label,
              })
          : undefined
      }
      className={`flex items-center gap-1 rounded px-1 text-[10px] transition-opacity ${
        canDrag ? 'select-none cursor-grab active:cursor-grabbing hover:bg-[#1e1b30]' : ''
      } ${isDragging ? 'opacity-35' : 'opacity-80 hover:opacity-100'}`}
      data-testid={`bs-stashed-${entry.id}`}
      data-stashed="true"
    >
      <span className="min-w-0 flex-1 truncate text-zinc-400" title={`${entry.originKey}（未挂载） ← ${displayLabel}`}>
        {displayLabel}
      </span>
      <span className="shrink-0 rounded bg-[#28243c] px-1 py-px text-[9px] text-zinc-400">
        未挂载
      </span>
      <button
        type="button"
        className={miniBtn}
        title="试听"
        data-bs-action="true"
        data-testid={`bs-stashed-play-${entry.id}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => props.onPreviewStashedSample?.(entry.id)}
      >
        ▶
      </button>
      <button
        type="button"
        className={`${miniBtn} hover:text-[#ff6b6b]`}
        title="从下方列表移除"
        data-bs-action="true"
        data-testid={`bs-stashed-remove-${entry.id}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => props.onDismissStashedSample?.(entry.id)}
      >
        ×
      </button>
    </div>
  );
}

/** 纯展示组件，便于直接 Element 树单测与组件复用。 */
export function BeatmapSamplesPanelView(
  props: BeatmapSamplesPanelProps & { drag?: BeatmapSamplesDragUiState },
) {
  const drag = props.drag ?? NOOP_DRAG_UI;
  const { groups, others, othersStashed = [] } = props.view;
  const visibleOthers = others.filter((f) => f.source.kind !== 'composite');
  const empty = groups.length === 0 && visibleOthers.length === 0 && othersStashed.length === 0;
  const canTransfer = Boolean(props.onTransferSample || props.onTransferFile);
  const isGroupDroppableDrag = drag.draggingSource
    ? drag.draggingSource.kind === 'cell-key' ||
      drag.draggingSource.kind === 'composite-layer' ||
      drag.draggingSource.kind === 'stashed'
    : true;
  const canCreateGroupOnDrag =
    canTransfer &&
    drag.draggingKey !== null &&
    isGroupDroppableDrag &&
    parseSampleFileKey(drag.draggingKey) !== null;
  const nextIndex = nextNewSampleIndex(groups, props.view.referencedIndices);
  const newGroupTargetId = `new-group-${nextIndex}`;
  const pinnedSet = new Set(props.pinnedSampleIndices ?? []);
  const groupIndices = new Set(groups.map((g) => g.index));
  const extraWheelIndices = [
    0,
    ...(props.pinnedSampleIndices ?? []).filter((idx) => idx > 0 && !groupIndices.has(idx)),
  ];
  const showWheelBar = Boolean(props.onRenameGroup || props.onTogglePinGroup || props.onAddPinnedGroup);

  return (
    <div
      className="@container flex flex-col gap-2 text-xs"
      data-testid="bs-panel"
      data-bs-panel-id={drag.panelId}
      data-bs-tracking={drag.tracking ? 'true' : undefined}
    >
      {showWheelBar && (
        <div
          className="flex flex-wrap items-center gap-1 rounded-md border border-[#28243c] bg-[#151322]/90 px-2 py-1.5"
          data-testid="bs-wheel-bar"
        >
          <span className="mr-1 text-[10px] text-zinc-500" title="按住 Tab 呼出圆盘，悬停扇区即可设好备用序号">
            Tab 圆盘
          </span>
          {extraWheelIndices.map((idx) => {
            const customName = props.sampleGroupNames?.[String(idx)]?.trim();
            return (
              <div
                key={idx}
                className="inline-flex items-center gap-1 rounded border border-[#322d4a] bg-[#1d1930] px-1.5 py-0.5 text-[10px] text-zinc-300"
                data-testid={`bs-wheel-chip-${idx}`}
              >
                <span>
                  #{idx}
                  {customName ? ` · ${customName}` : idx === 0 ? ' 默认' : ''}
                </span>
                {props.onRenameGroup && (
                  <button
                    type="button"
                    className="inline-flex h-4 w-4 items-center justify-center rounded text-zinc-400 hover:bg-[#2a2542] hover:text-white"
                    title={`重命名序号 ${idx}`}
                    data-testid={`bs-rename-${idx}`}
                    onClick={() => props.onRenameGroup?.(idx)}
                  >
                    <Pencil size={10} />
                  </button>
                )}
                {idx > 0 && props.onTogglePinGroup && (
                  <button
                    type="button"
                    className="inline-flex h-4 w-4 items-center justify-center rounded text-[#ff9cc8] hover:bg-[#2a2542] hover:text-white"
                    title="从 Tab 圆盘取消固定"
                    data-testid={`bs-unpin-${idx}`}
                    onClick={() => props.onTogglePinGroup?.(idx)}
                  >
                    <PinOff size={10} />
                  </button>
                )}
              </div>
            );
          })}
          {props.onAddPinnedGroup && (
            <button
              type="button"
              className="ml-auto inline-flex items-center gap-1 rounded border border-[#ff66ab]/40 bg-[#ff66ab]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#ffb7d6] hover:border-[#ff66ab] hover:bg-[#ff66ab]/20 hover:text-white"
              data-testid="bs-add-pinned"
              onClick={() => props.onAddPinnedGroup?.()}
            >
              <Plus size={10} />
              添加常用
            </button>
          )}
        </div>
      )}

      {empty && (
        <div className="text-[11px] leading-5 text-zinc-500" data-testid="bs-empty">
          当前谱面没有自定义音效，全部使用默认音效。
        </div>
      )}

      {/* 卡片变宽（浮窗拉宽）时分组平铺成 2 / 3 列 */}
      <div className="grid items-start gap-2 @min-[560px]:grid-cols-2 @min-[860px]:grid-cols-3" data-testid="bs-group-grid">
        {groups.map((g, gi) => {
          const groupTargetId = `group-${g.index}`;
          const isGroupHovered = drag.hoverTarget === groupTargetId;
          const groupDropRing = isGroupHovered
            ? drag.altCopy
              ? 'border-emerald-400/75 bg-emerald-500/10'
              : 'border-[#ff66ab]/75 bg-[#ff66ab]/10'
            : 'border-[#28243c] bg-[#151322]';
          const groupName = props.sampleGroupNames?.[String(g.index)]?.trim();
          const isPinned = pinnedSet.has(g.index);
          const visibleFiles = g.files.filter((f) => f.source.kind !== 'composite');
          return (
            <details
              key={g.index}
              open={gi === 0}
              className={`rounded-md border transition-colors ${groupDropRing}`}
              data-testid={`bs-group-${g.index}`}
              data-bs-drop-group={canTransfer ? `${g.index}|${groupTargetId}` : undefined}
            >
              <summary className="flex cursor-pointer select-none items-center gap-1.5 px-2 py-1.5 text-[11px] text-zinc-200">
                <span className="truncate">
                  序号 {g.index}
                  {groupName ? <span className="ml-1.5 text-[#ff9cc8]">· {groupName}</span> : null}
                </span>
                {(props.onRenameGroup || props.onTogglePinGroup) && (
                  <span className="ml-auto inline-flex shrink-0 items-center gap-0.5">
                    {props.onRenameGroup && (
                      <button
                        type="button"
                        className={miniBtn}
                        title={`重命名序号 ${g.index}`}
                        data-testid={`bs-rename-${g.index}`}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          props.onRenameGroup?.(g.index);
                        }}
                      >
                        <Pencil size={10} />
                      </button>
                    )}
                    {props.onTogglePinGroup && (
                      <button
                        type="button"
                        className={`${miniBtn} ${isPinned ? 'text-[#ff9cc8]' : ''}`}
                        title={isPinned ? '从 Tab 圆盘取消固定' : '固定到 Tab 圆盘'}
                        data-testid={`bs-pin-${g.index}`}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          props.onTogglePinGroup?.(g.index);
                        }}
                      >
                        {isPinned ? <PinOff size={10} /> : <Pin size={10} />}
                      </button>
                    )}
                  </span>
                )}
              </summary>
              <div className="flex flex-col gap-2 px-2 pb-2">
                <table className="w-full table-fixed border-separate border-spacing-0.5 text-[10px]">
                  <thead>
                    <tr className="text-zinc-500">
                      <th className="w-[76px]" />
                      {SAMPLE_GROUP_BANKS.map((bank) => (
                        <th key={bank} className="font-normal">
                          {BANK_LABEL[bank]}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {BEATMAP_SAMPLE_NAMES.map((name) => (
                      <tr key={name}>
                        <td className="truncate text-zinc-400" title={name}>
                          {name}
                        </td>
                        {SAMPLE_GROUP_BANKS.map((bank) => {
                          const cell = g.cells.find((c) => c.bank === bank && c.name === name)!;
                          const layers = compositeLayersOf(cell);
                          const isComposite = layers !== null;
                          const isCustom = cell.state === 'custom';
                          const displayState = isComposite ? 'composite' : isCustom ? 'custom' : 'empty';
                          const cellKey = sampleFileKey(bank, name, g.index);
                          const cellTargetId = `cell-${g.index}-${bank}-${name}`;
                          const isCellHovered = drag.hoverTarget === cellTargetId;
                          const isDwellCombine = isCellHovered && drag.dwellCombineTarget === cellTargetId;
                          const isPinnedOpen = isComposite && drag.pinnedCompositeKey === cellKey;
                          const isExpanded = isComposite && (isPinnedOpen || drag.hoveredCompositeKey === cellKey);

                          const hoverClass = isDwellCombine
                            ? 'hsb-bs-capsule--combine-dwell text-white'
                            : isCellHovered
                              ? drag.altCopy
                                ? 'ring-1 ring-emerald-400 bg-emerald-500/25 text-emerald-200'
                                : 'ring-1 ring-[#ff66ab] bg-[#ff66ab]/30 text-white'
                              : '';

                          const baseClass = isComposite
                            ? 'hsb-bs-capsule--composite text-[#ffb7d6]'
                            : CELL_CLASS[isCustom ? 'custom' : 'empty'];

                          const canDragCell = canTransfer && isCustom;
                          const previewDotCount = Math.min(
                            MAX_COMPOSITE_SAMPLE_LAYERS,
                            (layers ? layers.length : 1) + (drag.incomingLayerCount ?? 1),
                          );

                          const buttonEl = (
                            <button
                              type="button"
                              className={`hsb-bs-capsule h-5 w-full cursor-pointer rounded text-center ${baseClass} ${hoverClass} ${
                                canDragCell ? 'select-none cursor-grab active:cursor-grabbing' : ''
                              }`}
                              data-testid={`bs-cell-${g.index}-${bank}-${name}`}
                              data-state={displayState}
                              data-layers={layers ? layers.length : undefined}
                              data-expanded={isExpanded ? 'true' : undefined}
                              data-dwell-combine={isDwellCombine ? 'true' : undefined}
                              data-bs-drop-cell={canTransfer ? `${g.index}|${bank}|${name}` : undefined}
                              aria-label={cellTitle(cell, g.index, layers)}
                              aria-expanded={isComposite ? isExpanded : undefined}
                              onPointerDown={
                                canDragCell
                                  ? (e) => drag.onPointerDownSource(e, cellKey, { kind: 'cell-key', sourceKey: cellKey })
                                  : undefined
                              }
                              onClick={() => {
                                if (drag.shouldSuppressClick()) return;
                                props.onPreviewCell(bank, name, g.index);
                              }}
                              onDoubleClick={
                                isComposite
                                  ? (e) => {
                                      e.stopPropagation();
                                      drag.onCompositeDoubleClick?.(cellKey);
                                    }
                                  : undefined
                              }
                              onContextMenu={
                                isCustom
                                  ? (e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      (props.onUnmountCell ?? props.onRemoveFile)(cellKey);
                                    }
                                  : undefined
                              }
                              onDragEnter={
                                canTransfer ? (e) => drag.onCellDragEnter?.(cellTargetId, e, isCustom) : undefined
                              }
                              onDragOver={
                                canTransfer ? (e) => drag.onCellDragOver?.(cellTargetId, e, isCustom) : undefined
                              }
                              onDragLeave={
                                canTransfer ? (e) => drag.onCellDragLeave?.(cellTargetId, e) : undefined
                              }
                              onDrop={
                                canTransfer
                                  ? (e) => drag.onCellDrop?.(bank, name, g.index, cellTargetId, e)
                                  : undefined
                              }
                            >
                              {isDwellCombine
                                ? renderPinkDots(previewDotCount, `bs-combine-preview-dots-${cellKey}`)
                                : layers
                                  ? renderPinkDots(layers.length, `bs-composite-dots-${cellKey}`)
                                  : isCustom
                                    ? '自定义'
                                    : '—'}
                            </button>
                          );

                          if (!isComposite) {
                            return <td key={bank}>{buttonEl}</td>;
                          }

                          const trayPos = drag.expandedTrayPos?.key === cellKey ? drag.expandedTrayPos : null;
                          return (
                            <td key={bank} className="relative">
                              <div
                                className="hsb-bs-composite-wrap"
                                data-bs-composite-wrap={cellKey}
                                onMouseEnter={() => drag.onCompositeEnter?.(cellKey)}
                                onMouseLeave={() => drag.onCompositeLeave?.(cellKey)}
                              >
                                {buttonEl}
                                <div
                                  className={
                                    trayPos
                                      ? `hsb-bs-tray-anchor hsb-bs-tray-anchor--fixed ${
                                          trayPos.placement === 'top' ? 'hsb-bs-tray-anchor--top' : 'hsb-bs-tray-anchor--bottom'
                                        }`
                                      : `hsb-bs-tray-anchor ${trayAnchorAlignClass(bank)}`
                                  }
                                  style={trayPos ? { left: trayPos.left, top: trayPos.top } : undefined}
                                >
                                  <div
                                    className="hsb-bs-tray"
                                    data-open={isExpanded ? 'true' : 'false'}
                                    data-placement={trayPos?.placement}
                                    data-testid={`bs-composite-tray-${cellKey}`}
                                    aria-hidden={!isExpanded}
                                  >
                                    <div className="hsb-bs-tray-inner">
                                      <div className="hsb-bs-tray-body">
                                        <div className="mb-1 flex items-center gap-1 px-1 text-[10px] text-[#ffb7d6]">
                                          <span className="truncate font-medium">
                                            组合音效（{layers.length} 个）
                                          </span>
                                          {isPinnedOpen && (
                                            <button
                                              type="button"
                                              className="ml-auto inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-[#28243c] hover:text-white"
                                              title="收起组合音效"
                                              data-bs-action="true"
                                              data-testid={`bs-composite-close-${cellKey}`}
                                              onPointerDown={(e) => e.stopPropagation()}
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                drag.onCompositeDoubleClick?.(cellKey);
                                              }}
                                            >
                                              <X size={10} />
                                            </button>
                                          )}
                                        </div>
                                        <div className="flex flex-col gap-0.5">
                                          {layers.map((layer, layerIndex) => {
                                            const layerLabel = sampleLayerLabel(layer);
                                            const displayLabel = layer.kind === 'embedded' ? sourceDisplayLabel(layer) : layerLabel;
                                            const isDraggingThisLayer =
                                              drag.draggingSource?.kind === 'composite-layer' &&
                                              drag.draggingSource.sourceKey === cellKey &&
                                              drag.draggingSource.layerIndex === layerIndex;
                                            return (
                                              <button
                                                key={`${cellKey}-${layerIndex}`}
                                                type="button"
                                                tabIndex={isExpanded ? 0 : -1}
                                                className={`hsb-bs-layer-row ${
                                                  canTransfer ? 'select-none cursor-grab active:cursor-grabbing' : ''
                                                } ${isDraggingThisLayer ? 'opacity-45' : ''}`}
                                                data-testid={`bs-composite-layer-${cellKey}-${layerIndex}`}
                                                aria-label={`第 ${layerIndex + 1} 层：${displayLabel}`}
                                                onPointerDown={(e) => {
                                                  e.stopPropagation();
                                                  if (canTransfer) {
                                                    drag.onPointerDownSource(e, cellKey, {
                                                      kind: 'composite-layer',
                                                      sourceKey: cellKey,
                                                      layerIndex,
                                                      label: layerLabel,
                                                      ...(cell.source ? { expectedSource: structuredClone(cell.source) } : {}),
                                                    });
                                                  }
                                                }}
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  if (drag.shouldSuppressClick()) return;
                                                  props.onPreviewCompositeLayer?.(cellKey, layerIndex);
                                                }}
                                                onContextMenu={(e) => {
                                                  e.preventDefault();
                                                  e.stopPropagation();
                                                  props.onRemoveCompositeLayer?.(cellKey, layerIndex);
                                                }}
                                              >
                                                <span className="hsb-bs-layer-dot" aria-hidden="true" />
                                                <span className="min-w-0 flex-1 truncate">
                                                  {displayLabel}
                                                </span>
                                                <span className="text-[9px] text-[#ff9cc8]" aria-hidden="true">
                                                  ▶
                                                </span>
                                              </button>
                                            );
                                          })}
                                        </div>
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {(visibleFiles.length > 0 || (g.stashedFiles?.length ?? 0) > 0) && (
                  <div className="flex flex-col gap-0.5">
                    {visibleFiles.map((f) => fileRow(f, props, drag))}
                    {(g.stashedFiles ?? []).map((f) => stashedFileRow(f, props, drag))}
                  </div>
                )}
              </div>
            </details>
          );
        })}

        {(visibleOthers.length > 0 || othersStashed.length > 0) && (
          <div className="rounded-md border border-[#28243c] bg-[#151322] p-2" data-testid="bs-others">
            <div className="mb-1 text-[10px] text-zinc-500" title="不按序号查找的文件：物件行尾文件名引用的音效等">
              其他文件
            </div>
            <div className="flex flex-col gap-0.5">
              {visibleOthers.map((f) => fileRow(f, props, drag))}
              {othersStashed.map((f) => stashedFileRow(f, props, drag))}
            </div>
          </div>
        )}
      </div>

      {canCreateGroupOnDrag && (
        <div
          className={`flex h-9 items-center justify-center rounded-md border border-dashed text-[11px] transition-colors ${
            drag.hoverTarget === newGroupTargetId
              ? drag.altCopy
                ? 'border-emerald-400 bg-emerald-500/15 text-emerald-200'
                : 'border-[#ff66ab] bg-[#ff66ab]/15 text-[#ff9cc8]'
              : 'border-[#3c375b] bg-[#151322]/70 text-zinc-400'
          }`}
          data-testid="bs-drop-new-group"
          data-bs-drop-group={`${nextIndex}|${newGroupTargetId}`}
        >
          {drag.altCopy ? `+ 拖入新建序号 ${nextIndex}（复制）` : `+ 拖入新建序号 ${nextIndex}`}
        </div>
      )}

      {drag.draggingKey && drag.pointerPos && (() => {
        const pillTitle = dragPillTitle(drag);
        const viewport = typeof window !== 'undefined'
          ? { width: window.innerWidth, height: window.innerHeight }
          : { width: 0, height: 0 };
        const pillPos = computeDragPillPosition(
          drag.pointerPos,
          drag.dragPillSize ?? estimateDragPillSize(pillTitle),
          viewport,
        );
        return (
          <div
            ref={drag.dragPillRef}
            className={`pointer-events-none fixed z-50 flex w-max max-w-[calc(100vw-16px)] items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-1 text-[11px] shadow-lg ${
              drag.dwellCombineTarget
                ? 'border-[#ff66ab] bg-[#2a1529]/95 text-white'
                : drag.altCopy
                  ? 'border-emerald-400/75 bg-[#13221d]/95 text-emerald-200'
                  : 'border-[#ff66ab]/75 bg-[#1e1728]/95 text-[#ff9cc8]'
            }`}
            style={{ left: pillPos.left, top: pillPos.top }}
            data-testid="bs-drag-pill"
          >
            <span className="min-w-0 max-w-[180px] truncate font-medium">{pillTitle}</span>
            <span className="shrink-0 whitespace-nowrap rounded bg-white/10 px-1 text-[10px]">
              {dragPillModeText(drag)}
            </span>
          </div>
        );
      })()}
    </div>
  );
}

interface PendingPointerDrag {
  sourceKey: string;
  source: SampleDragSource;
  startX: number;
  startY: number;
  pointerId: number;
  active: boolean;
}

function hasSoundEntryDrag(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false;
  const types = Array.from(dt.types ?? []);
  if (types.includes(SOUND_ENTRY_DRAG_TYPE)) return true;
  try {
    return Boolean(decodeSoundEntryDrag(dt.getData(SOUND_ENTRY_DRAG_TYPE) ?? ''));
  } catch {
    return false;
  }
}

export function BeatmapSamplesPanel(props: BeatmapSamplesPanelProps) {
  const [tracking, setTracking] = useState(false);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [draggingSource, setDraggingSource] = useState<SampleDragSource | null>(null);
  const [hoverTarget, setHoverTarget] = useState<string | null>(null);
  const [dwellCombineTarget, setDwellCombineTarget] = useState<string | null>(null);
  const [altCopy, setAltCopy] = useState(false);
  const [pointerPos, setPointerPos] = useState<{ x: number; y: number } | null>(null);
  const [dragPillSize, setDragPillSize] = useState<{ width: number; height: number } | null>(null);

  const [hoveredCompositeKey, setHoveredCompositeKey] = useState<string | null>(null);
  const [pinnedCompositeKey, setPinnedCompositeKey] = useState<string | null>(null);
  const [expandedTrayPos, setExpandedTrayPos] = useState<(CompositeTrayPosition & { key: string }) | null>(null);

  const panelId = useId();
  const dragPillRef = useRef<HTMLDivElement | null>(null);
  const pendingRef = useRef<PendingPointerDrag | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const dwellOwnerRef = useRef<string | null>(null);
  const dwellTimerRef = useRef<number | null>(null);
  const dwellCombineRef = useRef<string | null>(null);
  const hoverTargetRef = useRef<string | null>(null);
  const compositeLeaveTimerRef = useRef<number | null>(null);

  const viewRef = useRef(props.view);
  const onTransferFileRef = useRef(props.onTransferFile);
  const onTransferSampleRef = useRef(props.onTransferSample);
  useEffect(() => {
    viewRef.current = props.view;
    onTransferFileRef.current = props.onTransferFile;
    onTransferSampleRef.current = props.onTransferSample;
  }, [props.view, props.onTransferFile, props.onTransferSample]);

  const clearDwellTimer = useCallback(() => {
    if (dwellTimerRef.current !== null) {
      window.clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
    dwellOwnerRef.current = null;
    dwellCombineRef.current = null;
    setDwellCombineTarget(null);
  }, []);

  const syncHoverTarget = useCallback((targetId: string | null, isCell: boolean) => {
    if (hoverTargetRef.current !== targetId) {
      hoverTargetRef.current = targetId;
      setHoverTarget(targetId);
    }
    if (!targetId || !isCell) {
      if (dwellOwnerRef.current !== null || dwellCombineRef.current !== null) {
        clearDwellTimer();
      }
      return;
    }
    if (dwellOwnerRef.current === targetId) return;
    clearDwellTimer();
    dwellOwnerRef.current = targetId;
    dwellTimerRef.current = window.setTimeout(() => {
      dwellTimerRef.current = null;
      if (dwellOwnerRef.current !== targetId) return;
      dwellCombineRef.current = targetId;
      setDwellCombineTarget(targetId);
    }, COMBINE_DWELL_MS);
  }, [clearDwellTimer]);

  useEffect(() => () => {
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = null;
    }
    if (dwellTimerRef.current !== null) {
      window.clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
    if (compositeLeaveTimerRef.current !== null) {
      window.clearTimeout(compositeLeaveTimerRef.current);
      compositeLeaveTimerRef.current = null;
    }
  }, []);

  const activeCompositeKeys = new Set<string>();
  for (const g of props.view.groups) {
    for (const c of g.cells) {
      if (c.key && c.source?.kind === 'composite') activeCompositeKeys.add(c.key);
    }
  }
  const effectivePinnedCompositeKey =
    pinnedCompositeKey && activeCompositeKeys.has(pinnedCompositeKey) ? pinnedCompositeKey : null;
  const effectiveHoveredCompositeKey =
    hoveredCompositeKey && activeCompositeKeys.has(hoveredCompositeKey) ? hoveredCompositeKey : null;
  const activeExpandedCompositeKey = effectivePinnedCompositeKey ?? effectiveHoveredCompositeKey;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!activeExpandedCompositeKey) {
      const timer = window.setTimeout(() => {
        setExpandedTrayPos(null);
      }, 240);
      return () => window.clearTimeout(timer);
    }

    const updatePosition = () => {
      const panelEl = document.querySelector(`[data-bs-panel-id="${panelId}"]`);
      const root: ParentNode = panelEl ?? document;
      const wrap = root.querySelector(`[data-bs-composite-wrap="${activeExpandedCompositeKey}"]`);
      const trigger = wrap?.querySelector('button.hsb-bs-capsule');
      const tray = wrap?.querySelector(`[data-testid="bs-composite-tray-${activeExpandedCompositeKey}"]`);
      if (!(trigger instanceof Element) || !(tray instanceof Element)) return;
      const body = tray.querySelector('.hsb-bs-tray-body');
      const triggerRect = trigger.getBoundingClientRect();
      const trayRect = tray.getBoundingClientRect();
      const bodyRect = body && 'getBoundingClientRect' in body ? body.getBoundingClientRect() : null;
      const bodyBox = body as { scrollWidth?: number; scrollHeight?: number } | null;
      const width = Math.max(
        bodyRect?.width ? bodyRect.width + 2 : 0,
        trayRect.width,
        bodyBox?.scrollWidth ? bodyBox.scrollWidth + 2 : 0,
        196,
      );
      const height = Math.max(
        bodyRect?.height ? bodyRect.height + 2 : 0,
        trayRect.height,
        bodyBox?.scrollHeight ? bodyBox.scrollHeight + 2 : 0,
      );
      const pos = computeCompositeTrayPosition(triggerRect, { width, height }, {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      setExpandedTrayPos({ key: activeExpandedCompositeKey, ...pos });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [activeExpandedCompositeKey, panelId, props.view]);

  useEffect(() => {
    const stalePinned = Boolean(pinnedCompositeKey && !effectivePinnedCompositeKey);
    const staleHovered = Boolean(hoveredCompositeKey && !effectiveHoveredCompositeKey);
    if (!stalePinned && !staleHovered) return;
    const timer = window.setTimeout(() => {
      if (stalePinned) setPinnedCompositeKey(null);
      if (staleHovered) setHoveredCompositeKey(null);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pinnedCompositeKey, effectivePinnedCompositeKey, hoveredCompositeKey, effectiveHoveredCompositeKey]);

  useEffect(() => {
    if (!effectivePinnedCompositeKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || pendingRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      setPinnedCompositeKey(null);
      setHoveredCompositeKey((cur) => (cur === effectivePinnedCompositeKey ? null : cur));
    };
    const onPointerDownOutside = (e: PointerEvent) => {
      const target = e.target;
      if (target instanceof Element && target.closest(`[data-bs-composite-wrap="${effectivePinnedCompositeKey}"]`)) {
        return;
      }
      setPinnedCompositeKey(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDownOutside, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDownOutside, true);
    };
  }, [effectivePinnedCompositeKey]);

  const dispatchTransfer = useCallback((
    source: SampleDragSource,
    target: SampleTransferTarget,
    mode: SampleTransferMode,
    action: SampleTransferAction,
  ) => {
    if (onTransferSampleRef.current) {
      onTransferSampleRef.current(source, target, mode, action);
      return;
    }
    if (onTransferFileRef.current && source.kind === 'cell-key') {
      onTransferFileRef.current(source.sourceKey, target, mode);
    }
  }, []);

  useEffect(() => {
    if (!tracking) return;

    const markSuppressClick = () => {
      suppressClickRef.current = true;
      if (suppressTimerRef.current !== null) window.clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = window.setTimeout(() => {
        suppressTimerRef.current = null;
        suppressClickRef.current = false;
      }, 0);
    };

    const clearDrag = () => {
      pendingRef.current = null;
      hoverTargetRef.current = null;
      if (dwellTimerRef.current !== null) {
        window.clearTimeout(dwellTimerRef.current);
        dwellTimerRef.current = null;
      }
      dwellOwnerRef.current = null;
      dwellCombineRef.current = null;
      setTracking(false);
      setDraggingKey(null);
      setDraggingSource(null);
      setHoverTarget(null);
      setDwellCombineTarget(null);
      setAltCopy(false);
      setPointerPos(null);
    };

    const cancelDrag = () => {
      if (pendingRef.current?.active) markSuppressClick();
      clearDrag();
    };

    const onPointerMove = (e: PointerEvent) => {
      const cur = pendingRef.current;
      if (!cur || e.pointerId !== cur.pointerId) return;
      if (!isCompositeLayerSnapshotValid(viewRef.current, cur.source)) {
        cancelDrag();
        return;
      }
      if (!cur.active) {
        if (!exceedsDragThreshold(cur.startX, cur.startY, e.clientX, e.clientY)) return;
        cur.active = true;
        setDraggingKey(cur.sourceKey);
        setDraggingSource(cur.source);
        if (cur.source.kind === 'composite-layer') {
          if (compositeLeaveTimerRef.current !== null) {
            window.clearTimeout(compositeLeaveTimerRef.current);
            compositeLeaveTimerRef.current = null;
          }
          setHoveredCompositeKey(null);
          setPinnedCompositeKey(null);
        }
      }
      setAltCopy(e.altKey);
      setPointerPos({ x: e.clientX, y: e.clientY });
      const hit = resolveDropHitAtPoint(cur.sourceKey, e.clientX, e.clientY, cur.source.kind === 'stashed');
      const canCombine = Boolean(
        hit &&
          hit.target.kind === 'cell' &&
          isCustomCellInView(viewRef.current, hit.target.bank, hit.target.name, hit.target.index),
      );
      syncHoverTarget(hit?.targetId ?? null, canCombine);
    };

    const onPointerUp = (e: PointerEvent) => {
      const cur = pendingRef.current;
      if (!cur || e.pointerId !== cur.pointerId) return;
      if (!cur.active) {
        clearDrag();
        return;
      }
      const valid = isCompositeLayerSnapshotValid(viewRef.current, cur.source);
      const hit = valid ? resolveDropHitAtPoint(cur.sourceKey, e.clientX, e.clientY, cur.source.kind === 'stashed') : null;
      const isCopy = e.altKey;
      const canCombine = Boolean(
        hit &&
          hit.target.kind === 'cell' &&
          isCustomCellInView(viewRef.current, hit.target.bank, hit.target.name, hit.target.index),
      );
      const action: SampleTransferAction =
        canCombine && dwellCombineRef.current === hit!.targetId ? 'combine' : 'replace';
      markSuppressClick();
      clearDrag();
      if (hit && valid) {
        dispatchTransfer(cur.source, hit.target, isCopy ? 'copy' : 'move', action);
      }
    };

    const onPointerCancel = (e: PointerEvent) => {
      const cur = pendingRef.current;
      if (!cur || e.pointerId !== cur.pointerId) return;
      cancelDrag();
    };

    const onKeyChange = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && pendingRef.current) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (!pendingRef.current.active) {
          if (compositeLeaveTimerRef.current !== null) {
            window.clearTimeout(compositeLeaveTimerRef.current);
            compositeLeaveTimerRef.current = null;
          }
          setPinnedCompositeKey(null);
          setHoveredCompositeKey(null);
        }
        cancelDrag();
        return;
      }
      if (pendingRef.current?.active) {
        setAltCopy(e.altKey);
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyChange, true);
    window.addEventListener('keyup', onKeyChange);
    window.addEventListener('blur', cancelDrag);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onKeyChange, true);
      window.removeEventListener('keyup', onKeyChange);
      window.removeEventListener('blur', cancelDrag);
    };
  }, [tracking, syncHoverTarget, dispatchTransfer]);

  let incomingLayerCount = 1;
  if (draggingSource?.kind === 'stashed') {
    incomingLayerCount = layersOfSampleSource(draggingSource.source).length;
  } else if (draggingSource?.kind === 'cell-key') {
    for (const g of props.view.groups) {
      const cell = g.cells.find((c) => c.key === draggingSource.sourceKey);
      if (cell?.source) {
        incomingLayerCount = layersOfSampleSource(cell.source).length;
        break;
      }
      const file = g.files.find((f) => f.key === draggingSource.sourceKey);
      if (file) {
        incomingLayerCount = layersOfSampleSource(file.source).length;
        break;
      }
    }
  }

  const hasPointerPos = Boolean(pointerPos);
  useIsomorphicLayoutEffect(() => {
    if (!draggingKey || !hasPointerPos) {
      setDragPillSize(null);
      return;
    }
    const el = dragPillRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    setDragPillSize((prev) =>
      prev && Math.abs(prev.width - rect.width) < 0.5 && Math.abs(prev.height - rect.height) < 0.5
        ? prev
        : { width: rect.width, height: rect.height },
    );
  }, [draggingKey, draggingSource, altCopy, dwellCombineTarget, hasPointerPos]);

  const dragUi: BeatmapSamplesDragUiState = {
    tracking,
    panelId,
    expandedTrayPos,
    dragPillRef,
    dragPillSize,
    draggingKey,
    draggingSource,
    incomingLayerCount,
    hoverTarget,
    dwellCombineTarget,
    altCopy,
    pointerPos,
    onPointerDownSource: (e, sourceKey, source) => {
      if (e.button !== 0 || (!onTransferSampleRef.current && !onTransferFileRef.current)) return;
      const targetEl = e.target as Element | null;
      if (targetEl?.closest?.('[data-bs-action="true"]')) return;
      suppressClickRef.current = false;
      pendingRef.current = {
        sourceKey,
        source: source ?? { kind: 'cell-key', sourceKey },
        startX: e.clientX,
        startY: e.clientY,
        pointerId: e.pointerId,
        active: false,
      };
      setTracking(true);
    },
    onCellDragEnter: (targetId, e, canCombine = false) => {
      if (!hasSoundEntryDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      syncHoverTarget(targetId, canCombine);
    },
    onCellDragOver: (targetId, e, canCombine = false) => {
      if (!hasSoundEntryDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      syncHoverTarget(targetId, canCombine);
    },
    onCellDragLeave: (targetId, e) => {
      const next = e.relatedTarget as Node | null;
      if (next && e.currentTarget.contains(next)) return;
      if (hoverTargetRef.current === targetId) {
        syncHoverTarget(null, false);
      }
    },
    onCellDrop: (bank, name, index, targetId, e) => {
      const payload = decodeSoundEntryDrag(e.dataTransfer?.getData(SOUND_ENTRY_DRAG_TYPE) ?? '');
      const isLibrary = payload !== null || hasSoundEntryDrag(e.dataTransfer);
      if (!isLibrary) return;
      e.preventDefault();
      e.stopPropagation();
      const canCombine = isCustomCellInView(viewRef.current, bank, name, index);
      const action: SampleTransferAction = canCombine && dwellCombineRef.current === targetId ? 'combine' : 'replace';
      syncHoverTarget(null, false);
      if (!payload) return;
      dispatchTransfer(
        { kind: 'library', entryKey: payload.entryKey },
        { kind: 'cell', bank, name, index },
        'copy',
        action,
      );
    },
    hoveredCompositeKey: effectiveHoveredCompositeKey,
    pinnedCompositeKey: effectivePinnedCompositeKey,
    onCompositeEnter: (key) => {
      if (compositeLeaveTimerRef.current !== null) {
        window.clearTimeout(compositeLeaveTimerRef.current);
        compositeLeaveTimerRef.current = null;
      }
      setHoveredCompositeKey(key);
    },
    onCompositeLeave: (key) => {
      if (compositeLeaveTimerRef.current !== null) {
        window.clearTimeout(compositeLeaveTimerRef.current);
      }
      compositeLeaveTimerRef.current = window.setTimeout(() => {
        compositeLeaveTimerRef.current = null;
        setHoveredCompositeKey((cur) => (cur === key ? null : cur));
      }, COMPOSITE_CLOSE_GRACE_MS);
    },
    onCompositeDoubleClick: (key) => {
      setPinnedCompositeKey((cur) => {
        const next = cur === key ? null : key;
        if (next === null) setHoveredCompositeKey((h) => (h === key ? null : h));
        return next;
      });
    },
    shouldSuppressClick: () => suppressClickRef.current,
  };

  return <BeatmapSamplesPanelView {...props} drag={dragUi} />;
}
