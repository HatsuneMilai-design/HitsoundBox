import {
  collectEmbeddedFilenames,
  combineSampleSources,
  layersOfSampleSource,
  MAX_COMPOSITE_SAMPLE_LAYERS,
  removeCompositeLayer,
  sameSampleSource,
} from './compositeSamples';
import type { DifficultySet } from '../beatmap/difficultySet';
import type { BeatmapSampleSource, EditorBeatmapData, SampleSetName } from '../beatmap/types';
import type { ProjectAssetStore } from '../persistence/localStore';
import { SetSampleFileCommand, type EditorCommand } from '../history/commands';
import { samplePathKey } from '../import/fileNames';
import { entryKeyExtension } from './addSample';
import {
  BEATMAP_SAMPLE_NAMES,
  parseSampleFileKey,
  sampleFileKey,
  storyboardSampleFilename,
  type BeatmapSampleName,
} from './beatmapSamples';
import { SAMPLE_GROUP_BANKS, type SampleGroup } from './sampleGroups';

export const BEATMAP_SAMPLE_DRAG_TYPE = 'application/x-hsb-beatmap-sample';
export const DRAG_THRESHOLD_PX = 6;

export interface CompositeTrayPosition {
  left: number;
  top: number;
  placement: 'bottom' | 'top';
}

export function computeCompositeTrayPosition(
  triggerRect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom' | 'width'>,
  traySize: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
  gap = 4,
): CompositeTrayPosition {
  const width = Math.max(0, traySize.width);
  const height = Math.max(0, traySize.height);
  const maxLeft = Math.max(margin, viewport.width - width - margin);
  const centeredLeft = triggerRect.left + triggerRect.width / 2 - width / 2;
  const left = Math.min(Math.max(margin, centeredLeft), maxLeft);

  const spaceBelow = viewport.height - triggerRect.bottom - gap - margin;
  const spaceAbove = triggerRect.top - gap - margin;
  const openAbove = height > spaceBelow && spaceAbove > spaceBelow;
  const rawTop = openAbove ? triggerRect.top - gap - height : triggerRect.bottom + gap;
  const maxTop = Math.max(margin, viewport.height - height - margin);
  const top = Math.min(Math.max(margin, rawTop), maxTop);

  return { left: Math.round(left), top: Math.round(top), placement: openAbove ? 'top' : 'bottom' };
}

export interface DragPillPosition {
  left: number;
  top: number;
  flippedX: boolean;
  flippedY: boolean;
}

export function computeDragPillPosition(
  pointer: { x: number; y: number },
  pillSize: { width: number; height: number },
  viewport: { width: number; height: number },
  offset = 12,
  margin = 8,
): DragPillPosition {
  const width = Math.max(0, pillSize.width);
  const height = Math.max(0, pillSize.height);
  if (viewport.width <= 0 || viewport.height <= 0) {
    return {
      left: Math.round(pointer.x + offset),
      top: Math.round(pointer.y + offset),
      flippedX: false,
      flippedY: false,
    };
  }

  const defaultLeft = pointer.x + offset;
  const flippedX = defaultLeft + width + margin > viewport.width;
  const rawLeft = flippedX ? pointer.x - offset - width : defaultLeft;
  const maxLeft = Math.max(margin, viewport.width - width - margin);
  const left = Math.min(Math.max(margin, rawLeft), maxLeft);

  const defaultTop = pointer.y + offset;
  const flippedY = defaultTop + height + margin > viewport.height;
  const rawTop = flippedY ? pointer.y - offset - height : defaultTop;
  const maxTop = Math.max(margin, viewport.height - height - margin);
  const top = Math.min(Math.max(margin, rawTop), maxTop);

  return {
    left: Math.round(left),
    top: Math.round(top),
    flippedX,
    flippedY,
  };
}

export type SampleTransferMode = 'move' | 'copy';

export type SampleTransferTarget =
  | { kind: 'cell'; bank: SampleSetName; name: BeatmapSampleName; index: number }
  | { kind: 'group'; index: number };

export interface SampleTransferPlan {
  sourceKey: string;
  dstKey: string;
  mode: SampleTransferMode;
  srcSource: BeatmapSampleSource;
  nextSource: BeatmapSampleSource;
  replaced: boolean;
  ops: EditorCommand[];
}

export function encodeBeatmapSampleDrag(sourceKey: string): string {
  return JSON.stringify({ sourceKey });
}

