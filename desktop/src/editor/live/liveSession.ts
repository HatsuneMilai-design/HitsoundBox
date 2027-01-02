import { assignTimingPointIds, compareTimingPoints } from '../beatmap/controlPoints';
// 协同直播核心会话管理器（前端编辑器唯一权威状态机）。
// - 兼容 React useSyncExternalStore（仅在房间/成员/权限/状态变化时通知 React）
// - 高频光标、画笔、时间标线、选区与拖拽预览留在 overlay 对象中供三块 Canvas 60fps 直读，零 React 重渲染。

import {
  difficultyDisplayName,
  prepareSwitchTarget,
  type DifficultySet,
  type StoredDifficulty,
} from '../beatmap/difficultySet';
import { getPublicSiteOrigin } from '@/lib/desktopBridge';
import type { EditorBeatmapData, HitObject, TimingPointRow } from '../beatmap/types';
import type { LiveViewerAssetStore } from './liveViewerAssets';
import { prepareHostRejoinAssets } from './liveHostRejoin';
import { normalizeLiveLatencyMs } from './liveLatency';
import {
  LiveApiError,
  checkLiveBlobs,
  closeLiveRoom,
  createLiveRoom,
  liveBlobUrl,
  requestLiveTicket,
  sha256Blob,
  uploadLiveBlob,
  uploadLiveBlobBatch,
} from './liveApi';
import {
  LIVE_DOWNLOAD_CONCURRENCY,
  LIVE_UPLOAD_CONCURRENCY,
  buildLiveUploadUnits,
  hashCandidatesBounded,
  runWithTransientRetry,
  type LiveAssetCandidate,
  type LiveUploadGroup,
  type LiveUploadTask,
} from './liveAssetTransfer';
import {
  downloadAndUnpackMirrorBeatmap,
  extractMirrorSnapshotAssets,
  findMirrorBackgroundBlob,
  loadDifficultyFromMirrorArchive,
  mimeTypeForMediaName,
  probeMirrorBeatmapSet,
} from './liveMirror';
import type { OszArchive } from '../import/oszImport';
import {
  brushStrokeAlpha,
  type LiveBrushStroke,
  type LiveCanvasOverlaySource,
  type LiveRemoteCursor,
  type LiveRemotePreview,
  type LiveRemoteSelection,
} from './liveCanvasOverlay';
import {
  decideViewerHostSwitchAction,
  parseLiveStoredDifficulty,
  resolveLiveBackgroundRef,
} from './liveDifficulty';
import {
  LIVE_BRUSH_FADE_MS,
  LIVE_BRUSH_HOLD_MS,
  LIVE_CHAT_COOLDOWN_MS,
  LIVE_MAX_BACKGROUND_FILES,
  LIVE_MAX_BLOB_BYTES,
  LIVE_MAX_DIFFICULTIES,
  LIVE_MAX_DIFFICULTY_BLOB_BYTES,
  LIVE_MAX_EMBEDDED_SAMPLE_KEYS,
  LIVE_MAX_ROOM_BLOBS,
  LIVE_MAX_SNAPSHOT_BYTES,
  LIVE_PROTOCOL_VERSION,
  LIVE_WS_CLOSE_REPLACED,
  applyLiveOpToData,
  isSafeLiveRecordKey,
  isValidLiveAssetRefInput,
  isValidLiveChatMessage,
  isValidLiveOp,
  isValidSnapshotBeatmap,
  normalizeLiveTimingPointsInPlace,
  patchedHitObject,
  patchedTimingPoints,
  conflictKeysIntersect,
  liveTimingPatchSize,
  liveOpConflictKeys,
  fitsLiveOpBytes,
  sanitizeMirrorHashes,
  sanitizeLiveChatText,
  sanitizeLiveDifficultySet,
  sanitizeLiveGuestId,
  sanitizeLiveUsername,
  type LiveAssetManifest,
  type LiveAssetRef,
  type LiveAtomicOp,
  type LiveClientToServerMessage,
  type LiveBrushPayload,
  type LiveEphemeralMessage,
  type LiveHitObjectPatch,
  type LiveIceServer,
  type LiveMapSnapshot,
  type LiveParticipant,
  type LiveRoomSettings,
  type LiveServerToClientMessage,
  type LiveTransportMode,
  isValidLiveHitObject,
} from './protocol';
import {
  appendOptimisticChatMessage,
  mergeChatHistory,
  reconcileIncomingChatMessage,
  removePendingChatMessage,
  type LiveChatUiMessage,
} from './liveChatFormat';
import { LiveRtcMesh } from './rtcMesh';

const HOST_SNAPSHOT_ACK_TIMEOUT_MS = 10_000;
const OP_COALESCE_INTERVAL_MS = 45;
const OP_RATE_LIMIT_RETRY_BASE_MS = 250;
const OP_RATE_LIMIT_MAX_RETRIES = 2;

function coalescableOpTargetKey(op: LiveAtomicOp): string | null {
  if (op.kind === 'patch-timing-points') {
    if ((op.patch.add && op.patch.add.length > 0) || (op.patch.remove && op.patch.remove.length > 0)) {
      return null;
    }
    if (!op.patch.update || op.patch.update.length === 0) return null;
    return 'timing-update';
  }
  if (op.kind === 'patch-objects') {
    if (op.patches.length === 0) return null;
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const p of op.patches) {
      if (p.replace || p.spanCount !== undefined || seen.has(p.id)) return null;
      seen.add(p.id);
      ids.push(p.id);
    }
    ids.sort();
    return `objects:${ids.join(',')}`;
  }
  return null;
}

function mergeHitObjectPatch(prev: LiveHitObjectPatch, next: LiveHitObjectPatch): LiveHitObjectPatch | null {
  if (prev.replace || next.replace || prev.spanCount !== undefined || next.spanCount !== undefined) {
    return null;
  }
  if (prev.curvePoints && !next.curvePoints && (next.x !== undefined || next.y !== undefined)) {
    return null;
  }
  if ((prev.edgeSounds && next.edgeSoundPatches) || (prev.edgeSets && next.edgeSetPatches)) {
    return null;
  }
  const merged: LiveHitObjectPatch = { ...structuredClone(prev), ...structuredClone(next) };
  if (next.edgeSounds) {
    delete merged.edgeSoundPatches;
  } else if (prev.edgeSoundPatches && next.edgeSoundPatches) {
    const byIndex = new Map<number, { index: number; flags: NonNullable<LiveHitObjectPatch['hitSound']> }>();
    for (const item of prev.edgeSoundPatches) byIndex.set(item.index, { index: item.index, flags: { ...item.flags } });
    for (const item of next.edgeSoundPatches) byIndex.set(item.index, { index: item.index, flags: { ...item.flags } });
    merged.edgeSoundPatches = [...byIndex.values()];
  }
  if (next.edgeSets) {
    delete merged.edgeSetPatches;
  } else if (prev.edgeSetPatches && next.edgeSetPatches) {
    const byIndex = new Map<number, { index: number; sets: NonNullable<LiveHitObjectPatch['edgeSets']>[number] }>();
    for (const item of prev.edgeSetPatches) byIndex.set(item.index, { index: item.index, sets: { ...item.sets } });
    for (const item of next.edgeSetPatches) byIndex.set(item.index, { index: item.index, sets: { ...item.sets } });
    merged.edgeSetPatches = [...byIndex.values()];
  }
  return merged;
}

function tryCoalesceLocalOp(prev: LiveAtomicOp, next: LiveAtomicOp): LiveAtomicOp | null {
  const prevKey = coalescableOpTargetKey(prev);
  const nextKey = coalescableOpTargetKey(next);
  if (!prevKey || prevKey !== nextKey) return null;

  if (prev.kind === 'patch-timing-points' && next.kind === 'patch-timing-points') {
    const byId = new Map<
      string,
      { id: string; after: NonNullable<typeof prev.patch.update>[number]['after']; slot?: number }
    >();
    for (const item of prev.patch.update ?? []) {
      byId.set(item.id, structuredClone(item));
    }
    for (const item of next.patch.update ?? []) {
      const existing = byId.get(item.id);
      const cloned = structuredClone(item);
      if (
        cloned.slot === undefined &&
        existing?.slot !== undefined &&
        compareTimingPoints(existing.after, cloned.after) === 0
      ) {
        cloned.slot = existing.slot;
      }
      byId.set(item.id, cloned);
    }
    return {
      kind: 'patch-timing-points',
      patch: { update: [...byId.values()] },
    };
  }

  if (prev.kind === 'patch-objects' && next.kind === 'patch-objects') {
    const prevById = new Map(prev.patches.map((p) => [p.id, p]));
    const mergedPatches: LiveHitObjectPatch[] = [];
    for (const nextPatch of next.patches) {
      const prevPatch = prevById.get(nextPatch.id);
      if (!prevPatch) return null;
      const merged = mergeHitObjectPatch(prevPatch, nextPatch);
      if (!merged) return null;
      mergedPatches.push(merged);
    }
    return { kind: 'patch-objects', patches: mergedPatches };
  }

  return null;
}

function fitsLocalOpFrame(mapId: string, op: LiveAtomicOp): boolean {
  const frame = { type: 'op' as const, opId: 'op_0000000000_00000', mapId, op };
  const bytes = new TextEncoder().encode(JSON.stringify(frame)).byteLength;
  return isValidLiveOp(op) && fitsLiveOpBytes(op, bytes);
}

interface LocalOpSupersessionState {
  latestSeq: Map<string, number>;
  latestTimingRows: Map<
    string,
    { seq: number; addedSeq?: number; kind: 'present' | 'removed'; row?: TimingPointRow & { slot?: number } }
  >;
  latestObjects: Map<string, { seq: number; kind: 'added' | 'removed'; obj?: HitObject }>;
  localTimingPoints: TimingPointRow[] | null;
}

function createLocalOpSupersessionState(): LocalOpSupersessionState {
  return {
    latestSeq: new Map(),
    latestTimingRows: new Map(),
    latestObjects: new Map(),
    localTimingPoints: null,
  };
}

function clearLocalOpSupersessionState(state: LocalOpSupersessionState): void {
  state.latestSeq.clear();
  state.latestTimingRows.clear();
  state.latestObjects.clear();
  state.localTimingPoints = null;
}

function applyTimingOpToList(rows: TimingPointRow[], op: LiveAtomicOp): TimingPointRow[] {
  if (op.kind === 'patch-timing-points') {
    return patchedTimingPoints(rows, op.patch);
  }
  if (op.kind === 'batch') {
    let cur = rows;
    for (const child of op.ops) cur = applyTimingOpToList(cur, child);
    return cur;
  }
  return rows;
}

function collectTimingOpIds(op: LiveAtomicOp, out: Set<string>): void {
  if (op.kind === 'batch') {
    for (const child of op.ops) collectTimingOpIds(child, out);
    return;
  }
  if (op.kind !== 'patch-timing-points') return;
  for (const row of op.patch.add ?? []) if (row.id) out.add(row.id);
  for (const item of op.patch.update ?? []) out.add(item.id);
  for (const id of op.patch.remove ?? []) out.add(id);
}

function rebindTimingOpSlotsToLocalOrder(
  op: LiveAtomicOp,
  localRows: TimingPointRow[],
  baseServerRows: TimingPointRow[],
  options?: { isRetry?: boolean; pendingTimingIds?: Set<string> },
): LiveAtomicOp {
  if (op.kind === 'batch') {
    let curBase = baseServerRows;
    const ops: LiveAtomicOp[] = [];
    for (const child of op.ops) {
      const rebound = rebindTimingOpSlotsToLocalOrder(child, localRows, curBase, options);
      ops.push(rebound);
      curBase = applyTimingOpToList(curBase, rebound);
    }
    return { kind: 'batch', ops };
  }
  if (op.kind !== 'patch-timing-points') return op;

  const patch = structuredClone(op.patch);
  const removedIds = new Set(patch.remove ?? []);
  const localIndexById = new Map<string, number>();
  for (let i = 0; i < localRows.length; i++) {
    const id = localRows[i]?.id;
    if (id) localIndexById.set(id, i);
  }

  const groupKeyOf = (row: Pick<TimingPointRow, 'time' | 'uninherited'>) =>
    `${row.time}:${row.uninherited ? 1 : 0}`;
  const baseRowById = new Map<string, TimingPointRow>();
  for (const row of baseServerRows) {
    if (row.id) baseRowById.set(row.id, row);
  }

  const targetedByGroup = new Map<string, Set<string>>();
  const markTarget = (id: string, row: Pick<TimingPointRow, 'time' | 'uninherited'>) => {
    const gk = groupKeyOf(row);
    let set = targetedByGroup.get(gk);
    if (!set) {
      set = new Set();
      targetedByGroup.set(gk, set);
    }
    set.add(id);
  };

  for (const row of patch.add ?? []) {
    if (!row.id || !localIndexById.has(row.id)) continue;
    if (row.slot !== undefined || options?.isRetry) {
      markTarget(row.id, row);
    }
  }

  for (const item of patch.update ?? []) {
    if (!localIndexById.has(item.id)) continue;
    const baseRow = baseRowById.get(item.id);
    const groupChangedOnServer = !baseRow || compareTimingPoints(baseRow, item.after) !== 0;
    const hasPending = options?.pendingTimingIds?.has(item.id) ?? false;
    if (item.slot !== undefined || hasPending || (options?.isRetry && groupChangedOnServer)) {
      markTarget(item.id, item.after);
    }
  }

  if (targetedByGroup.size === 0) {
    return { kind: 'patch-timing-points', patch };
  }

  const updatedIds = new Set((patch.update ?? []).map((u) => u.id));
  const newGroupOfUpdated = new Map<string, string>();
  for (const item of patch.update ?? []) {
    newGroupOfUpdated.set(item.id, groupKeyOf(item.after));
  }

  const computedSlotById = new Map<string, number>();
  for (const [gk, targetIds] of targetedByGroup) {
    const freeIds: string[] = [];
    for (const row of baseServerRows) {
      const id = row.id;
      if (!id || removedIds.has(id) || targetIds.has(id)) continue;
      if (updatedIds.has(id)) {
        if (newGroupOfUpdated.get(id) === gk) freeIds.push(id);
      } else if (groupKeyOf(row) === gk) {
        freeIds.push(id);
      }
    }
    for (const row of patch.add ?? []) {
      if (row.id && !targetIds.has(row.id) && groupKeyOf(row) === gk) {
        freeIds.push(row.id);
      }
    }

    const orderedTargets = [...targetIds].sort(
      (a, b) => (localIndexById.get(a) ?? 0) - (localIndexById.get(b) ?? 0),
    );
    if (freeIds.length === 0 && orderedTargets.length === 1) {
      continue;
    }

    for (let ti = 0; ti < orderedTargets.length; ti++) {
      const tid = orderedTargets[ti]!;
      const tLocalIdx = localIndexById.get(tid)!;
      let freeBefore = 0;
      for (const fid of freeIds) {
        const fLocalIdx = localIndexById.get(fid);
        if (fLocalIdx !== undefined && fLocalIdx < tLocalIdx) {
          freeBefore++;
        }
      }
      computedSlotById.set(tid, freeBefore + ti);
    }
  }

  if (patch.add) {
    for (const row of patch.add) {
      if (row.id && computedSlotById.has(row.id)) {
        row.slot = computedSlotById.get(row.id);
      }
    }
  }
  if (patch.update) {
    for (const item of patch.update) {
      if (computedSlotById.has(item.id)) {
        item.slot = computedSlotById.get(item.id);
      }
    }
  }

  return { kind: 'patch-timing-points', patch };
}

function recordOpSupersession(op: LiveAtomicOp, seq: number, state: LocalOpSupersessionState): void {
  switch (op.kind) {
    case 'batch':
      for (const child of op.ops) recordOpSupersession(child, seq, state);
      break;
    case 'add-objects':
      for (const obj of op.objects) {
        state.latestSeq.set(`object:${obj.id}:*`, seq);
        state.latestObjects.set(obj.id, { seq, kind: 'added', obj: structuredClone(obj) });
      }
      break;
    case 'remove-objects':
      for (const id of op.ids) {
        state.latestSeq.set(`object:${id}:*`, seq);
        state.latestObjects.set(id, { seq, kind: 'removed' });
      }
      break;
    case 'patch-timing-points':
      for (const id of op.patch.remove ?? []) {
        state.latestSeq.set(`timing:${id}`, seq);
        state.latestTimingRows.set(id, { seq, kind: 'removed' });
      }
      for (const item of op.patch.update ?? []) {
        state.latestSeq.set(`timing:${item.id}`, seq);
        const prev = state.latestTimingRows.get(item.id);
        const inheritedSlot =
          item.slot !== undefined
            ? item.slot
            : prev?.kind === 'present' &&
                prev.row &&
                prev.row.slot !== undefined &&
                compareTimingPoints(prev.row, item.after) === 0
              ? prev.row.slot
              : undefined;
        state.latestTimingRows.set(item.id, {
          seq,
          addedSeq: prev?.addedSeq,
          kind: 'present',
          row: structuredClone({
            ...item.after,
            id: item.id,
            ...(inheritedSlot !== undefined ? { slot: inheritedSlot } : {}),
          }),
        });
      }
      for (const row of op.patch.add ?? []) {
        if (!row.id) continue;
        state.latestSeq.set(`timing:${row.id}`, seq);
        state.latestTimingRows.set(row.id, {
          seq,
          addedSeq: seq,
          kind: 'present',
          row: structuredClone(row),
        });
      }
      break;
    case 'patch-bookmarks':
      for (const ms of op.add ?? []) state.latestSeq.set(`bookmark:${ms}`, seq);
      for (const ms of op.remove ?? []) state.latestSeq.set(`bookmark:${ms}`, seq);
      break;
    case 'patch-objects':
      for (const p of op.patches) {
        const tracked = state.latestObjects.get(p.id);
        if (tracked?.kind === 'added' && tracked.obj) {
          tracked.obj = patchedHitObject(tracked.obj, p);
        }
        if (p.replace) {
          state.latestSeq.set(`object:${p.id}:*`, seq);
          continue;
        }
        const prefix = `object:${p.id}:`;
        for (const [field, value] of Object.entries(p)) {
          if (field === 'id' || value === undefined) continue;
          if (field === 'edgeSounds') {
            state.latestSeq.set(`${prefix}edgeSounds`, seq);
            state.latestSeq.set(`${prefix}edgeSound:*`, seq);
          } else if (field === 'edgeSets') {
            state.latestSeq.set(`${prefix}edgeSets`, seq);
            state.latestSeq.set(`${prefix}edgeSet:*`, seq);
          } else if (field === 'edgeSoundPatches') {
            for (const e of p.edgeSoundPatches ?? []) state.latestSeq.set(`${prefix}edgeSound:${e.index}`, seq);
          } else if (field === 'edgeSetPatches') {
            for (const e of p.edgeSetPatches ?? []) state.latestSeq.set(`${prefix}edgeSet:${e.index}`, seq);
          } else if (field === 'spanCount') {
            state.latestSeq.set(`${prefix}spanCount`, seq);
            state.latestSeq.set(`${prefix}edgeSounds`, seq);
            state.latestSeq.set(`${prefix}edgeSets`, seq);
            state.latestSeq.set(`${prefix}edgeSound:*`, seq);
            state.latestSeq.set(`${prefix}edgeSet:*`, seq);
          } else {
            state.latestSeq.set(`${prefix}${field}`, seq);
          }
        }
      }
      break;
    case 'set-sample-file':
      state.latestSeq.set(`sample:${op.key}`, seq);
      break;
    case 'set-difficulty':
    case 'set-metadata':
    case 'set-general':
    case 'set-colours':
    case 'set-background':
      state.latestSeq.set(`doc:${op.kind}`, seq);
      break;
    default:
      break;
  }
}

function filterUnsupersededOp(
  op: LiveAtomicOp,
  seq: number | undefined,
  state: LocalOpSupersessionState,
): LiveAtomicOp | null {
  if (seq === undefined) return op;
  const latestItemSeq = state.latestSeq;
  if (op.kind === 'batch') {
    const filtered: LiveAtomicOp[] = [];
    for (const child of op.ops) {
      const nextChild = filterUnsupersededOp(child, seq, state);
      if (nextChild) filtered.push(nextChild);
    }
    if (filtered.length === 0) return null;
    return filtered.length === 1 ? filtered[0] : { kind: 'batch', ops: filtered };
  }
  if (op.kind === 'add-objects') {
    const objects: HitObject[] = [];
    for (const obj of op.objects) {
      if ((latestItemSeq.get(`object:${obj.id}:*`) ?? 0) > seq) continue;
      const tracked = state.latestObjects.get(obj.id);
      if (tracked?.kind === 'added' && tracked.obj) {
        objects.push(structuredClone(tracked.obj));
      } else {
        objects.push(structuredClone(obj));
      }
    }
    if (objects.length === 0) return null;
    return { kind: 'add-objects', objects };
  }
  if (op.kind === 'remove-objects') {
    const ids = op.ids.filter((id) => (latestItemSeq.get(`object:${id}:*`) ?? 0) <= seq);
    if (ids.length === 0) return null;
    return { kind: 'remove-objects', ids };
  }
  if (op.kind === 'patch-timing-points') {
    const added: (TimingPointRow & { slot?: number })[] = [];
    for (const row of op.patch.add ?? []) {
      if (!row.id) {
        added.push(structuredClone(row));
        continue;
      }
      const latest = state.latestTimingRows.get(row.id);
      if (latest && latest.seq > seq) {
        if (latest.kind === 'removed') continue;
        if (latest.addedSeq !== undefined && latest.addedSeq > seq) continue;
        if (latest.kind === 'present' && latest.row) {
          added.push(structuredClone(latest.row));
          continue;
        }
      }
      added.push(structuredClone(row));
    }
    const updates = (op.patch.update ?? [])
      .filter((item) => (latestItemSeq.get(`timing:${item.id}`) ?? 0) <= seq)
      .map((item) => structuredClone(item));
    const removes = (op.patch.remove ?? []).filter(
      (id) => (latestItemSeq.get(`timing:${id}`) ?? 0) <= seq,
    );
    if (added.length === 0 && updates.length === 0 && removes.length === 0) return null;
    const patch: Extract<LiveAtomicOp, { kind: 'patch-timing-points' }>['patch'] = {};
    if (added.length > 0) patch.add = added;
    if (updates.length > 0) patch.update = updates;
    if (removes.length > 0) patch.remove = removes;
    return { kind: 'patch-timing-points', patch };
  }
  if (op.kind === 'patch-bookmarks') {
    const add = (op.add ?? []).filter((ms) => (latestItemSeq.get(`bookmark:${ms}`) ?? 0) <= seq);
    const remove = (op.remove ?? []).filter((ms) => (latestItemSeq.get(`bookmark:${ms}`) ?? 0) <= seq);
    if (add.length === 0 && remove.length === 0) return null;
    return {
      kind: 'patch-bookmarks',
      ...(add.length > 0 ? { add } : {}),
      ...(remove.length > 0 ? { remove } : {}),
    };
  }
  if (op.kind === 'patch-objects') {
    const filteredPatches: LiveHitObjectPatch[] = [];
    for (const p of op.patches) {
      const prefix = `object:${p.id}:`;
      if ((latestItemSeq.get(`${prefix}*`) ?? 0) > seq) continue;
      if (p.replace || p.spanCount !== undefined) {
        filteredPatches.push(structuredClone(p));
        continue;
      }
      const nextPatch: LiveHitObjectPatch = { id: p.id };
      let keptFields = 0;
      for (const [field, value] of Object.entries(p)) {
        if (field === 'id' || value === undefined) continue;
        if (field === 'edgeSoundPatches') {
          if ((latestItemSeq.get(`${prefix}edgeSound:*`) ?? 0) > seq) continue;
          const kept = (p.edgeSoundPatches ?? []).filter(
            (e) => (latestItemSeq.get(`${prefix}edgeSound:${e.index}`) ?? 0) <= seq,
          );
          if (kept.length > 0) {
            nextPatch.edgeSoundPatches = structuredClone(kept);
            keptFields++;
          }
        } else if (field === 'edgeSetPatches') {
          if ((latestItemSeq.get(`${prefix}edgeSet:*`) ?? 0) > seq) continue;
          const kept = (p.edgeSetPatches ?? []).filter(
            (e) => (latestItemSeq.get(`${prefix}edgeSet:${e.index}`) ?? 0) <= seq,
          );
          if (kept.length > 0) {
            nextPatch.edgeSetPatches = structuredClone(kept);
            keptFields++;
          }
        } else if (field === 'edgeSounds') {
          if (
            (latestItemSeq.get(`${prefix}edgeSounds`) ?? 0) > seq ||
            (latestItemSeq.get(`${prefix}edgeSound:*`) ?? 0) > seq
          ) {
            continue;
          }
          const arr = p.edgeSounds ?? [];
          const supersededAnyIndex = arr.some(
            (_, idx) => (latestItemSeq.get(`${prefix}edgeSound:${idx}`) ?? 0) > seq,
          );
          if (!supersededAnyIndex) {
            nextPatch.edgeSounds = structuredClone(arr);
            keptFields++;
          } else {
            const partial = arr
              .map((flags, index) => ({ index, flags }))
              .filter((e) => (latestItemSeq.get(`${prefix}edgeSound:${e.index}`) ?? 0) <= seq);
            if (partial.length > 0) {
              nextPatch.edgeSoundPatches = structuredClone(partial);
              keptFields++;
            }
          }
        } else if (field === 'edgeSets') {
          if (
            (latestItemSeq.get(`${prefix}edgeSets`) ?? 0) > seq ||
            (latestItemSeq.get(`${prefix}edgeSet:*`) ?? 0) > seq
          ) {
            continue;
          }
          const arr = p.edgeSets ?? [];
          const supersededAnyIndex = arr.some(
            (_, idx) => (latestItemSeq.get(`${prefix}edgeSet:${idx}`) ?? 0) > seq,
          );
          if (!supersededAnyIndex) {
            nextPatch.edgeSets = structuredClone(arr);
            keptFields++;
          } else {
            const partial = arr
              .map((sets, index) => ({ index, sets }))
              .filter((e) => (latestItemSeq.get(`${prefix}edgeSet:${e.index}`) ?? 0) <= seq);
            if (partial.length > 0) {
              nextPatch.edgeSetPatches = structuredClone(partial);
              keptFields++;
            }
          }
        } else if ((latestItemSeq.get(`${prefix}${field}`) ?? 0) <= seq) {
          (nextPatch as unknown as Record<string, unknown>)[field] = structuredClone(value);
          keptFields++;
        }
      }
      if (keptFields > 0) filteredPatches.push(nextPatch);
    }
    if (filteredPatches.length === 0) return null;
    return { kind: 'patch-objects', patches: filteredPatches };
  }
  if (op.kind === 'set-sample-file') {
    return (latestItemSeq.get(`sample:${op.key}`) ?? 0) <= seq ? op : null;
  }
  if (
    op.kind === 'set-difficulty' ||
    op.kind === 'set-metadata' ||
    op.kind === 'set-general' ||
    op.kind === 'set-colours' ||
    op.kind === 'set-background'
  ) {
    return (latestItemSeq.get(`doc:${op.kind}`) ?? 0) <= seq ? op : null;
  }
  return op;
}

export type LivePhase = 'idle' | 'starting' | 'joining' | 'connected' | 'reconnecting' | 'closed';

export interface LiveUploadProgress {
  done: number;
  total: number;
  /** 同步阶段：主播上传 / 观众从官网镜像加载 / 观众从直播源同步。 */
  mode?: 'upload' | 'mirror-download' | 'download';
  /** 0-100 字节进度百分比（可选）。 */
  percent?: number;
  /** 兼容旧版进度展示，当前不再设置。 */
  viaP2p?: boolean;
}

export type LivePenMode = 'off' | 'hold' | 'pinned';

