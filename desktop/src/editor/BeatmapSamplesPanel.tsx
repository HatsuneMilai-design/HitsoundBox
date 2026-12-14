// 谱面音效组面板：仅保留序号与对应音效，支持按住移动一定距离后跨序号 / 跨槽位拖拽转移与按住 Alt 复制。

import { useEffect, useRef, useState } from 'react';
import { Pencil, Pin, PinOff, Plus } from 'lucide-react';
import type { SampleSetName } from './beatmap/types';
import { BEATMAP_SAMPLE_NAMES, parseSampleFileKey, sampleFileKey, type BeatmapSampleName } from './hitsound/beatmapSamples';
import {
  exceedsDragThreshold,
  nextNewSampleIndex,
  resolveDropHitAtPoint,
  type SampleTransferMode,
  type SampleTransferTarget,
} from './hitsound/beatmapSampleTransfer';
import { SAMPLE_GROUP_BANKS, type SampleFileEntry, type SampleGroupCell, type SampleGroupsView } from './hitsound/sampleGroups';

export interface BeatmapSamplesPanelProps {
  view: SampleGroupsView;
  /** 试听某序号下某组某子音效实际会播放的声音（走与播放相同的 ppy 查找）。 */
  onPreviewCell: (bank: SampleSetName, name: BeatmapSampleName, index: number) => void;
  /** 试听文件表里的某个文件（查找键）。 */
  onPreviewFile: (key: string) => void;
  /** 从谱面音效组移除该文件（可撤销）。 */
  onRemoveFile: (key: string) => void;
  /** 跨序号 / 跨槽位拖拽转移或复制音效文件。 */
  onTransferFile?: (sourceKey: string, target: SampleTransferTarget, mode: SampleTransferMode) => void;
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
  draggingKey: string | null;
  hoverTarget: string | null;
  altCopy: boolean;
  pointerPos: { x: number; y: number } | null;
  onPointerDownSource: (e: React.PointerEvent, sourceKey: string) => void;
  shouldSuppressClick: () => boolean;
}

const NOOP_DRAG_UI: BeatmapSamplesDragUiState = {
  draggingKey: null,
  hoverTarget: null,
  altCopy: false,
  pointerPos: null,
  onPointerDownSource: () => {},
  shouldSuppressClick: () => false,
};

const BANK_LABEL: Record<SampleSetName, string> = { normal: 'Normal', soft: 'Soft', drum: 'Drum' };

const miniBtn =
  'inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[10px] text-zinc-400 transition-colors hover:bg-[#28243c] hover:text-zinc-100';

/** 文件来源的显示名：内嵌 = 原文件名；音效库 = 条目文件名 · 音效库。 */
function sourceLabel(entry: SampleFileEntry): string {
  if (entry.source.kind === 'embedded') return entry.source.filename;
  const path = entry.source.entryKey.slice(entry.source.entryKey.indexOf('|') + 1);
  return `${path.split('/').pop() ?? path} · 音效库`;
}

function cellText(cell: SampleGroupCell): string {
  return cell.state === 'custom' ? '自定义' : '—';
}

function cellTitle(cell: SampleGroupCell, index: number): string {
  const what = `序号 ${index} · ${BANK_LABEL[cell.bank]} · ${cell.name}`;
  if (cell.state === 'custom') return `${what}：自定义文件 ${cell.key}（点击试听，按住拖动可转移或按住 Alt 复制）`;
  return `${what}：本序号未设置文件（点击试听实际音效，可拖入音效）`;
}

const CELL_CLASS = {
  custom: 'bg-[#ff66ab]/20 text-[#ff9cc8] hover:bg-[#ff66ab]/30',
  empty: 'text-zinc-600 hover:bg-[#28243c] hover:text-zinc-300',
};