export function decodeBeatmapSampleDrag(raw: string): string | null {
  try {
    const payload: unknown = JSON.parse(raw);
    if (typeof payload !== 'object' || payload === null || !('sourceKey' in payload)) return null;
    const { sourceKey } = payload;
    return typeof sourceKey === 'string' && sourceKey.trim().length > 0 ? sourceKey : null;
  } catch {
    return null;
  }
}

export function resolveSampleTransferTarget(sourceKey: string, target: SampleTransferTarget, allowSameKey = false): string | null {
  if (!Number.isSafeInteger(target.index) || target.index < 1) return null;
  const slot = target.kind === 'cell' ? target : parseSampleFileKey(sourceKey);
  if (!slot) return null;
  const dstKey = sampleFileKey(slot.bank, slot.name, target.index);
  return !allowSameKey && dstKey === sourceKey ? null : dstKey;
}

export function buildTransferredFilename(dstKey: string, sourceFilename: string): string {
  const basename = sourceFilename.slice(Math.max(sourceFilename.lastIndexOf('/'), sourceFilename.lastIndexOf('\\')) + 1);
  const dot = basename.lastIndexOf('.');
  const ext = dot > 0 && dot < basename.length - 1 ? basename.slice(dot).toLowerCase() : '.wav';
  return dstKey + ext;
}

export function formatEmbeddedDisplayFilename(filename: string): string {
  return filename.replace(/(?<=.)__(?:[2-9]|[1-9]\d+)(?=\.[^./\\]+$|$)/, '');
}

export function buildCollisionSafeTransferredFilename(
  dstKey: string,
  sourceFilename: string,
  data: EditorBeatmapData,
  extraUsedFilenames: readonly string[] = [],
  replacedEntries?: Readonly<Record<string, BeatmapSampleSource | null>>,
): string {
  const candidate = buildTransferredFilename(dstKey, sourceFilename);
  const usedNames = new Set(extraUsedFilenames.map(samplePathKey));
  for (const obj of data.hitObjects) {
    if (obj.hitSample?.rawFilename) usedNames.add(samplePathKey(obj.hitSample.rawFilename));
  }
  for (const [k, source] of Object.entries(data.sampleFiles)) {
    if (k === dstKey) continue;
    const remaining = replacedEntries && Object.hasOwn(replacedEntries, k) ? replacedEntries[k] : source;
    if (remaining === null) continue;
    for (const filename of collectEmbeddedFilenames(remaining)) usedNames.add(samplePathKey(filename));
  }
  if (!usedNames.has(samplePathKey(candidate))) return candidate;
  const dot = candidate.lastIndexOf('.');
  const stem = dot > 0 ? candidate.slice(0, dot) : candidate;
  const ext = dot > 0 ? candidate.slice(dot) : '.wav';
  let suffix = 2;
  let unique = `${stem}__${suffix}${ext}`;
  while (usedNames.has(samplePathKey(unique))) {
    suffix += 1;
    unique = `${stem}__${suffix}${ext}`;
  }
  return unique;
}

export function buildSampleTransferOps(
  data: EditorBeatmapData,
  sourceKey: string,
  target: SampleTransferTarget,
  mode: SampleTransferMode,
): SampleTransferPlan | null {
  const plan = buildCompositeTransferOps(data, { kind: 'cell-key', sourceKey }, target, mode, 'replace');
  if (!plan) return null;
  const { dstKey, nextSource, replaced, ops } = plan;
  return { sourceKey, dstKey, mode, srcSource: data.sampleFiles[sourceKey], nextSource, replaced, ops };
}

export type SampleDragSource =
  | { kind: 'cell-key'; sourceKey: string }
  | { kind: 'composite-layer'; sourceKey: string; layerIndex: number; label?: string; expectedSource?: BeatmapSampleSource }
  | { kind: 'stashed'; stashId: string; originKey: string; source: BeatmapSampleSource; label?: string }
  | { kind: 'library'; entryKey: string };
export type SampleTransferAction = 'replace' | 'combine';

