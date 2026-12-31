import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { EditorBeatmap } from './beatmap/editorBeatmap';
import type { CreateDifficultyMode, SongSetupDraft, SongSetupErrorField, SongSetupMode } from './beatmap/songSetup';

export interface SongSetupAssetStoreLike {
  loadBackground(projectId: string): Promise<{ filename: string; blob: Blob } | null>;
  listBackgroundFiles(projectId: string): Promise<ReadonlyArray<{ filename: string; blob: Blob }>>;
  loadExtraFile(projectId: string, filename: string): Promise<Blob | null>;
}

export interface SongSetupLiveViewerAssetsLike {
  getBackground(): { blob: Blob } | null;
}

export interface UseSongSetupOpsParams {
  songSetupDialog: { open: boolean; mode: SongSetupMode };
  beatmap: EditorBeatmap;
  currentProjectId: string | null;
  projectIdRef: MutableRefObject<string | null>;
  extraFilesRef: MutableRefObject<string[]>;
  liveViewerMapRef: MutableRefObject<boolean>;
  editorAliveRef: MutableRefObject<boolean>;
  liveReadOnlyRef: MutableRefObject<boolean>;
  liveReadOnlyMessage: () => string;
  assetStore: SongSetupAssetStoreLike;
  liveViewerAssets: SongSetupLiveViewerAssetsLike;
  bgUrl: string | null;
  isPreviewableImageFilename: (filename: string) => boolean;
  setSongSetupImageChoices: Dispatch<SetStateAction<string[]>>;
  setSongSetupImagePreviews: Dispatch<SetStateAction<Record<string, string>>>;
  doCreateDifficulty: (
    draft: SongSetupDraft,
    createMode: CreateDifficultyMode,
  ) => Promise<{ ok: true } | { ok: false; error: string; field?: SongSetupErrorField }>;
  doApplySongSetup: (
    draft: SongSetupDraft,
  ) => Promise<{ ok: true } | { ok: false; error: string; field?: SongSetupErrorField }>;
  bumpBeatmapFiles: () => void;
  syncLiveHostIfNeeded: () => void;
}

export function useSongSetupOps({
  songSetupDialog,
  beatmap,
  currentProjectId,
  projectIdRef,
  extraFilesRef,
  liveViewerMapRef,
  editorAliveRef,
  liveReadOnlyRef,
  liveReadOnlyMessage,
  assetStore,
  liveViewerAssets,
  bgUrl,
  isPreviewableImageFilename,
  setSongSetupImageChoices,
  setSongSetupImagePreviews,
  doCreateDifficulty,
  doApplySongSetup,
  bumpBeatmapFiles,
  syncLiveHostIfNeeded,
}: UseSongSetupOpsParams) {
  useEffect(() => {
    if (!songSetupDialog.open) return;
    let cancelled = false;
    const pid = projectIdRef.current;
    const createdUrls: string[] = [];
    void (async () => {
      const seen = new Set<string>();
      const list: string[] = [];
      const previews: Record<string, string> = {};
      const addChoice = (name: string | undefined) => {
        const trimmed = name?.trim() ?? '';
        if (!trimmed || !isPreviewableImageFilename(trimmed)) return;
        const lower = trimmed.toLowerCase();
        if (seen.has(lower)) return;
        seen.add(lower);
        list.push(trimmed);
      };
      const registerPreview = (name: string | undefined, blob: Blob | null | undefined) => {
        const lower = name?.trim().toLowerCase() ?? '';
        if (!lower || !blob || previews[lower]) return;
        const url = URL.createObjectURL(blob);
        createdUrls.push(url);
        previews[lower] = url;
      };
      addChoice(beatmap.data.events.background);
      for (const extra of extraFilesRef.current) addChoice(extra);
      if (pid && !liveViewerMapRef.current) {
        const mainBg = await assetStore.loadBackground(pid).catch(() => null);
        addChoice(mainBg?.filename);
        registerPreview(mainBg?.filename, mainBg?.blob);
        const extraBgs = await assetStore.listBackgroundFiles(pid).catch(() => []);
        for (const bg of extraBgs) {
          addChoice(bg.filename);
          registerPreview(bg.filename, bg.blob);
        }
        for (const name of list) {
          if (previews[name.toLowerCase()]) continue;
          const extraBlob = await assetStore.loadExtraFile(pid, name).catch(() => null);
          registerPreview(name, extraBlob);
        }
      } else if (beatmap.data.events.background) {
        registerPreview(beatmap.data.events.background, liveViewerAssets.getBackground()?.blob ?? null);
      }
      if (bgUrl && beatmap.data.events.background) {
        const curLower = beatmap.data.events.background.trim().toLowerCase();
        if (curLower && !previews[curLower]) previews[curLower] = bgUrl;
      }
      if (cancelled || !editorAliveRef.current || projectIdRef.current !== pid) {
        for (const url of createdUrls) URL.revokeObjectURL(url);
        return;
      }
      setSongSetupImageChoices(list);
      setSongSetupImagePreviews(previews);
    })();
    return () => {
      cancelled = true;
      for (const url of createdUrls) URL.revokeObjectURL(url);
    };
  }, [
    songSetupDialog.open,
    beatmap.data.events.background,
    currentProjectId,
    assetStore,
    bgUrl,
    liveViewerAssets,
    editorAliveRef,
    extraFilesRef,
    isPreviewableImageFilename,
    liveViewerMapRef,
    projectIdRef,
    setSongSetupImageChoices,
    setSongSetupImagePreviews,
  ]);

  const handleSubmitSongSetup = async (
    draft: SongSetupDraft,
    createMode: CreateDifficultyMode,
  ): Promise<{ ok: true } | { ok: false; error: string; field?: SongSetupErrorField }> => {
    if (liveReadOnlyRef.current) return { ok: false, error: liveReadOnlyMessage() };
    const res =
      songSetupDialog.mode === 'create'
        ? await doCreateDifficulty(draft, createMode)
        : await doApplySongSetup(draft);
    if (!res.ok) return res;
    bumpBeatmapFiles();
    syncLiveHostIfNeeded();
    return { ok: true };
  };

  return { handleSubmitSongSetup };
}
