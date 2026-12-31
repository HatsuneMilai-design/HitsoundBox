import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { toast } from 'sonner';
import { difficultyDisplayName, refreshCurrentEntry, type DifficultySet } from './beatmap/difficultySet';
import type { EditorBeatmap } from './beatmap/editorBeatmap';
import type { EditorBeatmapData } from './beatmap/types';
import type { EditorSelection } from './core/selection';
import type { EditorHistory } from './history/history';
import { collectEmbeddedFilenames } from './hitsound/compositeSamples';
import { baseName as sampleBaseName, samplePathKey } from './import/fileNames';
import { clampSeekTime } from './input/wheelSeek';
import { applyRemoteOpToBeatmap, buildLiveOpFromEvents } from './live/beatmapSync';
import type { LiveAssetRef, LiveAtomicOp, LiveMapSnapshot } from './live/protocol';
import type { EditorDerivedState } from './playfield/derivedState';
import { NO_TIMING_MARKS, type TimingMarks } from './timeline/timingMarks';
import { visibleMsToZoom, type TimelineViewport } from './timeline/viewport';

export interface LiveMirrorOriginLike {
  projectId: string;
  setId: number;
  sampleNames: Iterable<string>;
}

export interface LiveOptimisticEmbeddedEdit {
  projectId: string;
  filename: string;
  blob: Blob;
  sha256: string;
  version: number;
  rollback: () => void;
}

export interface LiveUiSnapshotLike {
  phase: string;
  code: string | null;
  self: { clientId: string } | null;
  followClientId: string | null;
  penActive: boolean;
}

export interface LiveAssetsInputLike {
  audio: { filename: string; blob: Blob } | null;
  background: { filename: string; blob: Blob } | null;
  embeddedSamples: ReadonlyArray<{ filename: string; blob: Blob }>;
  difficulties?: ReadonlyArray<{ id: string; filename: string; blob: Blob }>;
  backgroundFiles?: ReadonlyArray<{ filename: string; blob: Blob }>;
  mirrorSetId?: number | null;
  mirrorVerified?: boolean;
  mirrorSampleNames?: ReadonlySet<string> | null;
}

export interface LiveMapApplyOptionsLike {
  preserveAudio?: boolean;
  preserveBackground?: boolean;
  preserveEmbeddedSamples?: boolean;
  preserveTime?: boolean;
}

export type LiveDifficultyLoadResultLike =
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

export interface LiveHostRejoinContextLike {
  code: string;
  assets: LiveAssetsInputLike;
  signal: AbortSignal;
  isCurrent: () => boolean;
}

export interface LiveSessionCallbacksLike {
  onRoomClosed?: (reason: string) => void;
  onHostRejoin?: (snapshot: LiveMapSnapshot, context: LiveHostRejoinContextLike) => boolean | Promise<boolean>;
  onRemoteMapSnapshot: (snapshot: LiveMapSnapshot, opts?: LiveMapApplyOptionsLike) => void;
  onRemoteDifficultySetUpdate?: (difficultySet: DifficultySet) => void;
  onReturnToHostDifficulty?: () => void;
  onRemoteOp: (op: LiveAtomicOp, actorId: string, rev: number, timingSlots?: ReadonlySet<string>) => void;
  onReconciledBeatmap?: (beatmap: EditorBeatmapData, conflictKeys?: ReadonlySet<string>) => void;
  onRemoteAudio: (filename: string, bytes: ArrayBuffer) => void;
  onRemoteBackground: (blob: Blob | null) => void;
  onRejectedEmbeddedSample?: (filename: string, rejectedSha256?: string) => void;
  onRemoteEmbeddedSample: (filename: string, blob: Blob, current?: () => boolean) => void;
  onFollowPlaybackSync: (timeMs: number, isPlaying: boolean, rate: number) => boolean;
  onReadOnlyChange: (readOnly: boolean) => void;
  onToast?: (kind: 'info' | 'success' | 'error' | 'warning', message: string) => void;
}

export interface LiveSessionLike<TUiSnapshot extends LiveUiSnapshotLike = LiveUiSnapshotLike> {
  readonly isActive: boolean;
  readonly isHost: boolean;
  readonly canEdit: boolean;
  readonly mapId: string | null;
  readonly overlay: { readonly cursors: ReadonlyMap<string, { timeMs: number; isPlaying: boolean; rate: number }> };
  subscribe(listener: () => void): () => void;
  getSnapshot(): TUiSnapshot;
  setCallbacks(callbacks: LiveSessionCallbacksLike): void;
  waitForPendingHostSamples(opts: { requireComplete: boolean }): Promise<void>;
  clearIncompleteHostSamples(): void;
  disconnectHostPreservingLocal(reason: string): void;
  returnToHostDifficultySync(): LiveDifficultyLoadResultLike;
  loadRemoteDifficulty(targetId: string, isCurrent: () => boolean): Promise<LiveDifficultyLoadResultLike>;
  fetchRemoteBackgroundBlob(ref: LiveAssetRef | null): Promise<Blob | null>;
  resolveRemoteBackgroundRefForFilename(filename: string, strict: boolean): LiveAssetRef | null;
  isFollowingOverRtc(): boolean;
  beginHostMapSwitch(): void;
  syncHostMapSwitch(
    snapshot: LiveMapSnapshot,
    assets: LiveAssetsInputLike,
    isCurrent: () => boolean,
    guard: { isSameProject: () => boolean; refresh: () => void },
  ): void;
  resolveUploadedAsset(filename: string): LiveAssetRef | undefined;
  sendLocalOp(op: LiveAtomicOp): void;
  joinRoom(code: string): Promise<boolean>;
  stop(): Promise<void>;
  startHosting(
    snapshot: LiveMapSnapshot,
    assets: LiveAssetsInputLike,
    title: string | undefined,
    isCurrent: () => boolean,
    guard: { isSameProject: () => boolean; refresh: () => void },
  ): Promise<string | null>;
}

