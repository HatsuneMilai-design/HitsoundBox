import { useEffect, useLayoutEffect, useRef, type MutableRefObject } from 'react';
import { toast } from 'sonner';
import type { EditorBeatmap } from './beatmap/editorBeatmap';
import { SetBackgroundCommand } from './history/commands';
import type { EditorHistory } from './history/history';
import { sampleFileKeyOf } from './hitsound/beatmapSamples';
import { assertOszAudioWithinBudget } from './import/audioGuard';
import { isOsuBackgroundImageFilename, validateOsuBackgroundImage } from './import/createFromAudio';
import { samplePathKey } from './import/fileNames';

export interface BeatmapFileItemLike {
  filename: string;
  kind: 'beatmap' | 'osu' | 'audio' | 'audio-track' | 'background' | 'sample' | 'extra';
  isProtected: boolean;
  protectReason?: string;
  difficultyId?: string;
  isCurrentBackground?: boolean;
  sampleKey?: string;
  blob?: Blob | null;
}

export interface BeatmapFileAssetStoreLike {
  saveBackgroundFile(projectId: string, filename: string, blob: Blob): Promise<unknown>;
  saveExtraFile(projectId: string, filename: string, blob: Blob): Promise<unknown>;
  loadBackground(projectId: string): Promise<{ filename: string; blob: Blob } | null>;
  saveBackground(projectId: string, filename: string, blob: Blob): Promise<unknown>;
  deleteBackgroundFile(projectId: string, filename: string): Promise<unknown>;
  deleteBackground(projectId: string): Promise<unknown>;
  deleteExtraFile(projectId: string, filename: string): Promise<unknown>;
  loadEmbeddedSample(projectId: string, filename: string): Promise<Blob | null>;
}

export interface BeatmapFileLiveSessionLike {
  readonly isActive: boolean;
  readonly canEdit: boolean;
  invalidateEmbeddedSample(filename: string): void;
  uploadSingleEmbeddedSample(filename: string, blob: Blob): Promise<unknown>;
}

export interface BeatmapFileLiveViewerAssetsLike {
  writeLocalSample(assetStore: BeatmapFileAssetStoreLike, projectId: string, filename: string, blob: Blob | null): Promise<unknown>;
  setEmbeddedSample(filename: string, blob: Blob): void;
  deleteEmbeddedSample(filename: string): void;
}

export interface BeatmapFilePlayerLike {
  readonly audioContext: { readonly sampleRate: number } | null;
  prepareAudio(data: ArrayBuffer): Promise<unknown>;
}

export interface BeatmapFileHelpersLike<TStore extends BeatmapFileAssetStoreLike> {
  readonly maxBatchAddFiles: number;
  readonly maxSingleAssetBytes: number;
  sanitizeUploadedBeatmapFilename(rawName: string): { ok: true; filename: string; kind: 'sample' | 'image' | 'other' } | { ok: false; reason: string };
  validateReplacementAudioFile(file: { name: string; size: number }): { ok: true; filename: string } | { ok: false; reason: string };
  resolveStoredBackground(assetStore: TStore, projectId: string, bgName: string | undefined): Promise<{ filename: string; blob: Blob } | null>;
}

export interface UseBeatmapFileOpsParams<
  TStore extends BeatmapFileAssetStoreLike,
  TPrepared,