export interface LiveUiSnapshot {
  phase: LivePhase;
  latencyMs: number | null;
  code: string | null;
  shareUrl: string | null;
  self: LiveParticipant | null;
  room: LiveRoomSettings | null;
  participants: LiveParticipant[];
  followClientId: string | null;
  hostDifficultyId: string | null;
  viewingDifficultyId: string | null;
  availableDifficultyIds: readonly string[];
  /** 已启用官网镜像直连加载时的谱面集 ID（null = 非官网图或走本地同步）。 */
  mirrorSetId: number | null;
  penActive: boolean;
  uploadProgress: LiveUploadProgress | null;
  audioUnlockNeeded: boolean;
  rtcOpenCount: number;
  error: string | null;
  closedReason: string | null;
}

export interface LiveLocalAssetsInput {
  audio: { filename: string; blob: Blob } | null;
  background: { filename: string; blob: Blob } | null;
  embeddedSamples: ReadonlyArray<{ filename: string; blob: Blob }>;
  /** 谱面集其余可查看难度（id + 序列化后的 StoredDifficulty JSON Blob）。 */
  difficulties?: ReadonlyArray<{ id: string; filename: string; blob: Blob }>;
  /** 谱面集其余难度使用的不同背景图。 */
  backgroundFiles?: ReadonlyArray<{ filename: string; blob: Blob }>;
  /** 已上传 osu! 官网的谱面集 ID（>0 时观众优先直连镜像加载，跳过本地音频/原包上传）。 */
  mirrorSetId?: number | null;
  /** true = 由镜像链接直接导入，已确认镜像存在无需二次探测。 */
  mirrorVerified?: boolean;
  /** 镜像原包中已包含的内嵌样本文件名（小写）；不在此集合内的属于主播本地新增，仍会同步。 */
  mirrorSampleNames?: ReadonlySet<string> | null;
}

interface HostSnapshotRefresh {
  isSameProject: () => boolean;
  refresh: () => void;
}

export interface LiveMapApplyOptions {
  /** resetForSnapshot connects the editor's actual save cache to this session. */
  bindViewerAssets?: (store: LiveViewerAssetStore) => void;
  preserveAudio?: boolean;
  preserveBackground?: boolean;
  preserveEmbeddedSamples?: boolean;
  preserveTime?: boolean;
}

export type LiveDifficultyLoadResult =
  | {
      ok: true;
      beatmap: EditorBeatmapData;
      formatVersion: number;
      sampleMap: Record<string, string>;
      isHostDifficulty: boolean;
      backgroundRef: LiveAssetRef | null;
      difficultySet: DifficultySet | null;
    }
  | { ok: false; reason: string; cancelled?: boolean };

export interface LiveHostRejoinContext {
  code: string;
  assets: LiveLocalAssetsInput;
  signal: AbortSignal;
  isCurrent: () => boolean;
}

export interface LiveSessionCallbacks {
  onRoomClosed?: (reason: string) => void;
  /** Return true only after installing the snapshot and binding a saveable copy to this account. */
  onHostRejoin?: (snapshot: LiveMapSnapshot, context: LiveHostRejoinContext) => boolean | Promise<boolean>;
  onRemoteMapSnapshot: (snapshot: LiveMapSnapshot, opts?: LiveMapApplyOptions) => void;
  onRemoteDifficultySetUpdate?: (difficultySet: DifficultySet) => void;
  onReturnToHostDifficulty?: () => void;
  onRemoteOp: (op: LiveAtomicOp, actorId: string, rev: number, timingSlots?: ReadonlySet<string>) => void;
  /** Reconcile an already-open editor without switching project, assets or playback. */
  onReconciledBeatmap?: (beatmap: EditorBeatmapData, conflictKeys?: ReadonlySet<string>) => void;
  onRemoteAudio: (filename: string, bytes: ArrayBuffer) => void;
  onRemoteBackground: (blob: Blob | null) => void;
  onRejectedEmbeddedSample?: (filename: string, rejectedSha256?: string) => void;
  onRemoteEmbeddedSample: (filename: string, blob: Blob, current?: () => boolean) => void;
  onFollowPlaybackSync: (timeMs: number, isPlaying: boolean, rate: number) => boolean;
  onReadOnlyChange: (readOnly: boolean) => void;
  onToast?: (kind: 'info' | 'success' | 'error' | 'warning', message: string) => void;
}

const RTC_CURSOR_INTERVAL_MS = 32;
const WS_CURSOR_INTERVAL_MS = 180;
const VIEWER_PRESENCE_INTERVAL_MS = 200;
const WS_RELAY_VIEWER_PRESENCE_INTERVAL_MS = 250;
const RTC_EPHEMERAL_WINDOW_MS = 1500;
const RTC_BRUSH_WINDOW_MS = 5000;
const RTC_BRUSH_HISTORY_LIMIT = 128;
const RTC_BRUSH_INTERVAL_MS = 28;
const WS_BRUSH_INTERVAL_MS = 140;
const RTC_PREVIEW_INTERVAL_MS = 45;
const WS_PREVIEW_INTERVAL_MS = 200;
const HEARTBEAT_MS = 5_000;
const MAX_PENDING_PINGS = 8;
const STALE_LATENCY_MISSES = 3;
const GUEST_NAME_STORAGE_KEY = 'hsb_live_guest_name';
const GUEST_ID_STORAGE_KEY = 'hsb_live_guest_id';
let fallbackMemoryGuestId: string | null = null;

function brushStrokeKey(from: string, strokeId: string): string {
  return `${from}:${strokeId}`;
}

function brushSignature(payload: LiveBrushPayload): string {
  return JSON.stringify([payload.from, payload.strokeId, payload.phase, payload.timeMs, payload.points]);
}

function getOrCreateGuestId(): string {
  try {
    const existing = sanitizeLiveGuestId(window.localStorage.getItem(GUEST_ID_STORAGE_KEY));
    if (existing) return existing;
  } catch {
    // ignore storage access errors
  }
  if (fallbackMemoryGuestId) return fallbackMemoryGuestId;
  let generated = '';
  try {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    generated = `g_${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  } catch {
    generated = `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  }
  fallbackMemoryGuestId = generated;
  try {
    window.localStorage.setItem(GUEST_ID_STORAGE_KEY, generated);
  } catch {
    // ignore storage quota
  }
  return generated;
}

function loadSavedGuestName(): string | undefined {
  try {
    const raw = window.localStorage.getItem(GUEST_NAME_STORAGE_KEY);
    return raw ? sanitizeLiveUsername(raw, '') || undefined : undefined;
  } catch {
    return undefined;
  }
}

