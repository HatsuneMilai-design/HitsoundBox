// EditorBeatmap 变更事件 ↔ 协同直播 LiveAtomicOp 双向转换。

import type { EditorBeatmap, EditorBeatmapEvent } from '../beatmap/editorBeatmap';
import type { BeatmapSampleSource } from '../beatmap/types';
import { reserveObjectIds } from '../objects/hitObject';
import type { LiveAssetRef, LiveAtomicOp } from './protocol';

function sameSampleSource(a: BeatmapSampleSource | undefined, b: BeatmapSampleSource | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  return a.kind === 'embedded' && b.kind === 'embedded'
    ? a.filename === b.filename
    : a.kind === 'library' && b.kind === 'library' && a.entryKey === b.entryKey;
}

/**
 * 将本地 EditorBeatmap 的一次批处理变更转换为最小 LiveAtomicOp。
 * 注意：replaceData 会发出空 objects-removed 哨兵事件，这里跳过并交由整图快照链路处理。
 */
export function buildLiveOpFromEvents(
  events: readonly EditorBeatmapEvent[],
  beatmap: EditorBeatmap,
  prevSampleFiles: Record<string, BeatmapSampleSource>,
  resolveEmbeddedAsset?: (filename: string) => LiveAssetRef | undefined,
): { op: LiveAtomicOp | null; nextSampleFiles: Record<string, BeatmapSampleSource> } {
  const ops: LiveAtomicOp[] = [];
  let nextSampleFiles = prevSampleFiles;

  for (const event of events) {
    switch (event.type) {
      case 'objects-added':
        if (event.objects.length > 0) {
          ops.push({ kind: 'add-objects', objects: structuredClone(event.objects) });
        }
        break;
      case 'objects-removed':
        if (event.objects.length > 0) {
          ops.push({ kind: 'remove-objects', ids: event.objects.map((o) => o.id) });
        }
        break;
      case 'objects-updated':
        if (event.objects.length > 0) {
          ops.push({ kind: 'update-objects', objects: structuredClone(event.objects) });
        }
        break;
      case 'control-points-changed':
        ops.push({ kind: 'replace-timing-points', timingPoints: structuredClone(beatmap.controlPoints.rows) });
        break;
      case 'bookmarks-changed':
        ops.push({ kind: 'set-bookmarks', bookmarks: [...beatmap.data.editor.bookmarks] });
        break;
      case 'sample-files-changed': {
        const current = beatmap.data.sampleFiles;
        const keys = new Set([...Object.keys(prevSampleFiles), ...Object.keys(current)]);
        for (const key of keys) {
          if (sameSampleSource(prevSampleFiles[key], current[key])) continue;
          const src = current[key] ?? null;
          const asset = src?.kind === 'embedded' ? resolveEmbeddedAsset?.(src.filename) : undefined;
          ops.push({ kind: 'set-sample-file', key, source: src ? structuredClone(src) : null, ...(asset ? { asset } : {}) });
        }
        nextSampleFiles = structuredClone(current);
        break;
      }
      case 'general-changed': ops.push({ kind: 'set-general', general: structuredClone(beatmap.data.general) }); break;
      case 'colours-changed': ops.push({ kind: 'set-colours', colours: structuredClone(beatmap.data.colours) }); break;
      case 'background-changed': ops.push({ kind: 'set-background', background: beatmap.data.events.background }); break;
      case 'difficulty-changed':
        ops.push({ kind: 'set-difficulty', difficulty: structuredClone(beatmap.data.difficulty) });
        break;
      case 'metadata-changed':
        ops.push({ kind: 'set-metadata', metadata: structuredClone(beatmap.data.metadata) });
        break;
      case 'combo-recalculated':
        break;
    }
  }

  if (ops.length === 0) return { op: null, nextSampleFiles };
  return { op: ops.length === 1 ? ops[0] : { kind: 'batch', ops }, nextSampleFiles };
}

/**
 * 将服务端广播的远程 LiveAtomicOp 直接应用到 EditorBeatmap（不写入本地 EditorHistory，
 * 保证每个人的 Ctrl+Z 仅撤销自己的操作）。
 */
export function applyRemoteOpToBeatmap(
  beatmap: EditorBeatmap,
  op: LiveAtomicOp,
  onNewEmbeddedAsset?: (asset: LiveAssetRef) => void,
): void {
  beatmap.beginBatch();
  try {
    applyInner(beatmap, op, onNewEmbeddedAsset, 0);
  } finally {
    beatmap.endBatch();
  }
}