export interface LiveAssetStoreLike {
  loadAudio(projectId: string): Promise<{ filename: string; blob: Blob } | null>;
  loadBackground(projectId: string): Promise<{ filename: string; blob: Blob } | null>;
  loadDifficulty(projectId: string, id: string): Promise<unknown>;
  listBackgroundFiles(projectId: string): Promise<ReadonlyArray<{ filename: string; blob: Blob }>>;
  listEmbeddedSamples(projectId: string): Promise<string[]>;
  saveEmbeddedSample(projectId: string, filename: string, blob: Blob): Promise<unknown>;
  embeddedVersion(projectId: string, filename: string): number;
}

export interface LiveViewerAssetsLike {
  persistToAssetStore(assetStore: LiveAssetStoreLike, projectId: string): Promise<void>;
  resetForSnapshot(opts?: LiveMapApplyOptionsLike): void;
  setAudio(filename: string, bytes: ArrayBuffer): void;
  setBackground(filename: string | null | undefined, blob: Blob | null): void;
  setEmbeddedSample(filename: string, blob: Blob): void;
  deleteEmbeddedSample(filename: string, blob: Blob): void;
}

export interface UseLiveSessionSyncParams<
  TSession extends LiveSessionLike,
  TAssetStore extends LiveAssetStoreLike,
  TViewerAssets extends LiveViewerAssetsLike,
  TRejoinCtx extends LiveHostRejoinContextLike,
  TBuffer,
> {
  liveSession: TSession;
  liveSessionRef: MutableRefObject<TSession | null>;
  liveCallbacksRef: MutableRefObject<LiveSessionCallbacksLike>;
  liveViewerAssets: TViewerAssets;
  assetStore: TAssetStore;
  beatmap: EditorBeatmap;
  derived: EditorDerivedState;
  selection: EditorSelection;
  history: EditorHistory;
  viewport: TimelineViewport;
  clock: {
    readonly currentTime: number;
    readonly isPlaying: boolean;
    seek(timeMs: number): void;
    pause(): void;
    setRate(rate: number): void;
  };
  player: {
    readonly durationMs: number;
    readonly playbackRate: number;
    readonly audioContext: { readonly state: string } | null | undefined;
    prepareAudio(bytes: ArrayBuffer): Promise<TBuffer>;
    loadBuffer(buffer: TBuffer): void;
    play(): void;
    pause(): void;
    unload(): void;
  };
  placement: {
    readonly editMode: string;
    cancel(): void;
  };
  setEditMode: (mode: 'sound' | 'objects') => void;
  editorAliveRef: MutableRefObject<boolean>;
  localProjectInstanceRef: MutableRefObject<number>;
  projectIdRef: MutableRefObject<string | null>;
  difficultySetRef: MutableRefObject<DifficultySet | null>;
  setDifficultySet: (next: DifficultySet | null) => void;
  sampleMapRef: MutableRefObject<Record<string, string>>;
  mirrorOriginRef: MutableRefObject<LiveMirrorOriginLike | null>;
  liveViewerMapRef: MutableRefObject<boolean>;
  setIsLiveViewerMap: Dispatch<SetStateAction<boolean>>;
  viewerFallbackRef: MutableRefObject<boolean>;
  liveDiffSwitchSeqRef: MutableRefObject<number>;
  setLiveDiffLoadingId: Dispatch<SetStateAction<string | null>>;
  autosaveRef: MutableRefObject<{ trigger(): void } | null>;
  extraFilesRef: MutableRefObject<string[]>;
  applyingRemoteLiveRef: MutableRefObject<boolean>;
  prevSampleFilesRef: MutableRefObject<EditorBeatmapData['sampleFiles']>;
  stashedSamplesRef: MutableRefObject<unknown[]>;
  setStashedSamples: (next: []) => void;
  setDirty: Dispatch<SetStateAction<boolean>>;
  setDivisor: Dispatch<SetStateAction<number>>;
  syncDistanceSpacingFromBeatmap: (raw: number) => void;
  setZoom: Dispatch<SetStateAction<number>>;
  setTimingMarks: Dispatch<SetStateAction<TimingMarks>>;
  setArmedSampleIndexSync: (next: number | null) => void;
  lastShownTimeRef: MutableRefObject<number>;
  setTime: (timeMs: number) => void;
  bgUrlRef: MutableRefObject<string | null>;
  setBackgroundBlob: (blob: Blob | null) => void;
  setNotice: (msg: string) => void;
  endVolumeDragsRef: MutableRefObject<() => void>;
  cancelPlayfieldGestureRef: MutableRefObject<() => void>;
  cancelTimelineGestureRef: MutableRefObject<() => void>;
  remoteAudioSeqRef: MutableRefObject<number>;
  setTrackName: Dispatch<SetStateAction<string | null>>;
  clearEmbeddedSamples: (names?: readonly string[]) => void;
  optimisticEmbeddedEditsRef: MutableRefObject<Map<string, LiveOptimisticEmbeddedEdit>>;
  embeddedNamesRef: MutableRefObject<string[]>;
  addEmbeddedSample: (filename: string, blob: Blob) => void;
  syncingFollowRef: MutableRefObject<boolean>;
  setRateState: Dispatch<SetStateAction<number>>;
  lastFollowSeekAtRef: MutableRefObject<number>;
  followTimeRafRef: MutableRefObject<number | null>;
  promoteLiveRef: MutableRefObject<() => Promise<{ ok: true } | { ok: false; reason: string }>>;
  setLeavePrompt: Dispatch<SetStateAction<{ proceed: (hooks?: { commit: () => void; cancel: () => void }) => void | Promise<boolean>; action?: 'join-live' } | null>>;
  cacheReady: boolean;
  liveRoomCode: string | null;
  setLiveRoomCode: (code: string | null) => void;
  getStoreLiveRoomCode: () => string | null;
  playfieldHostRef: MutableRefObject<HTMLDivElement | null>;
  cloudUserId: number | null;
  ensureProjectId: () => string;
  resetLiveViewerState: (clearAssets: boolean) => void;
  resetForLiveProject: () => void;
  releaseLiveProject: () => void;
  restoreLiveHostCopy: (
    snapshot: LiveMapSnapshot,
    context: TRejoinCtx,
    applyState: (apply: () => void) => void,
  ) => Promise<boolean>;
  resolveStoredBackground: (
    store: TAssetStore,
    projectId: string,
    bgName: string | undefined,
  ) => Promise<{ filename: string; blob: Blob } | null>;
  collectHostEmbeddedSamples: (
    store: TAssetStore,
    projectId: string | null,
    viewerAssets: TViewerAssets,
    isCurrent: () => boolean,
    referencedFilenames: string[],
  ) => Promise<Array<{ filename: string; blob: Blob }>>;
  onRemoteAudioPrepared?: () => void;
  treatInterruptedAudioContextAsBlocked?: boolean;
}

