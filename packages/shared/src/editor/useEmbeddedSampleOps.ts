import type { MutableRefObject } from 'react';
import { toast } from 'sonner';
import type { DifficultySet, StoredDifficulty } from './beatmap/difficultySet';
import type { EditorBeatmap } from './beatmap/editorBeatmap';
import type { BeatmapSampleSource, EditorBeatmapData } from './beatmap/types';
import type { EditorCommand } from './history/commands';
import type { EditorHistory } from './history/history';
import { samplePathKey } from './import/fileNames';
import type { LiveAssetRef } from './live/protocol';

export interface OptimisticEmbeddedEditEntry {
  projectId: string;
  filename: string;
  blob: Blob;
  sha256: string;
  version: number;
  rollback: () => void;
}

export interface EmbeddedEditAssetStoreLike {
  embeddedVersion(projectId: string, filename: string): number;
  loadDifficulty(projectId: string, difficultyId: string): Promise<StoredDifficulty | null | undefined>;
  saveEmbeddedSample(projectId: string, filename: string, blob: Blob): Promise<unknown>;
  deleteEmbeddedSample(projectId: string, filename: string): Promise<unknown>;
}

export interface EmbeddedEditLiveSessionLike {
  readonly isActive: boolean;
  readonly isHost: boolean;
  readonly canEdit: boolean;
  readonly mapId: string | null;
  getSnapshot(): { readonly code: string | null };
  invalidateEmbeddedSample(filename: string): void;
  prepareEmbeddedSample(
    filename: string,
    blob: Blob,
    owns: () => boolean,
  ): Promise<{ ref: LiveAssetRef; publish(forward: boolean): void } | null | undefined>;
  resolveUploadedAsset(filename: string): LiveAssetRef | undefined;
  sendLocalOp(op: { kind: 'set-sample-file'; key: string; source: BeatmapSampleSource | null; asset?: LiveAssetRef }): void;
}

export interface EmbeddedEditLiveViewerAssetsLike {
  setEmbeddedSample(filename: string, blob: Blob | null): void;
  deleteEmbeddedSample(filename: string): void;
}

export interface CommittedEmbeddedEditLike {
  projectId: string;
  filename: string;
  version: number;
  previous: Blob | null;
  removedSource?: {
    filename: string;
    blob: Blob | null;
    version: number;
  };
  onVersionChange?: (listener: (nextVersion: number) => void) => void;
}

export interface EmbeddedSampleHelpersLike<TStore extends EmbeddedEditAssetStoreLike> {
  canRemoveEmbeddedSampleInSiblings(
    assets: TStore,
    projectId: string | null,
    set: DifficultySet | null,
    name: string,
  ): Promise<boolean>;
  commitEmbeddedEdit(edit: {
    assets: TStore;
    dstKey: string;
    filename: string;
    sourceKey?: string;
    sourceFilename?: string;
    removeSourceFilename?: string;
    localFile?: Blob;
    loadBlob?: () => Promise<Blob>;
    canRemoveSource?: (filename: string) => Promise<boolean>;
    previewRemoveSource?: (blob: Blob | null, forward: boolean) => void;
    preview: (blob: Blob | null, forward: boolean) => void;
    commit: (command: EditorCommand) => void;
    report: (error: unknown) => void;
    urlFor?: (name: string) => string | undefined;
    current: () => {
      data: EditorBeatmapData;
      projectId: string;
      difficultyId: string | null;
      serial: number;
      valid: boolean;
    };
    prepareLive?: (
      blob: Blob,
      owns: () => boolean,
    ) => Promise<((forward: boolean, committed: CommittedEmbeddedEditLike) => void) | undefined>;
  }): Promise<void>;
  commitEmbeddedDelete(edit: {
    assets: TStore;
    dstKey?: string;
    filenames: readonly string[];
    canRemoveSource?: (filename: string) => Promise<boolean>;
    urlFor?: (name: string) => string | undefined;
    preview: (filename: string, blob: Blob | null, forward: boolean) => void;
    commit: (command: EditorCommand) => void;
    report: (error: unknown) => void;
    current: () => {
      data: EditorBeatmapData;
      projectId: string | null;
      difficultyId: string | null;
      serial: number;
      valid: boolean;
    };
  }): Promise<void>;
}