export function buildCompositeTransferOps(
  data: EditorBeatmapData,
  source: SampleDragSource,
  target: SampleTransferTarget,
  mode: SampleTransferMode,
  action: SampleTransferAction,
  extraUsedFilenames?: readonly string[],
): {
  dstKey: string;
  nextSource: BeatmapSampleSource;
  replaced: boolean;
  replacedSource?: BeatmapSampleSource;
  combined: boolean;
  truncated: boolean;
  ops: EditorCommand[];
  needsEmbeddedCopyFromKey?: string;
  needsEmbeddedCopyFromFilename?: string;
  needsLibraryEntryKey?: string;
  libraryEmbeddedFilename?: string;
  deleteEmbeddedSourceFilename?: string;
} | null {
  const fromCell = source.kind === 'cell-key' || source.kind === 'composite-layer';
  const fromStash = source.kind === 'stashed';
  if (target.kind === 'group' && !fromCell && !fromStash) return null;
  const srcKey = fromCell ? source.sourceKey : fromStash ? source.originKey : '';
  const dstKey = resolveSampleTransferTarget(srcKey, target, fromStash);
  if (!dstKey) return null;

  const parent = fromCell && Object.hasOwn(data.sampleFiles, srcKey) ? data.sampleFiles[srcKey] : null;
  const prev = data.sampleFiles[dstKey] ?? null;
  const existing: BeatmapSampleSource | null = prev;
  const isCombine = action === 'combine' && existing !== null;
  let libraryEntryKey: string | undefined;
  let libraryEmbeddedFilename: string | undefined;
  let srcSource: BeatmapSampleSource;
  let remainingSource: BeatmapSampleSource | null = null;
  if (fromCell) {
    if (!parent) return null;
    if (source.kind === 'composite-layer') {
      const { layerIndex } = source;
      if (parent.kind !== 'composite' || !Number.isSafeInteger(layerIndex) ||
          layerIndex < 0 || layerIndex >= parent.layers.length) return null;
      if (source.expectedSource && !sameSampleSource(parent, source.expectedSource)) return null;
      srcSource = parent.layers[layerIndex];
      remainingSource = removeCompositeLayer(parent, layerIndex);
    } else {
      srcSource = parent;
    }
  } else if (fromStash) {
    srcSource = structuredClone(source.source);
  } else {
    const rawFilename = `${dstKey}${entryKeyExtension(source.entryKey)}`;
    // 防重名检查会跳过目标格，叠加时要保留该格已有层的文件名。
    const usedExtras = isCombine
      ? [...(extraUsedFilenames ?? []), ...collectEmbeddedFilenames(existing)]
      : extraUsedFilenames;
    const filename = buildCollisionSafeTransferredFilename(dstKey, rawFilename, data, usedExtras, undefined);
    srcSource = { kind: 'embedded', filename };
    libraryEntryKey = source.entryKey;
    libraryEmbeddedFilename = filename;
  }

  if (isCombine) {
    const existingLayerCount = layersOfSampleSource(existing).length;
    const incomingLayerCount = layersOfSampleSource(srcSource).length;
    // A move removes the source, so every incoming layer must fit.
    if (existingLayerCount >= MAX_COMPOSITE_SAMPLE_LAYERS ||
        (mode === 'move' && (fromCell || fromStash) && existingLayerCount + incomingLayerCount > MAX_COMPOSITE_SAMPLE_LAYERS)) {
      return {
        dstKey,
        nextSource: structuredClone(existing),
        replaced: false,
        combined: false,
        truncated: true,
        ops: [],
      };
    }
  }
  const mix = isCombine ? combineSampleSources(existing, srcSource) : null;
  let nextSource = mix?.source ?? structuredClone(srcSource);
  let copyFrom: string | undefined;
  let deleteSource: string | undefined;
  if (!isCombine && srcSource.kind === 'embedded' && source.kind !== 'library') {
    const filename = buildCollisionSafeTransferredFilename(
      dstKey, srcSource.filename, data, extraUsedFilenames,
      parent && mode === 'move' ? { [srcKey]: remainingSource } : undefined,
    );
    // 只有原名正好对应目标且未被其他格或暂存项占用，才可直接挂回。
    const reuse = (fromStash || (fromCell && mode === 'move')) &&
      filename === buildTransferredFilename(dstKey, srcSource.filename) &&
      filename.toLowerCase() === srcSource.filename.toLowerCase();
    if (!reuse) {
      copyFrom = srcSource.filename;
      nextSource = { kind: 'embedded', filename };
      if (mode === 'move' && (fromCell || fromStash) && samplePathKey(filename) !== samplePathKey(srcSource.filename)) {
        const srcPathKey = samplePathKey(srcSource.filename);
        const usedAfterMove = new Set((extraUsedFilenames ?? []).map(samplePathKey));
        for (const [k, existingSource] of Object.entries(data.sampleFiles)) {
          if (k === dstKey) continue;
          const remaining = fromCell && k === srcKey ? remainingSource : existingSource;
          if (!remaining) continue;
          for (const usedName of collectEmbeddedFilenames(remaining)) usedAfterMove.add(samplePathKey(usedName));
        }
        for (const obj of data.hitObjects) {
          if (obj.hitSample?.rawFilename) usedAfterMove.add(samplePathKey(obj.hitSample.rawFilename));
        }
        for (const sbPath of collectStoryboardSamplePathKeys(data.raw)) usedAfterMove.add(sbPath);
        if (!usedAfterMove.has(srcPathKey)) {
          deleteSource = srcSource.filename;
        }
      }
    }
  }

  const ops: EditorCommand[] = [];
  if (parent && mode === 'move') ops.push(new SetSampleFileCommand(srcKey, parent, remainingSource));
  ops.push(new SetSampleFileCommand(dstKey, prev, nextSource));
  return {
    dstKey, nextSource, replaced: action === 'replace' && prev !== null, combined: !!mix,
    truncated: mix?.truncated ?? false, ops,
    ...(action === 'replace' && prev !== null ? { replacedSource: structuredClone(prev) } : {}),
    ...(copyFrom && fromCell ? { needsEmbeddedCopyFromKey: srcKey } : {}),
    ...(copyFrom ? { needsEmbeddedCopyFromFilename: copyFrom } : {}),
    ...(libraryEntryKey ? { needsLibraryEntryKey: libraryEntryKey, libraryEmbeddedFilename } : {}),
    ...(deleteSource ? { deleteEmbeddedSourceFilename: deleteSource } : {}),
  };
}