function saveGuestName(name: string): void {
  try {
    window.localStorage.setItem(GUEST_NAME_STORAGE_KEY, name);
  } catch {
    // ignore storage quota
  }
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function positiveSetId(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 && raw <= 2_147_483_647 ? raw : null;
}

function sanitizeAssetRefRecord(
  raw: unknown,
  limit: number,
  lowercaseKeys: boolean,
): Record<string, LiveAssetRef> {
  const out = Object.create(null) as Record<string, LiveAssetRef>;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let count = 0;
  for (const [rawKey, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= limit) break;
    const key = lowercaseKeys ? rawKey.toLowerCase() : rawKey;
    if (key.length === 0 || key.length > 260 || !isSafeLiveRecordKey(key) || !isValidLiveAssetRefInput(v)) {
      continue;
    }
    out[key] = { ...v };
    count++;
  }
  return out;
}

function sanitizeLiveAssetManifestClient(raw: unknown): LiveAssetManifest {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const embeddedSamples = sanitizeAssetRefRecord(src.embeddedSamples, LIVE_MAX_ROOM_BLOBS, true);
  const difficulties = src.difficulties ? sanitizeAssetRefRecord(src.difficulties, LIVE_MAX_DIFFICULTIES, false) : undefined;
  const backgroundFiles = src.backgroundFiles ? sanitizeAssetRefRecord(src.backgroundFiles, LIVE_MAX_BACKGROUND_FILES, true) : undefined;
  const mirrorSetId = positiveSetId(src.mirrorSetId);
  const mirrorHashes = sanitizeMirrorHashes(src.mirrorHashes);
  return {
    audio: isValidLiveAssetRefInput(src.audio) ? { ...src.audio } : null,
    background: isValidLiveAssetRefInput(src.background) ? { ...src.background } : null,
    embeddedSamples,
    ...(difficulties && Object.keys(difficulties).length > 0 ? { difficulties } : {}),
    ...(backgroundFiles && Object.keys(backgroundFiles).length > 0 ? { backgroundFiles } : {}),
    ...(mirrorSetId ? { mirrorSetId } : {}),
    ...(mirrorHashes ? { mirrorHashes } : {}),
  };
}

function countHostPublishedSampleKeys(
  snapshot: LiveMapSnapshot,
  localAssets: LiveLocalAssetsInput,
  mirror = positiveSetId(localAssets.mirrorSetId) ?? positiveSetId(snapshot.beatmap.metadata.beatmapSetId),
): number {
  const keys = new Set<string>();
  for (const name of Object.keys(snapshot.assets?.embeddedSamples ?? {})) {
    if (isSafeLiveRecordKey(name)) keys.add(name.toLowerCase());
  }
  for (const { filename } of localAssets.embeddedSamples) {
    const key = filename.toLowerCase();
    if (mirror && (!localAssets.mirrorSampleNames || localAssets.mirrorSampleNames.has(key))) continue;
    if (isSafeLiveRecordKey(key)) keys.add(key);
  }
  return keys.size;
}

function collectOpEmbeddedAssets(op: LiveAtomicOp, out: LiveAssetRef[], depth = 0): void {
  if (depth > 8) return;
  if (op.kind === 'set-sample-file' && isValidLiveAssetRefInput(op.asset)) {
    out.push(op.asset);
  } else if (op.kind === 'batch') {
    for (const child of op.ops) collectOpEmbeddedAssets(child, out, depth + 1);
  }
}

function applyLiveOpAssetsToManifest(manifest: LiveAssetManifest, op: LiveAtomicOp): void {
  if (op.kind === 'batch') {
    for (const child of op.ops) applyLiveOpAssetsToManifest(manifest, child);
  } else if (op.kind === 'set-sample-file' && op.asset) {
    const key = op.asset.filename.toLowerCase();
    if (!isSafeLiveRecordKey(key)) return;
    manifest.embeddedSamples[key] = op.asset;
    if (manifest.mirrorHashes) delete manifest.mirrorHashes[`sample:${key}`];
  }
}

export class LiveSession {
  private callbacks: LiveSessionCallbacks;

  setCallbacks(callbacks: LiveSessionCallbacks): void {
    this.callbacks = callbacks;
  }
  private readonly listeners = new Set<() => void>();
  private readonly chatListeners = new Set<() => void>();
  private chatMessages: readonly LiveChatUiMessage[] = [];
  private chatRoomCode: string | null = null;
  private lastChatSentAt = 0;

  private ws: WebSocket | null = null;
  private rtc: LiveRtcMesh | null = null;
  private iceServers: LiveIceServer[] | undefined = undefined;
  private blobBaseUrl: string | null = null;
  private transportMode: LiveTransportMode = 'hybrid';
  private editToken: string | null = null;
  private currentMapId: string | null = null;
  private heartbeatTimer: number | null = null;
  private readonly pendingPings = new Map<number, number>();
  private lastPingT = 0;
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private uploadAbort: AbortController | null = null;
  private downloadAbort: AbortController | null = null;
  // Collaborator samples belong to the project, even while no difficulty is active.
  private hostSampleAbort: AbortController | null = null;
  private hostProjectSetId: string | null = null;
  private readonly pendingHostSampleDownloads = new Map<string, { sha256: string; promise: Promise<void> }>();
  private readonly failedHostSampleDownloads = new Map<string, string>();
  private readonly incompleteHostSamples = new Map<string, LiveAssetRef>();
  private downloadMapId: string | null = null;
  private batchUploadSupported = true;
  private readonly downloadedBlobs = new Map<string, Blob>();
  private readonly inFlightDownloads = new Map<string, {
    job: Promise<Blob>;
    consumers: Set<() => boolean>;
  }>();
  private readonly cachedDifficulties = new Map<string, StoredDifficulty>();
  private readonly uploadedAssetRefs = new Map<string, LiveAssetRef>();
  private unpublishedAssetsMapId: string | null = null;
  private readonly hostUploadedTasks = new Map<string, { task: LiveUploadTask; versions: ReadonlyMap<string, number> }>();
  private hostPublishedMirror: {
    mapId: string;
    mirrorSetId: number;
    mirrorHashes: Record<string, string>;
    versions: ReadonlyMap<string, number>;
  } | null = null;
  private readonly uploadedToR2Shas = new Set<string>();
  private readonly localAssetBlobs = new Map<string, { blob: Blob; contentType: string }>();
  private hostLocalAssets: {
    mapId: string;
    tasks: LiveUploadTask[];
    snapshotSampleVersions: ReadonlyMap<string, number>;
  } | null = null;
  private hostFullUploadStartedForMapId: string | null = null;
  private preparingFallback: { mapId: string; full: boolean; samples: Set<string>; hashes: Set<string> } | null = null;
  private readonly pendingFallbackTasks = new Set<LiveUploadTask>();
  private fallbackUpload: Promise<void> = Promise.resolve();
  private readonly pendingLocalOps = new Map<
    string,
    { mapId: string; op: LiveAtomicOp; retryAttempts?: number; itemSeq?: number }
  >();
  private localOpSeq = 0;
  private readonly opSupersession = createLocalOpSupersessionState();
  private lastCoalescableOpSentAt = -Infinity;
  private lastCoalescableOpTargetKey: string | null = null;
  private bufferedCoalescableOp: { mapId: string; targetKey: string; op: LiveAtomicOp; itemSeq: number } | null = null;
  private coalescedOpFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private rateLimitRetrySeq = 0;
  private readonly rateLimitRetryOps = new Map<
    string,
    { mapId: string; op: LiveAtomicOp; targetKey: string | null; attempts: number; itemSeq?: number; timer: ReturnType<typeof setTimeout> }
  >();
  private disconnectedUnsentOps: Array<{ mapId: string; op: LiveAtomicOp; itemSeq?: number }> = [];
  private reconciling = false;
  private awaitingAuthoritativeMap = false;
  private currentAssets: LiveAssetManifest = { audio: null, background: null, embeddedSamples: {} };
  private viewerAssets: LiveViewerAssetStore | null = null;
  private hostMapSnapshot: LiveMapSnapshot | null = null;
  private appliedAudioSha: string | null = null;
  private audioRead: Promise<ArrayBuffer> | null = null;
  private appliedBackgroundSha: string | null = null;
  private readonly sampleVersions = new Map<string, number>();
  private readonly appliedEmbeddedShas = new Map<string, string>();
  private difficultyLoadSeq = 0;
  private sessionEpoch = 0;
  private joiningByCode = false;
  private hostRejoin: { controller: AbortController; queued: LiveServerToClientMessage[] } | null = null;

  // 官网镜像直连缓存（观众端）
  private readonly mirrorArchiveCache = new Map<number, OszArchive>();
  private readonly inFlightMirrorArchives = new Map<number, Promise<OszArchive>>();
  private readonly failedMirrorSetIds = new Set<number>();
  private activeMirrorSetId: number | null = null;
  private activeMirrorArchive: OszArchive | null = null;
  private mirrorDifficultyEntries = new Map<string, string>();
  private appliedMirrorAudioSetId: number | null = null;
  private appliedMirrorBgKey: string | null = null;
  private readonly appliedMirrorSamples = new Set<string>();
  private readonly mirrorSampleFilenames = new Map<string, string>();

  // 本地节流状态（快通道 RTC 与慢通道 WS 独立节流，避免回退观众拖垮全房）
  private lastPresenceSentAt = 0;
  private lastPreviewSentAt = 0;
  private lastBrushFlushAt = 0;
  private lastWsPresenceSentAt = 0;
  private lastWsPreviewSentAt = 0;
  private readonly lastWsRelayPresenceByPeer = new Map<string, number>();
  private readonly lastRtcEphemeralByPeer = new Map<string, number>();
  private readonly recentBrushDeliveries = new Map<string, { from: string; channel: 'rtc' | 'ws'; at: number }>();
  private lastSentViewerPresenceKey: string | null = null;
  private pendingBrush: { strokeId: string; timeMs: number; color: string; points: [number, number][] } | null = null;
  private brushFlushTimer: number | null = null;
  private lastLocalState = {
    timeMs: 0,
    isPlaying: false,
    rate: 1,
    area: null as 'playfield' | 'timeline' | null,
    cursor: null as { x: number; y: number } | null,
    selectedIds: [] as string[],
  };
  private serverSupportsSnapshotAck = false;
  private unconfirmedHostSnapshot: {
    snapshot: LiveMapSnapshot;
    assets: LiveLocalAssetsInput;
    code: string;
    snapshotSampleVersions: ReadonlyMap<string, number>;
    queuedOps: LiveAtomicOp[];
    remoteOps: Extract<LiveServerToClientMessage, { type: 'op' }>[];
    confirmationTimer: ReturnType<typeof setTimeout> | null;
  } | null = null;
  private hostMapSwitchPending = false;
  private pendingHostSnapshot: {
    snapshot: LiveMapSnapshot;
    assets: LiveLocalAssetsInput;
    isCurrent?: () => boolean;
    retry?: HostSnapshotRefresh;
    snapshotSampleVersions?: ReadonlyMap<string, number>;
    queuedOps?: LiveAtomicOp[];
  } | null = null;

  private penMode: LivePenMode = 'off';
  private ui: LiveUiSnapshot = {
    phase: 'idle',
    latencyMs: null,
    code: null,
    shareUrl: null,
    self: null,
    room: null,
    participants: [],
    followClientId: null,
    hostDifficultyId: null,
    viewingDifficultyId: null,
    availableDifficultyIds: [],
    mirrorSetId: null,
    penActive: false,
    uploadProgress: null,
    audioUnlockNeeded: false,
    rtcOpenCount: 0,
    error: null,
    closedReason: null,
  };

  private readonly cursorsMap = new Map<string, LiveRemoteCursor>();
  private readonly selectionsMap = new Map<string, LiveRemoteSelection>();
  private readonly previewsMap = new Map<string, LiveRemotePreview>();
  private readonly strokesMap = new Map<string, LiveBrushStroke>();
  private overlayVersion = 0;
  private lastOverlayTickAt = 0;
  private lastOverlayAnimating = false;

  readonly overlay: LiveCanvasOverlaySource;

  constructor(callbacks: LiveSessionCallbacks) {
    this.callbacks = callbacks;
    const getUi = () => this.ui;
    const getMapId = () => this.currentMapId;
    const getOverlayVersion = () => this.overlayVersion;
    const tick = (now: number) => this.tickOverlay(now);
    this.overlay = {
      get active() {
        const phase = getUi().phase;
        return phase === 'connected' || phase === 'reconnecting';
      },
      get selfClientId() {
        return getUi().self?.clientId ?? null;
      },
      get selfFollowClientId() {
        return getUi().followClientId;
      },
      get currentMapId() {
        return getMapId();
      },
      get hostDifficultyId() {
        return getUi().hostDifficultyId;
      },
      get viewingDifficultyId() {
        return getUi().viewingDifficultyId;
      },
      cursors: this.cursorsMap,
      selections: this.selectionsMap,
      previews: this.previewsMap,
      strokes: this.strokesMap,
      get version() {
        return getOverlayVersion();
      },
      tick,
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): LiveUiSnapshot => this.ui;

  /** 独立聊天记录订阅：聊天消息变更只刷新聊天层与未读提示，不触发 EditorView 整树重渲染。 */
  subscribeChat = (listener: () => void): (() => void) => {
    this.chatListeners.add(listener);
    return () => this.chatListeners.delete(listener);
  };

  getChatSnapshot = (): readonly LiveChatUiMessage[] => this.chatMessages;

  private setChatMessages(next: readonly LiveChatUiMessage[]): void {
    this.chatMessages = next;
    for (const listener of this.chatListeners) listener();
  }

  private clearChatMessages(): void {
    this.chatRoomCode = null;
    this.lastChatSentAt = 0;
    if (this.chatMessages.length > 0) {
      this.setChatMessages([]);
    }
  }

  private emitUi(patch: Partial<LiveUiSnapshot>): void {
    const previousDifficulty = this.ui.viewingDifficultyId;
    this.ui = { ...this.ui, ...patch };
    if (patch.phase !== undefined && patch.phase !== 'connected') this.ui.latencyMs = null;
    // 所有重置路径在通知订阅者前同步画笔模式，包括断线、切换难度和权限变更。
    if (this.ui.penActive && (!this.canDraw || patch.phase === 'reconnecting' ||
        this.ui.viewingDifficultyId !== previousDifficulty)) {
      this.ui.penActive = false;
    }
    if (!this.ui.penActive) this.penMode = 'off';
    for (const listener of this.listeners) listener();
  }

  private bumpOverlay(): void {
    this.overlayVersion++;
  }

  get isActive(): boolean {
    return this.ui.phase !== 'idle' && this.ui.phase !== 'closed';
  }

  get isHost(): boolean {
    return Boolean(this.ui.self?.isHost);
  }

  get isViewingOtherDifficulty(): boolean {
    return (
      !this.isHost &&
      this.ui.hostDifficultyId !== null &&
      this.ui.viewingDifficultyId !== null &&
      this.ui.viewingDifficultyId !== this.ui.hostDifficultyId
    );
  }

  get hasRemoteMap(): boolean {
    return this.hostMapSnapshot !== null;
  }

  get canEdit(): boolean {
    if (!this.isActive) return true;
    if (this.ui.phase === 'joining' || this.ui.phase === 'reconnecting' || this.isViewingOtherDifficulty) return false;
    return Boolean(this.ui.self?.canEdit);
  }

  get canDraw(): boolean {
    if (!this.isActive) return false;
    if (this.isViewingOtherDifficulty) return false;
    return Boolean(this.ui.self?.isHost || this.ui.room?.allowViewerDraw);
  }

  get canChat(): boolean {
    if (!this.isActive) return false;
    return Boolean(this.ui.self?.isHost || this.ui.room?.allowViewerChat !== false);
  }

  // Edits target the sent snapshot even while its confirmation is in flight.
  get mapId(): string | null {
    return this.currentMapId ?? this.unconfirmedHostSnapshot?.snapshot.mapId ?? null;
  }

  /** 当前跟随目标是否通过已连通的 WebRTC 直连通道同步（用于播放纠偏容差选择）。 */
  isFollowingOverRtc(): boolean {
    if (!this.rtc || !this.ui.followClientId) return false;
    if (this.isHost) {
      return this.rtc.isPeerOpen(this.ui.followClientId);
    }
    const hostId = this.ui.room?.hostClientId ?? null;
    return hostId !== null && this.rtc.isPeerOpen(hostId);
  }

  private abortHostSampleDownloads(): void {
    // Teardown may retain the local map. Only its exact, unfinished bindings
    // should block a save after the transfer queue has been discarded.
    for (const [key, ref] of Object.entries(this.currentAssets.embeddedSamples)) {
      if (this.pendingHostSampleDownloads.get(key)?.sha256 === ref.sha256 ||
          this.failedHostSampleDownloads.get(key) === ref.sha256) this.incompleteHostSamples.set(key, ref);
    }
    this.hostSampleAbort?.abort();
    this.hostSampleAbort = null;
    this.pendingHostSampleDownloads.clear();
    this.failedHostSampleDownloads.clear();
  }

  clearIncompleteHostSamples(): void {
    this.incompleteHostSamples.clear();
  }

  hasIncompleteHostSamples(): boolean {
    return this.pendingHostSampleDownloads.size > 0 || this.failedHostSampleDownloads.size > 0 ||
      this.incompleteHostSamples.size > 0;
  }

  async waitForPendingHostSamples(opts?: { requireComplete?: boolean }): Promise<void> {
    await this.drainHostSampleDownloads();
    if (!opts?.requireComplete) return;

    const code = this.ui.code;
    if (code && this.isHost && this.isActive) {
      for (const [key, ref] of Object.entries(this.currentAssets.embeddedSamples)) {
        // A cached blob can still need applying under this filename.
        if (this.failedHostSampleDownloads.get(key) !== ref.sha256) continue;
        // Registration is synchronous. Drain the retries together, with the same abort guard.
        void this.downloadSingleSample(code, ref);
      }
      // A difficulty switch drops the map manifest but keeps unfinished project samples.
      for (const [key, ref] of this.incompleteHostSamples) {
        if (this.pendingHostSampleDownloads.get(key)?.sha256 === ref.sha256 ||
            this.appliedEmbeddedShas.get(key) === ref.sha256) continue;
        void this.downloadSingleSample(code, ref, true);
      }
      await this.drainHostSampleDownloads();
    }

    // Across a stop or difficulty switch only the project's unfinished bindings survive.
    const active = this.isHost && this.currentMapId
      ? Object.entries(this.currentAssets.embeddedSamples).filter(([key]) =>
        this.sampleVersions.has(key) || this.uploadedAssetRefs.has(key))
      : [];
    const missing = this.incompleteHostSamples.values().next().value ?? active.find(([key, ref]) => {
      const applied = this.appliedEmbeddedShas.get(key) === ref.sha256;
      const local = this.uploadedAssetRefs.get(key)?.sha256 === ref.sha256 && this.localAssetBlobs.has(ref.sha256);
      return !applied && !local;
    })?.[1];
    if (missing) throw new Error(`协作音效「${missing.filename}」尚未同步完成，请稍后重试保存`);
  }

  private async drainHostSampleDownloads(): Promise<void> {
    const signal = this.hostSampleAbort?.signal;
    if (!signal || !this.pendingHostSampleDownloads.size) return;
    // A persistence callback may still be awaiting IndexedDB after the project closes.
    let onAbort!: () => void;
    const aborted = new Promise<void>(resolve => { onAbort = resolve; });
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      while (!signal.aborted && this.pendingHostSampleDownloads.size) {
        const pending = [...this.pendingHostSampleDownloads.values()].map(entry => entry.promise);
        await Promise.race([Promise.allSettled(pending), aborted]);
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  private markEmbeddedSampleApplied(key: string, sha256: string): void {
    this.appliedEmbeddedShas.set(key, sha256);
    this.failedHostSampleDownloads.delete(key);
    if (this.incompleteHostSamples.get(key)?.sha256 === sha256) this.incompleteHostSamples.delete(key);
  }

  private bumpSampleVersion(key: string): void {
    this.sampleVersions.set(key, (this.sampleVersions.get(key) ?? 0) + 1);
  }

  invalidateEmbeddedSample(filename: string): void {
    const key = filename.toLowerCase();
    if (!isSafeLiveRecordKey(key)) return;
    this.bumpSampleVersion(key);
    this.pendingHostSampleDownloads.delete(key);
    this.failedHostSampleDownloads.delete(key);
    this.incompleteHostSamples.delete(key);
    this.appliedEmbeddedShas.delete(key);
    this.appliedMirrorSamples.delete(key);
    this.uploadedAssetRefs.delete(key);
    if (this.hostPublishedMirror) delete this.hostPublishedMirror.mirrorHashes[`sample:${key}`];
    delete this.currentAssets.embeddedSamples[key];
    if (this.currentAssets.mirrorHashes) delete this.currentAssets.mirrorHashes[`sample:${key}`];
  }

  private bindEmbeddedSample(key: string, ref: LiveAssetRef | undefined): void {
    if (!isSafeLiveRecordKey(key)) return;
    this.invalidateEmbeddedSample(key);
    this.viewerAssets?.setExpectedSample(key, ref?.sha256);
    if (!ref) return;
    this.uploadedAssetRefs.set(key, ref);
    this.currentAssets.embeddedSamples[key] = ref;
  }

  resolveUploadedAsset(filename: string): LiveAssetRef | undefined {
    return this.uploadedAssetRefs.get(filename.toLowerCase());
  }

  /** 主播开播：先秒级建房拿短链并推送谱面 JSON；官网图观众直连镜像，本地图并发或批量上传至 R2。 */
  async startHosting(
    snapshot: LiveMapSnapshot, localAssets: LiveLocalAssetsInput, title?: string,
    isCurrent?: () => boolean, retry?: HostSnapshotRefresh,
  ): Promise<string | null> {
    const epoch = ++this.sessionEpoch;
    this.teardownConnections(true);
    this.hostProjectSetId = snapshot.setId ?? null;
    this.clearChatMessages();
    const { preparedSnapshot, verifiedMirrorId } = this.prepareHostSnapshot(snapshot, localAssets);
    const hostDiffId = preparedSnapshot.difficultySet?.currentId ?? null;
    this.emitUi({
      phase: 'starting',
      error: null,
      closedReason: null,
      hostDifficultyId: hostDiffId,
      viewingDifficultyId: hostDiffId,
      availableDifficultyIds: [],
      mirrorSetId: verifiedMirrorId,
      penActive: false,
      audioUnlockNeeded: false,
      uploadProgress: null,
    });
    try {
      const created = await createLiveRoom(title);
      if (epoch !== this.sessionEpoch || !(retry?.isSameProject() ?? isCurrent?.() ?? true)) {
        if (epoch === this.sessionEpoch) this.emitUi({ phase: 'idle' });
        void closeLiveRoom(created.code).catch(() => {});
        return null;
      }
      this.iceServers = created.iceServers;
      this.blobBaseUrl = created.blobBaseUrl ?? null;
      this.transportMode = created.transportMode ?? 'hybrid';
      this.editToken = created.editToken;
      this.pendingHostSnapshot = { snapshot: preparedSnapshot, assets: localAssets, isCurrent, retry };
      this.emitUi({
        code: created.code,
        shareUrl: created.shareUrl,
        self: created.self,
        followClientId: null,
      });
      this.callbacks.onReadOnlyChange(false);
      this.openWebSocket(created.wsUrl, true);
      return created.shareUrl;
    } catch (err) {
      if (epoch !== this.sessionEpoch) return null;
      const message = err instanceof Error ? err.message : '开启直播失败';
      this.emitUi({
        phase: 'idle',
        hostDifficultyId: null,
        viewingDifficultyId: null,
        availableDifficultyIds: [],
        mirrorSetId: null,
        error: message,
      });
      this.callbacks.onToast?.('error', message);
      return null;
    }
  }

  /** 观众（或掉线主播）通过短码进房。 */
  async joinRoom(code: string, guestName?: string): Promise<boolean> {
    const epoch = ++this.sessionEpoch;
    this.teardownConnections(true);
    this.joiningByCode = true;
    this.callbacks.onReadOnlyChange(true);
    this.clearChatMessages();
    this.emitUi({
      phase: 'joining',
      code,
      self: null,
      room: null,
      participants: [],
      followClientId: null,
      shareUrl: `${getPublicSiteOrigin()}/l/${code}`,
      hostDifficultyId: null,
      viewingDifficultyId: null,
      availableDifficultyIds: [],
      mirrorSetId: null,
      error: null,
      closedReason: null,
      penActive: false,
      audioUnlockNeeded: false,
      uploadProgress: null,
    });
    try {
      const ticket = await requestLiveTicket(code, guestName ?? loadSavedGuestName(), undefined, getOrCreateGuestId());
      if (epoch !== this.sessionEpoch) return false;
      this.iceServers = ticket.iceServers;
      this.blobBaseUrl = ticket.blobBaseUrl ?? null;
      this.transportMode = ticket.transportMode ?? 'hybrid';
      this.emitUi({
        code: ticket.code,
        shareUrl: ticket.shareUrl,
        self: ticket.self,
      });
      this.openWebSocket(ticket.wsUrl, ticket.self.isHost);
      return true;
    } catch (err) {
      if (epoch !== this.sessionEpoch) return false;
      this.joiningByCode = false;
      const message = err instanceof Error ? err.message : '加入直播间失败';
      this.emitUi({
        phase: 'idle',
        code: null,
        shareUrl: null,
        self: null,
        hostDifficultyId: null,
        viewingDifficultyId: null,
        availableDifficultyIds: [],
        mirrorSetId: null,
        error: message,
      });
      this.callbacks.onReadOnlyChange(false);
      this.callbacks.onToast?.('error', message);
      return false;
    }
  }

  /** Invalidate the old map synchronously, before the editor starts its debounce. */
  beginHostMapSwitch(): void {
    if (!this.isHost || this.joiningByCode) return;
    this.clearUnconfirmedHostSnapshot();
    this.hostMapSwitchPending = true;
    this.downloadAbort?.abort();
    this.downloadAbort = null;
    this.inFlightDownloads.clear();
    this.failedHostSampleDownloads.clear();
    this.appliedEmbeddedShas.clear();
    this.appliedMirrorSamples.clear();
    this.mirrorSampleFilenames.clear();
    this.sampleVersions.clear();
    this.uploadedAssetRefs.clear();
    this.hostUploadedTasks.clear();
    this.hostPublishedMirror = null;
    this.unpublishedAssetsMapId = null;
    this.pendingLocalOps.clear();
    this.clearCoalescedAndRetryOps();
    this.reconciling = false;
    this.awaitingAuthoritativeMap = false;
    this.pendingHostSnapshot = null;
    this.hostMapSnapshot = null;
    this.currentMapId = null;
    this.uploadAbort?.abort();
  }

  /** 主播直播中途切换难度或导入新谱面：保持短链不断线，同步新快照并按需镜像/增量同步资产。 */
  syncHostMapSwitch(
    snapshot: LiveMapSnapshot, localAssets: LiveLocalAssetsInput,
    isCurrent?: () => boolean, retry?: HostSnapshotRefresh,
  ): void {
    if (!this.isHost || !this.ui.code || this.joiningByCode) return;
    const nextSetId = snapshot.setId ?? null;
    if (this.hostProjectSetId !== null && nextSetId !== null && nextSetId !== this.hostProjectSetId) {
      this.abortHostSampleDownloads();
      this.clearIncompleteHostSamples();
    }
    this.hostProjectSetId = nextSetId;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.flushBufferedCoalescableOp();
    }
    this.beginHostMapSwitch();
    const { preparedSnapshot, verifiedMirrorId } = this.prepareHostSnapshot(snapshot, localAssets);
    const hostDiffId = preparedSnapshot.difficultySet?.currentId ?? null;
    this.currentAssets = {
      audio: null,
      background: null,
      embeddedSamples: {},
      ...(verifiedMirrorId ? { mirrorSetId: verifiedMirrorId } : {}),
    };
    this.hostLocalAssets = null;
    this.hostFullUploadStartedForMapId = null;
    this.previewsMap.clear();
    this.strokesMap.clear();
    this.recentBrushDeliveries.clear();
    this.emitUi({
      hostDifficultyId: hostDiffId,
      viewingDifficultyId: hostDiffId,
      availableDifficultyIds: [],
      mirrorSetId: verifiedMirrorId,
      uploadProgress: null,
    });
    this.bumpOverlay();
    this.pendingHostSnapshot = { snapshot: preparedSnapshot, assets: localAssets, isCurrent, retry };
    if (this.ui.phase === 'connected') this.flushHostSnapshot(this.ui.code);
  }

  private flushHostSnapshot(code: string): void {
    const pending = this.pendingHostSnapshot;
    if (!pending) return;
    if (pending.isCurrent && !pending.isCurrent()) {
      if (pending.retry?.isSameProject()) {
        this.beginHostMapSwitch();
        pending.retry.refresh();
      } else {
        void this.stop().catch(() => {});
      }
      return;
    }
    const frame = { type: 'map-snapshot' as const, snapshot: pending.snapshot };
    if (typeof pending.snapshot.mapId !== 'string' || !pending.snapshot.mapId || pending.snapshot.mapId.length > 80 ||
        !isValidSnapshotBeatmap(pending.snapshot.beatmap) ||
        countHostPublishedSampleKeys(pending.snapshot, pending.assets) > LIVE_MAX_EMBEDDED_SAMPLE_KEYS ||
        !this.fitsHostSnapshotBytes(frame, pending.assets)) {
      this.disconnectHostPreservingLocal('谱面快照格式不合法或超过 1.75 MB 限制，已断开协作并保留本地工程');
      return;
    }
    this.flushBufferedCoalescableOp();
    if (!this.sendWs(frame)) {
      this.requestAuthoritativeMap();
      return;
    }
    this.pendingHostSnapshot = null;
    this.hostMapSwitchPending = true;
    const entry: NonNullable<typeof this.unconfirmedHostSnapshot> = {
      snapshot: structuredClone(pending.snapshot), assets: pending.assets, code,
      snapshotSampleVersions: pending.snapshotSampleVersions ?? new Map(this.sampleVersions),
      queuedOps: pending.queuedOps ?? [], remoteOps: [], confirmationTimer: null,
    };
    this.unconfirmedHostSnapshot = entry;
    const expectsAck = this.serverSupportsSnapshotAck;
    entry.confirmationTimer = setTimeout(() => {
      if (this.unconfirmedHostSnapshot !== entry) return;
      if (expectsAck) this.disconnectHostPreservingLocal('等待谱面确认超时，已断开协作并保留本地工程');
      else this.confirmUnconfirmedHostSnapshot();
    }, expectsAck ? HOST_SNAPSHOT_ACK_TIMEOUT_MS : 600);
  }

  private clearUnconfirmedHostSnapshot(): void {
    const entry = this.unconfirmedHostSnapshot;
    if (entry?.confirmationTimer != null) clearTimeout(entry.confirmationTimer);
    this.unconfirmedHostSnapshot = null;
  }

  disconnectHostPreservingLocal(message: string): void {
    if (!this.isActive) return;
    this.sessionEpoch++;
    this.teardownConnections(false);
    this.emitUi({
      phase: 'closed', closedReason: 'disconnected', error: message,
      code: null, shareUrl: null, self: null, room: null, participants: [], followClientId: null,
      hostDifficultyId: null, viewingDifficultyId: null, availableDifficultyIds: [], mirrorSetId: null,
      penActive: false, audioUnlockNeeded: false, uploadProgress: null, rtcOpenCount: 0,
    });
    this.callbacks.onRoomClosed?.('disconnected');
    this.callbacks.onReadOnlyChange(false);
    this.callbacks.onToast?.('error', message);
  }

  private confirmUnconfirmedHostSnapshot(rev = 1): void {
    const entry = this.unconfirmedHostSnapshot;
    if (!entry) return;
    this.clearUnconfirmedHostSnapshot();
    this.currentMapId = entry.snapshot.mapId;
    this.hostMapSnapshot = { ...entry.snapshot, rev };
    this.hostMapSwitchPending = false;
    void this.syncHostAssets(entry.code, entry.snapshot.mapId, entry.assets, entry.snapshot, entry.snapshotSampleVersions);
    for (const op of entry.queuedOps) this.sendLocalOp(op);
    // Replay after registering local edits so conflicting writes use the usual projection.
    for (const msg of entry.remoteOps) this.handleServerMessage(msg);
  }

  /** 停止直播（主播关房 / 观众退房）。 */
  async stop(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.flushBufferedCoalescableOp();
    }
    this.sessionEpoch++;
    const code = this.ui.code;
    const wasHost = this.isHost && !this.joiningByCode;
    if (wasHost && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendWs({ type: 'close-room' });
    }
    this.teardownConnections(true);
    this.clearChatMessages();
    this.emitUi({
      phase: 'idle',
      code: null,
      shareUrl: null,
      self: null,
      room: null,
      participants: [],
      followClientId: null,
      hostDifficultyId: null,
      viewingDifficultyId: null,
      availableDifficultyIds: [],
      mirrorSetId: null,
      penActive: false,
      uploadProgress: null,
      audioUnlockNeeded: false,
      rtcOpenCount: 0,
      error: null,
      closedReason: null,
    });
    this.callbacks.onReadOnlyChange(false);
    if (wasHost && code) {
      await closeLiveRoom(code);
    }
  }

  /** 观众切换到本地新谱面后清理上一次直播残留的远端难度缓存。 */
  clearRemoteMapCache(): void {
    this.viewerAssets = null;
    this.abortHostSampleDownloads();
    this.downloadAbort?.abort();
    this.downloadAbort = null;
    this.inFlightDownloads.clear();
    this.downloadMapId = null;
    if (!this.isHost) this.currentMapId = null;
    this.hostProjectSetId = null;
    this.difficultyLoadSeq++;
    this.hostMapSnapshot = null;
    this.cachedDifficulties.clear();
    this.appliedAudioSha = null;
    this.appliedBackgroundSha = null;
    this.appliedEmbeddedShas.clear();
    this.appliedMirrorAudioSetId = null;
    this.appliedMirrorBgKey = null;
    this.appliedMirrorSamples.clear();
    this.mirrorSampleFilenames.clear();
    this.activeMirrorSetId = null;
    this.activeMirrorArchive = null;
    this.mirrorDifficultyEntries.clear();
    if (!this.isActive) {
      this.downloadedBlobs.clear();
      this.mirrorArchiveCache.clear();
      this.currentAssets = { audio: null, background: null, embeddedSamples: {} };
      if (
        this.ui.hostDifficultyId !== null ||
        this.ui.viewingDifficultyId !== null ||
        this.ui.availableDifficultyIds.length > 0 ||
        this.ui.mirrorSetId !== null
      ) {
        this.emitUi({
          hostDifficultyId: null,
          viewingDifficultyId: null,
          availableDifficultyIds: [],
          mirrorSetId: null,
        });
      }
    }
  }

  /** 同步切回主播当前广播难度（已实时合并全部远程 op，零网络延迟）。 */
  returnToHostDifficultySync(): LiveDifficultyLoadResult {
    this.difficultyLoadSeq++;
    const snap = this.hostMapSnapshot;
    if (!snap) return { ok: false, reason: '当前没有直播谱面数据' };
    const hostDiffId = this.ui.hostDifficultyId ?? snap.difficultySet?.currentId ?? null;
    const nextSet = snap.difficultySet ? structuredClone(snap.difficultySet) : null;
    if (nextSet && hostDiffId) nextSet.currentId = hostDiffId;
    const projected = structuredClone(snap);
    this.projectPendingLocalOpsOnto(snap.mapId, projected.beatmap, projected.assets);
    const bgRef = this.resolveRemoteBackgroundRefForFilename(projected.beatmap.events.background, true);
    this.emitUi({ viewingDifficultyId: hostDiffId });
    this.bumpOverlay();
    this.callbacks.onReadOnlyChange(!this.canEdit);
    if (this.isActive) this.updateLocalPresence({}, true);
    return {
      ok: true,
      beatmap: projected.beatmap,
      formatVersion: snap.formatVersion,
      sampleMap: { ...snap.sampleMap },
      isHostDifficulty: true,
      backgroundRef: bgRef,
      difficultySet: nextSet,
    };
  }

  /** 观众按需读取谱面集内指定难度（优先读本地镜像包缓存，其次从 R2 下载）。 */
  async loadRemoteDifficulty(targetId: string, canCommit: () => boolean = () => true): Promise<LiveDifficultyLoadResult> {
    if (!canCommit()) return { ok: false, reason: '', cancelled: true };
    if (this.isHost) return { ok: false, reason: '主播请直接切换本地谱面难度' };
    const snap = this.hostMapSnapshot;
    if (!snap) return { ok: false, reason: '当前没有直播谱面数据' };

    const hostDiffId = this.ui.hostDifficultyId ?? snap.difficultySet?.currentId ?? null;
    if (hostDiffId !== null && targetId === hostDiffId) {
      return this.returnToHostDifficultySync();
    }

    const loadSeq = ++this.difficultyLoadSeq;
    // 1. 官网镜像模式：已解包的 .osz 直接在本地零延迟解析目标难度与背景。
    const mirrorEntryName = this.mirrorDifficultyEntries.get(targetId);
    if (mirrorEntryName && this.activeMirrorArchive) {
      try {
        const { stored, backgroundBlob } = loadDifficultyFromMirrorArchive(
          this.activeMirrorArchive,
          mirrorEntryName,
          snap.beatmap,
        );
        const nextSet = snap.difficultySet ? { ...structuredClone(snap.difficultySet), currentId: targetId } : null;
        const bgName = stored.beatmap.events.background;
        let bgRef: LiveAssetRef | null = null;
        if (bgName && backgroundBlob) {
          bgRef = this.cacheMirrorBackgroundRef(bgName, backgroundBlob);
        } else {
          bgRef = this.resolveRemoteBackgroundRefForFilename(bgName, false);
        }
        this.emitUi({
          followClientId: null,
          penActive: false,
          viewingDifficultyId: targetId,
        });
        this.bumpOverlay();
        this.callbacks.onReadOnlyChange(true);
        if (this.isActive) this.updateLocalPresence({}, true);
        return {
          ok: true,
          beatmap: stored.beatmap,
          formatVersion: stored.formatVersion,
          sampleMap: { ...stored.sampleMap },
          isHostDifficulty: false,
          backgroundRef: bgRef,
          difficultySet: nextSet,
        };
      } catch {
        // 回退走远端资产表
      }
    }

    const ref = this.currentAssets.difficulties?.[targetId];
    if (!ref) {
      return {
        ok: false,
        reason: this.ui.phase === 'closed' ? '直播已结束，该难度未缓存到本地' : '主播正在同步该难度，请稍等',
      };
    }

    const expectedSetId = snap.setId ?? null;
    const expectedMapId = snap.mapId;
    let stored = this.cachedDifficulties.get(ref.sha256);
    if (!stored) {
      const code = this.ui.code;
      if (!code) return { ok: false, reason: '直播连接不可用，无法读取该难度' };
      if (!this.isActive && !this.downloadedBlobs.has(ref.sha256)) {
        return { ok: false, reason: '直播已结束，该难度未缓存，无法继续读取' };
      }
      const { signal } = this.downloadAbort ??= new AbortController();
      const current = () => canCommit() && !signal.aborted && loadSeq === this.difficultyLoadSeq &&
        this.currentAssets.difficulties?.[targetId]?.sha256 === ref.sha256;
      let blob: Blob;
      try {
        blob = await this.fetchAssetBlobFromR2(code, ref.sha256, { signal, current });
      } catch (err) {
        if (!current()) return { ok: false, reason: '', cancelled: true };
        return { ok: false, reason: err instanceof Error ? err.message : '拉取难度数据失败' };
      }
      if (!current()) return { ok: false, reason: '', cancelled: true };
      if (blob.size > LIVE_MAX_DIFFICULTY_BLOB_BYTES) {
        return { ok: false, reason: '难度数据超过安全大小限制' };
      }
      const actualSha = await sha256Blob(blob);
      if (!current()) return { ok: false, reason: '', cancelled: true };
      if (actualSha !== ref.sha256) {
        this.downloadedBlobs.delete(ref.sha256);
        return { ok: false, reason: '难度数据校验失败，请重试' };
      }
      try {
        stored = parseLiveStoredDifficulty(await blob.text());
      } catch (err) {
        if (!current()) return { ok: false, reason: '', cancelled: true };
        return { ok: false, reason: err instanceof Error ? err.message : '难度数据解析失败' };
      }
      if (!current()) return { ok: false, reason: '', cancelled: true };
      this.cachedDifficulties.set(ref.sha256, stored);
    }

    // A first viewer save may assign a new project ID while the download is in flight.
    if (!canCommit() || loadSeq !== this.difficultyLoadSeq) return { ok: false, reason: '', cancelled: true };
    // 等待网络期间若主播换了另一套谱面集，则放弃过期切换。
    const latestSnap = this.hostMapSnapshot;
    if (!latestSnap) return { ok: false, reason: '直播谱面已关闭' };
    const sameSet = expectedSetId ? latestSnap.setId === expectedSetId : latestSnap.mapId === expectedMapId;
    if (!sameSet) return { ok: false, reason: '主播已切换到新谱面，请重新选择难度' };

    if (stored.kind !== 'beatmap') {
      return { ok: false, reason: '只能查看 osu!standard 难度' };
    }

    // 若主播刚好已切换到同一个目标难度，则直接接入主播实时快照。
    if (this.ui.hostDifficultyId !== null && targetId === this.ui.hostDifficultyId) {
      return this.returnToHostDifficultySync();
    }

    const beatmapData = prepareSwitchTarget(stored.beatmap, latestSnap.beatmap);
    const nextSet = latestSnap.difficultySet ? { ...structuredClone(latestSnap.difficultySet), currentId: targetId } : null;
    const bgRef = this.resolveRemoteBackgroundRefForFilename(beatmapData.events.background, false);

    this.emitUi({
      followClientId: null,
      penActive: false,
      viewingDifficultyId: targetId,
    });
    this.bumpOverlay();
    this.callbacks.onReadOnlyChange(true);
    if (this.isActive) this.updateLocalPresence({}, true);

    return {
      ok: true,
      beatmap: beatmapData,
      formatVersion: stored.formatVersion,
      sampleMap: { ...stored.sampleMap },
      isHostDifficulty: false,
      backgroundRef: bgRef,
      difficultySet: nextSet,
    };
  }

  /** 按需拉取直播谱面中指定背景图 Blob（优先使用缓存，未命中时从 R2 下载）。 */
  fetchRemoteBackgroundBlob(ref: LiveAssetRef | null): Promise<Blob | null> {
    return this.trackViewerAssets(this.loadRemoteBackground(ref));
  }

  private async loadRemoteBackground(ref: LiveAssetRef | null): Promise<Blob | null> {
    if (!ref) {
      this.appliedBackgroundSha = null;
      return null;
    }
    const binding = () => resolveLiveBackgroundRef(ref.filename, this.currentAssets);
    let bound = binding();
    for (;;) {
      const { sha256 } = bound ?? ref;
      let blob = this.downloadedBlobs.get(sha256);
      let digest = sha256;
      if (sha256.startsWith('mirror-bg:')) {
        if (!blob) return null;
        const epoch = this.sessionEpoch;
        const hostBg = this.hostMapSnapshot?.beatmap.events.background?.toLowerCase();
        const expected = hostBg === ref.filename.toLowerCase() ? this.currentAssets.mirrorHashes?.background : undefined;
        // A mirror cache key identifies a path, not its content.
        digest = await sha256Blob(blob);
        if (epoch !== this.sessionEpoch || this.downloadedBlobs.get(sha256) !== blob ||
            (expected && (digest !== expected || this.currentAssets.mirrorHashes?.background !== expected))) return null;
      } else if (!blob) {
        const code = this.ui.code;
        if (!code || !this.isActive) return null;
        const { signal } = this.downloadAbort ??= new AbortController();
        blob = await this.fetchAssetBlobFromR2(code, sha256, { signal }).catch(() => undefined);
        if (signal.aborted) return null;
      }
      // The caller installs whatever we return, even if a newer manifest won the race.
      const latest = binding();
      if (latest && latest.sha256 !== sha256) {
        bound = latest;
        continue;
      }
      if (!blob || (bound && !latest)) return null;
      this.viewerAssets?.rememberVerified(blob, digest);
      this.appliedBackgroundSha = digest;
      return blob;
    }
  }

  /** 将本地单个新导入的自定义采样上传至直播临时 R2，返回 LiveAssetRef 供 op 附带。 */
  async uploadSingleEmbeddedSample(filename: string, blob: Blob): Promise<LiveAssetRef | undefined> {
    const staged = await this.prepareEmbeddedSample(filename, blob, () => true);
    staged?.publish(true);
    return staged?.ref;
  }

  /** Upload by content hash first. Only the committed history step may change the filename binding. */
  async prepareEmbeddedSample(filename: string, blob: Blob, owns: () => boolean) {
    const { code } = this.ui;
    const epoch = this.sessionEpoch;
    const mapId = this.mapId;
    const token = this.editToken;
    const current = () => this.isActive && this.canEdit && this.sessionEpoch === epoch &&
      this.ui.code === code && this.mapId === mapId;
    if (!code || !current() || !owns()) return;
    const key = filename.toLowerCase();
    const previous = this.uploadedAssetRefs.get(key) ?? this.currentAssets.embeddedSamples[key];
    try {
      const sha256 = await sha256Blob(blob);
      if (!current() || !owns()) return;
      this.viewerAssets?.rememberVerified(blob, sha256);
      const { missing } = await (this.blobBaseUrl
        ? checkLiveBlobs(code, [sha256], token, undefined, this.blobBaseUrl)
        : checkLiveBlobs(code, [sha256], token));
      if (!current() || !owns()) return;
      if (missing.includes(sha256)) {
        await runWithTransientRetry(() => {
          if (!current() || !owns()) throw new Error('直播工程已切换');
          return this.blobBaseUrl
            ? uploadLiveBlob(code, sha256, blob, token, undefined, undefined, this.blobBaseUrl)
            : uploadLiveBlob(code, sha256, blob, token);
        });
        if (!current() || !owns()) return;
      }
      const ref: LiveAssetRef = { filename, sha256, size: blob.size, contentType: blob.type || undefined };
      const publish = (forward: boolean) => {
        if (!current()) return;
        if (forward) {
          this.localAssetBlobs.set(sha256, { blob, contentType: blob.type || 'application/octet-stream' });
          this.uploadedToR2Shas.add(sha256);
        }
        this.bindEmbeddedSample(key, forward ? ref : previous);
      };
      return { ref, publish };
    } catch {
      return undefined;
    }
  }

  private allPendingLocalOpsForMap(mapId: string): LiveAtomicOp[] {
    const ops: LiveAtomicOp[] = [];
    for (const entry of this.pendingLocalOps.values()) {
      if (entry.mapId === mapId) ops.push(entry.op);
    }
    for (const entry of this.disconnectedUnsentOps) {
      if (entry.mapId !== mapId) continue;
      const live = filterUnsupersededOp(entry.op, entry.itemSeq, this.opSupersession);
      if (live) ops.push(live);
    }
    for (const entry of this.rateLimitRetryOps.values()) {
      if (entry.mapId !== mapId) continue;
      const live = filterUnsupersededOp(entry.op, entry.itemSeq, this.opSupersession);
      if (live) ops.push(live);
    }
    if (this.bufferedCoalescableOp && this.bufferedCoalescableOp.mapId === mapId) {
      const live = filterUnsupersededOp(
        this.bufferedCoalescableOp.op,
        this.bufferedCoalescableOp.itemSeq,
        this.opSupersession,
      );
      if (live) ops.push(live);
    }
    return ops;
  }

  private projectPendingLocalOpsOnto(
    mapId: string,
    beatmap: EditorBeatmapData,
    assets: LiveAssetManifest,
  ): number {
    let applied = 0;
    // In-flight ops are already on the wire with fixed slots; apply verbatim to match server FIFO order.
    for (const entry of this.pendingLocalOps.values()) {
      if (entry.mapId !== mapId) continue;
      applyLiveOpToData(beatmap, assets, entry.op);
      applied++;
    }
    const unsent: Array<{ op: LiveAtomicOp; itemSeq?: number }> = [];
    for (const entry of this.disconnectedUnsentOps) {
      if (entry.mapId === mapId) unsent.push(entry);
    }
    for (const entry of this.rateLimitRetryOps.values()) {
      if (entry.mapId === mapId) unsent.push(entry);
    }
    if (this.bufferedCoalescableOp && this.bufferedCoalescableOp.mapId === mapId) {
      unsent.push(this.bufferedCoalescableOp);
    }
    for (const entry of unsent) {
      const liveOp = filterUnsupersededOp(entry.op, entry.itemSeq, this.opSupersession);
      if (!liveOp) continue;
      const reboundOp =
        liveTimingPatchSize(liveOp) > 0 && this.opSupersession.localTimingPoints
          ? rebindTimingOpSlotsToLocalOrder(
              liveOp,
              this.opSupersession.localTimingPoints,
              beatmap.timingPoints,
              { isRetry: true },
            )
          : liveOp;
      const finalOp = fitsLocalOpFrame(mapId, reboundOp) ? reboundOp : liveOp;
      applyLiveOpToData(beatmap, assets, finalOp);
      applied++;
    }
    return applied;
  }

  private hasPendingLocalOps(): boolean {
    return (
      this.pendingLocalOps.size > 0 ||
      this.disconnectedUnsentOps.length > 0 ||
      this.rateLimitRetryOps.size > 0 ||
      this.bufferedCoalescableOp !== null
    );
  }

  private recordLocalOpItemSeq(op: LiveAtomicOp): number {
    const seq = ++this.localOpSeq;
    recordOpSupersession(op, seq, this.opSupersession);
    return seq;
  }

  private collectPendingLocalTimingIds(mapId: string): Set<string> {
    const ids = new Set<string>();
    for (const op of this.allPendingLocalOpsForMap(mapId)) {
      collectTimingOpIds(op, ids);
    }
    return ids;
  }

  private expectedServerTimingPoints(mapId: string): TimingPointRow[] | null {
    const confirmed = this.hostMapSnapshot;
    if (!confirmed || confirmed.mapId !== mapId) return null;
    let rows = structuredClone(confirmed.beatmap.timingPoints);
    for (const entry of this.pendingLocalOps.values()) {
      if (entry.mapId === mapId && liveTimingPatchSize(entry.op) > 0) {
        rows = applyTimingOpToList(rows, entry.op);
      }
    }
    return rows;
  }

  private rebindTimingOpSlots(
    mapId: string,
    op: LiveAtomicOp,
    options?: { isRetry?: boolean; pendingTimingIds?: Set<string> },
  ): LiveAtomicOp {
    if (liveTimingPatchSize(op) === 0) return op;
    const localRows = this.opSupersession.localTimingPoints;
    if (!localRows) return op;
    const baseServerRows = this.expectedServerTimingPoints(mapId);
    if (!baseServerRows) return op;
    const rebound = rebindTimingOpSlotsToLocalOrder(op, localRows, baseServerRows, options);
    return fitsLocalOpFrame(mapId, rebound) ? rebound : op;
  }

  private parkUnsentOpsForReconnect(): void {
    if (this.coalescedOpFlushTimer !== null) {
      clearTimeout(this.coalescedOpFlushTimer);
      this.coalescedOpFlushTimer = null;
    }
    if (this.bufferedCoalescableOp) {
      const buffered = this.bufferedCoalescableOp;
      this.bufferedCoalescableOp = null;
      this.disconnectedUnsentOps.push({
        mapId: buffered.mapId,
        op: buffered.op,
        itemSeq: buffered.itemSeq,
      });
    }
    for (const entry of this.rateLimitRetryOps.values()) {
      clearTimeout(entry.timer);
      this.disconnectedUnsentOps.push({
        mapId: entry.mapId,
        op: entry.op,
        itemSeq: entry.itemSeq,
      });
    }
    this.rateLimitRetryOps.clear();
  }

  private clearCoalescedAndRetryOps(options?: { preserveDisconnectedUnsentOps?: boolean }): void {
    if (this.coalescedOpFlushTimer !== null) {
      clearTimeout(this.coalescedOpFlushTimer);
      this.coalescedOpFlushTimer = null;
    }
    this.bufferedCoalescableOp = null;
    this.lastCoalescableOpSentAt = -Infinity;
    this.lastCoalescableOpTargetKey = null;
    for (const entry of this.rateLimitRetryOps.values()) {
      clearTimeout(entry.timer);
    }
    this.rateLimitRetryOps.clear();
    if (!options?.preserveDisconnectedUnsentOps) {
      this.disconnectedUnsentOps = [];
      clearLocalOpSupersessionState(this.opSupersession);
    }
  }

  private emitLocalOpNow(mapId: string, op: LiveAtomicOp, retryAttempts = 0, itemSeq?: number): void {
    const opId = `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const frame = { type: 'op' as const, opId, mapId, op };
    this.pendingLocalOps.set(opId, { mapId, op: structuredClone(op), retryAttempts, itemSeq });
    // Don't discard the oldest op ID: its later rejection would be untraceable.
    if (!this.sendWs(frame) || this.pendingLocalOps.size > 256) this.requestAuthoritativeMap();
  }

  private flushBufferedCoalescableOp(): void {
    if (this.coalescedOpFlushTimer !== null) {
      clearTimeout(this.coalescedOpFlushTimer);
      this.coalescedOpFlushTimer = null;
    }
    const buffered = this.bufferedCoalescableOp;
    if (!buffered) return;
    this.bufferedCoalescableOp = null;
    if (this.ui.phase === 'reconnecting' && buffered.mapId === this.currentMapId) {
      this.disconnectedUnsentOps.push({
        mapId: buffered.mapId,
        op: buffered.op,
        itemSeq: buffered.itemSeq,
      });
      return;
    }
    if (!this.isActive || !this.canEdit || buffered.mapId !== this.currentMapId) return;
    const sendOp = this.rebindTimingOpSlots(buffered.mapId, buffered.op, { isRetry: true });
    this.lastCoalescableOpSentAt = Date.now();
    this.lastCoalescableOpTargetKey = buffered.targetKey;
    this.emitLocalOpNow(buffered.mapId, sendOp, 0, buffered.itemSeq);
  }

  private handleRateLimitedOpError(
    rejected: { mapId: string; op: LiveAtomicOp; retryAttempts?: number; itemSeq?: number },
    message: string,
  ): void {
    if (!this.isActive || !this.canEdit || rejected.mapId !== this.currentMapId) return;
    const unsuperseded = filterUnsupersededOp(rejected.op, rejected.itemSeq, this.opSupersession);
    if (!unsuperseded) return;
    const nextAttempt = (rejected.retryAttempts ?? 0) + 1;
    if (nextAttempt > OP_RATE_LIMIT_MAX_RETRIES) {
      const conflictKeys = liveOpConflictKeys(unsuperseded);
      const confirmed = this.hostMapSnapshot;
      if (confirmed?.mapId === this.currentMapId) this.renderReconciledBeatmap(confirmed, conflictKeys);
      this.requestAuthoritativeMap();
      this.callbacks.onToast?.('error', message);
      return;
    }

    const targetKey = coalescableOpTargetKey(unsuperseded);
    if (
      targetKey &&
      this.bufferedCoalescableOp &&
      this.bufferedCoalescableOp.mapId === rejected.mapId &&
      this.bufferedCoalescableOp.targetKey === targetKey
    ) {
      const merged = tryCoalesceLocalOp(unsuperseded, this.bufferedCoalescableOp.op);
      if (merged && fitsLocalOpFrame(rejected.mapId, merged)) {
        this.bufferedCoalescableOp.op = merged;
        return;
      }
    }

    const retryKey = targetKey ?? `retry_${++this.rateLimitRetrySeq}`;
    const existing = this.rateLimitRetryOps.get(retryKey);
    let opToRetry = structuredClone(unsuperseded);
    let attempts = nextAttempt;
    let itemSeq = rejected.itemSeq;
    if (existing && existing.mapId === rejected.mapId && targetKey) {
      clearTimeout(existing.timer);
      const liveExisting = filterUnsupersededOp(existing.op, existing.itemSeq, this.opSupersession);
      if (liveExisting) {
        const olderFirst = (existing.itemSeq ?? 0) <= (itemSeq ?? 0);
        const merged = olderFirst
          ? tryCoalesceLocalOp(liveExisting, opToRetry)
          : tryCoalesceLocalOp(opToRetry, liveExisting);
        if (merged && fitsLocalOpFrame(rejected.mapId, merged)) {
          opToRetry = merged;
        } else if (!olderFirst) {
          opToRetry = liveExisting;
        }
        itemSeq = Math.max(existing.itemSeq ?? 0, itemSeq ?? 0);
      }
      attempts = Math.max(existing.attempts, nextAttempt);
    }

    const delayMs = OP_RATE_LIMIT_RETRY_BASE_MS * attempts;
    const mapId = rejected.mapId;
    const timer = setTimeout(() => {
      const current = this.rateLimitRetryOps.get(retryKey);
      if (!current || current.timer !== timer) return;
      this.rateLimitRetryOps.delete(retryKey);
      if (this.ui.phase === 'reconnecting' && mapId === this.currentMapId) {
        this.disconnectedUnsentOps.push({ mapId, op: current.op, itemSeq: current.itemSeq });
        return;
      }
      if (!this.isActive || !this.canEdit || mapId !== this.currentMapId) return;
      const liveOp = filterUnsupersededOp(current.op, current.itemSeq, this.opSupersession);
      if (!liveOp) return;
      let finalOp = liveOp;
      let finalSeq = current.itemSeq;
      if (
        targetKey &&
        this.bufferedCoalescableOp &&
        this.bufferedCoalescableOp.mapId === mapId &&
        this.bufferedCoalescableOp.targetKey === targetKey
      ) {
        const merged = tryCoalesceLocalOp(finalOp, this.bufferedCoalescableOp.op);
        if (merged && fitsLocalOpFrame(mapId, merged)) {
          if (this.coalescedOpFlushTimer !== null) {
            clearTimeout(this.coalescedOpFlushTimer);
            this.coalescedOpFlushTimer = null;
          }
          finalSeq = Math.max(finalSeq ?? 0, this.bufferedCoalescableOp.itemSeq);
          this.bufferedCoalescableOp = null;
          finalOp = merged;
        }
      }
      finalOp = this.rebindTimingOpSlots(mapId, finalOp, { isRetry: true });
      if (targetKey) {
        this.lastCoalescableOpSentAt = Date.now();
        this.lastCoalescableOpTargetKey = targetKey;
      }
      this.emitLocalOpNow(mapId, finalOp, current.attempts, finalSeq);
    }, delayMs);

    this.rateLimitRetryOps.set(retryKey, {
      mapId,
      op: opToRetry,
      targetKey,
      attempts,
      itemSeq,
      timer,
    });
  }

  /** 发送权威协同原子操作（仅在可编辑且已连接时发出）。 */
  sendLocalOp(op: LiveAtomicOp): void {
    if (!this.isActive || !this.canEdit) return;
    const entry = this.isHost ? this.unconfirmedHostSnapshot : null;
    const mapId = entry?.snapshot.mapId ?? this.currentMapId;
    if (!mapId) return;
    const opId = `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const frame = { type: 'op' as const, opId, mapId, op };
    const bytes = new TextEncoder().encode(JSON.stringify(frame)).byteLength;
    if (!isValidLiveOp(op) || !fitsLiveOpBytes(op, bytes)) {
      if (entry) {
        this.disconnectHostPreservingLocal('协同操作格式无效或超出容量限制，已断开协作并保留本地工程');
        return;
      }
      if (this.hostMapSnapshot?.mapId === this.currentMapId && this.callbacks.onReconciledBeatmap) {
        this.renderReconciledBeatmap(this.hostMapSnapshot);
      } else {
        this.requestAuthoritativeMap();
      }
      this.callbacks.onToast?.('error', '协同操作格式无效或超出容量限制，已取消本次编辑');
      return;
    }
    if (entry) {
      if (entry.queuedOps.length >= 256) {
        this.disconnectHostPreservingLocal('等待谱面确认时操作过多，已断开协作并保留本地工程');
        return;
      }
      entry.queuedOps.push(structuredClone(op));
      return;
    }

    const targetKey = coalescableOpTargetKey(op);
    if (
      !targetKey ||
      (this.bufferedCoalescableOp &&
        (this.bufferedCoalescableOp.mapId !== mapId || this.bufferedCoalescableOp.targetKey !== targetKey))
    ) {
      this.flushBufferedCoalescableOp();
    }

    const hasTimingChanges = liveTimingPatchSize(op) > 0;
    const pendingTimingIds = hasTimingChanges ? this.collectPendingLocalTimingIds(mapId) : undefined;
    if (hasTimingChanges) {
      if (!this.opSupersession.localTimingPoints && this.hostMapSnapshot?.mapId === mapId) {
        this.opSupersession.localTimingPoints = structuredClone(this.hostMapSnapshot.beatmap.timingPoints);
      }
      if (this.opSupersession.localTimingPoints) {
        this.opSupersession.localTimingPoints = applyTimingOpToList(this.opSupersession.localTimingPoints, op);
      }
    }

    let nextOp = structuredClone(op);
    if (hasTimingChanges) {
      nextOp = this.rebindTimingOpSlots(mapId, nextOp, { pendingTimingIds });
    }
    const itemSeq = this.recordLocalOpItemSeq(nextOp);

    if (!targetKey) {
      this.lastCoalescableOpTargetKey = null;
      this.pendingLocalOps.set(opId, { mapId, op: structuredClone(nextOp), retryAttempts: 0, itemSeq });
      const sendFrame = { type: 'op' as const, opId, mapId, op: nextOp };
      // Don't discard the oldest op ID: its later rejection would be untraceable.
      if (!this.sendWs(sendFrame) || this.pendingLocalOps.size > 256) this.requestAuthoritativeMap();
      return;
    }

    const pendingRetry = this.rateLimitRetryOps.get(targetKey);
    if (pendingRetry && pendingRetry.mapId === mapId) {
      const liveRetry = filterUnsupersededOp(pendingRetry.op, pendingRetry.itemSeq, this.opSupersession);
      if (!liveRetry) {
        clearTimeout(pendingRetry.timer);
        this.rateLimitRetryOps.delete(targetKey);
      } else {
        const mergedWithRetry = tryCoalesceLocalOp(liveRetry, nextOp);
        if (mergedWithRetry && fitsLocalOpFrame(mapId, mergedWithRetry)) {
          clearTimeout(pendingRetry.timer);
          this.rateLimitRetryOps.delete(targetKey);
          nextOp = this.rebindTimingOpSlots(mapId, mergedWithRetry, { isRetry: true });
        }
      }
    }

    if (this.bufferedCoalescableOp) {
      if (this.bufferedCoalescableOp.mapId === mapId && this.bufferedCoalescableOp.targetKey === targetKey) {
        const merged = tryCoalesceLocalOp(this.bufferedCoalescableOp.op, nextOp);
        if (merged && fitsLocalOpFrame(mapId, merged)) {
          this.bufferedCoalescableOp.op = merged;
          this.bufferedCoalescableOp.itemSeq = itemSeq;
          return;
        }
      }
      this.flushBufferedCoalescableOp();
    }

    const now = Date.now();
    const elapsed = now - this.lastCoalescableOpSentAt;
    if (this.lastCoalescableOpTargetKey === targetKey && elapsed < OP_COALESCE_INTERVAL_MS) {
      this.bufferedCoalescableOp = { mapId, targetKey, op: nextOp, itemSeq };
      const delay = Math.max(1, OP_COALESCE_INTERVAL_MS - elapsed);
      this.coalescedOpFlushTimer = setTimeout(() => {
        this.flushBufferedCoalescableOp();
      }, delay);
      return;
    }

    this.lastCoalescableOpSentAt = now;
    this.lastCoalescableOpTargetKey = targetKey;
    this.pendingLocalOps.set(opId, { mapId, op: nextOp, retryAttempts: 0, itemSeq });
    const sendFrame = { type: 'op' as const, opId, mapId, op: nextOp };
    if (!this.sendWs(sendFrame) || this.pendingLocalOps.size > 256) this.requestAuthoritativeMap();
  }

  /** A fresh welcome also works with deployed Workers that omit authoritativeMap or opId. */
  private requestAuthoritativeMap(): void {
    if (this.ui.phase === 'reconnecting') return;
    this.clearCoalescedAndRetryOps();
    this.awaitingAuthoritativeMap = true;
    const socket = this.ws;
    this.ws = null;
    this.stopHeartbeat();
    socket?.close(4000, 'resync');
    this.scheduleReconnect(this.isHost);
  }

  /** 更新并发送本地光标/时间/选区状态（主播/协作者高频，只读观众分层降频且静止跟随免发）。 */
  updateLocalPresence(
    patch: Partial<{
      timeMs: number;
      isPlaying: boolean;
      rate: number;
      area: 'playfield' | 'timeline' | null;
      cursor: { x: number; y: number } | null;
      selectedIds: string[];
    }>,
    force = false,
  ): void {
    if (!this.isActive || !this.ui.self) return;
    let important = force;
    if (patch.isPlaying !== undefined && patch.isPlaying !== this.lastLocalState.isPlaying) important = true;
    if (patch.rate !== undefined && patch.rate !== this.lastLocalState.rate) important = true;
    if (patch.area !== undefined && patch.area !== this.lastLocalState.area) important = true;
    if (patch.selectedIds !== undefined) {
      const prev = this.lastLocalState.selectedIds;
      if (prev.length !== patch.selectedIds.length || prev.some((id, i) => id !== patch.selectedIds![i])) {
        important = true;
      }
    }
    Object.assign(this.lastLocalState, patch);

    const highPriority = this.isHighPrioritySender();
    const roundedCursor = this.lastLocalState.cursor
      ? { x: Math.round(this.lastLocalState.cursor.x * 10) / 10, y: Math.round(this.lastLocalState.cursor.y * 10) / 10 }
      : null;
    const selectedIds = this.lastLocalState.selectedIds.slice(0, 64);

    // 只读观众分层降频与静止跟随免发：防止跟随播放时的逐帧 timeMs 触发 O(N^2) 消息风暴。
    let viewerKey: string | null = null;
    if (!highPriority) {
      if (
        !important &&
        this.ui.followClientId !== null &&
        patch.cursor === undefined &&
        patch.area === undefined &&
        patch.selectedIds === undefined
      ) {
        return;
      }
      viewerKey = `${this.lastLocalState.area ?? ''}|${roundedCursor ? `${roundedCursor.x},${roundedCursor.y}` : ''}|${this.ui.followClientId ?? ''}|${this.ui.viewingDifficultyId ?? ''}|${selectedIds.join(',')}`;
      if (!important && viewerKey === this.lastSentViewerPresenceKey && (this.ui.followClientId !== null || patch.timeMs === undefined)) {
        return;
      }
    }

    const now = performance.now();
    const minInterval = highPriority
      ? this.hasFastChannel()
        ? RTC_CURSOR_INTERVAL_MS
        : WS_CURSOR_INTERVAL_MS
      : VIEWER_PRESENCE_INTERVAL_MS;
    if (!important && now - this.lastPresenceSentAt < minInterval) return;
    this.lastPresenceSentAt = now;
    if (viewerKey !== null) this.lastSentViewerPresenceKey = viewerKey;

    this.sendEphemeral(
      {
        kind: 'presence',
        from: this.ui.self.clientId,
        timeMs: Math.round(this.lastLocalState.timeMs),
        isPlaying: this.lastLocalState.isPlaying,
        rate: this.lastLocalState.rate,
        followClientId: this.ui.followClientId,
        ...(this.ui.viewingDifficultyId !== null ? { difficultyId: this.ui.viewingDifficultyId } : {}),
        area: this.lastLocalState.area,
        cursor: roundedCursor,
        selectedIds,
      },
      important,
    );
  }

  /** 广播拖拽 / 旋转缩放实时预览（null 表示结束）。 */
  sendLocalPreview(objects: HitObject[] | null): void {
    if (!this.isActive || !this.canEdit || !this.ui.self || !this.currentMapId) return;
    const now = performance.now();
    const minInterval = this.hasFastChannel() ? RTC_PREVIEW_INTERVAL_MS : WS_PREVIEW_INTERVAL_MS;
    if (objects !== null && now - this.lastPreviewSentAt < minInterval) return;
    this.lastPreviewSentAt = now;
    this.sendEphemeral(
      {
        kind: 'preview',
        from: this.ui.self.clientId,
        mapId: this.currentMapId,
        objects: objects ? objects.slice(0, 40) : null,
      },
      objects === null,
    );
  }

  /** 画笔落笔 / 移动 / 抬笔（本地 0ms 即时渲染 + 批量流式同步）。 */
  startBrushStroke(x: number, y: number, timeMs: number): string | null {
    if (!this.isActive || !this.ui.self || !this.canDraw) return null;
    const strokeId = `s_${this.ui.self.clientId}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const px = Math.round(x * 10) / 10;
    const py = Math.round(y * 10) / 10;
    const now = performance.now();
    const stroke: LiveBrushStroke = {
      strokeId,
      from: this.ui.self.clientId,
      color: this.ui.self.color,
      timeMs: Math.round(timeMs),
      points: [[px, py]],
      finishedAt: null,
      updatedAt: now,
    };
    this.strokesMap.set(brushStrokeKey(this.ui.self.clientId, strokeId), stroke);
    this.bumpOverlay();
    this.sendEphemeral(
      {
        kind: 'brush',
        from: this.ui.self.clientId,
        strokeId,
        phase: 'start',
        timeMs: stroke.timeMs,
        color: stroke.color,
        points: [[px, py]],
      },
      true,
    );
    this.pendingBrush = { strokeId, timeMs: stroke.timeMs, color: stroke.color, points: [] };
    return strokeId;
  }

  appendBrushPoint(strokeId: string, x: number, y: number): void {
    const self = this.ui.self;
    const stroke = self && this.strokesMap.get(brushStrokeKey(self.clientId, strokeId));
    if (!stroke || stroke.finishedAt !== null) return;
    const px = Math.round(x * 10) / 10;
    const py = Math.round(y * 10) / 10;
    const last = stroke.points[stroke.points.length - 1];
    if (last && Math.hypot(px - last[0], py - last[1]) < 1.8) return;
    if (stroke.points.length >= 600) return;
    stroke.points.push([px, py]);
    stroke.updatedAt = performance.now();
    this.bumpOverlay();

    if (this.pendingBrush && this.pendingBrush.strokeId === strokeId) {
      this.pendingBrush.points.push([px, py]);
      const interval = this.hasFastChannel() ? RTC_BRUSH_INTERVAL_MS : WS_BRUSH_INTERVAL_MS;
      if (performance.now() - this.lastBrushFlushAt >= interval || this.pendingBrush.points.length >= 12) {
        this.flushPendingBrush('move');
      } else if (this.brushFlushTimer === null) {
        this.brushFlushTimer = window.setTimeout(() => {
          this.brushFlushTimer = null;
          this.flushPendingBrush('move');
        }, interval);
      }
    }
  }

  endBrushStroke(strokeId: string): void {
    const self = this.ui.self;
    const stroke = self && this.strokesMap.get(brushStrokeKey(self.clientId, strokeId));
    if (stroke && stroke.finishedAt === null) {
      stroke.finishedAt = performance.now();
      stroke.updatedAt = stroke.finishedAt;
      this.bumpOverlay();
    }
    if (this.brushFlushTimer !== null) {
      window.clearTimeout(this.brushFlushTimer);
      this.brushFlushTimer = null;
    }
    if (this.pendingBrush && this.pendingBrush.strokeId === strokeId) {
      this.flushPendingBrush('end');
      this.pendingBrush = null;
    } else if (this.ui.self && stroke) {
      this.sendEphemeral(
        {
          kind: 'brush',
          from: this.ui.self.clientId,
          strokeId,
          phase: 'end',
          timeMs: stroke.timeMs,
          color: stroke.color,
          points: [],
        },
        true,
      );
    }
  }

  getPenMode(): LivePenMode {
    return this.penMode;
  }

  private checkPenPermission(): boolean {
    if (this.canDraw) return true;
    this.callbacks.onToast?.(
      'info',
      this.isViewingOtherDifficulty ? '正在查看其他难度，切回主播当前难度后可使用画笔' : '主播已暂停观众画笔',
    );
    return false;
  }

  setPenActive(active: boolean): void {
    if (!active) {
      this.penMode = 'off';
      if (this.ui.penActive) this.emitUi({ penActive: false });
      return;
    }
    if (!this.isActive || !this.checkPenPermission()) return;
    this.penMode = 'pinned';
    if (!this.ui.penActive) this.emitUi({ penActive: true });
  }

  togglePen(): void {
    this.setPenActive(this.penMode !== 'pinned');
  }

  beginPenHold(): 'held' | 'dismissed' | 'ignored' {
    if (!this.isActive) return 'ignored';
    if (this.penMode === 'pinned') {
      this.setPenActive(false);
      return 'dismissed';
    }
    if (this.penMode === 'hold') return 'held';
    if (!this.checkPenPermission()) return 'ignored';
    this.penMode = 'hold';
    this.emitUi({ penActive: true });
    return 'held';
  }

  endPenHold(): void {
    if (this.penMode !== 'hold') return;
    this.setPenActive(false);
  }

  setFollow(clientId: string | null): void {
    if (!this.isActive || clientId === this.ui.self?.clientId) clientId = null;
    if (clientId && !this.isHost && this.isViewingOtherDifficulty) {
      const targetDiff = this.cursorsMap.get(clientId)?.difficultyId ?? this.ui.hostDifficultyId;
      if (targetDiff === this.ui.hostDifficultyId) {
        this.callbacks.onReturnToHostDifficulty?.();
      }
    }
    if (this.ui.followClientId === clientId) return;
    this.emitUi({ followClientId: clientId });
    this.updateLocalPresence({}, true);
    if (clientId) {
      const target = this.cursorsMap.get(clientId);
      if (target) {
        const audioOk = this.callbacks.onFollowPlaybackSync(target.timeMs, target.isPlaying, target.rate);
        if (!audioOk) this.emitUi({ audioUnlockNeeded: true });
      }
    }
  }

  breakFollow(): void {
    if (this.ui.followClientId !== null) {
      this.emitUi({ followClientId: null });
      this.updateLocalPresence({}, true);
    }
  }

  clearAudioUnlockNeeded(): void {
    if (this.ui.audioUnlockNeeded) {
      this.emitUi({ audioUnlockNeeded: false });
      if (this.ui.followClientId) {
        const target = this.cursorsMap.get(this.ui.followClientId);
        if (target) this.callbacks.onFollowPlaybackSync(target.timeMs, target.isPlaying, target.rate);
      }
    }
  }

  setParticipantEdit(targetClientId: string, canEdit: boolean): void {
    if (!this.isHost) return;
    this.sendWs({ type: 'set-permissions', targetClientId, canEdit });
  }

  setAllowAllEdit(allowAllEdit: boolean): void {
    if (!this.isHost) return;
    this.sendWs({ type: 'set-permissions', allowAllEdit });
  }

  setAllowViewerDraw(allowViewerDraw: boolean): void {
    if (!this.isHost) return;
    this.sendWs({ type: 'set-permissions', allowViewerDraw });
  }

  setAllowViewerChat(allowViewerChat: boolean): void {
    if (!this.isHost) return;
    this.sendWs({ type: 'set-permissions', allowViewerChat });
  }

  /** 发送直播聊天消息：本地乐观上屏并经可靠 WS 发送，收到服务端广播时按 clientMsgId 原位合并去重。 */
  sendChatMessage(
    rawText: string,
  ): { ok: true; message: LiveChatUiMessage } | { ok: false; reason: string } {
    if (!this.isActive || !this.ui.self) {
      return { ok: false, reason: '尚未加入直播间' };
    }
    if (this.ui.phase !== 'connected' || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return { ok: false, reason: '直播连接中，请稍后再发送' };
    }
    if (!this.canChat) {
      return { ok: false, reason: '主播已暂停观众发言' };
    }
    const text = sanitizeLiveChatText(rawText);
    if (!text) {
      return { ok: false, reason: '' };
    }
    const now = performance.now();
    if (now - this.lastChatSentAt < LIVE_CHAT_COOLDOWN_MS) {
      return { ok: false, reason: '发言太快了，请稍等片刻' };
    }
    this.lastChatSentAt = now;

    const clientMsgId = `chat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const optimistic: LiveChatUiMessage = {
      id: clientMsgId,
      clientMsgId,
      from: this.ui.self.clientId,
      username: this.ui.self.username,
      color: this.ui.self.color,
      isHost: this.ui.self.isHost,
      text,
      sentAt: Date.now(),
      pending: true,
    };
    this.setChatMessages(appendOptimisticChatMessage(this.chatMessages, optimistic));
    this.sendWs({ type: 'chat', clientMsgId, text });
    return { ok: true, message: optimistic };
  }

  renameGuest(name: string): void {
    if (!this.ui.self?.isGuest) return;
    const clean = sanitizeLiveUsername(name, this.ui.self.username);
    saveGuestName(clean);
    this.sendWs({ type: 'rename', username: clean });
  }

  dispose(): void {
    this.sessionEpoch++;
    this.setPenActive(false);
    this.teardownConnections(true);
    this.clearChatMessages();
    this.listeners.clear();
    this.chatListeners.clear();
  }

  // ---- 内部网络与状态同步 ----

  private isHighPrioritySender(): boolean {
    return this.isHost || this.canEdit;
  }

  private hasFastChannel(): boolean {
    if (this.transportMode === 'server-only') return true;
    return Boolean(this.rtc && this.rtc.hasOpenPeer());
  }

  private isRtcConnectedToHost(): boolean {
    if (this.isHost || !this.rtc) return false;
    const hostId = this.ui.room?.hostClientId ?? null;
    return hostId !== null && this.rtc.isPeerOpen(hostId);
  }

  private shouldSendHostWsEphemeral(kind: LiveEphemeralMessage['kind'], now: number): boolean {
    if (kind === 'presence') {
      const interval = this.transportMode === 'server-only' ? 33 : WS_CURSOR_INTERVAL_MS;
      if (now - this.lastWsPresenceSentAt < interval) return false;
      this.lastWsPresenceSentAt = now;
      return true;
    }
    if (kind === 'preview') {
      const interval = this.transportMode === 'server-only' ? 50 : WS_PREVIEW_INTERVAL_MS;
      if (now - this.lastWsPreviewSentAt < interval) return false;
      this.lastWsPreviewSentAt = now;
      return true;
    }
    // brush move 是增量点序列，丢弃会导致回退观众笔迹断裂，直接放行。
    return true;
  }

  private flushPendingBrush(phase: 'move' | 'end'): void {
    const pending = this.pendingBrush;
    if (!pending || !this.ui.self) return;
    const points = pending.points.splice(0, 48);
    if (phase === 'move' && points.length === 0) return;
    this.lastBrushFlushAt = performance.now();
    this.sendEphemeral(
      {
        kind: 'brush',
        from: this.ui.self.clientId,
        strokeId: pending.strokeId,
        phase,
        timeMs: pending.timeMs,
        color: pending.color,
        points,
      },
      phase === 'end',
    );
  }

  private sendWs(msg: LiveClientToServerMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  private sendEphemeral(payload: LiveEphemeralMessage, forceWsFallbackIfNeeded = false): void {
    if (!this.ui.self) return;
    if (this.isHost) {
      const { sentPeerIds } = this.rtc ? this.rtc.broadcast(payload) : { sentPeerIds: new Set<string>() };
      const otherViewers = this.ui.participants.filter((p) => !p.isHost);
      const anyNotOnRtc = otherViewers.some((p) => !sentPeerIds.has(p.clientId));
      // 快通道 RTC 与慢通道 DO WS 独立节流：1 人回退绝不拖垮已直连观众，同时保护 DO 额度。
      if (anyNotOnRtc || (forceWsFallbackIfNeeded && payload.kind === 'presence')) {
        const now = performance.now();
        if (forceWsFallbackIfNeeded || this.shouldSendHostWsEphemeral(payload.kind, now)) {
          if (payload.kind === 'presence') this.lastWsPresenceSentAt = now;
          else if (payload.kind === 'preview') this.lastWsPreviewSentAt = now;
          this.sendWs({ type: 'ephemeral', payload });
        }
      }
      return;
    }
    // 观众端：优先经与主播的 WebRTC DataChannel 发送，未通则自动走 DO WS 回退。
    const hostId = this.ui.room?.hostClientId ?? null;
    if (hostId && this.rtc?.sendTo(hostId, payload)) {
      return;
    }
    this.sendWs({ type: 'ephemeral', payload });
  }

  private openWebSocket(wsUrl: string, isHost: boolean): void {
    // Older Workers ignore the optional capability. Older peers only parse 5k rows per op.
    const url = new URL(wsUrl);
    url.searchParams.set('fullTiming', '1');
    url.searchParams.set('libraryPipe', '1');
    url.searchParams.set('proto', String(LIVE_PROTOCOL_VERSION));
    url.searchParams.set('patchOps', '1');
    const ws = new WebSocket(url.href);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.startHeartbeat();
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws || typeof event.data !== 'string') return;
      let msg: LiveServerToClientMessage;
      try {
        msg = JSON.parse(event.data) as LiveServerToClientMessage;
      } catch {
        return;
      }
      try {
        this.handleServerMessage(msg);
      } catch (err) {
        if (import.meta.env.DEV) console.warn('[liveSession] handleServerMessage failed', err);
      }
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.stopHeartbeat();
      this.ws = null;
      if (this.ui.phase === 'idle' || this.ui.phase === 'closed') return;
      if (ev.code === LIVE_WS_CLOSE_REPLACED || ev.reason === 'replaced' || ev.reason === 'host-reconnected') {
        this.handleRoomClosed('replaced');
        return;
      }
      this.scheduleReconnect(isHost);
    };

    ws.onerror = () => {
      // onclose 会接手重连逻辑。
    };
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    const ping = () => {
      if (this.pendingPings.size >= STALE_LATENCY_MISSES && this.ui.latencyMs !== null) {
        this.emitUi({ latencyMs: null });
      }
      const t = Math.max(Date.now(), this.lastPingT + 1);
      this.lastPingT = t;
      const sentAt = performance.now();
      if (!this.sendWs({ type: 'ping', t })) return;
      this.pendingPings.set(t, sentAt);
      if (this.pendingPings.size > MAX_PENDING_PINGS) {
        this.pendingPings.delete(this.pendingPings.keys().next().value!);
      }
    };
    ping();
    this.heartbeatTimer = window.setInterval(ping, HEARTBEAT_MS);
  }

  private stopHeartbeat(): void {
    this.pendingPings.clear();
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(isHost: boolean): void {
    this.parkUnsentOpsForReconnect();
    this.cancelHostRejoin();
    // Neither confirmation nor timeout belongs to the next socket. Wait for welcome.
    const entry = this.unconfirmedHostSnapshot;
    if (entry?.confirmationTimer != null) {
      clearTimeout(entry.confirmationTimer);
      entry.confirmationTimer = null;
    }
    const code = this.ui.code;
    const epoch = this.sessionEpoch;
    if (!code) return;
    if (this.reconnectAttempts >= 6) {
      this.handleRoomClosed('reconnect-failed');
      return;
    }
    this.reconnectAttempts++;
    this.emitUi({ phase: 'reconnecting' });
    this.callbacks.onReadOnlyChange(true);
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const delay = Math.min(8000, 800 * Math.pow(1.6, this.reconnectAttempts - 1));
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (epoch !== this.sessionEpoch) return;
      void (async () => {
        try {
          const ticket = await requestLiveTicket(
            code,
            this.ui.self?.isGuest ? this.ui.self.username : undefined,
            undefined,
            getOrCreateGuestId(),
          );
          if (epoch !== this.sessionEpoch || this.ui.code !== code || this.ui.phase === 'idle' || this.ui.phase === 'closed') {
            return;
          }
          if (ticket.iceServers) this.iceServers = ticket.iceServers;
          this.blobBaseUrl = ticket.blobBaseUrl ?? null;
          this.transportMode = ticket.transportMode ?? 'hybrid';
          this.openWebSocket(ticket.wsUrl, isHost);
        } catch {
          if (epoch === this.sessionEpoch && this.ui.code === code && this.ui.phase === 'reconnecting') {
            this.scheduleReconnect(isHost);
          }
        }
      })();
    }, delay);
  }

  private recordBrushDelivery(signature: string, from: string, channel: 'rtc' | 'ws', at: number): void {
    this.recentBrushDeliveries.delete(signature);
    this.recentBrushDeliveries.set(signature, { from, channel, at });
    if (this.recentBrushDeliveries.size > RTC_BRUSH_HISTORY_LIMIT) {
      this.recentBrushDeliveries.delete(this.recentBrushDeliveries.keys().next().value!);
    }
  }

  private resetRtcMesh(): void {
    this.lastRtcEphemeralByPeer.clear();
    this.rtc?.dispose();
    this.rtc = null;
  }

  private initRtcMesh(self: LiveParticipant, participants: readonly LiveParticipant[]): void {
    this.resetRtcMesh();
    if (this.transportMode === 'server-only') return;
    this.rtc = new LiveRtcMesh({
      isHost: self.isHost,
      selfClientId: self.clientId,
      iceServers: this.iceServers,
      sendSignal: (to, signal) => this.sendWs({ type: 'rtc-signal', to, signal }),
      onMessage: (fromPeerId, payload) => {
        if (self.isHost) {
          // 主播收到某观众的 P2P 临时消息 -> 校验边界后本地消费并转发给其余 P2P 观众。
          if (payload.kind === 'brush') {
            if (!this.ui.room?.allowViewerDraw) return;
            if (!Array.isArray(payload.points) || payload.points.length > 64) return;
          }
          const sender = this.ui.participants.find((p) => p.clientId === fromPeerId);
          if (payload.kind === 'preview') {
            if (!sender?.canEdit) return;
            if (
              payload.objects !== null &&
              (!Array.isArray(payload.objects) ||
                payload.objects.length > 2000 ||
                !payload.objects.every((obj) => isValidLiveHitObject(obj)))
            ) {
              return;
            }
          }
          if (payload.kind === 'presence' && Array.isArray(payload.selectedIds) && payload.selectedIds.length > 2000) {
            return;
          }
          const prevCursor = payload.kind === 'presence' ? this.cursorsMap.get(fromPeerId) : undefined;
          const presenceStateChanged =
            payload.kind === 'presence' &&
            (!prevCursor ||
              prevCursor.isPlaying !== payload.isPlaying ||
              prevCursor.rate !== payload.rate ||
              prevCursor.area !== payload.area);
          const stamped: LiveEphemeralMessage =
            payload.kind === 'brush' && sender
              ? { ...payload, from: fromPeerId, color: sender.color }
              : { ...payload, from: fromPeerId };
          this.applyEphemeral(stamped);
          this.rtc?.broadcast(stamped, fromPeerId);
          // 如有未连上 WebRTC 的回退观众，则按发送方独立节流经 DO WS 兜底，避免多人转发冲爆 WS。
          const hasFallbackPeers = this.ui.participants.some(
            (p) => !p.isHost && p.clientId !== fromPeerId && !this.rtc?.isPeerOpen(p.clientId),
          );
          if (hasFallbackPeers) {
            const now = performance.now();
            if (stamped.kind === 'presence') {
              const lastRelay = this.lastWsRelayPresenceByPeer.get(fromPeerId) ?? 0;
              if (presenceStateChanged || now - lastRelay >= WS_RELAY_VIEWER_PRESENCE_INTERVAL_MS) {
                this.lastWsRelayPresenceByPeer.set(fromPeerId, now);
                this.sendWs({ type: 'ephemeral', payload: stamped });
              }
            } else if (stamped.kind === 'preview') {
              if (stamped.objects === null || this.shouldSendHostWsEphemeral('preview', now)) {
                if (stamped.objects === null) this.lastWsPreviewSentAt = now;
                this.sendWs({ type: 'ephemeral', payload: stamped });
              }
            } else {
              this.sendWs({ type: 'ephemeral', payload: stamped });
            }
          }
          return;
        }
        // 观众仅接收主播中继过来的临时消息，防止同房其他观众直连伪造。
        const hostClientId = this.ui.room?.hostClientId;
        if (!hostClientId || fromPeerId !== hostClientId) return;
        if (payload.from === self.clientId || !this.ui.participants.some(p => p.clientId === payload.from)) return;
        const at = performance.now();
        this.lastRtcEphemeralByPeer.set(payload.from, at);
        if (payload.kind === 'brush') {
          const signature = brushSignature(payload);
          const prev = this.recentBrushDeliveries.get(signature);
          // Mark RTC even on a WS-first duplicate so a later WS echo is suppressed.
          this.recordBrushDelivery(signature, payload.from, 'rtc', at);
          if (prev?.channel === 'ws' && at - prev.at < RTC_BRUSH_WINDOW_MS) return;
        }
        this.applyEphemeral(payload);
      },
      onPeerStateChange: (openIds) => {
        this.emitUi({ rtcOpenCount: openIds.size });
      },
    });
    if (self.isHost) {
      for (const p of participants) {
        if (!p.isHost && p.clientId !== self.clientId) this.rtc.connectToViewer(p.clientId);
      }
    }
  }

  private async restoreMirrorSample(mapId: string, key: string, sha: string): Promise<void> {
    const name = `sample:${key}`;
    const version = this.sampleVersions.get(key) ?? 0;
    (this.currentAssets.mirrorHashes ??= {})[name] = sha;
    this.viewerAssets?.setExpectedSample(key, sha);
    const mirror = this.hostPublishedMirror;
    if (this.isHost && mirror?.mapId === mapId) {
      mirror.mirrorHashes[name] = sha;
      mirror.versions = new Map(mirror.versions).set(key, version);
      // Only the matching original task may serve future viewer fallback requests.
      const local = this.hostLocalAssets;
      const task = local?.tasks.find(t => t.role === 'sample' && t.filename.toLowerCase() === key && t.sha256 === sha);
      if (local?.mapId === mapId && task) {
        local.snapshotSampleVersions = new Map(local.snapshotSampleVersions).set(key, version);
      }
    }

    const owns = () => this.currentMapId === mapId && (this.sampleVersions.get(key) ?? 0) === version &&
      !this.currentAssets.embeddedSamples[key] && this.currentAssets.mirrorHashes?.[name] === sha;
    let filename = this.mirrorSampleFilenames.get(key) ?? key;
    let blob = this.localAssetBlobs.get(sha)?.blob ?? this.downloadedBlobs.get(sha);
    const archive = this.activeMirrorArchive;
    if (!blob && archive) {
      const entry = Object.keys(archive.entries).find(path => path.toLowerCase() === key);
      if (entry) {
        const candidate = new Blob([archive.entries[entry].slice()], { type: mimeTypeForMediaName(entry) });
        if (await sha256Blob(candidate).catch(() => null) === sha) {
          filename = entry;
          blob = candidate;
        }
      }
    }
    if (!owns() || this.appliedEmbeddedShas.get(key) === sha) return;
    if (blob) {
      this.appliedMirrorSamples.add(key);
      this.markEmbeddedSampleApplied(key, sha);
      this.viewerAssets?.rememberVerified(blob, sha);
      this.callbacks.onRemoteEmbeddedSample(filename, blob, owns);
      return;
    }
    const hostId = this.ui.room?.hostClientId;
    const setId = this.currentAssets.mirrorSetId ?? this.activeMirrorSetId;
    if (!this.isHost && hostId && !(setId && this.inFlightMirrorArchives.has(setId))) {
      this.sendWs({ type: 'rtc-signal', to: hostId, signal: { kind: 'asset-fallback', mapId, missingHashes: [sha] } });
    }
  }

  // A welcome has no op IDs. Capture pending uploads before replacing the bindings
  // so a removed filename still has its original casing and optimistic hash.
  private rejectMissingPendingSamples(mapId: string, assets: LiveAssetManifest): Set<string> {
    const missing = new Set<string>();
    const pending: LiveAssetManifest = { audio: null, background: null, embeddedSamples: {} };
    for (const op of this.allPendingLocalOpsForMap(mapId)) {
      applyLiveOpAssetsToManifest(pending, op);
    }
    for (const [key, ref] of Object.entries(pending.embeddedSamples)) {
      if (assets.embeddedSamples[key] || assets.mirrorHashes?.[`sample:${key}`]) continue;
      const current = this.uploadedAssetRefs.get(key) ?? this.currentAssets.embeddedSamples[key];
      if (current && current.sha256 !== ref.sha256) continue;
      if (current) missing.add(key);
      this.callbacks.onRejectedEmbeddedSample?.(ref.filename, ref.sha256);
    }
    return missing;
  }

  private renderReconciledBeatmap(confirmed: LiveMapSnapshot, conflictKeys?: ReadonlySet<string>): void {
    const pendingCount = this.allPendingLocalOpsForMap(confirmed.mapId).length;
    this.reconciling = pendingCount > 0;
    if (this.isViewingOtherDifficulty) return;
    const projected = structuredClone(confirmed);
    if (this.isHost && confirmed.mapId === this.currentMapId) {
      this.mergeCurrentHostUploadsIntoManifest(projected.assets, false);
    }
    const appliedCount = this.projectPendingLocalOpsOnto(confirmed.mapId, projected.beatmap, projected.assets);
    this.reconciling = appliedCount > 0;
    this.opSupersession.localTimingPoints =
      appliedCount > 0 ? structuredClone(projected.beatmap.timingPoints) : null;
    // An own echo just moves an already projected edit across the confirmation boundary.
    if (!conflictKeys) this.callbacks.onReconciledBeatmap?.(projected.beatmap);
    else if (conflictKeys.size) this.callbacks.onReconciledBeatmap?.(projected.beatmap, conflictKeys);

    // Replay the same pending edits over the confirmed filename bindings as over the model.
    const samples = projected.assets.embeddedSamples;
    const keys = new Set([
      ...Object.keys(this.currentAssets.embeddedSamples), ...this.uploadedAssetRefs.keys(), ...Object.keys(samples),
    ]);
    for (const key of keys) {
      if (!isSafeLiveRecordKey(key)) continue;
      const next = samples[key];
      const uploaded = this.uploadedAssetRefs.get(key);
      if (this.currentAssets.embeddedSamples[key]?.sha256 === next?.sha256 &&
          (!uploaded || uploaded.sha256 === next?.sha256)) continue;
      const prev = uploaded ?? this.currentAssets.embeddedSamples[key];
      this.bindEmbeddedSample(key, next);
      const mirrorSha = confirmed.assets.mirrorHashes?.[`sample:${key}`];
      if (!next && !mirrorSha) this.callbacks.onRejectedEmbeddedSample?.(prev?.filename ?? key, prev?.sha256);
      else if (!next && mirrorSha) void this.restoreMirrorSample(confirmed.mapId, key, mirrorSha);
      else if (next && this.ui.code) void this.downloadSingleSample(this.ui.code, next);
    }
  }

  private cancelHostRejoin(): void {
    if (!this.hostRejoin) return;
    this.hostRejoin.controller.abort();
    this.hostRejoin = null;
    this.currentMapId = null;
    this.inFlightDownloads.clear();
  }

  private async recoverHost(code: string, map: LiveMapSnapshot | null): Promise<void> {
    this.cancelHostRejoin();
    const restore = this.callbacks.onHostRejoin;
    if (!restore || !map || !map.mapId || !Number.isSafeInteger(map.rev) || map.rev < 1 ||
        !isValidSnapshotBeatmap(map.beatmap)) {
      this.disconnectHostPreservingLocal(!restore ? '当前编辑器无法接管房主工程，已退出直播间' : '房间没有可恢复的权威谱面，已退出直播间');
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const queued: LiveServerToClientMessage[] = [];
    this.hostRejoin = { controller, queued };
    this.currentMapId = map.mapId;
    const finishFallback = this.deferHostFallback(map.mapId);
    const versions = new Map(this.sampleVersions);
    const isCurrent = () => !signal.aborted && this.ui.phase === 'joining' &&
      this.isHost && this.ui.code === code && this.currentMapId === map.mapId;
    try {
      const snapshot = structuredClone(map);
      normalizeLiveTimingPointsInPlace(snapshot.beatmap.timingPoints);
      assignTimingPointIds(snapshot.beatmap.timingPoints);
      snapshot.difficultySet = sanitizeLiveDifficultySet(map.difficultySet);
      snapshot.assets = sanitizeLiveAssetManifestClient(map.assets);
      const assets = await prepareHostRejoinAssets(snapshot, signal, ref =>
        this.fetchAssetBlobFromR2(code, ref.sha256, { signal, current: isCurrent }));
      if (!isCurrent()) return;
      const tasks = await hashCandidatesBounded(this.collectAssetCandidates(assets), signal);
      if (!isCurrent()) return;
      const accepted = await restore(structuredClone(snapshot), { code, assets, signal, isCurrent });
      if (!isCurrent()) return;
      if (accepted !== true) throw new Error('未能确认房主工程归属');
      this.hostMapSnapshot = snapshot;
      this.hostProjectSetId = snapshot.setId ?? null;
      this.currentAssets = structuredClone(snapshot.assets);
      this.clearIncompleteHostSamples();
      this.cacheHostAssets(snapshot.mapId, tasks, versions);
      const { mirrorSetId } = snapshot.assets;
      const mirrorHashes = { ...snapshot.assets.mirrorHashes };
      for (const task of tasks) {
        const key = task.filename.toLowerCase();
        const ref = this.taskRef(snapshot.assets, task);
        if (ref?.sha256 === task.sha256) {
          this.uploadedToR2Shas.add(task.sha256);
          this.rememberHostUpload(task, versions);
        }
        if (task.role === 'sample') {
          this.markEmbeddedSampleApplied(key, task.sha256);
          if (ref) this.uploadedAssetRefs.set(key, ref);
          if (assets.mirrorSampleNames?.has(key)) {
            this.mirrorSampleFilenames.set(key, task.filename);
            mirrorHashes['sample:' + key] = task.sha256;
          }
        } else if (!ref && mirrorSetId && (task.role === 'audio' || task.role === 'background')) {
          mirrorHashes[task.role] = task.sha256;
        }
      }
      if (mirrorSetId) {
        this.hostPublishedMirror = { mapId: snapshot.mapId, mirrorSetId, mirrorHashes, versions };
        this.currentAssets.mirrorHashes = { ...mirrorHashes };
      }
      this.hostRejoin = null;
      this.awaitingAuthoritativeMap = false;
      const id = snapshot.difficultySet?.currentId ?? null;
      this.emitUi({ hostDifficultyId: id, viewingDifficultyId: id, mirrorSetId: snapshot.assets.mirrorSetId ?? null });
      // These edits follow the snapshot revision. Apply them before exposing a writable editor.
      this.joiningByCode = false;
      for (const msg of queued) {
        this.handleServerMessage(msg);
        if (this.ui.phase !== 'joining') return;
      }
      this.emitUi({ phase: 'connected' });
      this.callbacks.onReadOnlyChange(!this.canEdit);
      this.updateLocalPresence({}, true);
    } catch (err) {
      if (isCurrent()) this.disconnectHostPreservingLocal(
        '恢复房主工程失败，已退出直播间：' + (err instanceof Error ? err.message : '请重试'));
    } finally {
      // Replay queued edits first so superseded samples cannot be uploaded.
      finishFallback(!signal.aborted && this.ui.phase === 'connected');
    }
  }

  private handleServerMessage(msg: LiveServerToClientMessage): void {
    if (this.joiningByCode && (msg.type === 'op' || msg.type === 'assets-updated' || msg.type === 'map-snapshot')) {
      if (!this.hostRejoin) return;
      if (msg.type === 'map-snapshot' || msg.mapId !== this.currentMapId || this.hostRejoin.queued.length >= 256) {
        this.disconnectHostPreservingLocal('恢复期间房间谱面已变化，请重新加入');
      } else {
        this.hostRejoin.queued.push(msg);
      }
      return;
    }
    switch (msg.type) {
      case 'welcome': {
        if (this.joiningByCode && this.isHost && (!msg.self.isHost || msg.self.osuId !== this.ui.self?.osuId)) {
          this.disconnectHostPreservingLocal('房主身份已变化，已退出直播间');
          return;
        }
        const recoverHost = this.joiningByCode && msg.self.isHost;
        if (!recoverHost) this.joiningByCode = false;
        this.reconnectAttempts = 0;
        this.serverSupportsSnapshotAck = msg.snapshotAck === true;
        this.editToken = msg.editToken;
        if (msg.iceServers) this.iceServers = msg.iceServers;
        const followId = msg.self.isHost || this.isViewingOtherDifficulty ? null : msg.room.hostClientId;
        this.cursorsMap.clear();
        for (const p of msg.participants) {
          if (p.clientId === msg.self.clientId) continue;
          this.cursorsMap.set(p.clientId, {
            clientId: p.clientId,
            username: p.username,
            color: p.color,
            area: null,
            x: 256,
            y: 192,
            renderX: 256,
            renderY: 192,
            timeMs: p.timeMs,
            isPlaying: p.isPlaying,
            rate: p.rate,
            followClientId: p.followClientId,
            difficultyId: p.difficultyId ?? null,
            updatedAt: performance.now(),
          });
        }
        this.bumpOverlay();
        const sameChatRoom = this.chatRoomCode !== null && this.chatRoomCode === msg.code;
        this.chatRoomCode = msg.code;
        if (msg.chatHistory !== undefined || !sameChatRoom) {
          this.setChatMessages(mergeChatHistory(this.chatMessages, msg.chatHistory, sameChatRoom));
        }
        this.emitUi({
          phase: recoverHost ? 'joining' : 'connected',
          code: msg.code,
          self: msg.self,
          room: msg.room,
          participants: msg.participants,
          followClientId: followId,
          error: null,
        });
        this.initRtcMesh(msg.self, msg.participants);
        if (recoverHost) {
          void this.recoverHost(msg.code, msg.map);
          return;
        }

        const entry = msg.self.isHost ? this.unconfirmedHostSnapshot : null;
        if (entry) {
          if (msg.map?.mapId === entry.snapshot.mapId) {
            this.confirmUnconfirmedHostSnapshot(msg.map.rev);
          } else {
            this.clearUnconfirmedHostSnapshot();
            this.pendingHostSnapshot = {
              snapshot: entry.snapshot, assets: entry.assets, queuedOps: entry.queuedOps,
              snapshotSampleVersions: entry.snapshotSampleVersions,
            };
          }
        }
        // During collection a reconnect may still carry the previous map.
        if (msg.self.isHost && (this.pendingHostSnapshot || this.hostMapSwitchPending)) {
          this.flushHostSnapshot(msg.code);
        } else if (msg.self.isHost && this.currentMapId) {
          // Never hydrate the host as a viewer: that would detach the local project and media.
          // Ops flushed by this welcome were never in flight before the reconnect.
          // Project them over any collaborator changes since the initial revision.
          const previousRev = entry ? 1 : this.hostMapSnapshot?.rev ?? 0;
          const uncertain = !entry && this.pendingLocalOps.size > 0;
          const needsReconcile = this.awaitingAuthoritativeMap || uncertain || (msg.map?.rev ?? 0) > previousRev;
          if (!msg.map || msg.map.mapId !== this.currentMapId || msg.map.rev < previousRev ||
              (needsReconcile && !this.callbacks.onReconciledBeatmap)) {
            this.disconnectHostPreservingLocal('直播间谱面或版本已变化，已断开协作并保留本地工程');
            return;
          }
          const serverAssets = sanitizeLiveAssetManifestClient(msg.map.assets);
          if (needsReconcile) {
            const recovered = structuredClone(msg.map);
            if (!this.normalizeIncomingBeatmap(recovered.beatmap)) {
              this.disconnectHostPreservingLocal('直播谱面快照格式损坏，已断开协作并保留本地工程');
              return;
            }
            // Welcome does not carry acknowledged op IDs. Replaying in-flight edits could duplicate them.
            const superseded = uncertain ? this.rejectMissingPendingSamples(msg.map.mapId, serverAssets) : new Set<string>();
            if (uncertain) this.pendingLocalOps.clear();
            // A missing echo is retryable. A changed server binding supersedes the snapshot upload.
            const prevConfirmedSamples = this.hostMapSnapshot?.assets.embeddedSamples ?? {};
            // A confirmed sample can still be hashing, with no task or local binding yet.
            for (const key of Object.keys(prevConfirmedSamples)) {
              if (!serverAssets.embeddedSamples[key]) superseded.add(key);
            }
            for (const [taskKey, entry] of this.hostUploadedTasks) {
              if (entry.task.role !== 'sample') continue;
              const key = entry.task.filename.toLowerCase();
              const serverSha = serverAssets.embeddedSamples[key]?.sha256;
              const prevSha = prevConfirmedSamples[key]?.sha256;
              if (serverSha !== prevSha && serverSha !== entry.task.sha256) {
                this.hostUploadedTasks.delete(taskKey);
                superseded.add(key);
              }
            }
            for (const key of superseded) this.invalidateEmbeddedSample(key);
            this.hostMapSnapshot = recovered;
            this.hostMapSnapshot.assets = serverAssets;
            const previousSamples = this.currentAssets.embeddedSamples;
            this.currentAssets = structuredClone(this.hostMapSnapshot.assets);
            this.currentAssets.embeddedSamples = previousSamples;
            this.mergeCurrentHostUploadsIntoManifest(this.currentAssets);
            this.renderReconciledBeatmap(this.hostMapSnapshot);
            if (uncertain) this.callbacks.onToast?.('warning', '断线前有未确认的编辑，已同步服务器版本，请核对改动');
          }
          // Asset announcements are echoed separately and do not advance the map revision.
          if (this.unpublishedAssetsMapId === this.currentMapId || this.hasUnreflectedHostUploads(serverAssets)) {
            this.publishHostUploads(this.currentMapId);
          } else {
            this.unpublishedAssetsMapId = null;
          }
        } else if (msg.map) {
          if (this.pendingLocalOps.size) this.callbacks.onToast?.('warning', '断线前有未确认的编辑，已同步服务器版本，请核对改动');
          const preserveUnsent =
            this.disconnectedUnsentOps.length > 0 &&
            this.canEdit &&
            msg.map.mapId === this.currentMapId;
          this.applyIncomingMapSnapshot(msg.code, msg.map, {
            preserveDisconnectedUnsentOps: preserveUnsent,
          });
        }
        this.awaitingAuthoritativeMap = false;
        this.callbacks.onReadOnlyChange(!this.canEdit);
        if (this.disconnectedUnsentOps.length > 0) {
          const unsent = this.disconnectedUnsentOps;
          this.disconnectedUnsentOps = [];
          const activeMapId = this.currentMapId;
          if (activeMapId && this.canEdit && msg.map?.mapId === activeMapId) {
            for (const item of unsent) {
              if (item.mapId !== activeMapId) continue;
              const liveOp = filterUnsupersededOp(item.op, item.itemSeq, this.opSupersession);
              if (!liveOp) continue;
              const sendOp = this.rebindTimingOpSlots(activeMapId, liveOp, { isRetry: true });
              this.emitLocalOpNow(activeMapId, sendOp, 0, item.itemSeq);
            }
          } else if (activeMapId && this.hostMapSnapshot?.mapId === activeMapId && this.callbacks.onReconciledBeatmap) {
            this.renderReconciledBeatmap(this.hostMapSnapshot);
          }
        }
        this.updateLocalPresence({}, true);
        break;
      }

      case 'participant-joined': {
        const nextList = [...this.ui.participants.filter((p) => p.clientId !== msg.participant.clientId), msg.participant];
        this.emitUi({ participants: nextList });
        if (msg.participant.clientId !== this.ui.self?.clientId) {
          this.cursorsMap.set(msg.participant.clientId, {
            clientId: msg.participant.clientId,
            username: msg.participant.username,
            color: msg.participant.color,
            area: null,
            x: 256,
            y: 192,
            renderX: 256,
            renderY: 192,
            timeMs: msg.participant.timeMs,
            isPlaying: msg.participant.isPlaying,
            rate: msg.participant.rate,
            followClientId: msg.participant.followClientId,
            difficultyId: msg.participant.difficultyId ?? null,
            updatedAt: performance.now(),
          });
          this.bumpOverlay();
          if (this.isHost) {
            this.rtc?.connectToViewer(msg.participant.clientId);
            // 立即把主播当前位置发给新观众。
            this.updateLocalPresence({}, true);
          }
        }
        break;
      }

      case 'participant-left': {
        const nextList = this.ui.participants.filter((p) => p.clientId !== msg.clientId);
        this.cursorsMap.delete(msg.clientId);
        this.selectionsMap.delete(msg.clientId);
        this.previewsMap.delete(msg.clientId);
        this.lastWsRelayPresenceByPeer.delete(msg.clientId);
        this.lastRtcEphemeralByPeer.delete(msg.clientId);
        for (const [signature, brush] of this.recentBrushDeliveries) {
          if (brush.from === msg.clientId) this.recentBrushDeliveries.delete(signature);
        }
        this.rtc?.disconnectPeer(msg.clientId);
        this.bumpOverlay();
        this.emitUi({
          participants: nextList,
          followClientId: this.ui.followClientId === msg.clientId ? null : this.ui.followClientId,
        });
        break;
      }

      case 'participant-updated': {
        if (this.hostRejoin && msg.participant.clientId === this.ui.self?.clientId &&
            (!msg.participant.isHost || msg.participant.osuId !== this.ui.self.osuId || !msg.participant.canEdit)) {
          this.disconnectHostPreservingLocal('房主身份已变化，已退出直播间');
          return;
        }
        const nextList = this.ui.participants.map((p) =>
          p.clientId === msg.participant.clientId ? msg.participant : p,
        );
        const existingCursor = this.cursorsMap.get(msg.participant.clientId);
        if (existingCursor) {
          existingCursor.username = msg.participant.username;
          existingCursor.color = msg.participant.color;
          this.bumpOverlay();
        }
        const isSelf = msg.participant.clientId === this.ui.self?.clientId;
        this.emitUi({
          participants: nextList,
          ...(isSelf ? { self: msg.participant } : {}),
        });
        if (isSelf) {
          this.callbacks.onReadOnlyChange(!this.canEdit);
          this.callbacks.onToast?.(
            'info',
            msg.participant.canEdit
              ? this.isViewingOtherDifficulty
                ? '主播已授予你协同编辑权限（切回主播当前难度后生效）'
                : '主播已授予你协同编辑权限'
              : '你的编辑权限已恢复为只读观看',
          );
        }
        break;
      }

      case 'room-settings': {
        const prevDraw = this.ui.room?.allowViewerDraw ?? true;
        const prevChat = this.ui.room?.allowViewerChat ?? true;
        const nextChat = msg.room.allowViewerChat ?? true;
        const nextPen = !this.isHost && !msg.room.allowViewerDraw ? false : this.ui.penActive;
        const nextFollow =
          !this.isHost && msg.room.hostClientId && this.ui.followClientId === this.ui.room?.hostClientId
            ? msg.room.hostClientId
            : this.ui.followClientId;
        this.emitUi({ room: msg.room, penActive: nextPen, followClientId: nextFollow });
        if (!this.isHost && prevDraw !== msg.room.allowViewerDraw) {
          this.callbacks.onToast?.('info', msg.room.allowViewerDraw ? '主播已开放观众画笔' : '主播已关闭观众画笔');
        }
        if (!this.isHost && prevChat !== nextChat) {
          this.callbacks.onToast?.('info', nextChat ? '主播已开放观众发言' : '主播已暂停观众发言');
        }
        break;
      }

      case 'edit-token': {
        this.editToken = msg.editToken;
        break;
      }

      case 'map-snapshot-ack': {
        if (this.isHost && this.unconfirmedHostSnapshot?.snapshot.mapId === msg.mapId) {
          this.confirmUnconfirmedHostSnapshot(msg.rev);
        }
        break;
      }

      case 'map-snapshot': {
        if (!this.ui.code || (this.isHost && (this.hostMapSwitchPending || this.pendingHostSnapshot))) return;
        this.applyIncomingMapSnapshot(this.ui.code, msg.snapshot);
        break;
      }

      case 'assets-updated': {
        if (!this.ui.code || msg.mapId !== this.currentMapId) return;
        const prevMirrorSetId = this.activeMirrorSetId;
        const previousSamples = this.currentAssets.embeddedSamples;
        const previousHashes = this.currentAssets.mirrorHashes;
        const hashesChanged = JSON.stringify(msg.assets.mirrorHashes) !== JSON.stringify(previousHashes);
        this.currentAssets = structuredClone(msg.assets);
        if (!hashesChanged && previousHashes) this.currentAssets.mirrorHashes = previousHashes;
        if (this.isHost) {
          // An older echo can itself contain a sample replaced or deleted since the snapshot.
          for (const key of this.sampleVersions.keys()) {
            const ref = previousSamples[key];
            if (ref) this.currentAssets.embeddedSamples[key] = ref;
            else delete this.currentAssets.embeddedSamples[key];
            if (this.currentAssets.mirrorHashes) delete this.currentAssets.mirrorHashes[`sample:${key}`];
          }
          // A fill-only echo can be the first notice that the server kept another editor's binding.
          for (const [key, ref] of Object.entries(msg.assets.embeddedSamples)) {
            if (this.sampleVersions.has(key)) continue;
            const hostSha = this.hostUploadedTasks.get('sample:' + key)?.task.sha256 ??
              this.hostPublishedMirror?.mirrorHashes['sample:' + key];
            if (!hostSha || hostSha === ref.sha256) continue;
            this.bindEmbeddedSample(key, ref);
            void this.downloadSingleSample(this.ui.code, ref);
          }
          this.mergeCurrentHostUploadsIntoManifest(this.currentAssets);
          if (!this.hasUnreflectedHostUploads(msg.assets)) this.unpublishedAssetsMapId = null;
        }
        if (this.hostMapSnapshot && this.hostMapSnapshot.mapId === msg.mapId) {
          this.hostMapSnapshot.assets = structuredClone(msg.assets);
        }
        for (const op of this.allPendingLocalOpsForMap(msg.mapId)) {
          applyLiveOpAssetsToManifest(this.currentAssets, op);
        }
        this.syncViewerBindings();
        const nextAvail = this.computeAvailableDifficultyIds();
        const incomingMirrorSetId = positiveSetId(msg.assets.mirrorSetId);
        const uiPatch: Partial<LiveUiSnapshot> = {};
        if (!sameStringList(this.ui.availableDifficultyIds, nextAvail)) {
          uiPatch.availableDifficultyIds = nextAvail;
        }
        if (incomingMirrorSetId && this.ui.mirrorSetId !== incomingMirrorSetId) {
          uiPatch.mirrorSetId = incomingMirrorSetId;
        }
        if (Object.keys(uiPatch).length > 0) this.emitUi(uiPatch);
        if (!this.isHost) {
          if (
            incomingMirrorSetId &&
            (incomingMirrorSetId !== prevMirrorSetId || hashesChanged) &&
            !this.failedMirrorSetIds.has(incomingMirrorSetId) &&
            this.hostMapSnapshot?.mapId === msg.mapId
          ) {
            void this.trackViewerAssets(this.loadMirrorAssetsForSnapshot(this.ui.code, this.hostMapSnapshot, incomingMirrorSetId));
          }
          void this.syncRemoteAssets(this.ui.code, msg.mapId);
        }
        break;
      }

      case 'op': {
        // Legacy Workers can already relay edits while the confirmation timer is running.
        const entry = this.unconfirmedHostSnapshot;
        if (entry && msg.mapId === entry.snapshot.mapId) {
          if (entry.remoteOps.length >= 256) {
            this.disconnectHostPreservingLocal('等待谱面确认时操作过多，已断开协作并保留本地工程');
          } else {
            entry.remoteOps.push(msg);
          }
          return;
        }
        if (msg.mapId !== this.currentMapId) return;
        if (!isValidLiveOp(msg.op)) {
          this.callbacks.onToast?.('warning', '收到不支持的协同操作，正在重新同步谱面');
          this.requestAuthoritativeMap();
          return;
        }
        const confirmed = this.hostMapSnapshot;
        // Removing or moving a row shifts slots in the source group as well.
        const timingBefore = confirmed && liveTimingPatchSize(msg.op)
          ? new Map(confirmed.beatmap.timingPoints.map(row => [row.id!, row])) : undefined;
        if (confirmed?.mapId === msg.mapId) {
          if (msg.rev <= confirmed.rev) return;
          if (msg.rev !== confirmed.rev + 1) {
            this.requestAuthoritativeMap();
            return;
          }
          applyLiveOpToData(confirmed.beatmap, confirmed.assets, msg.op);
          confirmed.rev = msg.rev;
        }
        const ownEcho = msg.actorId === this.ui.self?.clientId && this.pendingLocalOps.delete(msg.opId);
        // Disjoint writes commute. Preserve undo history unless we need to replay server order.
        const incoming = !ownEcho && (timingBefore || this.reconciling || this.hasPendingLocalOps())
          ? liveOpConflictKeys(msg.op, undefined, timingBefore) : undefined;
        const hasConflict = incoming !== undefined && !this.reconciling && this.allPendingLocalOpsForMap(msg.mapId).some(op =>
          conflictKeysIntersect(liveOpConflictKeys(op, undefined, timingBefore), incoming));
        const reconcile = this.reconciling || hasConflict;
        if (reconcile && confirmed?.mapId === msg.mapId && this.callbacks.onReconciledBeatmap) {
          this.renderReconciledBeatmap(confirmed, incoming ?? new Set());
          // Only the active difficulty was projected. Other difficulties still share sample downloads.
          if (!this.isViewingOtherDifficulty) return;
        } else if (ownEcho && !reconcile) {
          if (!this.hasPendingLocalOps()) {
            clearLocalOpSupersessionState(this.opSupersession);
          }
          return;
        } else if (!this.isViewingOtherDifficulty) {
          if (this.opSupersession.localTimingPoints && liveTimingPatchSize(msg.op) > 0) {
            this.opSupersession.localTimingPoints = applyTimingOpToList(
              this.opSupersession.localTimingPoints,
              msg.op,
            );
          }
          // An acknowledged deletion can still leave an absolute slot in undo history.
          const slots = timingBefore && incoming && new Set([...incoming].filter(key => key.startsWith('timing-slot:')));
          if (slots?.size) this.callbacks.onRemoteOp(msg.op, msg.actorId, msg.rev, slots);
          else this.callbacks.onRemoteOp(msg.op, msg.actorId, msg.rev);
          this.reconciling = reconcile && this.hasPendingLocalOps();
        }
        const opAssets: LiveAssetRef[] = [];
        collectOpEmbeddedAssets(msg.op, opAssets);
        if (opAssets.length > 0 && this.ui.code) {
          for (const asset of opAssets) {
            const key = asset.filename.toLowerCase();
            if (!isSafeLiveRecordKey(key)) continue;
            this.bindEmbeddedSample(key, asset);
            void this.downloadSingleSample(this.ui.code, asset);
          }
        }
        break;
      }

      case 'chat': {
        if (!isValidLiveChatMessage(msg.message)) break;
        this.setChatMessages(reconcileIncomingChatMessage(this.chatMessages, msg.message));
        break;
      }

      case 'rtc-signal': {
        const hostId = this.ui.room?.hostClientId;
        if (!this.isHost && (!hostId || msg.from !== hostId)) break;
        if (msg.signal.kind === 'asset-fallback') {
          this.handleHostAssetFallback(msg.signal.mapId, msg.signal.missingSamples, msg.signal.missingHashes);
          break;
        }
        this.rtc?.handleSignal(msg.from, msg.signal);
        break;
      }

      case 'ephemeral': {
        const payload = msg.payload;
        if (payload.from === this.ui.self?.clientId) return;
        const connected = !this.isHost && this.isRtcConnectedToHost();
        const now = performance.now();
        if (payload.kind === 'brush') {
          const signature = brushSignature(payload);
          const prev = this.recentBrushDeliveries.get(signature);
          if ((connected && payload.from === this.ui.room?.hostClientId) ||
              (!this.isHost && prev?.channel === 'rtc' && now - prev.at < RTC_BRUSH_WINDOW_MS)) return;
          this.recordBrushDelivery(signature, payload.from, 'ws', now);
        } else if (connected) {
          const lastRtc = this.lastRtcEphemeralByPeer.get(payload.from);
          if (payload.from === this.ui.room?.hostClientId ||
              (lastRtc !== undefined && now - lastRtc < RTC_EPHEMERAL_WINDOW_MS)) {
            if (payload.kind !== 'presence') return;
            // 保留播放或倍速切换的 WS 兜底。
            const existing = this.cursorsMap.get(payload.from);
            if (existing && existing.isPlaying === payload.isPlaying && existing.rate === payload.rate) return;
          }
        }
        this.applyEphemeral(payload);
        break;
      }

      case 'room-closed': {
        this.handleRoomClosed(msg.reason);
        break;
      }

      case 'error': {
        const entry = this.isHost ? this.unconfirmedHostSnapshot : null;
        const rejectedMap = msg.snapshotMapId && this.isHost &&
          (msg.snapshotMapId === entry?.snapshot.mapId || msg.snapshotMapId === this.currentMapId);
        if (rejectedMap || (entry && !msg.opId && !msg.clientMsgId && !msg.snapshotMapId)) {
          this.disconnectHostPreservingLocal(msg.message);
          return;
        }
        const rejected = msg.opId && this.pendingLocalOps.get(msg.opId);
        if (msg.opId && rejected && this.pendingLocalOps.delete(msg.opId)) {
          if (msg.rateLimited) {
            this.handleRateLimitedOpError(rejected, msg.message);
            break;
          }
          const conflictKeys = liveOpConflictKeys(rejected.op);
          const recovery = msg.authoritativeMap;
          if (recovery && !this.normalizeIncomingBeatmap(recovery.beatmap)) {
            const confirmed = this.hostMapSnapshot;
            if (confirmed?.mapId === this.currentMapId) this.renderReconciledBeatmap(confirmed, conflictKeys);
            return;
          }
          if (this.isHost && recovery && recovery.mapId !== this.currentMapId) {
            this.disconnectHostPreservingLocal(msg.message);
            return;
          }
          const confirmed = this.hostMapSnapshot;
          if (recovery && recovery.mapId === this.currentMapId && this.callbacks.onReconciledBeatmap) {
            // Never regress to a delayed error's older revision.
            this.hostMapSnapshot = confirmed?.mapId === recovery.mapId && confirmed.rev > recovery.rev
              ? confirmed : recovery;
            this.renderReconciledBeatmap(this.hostMapSnapshot, conflictKeys);
          } else {
            if (confirmed?.mapId === this.currentMapId) this.renderReconciledBeatmap(confirmed, conflictKeys);
            this.requestAuthoritativeMap();
          }
        } else if (!msg.opId && !msg.clientMsgId && !msg.snapshotMapId && !msg.rateLimited && this.pendingLocalOps.size) {
          // Cannot attribute a frame-level rejection to a particular optimistic edit.
          this.requestAuthoritativeMap();
        }
        if (msg.clientMsgId) {
          this.setChatMessages(removePendingChatMessage(this.chatMessages, msg.clientMsgId));
        }
        this.callbacks.onToast?.('error', msg.message);
        break;
      }

      case 'pong': {
        if (typeof msg.t !== 'number') break;
        const sentAt = this.pendingPings.get(msg.t);
        if (sentAt === undefined) break;
        for (const t of this.pendingPings.keys()) {
          if (t > msg.t) break;
          this.pendingPings.delete(t);
        }
        const latencyMs = normalizeLiveLatencyMs(performance.now() - sentAt);
        if (latencyMs !== null && latencyMs !== this.ui.latencyMs) this.emitUi({ latencyMs });
        break;
      }
    }
  }

  private handleRoomClosed(reason: string): void {
    if (!this.isActive) return;
    this.sessionEpoch++;
    this.teardownConnections(false);
    const cachedIds = new Set<string>(this.mirrorDifficultyEntries.keys());
    for (const [id, ref] of Object.entries(this.currentAssets.difficulties ?? {})) {
      if (this.cachedDifficulties.has(ref.sha256) || this.downloadedBlobs.has(ref.sha256)) {
        cachedIds.add(id);
      }
    }
    const cachedDiffIds = [...cachedIds].sort();
    const isReplaced = reason === 'replaced';
    const reconnectFailed = reason === 'reconnect-failed';
    this.emitUi({
      phase: 'closed',
      closedReason: reason,
      error: isReplaced ? '已在其他页面或设备连接此直播间' : reconnectFailed ? '直播连接已断开' : null,
      availableDifficultyIds: cachedDiffIds,
      uploadProgress: null,
      penActive: false,
      followClientId: null,
      rtcOpenCount: 0,
    });
    this.callbacks.onRoomClosed?.(reason);
    this.callbacks.onReadOnlyChange(false);
    if (reconnectFailed) {
      this.callbacks.onToast?.('warning', '多次重连失败，直播连接已断开');
      return;
    }
    const text = isReplaced
      ? '已在其他页面或设备连接此直播间，当前页面已断开'
      : reason === 'host-timeout'
        ? '主播掉线超时，直播已结束'
        : '主播已结束直播';
    this.callbacks.onToast?.(isReplaced ? 'warning' : 'info', text);
  }

  private applyEphemeral(payload: LiveEphemeralMessage): void {
    const participant = this.ui.participants.find((p) => p.clientId === payload.from);
    if (!participant) return;
    const now = performance.now();

    if (payload.kind === 'presence') {
      const existing = this.cursorsMap.get(payload.from);
      if (existing) {
        const areaChanged = existing.area !== payload.area;
        existing.username = participant.username;
        existing.color = participant.color;
        existing.timeMs = payload.timeMs;
        existing.isPlaying = payload.isPlaying;
        existing.rate = payload.rate;
        existing.followClientId = payload.followClientId;
        if (payload.difficultyId !== undefined) existing.difficultyId = payload.difficultyId;
        existing.area = payload.area;
        if (payload.cursor) {
          existing.x = payload.cursor.x;
          existing.y = payload.cursor.y;
          if (areaChanged) {
            existing.renderX = payload.cursor.x;
            existing.renderY = payload.cursor.y;
          }
        }
        existing.updatedAt = now;
      } else {
        const cx = payload.cursor?.x ?? 256;
        const cy = payload.cursor?.y ?? 192;
        this.cursorsMap.set(payload.from, {
          clientId: payload.from,
          username: participant.username,
          color: participant.color,
          area: payload.area,
          x: cx,
          y: cy,
          renderX: cx,
          renderY: cy,
          timeMs: payload.timeMs,
          isPlaying: payload.isPlaying,
          rate: payload.rate,
          followClientId: payload.followClientId,
          difficultyId: payload.difficultyId ?? null,
          updatedAt: now,
        });
      }

      // 更新选区高亮
      if (payload.selectedIds.length > 0) {
        this.selectionsMap.set(payload.from, {
          clientId: payload.from,
          username: participant.username,
          color: participant.color,
          ids: new Set(payload.selectedIds),
        });
      } else {
        this.selectionsMap.delete(payload.from);
      }

      // 若正在跟随此人，同步播放头 / 播放状态 / 倍速。
      if (this.ui.followClientId === payload.from) {
        const audioOk = this.callbacks.onFollowPlaybackSync(payload.timeMs, payload.isPlaying, payload.rate);
        if (!audioOk && !this.ui.audioUnlockNeeded) {
          this.emitUi({ audioUnlockNeeded: true });
        }
      }
      this.bumpOverlay();
      return;
    }

    if (payload.kind === 'preview') {
      if (!payload.objects || payload.objects.length === 0) {
        this.previewsMap.delete(payload.from);
      } else {
        this.previewsMap.set(payload.from, {
          clientId: payload.from,
          username: participant.username,
          color: participant.color,
          mapId: payload.mapId,
          objects: payload.objects,
          updatedAt: now,
        });
      }
      this.bumpOverlay();
      return;
    }

    if (payload.kind === 'brush') {
      if (typeof payload.strokeId !== 'string' || !Array.isArray(payload.points)) return;
      const key = brushStrokeKey(payload.from, payload.strokeId);
      let stroke = this.strokesMap.get(key);
      if (!stroke) {
        if (this.strokesMap.size >= 120) {
          const oldest = this.strokesMap.keys().next().value;
          if (oldest) this.strokesMap.delete(oldest);
        }
        stroke = {
          strokeId: payload.strokeId,
          from: payload.from,
          color: participant.color,
          timeMs: Number.isFinite(payload.timeMs) ? payload.timeMs : 0,
          points: [],
          finishedAt: null,
          updatedAt: now,
        };
        this.strokesMap.set(key, stroke);
      }
      for (const pt of payload.points) {
        if (
          stroke.points.length < 600 &&
          Array.isArray(pt) &&
          pt.length === 2 &&
          typeof pt[0] === 'number' &&
          typeof pt[1] === 'number' &&
          Number.isFinite(pt[0]) &&
          Number.isFinite(pt[1])
        ) {
          stroke.points.push([pt[0], pt[1]]);
        }
      }
      stroke.updatedAt = now;
      if (payload.phase === 'end') stroke.finishedAt = now;
      this.bumpOverlay();
    }
  }

  /** 每帧由 Canvas 调用（多画布同帧幂等）：按真实 dt 做帧率无关的指数平滑插值，清理淡出笔迹与过期预览。 */
  private tickOverlay(now: number): boolean {
    const dt = this.lastOverlayTickAt > 0 ? now - this.lastOverlayTickAt : 16;
    if (this.lastOverlayTickAt > 0 && dt < 4) return this.lastOverlayAnimating;
    this.lastOverlayTickAt = now;
    const smooth = 1 - Math.exp(-Math.min(100, Math.max(4, dt)) / 38);
    let animating = false;
    for (const c of this.cursorsMap.values()) {
      if (c.isPlaying) animating = true;
      if (c.area !== null) {
        const dx = c.x - c.renderX;
        const dy = c.y - c.renderY;
        if (Math.abs(dx) > 0.25 || Math.abs(dy) > 0.25) {
          c.renderX += dx * smooth;
          c.renderY += dy * smooth;
          animating = true;
        } else {
          c.renderX = c.x;
          c.renderY = c.y;
        }
      }
    }
    for (const [id, prev] of this.previewsMap.entries()) {
      if (now - prev.updatedAt > 4000) {
        this.previewsMap.delete(id);
        this.bumpOverlay();
      } else {
        animating = true;
      }
    }
    for (const [id, stroke] of this.strokesMap.entries()) {
      const alpha = brushStrokeAlpha(stroke, now);
      if (alpha <= 0) {
        this.strokesMap.delete(id);
        this.bumpOverlay();
      } else if (stroke.finishedAt !== null) {
        const age = now - stroke.finishedAt;
        if (age >= LIVE_BRUSH_HOLD_MS || age < LIVE_BRUSH_HOLD_MS + LIVE_BRUSH_FADE_MS) {
          animating = true;
        }
      } else {
        animating = true;
      }
    }
    this.lastOverlayAnimating = animating;
    return animating;
  }

  private prepareHostSnapshot(
    snapshot: LiveMapSnapshot,
    localAssets: LiveLocalAssetsInput,
  ): { preparedSnapshot: LiveMapSnapshot; verifiedMirrorId: number | null } {
    const preparedSnapshot = structuredClone(snapshot);
    if (Array.isArray(preparedSnapshot.beatmap?.timingPoints)) assignTimingPointIds(preparedSnapshot.beatmap.timingPoints);
    // Leave malformed input for the same rejection path as other snapshot validation errors.
    if (!preparedSnapshot.beatmap?.metadata) return { preparedSnapshot, verifiedMirrorId: null };
    const explicitSetId = positiveSetId(localAssets.mirrorSetId);
    const verifiedMirrorId = localAssets.mirrorVerified && explicitSetId !== null ? explicitSetId : null;
    if (explicitSetId || positiveSetId(snapshot.beatmap.metadata.beatmapSetId)) preparedSnapshot.assets.mirrorHashes = {};
    if (verifiedMirrorId !== null) {
      preparedSnapshot.assets = { ...preparedSnapshot.assets, mirrorSetId: verifiedMirrorId };
      if (!positiveSetId(preparedSnapshot.beatmap.metadata.beatmapSetId)) {
        preparedSnapshot.beatmap.metadata.beatmapSetId = verifiedMirrorId;
      }
    }
    return { preparedSnapshot, verifiedMirrorId };
  }

  private fitsHostSnapshotBytes(
    frame: { type: 'map-snapshot'; snapshot: LiveMapSnapshot }, input: LiveLocalAssetsInput,
  ): boolean {
    const encoder = new TextEncoder();
    const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;
    const frameBytes = bytes(frame);
    if (frameBytes > LIVE_MAX_SNAPSHOT_BYTES) return false;

    // The worker limits the initial frame, then the stored map without its envelope.
    const { snapshot } = frame;
    const envelopeBytes = bytes({ type: frame.type, snapshot: null }) - bytes(null);
    const budget = LIVE_MAX_SNAPSHOT_BYTES - frameBytes + envelopeBytes + bytes(snapshot.assets);
    const candidates = this.collectAssetCandidates(input);
    const mirror = positiveSetId(input.mirrorSetId) ?? positiveSetId(snapshot.beatmap.metadata.beatmapSetId);
    // Only digest length is needed. Never put placeholder hashes on the wire.
    const sha256 = '0'.repeat(64);
    const fits = (mirrorSetId: number | null) => {
      const assets = structuredClone(snapshot.assets);
      if (mirrorSetId) {
        assets.mirrorSetId = mirrorSetId;
        assets.mirrorHashes = {};
      }
      for (const candidate of candidates) {
        if (mirrorSetId && assets.mirrorHashes) {
          const { role, filename } = candidate;
          if (role === 'audio' || role === 'background') assets.mirrorHashes[role] = sha256;
          if (role !== 'sample') continue;
          const key = filename.toLowerCase();
          assets.mirrorHashes['sample:' + key] = sha256;
          if (!input.mirrorSampleNames || input.mirrorSampleNames.has(key)) continue;
        }
        this.registerTaskIntoManifest(assets, { ...candidate, sha256 }, false);
      }
      return bytes(assets) <= budget;
    };
    // A failed probe switches to ordinary uploads after the snapshot is acknowledged.
    return fits(mirror) && (!mirror || input.mirrorVerified === true || fits(null));
  }

  private computeAvailableDifficultyIds(): string[] {
    const ids = new Set<string>(Object.keys(this.currentAssets.difficulties ?? {}));
    for (const id of this.mirrorDifficultyEntries.keys()) ids.add(id);
    return [...ids].sort();
  }

  private cacheMirrorBackgroundRef(filename: string, blob: Blob): LiveAssetRef {
    const setPart = this.activeMirrorSetId ?? 0;
    const key = `mirror-bg:${setPart}:${filename.trim().toLowerCase()}`;
    this.downloadedBlobs.set(key, blob);
    return { filename, sha256: key, size: blob.size, contentType: blob.type || undefined };
  }

  public resolveRemoteBackgroundRefForFilename(
    filename: string | undefined,
    fallbackToHostMain = true,
  ): LiveAssetRef | null {
    const fromR2 = resolveLiveBackgroundRef(filename, this.currentAssets);
    if (fromR2) return fromR2;
    if (filename && this.activeMirrorArchive) {
      const blob = findMirrorBackgroundBlob(this.activeMirrorArchive, filename);
      if (blob) return this.cacheMirrorBackgroundRef(filename, blob);
    }
    if (fallbackToHostMain && filename) {
      return this.currentAssets.background;
    }
    return null;
  }

  private collectAssetCandidates(input: LiveLocalAssetsInput): LiveAssetCandidate[] {
    const candidates: LiveAssetCandidate[] = [];
    if (input.audio) candidates.push({ role: 'audio', ...input.audio });
    if (input.background) candidates.push({ role: 'background', ...input.background });
    for (const s of input.embeddedSamples) {
      if (isSafeLiveRecordKey(s.filename)) candidates.push({ role: 'sample', ...s });
    }
    for (const d of input.difficulties ?? []) {
      candidates.push({ role: 'difficulty', diffId: d.id, filename: d.filename, blob: d.blob });
    }
    for (const bg of input.backgroundFiles ?? []) {
      candidates.push({ role: 'backgroundFile', filename: bg.filename, blob: bg.blob });
    }
    return candidates;
  }

  private registerTaskIntoManifest(manifest: LiveAssetManifest, task: LiveUploadTask, recordSampleRef: boolean): void {
    const ref: LiveAssetRef = {
      filename: task.filename,
      sha256: task.sha256,
      size: task.blob.size,
      contentType: task.blob.type || undefined,
    };
    if (task.role === 'audio') manifest.audio = ref;
    else if (task.role === 'background') manifest.background = ref;
    else if (task.role === 'sample') {
      manifest.embeddedSamples[task.filename.toLowerCase()] = ref;
      if (recordSampleRef) this.uploadedAssetRefs.set(task.filename.toLowerCase(), ref);
    } else if (task.role === 'difficulty' && task.diffId) {
      (manifest.difficulties ??= {})[task.diffId] = ref;
    } else if (task.role === 'backgroundFile') {
      (manifest.backgroundFiles ??= {})[task.filename.toLowerCase()] = ref;
    }
  }

  private *currentHostUploads(): Generator<LiveUploadTask> {
    for (const [key, entry] of this.hostUploadedTasks) {
      if (!this.isSnapshotTaskCurrent(entry.task, entry.versions)) {
        this.hostUploadedTasks.delete(key);
        continue;
      }
      yield entry.task;
    }
  }

  private currentHostMirror() {
    const mirror = this.hostPublishedMirror;
    if (!mirror) return null;
    for (const name of Object.keys(mirror.mirrorHashes)) {
      if (!name.startsWith('sample:')) continue;
      const key = name.slice('sample:'.length);
      if (this.sampleVersions.get(key) !== mirror.versions.get(key)) delete mirror.mirrorHashes[name];
    }
    return mirror;
  }

  private mergeCurrentHostUploadsIntoManifest(manifest: LiveAssetManifest, recordSampleRef = true): void {
    const mirror = this.currentHostMirror();
    if (mirror) {
      manifest.mirrorSetId = mirror.mirrorSetId;
      manifest.mirrorHashes = { ...mirror.mirrorHashes };
    }
    for (const task of this.currentHostUploads()) {
      if (task.role === 'sample' && Object.hasOwn(manifest.embeddedSamples, task.filename.toLowerCase())) continue;
      this.registerTaskIntoManifest(manifest, task, recordSampleRef);
    }
  }

  private buildHostUploadManifest(): LiveAssetManifest {
    // The working manifest also tracks op bindings. Only announce completed snapshot uploads.
    const { audio, background, mirrorSetId } = this.currentAssets;
    const assets: LiveAssetManifest = { audio, background, embeddedSamples: {}, ...(mirrorSetId ? { mirrorSetId } : {}) };
    this.mergeCurrentHostUploadsIntoManifest(assets, false);
    return assets;
  }

  private publishHostUploads(mapId: string): void {
    this.mergeCurrentHostUploadsIntoManifest(this.currentAssets);
    this.unpublishedAssetsMapId = mapId;
    this.sendWs({ type: 'assets-updated', mapId, assets: this.buildHostUploadManifest(), fillMissingSamples: true });
  }

  private hasUnreflectedHostUploads(manifest: LiveAssetManifest): boolean {
    const mirror = this.currentHostMirror();
    let missing = mirror !== null && (manifest.mirrorSetId !== mirror.mirrorSetId ||
      Object.entries(mirror.mirrorHashes).some(([key, hash]) => {
        // A bound sample takes precedence over its mirror hash in a fill-only echo.
        if (key.startsWith('sample:') && Object.hasOwn(manifest.embeddedSamples, key.slice(7))) return false;
        return manifest.mirrorHashes?.[key] !== hash;
      }));
    for (const task of this.currentHostUploads()) {
      const ref = this.taskRef(manifest, task);
      if (ref?.sha256 !== task.sha256) missing = true;
    }
    return missing;
  }

  private taskRef(manifest: LiveAssetManifest, task: LiveUploadTask): LiveAssetRef | null | undefined {
    switch (task.role) {
      case 'audio':
      case 'background': return manifest[task.role];
      case 'sample': return manifest.embeddedSamples[task.filename.toLowerCase()];
      case 'difficulty': return task.diffId ? manifest.difficulties?.[task.diffId] : undefined;
      case 'backgroundFile': return manifest.backgroundFiles?.[task.filename.toLowerCase()];
    }
  }

  private rememberHostUpload(task: LiveUploadTask, versions: ReadonlyMap<string, number>): void {
    const key = task.role === 'difficulty' ? (task.diffId ?? '') : task.filename.toLowerCase();
    this.hostUploadedTasks.set(`${task.role}:${key}`, { task, versions });
  }

  private cacheHostAssets(mapId: string, tasks: LiveUploadTask[], snapshotSampleVersions: ReadonlyMap<string, number>): void {
    for (const task of tasks) {
      this.localAssetBlobs.set(task.sha256, { blob: task.blob, contentType: task.blob.type || 'application/octet-stream' });
    }
    this.hostLocalAssets = { mapId, tasks, snapshotSampleVersions };
  }

  private deferHostFallback(mapId: string) {
    const pending = { mapId, full: false, samples: new Set<string>(), hashes: new Set<string>() };
    this.preparingFallback = pending;
    return (ready: boolean) => {
      if (this.preparingFallback !== pending) return;
      this.preparingFallback = null;
      if (!ready || this.hostLocalAssets?.mapId !== mapId || this.hostFullUploadStartedForMapId === mapId) return;
      if (pending.full) this.handleHostAssetFallback(mapId);
      else if (pending.hashes.size || pending.samples.size) {
        for (const task of this.hostLocalAssets.tasks) {
          if (task.role === 'sample' && pending.samples.has(task.filename.toLowerCase())) pending.hashes.add(task.sha256);
        }
        if (pending.hashes.size) this.handleHostAssetFallback(mapId, undefined, [...pending.hashes]);
      }
    };
  }

  private isSnapshotTaskCurrent(task: LiveAssetCandidate, versions: ReadonlyMap<string, number>): boolean {
    if (task.role !== 'sample') return true;
    const key = task.filename.toLowerCase();
    return this.sampleVersions.get(key) === versions.get(key);
  }

  /**
   * 主播侧资源同步总编排：
   * 1. 并行计算 SHA-256，缓存本地资源并保留镜像兜底上传任务；
   * 2. 若属于已上传 osu! 官网的谱面且镜像可用，直接宣布 mirrorSetId 让所有观众走镜像加载，
   *    主播跳过本地音频/背景/原包样本与多难度上传（仅上传主播本地额外新增的自定义音效）；
   * 3. 否则走「并发 4 + 小文件批量打包 + 服务端同账号免重传」极速同步至 R2。
   */
  private async syncHostAssets(
    code: string,
    mapId: string,
    input: LiveLocalAssetsInput,
    snapshot: LiveMapSnapshot,
    snapshotSampleVersions: ReadonlyMap<string, number> = new Map(this.sampleVersions),
  ): Promise<void> {
    this.uploadAbort?.abort();
    const controller = new AbortController();
    this.uploadAbort = controller;
    const finishFallback = this.deferHostFallback(mapId);

    try {
      const current = (task: LiveAssetCandidate) => this.isSnapshotTaskCurrent(task, snapshotSampleVersions);
      const candidates = this.collectAssetCandidates(input).filter(current);
      const hashed = await hashCandidatesBounded(candidates, controller.signal);
      if (controller.signal.aborted || this.currentMapId !== mapId) return;

      const candidateMirrorSetId =
        positiveSetId(input.mirrorSetId) ?? positiveSetId(snapshot.beatmap.metadata.beatmapSetId);
      let activeMirrorSetId: number | null = null;
      if (candidateMirrorSetId !== null) {
        if (input.mirrorVerified) {
          activeMirrorSetId = candidateMirrorSetId;
        } else {
          const ok = await probeMirrorBeatmapSet(candidateMirrorSetId, controller.signal);
          if (controller.signal.aborted || this.currentMapId !== mapId) return;
          if (ok) activeMirrorSetId = candidateMirrorSetId;
        }
      }

      // Both hashing and the mirror probe can outlive a local or remote sample edit.
      const tasks = hashed.filter(current);
      this.cacheHostAssets(mapId, tasks, snapshotSampleVersions);

      // After probing, count the actual hashed samples with the resolved mirror policy.
      const sampleTasks = tasks.filter(t => t.role === 'sample');
      if (countHostPublishedSampleKeys(snapshot, { ...input, embeddedSamples: sampleTasks }, activeMirrorSetId)
          > LIVE_MAX_EMBEDDED_SAMPLE_KEYS) {
        this.disconnectHostPreservingLocal('内嵌音效数量超过房间上限，已断开协作并保留本地工程');
        return;
      }
      if (activeMirrorSetId !== null) {
        if (this.ui.mirrorSetId !== activeMirrorSetId) {
          this.emitUi({ mirrorSetId: activeMirrorSetId });
        }
        const hashes: Record<string, string> = {};
        for (const task of tasks) {
          if (task.role === 'audio' || task.role === 'background') hashes[task.role] = task.sha256;
          if (task.role === 'sample') {
            const key = task.filename.toLowerCase();
            hashes[`sample:${key}`] = task.sha256;
            this.mirrorSampleFilenames.set(key, task.filename);
          }
        }
        this.hostPublishedMirror = {
          mapId, mirrorSetId: activeMirrorSetId, mirrorHashes: { ...hashes }, versions: snapshotSampleVersions,
        };
        this.publishHostUploads(mapId);

        // 若由镜像链接导入，仅上传主播后续额外添加的非原包自定义音效；否则跳过全部本地上传。
        const extraSampleTasks = input.mirrorSampleNames
          ? sampleTasks.filter(task => !input.mirrorSampleNames!.has(task.filename.toLowerCase()))
          : [];
        if (extraSampleTasks.length === 0) {
          this.emitUi({ uploadProgress: null });
          return;
        }
        await this.uploadTasksToR2(code, mapId, extraSampleTasks, controller.signal, snapshotSampleVersions);
        return;
      }

      // 非官网图 / 镜像不可用：并发上传至 R2，完成后发布资源引用。
      this.hostFullUploadStartedForMapId = mapId;
      await this.uploadTasksToR2(code, mapId, tasks, controller.signal, snapshotSampleVersions);
    } catch (err) {
      if (controller.signal.aborted) return;
      this.emitUi({ uploadProgress: null });
      this.callbacks.onToast?.('warning', err instanceof Error ? err.message : '部分直播音频/采样上传失败');
    } finally {
      finishFallback(!controller.signal.aborted);
    }
  }

  private async uploadTasksToR2(
    code: string,
    mapId: string,
    candidates: readonly LiveUploadTask[],
    signal: AbortSignal,
    snapshotSampleVersions: ReadonlyMap<string, number>,
  ): Promise<void> {
    const current = (task: LiveUploadTask) => this.isSnapshotTaskCurrent(task, snapshotSampleVersions);
    const tasks = candidates.filter(current);
    if (tasks.length === 0) {
      this.emitUi({ uploadProgress: null });
      return;
    }

    const uniqueHashes = [...new Set(tasks.map((t) => t.sha256))];
    const missingSet = new Set<string>();
    for (let i = 0; i < uniqueHashes.length; i += 300) {
      const { missing } = await runWithTransientRetry(
        () =>
          this.blobBaseUrl
            ? checkLiveBlobs(code, uniqueHashes.slice(i, i + 300), this.editToken, signal, this.blobBaseUrl)
            : checkLiveBlobs(code, uniqueHashes.slice(i, i + 300), this.editToken, signal),
        signal,
      );
      if (signal.aborted || this.currentMapId !== mapId) return;
      for (const h of missing) missingSet.add(h);
    }

    // Commit only the completed entries. Other bindings may change between any two awaits.
    const commitTask = (task: LiveUploadTask) => {
      const key = task.role === 'difficulty' ? (task.diffId ?? '') : task.filename.toLowerCase();
      if (task.role === 'sample' && !isSafeLiveRecordKey(key)) return;
      this.rememberHostUpload(task, snapshotSampleVersions);
      this.registerTaskIntoManifest(this.currentAssets, task, true);
    };
    const publish = () => this.publishHostUploads(mapId);
    const active = tasks.filter(current);
    const toUpload: LiveUploadTask[] = [];
    for (const task of active) {
      if (!missingSet.has(task.sha256)) {
        this.uploadedToR2Shas.add(task.sha256);
        commitTask(task);
      } else {
        toUpload.push(task);
      }
    }

    const total = active.length;
    let done = total - toUpload.length;
    if (done > 0) publish();
    if (toUpload.length === 0) {
      this.emitUi({ uploadProgress: null });
      return;
    }

    const units = buildLiveUploadUnits(toUpload);
    const totalUploadBytes = units.reduce(
      (sum, u) =>
        sum + (u.kind === 'single' ? u.group.blob.size : u.groups.reduce((s, g) => s + g.blob.size, 0)),
      0,
    );
    let completedBytes = 0;
    const inFlightBytes = new Map<string, number>();

    const emitProgress = () => {
      if (signal.aborted || this.currentMapId !== mapId) return;
      if (done >= total) {
        this.emitUi({ uploadProgress: null });
        return;
      }
      let activeBytes = 0;
      for (const b of inFlightBytes.values()) activeBytes += b;
      const percent =
        totalUploadBytes > 0
          ? Math.min(99, Math.floor(((completedBytes + activeBytes) / totalUploadBytes) * 100))
          : Math.min(99, Math.floor((done / total) * 100));
      this.emitUi({
        uploadProgress: { done, total, mode: 'upload', percent },
      });
    };

    emitProgress();

    const needed = (group: LiveUploadGroup) => group.tasks.some(current);
    let unannounced = 0;
    const commitGroup = (group: LiveUploadGroup, forceNotify: boolean) => {
      if (needed(group)) this.uploadedToR2Shas.add(group.sha256);
      inFlightBytes.delete(group.sha256);
      completedBytes += group.blob.size;
      let critical = forceNotify;
      for (const task of group.tasks) {
        done++;
        if (!current(task)) continue;
        commitTask(task);
        unannounced++;
        if (task.role === 'audio' || task.role === 'background') critical = true;
      }
      emitProgress();
      if (unannounced && (critical || done === total || unannounced >= 4)) {
        unannounced = 0;
        publish();
      }
    };

    const uploadSingleGroup = async (group: LiveUploadGroup) => {
      if (signal.aborted || this.currentMapId !== mapId) return;
      if (!this.uploadedToR2Shas.has(group.sha256)) {
        await runWithTransientRetry(async () => {
          if (!needed(group)) return;
          const onUploadProgress = (loaded: number) => {
            inFlightBytes.set(group.sha256, loaded);
            emitProgress();
          };
          await (this.blobBaseUrl
            ? uploadLiveBlob(code, group.sha256, group.blob, this.editToken, signal, onUploadProgress, this.blobBaseUrl)
            : uploadLiveBlob(code, group.sha256, group.blob, this.editToken, signal, onUploadProgress));
        }, signal);
      }
      if (signal.aborted || this.currentMapId !== mapId) return;
      commitGroup(group, false);
    };

    let unitIdx = 0;
    const workerCount = Math.min(LIVE_UPLOAD_CONCURRENCY, units.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (unitIdx < units.length) {
          if (signal.aborted || this.currentMapId !== mapId) return;
          const unit = units[unitIdx++];
          if (unit.kind === 'single') {
            await uploadSingleGroup(unit.group);
            continue;
          }

          // 小文件打包批量上传；若旧版线上服务端尚未部署 /blobs/batch（404/405），自动降级并发单文件 PUT。
          if (this.batchUploadSupported) {
            try {
              await runWithTransientRetry(async () => {
                const pendingGroups = unit.groups.filter(g => needed(g) && !this.uploadedToR2Shas.has(g.sha256));
                if (!pendingGroups.length) return;
                const batchItems = pendingGroups.map((g) => ({ sha256: g.sha256, blob: g.blob }));
                await (this.blobBaseUrl
                  ? uploadLiveBlobBatch(code, batchItems, this.editToken, signal, this.blobBaseUrl)
                  : uploadLiveBlobBatch(code, batchItems, this.editToken, signal));
              }, signal);
              if (signal.aborted || this.currentMapId !== mapId) return;
              for (let i = 0; i < unit.groups.length; i++) {
                commitGroup(unit.groups[i], i === unit.groups.length - 1);
              }
              continue;
            } catch (err) {
              if (err instanceof LiveApiError && (err.status === 404 || err.status === 405)) {
                this.batchUploadSupported = false;
              } else {
                throw err;
              }
            }
          }
          for (const group of unit.groups) {
            await uploadSingleGroup(group);
          }
        }
      }),
    );

    if (!signal.aborted && this.currentMapId === mapId && unannounced) publish();
  }

  /** 观众镜像拉取失败或缺失主播本地新增音效时的兜底响应：按需仅补传缺失样本或启动全量 R2 同步。 */
  private handleHostAssetFallback(mapId: string, missingSamples?: string[], missingHashes?: string[]): void {
    if (!this.isHost || !this.ui.code || mapId !== this.currentMapId) return;
    const pending = this.preparingFallback;
    if (pending?.mapId === mapId) {
      if (!missingHashes?.length && !missingSamples?.length) pending.full = true;
      for (const name of missingSamples ?? []) {
        if (pending.samples.size >= LIVE_MAX_ROOM_BLOBS) break;
        pending.samples.add(name.toLowerCase());
      }
      for (const hash of missingHashes ?? []) {
        if (pending.hashes.size >= LIVE_MAX_ROOM_BLOBS + 2) break;
        pending.hashes.add(hash);
      }
      return;
    }
    const local = this.hostLocalAssets;
    if (!local || local.mapId !== mapId) return;
    const code = this.ui.code;

    if (missingHashes?.length || missingSamples?.length) {
      const wanted = new Set(missingSamples?.slice(0, 64).map((s) => s.toLowerCase()));
      const hashes = new Set(missingHashes?.slice(0, LIVE_MAX_ROOM_BLOBS + 2));
      const matchingTasks = local.tasks.filter((task) => {
        if (this.pendingFallbackTasks.has(task) || !this.isSnapshotTaskCurrent(task, local.snapshotSampleVersions)) return false;
        const ref = this.taskRef(this.currentAssets, task);
        return ref?.sha256 !== task.sha256 && (hashes.has(task.sha256) ||
          (task.role === 'sample' && wanted.has(task.filename.toLowerCase())));
      });
      if (matchingTasks.length === 0) return;
      for (const task of matchingTasks) this.pendingFallbackTasks.add(task);
      const controller = this.uploadAbort ?? new AbortController();
      this.uploadAbort = controller;
      this.fallbackUpload = this.fallbackUpload.then(async () => {
        if (!controller.signal.aborted && this.hostLocalAssets === local) {
          await this.uploadTasksToR2(code, mapId, matchingTasks, controller.signal, local.snapshotSampleVersions);
        }
      }).catch((err) => {
        if (!controller.signal.aborted) this.callbacks.onToast?.('warning', err instanceof Error ? err.message : '直播素材补传失败');
      }).finally(() => {
        for (const task of matchingTasks) this.pendingFallbackTasks.delete(task);
      });
      return;
    }

    if (this.hostFullUploadStartedForMapId === mapId) return;
    this.hostFullUploadStartedForMapId = mapId;
    const controller = this.uploadAbort ?? new AbortController();
    this.uploadAbort = controller;
    this.fallbackUpload = this.fallbackUpload.then(async () => {
      if (controller.signal.aborted || this.hostLocalAssets !== local || this.currentMapId !== mapId) {
        if (this.hostFullUploadStartedForMapId === mapId) {
          this.hostFullUploadStartedForMapId = null;
        }
        return;
      }
      await this.uploadTasksToR2(code, mapId, local.tasks, controller.signal, local.snapshotSampleVersions);
    }).catch((err) => {
      if (this.hostFullUploadStartedForMapId === mapId) {
        this.hostFullUploadStartedForMapId = null;
      }
      if (controller.signal.aborted) return;
      this.emitUi({ uploadProgress: null });
      this.callbacks.onToast?.('warning', err instanceof Error ? err.message : '回退同步直播资源失败');
    });
  }

  private normalizeIncomingBeatmap(beatmap: EditorBeatmapData): boolean {
    if (Array.isArray(beatmap?.timingPoints) && beatmap.timingPoints.every(row => row != null)) {
      normalizeLiveTimingPointsInPlace(beatmap.timingPoints);
      if (isValidSnapshotBeatmap(beatmap)) return true;
    }
    this.callbacks.onToast?.('warning', '直播谱面快照格式损坏，已忽略');
    return false;
  }

  private applyIncomingMapSnapshot(
    code: string,
    snapshot: LiveMapSnapshot,
    options?: { preserveDisconnectedUnsentOps?: boolean },
  ): void {
    this.reconciling = false;
    const sanitizedSet = sanitizeLiveDifficultySet(snapshot.difficultySet);
    const nextHostDiffId = sanitizedSet?.currentId ?? null;
    const nextSetId = typeof snapshot.setId === 'string' && snapshot.setId.length > 0 ? snapshot.setId : null;
    const prevSnap = this.hostMapSnapshot;
    const prevSetId = prevSnap?.setId ?? null;
    const prevHostDiffId = this.ui.hostDifficultyId;
    const prevViewingDiffId = this.ui.viewingDifficultyId;
    const prevBgName = prevSnap?.beatmap.events.background?.trim().toLowerCase() ?? null;

    const explicitMirrorSetId = positiveSetId(snapshot.assets?.mirrorSetId);
    const metaSetId = positiveSetId(snapshot.beatmap?.metadata?.beatmapSetId);
    const resolvedMirrorSetId =
      explicitMirrorSetId ?? (!snapshot.assets?.audio && metaSetId !== null ? metaSetId : null);

    const normalizedSnap: LiveMapSnapshot = {
      ...structuredClone(snapshot),
      ...(nextSetId ? { setId: nextSetId } : {}),
      difficultySet: sanitizedSet,
      assets: sanitizeLiveAssetManifestClient(snapshot.assets),
    };

    if (!this.normalizeIncomingBeatmap(normalizedSnap.beatmap)) return;
    const nextBgName = normalizedSnap.beatmap.events.background?.trim().toLowerCase() ?? null;
    assignTimingPointIds(normalizedSnap.beatmap.timingPoints);
    if (this.hasPendingLocalOps() && this.currentMapId === normalizedSnap.mapId) {
      const missing = this.rejectMissingPendingSamples(normalizedSnap.mapId, normalizedSnap.assets);
      for (const key of missing) this.invalidateEmbeddedSample(key);
    }
    this.pendingLocalOps.clear();
    this.clearCoalescedAndRetryOps(options);

    const action = decideViewerHostSwitchAction({
      prevSetId,
      nextSetId,
      viewingDifficultyId: prevViewingDiffId,
      prevHostDifficultyId: prevHostDiffId,
      nextDifficultySet: sanitizedSet,
    });

    // 仅在切换到新 mapId 时重置本图下载上下文；同 mapId 的后续 assets-updated 绝不中断在途下载。
    const mapChanged = this.downloadMapId !== normalizedSnap.mapId;
    if (mapChanged) {
      this.viewerJobs.clear();
      this.sampleVersions.clear();
      this.uploadedAssetRefs.clear();
      this.hostUploadedTasks.clear();
      this.hostPublishedMirror = null;
      this.unpublishedAssetsMapId = null;
      this.downloadAbort?.abort();
      this.inFlightMirrorArchives.clear();
      this.downloadAbort = new AbortController();
      this.downloadMapId = normalizedSnap.mapId;
      this.inFlightDownloads.clear();
    }

    this.currentMapId = normalizedSnap.mapId;
    this.hostMapSnapshot = normalizedSnap;
    this.currentAssets = structuredClone(normalizedSnap.assets);
    // Same-map welcomes can contain replacements or deletions missed while offline.
    for (const [key, ref] of [...this.uploadedAssetRefs.entries()]) {
      const next = normalizedSnap.assets.embeddedSamples[key];
      if (next?.sha256 === ref.sha256) continue;
      if (next) this.uploadedAssetRefs.set(key, next);
      else this.uploadedAssetRefs.delete(key);
      this.bumpSampleVersion(key);
    }
    this.previewsMap.clear();
    this.strokesMap.clear();
    this.recentBrushDeliveries.clear();

    const sameMirrorSet = resolvedMirrorSetId !== null && resolvedMirrorSetId === this.activeMirrorSetId;
    if (!sameMirrorSet) {
      this.mirrorSampleFilenames.clear();
      this.activeMirrorSetId = resolvedMirrorSetId;
      this.activeMirrorArchive = resolvedMirrorSetId ? (this.mirrorArchiveCache.get(resolvedMirrorSetId) ?? null) : null;
      this.mirrorDifficultyEntries.clear();
    }

    const availIds = this.computeAvailableDifficultyIds();

    if (action === 'keep-local' && prevViewingDiffId && sanitizedSet) {
      this.disconnectedUnsentOps = [];
      clearLocalOpSupersessionState(this.opSupersession);
      this.syncViewerBindings();
      this.emitUi({
        followClientId: null,
        hostDifficultyId: nextHostDiffId,
        availableDifficultyIds: availIds,
        mirrorSetId: resolvedMirrorSetId,
      });
      this.bumpOverlay();
      this.callbacks.onReadOnlyChange(true);
      this.callbacks.onRemoteDifficultySetUpdate?.({
        ...structuredClone(sanitizedSet),
        currentId: prevViewingDiffId,
      });
      if (prevHostDiffId !== nextHostDiffId) {
        const hostDiffName = difficultyDisplayName(normalizedSnap.beatmap.metadata.version);
        this.callbacks.onToast?.('info', `主播已切换到难度 [${hostDiffName}]，点击「回到跟随主播」可切回`);
      }
      if (resolvedMirrorSetId !== null && !this.failedMirrorSetIds.has(resolvedMirrorSetId)) {
        void this.trackViewerAssets(this.loadMirrorAssetsForSnapshot(code, normalizedSnap, resolvedMirrorSetId));
      }
      void this.syncRemoteAssets(code, normalizedSnap.mapId);
      return;
    }

    const sameSet = Boolean(prevSetId && nextSetId && prevSetId === nextSetId) || sameMirrorSet;
    const wasOnHostDiff = !prevViewingDiffId || prevViewingDiffId === prevHostDiffId;
    const hasAudioAlready =
      this.appliedAudioSha !== null ||
      (resolvedMirrorSetId !== null && this.appliedMirrorAudioSetId === resolvedMirrorSetId);
    const hasBgAlready = this.appliedBackgroundSha !== null || this.appliedMirrorBgKey !== null;
    const preserveAudio = sameSet && hasAudioAlready;
    const preserveEmbeddedSamples = sameSet;
    const preserveBackground = sameSet && wasOnHostDiff && prevBgName === nextBgName && hasBgAlready;
    const preserveTime = sameSet;

    if (!preserveAudio) {
      this.appliedAudioSha = null;
      this.appliedMirrorAudioSetId = null;
    }
    if (!preserveBackground) {
      this.appliedBackgroundSha = null;
      this.appliedMirrorBgKey = null;
    }
    if (!preserveEmbeddedSamples) {
      this.appliedEmbeddedShas.clear();
      this.appliedMirrorSamples.clear();
    }
    this.difficultyLoadSeq++;

    this.emitUi({
      hostDifficultyId: nextHostDiffId,
      viewingDifficultyId: nextHostDiffId,
      availableDifficultyIds: availIds,
      mirrorSetId: resolvedMirrorSetId,
    });
    this.bumpOverlay();
    this.callbacks.onReadOnlyChange(!this.canEdit);
    let snapshotForUi = normalizedSnap;
    if (options?.preserveDisconnectedUnsentOps && this.disconnectedUnsentOps.length > 0) {
      const projected = structuredClone(normalizedSnap);
      let appliedAny = false;
      for (const item of this.disconnectedUnsentOps) {
        if (item.mapId !== normalizedSnap.mapId) continue;
        const liveOp = filterUnsupersededOp(item.op, item.itemSeq, this.opSupersession);
        if (!liveOp) continue;
        const reboundOp =
          liveTimingPatchSize(liveOp) > 0 && this.opSupersession.localTimingPoints
            ? rebindTimingOpSlotsToLocalOrder(
                liveOp,
                this.opSupersession.localTimingPoints,
                projected.beatmap.timingPoints,
                { isRetry: true },
              )
            : liveOp;
        const finalOp = fitsLocalOpFrame(normalizedSnap.mapId, reboundOp) ? reboundOp : liveOp;
        applyLiveOpToData(projected.beatmap, projected.assets, finalOp);
        appliedAny = true;
      }
      if (appliedAny) snapshotForUi = projected;
    }
    this.callbacks.onRemoteMapSnapshot(snapshotForUi, {
      bindViewerAssets: store => { this.viewerAssets = store; },
      preserveAudio,
      preserveBackground,
      preserveEmbeddedSamples,
      preserveTime,
    });
    this.syncViewerBindings();
    this.updateLocalPresence({}, true);

    if (resolvedMirrorSetId !== null && !this.failedMirrorSetIds.has(resolvedMirrorSetId)) {
      void this.trackViewerAssets(this.loadMirrorAssetsForSnapshot(code, normalizedSnap, resolvedMirrorSetId));
    }
    void this.syncRemoteAssets(code, normalizedSnap.mapId);
  }

  /** 观众端官网镜像加载：直连 Sayo / osu.direct 拉取 .osz 并在本机解包音频、背景、原包音效与全部兄弟难度。 */
  private async loadMirrorAssetsForSnapshot(
    code: string,
    snapshot: LiveMapSnapshot,
    mirrorSetId: number,
  ): Promise<void> {
    const controller = this.downloadAbort ?? new AbortController();
    this.downloadAbort = controller;
    const signal = controller.signal;
    const epoch = this.sessionEpoch;
    const mapId = snapshot.mapId;

    try {
      let archive = this.mirrorArchiveCache.get(mirrorSetId);
      if (!archive) {
        let inflight = this.inFlightMirrorArchives.get(mirrorSetId);
        if (!inflight) {
          this.emitUi({
            uploadProgress: { done: 0, total: 1, mode: 'mirror-download', percent: 0 },
          });
          inflight = downloadAndUnpackMirrorBeatmap(mirrorSetId, {
            signal,
            onProgress: (p) => {
              if (signal.aborted || this.currentMapId !== mapId) return;
              const percent =
                p.total && p.total > 0 ? Math.min(99, Math.floor((p.loaded / p.total) * 100)) : undefined;
              this.emitUi({
                uploadProgress: { done: 0, total: 1, mode: 'mirror-download', percent },
              });
            },
          });
          this.inFlightMirrorArchives.set(mirrorSetId, inflight);
          const cleanup = () => {
            if (this.inFlightMirrorArchives.get(mirrorSetId) === inflight) {
              this.inFlightMirrorArchives.delete(mirrorSetId);
            }
          };
          void inflight.then(cleanup, cleanup);
        }
        archive = await inflight;
        if (signal.aborted || this.currentMapId !== mapId) return;
        if (this.mirrorArchiveCache.size >= 2) {
          const oldest = this.mirrorArchiveCache.keys().next().value;
          if (oldest !== undefined) this.mirrorArchiveCache.delete(oldest);
        }
        this.mirrorArchiveCache.set(mirrorSetId, archive);
      }

      if (signal.aborted || this.currentMapId !== mapId) return;
      this.activeMirrorSetId = mirrorSetId;
      this.activeMirrorArchive = archive;

      const latestSnap = this.hostMapSnapshot?.mapId === mapId ? this.hostMapSnapshot : snapshot;
      const extracted = extractMirrorSnapshotAssets(archive, latestSnap);

      const expected = this.currentAssets.mirrorHashes;
      const missingKeys = new Set(Object.keys(expected ?? {}));
      const matches = async (key: string, blob: Blob | ArrayBuffer) => {
        if (!expected) return true;
        if (!expected[key] || await sha256Blob(blob) !== expected[key]) return false;
        missingKeys.delete(key);
        return true;
      };
      const current = () => !signal.aborted && this.sessionEpoch === epoch && this.currentMapId === mapId &&
        this.hostMapSnapshot === latestSnap && this.currentAssets.mirrorHashes === expected;
      if (extracted.audio && await matches('audio', extracted.audio.buffer) && current() &&
        !this.currentAssets.audio && (expected ? this.appliedAudioSha !== expected.audio :
          this.appliedAudioSha === null && this.appliedMirrorAudioSetId !== mirrorSetId)) {
        this.appliedMirrorAudioSetId = mirrorSetId;
        this.appliedAudioSha = expected?.audio ?? null;
        if (expected) this.viewerAssets?.rememberVerified(extracted.audio.buffer, expected.audio);
        this.callbacks.onRemoteAudio(extracted.audio.filename, extracted.audio.buffer);
      }

      if (extracted.background && await matches('background', extracted.background.blob) && current() &&
        !this.isViewingOtherDifficulty && !this.currentAssets.background) {
        const bgKey = `${mirrorSetId}:${extracted.background.filename.toLowerCase()}`;
        if (expected ? this.appliedBackgroundSha !== expected.background :
          this.appliedBackgroundSha === null && this.appliedMirrorBgKey !== bgKey) {
          this.appliedMirrorBgKey = bgKey;
          this.appliedBackgroundSha = expected?.background ?? null;
          if (expected) this.viewerAssets?.rememberVerified(extracted.background.blob, expected.background);
          this.callbacks.onRemoteBackground(extracted.background.blob);
        }
      } else if (!extracted.background && !latestSnap.beatmap.events.background && current() &&
        !this.isViewingOtherDifficulty && this.appliedBackgroundSha === null) {
        this.appliedMirrorBgKey = null;
        this.callbacks.onRemoteBackground(null);
      }

      for (const sample of extracted.embeddedSamples) {
        if (!current()) return;
        const lower = sample.filename.toLowerCase();
        const key = `sample:${lower}`;
        this.mirrorSampleFilenames.set(lower, sample.filename);
        const sha = expected?.[key];
        const version = this.sampleVersions.get(lower);
        const owns = () => current() && this.sampleVersions.get(lower) === version &&
          !this.currentAssets.embeddedSamples[lower] && expected?.[key] === sha;
        if (!owns() || !await matches(key, sample.blob) || !owns()) continue;
        if (expected ? this.appliedEmbeddedShas.get(lower) === expected[key] :
          this.appliedEmbeddedShas.has(lower) || this.appliedMirrorSamples.has(lower)) continue;
        this.appliedMirrorSamples.add(lower);
        if (expected) this.markEmbeddedSampleApplied(lower, expected[key]);
        if (sha) this.viewerAssets?.rememberVerified(sample.blob, sha);
        this.callbacks.onRemoteEmbeddedSample(sample.filename, sample.blob, owns);
      }
      if (!current()) return;
      const hostId = this.ui.room?.hostClientId;
      if (expected && hostId && missingKeys.size) {
        const uploaded = (key: string) => key === 'audio' ? this.currentAssets.audio :
          key === 'background' ? this.currentAssets.background : this.currentAssets.embeddedSamples[key.slice(7)];
        const missingHashes = [...new Set([...missingKeys].filter((key) => uploaded(key)?.sha256 !== expected[key]).map((key) => expected[key]))];
        if (missingHashes.length) this.sendWs({ type: 'rtc-signal', to: hostId,
          signal: { kind: 'asset-fallback', mapId, missingHashes } });
      }

      this.mirrorDifficultyEntries = extracted.difficultyEntryById;
      const nextAvail = this.computeAvailableDifficultyIds();
      this.emitUi({
        availableDifficultyIds: nextAvail,
        uploadProgress: null,
      });

      // 若主播在官网图基础上本地额外加了镜像包里没有的自定义音效，向主播精准请求补传那几个文件。
      if (!expected && extracted.missingEmbeddedFilenames.length > 0) {
        const missing = extracted.missingEmbeddedFilenames.filter((name) => {
          const lower = name.toLowerCase();
          return !this.appliedEmbeddedShas.has(lower) && !this.currentAssets.embeddedSamples[lower];
        });
        const hostId = this.ui.room?.hostClientId;
        if (hostId) {
          for (let start = 0; start < missing.length; start += 64) {
            this.sendWs({ type: 'rtc-signal', to: hostId,
              signal: { kind: 'asset-fallback', mapId, missingSamples: missing.slice(start, start + 64) } });
          }
        }
      }
    } catch {
      if (signal.aborted || this.currentMapId !== mapId) return;
      this.failedMirrorSetIds.add(mirrorSetId);
      if (this.ui.uploadProgress?.mode === 'mirror-download') {
        this.emitUi({ uploadProgress: null });
      }
      // 镜像拉取失败时通过 asset-fallback 通知主播按需补传至 R2。
      const hostId = this.ui.room?.hostClientId;
      if (hostId) {
        this.sendWs({
          type: 'rtc-signal',
          to: hostId,
          signal: { kind: 'asset-fallback', mapId },
        });
      }
      void this.syncRemoteAssets(code, mapId);
    }
  }

  private async fetchAssetBlobFromR2(
    code: string,
    sha256: string,
    opts: { signal?: AbortSignal; current?: () => boolean } = {},
  ): Promise<Blob> {
    const cached = this.downloadedBlobs.get(sha256);
    if (cached) return cached;
    const current = opts.current ?? (() => !opts.signal?.aborted);
    const inflight = this.inFlightDownloads.get(sha256);
    if (inflight) {
      inflight.consumers.add(current);
      return inflight.job;
    }

    // Different filenames (or audio/background) can share a SHA. Stop only
    // when none of the waiting consumers still owns that content.
    const consumers = new Set([current]);
    const checkConsumers = () => {
      for (const owns of consumers) if (owns()) return;
      throw new DOMException('Aborted', 'AbortError');
    };

    const job = (async () => {
      checkConsumers();
      const res = await fetch(
        this.blobBaseUrl ? liveBlobUrl(code, sha256, this.blobBaseUrl) : liveBlobUrl(code, sha256),
        { signal: opts.signal },
      );
      checkConsumers();
      if (!res.ok) throw new Error(`拉取直播资源失败（${res.status}）`);
      const declaredHeader = res.headers.get('Content-Length');
      const declaredLen =
        declaredHeader !== null && declaredHeader.trim() !== '' ? Number(declaredHeader) : NaN;
      if (Number.isFinite(declaredLen) && declaredLen > LIVE_MAX_BLOB_BYTES) {
        void res.body?.cancel?.().catch(() => {});
        throw new Error('直播资源超过大小限制');
      }
      let blob: Blob;
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        let totalBytes = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            checkConsumers();
            if (!value || value.byteLength === 0) continue;
            totalBytes += value.byteLength;
            if (totalBytes > LIVE_MAX_BLOB_BYTES) {
              await reader.cancel().catch(() => {});
              throw new Error('直播资源超过大小限制');
            }
            chunks.push(new Uint8Array(value));
          }
        } finally {
          reader.releaseLock();
        }
        blob = new Blob(chunks, { type: res.headers.get('Content-Type') || 'application/octet-stream' });
      } else {
        blob = await res.blob();
      }
      checkConsumers();
      if (blob.size > LIVE_MAX_BLOB_BYTES) {
        throw new Error('直播资源超过大小限制');
      }
      const actualSha = await sha256Blob(blob);
      checkConsumers();
      if (actualSha !== sha256) {
        throw new Error('直播资源校验和不匹配');
      }
      this.downloadedBlobs.set(sha256, blob);
      return blob;
    })();

    this.inFlightDownloads.set(sha256, { job, consumers });
    try {
      return await job;
    } finally {
      if (this.inFlightDownloads.get(sha256)?.job === job) {
        this.inFlightDownloads.delete(sha256);
      }
    }
  }

  private async downloadSingleSample(code: string, asset: LiveAssetRef, allowIncomplete = false): Promise<void> {
    const mapId = this.currentMapId;
    const epoch = this.sessionEpoch;
    const key = asset.filename.toLowerCase();
    const { sha256 } = asset;
    const incomplete = () => allowIncomplete && this.isHost && this.incompleteHostSamples.get(key)?.sha256 === sha256;
    const bound = () => incomplete() || this.currentAssets.embeddedSamples[key]?.sha256 === sha256;
    // Only a retained host binding can be retried while the next map awaits its ACK.
    if ((!mapId && !incomplete()) || !bound() || this.appliedEmbeddedShas.get(key) === sha256) return;
    const download = async (signal: AbortSignal, current: () => boolean) => {
      try {
        const blob = this.localAssetBlobs.get(sha256)?.blob ?? this.downloadedBlobs.get(sha256)
          ?? await this.fetchAssetBlobFromR2(code, sha256, { signal, current });
        if (!current() || this.appliedEmbeddedShas.get(key) === sha256) return;
        this.viewerAssets?.rememberVerified(blob, sha256);
        await this.callbacks.onRemoteEmbeddedSample(asset.filename, blob, current);
        if (!current()) return;
        if (this.isHost) this.localAssetBlobs.set(sha256, { blob, contentType: blob.type || 'application/octet-stream' });
        this.markEmbeddedSampleApplied(key, sha256);
      } catch {
        // Viewer delivery is best effort. The host checks completion in finally.
      }
    };

    if (this.isHost) {
      const pending = this.pendingHostSampleDownloads.get(key);
      if (pending?.sha256 === sha256) return pending.promise;
      const { signal } = this.hostSampleAbort ??= new AbortController();
      // Register before fetching: shared transfers check ownership synchronously.
      const entry = { sha256, promise: Promise.resolve() };
      this.incompleteHostSamples.set(key, asset);
      this.pendingHostSampleDownloads.set(key, entry);
      const current = () => this.isHost && !signal.aborted && this.sessionEpoch === epoch &&
        this.pendingHostSampleDownloads.get(key) === entry && (this.currentMapId !== mapId || bound());
      entry.promise = download(signal, current).finally(() => {
        if (this.pendingHostSampleDownloads.get(key) !== entry) return;
        this.pendingHostSampleDownloads.delete(key);
        if (this.currentAssets.embeddedSamples[key]?.sha256 === sha256 && this.appliedEmbeddedShas.get(key) !== sha256) {
          this.failedHostSampleDownloads.set(key, sha256);
        }
      });
      return entry.promise;
    }

    if (!this.downloadAbort) {
      this.downloadAbort = new AbortController();
      this.downloadMapId = mapId;
    }
    const signal = this.downloadAbort.signal;
    const version = this.sampleVersions.get(key);
    return this.trackViewerAssets(download(signal, () => !signal.aborted && this.sessionEpoch === epoch &&
      this.currentMapId === mapId && this.sampleVersions.get(key) === version && bound()));
  }

  // Track whole delivery jobs, including mirror extraction, queued batches and callbacks.
  private readonly viewerJobs = new Set<Promise<unknown>>();

  private trackViewerAssets<T>(job: Promise<T>): Promise<T> {
    this.viewerJobs.add(job);
    const done = () => this.viewerJobs.delete(job);
    void job.then(done, done);
    return job;
  }

  async waitForPendingViewerAssets(): Promise<void> {
    const mapId = this.currentMapId;
    while (this.viewerJobs.size && this.currentMapId === mapId) {
      await Promise.allSettled([...this.viewerJobs]);
    }
  }

  get viewerManifest(): LiveAssetManifest {
    return { ...this.currentAssets };
  }

  private syncViewerBindings(): void {
    if (!this.viewerAssets || this.isHost) return;
    this.viewerAssets.setManifest(this.currentAssets, this.hostMapSnapshot?.beatmap.events.background ?? '');
    // An A → B (failed) → A transition must deliver A again after its old Blob was evicted.
    if (!this.viewerAssets.getAudio()) this.appliedAudioSha = null;
    if (!this.viewerAssets.getBackground()) this.appliedBackgroundSha = null;
    for (const key of this.appliedEmbeddedShas.keys()) {
      if (!this.viewerAssets.getExactEmbeddedSample(key)) this.appliedEmbeddedShas.delete(key);
    }
  }

  /**
   * 按已发布的 R2 清单并发拉取音频、背景与自定义音效，复用在途下载。
   */
  private syncRemoteAssets(code: string, mapId: string): Promise<void> {
    return this.trackViewerAssets(this.deliverRemoteAssets(code, mapId));
  }

  private async deliverRemoteAssets(code: string, mapId: string): Promise<void> {
    if (this.currentMapId !== mapId) return;
    if (!this.downloadAbort || this.downloadMapId !== mapId) {
      this.downloadAbort?.abort();
      this.downloadAbort = new AbortController();
      this.downloadMapId = mapId;
      this.inFlightDownloads.clear();
    }
    const signal = this.downloadAbort.signal;
    const epoch = this.sessionEpoch;
    const current = () => !signal.aborted && this.sessionEpoch === epoch && this.currentMapId === mapId;

    const mirrorHealthy =
      this.activeMirrorSetId !== null && !this.failedMirrorSetIds.has(this.activeMirrorSetId);

    const { audio: audioRef, background: bgRef, embeddedSamples } = this.currentAssets;
    const jobs: Array<() => Promise<void>> = [];

    if (audioRef && audioRef.sha256 !== this.appliedAudioSha) {
      jobs.push(async () => {
        const blob = await this.fetchAssetBlobFromR2(code, audioRef.sha256, { signal, current });
        // Repeated welcomes/manifests share downloads, but decoding also needs a full buffer.
        const needed = () => current() && this.appliedAudioSha !== audioRef.sha256 &&
          this.currentAssets.audio?.sha256 === audioRef.sha256;
        while (this.audioRead && needed()) await this.audioRead.catch(() => {});
        if (!needed()) return;
        this.audioRead = blob.arrayBuffer();
        try {
          const bytes = await this.audioRead;
          if (!needed()) return;
          this.appliedAudioSha = audioRef.sha256;
          this.viewerAssets?.rememberVerified(bytes, audioRef.sha256);
          this.callbacks.onRemoteAudio(audioRef.filename, bytes);
        } finally {
          this.audioRead = null;
        }
      });
    }

    if (!this.isViewingOtherDifficulty) {
      if (bgRef && bgRef.sha256 !== this.appliedBackgroundSha) {
        jobs.push(async () => {
          const blob = await this.fetchAssetBlobFromR2(code, bgRef.sha256, { signal, current });
          if (!current() || this.isViewingOtherDifficulty || this.currentAssets.background?.sha256 !== bgRef.sha256) return;
          if (this.appliedBackgroundSha === bgRef.sha256) return;
          this.appliedBackgroundSha = bgRef.sha256;
          this.viewerAssets?.rememberVerified(blob, bgRef.sha256);
          this.callbacks.onRemoteBackground(blob);
        });
      } else if (!bgRef && !mirrorHealthy && !this.hostMapSnapshot?.beatmap.events.background) {
        this.appliedBackgroundSha = null;
        this.callbacks.onRemoteBackground(null);
      }
    }

    for (const [key, ref] of Object.entries(embeddedSamples)) {
      const lower = key.toLowerCase();
      if (this.appliedEmbeddedShas.get(lower) === ref.sha256) continue;
      const version = this.sampleVersions.get(lower);
      jobs.push(async () => {
        if (!current() || version !== this.sampleVersions.get(lower)) return;
        await this.downloadSingleSample(code, ref);
      });
    }

    if (jobs.length === 0) return;

    let done = 0;
    const total = jobs.length;
    const showProgress = total >= 2 && this.ui.uploadProgress?.mode !== 'mirror-download';
    if (showProgress) {
      this.emitUi({
        uploadProgress: { done: 0, total, mode: 'download', percent: 0 },
      });
    }

    let nextIdx = 0;
    const workerCount = Math.min(LIVE_DOWNLOAD_CONCURRENCY, jobs.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (nextIdx < jobs.length) {
          if (!current()) return;
          const job = jobs[nextIdx++];
          try {
            await job();
          } catch {
            // 单个资源失败不阻塞其余资源下载
          } finally {
            done++;
            if (showProgress && current() && this.ui.uploadProgress?.mode === 'download') {
              this.emitUi({
                uploadProgress:
                  done < total
                    ? { done, total, mode: 'download', percent: Math.floor((done / total) * 100) }
                    : null,
              });
            }
          }
        }
      }),
    );
  }

  private teardownConnections(clearCache: boolean): void {
    this.cancelHostRejoin();
    this.joiningByCode = false;
    this.difficultyLoadSeq++;
    this.viewerAssets = null;
    this.abortHostSampleDownloads();
    this.hostProjectSetId = null;
    this.serverSupportsSnapshotAck = false;
    this.clearUnconfirmedHostSnapshot();
    this.stopHeartbeat();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.brushFlushTimer !== null) {
      window.clearTimeout(this.brushFlushTimer);
      this.brushFlushTimer = null;
    }
    this.uploadAbort?.abort();
    this.uploadAbort = null;
    this.downloadAbort?.abort();
    this.downloadAbort = null;
    this.downloadMapId = null;
    this.viewerJobs.clear();
    this.inFlightDownloads.clear();
    this.inFlightMirrorArchives.clear();
    this.resetRtcMesh();
    this.reconnectAttempts = 0;
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close(1000, 'client-leave');
      } catch {
        // ignore
      }
    }
    this.cursorsMap.clear();
    this.selectionsMap.clear();
    this.previewsMap.clear();
    this.strokesMap.clear();
    this.recentBrushDeliveries.clear();
    this.pendingLocalOps.clear();
    this.clearCoalescedAndRetryOps();
    this.reconciling = false;
    this.pendingHostSnapshot = null;
    this.hostMapSwitchPending = false;
    this.awaitingAuthoritativeMap = false;
    this.pendingBrush = null;
    this.lastWsPresenceSentAt = 0;
    this.lastWsPreviewSentAt = 0;
    this.lastWsRelayPresenceByPeer.clear();
    this.lastSentViewerPresenceKey = null;
    if (clearCache) {
      this.sampleVersions.clear();
      this.downloadedBlobs.clear();
      this.cachedDifficulties.clear();
      this.uploadedAssetRefs.clear();
      this.hostUploadedTasks.clear();
      this.hostPublishedMirror = null;
      this.unpublishedAssetsMapId = null;
      this.uploadedToR2Shas.clear();
      this.localAssetBlobs.clear();
      this.hostLocalAssets = null;
      this.hostFullUploadStartedForMapId = null;
      this.mirrorArchiveCache.clear();
      this.failedMirrorSetIds.clear();
      this.activeMirrorSetId = null;
      this.activeMirrorArchive = null;
      this.mirrorDifficultyEntries.clear();
      this.appliedMirrorAudioSetId = null;
      this.appliedMirrorBgKey = null;
      this.appliedMirrorSamples.clear();
      this.mirrorSampleFilenames.clear();
      this.hostMapSnapshot = null;
      this.appliedAudioSha = null;
      this.appliedBackgroundSha = null;
      this.appliedEmbeddedShas.clear();
      this.currentAssets = { audio: null, background: null, embeddedSamples: {} };
      this.editToken = null;
      this.currentMapId = null;
      this.iceServers = undefined;
      this.blobBaseUrl = null;
      this.transportMode = 'hybrid';
    }
    this.bumpOverlay();
  }
}
