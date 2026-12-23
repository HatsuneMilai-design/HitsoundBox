import { collectEmbeddedFilenames, sameSampleSource } from '../hitsound/compositeSamples';
// EditorBeatmap 变更事件 ↔ 协同直播 LiveAtomicOp 双向转换。

import type { EditorBeatmap, EditorBeatmapEvent } from '../beatmap/editorBeatmap';
import { compareTimingPoints } from '../beatmap/controlPoints';
import type { BeatmapSampleSource, HitObject } from '../beatmap/types';
import { reserveObjectIds } from '../objects/hitObject';
import { isValidLiveOp, normalizeLiveTimingPoint, patchedBookmarks, patchedHitObject, patchedTimingPoints, type LiveHitObjectPatch, type LiveAssetRef, type LiveAtomicOp } from './protocol';

function diffObject(before: HitObject, obj: HitObject): LiveHitObjectPatch | null {
  const patch: LiveHitObjectPatch = { id: obj.id };
  if (obj.kind !== before.kind) return { id: obj.id, replace: structuredClone(obj) };
  for (const key of ['time', 'x', 'y', 'comboOffset'] as const) {
    if (obj[key] !== before[key]) patch[key] = obj[key];
  }
  if (obj.sortOrder !== undefined && (patch.time !== undefined || before.sortOrder !== obj.sortOrder)) patch.sortOrder = obj.sortOrder;
  if (obj.newCombo !== before.newCombo) patch.newCombo = obj.newCombo;
  const changed = (a: unknown, b: unknown) => a !== b && JSON.stringify(a) !== JSON.stringify(b);
  if (changed(obj.hitSound, before.hitSound)) patch.hitSound = { ...obj.hitSound };
  if (changed(obj.hitSample, before.hitSample)) patch.hitSample = structuredClone(obj.hitSample);
  if (changed(obj.raw, before.raw)) patch.raw = obj.raw ? JSON.stringify(obj.raw) : null;
  if (obj.kind === 'spinner' && before.kind === 'spinner' && obj.endTime !== before.endTime) patch.endTime = obj.endTime;
  if (obj.kind === 'slider' && before.kind === 'slider') {
    if (obj.spanCount !== before.spanCount) patch.spanCount = obj.spanCount;
    if (obj.pixelLength !== before.pixelLength) patch.pixelLength = obj.pixelLength;
    if (changed(obj.curvePoints, before.curvePoints)) patch.curvePoints = structuredClone(obj.curvePoints);
    if (obj.edgeSounds !== before.edgeSounds) obj.edgeSounds.forEach((flags, index) => {
      if (changed(flags, before.edgeSounds[index])) (patch.edgeSoundPatches ??= []).push({ index, flags: { ...flags } });
    });
    if (obj.edgeSets !== before.edgeSets) obj.edgeSets.forEach((sets, index) => {
      if (changed(sets, before.edgeSets[index])) (patch.edgeSetPatches ??= []).push({ index, sets: { ...sets } });
    });
  }
  return Object.keys(patch).length > 1 ? patch : null;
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

  if (events.some(e => e.type === 'objects-removed' && !e.objects.length)) {
    return { op: null, nextSampleFiles: structuredClone(beatmap.data.sampleFiles) };
  }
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
      case 'objects-updated': {
        const patches = event.before.flatMap(before => {
          const obj = beatmap.getObject(before.id);
          const patch = obj && diffObject(before, obj);
          return patch ? [patch] : [];
        });
        if (patches.length) ops.push({ kind: 'patch-objects', patches });
        break;
      }
      case 'control-points-changed': {
        const { added, updated, removedIds, orderedIds } = event;
        // Capture final slots once per batch, independent of command or event order.
        const slots = new Map<string, number>();
        if (added.length || orderedIds?.size) {
          const rows = beatmap.controlPoints.rows;
          for (let i = 0, start = 0; i < rows.length; i++) {
            if (i && compareTimingPoints(rows[i - 1], rows[i]) !== 0) start = i;
            if (i !== start || (i + 1 < rows.length && compareTimingPoints(rows[i], rows[i + 1]) === 0)) {
              slots.set(rows[i].id!, i - start);
            }
          }
        }
        const anchor = (id: string) => slots.has(id) ? { slot: slots.get(id) } : {};
        if (added.length || updated.length || removedIds.length) ops.push({ kind: 'patch-timing-points', patch: {
          ...(added.length && { add: added.map(row => ({ ...row, ...anchor(row.id!) })) }),
          ...(updated.length && { update: updated.map(after => ({
            id: after.id!, after: { ...after }, ...(orderedIds?.has(after.id!) ? anchor(after.id!) : {}),
          })) }),
          ...(removedIds.length && { remove: removedIds.slice() }),
        } });
        break;
      }
      case 'bookmarks-changed': {
        const prev = new Set(event.before), next = new Set(beatmap.data.editor.bookmarks);
        const add = [...next].filter(ms => !prev.has(ms)), remove = [...prev].filter(ms => !next.has(ms));
        if (add.length || remove.length) ops.push({ kind: 'patch-bookmarks', ...(add.length && { add }), ...(remove.length && { remove }) });
        break;
      }
      case 'sample-files-changed': {
        if (nextSampleFiles !== prevSampleFiles) break;
        const current = beatmap.data.sampleFiles;
        const touched = new Set(event.changedKeys);
        const keys = new Set([...Object.keys(prevSampleFiles), ...Object.keys(current), ...touched]);
        for (const key of keys) {
          if (sameSampleSource(prevSampleFiles[key], current[key]) && (current[key] || !touched.has(key))) continue;
          const src = current[key] ?? null;
          // 协议每条 op 仅有一个 asset，多个字节引用随同一个 batch 提交。
          const names = src ? new Set(collectEmbeddedFilenames(src)) : [];
          const assets = [...names].map(name => resolveEmbeddedAsset?.(name)).filter(asset => asset !== undefined);
          for (const asset of assets.length ? assets : [undefined]) {
            ops.push({ kind: 'set-sample-file', key, source: structuredClone(src),
              ...(src ? {} : { unmounted: !!beatmap.data.unmountedSampleKeys?.includes(key) }), ...(asset ? { asset: { ...asset } } : {}) });
          }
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
  if (!isValidLiveOp(op)) return;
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
    case 'patch-objects':
      beatmap.applyPatchedObjects(op.patches.flatMap(patch => {
        const cur = beatmap.getObject(patch.id);
        return cur ? [patchedHitObject(cur, patch)] : [];
      }));
      break;
    case 'patch-timing-points':
      if (op.patch.add?.some(r => r.slot !== undefined) || op.patch.update?.some(r => r.slot !== undefined)) {
        // Replacement accounts for rows still present in the model.
        for (const id of op.patch.remove ?? []) {
          if (!beatmap.getTimingPointById(id)) beatmap.recordRemoteTimingRemoval(id);
        }
        beatmap.replaceTimingPoints(patchedTimingPoints(beatmap.data.timingPoints, op.patch));
        break;
      }
      for (const id of op.patch.remove ?? []) beatmap.recordRemoteTimingRemoval(id);
      for (const { id, after } of op.patch.update ?? []) beatmap.updateTimingPointById(id, normalizeLiveTimingPoint({ ...after }));
      for (const row of op.patch.add ?? []) {
        if (!beatmap.getTimingPointById(row.id!)) beatmap.addTimingPoint(normalizeLiveTimingPoint({ ...row }));
      }
      break;
    case 'patch-bookmarks':
      beatmap.setBookmarks(patchedBookmarks(beatmap.data.editor.bookmarks, op));
      break;
    case 'set-sample-file':
      beatmap.setSampleFile(op.key.toLowerCase(), op.source, { recordUnmounted: op.unmounted });
      if (op.asset) onNewEmbeddedAsset?.(op.asset);
      break;
    case 'set-general': beatmap.replaceGeneralSettings(structuredClone(op.general)); break;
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
