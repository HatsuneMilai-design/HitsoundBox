import {
  collectEmbeddedFilenames,
  combineSampleSources,
  layersOfSampleSource,
  MAX_COMPOSITE_SAMPLE_LAYERS,
  removeCompositeLayer,
  sameSampleSource,
} from './compositeSamples';
import type { BeatmapSampleSource, EditorBeatmapData, SampleSetName } from '../beatmap/types';
import type { ProjectAssetStore } from '../persistence/localStore';
import { SetSampleFileCommand, type EditorCommand } from '../history/commands';
import {
  BEATMAP_SAMPLE_NAMES,
  parseSampleFileKey,
  sampleFileKey,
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
  const usedNames = new Set(extraUsedFilenames.map(name => name.toLowerCase()));
  for (const [k, source] of Object.entries(data.sampleFiles)) {
    if (k === dstKey) continue;
    const remaining = replacedEntries && Object.hasOwn(replacedEntries, k) ? replacedEntries[k] : source;
    if (remaining === null) continue;
    for (const filename of collectEmbeddedFilenames(remaining)) usedNames.add(filename.toLowerCase());
  }
  if (!usedNames.has(candidate.toLowerCase())) return candidate;
  const dot = candidate.lastIndexOf('.');
  const stem = dot > 0 ? candidate.slice(0, dot) : candidate;
  const ext = dot > 0 ? candidate.slice(dot) : '.wav';
  let suffix = 2;
  let unique = `${stem}__${suffix}${ext}`;
  while (usedNames.has(unique.toLowerCase())) {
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
} | null {
  const fromCell = source.kind === 'cell-key' || source.kind === 'composite-layer';
  const fromStash = source.kind === 'stashed';
  if (target.kind === 'group' && !fromCell && !fromStash) return null;
  const srcKey = fromCell ? source.sourceKey : fromStash ? source.originKey : '';
  const dstKey = resolveSampleTransferTarget(srcKey, target, fromStash);
  if (!dstKey) return null;

  const parent = fromCell && Object.hasOwn(data.sampleFiles, srcKey) ? data.sampleFiles[srcKey] : null;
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
    srcSource = { kind: 'library', entryKey: source.entryKey };
  }

  const prev = data.sampleFiles[dstKey] ?? null;
  const existing: BeatmapSampleSource | null = prev;
  const isCombine = action === 'combine' && existing !== null;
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
  if (!isCombine && srcSource.kind === 'embedded') {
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
  };
}

export function nextNewSampleIndex(groups: readonly SampleGroup[]): number {
  return Math.max(1, ...groups.map(group => group.index)) + 1;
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

interface CommittedEmbeddedEdit {
  projectId: string;
  filename: string;
  version: number;
  previous: Blob | null;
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
  localFile?: Blob;
  dstKey: string;
  filename: string;
  urlFor?(name: string): string | undefined;
  prepareLive?(blob: Blob, owns: () => boolean): Promise<((forward: boolean, committed: CommittedEmbeddedEdit) => void) | undefined>;
  preview(blob: Blob | null, forward: boolean): void;
  commit(command: EditorCommand): void;
  report(error: unknown): void;
}

/** Keep byte history in the same transaction as the sample table and any object edits. */
export async function commitEmbeddedEdit(edit: EmbeddedEdit): Promise<void> {
  const { assets, current, sourceKey, dstKey, filename, localFile, urlFor, preview, report } = edit;
  const { projectId, difficultyId, serial, data } = current();
  const source = sourceKey ? data.sampleFiles[sourceKey] : null;
  const target = data.sampleFiles[dstKey];
  const sourceValue = structuredClone(source);
  const targetValue = structuredClone(target);
  const sourceName = edit.sourceFilename ?? (source?.kind === 'embedded' ? source.filename : null);
  const sourceUrl = sourceName ? urlFor?.(sourceName) : undefined;
  const targetUrl = urlFor?.(filename);
  const sourceVersion = sourceName && assets.embeddedVersion(projectId, sourceName);
  const version = () => assets.embeddedVersion(projectId, filename);
  let expected = version();
  const owns = () => {
    const now = current();
    return now.valid && now.projectId === projectId && now.difficultyId === difficultyId &&
      now.serial === serial && now.data === data && data.sampleFiles[dstKey] === target &&
      sameSampleSource(target, targetValue) && (!sourceKey || (data.sampleFiles[sourceKey] === source &&
        sameSampleSource(source, sourceValue))) && version() === expected &&
      urlFor?.(filename) === targetUrl && (!sourceName || (urlFor?.(sourceName) === sourceUrl &&
        (sourceName === filename || assets.embeddedVersion(projectId, sourceName) === sourceVersion)));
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
  const next = localFile ?? (sourceName && await read(sourceName, sourceUrl));
  if (!owns()) return;
  if (!next) throw new Error(`读取音效字节失败：${sourceName}`);
  const previous = await read(filename, targetUrl);
  if (!owns()) return;
  const publish = await edit.prepareLive?.(next, owns);
  if (!owns()) return;
  if (edit.prepareLive && !publish) throw new Error('直播音效上传失败');

  const write = (blob: Blob | null) => blob
    ? assets.saveEmbeddedSample(projectId, filename, blob)
    : assets.deleteEmbeddedSample(projectId, filename);
  const save = write(next);
  expected++;
  await save;
  if (!owns()) {
    // A newer writer owns its bytes. Never undo its write during cancellation.
    if (version() === expected) await write(previous);
    return;
  }

  let initial = true;
  const replay = (forward: boolean) => {
    const blob = forward ? next : previous;
    if (!initial) {
      void write(blob).catch(report);
      expected = version();
    }
    initial = false;
    // Publishing can synchronously reject the edit and restore the old preview.
    preview(blob, forward);
    publish?.(forward, { projectId, filename, version: expected, previous });
  };
  edit.commit({
    label: '替换内嵌音效字节',
    do: () => replay(true),
    undo: () => replay(false),
  });
}
