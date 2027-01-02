import { useEffect, useLayoutEffect, useMemo, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { toast } from 'sonner';
import { validObjectTime, type EditorBeatmap } from './beatmap/editorBeatmap';
import type { TimingPointRow } from './beatmap/types';
import type { EditorSelection } from './core/selection';
import {
  AddTimingPointCommand,
  CommandGroup,
  MoveGreenTimingCommand,
  RemoveTimingPointCommand,
  SetGeneralSettingsCommand,
  UpdateTimingPointCommand,
  type EditorCommand,
} from './history/commands';
import type { EditorHistory } from './history/history';
import { objectVolumeCommands } from './hitsound/objectVolumeOps';
import { applyOpsAsTransaction } from './hitsound/soundEditOps';
import type { VolumeLaneObject } from './layout/TimelineVolumeLane';
import type { EditorDerivedState } from './playfield/derivedState';
import type { GreenLineMove } from './timeline/greenLineDrag';
import { MoveObjectTimesCommand } from './timeline/objectTimeDrag';
import { buildQuickTimingRow, existingTimingAt, quickTimingState, type QuickAddHit, type QuickTimingKind } from './timeline/quickTiming';
import type { TimingAnchor } from './timeline/TimelineCanvas';
import { resolveTimingPopover, timingMarkerKey } from './timeline/timingMarkers';
import { markedTimingRows, remapTimingMarks, setTimingMark, timingPatchPairs, type TimingMarks, type TimingPatch } from './timeline/timingMarks';
import { createVolumeLaneCache } from './timeline/volumeLaneModel';
import { beatLengthFromBpm, buildNewTimingRow, type TimingObjectTimeChange, type TimingPointRowLike } from './timing/timingPanelModel';
import type { AddTimingOptions } from './TimingPointsPanel';

export interface TimingPopoverState {
  key: string;
  rowId?: string | null;
}

export interface UseTimingPointOpsParams {
  beatmap: EditorBeatmap;
  derived: EditorDerivedState;
  selection: EditorSelection;
  history: EditorHistory;
  liveReadOnlyRef: MutableRefObject<boolean>;
  liveReadOnlyMessage: () => string;
  timingPopover: TimingPopoverState | null;
  setTimingPopover: Dispatch<SetStateAction<TimingPopoverState | null>>;
  timingPopoverRow: TimingPointRow | null;
  activeTimingKeyRef: MutableRefObject<string | null>;
  activeTimingRowIdRef: MutableRefObject<string | null>;
  timingAnchorStore: { set(v: TimingAnchor | null): void };
  timingMarksRef: MutableRefObject<TimingMarks>;
  setTimingMarks: Dispatch<SetStateAction<TimingMarks>>;
  timingVolumeTxnRef: MutableRefObject<boolean>;
  timingVolumeAbortRef: MutableRefObject<AbortController | null>;
  objectVolumeTxnRef: MutableRefObject<boolean>;
  objectVolumeAbortRef: MutableRefObject<AbortController | null>;
  timelineHostRef: MutableRefObject<HTMLDivElement | null>;
  moveGreenTimingRef: MutableRefObject<(moves: readonly GreenLineMove[], opts?: { shiftObjectsDelta?: number; shiftObjectIds?: readonly string[] }) => void>;
  timingClickRef: MutableRefObject<(hit: { row: TimingPointRow; anchor: TimingAnchor } | null) => void>;
  endVolumeDragsRef: MutableRefObject<() => void>;
  cancelVolumeLane: () => void;
  closeTimingPopoverRef?: MutableRefObject<() => void>;
}

export function useTimingPointOps({
  beatmap,
  derived,
  selection,
  history,
  liveReadOnlyRef,
  liveReadOnlyMessage,
  timingPopover,
  setTimingPopover,
  timingPopoverRow,
  activeTimingKeyRef,
  activeTimingRowIdRef,
  timingAnchorStore,
  timingMarksRef,
  setTimingMarks,
  timingVolumeTxnRef,
  timingVolumeAbortRef,
  objectVolumeTxnRef,
  objectVolumeAbortRef,
  timelineHostRef,
  moveGreenTimingRef,
  timingClickRef,
  endVolumeDragsRef,
  cancelVolumeLane,
  closeTimingPopoverRef,
}: UseTimingPointOpsParams) {
  const endTimingVolumeDrag = () => {
    timingVolumeAbortRef.current?.abort();
    timingVolumeAbortRef.current = null;
    if (!timingVolumeTxnRef.current) return;
    timingVolumeTxnRef.current = false;
    history.end();
  };

  const closeTimingPopover = (reason?: 'escape') => {
    if (!activeTimingKeyRef.current) return;
    const active = document.activeElement;
    if (reason !== 'escape' && active instanceof HTMLElement && active.closest('[data-testid="timing-popover"]')) {
      active.blur();
    }
    endTimingVolumeDrag();
    activeTimingKeyRef.current = null;
    activeTimingRowIdRef.current = null;
    timingAnchorStore.set(null);
    setTimingPopover(null);
  };
  useLayoutEffect(() => {
    if (closeTimingPopoverRef) closeTimingPopoverRef.current = closeTimingPopover;
  });
  useLayoutEffect(() => {
    moveGreenTimingRef.current = (moves, opts) => {
      if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
      if (!moves.length || history.readOnly) return;
      endVolumeDragsRef.current();
      closeTimingPopover();
      const forwardMap = new Map(moves.map(({ before, after }) => [timingMarkerKey(before), timingMarkerKey(after)]));
      const reverseMap = new Map(moves.map(({ before, after }) => [timingMarkerKey(after), timingMarkerKey(before)]));
      const cmd = new MoveGreenTimingCommand(moves, forwardMap, reverseMap, (keyMap) => {
        setTimingMarks(state => remapTimingMarks(state, keyMap));
      });
      const shiftDelta = opts?.shiftObjectsDelta ?? 0;
      const cmds: EditorCommand[] = [cmd];
      let label = cmd.label;
      if (shiftDelta !== 0) {
        const shiftIdSet = opts?.shiftObjectIds ? new Set(opts.shiftObjectIds) : null;
        const targetObjects = shiftIdSet ? beatmap.data.hitObjects.filter(o => shiftIdSet.has(o.id)) : beatmap.data.hitObjects;
        if (targetObjects.length > 0) {
          const objectChanges = targetObjects.map(object =>
            object.kind === 'spinner'
              ? { id: object.id, time: object.time + shiftDelta, endTime: object.endTime + shiftDelta }
              : { id: object.id, time: object.time + shiftDelta },
          );
          cmds.push(new MoveObjectTimesCommand(beatmap, objectChanges));
          label = shiftIdSet ? '平移红线区间' : '整体平移谱面';
        }
      }
      history.executeBatch([new CommandGroup(label, cmds)]);
    };
  });
  useEffect(() => {
    timingClickRef.current = (hit) => {
      if (!hit) {
        closeTimingPopover();
        return;
      }
      const key = timingMarkerKey(hit.row);
      const rowId = hit.row.id ?? null;
      if (rowId != null ? activeTimingRowIdRef.current === rowId : activeTimingKeyRef.current === key) {
        closeTimingPopover();
        return;
      }
      endTimingVolumeDrag();
      activeTimingKeyRef.current = key;
      activeTimingRowIdRef.current = rowId;
      timingAnchorStore.set(hit.anchor);
      setTimingPopover({ key, rowId });
    };
  });
  const doQuickAddTiming = (kind: QuickTimingKind, hit: QuickAddHit) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    const row = buildQuickTimingRow(beatmap, kind, hit.time, hit.matchMs);
    const existing = quickTimingState(beatmap, hit.time, hit.matchMs)[kind] ?? existingTimingAt(beatmap.controlPoints.rows, kind, row.time);
    if (!existing) applyOpsAsTransaction(history, kind === 'red' ? '添加红线' : '添加绿线', [new AddTimingPointCommand(row)]);
    endTimingVolumeDrag();
    const key = timingMarkerKey(existing ?? row);
    const rowId = (existing ?? row).id ?? null;
    activeTimingRowIdRef.current = rowId;
    activeTimingKeyRef.current = key;
    timingAnchorStore.set(null);
    setTimingPopover({ key, rowId });
  };
  const buildRemoveTimingCommands = (targetRows: readonly TimingPointRow[]): EditorCommand[] =>
    targetRows.map((r) => new RemoveTimingPointCommand(r));
  const doQuickRemoveTiming = (kind: QuickTimingKind, hit: QuickAddHit) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    const key = hit.targets[kind];
    const row = key ? beatmap.controlPoints.rows.find((r) => timingMarkerKey(r) === key) : undefined;
    if (row) applyOpsAsTransaction(history, kind === 'red' ? '删除红线' : '删除绿线', buildRemoveTimingCommands([row]));
  };

  useEffect(() => {
    if (!timingPopover) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t && (t.closest?.('[data-testid="timing-popover"]') || timelineHostRef.current?.contains(t))) return;
      closeTimingPopover();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timingPopover]);

  const doChangeTimingPoint = (patch: TimingPatch, targetKey = activeTimingKeyRef.current) => {
    if (!targetKey) return;
    const rows = beatmap.controlPoints.rows;
    const cur = resolveTimingPopover(beatmap, { key: targetKey, rowId: activeTimingRowIdRef.current });
    if (!cur) return;
    const key = timingMarkerKey(cur);
    const marks = timingMarksRef.current;
    const targets = !cur.uninherited && marks.marked.has(key) ? markedTimingRows(marks, rows) : [cur];
    const cmds = timingPatchPairs(targets, patch).map(({ before, after }) => new UpdateTimingPointCommand(before, after));
    if (cmds.length === 0) return;
    if (timingVolumeTxnRef.current) history.executeBatch(cmds);
    else {
      const svOnly = patch.beatLength !== undefined && patch.sampleSet === undefined && patch.sampleIndex === undefined && patch.volume === undefined;
      const label = svOnly
        ? (targets.length > 1 ? '修改已标记绿线滑条速度' : '修改绿线滑条速度')
        : (targets.length > 1 ? '修改已标记线的音效' : cur.uninherited ? '修改红线音效' : '修改绿线音效');
      applyOpsAsTransaction(history, label, cmds);
    }
  };
  const doMarkTiming = (on: boolean) => {
    const key = timingPopoverRow && timingMarkerKey(timingPopoverRow);
    if (!key) return;
    setTimingMarks((m) => setTimingMark(m, beatmap.controlPoints.rows, key, on));
  };

  const beginTimingVolumeDrag = (label = '修改音量') => {
    if (liveReadOnlyRef.current || timingVolumeTxnRef.current) return;
    timingVolumeTxnRef.current = true;
    history.begin(label);
    const controller = new AbortController();
    timingVolumeAbortRef.current = controller;
    const finish = () => endTimingVolumeDrag();
    window.addEventListener('pointerup', finish, { signal: controller.signal });
    window.addEventListener('pointercancel', finish, { signal: controller.signal });
    window.addEventListener('blur', finish, { signal: controller.signal });
  };

  const endObjectVolumeDrag = () => {
    objectVolumeAbortRef.current?.abort();
    objectVolumeAbortRef.current = null;
    if (!objectVolumeTxnRef.current) return;
    objectVolumeTxnRef.current = false;
    history.end();
  };
  const beginObjectVolumeDrag = (pointerId?: number): boolean => {
    if (liveReadOnlyRef.current) {
      toast.info(liveReadOnlyMessage());
      return false;
    }
    if (objectVolumeTxnRef.current) return true;
    objectVolumeTxnRef.current = true;
    history.begin('修改绿线音量');
    const controller = new AbortController();
    objectVolumeAbortRef.current = controller;
    const finish = (e: PointerEvent) => {
      if (pointerId === undefined || e.pointerId === pointerId) endObjectVolumeDrag();
    };
    window.addEventListener('pointerup', finish, { signal: controller.signal });
    window.addEventListener('pointercancel', finish, { signal: controller.signal });
    window.addEventListener('blur', () => {
      endObjectVolumeDrag();
      cancelVolumeLane();
    }, { signal: controller.signal });
    return true;
  };
  useLayoutEffect(() => {
    endVolumeDragsRef.current = () => {
      endObjectVolumeDrag();
      endTimingVolumeDrag();
      cancelVolumeLane();
    };
  });
  const volumeLane = useMemo(() => createVolumeLaneCache(() => ({
    objects: derived.objects, selected: selection.ids, rows: beatmap.controlPoints.rows,
  })), [beatmap, derived, selection]);
  useEffect(() => {
    const model = beatmap.subscribeChanges(volumeLane.invalidate);
    const selected = selection.subscribe(volumeLane.invalidateSelection);
    const geometry = derived.subscribe(volumeLane.invalidate);
    return () => { model(); selected(); geometry(); };
  }, [beatmap, derived, selection, volumeLane]);

  const applyObjectVolumes = (targets: readonly VolumeLaneObject[], volumePct: number) => {
    if (liveReadOnlyRef.current) return;
    const cmds = objectVolumeCommands(beatmap, targets, volumePct);
    if (cmds.length === 0) return;
    if (objectVolumeTxnRef.current) history.executeBatch(cmds);
    else applyOpsAsTransaction(history, '修改绿线音量', cmds);
  };

  const doAddTimingFromPanel = (
    kind: 'red' | 'green',
    timeMs: number,
    options?: AddTimingOptions,
  ): TimingPointRow | null => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return null; }
    const cp = beatmap.controlPoints;
    const red = cp.timingPointAt(timeMs);
    const activeSv = cp.svAt(timeMs);
    const sample = cp.samplePointAt(timeMs, {
      sampleSet: beatmap.data.general.sampleSet,
      sampleVolume: beatmap.data.general.sampleVolume,
    });
    const hasCustomBpm =
      kind === 'red' &&
      options?.bpm !== undefined &&
      Number.isFinite(options.bpm) &&
      options.bpm >= 1 &&
      options.bpm <= 10000;
    const row = buildNewTimingRow(kind, timeMs, {
      activeRedBeatLength: hasCustomBpm ? beatLengthFromBpm(options!.bpm!) : red.beatLength,
      activeRedMeter: red.meter,
      activeSv,
      sampleSet: sample.sampleSet,
      sampleIndex: sample.sampleIndex,
      volume: sample.volume,
      kiai: cp.kiaiAt(timeMs),
    }) as TimingPointRow;
    const ops: EditorCommand[] = [new AddTimingPointCommand(row)];
    if (
      kind === 'red' &&
      options?.preserveSv &&
      Math.abs(activeSv - 1) > 1e-4 &&
      !cp.rows.some((r) => !r.uninherited && Math.abs(r.time - row.time) < 0.5)
    ) {
      const greenRow = buildNewTimingRow('green', row.time, {
        activeRedBeatLength: row.beatLength,
        activeRedMeter: row.meter,
        activeSv,
        sampleSet: sample.sampleSet,
        sampleIndex: sample.sampleIndex,
        volume: sample.volume,
        kiai: cp.kiaiAt(timeMs),
      }) as TimingPointRow;
      ops.push(new AddTimingPointCommand(greenRow));
    }
    applyOpsAsTransaction(history, options?.label ?? (kind === 'red' ? '添加红线' : '添加绿线'), ops);
    return row;
  };

  const doRemoveTimingsFromPanel = (rows: readonly TimingPointRowLike[]) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    const cmds = buildRemoveTimingCommands(rows as readonly TimingPointRow[]);
    if (cmds.length > 0) applyOpsAsTransaction(history, rows.length > 1 ? '批量删除时间点' : '删除时间点', cmds);
  };

  const doUpdateTimingsFromPanel = (
    updates: readonly { before: TimingPointRowLike; after: TimingPointRowLike }[],
    label: string,
    objectChanges?: readonly TimingObjectTimeChange[],
  ): boolean => {
    if (liveReadOnlyRef.current || history.readOnly) {
      if (!timingVolumeTxnRef.current) toast.info(liveReadOnlyMessage());
      return false;
    }
    const revBefore = history.revision;
    const cmds: EditorCommand[] = updates.map(
      ({ before, after }) => new UpdateTimingPointCommand(before as TimingPointRow, after as TimingPointRow),
    );
    if (objectChanges && objectChanges.length > 0) {
      for (const { before } of updates) {
        const current = before.id && beatmap.getTimingPointById(before.id);
        if (!current || current.time !== before.time || current.beatLength !== before.beatLength) return false;
      }
      for (const { id, time, endTime } of objectChanges) {
        const obj = beatmap.getObject(id);
        if (!obj || !validObjectTime(obj, time, endTime)) return false;
      }
      cmds.push(new MoveObjectTimesCommand(beatmap, objectChanges));
      history.executeBatch([new CommandGroup(label, cmds)]);
    } else if (timingVolumeTxnRef.current) history.executeBatch(cmds);
    else if (cmds.length) applyOpsAsTransaction(history, label, cmds);
    return history.revision !== revBefore;
  };

  const doSetPreviewTime = (timeMs: number) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    const prev = beatmap.data.general;
    const nextPreview = timeMs < 0 ? -1 : Math.round(timeMs);
    if (prev.previewTime === nextPreview) return;
    const label = nextPreview < 0 ? '清除预览点' : '设置预览点';
    applyOpsAsTransaction(
      history,
      label,
      [new SetGeneralSettingsCommand(prev, { ...prev, previewTime: nextPreview }, label)],
    );
  };

  return {
    closeTimingPopover,
    doQuickAddTiming,
    doQuickRemoveTiming,
    doChangeTimingPoint,
    doMarkTiming,
    beginTimingVolumeDrag,
    endTimingVolumeDrag,
    beginObjectVolumeDrag,
    endObjectVolumeDrag,
    volumeLane,
    applyObjectVolumes,
    doAddTimingFromPanel,
    doRemoveTimingsFromPanel,
    doUpdateTimingsFromPanel,
    doSetPreviewTime,
  };
}