> {
  beatmap: EditorBeatmap;
  history: EditorHistory;
  assetStore: TStore;
  liveSession: BeatmapFileLiveSessionLike;
  liveViewerAssets: BeatmapFileLiveViewerAssetsLike;
  sampleCache: { forget(url: string): void };
  player: { readonly audioContext: { readonly sampleRate?: number } | null; prepareAudio(data: ArrayBuffer): Promise<TPrepared> };
  helpers: BeatmapFileHelpersLike<TStore>;
  trackName: string | null;
  ensureProjectId: () => string;
  projectIdRef: MutableRefObject<string | null>;
  editorAliveRef: MutableRefObject<boolean>;
  liveReadOnlyRef: MutableRefObject<boolean>;
  liveReadOnlyMessage: () => string;
  extraFilesRef: MutableRefObject<string[]>;
  embeddedNamesRef: MutableRefObject<string[]>;
  embeddedUrlsRef: MutableRefObject<Map<string, string>>;
  optimisticEmbeddedEditsRef: MutableRefObject<Map<string, unknown>>;
  mirrorOriginRef: MutableRefObject<{ projectId: string; sampleNames: Set<string> } | null>;
  cacheNowRef: MutableRefObject<() => unknown>;
  addEmbeddedSample: (filename: string, blob: Blob) => void;
  setEmbeddedNames: (names: string[]) => void;
  setBackgroundBlob: (blob: Blob | null) => void;
  setDirty: (dirty: boolean) => void;
  bumpBeatmapFiles: () => void;
  syncLiveHostIfNeeded: () => void;
  replaceMainAudio: (projectId: string, filename: string, file: File, prepared: TPrepared) => Promise<{ ok: true } | { ok: false; error: string }>;
  doDeleteDifficulty: (difficultyId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  onAudioReplaced?: () => void;
}

export function useBeatmapFileOps<
  TStore extends BeatmapFileAssetStoreLike,
  TPrepared,
>({
  beatmap,
  history,
  assetStore,
  liveSession,
  liveViewerAssets,
  sampleCache,
  player,
  helpers,
  trackName,
  ensureProjectId,
  projectIdRef,
  editorAliveRef,
  liveReadOnlyRef,
  liveReadOnlyMessage,
  extraFilesRef,
  embeddedNamesRef,
  embeddedUrlsRef,
  optimisticEmbeddedEditsRef,
  mirrorOriginRef,
  cacheNowRef,
  addEmbeddedSample,
  setEmbeddedNames,
  setBackgroundBlob,
  setDirty,
  bumpBeatmapFiles,
  syncLiveHostIfNeeded,
  replaceMainAudio,
  doDeleteDifficulty,
  onAudioReplaced,
}: UseBeatmapFileOpsParams<TStore, TPrepared>) {
  const handleAddBeatmapFiles = async (
    files: File[],
  ): Promise<{ added: number; skipped: string[]; error?: string }> => {
    if (liveReadOnlyRef.current) return { added: 0, skipped: [], error: liveReadOnlyMessage() };
    if (files.length === 0) return { added: 0, skipped: [] };
    if (files.length > helpers.maxBatchAddFiles) {
      return { added: 0, skipped: [], error: `一次最多添加 ${helpers.maxBatchAddFiles} 个文件` };
    }
    const pid = ensureProjectId();
    const mainAudioLower = (trackName ?? beatmap.data.general.audioFilename ?? '').trim().toLowerCase();
    const skipped: string[] = [];
    let added = 0;

    for (const file of files) {
      const checked = helpers.sanitizeUploadedBeatmapFilename(file.name);
      if (!checked.ok) {
        skipped.push(`${file.name}（${checked.reason}）`);
        continue;
      }
      if (file.size <= 0 || file.size > helpers.maxSingleAssetBytes) {
        skipped.push(`${file.name}（文件为空或超过 ${Math.round(helpers.maxSingleAssetBytes / (1024 * 1024))}MB 限制）`);
        continue;
      }
      try {
        if (checked.kind === 'sample') {
          if (mainAudioLower && checked.filename.toLowerCase() === mainAudioLower) {
            skipped.push(`${file.name}（与主音轨同名，如需更换请使用「替换主音轨」）`);
            continue;
          }
          await liveViewerAssets.writeLocalSample(assetStore, pid, checked.filename, file);
          if (!editorAliveRef.current || projectIdRef.current !== pid) return { added, skipped };
          optimisticEmbeddedEditsRef.current.delete(samplePathKey(checked.filename));
          liveSession.invalidateEmbeddedSample(checked.filename);
          if (liveSession.isActive) liveViewerAssets.setEmbeddedSample(checked.filename, file);
          else liveViewerAssets.deleteEmbeddedSample(checked.filename);
          addEmbeddedSample(checked.filename, file);
          if (mirrorOriginRef.current && mirrorOriginRef.current.projectId === pid) {
            mirrorOriginRef.current.sampleNames.delete(checked.filename.toLowerCase());
          }
          if (liveSession.isActive && liveSession.canEdit) {
            await liveSession.uploadSingleEmbeddedSample(checked.filename, file);
            if (!editorAliveRef.current || projectIdRef.current !== pid) return { added, skipped };
          }
          beatmap.setSampleFile(sampleFileKeyOf(checked.filename), {
            kind: 'embedded',
            filename: checked.filename,
          });
        } else if (checked.kind === 'image') {
          await assetStore.saveBackgroundFile(pid, checked.filename, file);
          await assetStore.saveExtraFile(pid, checked.filename, file);
          if (!editorAliveRef.current || projectIdRef.current !== pid) return { added, skipped };
          if (!extraFilesRef.current.some((n) => n.toLowerCase() === checked.filename.toLowerCase())) {
            extraFilesRef.current = [...extraFilesRef.current, checked.filename];
          }
        } else {
          await assetStore.saveExtraFile(pid, checked.filename, file);
          if (!editorAliveRef.current || projectIdRef.current !== pid) return { added, skipped };
          if (!extraFilesRef.current.some((n) => n.toLowerCase() === checked.filename.toLowerCase())) {
            extraFilesRef.current = [...extraFilesRef.current, checked.filename];
          }
        }
        added += 1;
      } catch (err) {
        skipped.push(`${file.name}（${err instanceof Error ? err.message : '写入失败'}）`);
      }
    }

    if (added > 0) {
      history.markUnsaved();
      setDirty(true);
      void cacheNowRef.current();
      bumpBeatmapFiles();
      syncLiveHostIfNeeded();
    }
    return { added, skipped };
  };

  const handleReplaceMainAudio = async (
    file: File,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    if (liveReadOnlyRef.current) return { ok: false, error: liveReadOnlyMessage() };
    const checked = helpers.validateReplacementAudioFile(file);
    if (!checked.ok) return { ok: false, error: checked.reason };
    const prevPid = projectIdRef.current;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await assertOszAudioWithinBudget(bytes, player.audioContext?.sampleRate ?? 48000);
      const prepared = await player.prepareAudio(bytes.slice().buffer);
      if (!editorAliveRef.current || projectIdRef.current !== prevPid) {
        return { ok: false, error: '当前工程已切换' };
      }
      const pid = ensureProjectId();
      const result = await replaceMainAudio(pid, checked.filename, file, prepared);
      if (!result.ok) return result;
      onAudioReplaced?.();
      bumpBeatmapFiles();
      syncLiveHostIfNeeded();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '音频解码或写入失败' };
    }
  };

  const helpersRef = useRef(helpers);
  const setBackgroundBlobRef = useRef(setBackgroundBlob);
  useLayoutEffect(() => {
    helpersRef.current = helpers;
    setBackgroundBlobRef.current = setBackgroundBlob;
  });

  const lastAppliedBgNameRef = useRef<string | undefined>(beatmap.data.events.background);
  const bgSyncSeqRef = useRef(0);
  useEffect(() => beatmap.subscribeChanges(events => {
    const nextBg = beatmap.data.events.background;
    if (events.some(e => e.type === 'objects-removed' && e.objects.length === 0)) {
      lastAppliedBgNameRef.current = nextBg;
      bgSyncSeqRef.current += 1;
      return;
    }
    if (!events.some(e => e.type === 'background-changed') || nextBg === lastAppliedBgNameRef.current) return;
    lastAppliedBgNameRef.current = nextBg;
    const seq = ++bgSyncSeqRef.current;
    const pid = projectIdRef.current;
    if (!nextBg || !pid) {
      setBackgroundBlobRef.current(null);
      bumpBeatmapFiles();
      return;
    }
    void helpersRef.current.resolveStoredBackground(assetStore, pid, nextBg).then(resolved => {
      if (!editorAliveRef.current || projectIdRef.current !== pid || bgSyncSeqRef.current !== seq) return;
      setBackgroundBlobRef.current(resolved?.blob ?? null);
      bumpBeatmapFiles();
    }).catch(() => {});
  }), [assetStore, beatmap, bumpBeatmapFiles, editorAliveRef, projectIdRef]);

  const applyBackgroundImage = async (
    filename: string, blob: Blob | null, addExtra: boolean,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    const previousPid = projectIdRef.current;
    const projectChanged = { ok: false, error: '当前工程已切换' } as const;
    if (!isOsuBackgroundImageFilename(filename)) {
      return { ok: false, error: '背景图片仅支持 .jpg / .jpeg 格式（osu! 官方要求）' };
    }
    try {
      blob ??= previousPid ? (await helpers.resolveStoredBackground(assetStore, previousPid, filename))?.blob ?? null : null;
      if (blob) {
        if (blob.size > helpers.maxSingleAssetBytes) return { ok: false, error: '背景图片不能超过 2.5 MB' };
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const validation = validateOsuBackgroundImage({ name: filename, size: blob.size, bytes });
        if (!validation.ok) return { ok: false, error: validation.reason };
      }
      if (!editorAliveRef.current || projectIdRef.current !== previousPid) return projectChanged;
      if (liveReadOnlyRef.current) return { ok: false, error: liveReadOnlyMessage() };
      const pid = ensureProjectId();
      if (blob) {
        const existingMain = await assetStore.loadBackground(pid).catch(() => null);
        if (existingMain && existingMain.filename.toLowerCase() !== filename.toLowerCase()) {
          await assetStore.saveBackgroundFile(pid, existingMain.filename, existingMain.blob);
        }
        await assetStore.saveBackgroundFile(pid, filename, blob);
        if (addExtra) await assetStore.saveExtraFile(pid, filename, blob);
        await assetStore.saveBackground(pid, filename, blob);
        if (!editorAliveRef.current || projectIdRef.current !== pid) return projectChanged;
        if (liveReadOnlyRef.current) return { ok: false, error: liveReadOnlyMessage() };
      }
      if (addExtra && !extraFilesRef.current.some(n => n.toLowerCase() === filename.toLowerCase())) {
        extraFilesRef.current = [...extraFilesRef.current, filename];
      }
      lastAppliedBgNameRef.current = filename;
      bgSyncSeqRef.current += 1;
      history.execute(new SetBackgroundCommand(beatmap.data.events.background, filename, '设置背景'));
      setBackgroundBlob(blob);
      setDirty(true);
      void cacheNowRef.current();
      bumpBeatmapFiles();
      syncLiveHostIfNeeded();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: `设置背景失败：${String(error)}` };
    }
  };

  const handleSetBackground = async (item: BeatmapFileItemLike) => {
    if (liveReadOnlyRef.current) return { ok: false as const, error: liveReadOnlyMessage() };
    return applyBackgroundImage(item.filename, item.blob ?? null, false);
  };

  const handleDropBackgroundImage = async (file: File) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    const checked = helpers.sanitizeUploadedBeatmapFilename(file.name);
    if (!checked.ok) { toast.error(checked.reason); return; }
    const result = await applyBackgroundImage(checked.filename, file, true);
    if (!result.ok) { toast.error(result.error); return; }
    toast.success(`已设为背景：${checked.filename}（Ctrl+Z 撤销）`);
  };

  const handleDeleteBeatmapFile = async (
    item: BeatmapFileItemLike,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    if (liveReadOnlyRef.current) return { ok: false, error: liveReadOnlyMessage() };
    if (item.isProtected) return { ok: false, error: item.protectReason ?? '受保护文件不可删除' };
    const pid = projectIdRef.current;

    if (item.kind === 'osu') {
      if (!item.difficultyId) return { ok: false, error: '缺少难度标识' };
      const res = await doDeleteDifficulty(item.difficultyId);
      if (res.ok) {
        bumpBeatmapFiles();
        syncLiveHostIfNeeded();
      }
      return res;
    }

    if (item.kind === 'background' || item.kind === 'extra') {
      if (pid) {
        await assetStore.deleteBackgroundFile(pid, item.filename).catch(() => {});
        const mainBg = await assetStore.loadBackground(pid).catch(() => null);
        if (mainBg && mainBg.filename.toLowerCase() === item.filename.toLowerCase()) {
          await assetStore.deleteBackground(pid).catch(() => {});
        }
        await assetStore.deleteExtraFile(pid, item.filename).catch(() => {});
        if (!editorAliveRef.current || projectIdRef.current !== pid) {
          return { ok: false, error: '当前工程已切换' };
        }
      }
      extraFilesRef.current = extraFilesRef.current.filter(
        (n) => n.toLowerCase() !== item.filename.toLowerCase(),
      );
      if (
        item.isCurrentBackground ||
        beatmap.data.events.background?.trim().toLowerCase() === item.filename.toLowerCase()
      ) {
        beatmap.setBackgroundFilename(undefined);
        setBackgroundBlob(null);
      }
    } else if (item.kind === 'sample') {
      if (pid) {
        try {
          await liveViewerAssets.writeLocalSample(assetStore, pid, item.filename, null);
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : '删除音效失败' };
        }
        if (!editorAliveRef.current || projectIdRef.current !== pid) {
          return { ok: false, error: '当前工程已切换' };
        }
      } else {
        liveViewerAssets.deleteEmbeddedSample(item.filename);
      }
      liveSession.invalidateEmbeddedSample(item.filename);
      const keyLower = samplePathKey(item.filename);
      const url = embeddedUrlsRef.current.get(keyLower);
      if (url) {
        sampleCache.forget(url);
        URL.revokeObjectURL(url);
        embeddedUrlsRef.current.delete(keyLower);
      }
      embeddedNamesRef.current = embeddedNamesRef.current.filter(
        (n) => n.toLowerCase() !== item.filename.toLowerCase(),
      );
      const sibling = embeddedNamesRef.current.find(
        (n) => samplePathKey(n) === keyLower,
      );
      if (sibling && pid) {
        const blob = await assetStore.loadEmbeddedSample(pid, sibling);
        if (blob && editorAliveRef.current && projectIdRef.current === pid) {
          embeddedUrlsRef.current.set(keyLower, URL.createObjectURL(blob));
        }
      }
      setEmbeddedNames([...embeddedNamesRef.current]);
      const source = item.sampleKey ? beatmap.data.sampleFiles[item.sampleKey] : undefined;
      if (
        item.sampleKey &&
        source?.kind === 'embedded' &&
        source.filename.toLowerCase() === item.filename.toLowerCase()
      ) {
        beatmap.setSampleFile(item.sampleKey, sibling ? { kind: 'embedded', filename: sibling } : null);
      }
    }

    history.markUnsaved();
    setDirty(true);
    void cacheNowRef.current();
    bumpBeatmapFiles();
    syncLiveHostIfNeeded();
    return { ok: true };
  };

  return {
    handleAddBeatmapFiles,
    handleReplaceMainAudio,
    handleSetBackground,
    handleDropBackgroundImage,
    handleDeleteBeatmapFile,
  };
}