export function nextNewSampleIndex(
  groups: readonly SampleGroup[],
  reservedIndices: readonly number[] = [],
): number {
  return Math.max(1, ...groups.map(group => group.index), ...reservedIndices) + 1;
}

export function exceedsDragThreshold(startX: number, startY: number, x: number, y: number): boolean {
  return Math.hypot(x - startX, y - startY) >= DRAG_THRESHOLD_PX;
}

export interface ResolvedDropHit {
  target: SampleTransferTarget;
  targetId: string;
}

export function resolveDropHitAtPoint(sourceKey: string, x: number, y: number, allowSameKey = false): ResolvedDropHit | null {
  if (typeof document === 'undefined' || typeof document.elementsFromPoint !== 'function') return null;
  for (const el of document.elementsFromPoint(x, y)) {
    const cellAttr = el.getAttribute?.('data-bs-drop-cell');
    if (cellAttr) {
      const parts = cellAttr.split('|');
      if (parts.length === 3) {
        const index = Number(parts[0]);
        const bank = parts[1] as SampleSetName;
        const name = parts[2] as BeatmapSampleName;
        if (
          Number.isFinite(index) &&
          SAMPLE_GROUP_BANKS.includes(bank) &&
          BEATMAP_SAMPLE_NAMES.includes(name)
        ) {
          const target: SampleTransferTarget = { kind: 'cell', bank, name, index };
          if (resolveSampleTransferTarget(sourceKey, target, allowSameKey)) {
            return { target, targetId: `cell-${index}-${bank}-${name}` };
          }
        }
      }
    }
    const groupAttr = el.getAttribute?.('data-bs-drop-group');
    if (groupAttr) {
      const sep = groupAttr.indexOf('|');
      if (sep > 0) {
        const index = Number(groupAttr.slice(0, sep));
        const targetId = groupAttr.slice(sep + 1);
        if (Number.isFinite(index) && targetId) {
          const target: SampleTransferTarget = { kind: 'group', index };
          if (resolveSampleTransferTarget(sourceKey, target, allowSameKey)) {
            return { target, targetId };
          }
        }
      }
    }
  }
  return null;
}

export function collectStoryboardSamplePathKeys(raw: EditorBeatmapData['raw']): Set<string> {
  const keys = new Set<string>();
  for (const { line } of raw?.extraLines.Events ?? []) {
    const filename = storyboardSampleFilename(line);
    if (filename) keys.add(samplePathKey(filename));
  }
  return keys;
}