export interface UseEmbeddedSampleOpsParams<TStore extends EmbeddedEditAssetStoreLike> {
  beatmap: EditorBeatmap;
  history: EditorHistory;
  assetStore: TStore;
  liveSession: EmbeddedEditLiveSessionLike;
  liveViewerAssets: EmbeddedEditLiveViewerAssetsLike;
  sampleCache: { forget(url: string): void };
  helpers: EmbeddedSampleHelpersLike<NoInfer<TStore>>;
  embeddedEditBusy: MutableRefObject<boolean>;
  embeddedEditSerial: MutableRefObject<number>;
  liveReadOnlyRef: MutableRefObject<boolean>;
  projectIdRef: MutableRefObject<string | null>;
  createdAtRef: MutableRefObject<number | null>;
  difficultySetRef: MutableRefObject<DifficultySet | null>;
  editorAliveRef: MutableRefObject<boolean>;
  mirrorOriginRef: MutableRefObject<{ projectId: string; sampleNames: Set<string> } | null>;
  addSampleLocalUrlRef: MutableRefObject<string | null>;
  embeddedNamesRef: MutableRefObject<string[]>;
  embeddedUrlsRef: MutableRefObject<Map<string, string>>;
  optimisticEmbeddedEditsRef: MutableRefObject<Map<string, OptimisticEmbeddedEditEntry>>;
  liveSnapshotSeqRef: MutableRefObject<number>;
  setCurrentProjectId: (id: string) => void;
  setEmbeddedNames: (names: string[]) => void;
  addEmbeddedSample: (filename: string, blob: Blob) => void;
  bumpBeatmapFiles: () => void;
  syncLiveHostIfNeeded: () => void;
}

