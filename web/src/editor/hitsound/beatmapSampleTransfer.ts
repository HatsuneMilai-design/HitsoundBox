import type { BeatmapSampleSource, EditorBeatmapData, SampleSetName } from '../beatmap/types';
import type { ProjectAssetStore } from '../persistence/localStore';
import { SetSampleFileCommand, type EditorCommand } from '../history/commands';
import { BEATMAP_SAMPLE_NAMES, parseSampleFileKey, sampleFileKey, type BeatmapSampleName } from './beatmapSamples';
import { SAMPLE_GROUP_BANKS, type SampleGroup } from './sampleGroups';

export const BEATMAP_SAMPLE_DRAG_TYPE = 'application/x-hsb-beatmap-sample';
export const DRAG_THRESHOLD_PX = 6;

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

export function resolveSampleTransferTarget(sourceKey: string, target: SampleTransferTarget): string | null {
  if (!Number.isSafeInteger(target.index) || target.index < 1) return null;
  const slot = target.kind === 'cell' ? target : parseSampleFileKey(sourceKey);
  if (!slot) return null;
  const dstKey = sampleFileKey(slot.bank, slot.name, target.index);
  return dstKey === sourceKey ? null : dstKey;
}

export function buildTransferredFilename(dstKey: string, sourceFilename: string): string {
  const basename = sourceFilename.slice(Math.max(sourceFilename.lastIndexOf('/'), sourceFilename.lastIndexOf('\\')) + 1);
  const dot = basename.lastIndexOf('.');
  const ext = dot > 0 && dot < basename.length - 1 ? basename.slice(dot).toLowerCase() : '.wav';
  return dstKey + ext;
}

export function buildSampleTransferOps(
  data: EditorBeatmapData,
  sourceKey: string,
  target: SampleTransferTarget,
  mode: SampleTransferMode,
): SampleTransferPlan | null {
  if (!Object.prototype.hasOwnProperty.call(data.sampleFiles, sourceKey)) return null;
  const srcSource = data.sampleFiles[sourceKey];
  if (!srcSource) return null;
  const dstKey = resolveSampleTransferTarget(sourceKey, target);
  if (dstKey === null) return null;

  const nextSource: BeatmapSampleSource = srcSource.kind === 'embedded'
    ? { kind: 'embedded', filename: buildTransferredFilename(dstKey, srcSource.filename) }
    : { kind: 'library', entryKey: srcSource.entryKey };
  const prevDstSource = data.sampleFiles[dstKey] ?? null;
  const ops: EditorCommand[] = [];
  if (mode === 'move') ops.push(new SetSampleFileCommand(sourceKey, srcSource, null));
  ops.push(new SetSampleFileCommand(dstKey, prevDstSource, nextSource));
  return { sourceKey, dstKey, mode, srcSource, nextSource, replaced: prevDstSource !== null, ops };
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

export function resolveDropHitAtPoint(sourceKey: string, x: number, y: number): ResolvedDropHit | null {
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
          if (resolveSampleTransferTarget(sourceKey, target)) {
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
          if (resolveSampleTransferTarget(sourceKey, target)) {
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
  const snapshot = (slot: BeatmapSampleSource | null | undefined) =>
    slot?.kind === 'embedded' ? `embedded:${slot.filename}` : slot && `library:${slot.entryKey}`;
  const sourceValue = snapshot(source);
  const targetValue = snapshot(target);
  const sourceName = source?.kind === 'embedded' ? source.filename : null;
  const sourceUrl = sourceName ? urlFor?.(sourceName) : undefined;
  const targetUrl = urlFor?.(filename);
  const sourceVersion = sourceName && assets.embeddedVersion(projectId, sourceName);
  const version = () => assets.embeddedVersion(projectId, filename);
  let expected = version();
  const owns = () => {
    const now = current();
    return now.valid && now.projectId === projectId && now.difficultyId === difficultyId &&
      now.serial === serial && now.data === data && data.sampleFiles[dstKey] === target &&
      snapshot(target) === targetValue && (!sourceKey || (data.sampleFiles[sourceKey] === source &&
        snapshot(source) === sourceValue)) && version() === expected &&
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