export function useLiveSessionSync<
  TSession extends LiveSessionLike,
  TAssetStore extends LiveAssetStoreLike,
  TViewerAssets extends LiveViewerAssetsLike,
  TRejoinCtx extends LiveHostRejoinContextLike,
  TBuffer,
>({
  liveSession,
  liveSessionRef,
  liveCallbacksRef,
  liveViewerAssets,
  assetStore,
  beatmap,
  derived,
  selection,
  history,
  viewport,
  clock,
  player,
  placement,
  setEditMode,
  editorAliveRef,
  localProjectInstanceRef,
  projectIdRef,
  difficultySetRef,
  setDifficultySet,
  sampleMapRef,
  mirrorOriginRef,
  liveViewerMapRef,
  setIsLiveViewerMap,
  viewerFallbackRef,
  liveDiffSwitchSeqRef,
  setLiveDiffLoadingId,
  autosaveRef,
  extraFilesRef,
  applyingRemoteLiveRef,
  prevSampleFilesRef,
  stashedSamplesRef,
  setStashedSamples,
  setDirty,
  setDivisor,
  syncDistanceSpacingFromBeatmap,
  setZoom,
  setTimingMarks,
  setArmedSampleIndexSync,
  lastShownTimeRef,
  setTime,
  bgUrlRef,
  setBackgroundBlob,
  setNotice,
  endVolumeDragsRef,
  cancelPlayfieldGestureRef,
  cancelTimelineGestureRef,
  remoteAudioSeqRef,
  setTrackName,
  clearEmbeddedSamples,
  optimisticEmbeddedEditsRef,
  embeddedNamesRef,
  addEmbeddedSample,
  syncingFollowRef,
  setRateState,
  lastFollowSeekAtRef,
  followTimeRafRef,
  promoteLiveRef,
  setLeavePrompt,
  cacheReady,
  liveRoomCode,
  setLiveRoomCode,
  getStoreLiveRoomCode,
  playfieldHostRef,
  cloudUserId,
  ensureProjectId,
  resetLiveViewerState,
  resetForLiveProject,
  releaseLiveProject,
  restoreLiveHostCopy,
  resolveStoredBackground,
  collectHostEmbeddedSamples,
  onRemoteAudioPrepared,
  treatInterruptedAudioContextAsBlocked = true,
}: UseLiveSessionSyncParams<TSession, TAssetStore, TViewerAssets, TRejoinCtx, TBuffer>) {
  const liveSnapshot = useSyncExternalStore(
    liveSession.subscribe,
    liveSession.getSnapshot as () => ReturnType<TSession['getSnapshot']>,
  );
  const [liveChatVisible, setLiveChatVisible] = useState(true);
  const [liveChatFocusReq, setLiveChatFocusReq] = useState(0);
  const [lastLiveChatRoom, setLastLiveChatRoom] = useState<string | null>(null);
  if (liveSnapshot.code !== lastLiveChatRoom) {
    setLastLiveChatRoom(liveSnapshot.code);
    if (liveSnapshot.code !== null && !liveChatVisible) {
      setLiveChatVisible(true);
    }
  }

  const liveSnapshotSeqRef = useRef(0);
  const liveEditRevRef = useRef(0);
  const collectCurrentLiveSnapshotAndAssets = useCallback(async (): Promise<{
    snapshot: LiveMapSnapshot; assets: LiveAssetsInputLike;
    isSameProject: () => boolean; isCurrent: () => boolean;
  } | null> => {
    const seq = ++liveSnapshotSeqRef.current;
    const editRev = liveEditRevRef.current;
    const projectInstance = localProjectInstanceRef.current;
    const pid = projectIdRef.current;
    const data = structuredClone(beatmap.data);
    const set = structuredClone(difficultySetRef.current);
    const currentSet = set ? refreshCurrentEntry(set, data) : null;
    const sampleMap = { ...sampleMapRef.current };
    const formatVersion = derived.formatVersion;
    const rawMirrorOrigin = structuredClone(mirrorOriginRef.current);
    const isSameProject = () => editorAliveRef.current && localProjectInstanceRef.current === projectInstance &&
      (pid === null || projectIdRef.current === pid) && difficultySetRef.current?.currentId === set?.currentId;
    const isLatestCollection = () => isSameProject() && liveSnapshotSeqRef.current === seq;
    const isCurrent = () => isLatestCollection() && projectIdRef.current === pid && liveEditRevRef.current === editRev;
    const audioRecord = pid ? await assetStore.loadAudio(pid).catch(() => null) : null;
    if (!isLatestCollection()) return null;
    const bgName = data.events.background;
    const bgRecord = pid ? await resolveStoredBackground(assetStore, pid, bgName) : null;
    if (!isLatestCollection()) return null;
    try {
      await liveSessionRef.current?.waitForPendingHostSamples({ requireComplete: true });
    } catch (err) {
      if (!isLatestCollection()) return null;
      const msg = err instanceof Error ? err.message : '协作音效尚未同步完成';
      const session = liveSessionRef.current;
      if (session?.isHost && session.isActive) session.disconnectHostPreservingLocal(msg);
      else toast.error(msg);
      return null;
    }
    if (!isLatestCollection()) return null;
    const embeddedSamples = await collectHostEmbeddedSamples(
      assetStore, pid, liveViewerAssets, isLatestCollection,
      Object.values(data.sampleFiles ?? {}).flatMap(collectEmbeddedFilenames),
    );
    if (!isLatestCollection()) return null;
    const difficulties: Array<{ id: string; filename: string; blob: Blob }> = [];
    const backgroundFiles: Array<{ filename: string; blob: Blob }> = [];
    if (pid && currentSet) {
      const siblingBgNames = new Set<string>();
      for (const entry of currentSet.entries) {
        if (entry.id === currentSet.currentId || entry.mode !== 0) continue;
        const stored = await assetStore.loadDifficulty(pid, entry.id).catch(() => null) as {
          kind?: string;
          beatmap?: EditorBeatmapData;
        } | null;
        if (!isLatestCollection()) return null;
        if (!stored || stored.kind !== 'beatmap' || !stored.beatmap) continue;
        difficulties.push({
          id: entry.id,
          filename: entry.filename,
          blob: new Blob([JSON.stringify(stored)], { type: 'application/json' }),
        });
        const siblingBg = stored.beatmap.events.background?.trim();
        if (siblingBg) siblingBgNames.add(siblingBg.toLowerCase());
      }
      if (siblingBgNames.size > 0) {
        const currentBgLower = bgRecord?.filename.toLowerCase() ?? null;
        const addedBgKeys = new Set<string>();
        const mainBg = await assetStore.loadBackground(pid).catch(() => null);
        if (!isLatestCollection()) return null;
        const extraBgs = await assetStore.listBackgroundFiles(pid).catch(() => []);
        if (!isLatestCollection()) return null;
        const allBgRecords = mainBg ? [mainBg, ...extraBgs] : extraBgs;
        for (const rec of allBgRecords) {
          const lower = rec.filename.toLowerCase();
          if (lower === currentBgLower || addedBgKeys.has(lower)) continue;
          const baseLower = sampleBaseName(lower).toLowerCase();
          const matched = siblingBgNames.has(lower)
            || [...siblingBgNames].some((wanted) => sampleBaseName(wanted).toLowerCase() === baseLower);
          if (!matched) continue;
          addedBgKeys.add(lower);
          backgroundFiles.push({ filename: rec.filename, blob: rec.blob });
        }
      }
    }
    const snapshot: LiveMapSnapshot = {
      mapId: `map_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      rev: 0,
      formatVersion,
      beatmap: data,
      sampleMap,
      setId: pid,
      difficultySet: currentSet,
      assets: { audio: null, background: null, embeddedSamples: {} },
    };
    const mirrorOrigin = rawMirrorOrigin && pid && rawMirrorOrigin.projectId === pid
      ? rawMirrorOrigin
      : null;
    const metadataSetId = data.metadata.beatmapSetId;
    const mirrorSetId = mirrorOrigin?.setId
      ?? (Number.isSafeInteger(metadataSetId) && metadataSetId > 0 ? metadataSetId : null);
    return {
      isSameProject,
      isCurrent,
      snapshot,
      assets: {
        audio: audioRecord ? { filename: audioRecord.filename, blob: audioRecord.blob } : null,
        background: bgRecord ? { filename: bgRecord.filename, blob: bgRecord.blob } : null,
        embeddedSamples,
        ...(difficulties.length > 0 ? { difficulties } : {}),
        ...(backgroundFiles.length > 0 ? { backgroundFiles } : {}),
        ...(mirrorSetId
          ? {
              mirrorSetId,
              mirrorVerified: Boolean(mirrorOrigin),
              mirrorSampleNames: mirrorOrigin ? new Set(mirrorOrigin.sampleNames) : null,
            }
          : {}),
      },
    };
  }, [assetStore, beatmap, derived, liveViewerAssets, collectHostEmbeddedSamples, difficultySetRef, editorAliveRef, liveSessionRef, localProjectInstanceRef, mirrorOriginRef, projectIdRef, resolveStoredBackground, sampleMapRef]);

  const finalizeLiveExit = async () => {
    const pendingDiscard = pendingJoinDiscardRef.current;
    pendingJoinDiscardRef.current = null;
    pendingDiscard?.cancel();
    const viewer = liveViewerMapRef.current;
    if (viewer) viewerFallbackRef.current = true;
    releaseLiveProject();
    setLiveRoomCode(null);
    if (viewer) {
      const pid = ensureProjectId();
      liveViewerMapRef.current = false;
      setIsLiveViewerMap(false);
      liveDiffSwitchSeqRef.current++;
      setLiveDiffLoadingId(null);
      setDifficultySet(null);
      history.markUnsaved();
      setDirty(true);
      autosaveRef.current?.trigger();
      try {
        await liveViewerAssets.persistToAssetStore(assetStore, pid);
        if (projectIdRef.current === pid && !liveViewerMapRef.current) viewerFallbackRef.current = false;
      } catch {
        toast.error('直播资源暂存失败，已保留内存副本，请重新保存');
      }
    } else if (history.dirty) {
      autosaveRef.current?.trigger();
    }
  };

  const applyLiveDifficultyResult = (
    result: Extract<LiveDifficultyLoadResultLike, { ok: true }>,
    opts?: { preserveTime?: boolean },
  ) => {
    resetForLiveProject();
    extraFilesRef.current = [];
    const seq = ++liveDiffSwitchSeqRef.current;
    const prevTime = clock.currentTime;
    const prevBg = beatmap.data.events.background?.trim().toLowerCase() ?? null;
    const nextBg = result.beatmap.events.background?.trim().toLowerCase() ?? null;
    applyingRemoteLiveRef.current = true;
    try {
      if (clock.isPlaying) player.pause();
      derived.setFormatVersion(result.formatVersion);
      beatmap.replaceData(structuredClone(result.beatmap));
      prevSampleFilesRef.current = structuredClone(beatmap.data.sampleFiles);
      sampleMapRef.current = { ...result.sampleMap };
      history.clear();
      stashedSamplesRef.current = [];
      setStashedSamples([]);
      selection.clear();
      setDirty(false);
      setDivisor(beatmap.data.editor.beatDivisor);
      syncDistanceSpacingFromBeatmap(beatmap.data.editor.distanceSpacing);
      viewport.loadTimelineZoom(beatmap.data.editor);
      setZoom(visibleMsToZoom(viewport.visibleDuration));
      setTimingMarks(NO_TIMING_MARKS);
      setArmedSampleIndexSync(null);
      setDifficultySet(result.difficultySet ? structuredClone(result.difficultySet) : null);
      if (opts?.preserveTime !== false) {
        const nextTime = clampSeekTime(prevTime, Math.max(derived.maxEndTime, player.durationMs));
        clock.seek(nextTime);
        viewport.followTime(clock.currentTime);
        lastShownTimeRef.current = clock.currentTime;
        setTime(clock.currentTime);
      }
    } finally {
      applyingRemoteLiveRef.current = false;
    }

    if (nextBg !== prevBg || (nextBg && !bgUrlRef.current)) {
      if (!nextBg || !result.backgroundRef) {
        liveViewerAssets.setBackground(null, null);
        setBackgroundBlob(null);
      } else {
        const targetBgName = result.beatmap.events.background || result.backgroundRef.filename;
        void liveSession.fetchRemoteBackgroundBlob(result.backgroundRef).then((blob) => {
          if (!editorAliveRef.current || liveDiffSwitchSeqRef.current !== seq) return;
          liveViewerAssets.setBackground(targetBgName, blob);
          setBackgroundBlob(blob);
        });
      }
    }
  };

  const returnToHostLiveDifficulty = (preserveTime = true) => {
    const result = liveSession.returnToHostDifficultySync();
    if (!result.ok) {
      if (!result.cancelled && result.reason) toast.error(result.reason);
      return;
    }
    applyLiveDifficultyResult(result, { preserveTime });
    const version = difficultyDisplayName(result.beatmap.metadata.version);
    setNotice(`已切回主播当前难度：${version}`);
    toast.success(`已切回主播当前难度：${version}`);
  };

  const doSwitchLiveDifficulty = async (targetId: string) => {
    if (!liveViewerMapRef.current) return;
    const pid = projectIdRef.current, instance = localProjectInstanceRef.current;
    const { code, self } = liveSession.getSnapshot();
    const mapId = liveSession.mapId;
    const seq = ++liveDiffSwitchSeqRef.current;
    const current = () => {
      const ui = liveSession.getSnapshot();
      return editorAliveRef.current && liveDiffSwitchSeqRef.current === seq &&
        localProjectInstanceRef.current === instance && projectIdRef.current === pid &&
        liveSessionRef.current === liveSession && liveSession.isActive && liveViewerMapRef.current &&
        !liveSession.isHost && ui.phase === 'connected' && !!code && ui.code === code &&
        !!self && ui.self?.clientId === self.clientId && !!mapId && liveSession.mapId === mapId;
    };
    if (!current()) return;
    let stale = false;
    const unsubscribe = liveSession.subscribe(() => { if (!current()) stale = true; });
    setLiveDiffLoadingId(targetId);
    try {
      const result = await liveSession.loadRemoteDifficulty(targetId, () => !stale && current());
      if (stale || !current()) return;
      if (!result.ok) {
        if (!result.cancelled && result.reason) {
          toast.error(result.reason);
          setNotice(`切换难度失败：${result.reason}`);
        }
        return;
      }
      setLiveDiffLoadingId(null);
      applyLiveDifficultyResult(result, { preserveTime: true });
      const version = difficultyDisplayName(result.beatmap.metadata.version);
      const tip = result.isHostDifficulty
        ? `已切回主播当前难度：${version}`
        : `正在查看其他难度（只读）：${version}`;
      setNotice(tip);
      toast.success(tip);
    } finally {
      unsubscribe();
      if (editorAliveRef.current && liveDiffSwitchSeqRef.current === seq) {
        setLiveDiffLoadingId((cur) => (cur === targetId ? null : cur));
      }
    }
  };

  useLayoutEffect(() => {
    const syncChangedBackground = (previousBg: string | undefined) => {
      const nextBg = beatmap.data.events.background;
      if (nextBg !== previousBg) {
        liveViewerAssets.setBackground(null, null);
        if (!nextBg) {
          setBackgroundBlob(null);
        } else {
          const expectedMap = liveSession.mapId;
          void liveSession
            .fetchRemoteBackgroundBlob(liveSession.resolveRemoteBackgroundRefForFilename(nextBg, false))
            .then((blob) => {
              if (editorAliveRef.current && liveSession.mapId === expectedMap && beatmap.data.events.background === nextBg) {
                liveViewerAssets.setBackground(nextBg, blob);
                setBackgroundBlob(blob);
              }
            })
            .catch(() => {});
        }
      }
    };
    liveCallbacksRef.current = {
    onRoomClosed: finalizeLiveExit,
    onHostRejoin: async (snapshot, context) => {
      if (!editorAliveRef.current || !context.isCurrent()) return false;
      const accepted = await restoreLiveHostCopy(snapshot, context as TRejoinCtx, (apply) => {
        applyingRemoteLiveRef.current = true;
        try {
          endVolumeDragsRef.current?.();
          cancelPlayfieldGestureRef.current?.();
          cancelTimelineGestureRef.current?.();
          remoteAudioSeqRef.current++;
          apply();
          liveViewerMapRef.current = false;
          setIsLiveViewerMap(false);
          viewerFallbackRef.current = false;
          mirrorOriginRef.current = null;
          prevSampleFilesRef.current = structuredClone(beatmap.data.sampleFiles);
        } finally {
          applyingRemoteLiveRef.current = false;
        }
      });
      const ok = accepted && editorAliveRef.current && context.isCurrent();
      if (ok) {
        const pendingDiscard = pendingJoinDiscardRef.current;
        pendingJoinDiscardRef.current = null;
        pendingDiscard?.commit();
      }
      return ok;
    },
    onReconciledBeatmap: (data, conflictKeys) => {
      const previousBg = beatmap.data.events.background;
      applyingRemoteLiveRef.current = true;
      try {
        beatmap.replaceData({
          ...data,
          editor: { ...beatmap.data.editor, bookmarks: data.editor.bookmarks },
          events: { ...beatmap.data.events, background: data.events.background },
          sampleGroupNames: beatmap.data.sampleGroupNames ? { ...beatmap.data.sampleGroupNames } : undefined,
          pinnedSampleIndices: beatmap.data.pinnedSampleIndices ? [...beatmap.data.pinnedSampleIndices] : undefined,
          raw: beatmap.data.raw,
        }, { preserveTimingHistory: true });
        prevSampleFilesRef.current = structuredClone(beatmap.data.sampleFiles);
        syncChangedBackground(previousBg);
        selection.clear();
        if (conflictKeys) history.invalidateConflictingCommands(conflictKeys);
        else history.discardReplacedModelCommands();
      } finally {
        applyingRemoteLiveRef.current = false;
      }
    },
    onRemoteMapSnapshot: (snapshot, opts) => {
      resetForLiveProject();
      viewerFallbackRef.current = false;
      liveSessionRef.current?.clearIncompleteHostSamples();
      localProjectInstanceRef.current++;
      if (!opts?.preserveAudio) remoteAudioSeqRef.current++;
      liveDiffSwitchSeqRef.current++;
      liveViewerMapRef.current = true;
      setIsLiveViewerMap(true);
      setLiveDiffLoadingId(null);
      const prevTime = clock.currentTime;
      applyingRemoteLiveRef.current = true;
      try {
        endVolumeDragsRef.current();
        cancelPlayfieldGestureRef.current?.();
        cancelTimelineGestureRef.current?.();
        derived.setFormatVersion(snapshot.formatVersion);
        beatmap.replaceData(structuredClone(snapshot.beatmap));
        prevSampleFilesRef.current = structuredClone(beatmap.data.sampleFiles);
        sampleMapRef.current = { ...(snapshot.sampleMap ?? {}) };
        extraFilesRef.current = [];
        liveViewerAssets.resetForSnapshot(opts);
        history.clear();
        stashedSamplesRef.current = [];
        setStashedSamples([]);
        selection.clear();
        setDirty(false);
        setDivisor(beatmap.data.editor.beatDivisor);
        syncDistanceSpacingFromBeatmap(beatmap.data.editor.distanceSpacing);
        viewport.loadTimelineZoom(beatmap.data.editor);
        setZoom(visibleMsToZoom(viewport.visibleDuration));
        if (!opts?.preserveAudio) {
          player.unload();
          setTrackName(snapshot.assets?.audio?.filename ?? snapshot.beatmap.general.audioFilename ?? null);
        }
        if (!opts?.preserveBackground) {
          setBackgroundBlob(null);
        }
        if (!opts?.preserveEmbeddedSamples) {
          clearEmbeddedSamples();
        }
        setTimingMarks(NO_TIMING_MARKS);
        setArmedSampleIndexSync(null);
        setDifficultySet(snapshot.difficultySet ? structuredClone(snapshot.difficultySet) : null);
        if (opts?.preserveTime) {
          const nextTime = clampSeekTime(prevTime, Math.max(derived.maxEndTime, player.durationMs));
          clock.seek(nextTime);
          viewport.followTime(clock.currentTime);
          lastShownTimeRef.current = clock.currentTime;
          setTime(clock.currentTime);
        }
        const pendingDiscard = pendingJoinDiscardRef.current;
        pendingJoinDiscardRef.current = null;
        pendingDiscard?.commit();
      } finally {
        applyingRemoteLiveRef.current = false;
      }
    },
    onRemoteDifficultySetUpdate: (nextSet) => {
      setDifficultySet(structuredClone(nextSet));
    },
    onReturnToHostDifficulty: () => {
      returnToHostLiveDifficulty(true);
    },
    onRemoteOp: (op, _actorId, _rev, timingSlots) => {
      const previousBg = beatmap.data.events.background;
      applyingRemoteLiveRef.current = true;
      try {
        applyRemoteOpToBeatmap(beatmap, op);
        if (timingSlots?.size) history.invalidateConflictingCommands(timingSlots);
        else history.markUnsaved();
        setDirty(true);
        prevSampleFilesRef.current = structuredClone(beatmap.data.sampleFiles);
        syncChangedBackground(previousBg);
      } finally {
        applyingRemoteLiveRef.current = false;
      }
    },
    onRemoteAudio: (filename, bytes) => {
      const audioSeq = ++remoteAudioSeqRef.current;
      const expectedMapId = liveSession.mapId;
      liveViewerAssets.setAudio(filename, bytes);
      void player.prepareAudio(bytes).then((buffer) => {
        if (!editorAliveRef.current || remoteAudioSeqRef.current !== audioSeq || liveSession.mapId !== expectedMapId) return;
        onRemoteAudioPrepared?.();
        player.loadBuffer(buffer);
        setTrackName(filename);
        const followId = liveSession.getSnapshot().followClientId;
        if (followId) {
          const target = liveSession.overlay.cursors.get(followId);
          if (target) liveCallbacksRef.current.onFollowPlaybackSync(target.timeMs, target.isPlaying, target.rate);
        }
      }).catch(() => {});
    },
    onRemoteBackground: (blob) => {
      liveViewerAssets.setBackground(beatmap.data.events.background, blob);
      setBackgroundBlob(blob);
    },
    onRejectedEmbeddedSample: (filename, rejectedSha256) => {
      const entry = optimisticEmbeddedEditsRef.current.get(samplePathKey(filename));
      if (!entry || entry.projectId !== projectIdRef.current ||
          (rejectedSha256 && entry.sha256 !== rejectedSha256) ||
          assetStore.embeddedVersion(entry.projectId, entry.filename) !== entry.version) return;
      entry.rollback();
    },
    onRemoteEmbeddedSample: async (filename, blob, current = () => true) => {
      if (!current()) return;
      const session = liveSessionRef.current;
      const isHostSession = Boolean(!liveViewerMapRef.current && session?.isHost && session?.isActive);
      if (!liveViewerMapRef.current && !isHostSession) return;
      const pid = projectIdRef.current;
      const expectedProjectInstance = localProjectInstanceRef.current;
      const sameProject = () => current() && projectIdRef.current === pid &&
        localProjectInstanceRef.current === expectedProjectInstance;
      const key = samplePathKey(filename);
      const matches = (name: string) => samplePathKey(name) === key;
      let canonical = embeddedNamesRef.current.find(matches);
      let canPersist = true;
      if (!canonical && isHostSession && pid) {
        const names = await assetStore.listEmbeddedSamples(pid).catch(() => null);
        if (!sameProject() || !session?.isActive || !session.isHost || liveViewerMapRef.current) return;
        canonical = names?.find(matches) ?? embeddedNamesRef.current.find(matches);
        canPersist = names !== null || canonical !== undefined;
      }
      const name = canonical ?? filename;
      optimisticEmbeddedEditsRef.current.delete(key);
      liveViewerAssets.setEmbeddedSample(name, blob);
      addEmbeddedSample(name, blob);
      if (isHostSession && sameProject()) {
        history.markUnsaved();
        setDirty(true);
        if (pid && canPersist) {
          return assetStore.saveEmbeddedSample(pid, name, blob).then(() => {
            if (sameProject()) liveViewerAssets.deleteEmbeddedSample(name, blob);
          }).catch(() => {});
        }
      }
    },
    onFollowPlaybackSync: (timeMs, isPlaying, nextRate) => {
      syncingFollowRef.current = true;
      try {
        const safeRate = Math.max(0.25, Math.min(2, nextRate || 1));
        const rateChanged = Math.abs(player.playbackRate - safeRate) > 0.001;
        if (rateChanged) {
          clock.setRate(safeRate);
          setRateState(safeRate);
        }
        const target = clampSeekTime(timeMs, Math.max(derived.maxEndTime, player.durationMs));
        const now = performance.now();
        if (isPlaying) {
          if (!clock.isPlaying) {
            clock.seek(target);
            lastFollowSeekAtRef.current = now;
            player.play();
          } else {
            const driftThreshold = liveSession.isFollowingOverRtc() ? 300 : 450;
            const cooldownPassed = rateChanged || now - lastFollowSeekAtRef.current >= 600;
            if (cooldownPassed && Math.abs(clock.currentTime - target) > driftThreshold) {
              clock.seek(target);
              lastFollowSeekAtRef.current = now;
            }
          }
          if (player.audioContext?.state === 'suspended' || (treatInterruptedAudioContextAsBlocked && player.audioContext?.state === 'interrupted')) {
            return false;
          }
        } else {
          if (clock.isPlaying) {
            clock.pause();
            lastFollowSeekAtRef.current = 0;
          }
          if (Math.abs(clock.currentTime - target) > 8) {
            clock.seek(target);
            viewport.followTime(clock.currentTime);
            if (followTimeRafRef.current === null) {
              followTimeRafRef.current = requestAnimationFrame(() => {
                followTimeRafRef.current = null;
                if (!editorAliveRef.current) return;
                lastShownTimeRef.current = clock.currentTime;
                setTime(clock.currentTime);
              });
            }
          }
        }
        return true;
      } finally {
        syncingFollowRef.current = false;
      }
    },
    onReadOnlyChange: (readOnly) => {
      history.setReadOnly(readOnly, 'live');
      if (readOnly || history.readOnly) {
        endVolumeDragsRef.current();
        cancelPlayfieldGestureRef.current?.();
        cancelTimelineGestureRef.current?.();
        placement.cancel();
        if (placement.editMode === 'objects') setEditMode('sound');
      }
    },
    onToast: (kind, message) => {
      if (kind === 'error') toast.error(message);
      else if (kind === 'warning') toast.warning(message);
      else if (kind === 'success') toast.success(message);
      else toast.info(message);
    },
    };
    liveSession.setCallbacks(liveCallbacksRef.current);
  });

  const mapSwitchTimer = useRef<number | null>(null);
  const syncLiveHostIfNeeded = useCallback(function schedule() {
    const session = liveSessionRef.current;
    if (!session?.isHost || !session.isActive) return;
    const { code, self } = session.getSnapshot();
    const clientId = self?.clientId;
    const seq = ++liveSnapshotSeqRef.current;
    const active = () => editorAliveRef.current && liveSessionRef.current === session &&
      session.isHost && session.isActive && session.getSnapshot().code === code &&
      session.getSnapshot().self?.clientId === clientId;
    if (mapSwitchTimer.current !== null) window.clearTimeout(mapSwitchTimer.current);
    mapSwitchTimer.current = window.setTimeout(async () => {
      mapSwitchTimer.current = null;
      if (!active() || seq !== liveSnapshotSeqRef.current) return;
      const instance = localProjectInstanceRef.current;
      const promoted = await promoteLiveRef.current().catch((err: unknown) => ({
        ok: false as const, reason: err instanceof Error ? err.message : String(err),
      }));
      if (!active() || instance !== localProjectInstanceRef.current || seq !== liveSnapshotSeqRef.current) return;
      if (!promoted.ok) {
        session.disconnectHostPreservingLocal('直播切图失败，已断开协作并保留本地工程：' + promoted.reason);
        return;
      }
      const result = await collectCurrentLiveSnapshotAndAssets();
      if (!result?.isSameProject() || !active()) return;
      if (!result.isCurrent()) {
        schedule();
        return;
      }
      session.syncHostMapSwitch(result.snapshot, result.assets, result.isCurrent, {
        isSameProject: result.isSameProject, refresh: schedule,
      });
    }, 80);
  }, [collectCurrentLiveSnapshotAndAssets, editorAliveRef, liveSessionRef, localProjectInstanceRef, promoteLiveRef]);

  useEffect(() => {
    let suppressingReplace = false;
    const unsub = beatmap.subscribeChanges((events) => {
      if (events.some((e) => e.type === 'objects-removed' && e.objects.length === 0)) {
        liveSnapshotSeqRef.current++;
        suppressingReplace = true;
        queueMicrotask(() => {
          suppressingReplace = false;
          prevSampleFilesRef.current = structuredClone(beatmap.data.sampleFiles);
        });
        if (!applyingRemoteLiveRef.current && liveSession.isHost) {
          liveSession.beginHostMapSwitch();
          syncLiveHostIfNeeded();
        }
        return;
      }
      liveEditRevRef.current++;
      if (suppressingReplace || applyingRemoteLiveRef.current) {
        prevSampleFilesRef.current = structuredClone(beatmap.data.sampleFiles);
        return;
      }
      if (!liveSession.isActive || !liveSession.canEdit) {
        prevSampleFilesRef.current = structuredClone(beatmap.data.sampleFiles);
        return;
      }
      const { op, nextSampleFiles } = buildLiveOpFromEvents(
        events,
        beatmap,
        prevSampleFilesRef.current,
        (filename) => liveSession.resolveUploadedAsset(filename),
      );
      prevSampleFilesRef.current = nextSampleFiles;
      if (op) liveSession.sendLocalOp(op);
    });
    return () => {
      unsub();
      if (mapSwitchTimer.current !== null) window.clearTimeout(mapSwitchTimer.current);
    };
  }, [applyingRemoteLiveRef, beatmap, liveSession, prevSampleFilesRef, syncLiveHostIfNeeded]);

  const joiningRef = useRef<string | null>(null);
  const pendingJoinDiscardRef = useRef<{ commit: () => void; cancel: () => void } | null>(null);
  const requestLiveJoin = useCallback((code: string, fromRoute = false) => {
    if (joiningRef.current === code) return;
    const proceed = (hooks?: { commit: () => void; cancel: () => void }) => {
      joiningRef.current = code;
      pendingJoinDiscardRef.current = hooks ?? null;
      setLiveRoomCode(code);
      return liveSession.joinRoom(code).then(ok => {
        if (!ok) {
          const pendingDiscard = pendingJoinDiscardRef.current;
          pendingJoinDiscardRef.current = null;
          pendingDiscard?.cancel();
          if (getStoreLiveRoomCode() === code) setLiveRoomCode(null);
        }
        return ok;
      }).finally(() => {
        if (joiningRef.current === code) joiningRef.current = null;
      });
    };
    if (history.dirty && !liveViewerMapRef.current &&
        (beatmap.objects.length > 0 || beatmap.data.timingPoints.length > 0)) {
      if (fromRoute) setLiveRoomCode(null);
      setLeavePrompt({ action: 'join-live', proceed });
      return;
    }
    proceed();
  }, [beatmap, getStoreLiveRoomCode, history, liveSession, liveViewerMapRef, setLeavePrompt, setLiveRoomCode]);
  useEffect(() => {
    if (!cacheReady || !liveRoomCode) return;
    if (liveSession.getSnapshot().code === liveRoomCode && liveSession.isActive) return;
    if (getStoreLiveRoomCode() === liveRoomCode) requestLiveJoin(liveRoomCode, true);
  }, [cacheReady, getStoreLiveRoomCode, liveRoomCode, liveSession, requestLiveJoin]);

  useEffect(() => {
    const host = playfieldHostRef.current;
    if (!host) return;
    host.classList.toggle('live-pen-cursor', liveSnapshot.penActive);
  }, [liveSnapshot.penActive, playfieldHostRef]);

  useEffect(() => () => {
    if (liveSession.isActive) void liveSession.stop();
  }, [liveSession]);

  const startLiveBroadcast = useCallback(async () => {
    const session = liveSessionRef.current;
    if (!session) return;
    if (!cloudUserId) {
      toast.info('请先登录 osu! 账号后再开启直播');
      return;
    }
    resetLiveViewerState(liveViewerMapRef.current);
    const promoted = await promoteLiveRef.current();
    if (!promoted.ok) { toast.error('未能开启直播：' + promoted.reason); return; }
    let result = await collectCurrentLiveSnapshotAndAssets();
    for (let retry = 0; retry < 2 && result?.isSameProject() && !result.isCurrent(); retry++) {
      result = await collectCurrentLiveSnapshotAndAssets();
    }
    if (!result?.isSameProject()) return;
    const { snapshot, assets, isCurrent, isSameProject } = result;
    const title = snapshot.beatmap.metadata.title
      ? `${snapshot.beatmap.metadata.artist} - ${snapshot.beatmap.metadata.title} [${snapshot.beatmap.metadata.version}]`
      : undefined;
    const shareUrl = await session.startHosting(snapshot, assets, title, isCurrent, {
      isSameProject, refresh: syncLiveHostIfNeeded,
    });
    if (!shareUrl || !isSameProject()) return;
    const code = session.getSnapshot().code;
    if (code) setLiveRoomCode(code);
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast.success(`已开启直播，短链已复制：${shareUrl}`);
    } catch {
      toast.success(`已开启直播：${shareUrl}`);
    }
  }, [cloudUserId, promoteLiveRef, collectCurrentLiveSnapshotAndAssets, setLiveRoomCode, resetLiveViewerState, syncLiveHostIfNeeded, liveSessionRef, liveViewerMapRef]);

  const toggleLiveBroadcast = () => {
    const session = liveSessionRef.current;
    if (!session) return;
    if (session.isHost) {
      void session.stop().then(() => {
        void finalizeLiveExit();
        toast.info('直播已结束');
      });
      return;
    }
    if (session.isActive) {
      toast.info('你当前正在观看其他直播，请先退出当前直播间');
      return;
    }
    void startLiveBroadcast();
  };

  return {
    liveSnapshot,
    liveChatVisible,
    setLiveChatVisible,
    liveChatFocusReq,
    setLiveChatFocusReq,
    liveSnapshotSeqRef,
    finalizeLiveExit,
    returnToHostLiveDifficulty,
    doSwitchLiveDifficulty,
    syncLiveHostIfNeeded,
    requestLiveJoin,
    toggleLiveBroadcast,
  };
}