export function useEmbeddedSampleOps<TStore extends EmbeddedEditAssetStoreLike>({
  beatmap,
  history,
  assetStore,
  liveSession,
  liveViewerAssets,
  sampleCache,
  helpers,
  embeddedEditBusy,
  embeddedEditSerial,
  liveReadOnlyRef,
  projectIdRef,
  createdAtRef,
  difficultySetRef,
  editorAliveRef,
  mirrorOriginRef,
  addSampleLocalUrlRef,
  embeddedNamesRef,
  embeddedUrlsRef,
  optimisticEmbeddedEditsRef,
  liveSnapshotSeqRef,
  setCurrentProjectId,
  setEmbeddedNames,
  addEmbeddedSample,
  bumpBeatmapFiles,
  syncLiveHostIfNeeded,
}: UseEmbeddedSampleOpsParams<TStore>) {
  const canRemoveEmbeddedInSiblings = (originalPid: string | null, name: string): Promise<boolean> =>
    helpers.canRemoveEmbeddedSampleInSiblings(assetStore, originalPid, difficultySetRef.current, name);

  const makeEmbeddedRemovalPreview = (pid: string | null, targetName: string) => {
    const live = liveSession.isActive;
    const mapId = liveSession.mapId;
    const code = liveSession.getSnapshot().code;
    const mirror = mirrorOriginRef.current;
    const wasMirroredRemove = mirror?.projectId === pid && mirror.sampleNames.has(targetName.toLowerCase());
    return (blob: Blob | null, forward: boolean, rollback = false) => {
      if (!editorAliveRef.current || projectIdRef.current !== pid) return;
      const removeLower = targetName.toLowerCase();
      const removeKey = samplePathKey(targetName);
      if (wasMirroredRemove && mirror && mirror === mirrorOriginRef.current) {
        if (forward) mirror.sampleNames.delete(removeLower);
        else mirror.sampleNames.add(removeLower);
      }
      const changedSession = liveSession.isActive &&
        (!live || liveSession.mapId !== mapId || liveSession.getSnapshot().code !== code);
      if (forward || !liveSession.isActive || changedSession) liveSession.invalidateEmbeddedSample(targetName);
      const republish = changedSession && liveSession.isHost;
      if (blob && (rollback || republish || liveSession.isActive)) {
        liveViewerAssets.setEmbeddedSample(targetName, blob);
      } else {
        liveViewerAssets.deleteEmbeddedSample(targetName);
      }
      if (blob) {
        const hasOtherCase = embeddedNamesRef.current.some(
          name => samplePathKey(name) === removeKey && name !== targetName,
        );
        if (hasOtherCase) {
          if (!embeddedNamesRef.current.includes(targetName)) {
            embeddedNamesRef.current = [...embeddedNamesRef.current, targetName].sort();
            setEmbeddedNames([...embeddedNamesRef.current]);
          }
        } else {
          addEmbeddedSample(targetName, blob);
        }
      } else {
        embeddedNamesRef.current = embeddedNamesRef.current.filter(name => name !== targetName);
        if (!embeddedNamesRef.current.some(name => samplePathKey(name) === removeKey)) {
          const url = embeddedUrlsRef.current.get(removeKey);
          if (url) { sampleCache.forget(url); URL.revokeObjectURL(url); }
          embeddedUrlsRef.current.delete(removeKey);
        }
        setEmbeddedNames([...embeddedNamesRef.current]);
      }
      bumpBeatmapFiles();
      if (republish) {
        liveSnapshotSeqRef.current++;
        syncLiveHostIfNeeded();
      }
    };
  };

  const runEmbeddedEdit = (
    label: string, dstKey: string, requestedName: string,
    input: { sourceKey?: string; sourceFilename?: string; removeSourceFilename?: string }
      | { localFile: Blob }
      | { loadBlob: () => Promise<Blob>; isValid?: () => boolean },
    commit: (bytes: EditorCommand) => void,
  ) => {
    if (embeddedEditBusy.current || liveReadOnlyRef.current || history.readOnly) return;
    const originalPid = projectIdRef.current;
    const pid = originalPid ?? `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const revision = history.revision;
    const live = liveSession.isActive;
    const code = liveSession.getSnapshot().code;
    const mapId = liveSession.mapId;
    const key = samplePathKey(requestedName);
    const filename = embeddedNamesRef.current.find(name => samplePathKey(name) === key) ?? requestedName;
    const requestedRemove = 'removeSourceFilename' in input ? input.removeSourceFilename : undefined;
    const effectiveRemoveFilename =
      requestedRemove && samplePathKey(requestedRemove) !== key ? requestedRemove : undefined;
    const mirror = mirrorOriginRef.current;
    const wasMirrored = mirror?.projectId === pid && mirror.sampleNames.has(filename.toLowerCase());
    const localUrl = addSampleLocalUrlRef.current;
    const report = (err: unknown) => {
      if (editorAliveRef.current && (projectIdRef.current === pid || projectIdRef.current === originalPid)) {
        toast.error(`${label}失败：${err instanceof Error ? err.message : String(err)}`);
      }
    };
    const previewEmbeddedEdit = (blob: Blob | null, forward: boolean, rollback = false) => {
      if (!editorAliveRef.current || projectIdRef.current !== pid) return;
      if (wasMirrored && mirror === mirrorOriginRef.current) {
        if (forward) mirror.sampleNames.delete(filename.toLowerCase());
        else mirror.sampleNames.add(filename.toLowerCase());
      }
      const changedSession = liveSession.isActive &&
        (!live || liveSession.mapId !== mapId || liveSession.getSnapshot().code !== code);
      if (!liveSession.isActive || changedSession) liveSession.invalidateEmbeddedSample(filename);
      const republish = changedSession && liveSession.isHost;
      if (rollback || republish || (blob && liveSession.isActive)) liveViewerAssets.setEmbeddedSample(filename, blob);
      else liveViewerAssets.deleteEmbeddedSample(filename);
      if (blob) addEmbeddedSample(filename, blob);
      else {
        const url = embeddedUrlsRef.current.get(key);
        if (url) { sampleCache.forget(url); URL.revokeObjectURL(url); }
        embeddedUrlsRef.current.delete(key);
        embeddedNamesRef.current = embeddedNamesRef.current.filter(name => samplePathKey(name) !== key);
        setEmbeddedNames([...embeddedNamesRef.current]);
      }
      bumpBeatmapFiles();
      if (republish) {
        liveSnapshotSeqRef.current++;
        syncLiveHostIfNeeded();
      }
    };
    const previewRemoveSource = effectiveRemoveFilename
      ? makeEmbeddedRemovalPreview(pid, effectiveRemoveFilename)
      : undefined;
    embeddedEditBusy.current = true;
    embeddedEditSerial.current++;
    void helpers.commitEmbeddedEdit({
      ...input, assets: assetStore, dstKey, filename, report,
      ...(effectiveRemoveFilename ? { removeSourceFilename: effectiveRemoveFilename, previewRemoveSource } : {}),
      ...(effectiveRemoveFilename && originalPid && difficultySetRef.current && difficultySetRef.current.entries.length > 1
        ? { canRemoveSource: (name: string) => canRemoveEmbeddedInSiblings(originalPid, name) }
        : {}),
      commit(bytes) {
        if (!originalPid) {
          projectIdRef.current = pid;
          createdAtRef.current ??= Date.now();
          setCurrentProjectId(pid);
        }
        commit(bytes);
      },
      current: () => ({
        data: beatmap.data, projectId: projectIdRef.current ?? pid, difficultyId: difficultySetRef.current?.currentId ?? null,
        serial: embeddedEditSerial.current,
        valid: editorAliveRef.current && projectIdRef.current === originalPid && !liveReadOnlyRef.current &&
          !history.readOnly && history.revision === revision &&
          live === liveSession.isActive && liveSession.canEdit && liveSession.mapId === mapId &&
          liveSession.getSnapshot().code === code && (!('localFile' in input) || localUrl === addSampleLocalUrlRef.current) &&
          (!('isValid' in input) || !input.isValid || input.isValid()),
      }),
      urlFor: name => embeddedUrlsRef.current.get(samplePathKey(name)),
      prepareLive: live ? async (blob, owns) => {
        const staged = await liveSession.prepareEmbeddedSample(filename, blob, owns);
        if (!staged || !owns()) return;
        return (forward, committed) => {
          if (liveSession.isActive && liveSession.mapId === mapId && liveSession.getSnapshot().code === code) {
            if (forward) {
              const { previous, removedSource } = committed;
              const optimisticEntry: OptimisticEmbeddedEditEntry = {
                ...committed, blob, sha256: staged.ref.sha256,
                rollback: () => {
                  optimisticEmbeddedEditsRef.current.delete(key);
                  previewEmbeddedEdit(previous, false, true);
                  const write = previous ? assetStore.saveEmbeddedSample(pid, filename, previous)
                    : assetStore.deleteEmbeddedSample(pid, filename);
                  void write.catch(report);
                  if (
                    removedSource &&
                    assetStore.embeddedVersion(pid, removedSource.filename) === removedSource.version &&
                    !embeddedUrlsRef.current.has(samplePathKey(removedSource.filename))
                  ) {
                    previewRemoveSource?.(removedSource.blob, false, true);
                    const restoreRemove = removedSource.blob
                      ? assetStore.saveEmbeddedSample(pid, removedSource.filename, removedSource.blob)
                      : assetStore.deleteEmbeddedSample(pid, removedSource.filename);
                    void restoreRemove.catch(report);
                  }
                },
              };
              optimisticEmbeddedEditsRef.current.set(key, optimisticEntry);
              committed.onVersionChange?.(nextVer => {
                if (optimisticEmbeddedEditsRef.current.get(key) === optimisticEntry) {
                  optimisticEntry.version = nextVer;
                }
              });
            } else optimisticEmbeddedEditsRef.current.delete(key);
          }
          staged.publish(forward);
          const source = beatmap.data.sampleFiles[dstKey];
          if (source?.kind === 'embedded' && source.filename === requestedName && liveSession.mapId === mapId &&
              liveSession.getSnapshot().code === code) {
            const asset = liveSession.resolveUploadedAsset(filename);
            if (asset) liveSession.sendLocalOp({ kind: 'set-sample-file', key: dstKey, source, asset });
          }
        };
      } : undefined,
      preview: previewEmbeddedEdit,
    }).catch(report).finally(() => { embeddedEditBusy.current = false; });
  };

  const runEmbeddedDelete = (
    label: string, dstKey: string | undefined, filenames: readonly string[],
    commit: (bytes: EditorCommand) => void, isValid?: () => boolean,
  ) => {
    if (embeddedEditBusy.current || liveReadOnlyRef.current || history.readOnly) return;
    const pid = projectIdRef.current;
    const revision = history.revision;
    const live = liveSession.isActive;
    const code = liveSession.getSnapshot().code;
    const mapId = liveSession.mapId;
    const previews = new Map(filenames.map(name => [name, makeEmbeddedRemovalPreview(pid, name)]));
    const report = (err: unknown) => {
      if (editorAliveRef.current && projectIdRef.current === pid) {
        toast.error(`${label}失败：${err instanceof Error ? err.message : String(err)}`);
      }
    };
    embeddedEditBusy.current = true;
    embeddedEditSerial.current++;
    void helpers.commitEmbeddedDelete({
      assets: assetStore, dstKey, filenames, commit, report,
      current: () => ({
        data: beatmap.data, projectId: projectIdRef.current, difficultyId: difficultySetRef.current?.currentId ?? null,
        serial: embeddedEditSerial.current,
        valid: editorAliveRef.current && !liveReadOnlyRef.current && !history.readOnly && history.revision === revision &&
          live === liveSession.isActive && liveSession.canEdit && liveSession.mapId === mapId &&
          liveSession.getSnapshot().code === code && (!isValid || isValid()),
      }),
      canRemoveSource: name => canRemoveEmbeddedInSiblings(pid, name),
      urlFor: name => embeddedUrlsRef.current.get(samplePathKey(name)),
      preview: (name, blob, forward) => previews.get(name)?.(blob, forward),
    }).catch(report).finally(() => { embeddedEditBusy.current = false; });
  };

  return {
    makeEmbeddedRemovalPreview,
    runEmbeddedEdit,
    runEmbeddedDelete,
  };
}