function applyInner(
  beatmap: EditorBeatmap,
  op: LiveAtomicOp,
  onNewEmbeddedAsset?: (asset: LiveAssetRef) => void,
  depth = 0,
): void {
  if (depth > 8) return;
  switch (op.kind) {
    case 'add-objects':
      reserveObjectIds(op.objects.map((o) => o.id));
      for (const obj of op.objects) {
        if (!beatmap.getObject(obj.id)) {
          beatmap.addObject(structuredClone(obj));
        }
      }
      break;
    case 'remove-objects':
      for (const id of op.ids) {
        if (beatmap.getObject(id)) beatmap.removeObject(id);
      }
      break;
    case 'update-objects': {
      const timeChanges: import('../timeline/objectTimeDrag').ObjectTimeChange[] = [];
      for (const obj of op.objects) {
        const existing = beatmap.getObject(obj.id);
        if (!existing) continue;
        // 统一替换物件全部可变字段，保持同一对象 id 以便选择/渲染与事件链路一致。
        const cloned = structuredClone(obj);
        if (existing.kind !== cloned.kind) {
          beatmap.removeObject(existing.id);
          beatmap.addObject(cloned);
        } else {
          const timeChanged = existing.time !== cloned.time;
          const comboChanged = existing.newCombo !== cloned.newCombo || existing.comboOffset !== cloned.comboOffset;
          existing.x = cloned.x;
          existing.y = cloned.y;
          if (timeChanged) timeChanges.push({ id: existing.id, time: cloned.time, ...(cloned.kind === 'spinner' ? { endTime: cloned.endTime } : {}) });
          existing.newCombo = Boolean(cloned.newCombo);
          existing.comboOffset = typeof cloned.comboOffset === 'number' && Number.isFinite(cloned.comboOffset) ? cloned.comboOffset : 0;
          existing.hitSound = cloned.hitSound;
          existing.hitSample = cloned.hitSample;
          if (cloned.raw !== undefined) existing.raw = cloned.raw;
          if (existing.kind === 'spinner' && cloned.kind === 'spinner') {
            existing.endTime = cloned.endTime;
          } else if (existing.kind === 'slider' && cloned.kind === 'slider') {
            existing.spanCount = cloned.spanCount;
            existing.pixelLength = cloned.pixelLength;
            existing.curvePoints = cloned.curvePoints;
            existing.edgeSounds = cloned.edgeSounds;
            existing.edgeSets = cloned.edgeSets;
            beatmap.setSliderGeometry(existing.id, cloned.curvePoints, cloned.pixelLength);
            beatmap.setSliderSpanState(existing.id, cloned.spanCount, cloned.pixelLength, cloned.edgeSounds, cloned.edgeSets);
          } else {
            beatmap.setObjectPosition(existing.id, cloned.x, cloned.y);
          }
          beatmap.setHitSound(existing.id, cloned.hitSound);
          beatmap.setHitSample(existing.id, cloned.hitSample);

          if (comboChanged) {
            beatmap.setNewCombo(existing.id, cloned.newCombo);
          }
        }
      }
      if (timeChanges.length) beatmap.setObjectTimes(timeChanges, beatmap.objects.map(o => o.id));
      break;
    }
    case 'replace-timing-points': {
      // 清空后批量按序重建，保持与服务端完全一致的控制点行。
      const rows = [...beatmap.controlPoints.rows];
      for (const row of rows) beatmap.removeTimingPoint(row);
      for (const row of op.timingPoints) beatmap.addTimingPoint(structuredClone(row));
      break;
    }
    case 'set-bookmarks':
      beatmap.setBookmarks(op.bookmarks);
      break;
    case 'set-sample-file':
      beatmap.setSampleFile(op.key, op.source ? structuredClone(op.source) : null);
      if (op.asset) onNewEmbeddedAsset?.(op.asset);
      break;
    case 'set-general': beatmap.setGeneralSettings(structuredClone(op.general)); break;
    case 'set-colours': beatmap.setColours(structuredClone(op.colours)); break;
    case 'set-background': beatmap.setBackgroundFilename(op.background ?? undefined); break;
    case 'set-difficulty':
      for (const key of ['hp', 'cs', 'od', 'ar', 'sliderMultiplier', 'sliderTickRate'] as const) {
        const val = op.difficulty[key];
        if (typeof val === 'number' && Number.isFinite(val)) beatmap.setDifficultyField(key, val);
      }
      break;
    case 'set-metadata': {
      for (const key of ['title', 'titleUnicode', 'artist', 'artistUnicode', 'creator', 'version', 'source', 'tags'] as const) {
        const val = op.metadata[key];
        if (typeof val === 'string') {
          beatmap.setMetadataField(key, val);
        }
      }
      for (const key of ['beatmapId', 'beatmapSetId'] as const) {
        const val = op.metadata[key];
        if (typeof val === 'number' && Number.isFinite(val)) {
          beatmap.setMetadataField(key, val);
        }
      }
      break;
    }
    case 'batch':
      for (const child of op.ops) applyInner(beatmap, child, onNewEmbeddedAsset, depth + 1);
      break;
  }
}