export async function canRemoveEmbeddedSampleInSiblings(
  assets: Pick<ProjectAssetStore, 'loadDifficulty'>,
  projectId: string | null,
  set: Pick<DifficultySet, 'currentId' | 'entries'> | null,
  name: string,
): Promise<boolean> {
  if (!projectId || !set || set.entries.length <= 1) return true;
  const targetPath = samplePathKey(name);
  for (const entry of set.entries) {
    if (entry.id === set.currentId) continue;
    const stored = await assets.loadDifficulty(projectId, entry.id);
    if (!stored) return false;
    if (stored.kind === 'beatmap') {
      // sampleFiles 由谱面集共用，兄弟难度快照可能过期，只检查该难度的显式引用。
      if (collectStoryboardSamplePathKeys(stored.beatmap.raw).has(targetPath)) return false;
      for (const obj of stored.beatmap.hitObjects) {
        if (obj.hitSample?.rawFilename && samplePathKey(obj.hitSample.rawFilename) === targetPath) return false;
      }
    } else if (stored.text.replaceAll('\\', '/').toLowerCase().includes(targetPath)) {
      return false;
    }
  }
  return true;
}

export function collectUnreferencedEmbeddedFilenamesForRemoval(
  data: EditorBeatmapData,
  removedSource: BeatmapSampleSource,
  options?: {
    removedKey?: string;
    remainingStashed?: readonly { source: BeatmapSampleSource }[];
    embeddedNames?: readonly string[];
  },
): string[] {
  const candidates = collectEmbeddedFilenames(removedSource);
  if (!candidates.length) return [];
  const stillUsed = collectStoryboardSamplePathKeys(data.raw);
  const keep = (source: BeatmapSampleSource) => {
    for (const name of collectEmbeddedFilenames(source)) stillUsed.add(samplePathKey(name));
  };
  for (const [key, source] of Object.entries(data.sampleFiles)) {
    if (key !== options?.removedKey) keep(source);
  }
  for (const item of options?.remainingStashed ?? []) keep(item.source);
  for (const obj of data.hitObjects) {
    if (obj.hitSample?.rawFilename) stillUsed.add(samplePathKey(obj.hitSample.rawFilename));
  }
  const embeddedNames = options?.embeddedNames ?? [];
  const result = new Map<string, string>();
  for (const name of candidates) {
    const key = samplePathKey(name);
    if (stillUsed.has(key)) continue;
    const exact = embeddedNames.find(n => n === name);
    if (exact || !result.has(key)) {
      result.set(key, exact ?? embeddedNames.find(n => samplePathKey(n) === key) ?? name);
    }
  }
  return [...result.values()];
}

interface EmbeddedDelete {
  assets: ProjectAssetStore;
  current(): {
    projectId: string | null;
    difficultyId: string | null;
    serial: number;
    valid: boolean;
    data: EditorBeatmapData;
  };
  dstKey?: string;
  filenames: readonly string[];
  canRemoveSource?(filename: string): Promise<boolean>;
  urlFor?(name: string): string | undefined;
  preview(filename: string, blob: Blob | null, forward: boolean): void;
  commit(command: EditorCommand): void;
  report(error: unknown): void;
}