/** 文件行（纯渲染函数）。 */
function fileRow(entry: SampleFileEntry, props: BeatmapSamplesPanelProps, drag: BeatmapSamplesDragUiState) {
  const label = sourceLabel(entry);
  const canDrag = Boolean(props.onTransferFile);
  const isDragging = drag.draggingKey === entry.key;
  return (
    <div
      key={entry.key}
      onPointerDown={canDrag ? (e) => drag.onPointerDownSource(e, entry.key) : undefined}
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

/** 纯展示组件，便于直接 Element 树单测与组件复用。 */
export function BeatmapSamplesPanelView(
  props: BeatmapSamplesPanelProps & { drag?: BeatmapSamplesDragUiState },
) {
  const drag = props.drag ?? NOOP_DRAG_UI;
  const { groups, others } = props.view;
  const empty = groups.length === 0 && others.length === 0;
  const canCreateGroupOnDrag =
    Boolean(props.onTransferFile) &&
    drag.draggingKey !== null &&
    parseSampleFileKey(drag.draggingKey) !== null;
  const nextIndex = nextNewSampleIndex(groups);
  const newGroupTargetId = `new-group-${nextIndex}`;
  const pinnedSet = new Set(props.pinnedSampleIndices ?? []);
  const groupIndices = new Set(groups.map((g) => g.index));
  const extraWheelIndices = [
    0,
    ...(props.pinnedSampleIndices ?? []).filter((idx) => idx > 0 && !groupIndices.has(idx)),
  ];
  const showWheelBar = Boolean(props.onRenameGroup || props.onTogglePinGroup || props.onAddPinnedGroup);

  return (
    <div className="@container flex flex-col gap-2 text-xs" data-testid="bs-panel">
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
          return (
            <details
              key={g.index}
              open={gi === 0}
              className={`rounded-md border transition-colors ${groupDropRing}`}
              data-testid={`bs-group-${g.index}`}
              data-bs-drop-group={props.onTransferFile ? `${g.index}|${groupTargetId}` : undefined}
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
                          const displayState = cell.state === 'custom' ? 'custom' : 'empty';
                          const cellKey = sampleFileKey(bank, name, g.index);
                          const cellTargetId = `cell-${g.index}-${bank}-${name}`;
                          const isCellHovered = drag.hoverTarget === cellTargetId;
                          const canDragCell = Boolean(props.onTransferFile) && displayState === 'custom';
                          const hoverClass = isCellHovered
                            ? drag.altCopy
                              ? 'ring-1 ring-emerald-400 bg-emerald-500/25 text-emerald-200'
                              : 'ring-1 ring-[#ff66ab] bg-[#ff66ab]/30 text-white'
                            : '';
                          return (
                            <td key={bank}>
                              <button
                                type="button"
                                className={`h-5 w-full cursor-pointer rounded text-center transition-colors ${CELL_CLASS[displayState]} ${hoverClass} ${
                                  canDragCell ? 'select-none cursor-grab active:cursor-grabbing' : ''
                                }`}
                                data-testid={`bs-cell-${g.index}-${bank}-${name}`}
                                data-state={displayState}
                                data-bs-drop-cell={props.onTransferFile ? `${g.index}|${bank}|${name}` : undefined}
                                title={cellTitle(cell, g.index)}
                                onPointerDown={canDragCell ? (e) => drag.onPointerDownSource(e, cellKey) : undefined}
                                onClick={() => {
                                  if (drag.shouldSuppressClick()) return;
                                  props.onPreviewCell(bank, name, g.index);
                                }}
                              >
                                {cellText(cell)}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {g.files.length > 0 && (
                  <div className="flex flex-col gap-0.5">
                    {g.files.map((f) => fileRow(f, props, drag))}
                  </div>
                )}
              </div>
            </details>
          );
        })}

        {others.length > 0 && (
          <div className="rounded-md border border-[#28243c] bg-[#151322] p-2" data-testid="bs-others">
            <div className="mb-1 text-[10px] text-zinc-500" title="不按序号查找的文件：物件行尾文件名引用的音效等">
              其他文件
            </div>
            <div className="flex flex-col gap-0.5">
              {others.map((f) => fileRow(f, props, drag))}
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

      {drag.draggingKey && drag.pointerPos && (
        <div
          className={`pointer-events-none fixed z-50 flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] shadow-lg ${
            drag.altCopy
              ? 'border-emerald-400/75 bg-[#13221d]/95 text-emerald-200'
              : 'border-[#ff66ab]/75 bg-[#1e1728]/95 text-[#ff9cc8]'
          }`}
          style={{ left: drag.pointerPos.x + 12, top: drag.pointerPos.y + 12 }}
          data-testid="bs-drag-pill"
        >
          <span className="max-w-[180px] truncate font-medium">{drag.draggingKey}</span>
          <span className="rounded bg-white/10 px-1 text-[10px]">
            {drag.altCopy ? '复制' : '移动'}
          </span>
        </div>
      )}
    </div>
  );
}

interface PendingPointerDrag {
  sourceKey: string;
  startX: number;
  startY: number;
  pointerId: number;
  active: boolean;
}

export function BeatmapSamplesPanel(props: BeatmapSamplesPanelProps) {
  const [tracking, setTracking] = useState(false);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [hoverTarget, setHoverTarget] = useState<string | null>(null);
  const [altCopy, setAltCopy] = useState(false);
  const [pointerPos, setPointerPos] = useState<{ x: number; y: number } | null>(null);

  const pendingRef = useRef<PendingPointerDrag | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const onTransferFileRef = useRef(props.onTransferFile);
  useEffect(() => {
    onTransferFileRef.current = props.onTransferFile;
  }, [props.onTransferFile]);

  useEffect(() => () => {
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = null;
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
      setTracking(false);
      setDraggingKey(null);
      setHoverTarget(null);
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
      if (!cur.active) {
        if (!exceedsDragThreshold(cur.startX, cur.startY, e.clientX, e.clientY)) return;
        cur.active = true;
        setDraggingKey(cur.sourceKey);
      }
      setAltCopy(e.altKey);
      setPointerPos({ x: e.clientX, y: e.clientY });
      const hit = resolveDropHitAtPoint(cur.sourceKey, e.clientX, e.clientY);
      setHoverTarget(hit?.targetId ?? null);
    };

    const onPointerUp = (e: PointerEvent) => {
      const cur = pendingRef.current;
      if (!cur || e.pointerId !== cur.pointerId) return;
      if (!cur.active) {
        clearDrag();
        return;
      }
      const hit = resolveDropHitAtPoint(cur.sourceKey, e.clientX, e.clientY);
      const isCopy = e.altKey;
      markSuppressClick();
      clearDrag();
      if (hit && onTransferFileRef.current) {
        onTransferFileRef.current(cur.sourceKey, hit.target, isCopy ? 'copy' : 'move');
      }
    };

    const onPointerCancel = (e: PointerEvent) => {
      const cur = pendingRef.current;
      if (!cur || e.pointerId !== cur.pointerId) return;
      cancelDrag();
    };

    const onKeyChange = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && pendingRef.current?.active) {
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
    window.addEventListener('keydown', onKeyChange);
    window.addEventListener('keyup', onKeyChange);
    window.addEventListener('blur', cancelDrag);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onKeyChange);
      window.removeEventListener('keyup', onKeyChange);
      window.removeEventListener('blur', cancelDrag);
    };
  }, [tracking]);

  const dragUi: BeatmapSamplesDragUiState = {
    draggingKey,
    hoverTarget,
    altCopy,
    pointerPos,
    onPointerDownSource: (e, sourceKey) => {
      if (e.button !== 0 || !onTransferFileRef.current) return;
      const targetEl = e.target as Element | null;
      if (targetEl?.closest?.('[data-bs-action="true"]')) return;
      suppressClickRef.current = false;
      pendingRef.current = {
        sourceKey,
        startX: e.clientX,
        startY: e.clientY,
        pointerId: e.pointerId,
        active: false,
      };
      setTracking(true);
    },
    shouldSuppressClick: () => suppressClickRef.current,
  };

  return <BeatmapSamplesPanelView {...props} drag={dragUi} />;
}