export async function commitEmbeddedDelete(edit: EmbeddedDelete): Promise<void> {
  const { assets, current, dstKey, urlFor, report } = edit;
  const { projectId, difficultyId, serial, data } = current();
  const target = dstKey === undefined ? undefined : data.sampleFiles[dstKey];
  const snapshot = structuredClone(target);
  const pending = projectId !== null && replayChains.get(assets)?.get(projectId);
  if (pending) await pending.catch(() => {});
  const files = edit.filenames.map(name => ({
    name, url: urlFor?.(name), blob: null as Blob | null,
    expected: projectId === null ? 0 : assets.embeddedVersion(projectId, name),
  }));
  const owns = () => {
    const now = current();
    return now.valid && now.projectId === projectId && now.difficultyId === difficultyId &&
      now.serial === serial && now.data === data &&
      (dstKey === undefined || (data.sampleFiles[dstKey] === target && sameSampleSource(target, snapshot))) &&
      files.every(({ name, url, expected }) => urlFor?.(name) === url &&
        (projectId === null || assets.embeddedVersion(projectId, name) === expected));
  };
  if (!owns()) return;
  const removable: typeof files = [];
  for (const file of files) {
    if (projectId !== null && edit.canRemoveSource) {
      let allowed = false;
      try { allowed = await edit.canRemoveSource(file.name); } catch { /* Keep uncertain sibling references. */ }
      if (!owns()) return;
      if (!allowed) continue;
    }
    removable.push(file);
  }
  const label = '移除内嵌音效字节';
  if (!removable.length) {
    edit.commit({ label, do: () => {}, undo: () => {} });
    return;
  }

  // Read every undo payload before deleting the first layer.
  for (const file of removable) {
    if (projectId !== null) {
      file.blob = await assets.loadEmbeddedSample(projectId, file.name);
      if (!owns()) return;
    }
    if (!file.blob && file.url) {
      try {
        const response = await fetch(file.url);
        if (!owns()) return;
        if (!response.ok) throw new Error(`读取音效字节失败：${file.name}`);
        file.blob = await response.blob();
      } catch (error) {
        if (projectId !== null) throw error;
      }
      if (!owns()) return;
    }
  }

  if (projectId === null) {
    const preview = (forward: boolean) => {
      for (const file of removable) edit.preview(file.name, forward ? null : file.blob, forward);
    };
    edit.commit({ label, do: () => preview(true), undo: () => preview(false) });
    return;
  }

  const owned = ownedMapFor(assets);
  const version = (name: string) => assets.embeddedVersion(projectId, name);
  const isOwned = (name: string) => version(name) === owned.get(ownedKey(projectId, name));
  const markOwnedVersion = (name: string) => owned.set(ownedKey(projectId, name), version(name));
  const deleted: typeof files = [];
  const rollback = async () => {
    for (const { name, blob, expected } of deleted) {
      if (!blob || version(name) !== expected) continue;
      const restore = assets.saveEmbeddedSample(projectId, name, blob);
      if (owned.get(ownedKey(projectId, name)) === expected - 1) markOwnedVersion(name);
      await restore.catch(report);
    }
  };
  try {
    for (const file of removable) {
      const deletion = assets.deleteEmbeddedSample(projectId, file.name);
      file.expected++;
      // A write can reject after removing the bytes. Rollback checks the version first.
      deleted.push(file);
      await deletion;
      if (!owns()) {
        await rollback();
        return;
      }
    }
  } catch (error) {
    await rollback();
    throw error;
  }
  for (const file of deleted) markOwnedVersion(file.name);

  let initial = true;
  const replay = (forward: boolean) => {
    if (!initial && edit.current().projectId !== projectId) return;
    const active = deleted.filter(file => isOwned(file.name));
    const shouldWrite = !initial && active.length > 0;
    initial = false;
    // Publish before enqueueReplay, which can start the first write synchronously.
    for (const file of active) edit.preview(file.name, forward ? null : file.blob, forward);
    if (shouldWrite) {
      void enqueueReplay(assets, projectId, async () => {
        let firstError: unknown;
        for (const { name, blob } of active) {
          if (!isOwned(name)) continue;
          try {
            const write = forward || !blob
              ? assets.deleteEmbeddedSample(projectId, name)
              : assets.saveEmbeddedSample(projectId, name, blob);
            markOwnedVersion(name);
            await write;
          } catch (error) {
            firstError ??= error;
            if (isOwned(name)) edit.preview(name, forward ? blob : null, !forward);
          }
        }
        if (firstError !== undefined) report(firstError);
      }).catch(report);
    }
  };
  edit.commit({ label, do: () => replay(true), undo: () => replay(false) });
}

interface CommittedEmbeddedEdit {
  projectId: string;
  filename: string;
  version: number;
  previous: Blob | null;
  removedSource?: { filename: string; blob: Blob | null; version: number };
  onVersionChange?(listener: (version: number) => void): void;
}

interface EmbeddedEdit {
  assets: ProjectAssetStore;
  current(): {
    projectId: string;
    difficultyId: string | null;
    serial: number;
    valid: boolean;
    data: EditorBeatmapData;
  };
  sourceKey?: string;
  sourceFilename?: string;
  removeSourceFilename?: string;
  canRemoveSource?(filename: string): Promise<boolean>;
  localFile?: Blob;
  loadBlob?: () => Promise<Blob>;
  dstKey: string;
  filename: string;
  urlFor?(name: string): string | undefined;
  prepareLive?(blob: Blob, owns: () => boolean): Promise<((forward: boolean, committed: CommittedEmbeddedEdit) => void) | undefined>;
  preview(blob: Blob | null, forward: boolean): void;
  previewRemoveSource?(blob: Blob | null, forward: boolean): void;
  commit(command: EditorCommand): void;
  report(error: unknown): void;
}

const replayChains = new WeakMap<ProjectAssetStore, Map<string, Promise<void>>>();
const ownedEmbeddedVersions = new WeakMap<ProjectAssetStore, Map<string, number>>();

function ownedMapFor(assets: ProjectAssetStore): Map<string, number> {
  let map = ownedEmbeddedVersions.get(assets);
  if (!map) {
    map = new Map();
    ownedEmbeddedVersions.set(assets, map);
  }
  return map;
}

function ownedKey(projectId: string, filename: string): string {
  return `${projectId}|${filename}`;
}

function enqueueReplay(assets: ProjectAssetStore, projectId: string, task: () => Promise<void>): Promise<void> {
  let perProject = replayChains.get(assets);
  if (!perProject) {
    perProject = new Map();
    replayChains.set(assets, perProject);
  }
  const prev = perProject.get(projectId);
  const next = prev ? prev.then(task, task) : task();
  perProject.set(projectId, next);
  return next.finally(() => {
    if (perProject.get(projectId) === next) perProject.delete(projectId);
  });
}

/** Keep byte history in the same transaction as the sample table and any object edits. */
export async function commitEmbeddedEdit(edit: EmbeddedEdit): Promise<void> {
  const { assets, current, sourceKey, dstKey, filename, localFile, urlFor, preview, previewRemoveSource, report } = edit;
  const { projectId, difficultyId, serial, data } = current();
  const pendingReplay = replayChains.get(assets)?.get(projectId);
  if (pendingReplay) await pendingReplay.catch(() => {});
  const source = sourceKey ? data.sampleFiles[sourceKey] : null;
  const target = data.sampleFiles[dstKey];
  const sourceValue = structuredClone(source);
  const targetValue = structuredClone(target);
  const sourceName = edit.sourceFilename ?? (source?.kind === 'embedded' ? source.filename : null);
  const sourceUrl = sourceName ? urlFor?.(sourceName) : undefined;
  const targetUrl = urlFor?.(filename);
  let removeSourceName =
    edit.removeSourceFilename && samplePathKey(edit.removeSourceFilename) !== samplePathKey(filename)
      ? edit.removeSourceFilename
      : undefined;
  const removeSourceSameAsSource = Boolean(
    removeSourceName && sourceName && removeSourceName === sourceName,
  );
  const sourceVersion = sourceName && assets.embeddedVersion(projectId, sourceName);
  const version = () => assets.embeddedVersion(projectId, filename);
  let expected = version();
  let expectedRemove = removeSourceName ? assets.embeddedVersion(projectId, removeSourceName) : 0;
  const owned = ownedMapFor(assets);
  const markOwnedVersion = (name: string, ver: number) => {
    owned.set(ownedKey(projectId, name), ver);
  };
  const isRemoveOwned = () => Boolean(
    removeSourceName && assets.embeddedVersion(projectId, removeSourceName) === owned.get(ownedKey(projectId, removeSourceName)),
  );
  const owns = () => {
    const now = current();
    return now.valid && now.projectId === projectId && now.difficultyId === difficultyId &&
      now.serial === serial && now.data === data && data.sampleFiles[dstKey] === target &&
      sameSampleSource(target, targetValue) && (!sourceKey || (data.sampleFiles[sourceKey] === source &&
        sameSampleSource(source, sourceValue))) && version() === expected &&
      (!removeSourceName || assets.embeddedVersion(projectId, removeSourceName) === expectedRemove) &&
      urlFor?.(filename) === targetUrl && (!sourceName || (urlFor?.(sourceName) === sourceUrl &&
        (sourceName === filename || removeSourceSameAsSource ||
          assets.embeddedVersion(projectId, sourceName) === sourceVersion)));
  };
  const read = async (name: string, url?: string) => {
    const stored = await assets.loadEmbeddedSample(projectId, name);
    if (!owns() || stored || !url) return stored;
    const response = await fetch(url);
    if (!owns()) return null;
    if (!response.ok) throw new Error(`读取音效字节失败：${name}`);
    return response.blob();
  };
  if (!owns()) return;
  const next = localFile ?? (edit.loadBlob ? await edit.loadBlob() : (sourceName && await read(sourceName, sourceUrl)));
  if (!owns()) return;
  if (!next || next.size <= 0) throw new Error(`读取音效字节失败：${sourceName ?? filename}`);
  const previous = await read(filename, targetUrl);
  if (!owns()) return;
  if (removeSourceName && edit.canRemoveSource) {
    const allowed = await edit.canRemoveSource(removeSourceName).catch(() => false);
    if (!owns()) return;
    if (!allowed) removeSourceName = undefined;
  }
  const removedBlob = removeSourceName
    ? (removeSourceSameAsSource ? next : await read(removeSourceName, urlFor?.(removeSourceName)))
    : null;
  if (!owns()) return;
  const publish = await edit.prepareLive?.(next, owns);
  if (!owns()) return;
  if (edit.prepareLive && !publish) throw new Error('直播音效上传失败');

  const write = (blob: Blob | null) => blob
    ? assets.saveEmbeddedSample(projectId, filename, blob)
    : assets.deleteEmbeddedSample(projectId, filename);
  const writeRemove = (blob: Blob | null) => {
    if (!removeSourceName) return Promise.resolve();
    return blob
      ? assets.saveEmbeddedSample(projectId, removeSourceName, blob)
      : assets.deleteEmbeddedSample(projectId, removeSourceName);
  };
  const save = write(next);
  expected++;
  await save;
  if (!owns()) {
    // A newer writer owns its bytes. Never undo its write during cancellation.
    if (version() === expected) await write(previous);
    return;
  }
  markOwnedVersion(filename, expected);
  if (removeSourceName) {
    try {
      const del = writeRemove(null);
      expectedRemove++;
      await del;
    } catch (err) {
      if (version() === expected) await write(previous).catch(() => {});
      throw err;
    }
    if (!owns()) {
      if (version() === expected) await write(previous).catch(() => {});
      if (assets.embeddedVersion(projectId, removeSourceName) === expectedRemove) {
        await writeRemove(removedBlob).catch(() => {});
      }
      return;
    }
    markOwnedVersion(removeSourceName, expectedRemove);
  }

  let initial = true;
  let activeReplays = 0;
  let lastScheduledRemoveOwned = false;
  const replay = (forward: boolean) => {
    if (!initial && current().projectId !== projectId) return;
    const blob = forward ? next : previous;
    let versionListener: ((version: number) => void) | undefined;
    const setVersion = (nextVersion: number) => {
      expected = nextVersion;
      committed.version = nextVersion;
      versionListener?.(nextVersion);
    };
    const committed: CommittedEmbeddedEdit = {
      projectId,
      filename,
      version: expected,
      previous,
      ...(removeSourceName ? { removedSource: { filename: removeSourceName, blob: removedBlob, version: expectedRemove } } : {}),
      onVersionChange: listener => { versionListener = listener; },
    };
    const removeOwnedNow = Boolean(
      removeSourceName &&
      (initial || isRemoveOwned() || (activeReplays > 0 && lastScheduledRemoveOwned)),
    );
    if (!initial) {
      if (removeSourceName) {
        activeReplays++;
        lastScheduledRemoveOwned = removeOwnedNow;
        void enqueueReplay(assets, projectId, async () => {
          const canTouchRemove = isRemoveOwned();
          if (forward) {
            const saveDst = write(next);
            const dstVer = version();
            setVersion(dstVer);
            markOwnedVersion(filename, dstVer);
            await saveDst;
            if (canTouchRemove && isRemoveOwned()) {
              const delSrc = writeRemove(null);
              const srcVer = assets.embeddedVersion(projectId, removeSourceName);
              expectedRemove = srcVer;
              if (committed.removedSource) committed.removedSource.version = srcVer;
              markOwnedVersion(removeSourceName, srcVer);
              await delSrc;
            }
          } else {
            if (canTouchRemove) {
              const restoreSrc = writeRemove(removedBlob);
              const srcVer = assets.embeddedVersion(projectId, removeSourceName);
              expectedRemove = srcVer;
              if (committed.removedSource) committed.removedSource.version = srcVer;
              markOwnedVersion(removeSourceName, srcVer);
              await restoreSrc;
            }
            const restoreDst = write(previous);
            const dstVer = version();
            setVersion(dstVer);
            markOwnedVersion(filename, dstVer);
            await restoreDst;
          }
        }).finally(() => { activeReplays--; }).catch(report);
      } else {
        void write(blob).catch(report);
        const dstVer = version();
        setVersion(dstVer);
        markOwnedVersion(filename, dstVer);
      }
    }
    initial = false;
    // Publishing can synchronously reject the edit and restore the old preview.
    preview(blob, forward);
    if (removeSourceName && removeOwnedNow) {
      previewRemoveSource?.(forward ? null : removedBlob, forward);
    }
    publish?.(forward, committed);
  };
  edit.commit({
    label: '替换内嵌音效字节',
    do: () => replay(true),
    undo: () => replay(false),
  });
}
