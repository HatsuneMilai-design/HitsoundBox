import { confirmDialog } from '@/components/ui/confirm-dialog';
// 文件管理 hook（2026-10-06 从 EditorView 拆出）：本机缓存 / 保存点 / 云端保存与历史记录 / 恢复 / 切换谱面集难度（2026-10-08）。
// 依赖由 EditorView 显式打包传入（ProjectOpsDeps 即该模块的完整依赖清单）。
// 2026-10-08 用户定（「工程」→「文件」）：去掉新建 / 打开本地工程 / 删除当前工程；
// 2026-11-25 拆分为本地保存与云端保存：
// - cacheNow：自动缓存（600ms 防抖）只写本机记录，不清 dirty——「编辑过但没保存」以显式保存为准；
// - snapshotNow：cacheNow + 写快照（导入 = 基线；替换地图时放弃旧修改可退回快照）；
// - saveNow（Ctrl+S / 文件 → 保存到本地 / 离开弹窗）：snapshotNow + markSaved；桌面端同步写入本地 Songs 文件夹；不自动上传云端；
// - saveCloudNow（文件 → 保存到云端 / 网页端状态按钮）：保存快照并上传，成功后标记已保存和 cloudSyncedAt。
// 最近打开的一份保留，站内换页仅暂存，不改保存点；其它已同步旧缓存可清理。

import { useEffect, useRef, type MutableRefObject } from 'react';
import { toast } from 'sonner';
import type { User } from '../types';
import { useStore } from '../store';
import type { TrackPlayer } from './audio/trackPlayer';
import {
  bindWrittenSourceNames,
  difficultyDisplayName,
  refreshCurrentEntry,
  type DifficultyEntry,
  type DifficultySet,
  type StoredDifficulty,
} from './beatmap/difficultySet';
import { calculateEditorBeatmapStars } from './beatmap/starRating';
import {
  applySharedMetadataPatch,
  buildBeatmapFromSongSetup,
  buildColoursFromDraft,
  buildGeneralFromDraft,
  buildMetadataFromDraft,
  nextDifficultyId,
  sanitizeOsuSingleLine,
  validateSongSetupDraft,
  type CreateDifficultyMode,
  type SongSetupDraft,
  type SongSetupErrorField,
} from './beatmap/songSetup';
import type { EditorBeatmap } from './beatmap/editorBeatmap';
import { CloudApiError, type CloudApi, type CloudSaveList } from './cloud/cloudApi';
import { buildCloudBundle, downloadCloudSave, uploadCloudBundle, writeRestoredFile, type RestoredFile } from './cloud/cloudBundle';
import { osuExportFilename } from './export/osuWriter';
import { collectReferencedSampleIndices, reconcileUnlinkedEmbeddedSampleFiles } from './hitsound/sampleGroups';
import type { EditorSelection } from './core/selection';
import type { EditorHistory } from './history/history';
import { collectReferencedEntryKeys } from './hitsound/libraryBinding';
import { stopPreviewSlideLoop } from './hitsound/slideLoop';
import { baseName, samplePathKey } from './import/fileNames';
import type { OsuParseResult } from './import/osuParser';
import type { EditorDerivedState } from './playfield/derivedState';
import { discardToSnapshot, isCloudSynced, writeLocalCache } from './persistence/localCache';
import { parseLiveStoredDifficulty } from './live/liveDifficulty';
import type { LiveHostRejoinContext } from './live/liveSession';
import type { LiveMapSnapshot } from './live/protocol';
import type { LiveViewerAssetsSnapshot } from './live/liveViewerAssets';
import { createMemoryBackend, EditorProjectStore, ProjectAssetStore, type StoredProject, type StoredProjectAssets } from './persistence/localStore';
import { switchDifficulty } from './persistence/difficultySwitch';
import { resolveStoredBackground } from './persistence/beatmapFiles';
import { PROJECT_FILE_VERSION, projectNameOf } from './persistence/projectFile';
import { buildSampleMap } from './persistence/sampleMap';
import { visibleMsToZoom, type TimelineViewport } from './timeline/viewport';
import { EMPTY_SAVE_STATUS, type SaveStatus } from './persistence/saveStatus';
import { copyMidiTrack, deleteMidiTrack, deleteMidiTracksByPrefix, loadMidiTrackForBackup, saveMidiTrack, midiTrackKey, migrateMidiTrackKey, snapshotProjectMidi } from './midi/midiStore';

const FILE_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

async function computeStableLiveProjectId(beatmap: EditorBeatmap, audioFilename: string) {
  const { beatmapSetId, artist, title, creator } = beatmap.data.metadata;
  const fields = [artist, title, creator, audioFilename].map(value => value.trim());
  const seed = beatmapSetId > 0 ? 'set:' + beatmapSetId : fields.some(Boolean) ? 'meta:' + JSON.stringify(fields) : null;
  if (!seed) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed));
  return 'live_p_' + Array.from(new Uint8Array(digest, 0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
}

export interface LocalProjectSummary {
  id: string;
  name: string;
  updatedAt: number;
  status: 'cloud' | 'saved' | 'unsaved';
}

type FallbackAssetSave = void | (() => void) | { commit?: () => void; revision?: number };

export interface ProjectOpsDeps {
  onSaveStatus?: (patch: Partial<SaveStatus>) => void;
  onResetPreview?: () => void;
  beatmap: EditorBeatmap;
  derived: EditorDerivedState;
  player: TrackPlayer;
  history: EditorHistory;
  selection: EditorSelection;
  viewport: TimelineViewport;
  projectStore: EditorProjectStore;
  assetStore: ProjectAssetStore;
  /** 链接导入落盘期间禁止旧异步读取覆盖新谱面。 */
  isImporting?: () => boolean;
  /** 当前展示的是否为直播观众远端谱面（不把远端多难度列表写入无本地资产的 IndexedDB 记录）。 */
  isLiveViewerMap?: () => boolean;
  isLiveHost?: () => boolean;
  getLiveMapId?: () => string | null;
  waitForViewerAssets?: () => Promise<void>;
  waitForHostAssets?: () => Promise<void>;
  getLiveViewerAssets?: () => LiveViewerAssetsSnapshot;
  /** 显式保存时把内存兜底资产（如直播观众已同步的音频/背景/内嵌音效）写入 assetStore。 */
  persistFallbackAssets?: (projectId: string) => Promise<FallbackAssetSave>;
  /** 本地/云端/收件谱面装入后通知 EditorView 退出直播远端谱面标记。 */
  onLocalProjectLoaded?: () => void;
  cloudApi: CloudApi;
  /** 当前登录用户（每次保存时现查；null = 未登录，只存本机）。 */
  getUser: () => User | null;
  projectIdRef: MutableRefObject<string | null>;
  createdAtRef: MutableRefObject<number | null>;
  sampleMapRef: MutableRefObject<Record<string, string>>;
  embeddedNamesRef: MutableRefObject<string[]>;
  /** 谱面附带文件清单（2026-10-09；与 useImportExport 共用）。 */
  extraFilesRef: MutableRefObject<string[]>;
  /** 谱面集难度清单（null = 单难度；保存读 ref，菜单读 state）。 */
  difficultySetRef: MutableRefObject<DifficultySet | null>;
  setDifficultySet: (v: DifficultySet | null) => void;
  setDirty: (v: boolean) => void;
  setDivisor: (v: number) => void;
  setDistanceSpacing?: (v: number) => void;
  setZoom: (v: number) => void;
  setTime: (v: number) => void;
  setTrackName: (v: string | null) => void;
  /** 当前音频文件名（record.audioRef 读取；每次渲染最新值，与原闭包语义一致）。 */
  trackName: string | null;
  setLastSavedAt: (v: number) => void;
  setCurrentProjectId: (v: string | null) => void;
  setNotice: (v: string) => void;
  /** 云端进行中的提示（「上传 3/12」等；null = 空闲）。 */
  setCloudBusy: (v: string | null) => void;
  /** 本机恢复提交期间复用既有输入屏障，不冻结正常云端保存期间的编辑。 */
  setProjectBusy?: (busy: boolean) => void;
  setCloudSaves: (v: CloudSaveList | null) => void;
  setCloudError: (v: string | null) => void;
  /** 释放旧ObjectURL，并立即安装持久化的完整清单，不能用加载进度代替清单。 */
  clearEmbeddedSamples: (names?: readonly string[]) => void;
  addEmbeddedSample: (filename: string, blob: Blob) => void;
  setBackgroundBlob: (blob: Blob | null) => void;
  /** 清空红 / 绿线区域标记（2026-10-09；标记按「类型 + 时间」认，换难度后同一时刻的线不能沿用）。 */
  clearTimingMarks: () => void;
  /** 将当前未落盘的 MIDI 轨改动立即刷盘。 */
  flushMidiTrack?: () => Promise<boolean>;
  /** 当前 MIDI 轨是否有未落盘的修改。 */
  isMidiDirty?: () => boolean;
  /** 桌面客户端本地保存：将当前谱面完整文件写入客户端 Songs/<谱面文件夹>/。 */
  saveLocalFolder?: (opts: {
    record: StoredProject;
    assets: ProjectAssetStore;
    isCurrent: () => boolean;
    boundFolderPath: string | null;
    target: LocalSaveTarget;
    sourceFolderPath: string | null;
    sourceGeneration?: number;
    isLiveCopy?: boolean;
  }) => Promise<LocalFolderSave>;

  chooseLocalSaveTarget?: (ctx: {
    sourceFolderPath: string;
    mapName: string;
  }) => Promise<{ target: LocalSaveTarget; dontRemindThisMap: boolean } | null>;

  /** 桌面客户端快捷打开已保存的本地文件夹。 */
  onOpenLocalFolder?: (folderPath: string) => void;
}

// An IndexedDB path alone cannot restore the native process's source-folder approval.
const sessionSourceApprovals = new Map<string, { folder: string; generation: number }>();

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface LocalFolderSave {
  folderName: string;
  folderPath: string;
  writtenFiles: number;
  skippedCount: number;
  sourceReceipt?: { ids: string[]; osuNames: string[]; writtenOsuNames: string[] };
}

export type LocalSaveTarget = 'client' | 'source';

export async function loadLocalSiblings(assets: ProjectAssetStore, pid: string, set: DifficultySet) {
  const siblings: { id: string; mode: number; filename: string; stored: StoredDifficulty }[] = [];
  const missing: string[] = [];
  for (const entry of set.entries) {
    if (entry.id === set.currentId) continue;
    const stored = await assets.loadDifficulty(pid, entry.id).catch(() => null);
    if (!stored) missing.push(entry.version.trim() || entry.filename || entry.id);
    else siblings.push({ id: entry.id, mode: entry.mode, filename: entry.filename, stored });
  }
  if (missing.length) throw new Error('无法读取以下难度，已取消保存：' + missing.join('、'));
  return siblings;
}

export async function canKeepLocal(cache: Promise<unknown>, flush: Promise<boolean>, hasContent: boolean) {
  const [record, midiFlushed] = await Promise.all([cache.catch(() => null), flush.catch(() => false)]);
  return Boolean((record || !hasContent) && midiFlushed);
}

export function useProjectOps(deps: ProjectOpsDeps) {
  const {
    beatmap,
    derived,
    player,
    history,
    selection,
    viewport,
    projectStore,
    assetStore,
    isImporting,
    cloudApi,
    getUser,
    projectIdRef,
    createdAtRef,
    sampleMapRef,
    embeddedNamesRef,
    extraFilesRef,
    difficultySetRef,
    setDifficultySet,
    setDirty,
    setDivisor,
    setDistanceSpacing,
    setZoom,
    setTime,
    setTrackName,
    trackName,
    setLastSavedAt,
    setCurrentProjectId,
    setNotice,
    setCloudBusy,
    setCloudSaves,
    setCloudError,
    clearEmbeddedSamples,
    addEmbeddedSample,
    setBackgroundBlob,
    clearTimingMarks,
  } = deps;

  /**
   * 当前内容 → 本机记录。还没缓存过、谱面又是空的 → null。已缓存过的删到空白也照常出记录（2026-10-09 修：
   * 原先一律跳过，本机停在删光前的状态），由 writeLocalCache 决定写入还是整份删掉。
   */
  const lastRecordTime = useRef(0);
  const modelGeneration = useRef(0);
  // 同一工程 ID 也能重开不同版本。切换同谱面集的难度时则继续共用正在读取的音轨。
  const projectLoadSeq = useRef(0);
  const pendingScratchIdRef = useRef<{ id: string; generation: number; flushedRevision: number } | null>(null);
  const aliveRef = useRef(true);
  const openingRef = useRef<AbortController | null>(null);
  const deletingIdsRef = useRef<Set<string>>(new Set());
  const clearingOthersRef = useRef(false);
  const trackNameRef = useRef(trackName);
  const localFolderPathRef = useRef<string | null>(null);
  const legacyFolderNameRef = useRef<string | null>(null);
  const localSourceFolderRef = useRef<string | null>(null);
  const sourceGenerationRef = useRef<number | undefined>(undefined);
  const audioReplacedRef = useRef(false);
  const rememberedSaveTargetRef = useRef<LocalSaveTarget | null>(null);
  const neverSavedRef = useRef(false);
  const writeQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; openingRef.current?.abort(); };
  }, []);
  useEffect(() => { trackNameRef.current = trackName; }, [trackName]);
  const updateTrackName = (next: string | null) => {
    trackNameRef.current = next;
    setTrackName(next);
  };
  const enqueueLocalWrite = <T,>(work: () => Promise<T>): Promise<T> => {
    const next = writeQueueRef.current.then(work, work);
    writeQueueRef.current = next.then(() => undefined, () => undefined);
    return next;
  };
  const statusCallback = useRef(deps.onSaveStatus);
  useEffect(() => { statusCallback.current = deps.onSaveStatus; }, [deps.onSaveStatus]);
  const liveCloudCopyRef = useRef(false);
  // 副本来源跨越离房、分配普通 p_ ID 和重启；与当前房主写权限分开保存。
  const isLiveCopyRef = useRef(false);
  // 删除最后一版后只记住原文件键，null 修订号不能作为已上传凭据。
  const lastCloudSyncedRef = useRef<{ projectId: string; revision: number | null; userId: number } | null>(null);
  const liveOwner = useRef<{ id: string; userId: number } | null>(null);
  const viewerCopyId = useRef<string | null>(null);
  const promoting = useRef(false);

  const releaseLiveProject = () => {
    modelGeneration.current++;
    pendingScratchIdRef.current = null;
    liveCloudCopyRef.current = false;
    liveOwner.current = null;
    viewerCopyId.current = null;
  };

  const resetForLiveProject = (opts?: { keepLiveCloudCopy?: boolean }) => {
    isLiveCopyRef.current = true;
    lastCloudSyncedRef.current = null;
    if (!opts?.keepLiveCloudCopy) releaseLiveProject();
    else {
      modelGeneration.current++;
      pendingScratchIdRef.current = null;
      viewerCopyId.current = null;
    }
    projectIdRef.current = null;
    createdAtRef.current = null;
    neverSavedRef.current = false;
    localSourceFolderRef.current = null;
    sourceGenerationRef.current = undefined;
    localFolderPathRef.current = null;
    legacyFolderNameRef.current = null;
    rememberedSaveTargetRef.current = null;
    audioReplacedRef.current = false;
    setCurrentProjectId(null);
    setLastSavedAt(0);
    statusCallback.current?.(EMPTY_SAVE_STATUS);
  };

  const saveContext = () => {
    const generation = modelGeneration.current, mapId = deps.getLiveMapId?.();
    const difficultyId = difficultySetRef.current?.currentId;
    const viewer = !!deps.isLiveViewerMap?.();
    const context = {
      generation, viewer, projectId: projectIdRef.current,
      current: () => aliveRef.current && generation === modelGeneration.current &&
        mapId === deps.getLiveMapId?.() && difficultyId === difficultySetRef.current?.currentId &&
        viewer === !!deps.isLiveViewerMap?.() && context.projectId === projectIdRef.current,
    };
    return context;
  };

  const isLocalBound = () => !!(localSourceFolderRef.current || localFolderPathRef.current || legacyFolderNameRef.current);
  const ownsCopy = () => liveCloudCopyRef.current && liveOwner.current?.id === projectIdRef.current &&
    liveOwner.current?.userId === getUser()?.id && !isLocalBound();
  const blocked = () => promoting.current || ((deps.isLiveHost?.() || liveCloudCopyRef.current) && !ownsCopy());

  const prepareLiveCopy = async (viewer: boolean, id: string, valid: () => boolean, preservedCreatedAt?: number) => {
    const source = projectIdRef.current;
    const files: StoredProjectAssets = !viewer && source ? await assetStore.snapshotAllFor(source) : {
      audio: null, background: null, backgroundFiles: [], embeddedSamples: [], difficulties: [], extraFiles: [],
    };
    if (!valid()) throw new Error('谱面已切换');
    const memory = deps.getLiveViewerAssets?.();
    if (memory) {
      files.audio ??= memory.audio;
      files.background ??= memory.background;
      if (viewer && files.background) files.backgroundFiles.push(files.background);
      const samples = new Map(files.embeddedSamples.map(f => [samplePathKey(f.filename), f]));
      for (const [key, f] of samples) if (memory.isRemovedEmbeddedSample?.(f.filename)) samples.delete(key);
      for (const f of memory.listEmbeddedSamples?.() ?? []) samples.set(samplePathKey(f.filename), f);
      files.embeddedSamples = [...samples.values()];
    }
    const set = !viewer && difficultySetRef.current;
    const now = Math.max(Date.now(), lastRecordTime.current + 1);
    const audio = files.audio?.filename || beatmap.data.general.audioFilename || (!viewer && trackNameRef.current);
    const record: StoredProject = {
      id, version: PROJECT_FILE_VERSION, name: projectNameOf(beatmap.data.metadata),
      ...(viewer || isLiveCopyRef.current || id.startsWith('live_p_') ? { isLiveCopy: true } : {}),
      ...(viewer && viewerCopyId.current === id && localFolderPathRef.current
        ? { localFolderPath: localFolderPathRef.current } : {}),
      beatmap: structuredClone(beatmap.data), formatVersion: derived.formatVersion,
      sampleMap: buildSampleMap(collectReferencedEntryKeys(beatmap.data), sampleMapRef.current),
      audioRef: audio ? { filename: audio } : null,
      embeddedSamples: files.embeddedSamples.map(f => f.filename),
      extraFiles: viewer ? [] : [...extraFilesRef.current],
      difficultySet: set ? structuredClone(refreshCurrentEntry(set, beatmap.data)) : null,
      createdAt: preservedCreatedAt ?? (viewer && viewerCopyId.current === id ? createdAtRef.current : null) ?? now,
      updatedAt: now, unsavedChanges: false,
    };
    const backend = createMemoryBackend();
    await new EditorProjectStore(backend).replaceWithAssets(record, files);
    const assets = new ProjectAssetStore(backend);
    return { record, files, assets };
  };

  const buildRecord = (now: number, explicitSave = false): StoredProject | null => {
    const hadProjectId = projectIdRef.current !== null;
    if (!projectIdRef.current && beatmap.objects.length === 0 && beatmap.data.timingPoints.length === 0) return null;
    if (!projectIdRef.current) {
      const pending = pendingScratchIdRef.current;
      projectIdRef.current = pending?.generation === modelGeneration.current
        ? pending.id : `p_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      if (!explicitSave) neverSavedRef.current = true;
    }
    if (createdAtRef.current === null) createdAtRef.current = now;
    sampleMapRef.current = buildSampleMap(collectReferencedEntryKeys(beatmap.data), sampleMapRef.current);
    const set = difficultySetRef.current;
    const difficultySet = set ? refreshCurrentEntry(set, beatmap.data) : null;
    if (difficultySet !== set) setDifficultySet(difficultySet);
    const persistDifficultySet = (hadProjectId || pendingScratchIdRef.current?.id === projectIdRef.current) && !deps.isLiveViewerMap?.() ? structuredClone(difficultySet) : null;
    lastRecordTime.current = Math.max(now, lastRecordTime.current + 1);
    const currentAudioName = trackNameRef.current;
    return {
      id: projectIdRef.current,
      version: PROJECT_FILE_VERSION,
      name: projectNameOf(beatmap.data.metadata),
      beatmap: structuredClone(beatmap.data),
      formatVersion: derived.formatVersion,
      sampleMap: { ...sampleMapRef.current },
      audioRef: currentAudioName ? { filename: currentAudioName } : null,
      embeddedSamples: [...embeddedNamesRef.current],
      extraFiles: [...extraFilesRef.current],
      difficultySet: persistDifficultySet,
      createdAt: createdAtRef.current,
      updatedAt: lastRecordTime.current,
      unsavedChanges: history.dirty,
      ...(!explicitSave && neverSavedRef.current ? { neverSaved: true } : {}),
      ...(isLiveCopyRef.current ? { isLiveCopy: true } : {}),
      ...(localFolderPathRef.current ? { localFolderPath: localFolderPathRef.current } :
        legacyFolderNameRef.current ? { localFolderName: legacyFolderNameRef.current } : {}),
      ...(localSourceFolderRef.current ? { localSourceFolder: localSourceFolderRef.current } : {}),
    };
  };

  /** 自动缓存：只写本机记录（不清 dirty）。删到完全空白且从没保存过 → 本机这份整份删掉，下次有内容时另起一份。 */
  const cacheWithRevision = async (context = saveContext(), explicitSave = false) => {
    if (blocked() || !context.current()) return null;
    const revision = history.revision, generation = modelGeneration.current;
    const hadProjectId = projectIdRef.current !== null;
    // buildRecord 会分配工程 ID。必须先把仍绑定 scratch 的 MIDI 刷入原键。
    if (!hadProjectId && deps.flushMidiTrack && pendingScratchIdRef.current?.flushedRevision !== revision) {
      const flushed = await deps.flushMidiTrack().catch(() => false);
      if (!context.current() || blocked() || revision !== history.revision) return null;
      if (!flushed) {
        toast.error('MIDI 轨道未能保存，请检查本机存储后重试');
        return null;
      }
    }
    let scratchPending = !hadProjectId;
    const record = buildRecord(Date.now(), explicitSave);
    if (!record) return null;
    context.projectId = record.id;
    const valid = () => context.current() && !blocked();
    const current = () => valid() && revision === history.revision;
    try {
      if (!hadProjectId) {
        if (!valid()) return null;
        const diffId = difficultySetRef.current?.currentId ?? 'main';
        const fromKey = midiTrackKey('scratch', diffId);
        const toKey = midiTrackKey(record.id, diffId);
        if (fromKey && toKey) {
          await migrateMidiTrackKey(fromKey, toKey);
        }
        scratchPending = false;
      }
      if (!valid()) return null;
      const writeResult = await enqueueLocalWrite(async () => valid() ? writeLocalCache(projectStore, assetStore, record) : null);
      if (!valid()) return null;
      if (writeResult === 'dropped') {
        if (projectIdRef.current === record.id) {
          pendingScratchIdRef.current = null;
          projectIdRef.current = null;
          createdAtRef.current = null;
          setCurrentProjectId(null);
        }
        return null;
      }
      if (projectIdRef.current === record.id) setCurrentProjectId(record.id);
      if (current()) statusCallback.current?.({ local: { projectId: record.id, revision, at: record.updatedAt } });
    } catch (err) {
      if (current()) statusCallback.current?.({ local: { projectId: record.id, revision, at: record.updatedAt, error: errMsg(err) } });
      if (scratchPending && projectIdRef.current === record.id && generation === modelGeneration.current) {
        projectIdRef.current = null;
        createdAtRef.current = null;
      }
      if (aliveRef.current) toast.error(`本机缓存失败：${errMsg(err)}`);
      return null;
    }
    return { record, revision };
  };

  // 上传完成前历史仍为 dirty。同一工程、同一修订的自动缓存复用上传前的本机写入，
  // 保持 updatedAt 与待确认快照一致。新编辑仍立即排队落盘。
  const pendingCloudCache = useRef<{ current: () => boolean; write: ReturnType<typeof cacheWithRevision> } | null>(null);
  const cacheNow = async () => {
    const pending = pendingCloudCache.current;
    const saved = await (pending?.current() ? pending.write : cacheWithRevision());
    return saved?.record ?? null;
  };

  /** 保存点：缓存 + 快照（导入后的基线 / 显式保存）。 */
  const snapshotWithRevision = async (context = saveContext(), explicitSave = false) => {
    const generation = modelGeneration.current;
    const saved = await cacheWithRevision(context, explicitSave);
    if (!saved || !context.current()) return null;
    const { record, revision } = saved;
    try {
      const midiSnap = explicitSave ? await snapshotProjectMidi(record.id) : null;
      const snapAssets = await assetStore.snapshotAllFor(record.id);
      if (midiSnap) Object.assign(snapAssets, midiSnap);
      if (!context.current()) return null;
      await enqueueLocalWrite(async () => {
        if (context.current() && !blocked()) await projectStore.saveSnapshotWithAssets(record, snapAssets);
      });
      if (!context.current() || blocked()) return null;
    } catch (err) {
      if (projectIdRef.current === record.id && generation === modelGeneration.current && revision === history.revision) {
        statusCallback.current?.({ local: { projectId: record.id, revision, at: record.updatedAt, error: `保存点写入失败：${errMsg(err)}` } });
      }
      toast.error(`保存点写入失败：${errMsg(err)}`);
      return null;
    }
    return saved;
  };

  const snapshotNow = async () => (await snapshotWithRevision())?.record ?? null;

  const snapshotForSave = async (
    context: ReturnType<typeof saveContext>,
    { deferSnapshot = false, folder = false }: { deferSnapshot?: boolean; folder?: boolean } = {},
  ) => {
    const { generation, viewer } = context;
    const valid = () => context.current() && !isImporting?.() && !blocked();
    if (!valid()) return null;
    if (viewer) {
      try {
        await deps.waitForViewerAssets?.();
        if (!valid()) return null;
        if (deps.getLiveViewerAssets) {
          const revision = history.revision;
          const copy = await prepareLiveCopy(true, viewerCopyId.current ?? 'p_' + crypto.randomUUID(), valid);
          if (!valid() || revision !== history.revision) return null;
          const publish = async () => {
            if (!valid() || revision !== history.revision) return false;
            const { record, files } = copy;
            await projectStore.replaceWithAssets(record, files);
            if (!valid()) return false;
            projectIdRef.current = context.projectId = viewerCopyId.current = record.id;
            createdAtRef.current = record.createdAt;
            lastRecordTime.current = record.updatedAt;
            setCurrentProjectId(record.id);
            statusCallback.current?.({ local: { projectId: record.id, revision, at: record.updatedAt } });
            return true;
          };
          return { ...copy, revision, publish };
        }
      } catch (err) {
        toast.error(errMsg(err));
        return null;
      }
    }
    const beforeFlush = history.revision;
    if (await deps.flushMidiTrack?.().catch(() => false) === false) {
      toast.error('MIDI 轨道未能保存，请检查本机存储后重试');
      return null;
    }
    const snapshotAfterFlush = async () => {
      if (deps.flushMidiTrack && history.revision !== beforeFlush) {
        const revision = history.revision;
        if (!await deps.flushMidiTrack().catch(() => false) || revision !== history.revision) {
          toast.error('MIDI 轨道仍有未保存的修改，请重试');
          return null;
        }
      }
      if (deferSnapshot && (folder || !context.viewer)) {
        if (!valid()) return null;
        const revision = history.revision;
        const write = cacheWithRevision(context);
        if (!folder) pendingCloudCache.current = { current: () => valid() && history.revision === revision, write };
        const saved = await write;
        if (!saved || !valid()) return null;
        let snapAssets: StoredProjectAssets;
        try {
          const midiSnap = await snapshotProjectMidi(saved.record.id);
          snapAssets = await assetStore.snapshotAllFor(saved.record.id);
          Object.assign(snapAssets, midiSnap);
        } catch (err) {
          toast.error(`保存点准备失败：${errMsg(err)}`);
          return null;
        }
        if (!valid()) return null;
        const publish = async () => {
          if (!folder && !valid()) return false;
          try {
            return await enqueueLocalWrite(async () => {
              const { record } = saved;
              if (folder) {
                // A receipt may arrive after opening another project. Bind only the
                // original record, never resurrect a deletion or replace a newer baseline.
                const latest = await projectStore.load(record.id);
                if (!latest || latest.createdAt !== record.createdAt || latest.updatedAt < record.updatedAt ||
                    (await projectStore.snapshotTime(record.id) ?? 0) > record.updatedAt) return false;
              } else if (!valid()) return false;
              const cleanRecord = { ...record };
              delete cleanRecord.neverSaved;
              await projectStore.saveSnapshotWithAssets(cleanRecord, snapAssets);
              if (folder) {
                const currentRecord = await projectStore.load(record.id);
                if (currentRecord?.neverSaved && currentRecord.createdAt === record.createdAt) {
                  const cleanCurrent = { ...currentRecord };
                  delete cleanCurrent.neverSaved;
                  await projectStore.save(cleanCurrent, { updateLastOpened: valid() });
                }
              }
              return valid();
            });
          } catch (err) {
            toast.error(`保存点写入失败：${errMsg(err)}`);
            return false;
          }
        };
        return { ...saved, assets: assetStore, publish };
      }
      const saved = valid() ? await snapshotWithRevision(context, true) : null;
      return saved && valid() ? { ...saved, assets: assetStore, publish: async () => valid() } : null;
    };
    if (!valid()) return null;
    if (!deps.persistFallbackAssets) return snapshotAfterFlush();

    const targetId = projectIdRef.current ?? `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    // Whichever cacheNow builds the first record also owns scratch MIDI migration.
    if (!projectIdRef.current) pendingScratchIdRef.current = { id: targetId, generation, flushedRevision: beforeFlush };
    try {
      let persisted: FallbackAssetSave;
      try {
        persisted = await deps.persistFallbackAssets(targetId);
      } catch (err) {
        toast.error(`写入本机资源失败：${errMsg(err)}`);
        return null;
      }
      if (!context.projectId && projectIdRef.current === targetId && pendingScratchIdRef.current?.id === targetId) {
        context.projectId = targetId;
      }
      if (!valid() ||
          (projectIdRef.current ?? pendingScratchIdRef.current?.id) !== targetId) return null;
      const saved = await snapshotAfterFlush();
      if (saved?.record.id !== targetId || !valid()) return null;
      const { commit, revision } = typeof persisted === 'function' ? { commit: persisted } : persisted ?? {};
      const next = revision !== undefined && saved.revision > revision ? { ...saved, revision } : saved;
      if (deferSnapshot) {
        return {
          ...next,
          publish: async () => {
            if (!await next.publish()) return false;
            commit?.();
            return true;
          },
        };
      }
      commit?.();
      // The snapshot may include edits newer than the last verified asset batch.
      return next;
    } finally {
      if (pendingScratchIdRef.current?.generation === generation) pendingScratchIdRef.current = null;
    }
  };

  const uploadingRef = useRef(false);
  const switchingRef = useRef(false);
  const cloudFiles = useRef<CloudSaveList | null>(null);
  const cloudListContext = useRef({ userId: getUser()?.id ?? null, generation: 0 });
  const listedUserId = getUser()?.id ?? null;
  useEffect(() => {
    if (cloudListContext.current.userId !== listedUserId) {
      cloudListContext.current = { userId: listedUserId, generation: 0 };
      cloudFiles.current = null;
    }
  }, [listedUserId]);

  const refreshCloudSaves = async (append = false) => {
    const projectId = projectIdRef.current;
    const userId = getUser()?.id ?? null;
    if (cloudListContext.current.userId !== userId) {
      cloudListContext.current = { userId, generation: 0 };
      cloudFiles.current = null;
    }
    const previous = append ? cloudFiles.current : null;
    if (append && !previous?.nextCursor) return;
    const context = cloudListContext.current;
    const generation = ++context.generation;
    const current = () => context === cloudListContext.current && generation === context.generation && (getUser()?.id ?? null) === userId && projectIdRef.current === projectId;
    if (userId === null) {
      cloudFiles.current = null;
      setCloudSaves(null);
      setCloudError(null);
      return;
    }
    try {
      const page = await cloudApi.listSaves({ files: true, ...(projectId ? { currentFileKey: projectId } : {}), ...(previous?.nextCursor ? { cursor: previous.nextCursor } : {}) });
      if (!current()) return;
      if (previous?.nextCursor && page.nextCursor === previous.nextCursor) throw new Error('文件分页未前进，请刷新后重试');
      const saves = previous ? { ...page, saves: [...new Map([...previous.saves, ...page.saves].map(save => [save.fileKey, save])).values()] } : page;
      cloudFiles.current = saves;
      setCloudSaves(saves);
      setCloudError(null);
    } catch (err) {
      if (current()) setCloudError(errMsg(err));
    }
  };

  /**
   * 本地保存（Ctrl+S / 文件 → 保存到本地 / 离开弹窗）：保存点 + markSaved；
   * 桌面客户端同步写入本地 Songs/<谱面文件夹>/，不自动上传云端。
   */
  const guardedApi = (valid: () => boolean): CloudApi => {
    const check = () => { if (!valid()) throw new Error('谱面或登录身份已变化，请重新保存'); };
    return { ...cloudApi,
      missingBlobs: (shas) => { check(); return cloudApi.missingBlobs(shas); },
      putBlob: (sha, blob) => { check(); return cloudApi.putBlob(sha, blob); },
      createSave: (body) => { check(); return cloudApi.createSave(body); },
    };
  };

  const promoteLocalMapToLiveCloudCopy = async (): Promise<
    { ok: true; projectId: string; fileKey: string } | { ok: false; reason: string }
  > => {
    const userId = getUser()?.id;
    if (userId == null) return { ok: false, reason: '请先登录 osu! 账号后再开启直播（本地谱面需先上传云端副本）' };
    const context = saveContext();
    if (ownsCopy() && context.projectId) return { ok: true, projectId: context.projectId, fileKey: context.projectId };
    if (promoting.current || uploadingRef.current || switchingRef.current || isImporting?.() || context.viewer) {
      return { ok: false, reason: '当前谱面正在切换或保存，请稍后重试' };
    }
    const revision = history.revision;
    const valid = () => context.current() && !isImporting?.() && history.revision === revision && getUser()?.id === userId;
    const check = () => { if (!valid()) throw new Error('谱面或登录身份已变化，请重试'); };
    promoting.current = true;
    try {
      const currentId = context.projectId;
      const synced = lastCloudSyncedRef.current;
      const candidate = !isLocalBound() && currentId && FILE_KEY_RE.test(currentId) ? currentId : null;
      if (candidate && synced?.projectId === candidate && synced.revision === revision && synced.userId === userId && !history.dirty) {
        isLiveCopyRef.current = true;
        liveOwner.current = { id: candidate, userId };
        liveCloudCopyRef.current = true;
        return { ok: true, projectId: candidate, fileKey: candidate };
      }
      // 本机同步时间不含账号和修订号，跨会话仍要让服务端比对 manifest。
      const storedCurrent = candidate ? await projectStore.load(candidate) : null;
      check();
      const alreadyCloudBacked = candidate && (candidate.startsWith('live_p_') ||
        synced?.projectId === candidate || storedCurrent?.cloudSyncedAt !== undefined);
      await deps.waitForHostAssets?.();
      check();
      const stableId = alreadyCloudBacked ? null : await computeStableLiveProjectId(
        beatmap, beatmap.data.general.audioFilename || trackNameRef.current || '',
      );
      check();
      let id = alreadyCloudBacked ? candidate : stableId ?? 'live_p_' + crypto.randomUUID();
      let existingLive = alreadyCloudBacked ? null : await projectStore.load(id);
      check();
      const hasLocalChanges = (target: StoredProject) => target.unsavedChanges ||
        target.cloudSyncedAt === undefined || target.updatedAt > target.cloudSyncedAt;
      if (existingLive && hasLocalChanges(existingLive)) {
        id = 'live_p_' + crypto.randomUUID();
        existingLive = null;
      }
      // createdAt 参与清单哈希，确定性副本在缓存清理后也要沿用同一默认值。
      const preservedCreatedAt = alreadyCloudBacked ? createdAtRef.current ?? storedCurrent?.createdAt
        : id === stableId ? existingLive?.createdAt ?? 1 : undefined;
      const { record, files, assets } = await prepareLiveCopy(false, id, valid, preservedCreatedAt);
      check();
      const bg = record.beatmap.events.background;
      if (bg && !await resolveStoredBackground(assets, id, bg)) throw new Error('缺少工程背景：' + bg);
      check();
      for (const name of embeddedNamesRef.current) {
        if (!record.embeddedSamples?.some(f => samplePathKey(f) === samplePathKey(name))) throw new Error('缺少内嵌音效：' + name);
      }
      if (await deps.flushMidiTrack?.() === false) throw new Error('MIDI 轨道未能保存');
      check();
      const bundle = await buildCloudBundle(record, assets, alreadyCloudBacked ? id : (currentId ?? 'scratch'));
      check();
      const uploaded = await uploadCloudBundle(guardedApi(valid), bundle, { fileKey: id, name: record.name });
      check();
      if (!alreadyCloudBacked) {
        const latestTarget = await projectStore.load(id);
        check();
        if (latestTarget && (hasLocalChanges(latestTarget) || (existingLive && latestTarget.updatedAt !== existingLive.updatedAt))) {
          throw new Error('直播副本正在被其他窗口修改，请重试');
        }
      }
      // 新副本的 MIDI 独立存储，全部同步成功后再标记工程和快照。
      const midiSnap = await snapshotProjectMidi(alreadyCloudBacked ? id : (currentId ?? 'scratch'));
      check();
      await projectStore.replaceWithAssets(alreadyCloudBacked ? { ...record, cloudSyncedAt: record.updatedAt } : record, { ...files, ...midiSnap });
      check();
      if (!alreadyCloudBacked) {
        for (const diff of record.difficultySet?.entries.map(e => e.id) ?? ['main']) {
          const from = midiTrackKey(currentId ?? 'scratch', diff), to = midiTrackKey(id, diff);
          if (!from || !to || from === to) continue;
          const track = await loadMidiTrackForBackup(from);
          check();
          if (track) {
            if (!await copyMidiTrack(from, to)) throw new Error('MIDI 轨道同步失败');
          } else await deleteMidiTrack(to);
          check();
        }
        await projectStore.markCloudSynced(id, record.updatedAt);
        check();
        resetForLiveProject();
        projectIdRef.current = id;
        setCurrentProjectId(id);
        history.clear();
      }
      createdAtRef.current = record.createdAt;
      lastRecordTime.current = record.updatedAt;
      isLiveCopyRef.current = true;
      liveOwner.current = { id, userId };
      liveCloudCopyRef.current = true;
      history.markSaved();
      lastCloudSyncedRef.current = { projectId: id, revision: history.revision, userId };
      setDirty(history.dirty);
      setLastSavedAt(record.updatedAt);
      const stamp = { projectId: id, revision: history.revision, at: record.updatedAt };
      statusCallback.current?.({ local: stamp, cloud: { ...stamp, userId } });
      if (!uploaded.unchanged) void refreshCloudSaves();
      return { ok: true, projectId: id, fileKey: id };
    } catch (err) {
      return { ok: false, reason: errMsg(err) };
    } finally {
      promoting.current = false;
    }
  };

  const saveNow = async (): Promise<boolean> => {
    if (liveCloudCopyRef.current) return saveCloudNow();
    if (switchingRef.current) { toast.info('当前正在切换或新建难度，请稍等'); return false; }
    if (clearingOthersRef.current) { toast.info('正在清理缓存图谱，请稍候'); return false; }
    if (isImporting?.()) return false;
    if (blocked()) { toast.error('尚未建立当前账号的直播云端副本'); return false; }
    const context = saveContext();
    if (uploadingRef.current) { toast.info('上一次保存还未完成，请稍等'); return false; }
    if (beatmap.objects.length === 0 && beatmap.data.timingPoints.length === 0) {
      toast.warning('还没有谱面可保存（先导入 .osz / .osu）'); return false;
    }
    uploadingRef.current = true; // Include the source target prompt, even when cancelled.
    try {
      let saveTarget: LocalSaveTarget = 'client';
      const sourcePath = context.viewer || isLiveCopyRef.current ? null : localSourceFolderRef.current;
      const sourceGeneration = sourceGenerationRef.current;
      let pendingRememberTarget: LocalSaveTarget | null = null;
      if (!sourcePath || sourceGeneration === undefined) {
        if (rememberedSaveTargetRef.current === 'source') rememberedSaveTargetRef.current = null;
      } else if (deps.saveLocalFolder) {
        if (rememberedSaveTargetRef.current) {
          saveTarget = rememberedSaveTargetRef.current;
        } else if (deps.chooseLocalSaveTarget) {
          const meta = beatmap.data.metadata;
          const mapName = `${meta.artist || 'Unknown'} - ${meta.title || 'Untitled'}`;
          const choice = await deps.chooseLocalSaveTarget({
            sourceFolderPath: sourcePath,
            mapName,
          });
          if (!choice || !context.current()) return false;
          saveTarget = choice.target;
          pendingRememberTarget = choice.dontRemindThisMap ? choice.target : null;
        }
      }
      const saved = await snapshotForSave(context, { deferSnapshot: !!deps.saveLocalFolder, folder: !!deps.saveLocalFolder });
      const sameModel = () => context.current() && !isImporting?.() && !blocked();
      if (!saved || !sameModel()) return false;
      const { record, revision } = saved;
      const current = () => sameModel() && history.revision === revision;

      if (deps.saveLocalFolder) {
        let savedFolder: LocalFolderSave;
        try {
          savedFolder = await deps.saveLocalFolder({
            record,
            assets: saved.assets,
            isCurrent: context.viewer ? current : sameModel,
            boundFolderPath: context.viewer ? record.localFolderPath ?? null : localFolderPathRef.current ?? legacyFolderNameRef.current,
            target: saveTarget,
            sourceFolderPath: sourcePath,
            ...(saveTarget === 'source' ? { sourceGeneration } : {}),
            isLiveCopy: context.viewer || record.isLiveCopy || record.id.startsWith('live_p_'),
          });
        } catch (err) {
          if (saveTarget === 'source' && rememberedSaveTargetRef.current === 'source' && sameModel()) {
            rememberedSaveTargetRef.current = null;
          }
          if (sameModel()) {
            if (!history.dirty) history.markUnsaved();
            setDirty(true);
          }
          toast.error(`保存到本地文件夹失败：${errMsg(err)}`);
          return false;
        }
        if (pendingRememberTarget && sameModel()) rememberedSaveTargetRef.current = pendingRememberTarget;
        const receipt = savedFolder.sourceReceipt;
        if (saveTarget === 'source' && receipt && record.difficultySet && record.localSourceFolder === sourcePath) {
          const bind = (set: DifficultySet) =>
            bindWrittenSourceNames(set, receipt.ids, receipt.osuNames, receipt.writtenOsuNames);
          const bound = bind(record.difficultySet);
          if (bound !== record.difficultySet) {
            record.difficultySet = bound;
            const active = difficultySetRef.current;
            if (active && sameModel() && localSourceFolderRef.current === sourcePath) setDifficultySet(bind(active));
            try {
              await enqueueLocalWrite(async () => {
                // Merge only names into a newer autosave, preserving edits made during native I/O.
                const latest = await projectStore.load(record.id);
                if (latest?.difficultySet && latest.localSourceFolder === sourcePath &&
                    latest.createdAt === record.createdAt && latest.updatedAt >= record.updatedAt) {
                  await projectStore.save({ ...latest, difficultySet: bind(latest.difficultySet) }, { updateLastOpened: sameModel() });
                }
              });
            } catch (err) {
              if (sameModel()) {
                if (!history.dirty) history.markUnsaved();
                setDirty(true);
              }
              toast.error('源路径已写入，但本机难度清单更新失败：' + errMsg(err));
              return false;
            }
          }
        }
        if (context.viewer && saveTarget === 'client' && current()) {
          // 观众的首次保存要等原生写入成功才发布整份副本。
          record.localFolderPath = savedFolder.folderPath;
          localFolderPathRef.current = savedFolder.folderPath;
        } else if (!context.viewer && saveTarget === 'client' && sameModel() && localFolderPathRef.current !== savedFolder.folderPath) {
          try {
            await enqueueLocalWrite(async () => {
              const latest = await projectStore.load(record.id);
              if (latest && latest.createdAt === record.createdAt && latest.updatedAt >= record.updatedAt) {
                await projectStore.save({ ...latest, localFolderPath: savedFolder.folderPath }, { updateLastOpened: sameModel() });
              }
            });
          } catch (err) {
            if (sameModel()) {
              if (!history.dirty) history.markUnsaved();
              setDirty(true);
            }
            toast.error('文件夹已写入，但工程目录绑定保存失败：' + errMsg(err));
            return false;
          }
          if (!sameModel()) return false;
          localFolderPathRef.current = savedFolder.folderPath;
          legacyFolderNameRef.current = null;
          record.localFolderPath = savedFolder.folderPath;
        }
        if (!await saved.publish() || !sameModel()) return false;
        neverSavedRef.current = false;
        if (current()) {
          history.markSaved(revision);
          setDirty(history.dirty);
          setLastSavedAt(record.updatedAt);
        }
        const skipSuffix = savedFolder.skippedCount > 0 ? `，跳过 ${savedFolder.skippedCount} 项缺失资源` : '';
        const targetLabel = saveTarget === 'source' ? '源路径' : 'Hitsound 客户端';
        setNotice(`已保存到${targetLabel}：${savedFolder.folderName}（${savedFolder.writtenFiles} 个文件${skipSuffix}）`);
        toast.success(
          current()
            ? `已保存到${targetLabel}：${savedFolder.folderName}${skipSuffix}`
            : `已保存到${targetLabel}：${savedFolder.folderName}（仍有后续修改）`,

          deps.onOpenLocalFolder
            ? {
                action: {
                  label: '打开文件夹',
                  onClick: () => deps.onOpenLocalFolder?.(savedFolder.folderPath),
                },
              }
            : undefined,
        );
        return current();
      }

      if (!await saved.publish() || !sameModel()) return false;
      neverSavedRef.current = false;
      if (current()) {
        history.markSaved(revision);
        setDirty(history.dirty);
        setLastSavedAt(record.updatedAt);
      }
      setNotice(`已保存到本地：${record.name}`);
      toast.success(current() ? '已保存到本地' : '已保存本地快照，仍有后续修改');
      return current();
    } catch (err) {
      toast.error('保存失败：' + errMsg(err));
      return false;
    } finally {
      uploadingRef.current = false;
    }
  };

  /**
   * 手动保存到云端（文件 → 保存到云端 / 网页端状态按钮）：保存点 + 打包上传云端，确认成功后 markSaved。
   */
  const saveCloudNow = async (): Promise<boolean> => {
    if (switchingRef.current) { toast.info('当前正在切换或新建难度，请稍等'); return false; }
    if (clearingOthersRef.current) { toast.info('正在清理缓存图谱，请稍候'); return false; }
    if (isImporting?.()) return false;
    if (blocked()) { toast.error('尚未建立当前账号的直播云端副本'); return false; }
    const context = saveContext();
    if (uploadingRef.current) { toast.info('上一次保存还未完成，请稍等'); return false; }
    if (beatmap.objects.length === 0 && beatmap.data.timingPoints.length === 0) {
      toast.warning('还没有谱面可保存（先导入 .osz / .osu）'); return false;
    }
    const userId = getUser()?.id ?? null;
    if (userId === null) {
      toast.warning('请先登录 osu! 账号后再保存到云端');
      return false;
    }
    uploadingRef.current = true;
    const toastId = 'hsb-cloud-save';
    try {
      const saved = await snapshotForSave(context, { deferSnapshot: true });
      const sameModel = () => context.current() && !isImporting?.() && !blocked();
      if (!saved || !sameModel()) return false;
      const { record, revision } = saved;
      const current = () => sameModel() && history.revision === revision;
      const sameUser = () => (getUser()?.id ?? null) === userId;
      if (!sameUser()) return false;
      if (sameModel()) statusCallback.current?.({ cloud: { projectId: record.id, revision, userId, at: Date.now(), pending: true } });
      setCloudBusy('正在存到云端…');
      toast.loading('正在保存到云端…', { id: toastId });
      try {
        const bundle = await buildCloudBundle(record, saved.assets);
        const ownedApi = guardedApi(() => sameUser() && sameModel() && (!context.viewer || current()));
        const r = await uploadCloudBundle(ownedApi, bundle, { fileKey: record.id, name: record.name }, (done, total) => {
          if (total > 0) {
            const label = `上传 ${done}/${total}`;
            setCloudBusy(label);
            toast.loading(`正在保存到云端（${label}）…`, { id: toastId });
          }
        });
        if (current() && sameUser()) {
          if (!await saved.publish()) {
            toast.dismiss(toastId);
            return false;
          }
          await enqueueLocalWrite(async () => {
            if (current() && sameUser()) await projectStore.markCloudSynced(record.id, record.updatedAt);
          });
          if (current() && sameUser()) {
            neverSavedRef.current = false;
            lastCloudSyncedRef.current = { projectId: record.id, revision, userId };
            history.markSaved(revision);
            setDirty(history.dirty);
            setLastSavedAt(record.updatedAt);
          }
        }
        if (!sameUser() || !sameModel()) {
          toast.dismiss(toastId);
          return false;
        }
        if (sameModel()) statusCallback.current?.({ cloud: { projectId: record.id, revision, userId, at: Date.now() } });
        setNotice(`已保存到云端：${record.name}`);
        toast.success(current() ? (liveCloudCopyRef.current ? '已保存到云端协作副本，如需本地文件请导出'
          : r.unchanged ? '云端已是最新' : '已保存到云端') : '云端已保存快照，仍有后续修改', { id: toastId });
        void refreshCloudSaves();
      } catch (err) {
        if (sameModel() && sameUser()) statusCallback.current?.({ cloud: { projectId: record.id, revision, userId, at: Date.now(), error: errMsg(err) } });
        toast.error(`保存到云端失败：${errMsg(err)}`, { id: toastId });
        return false;
      }
      return current() && sameUser();
    } finally {
      pendingCloudCache.current = null;
      uploadingRef.current = false;
      setCloudBusy(null);
    }
  };

  /** 替换为收到的地图／公开讨论图时放弃旧修改；桌面关闭选择「不保存退出」也复用此路径回滚到上次保存点。 */
  const discardUnsaved = async (pid = projectIdRef.current, opts?: { preserveLastOpened?: boolean }): Promise<boolean> => {
    if (!pid) return true;
    try {
      const result = await enqueueLocalWrite(async () => {
        const prevLastOpened = opts?.preserveLastOpened ? await projectStore.lastOpenedId() : undefined;
        const outcome = await discardToSnapshot(projectStore, assetStore, pid);
        if (prevLastOpened && prevLastOpened !== pid && (await projectStore.lastOpenedId()) !== prevLastOpened) {
          const kept = await projectStore.load(prevLastOpened);
          if (kept) await projectStore.save(kept);
        }
        return outcome;
      });
      if (result === 'deleted' && projectIdRef.current === pid) {
        pendingScratchIdRef.current = null;
        projectIdRef.current = null;
        createdAtRef.current = null;
        neverSavedRef.current = false;
        setCurrentProjectId(null);
      }
      return true;
    } catch (err) {
      toast.error(`放弃修改失败：${errMsg(err)}`);
      return false;
    }
  };

  const promoteLiveRef = useRef(promoteLocalMapToLiveCloudCopy);
  const saveNowRef = useRef(saveNow);
  const saveCloudNowRef = useRef(saveCloudNow);
  const cacheNowRef = useRef(cacheNow);
  const baselineRef = useRef(snapshotNow);
  const discardUnsavedRef = useRef<(pid?: string | null) => Promise<boolean>>(discardUnsaved);
  useEffect(() => {
    promoteLiveRef.current = promoteLocalMapToLiveCloudCopy;
    saveNowRef.current = saveNow;
    saveCloudNowRef.current = saveCloudNow;
    cacheNowRef.current = cacheNow;
    baselineRef.current = snapshotNow;
    discardUnsavedRef.current = discardUnsaved;
  });

  /** 应用解析结果（导入 .osu / 恢复 / 切换难度共用的替换路径）；seekTo = 应用后的播放位置（缺省 0）。 */
  const applyBeatmapData = (data: OsuParseResult['data'], formatVersion: number, opts: { seekTo?: number; preserveTimingHistory?: boolean; preserveLocalFolder?: boolean; localFolderPath?: string | null; localSourceFolder?: string | null; sourceGeneration?: number } = {}) => {
    if (!opts.preserveLocalFolder) {
      isLiveCopyRef.current = false;
      lastCloudSyncedRef.current = null;
      releaseLiveProject();
    } else {
      modelGeneration.current++;
      pendingScratchIdRef.current = null;
    }
    if (opts.localFolderPath !== undefined || !opts.preserveLocalFolder) legacyFolderNameRef.current = null;
    if (opts.localFolderPath !== undefined) localFolderPathRef.current = opts.localFolderPath;
    else if (!opts.preserveLocalFolder) localFolderPathRef.current = null;
    if (opts.localSourceFolder !== undefined) {
      localSourceFolderRef.current = opts.localSourceFolder;
      const generation = opts.sourceGeneration;
      sourceGenerationRef.current = undefined;
      if (opts.localSourceFolder && generation && Number.isSafeInteger(generation) && generation > 0) {
        sourceGenerationRef.current = generation;
        if (projectIdRef.current) {
          sessionSourceApprovals.set(projectIdRef.current, { folder: opts.localSourceFolder, generation });
        }
      }
      rememberedSaveTargetRef.current = null;
    } else if (!opts.preserveLocalFolder) {
      localSourceFolderRef.current = null;
      sourceGenerationRef.current = undefined;
      audioReplacedRef.current = false;
      rememberedSaveTargetRef.current = null;
    }
    statusCallback.current?.(EMPTY_SAVE_STATUS);
    stopPreviewSlideLoop();
    player.clock.pause();
    deps.onResetPreview?.();
    beatmap.replaceData(data, { preserveTimingHistory: opts.preserveTimingHistory });
    derived.setFormatVersion(formatVersion);
    history.clear({ skipPrune: opts.preserveTimingHistory });
    selection.clear();
    clearTimingMarks();
    setDirty(false);
    setDivisor(beatmap.data.editor.beatDivisor);
    setDistanceSpacing?.(beatmap.data.editor.distanceSpacing);
    viewport.loadTimelineZoom(beatmap.data.editor);
    setZoom(visibleMsToZoom(viewport.visibleDuration));
    const t = opts.seekTo ?? 0;
    player.clock.seek(t);
    setTime(t);
  };

  /**
   * 当前难度的背景（谱面集里各难度背景可以不同；按文件名取，取不到用主背景）。
   * 2026-10-09 从 restoreProjectAssets 拆出来先做：跳转加载动画要等背景图加载好（editorPageReady），不等音频解码。
   */
  const restoreBackground = async (record: StoredProject, current: () => boolean) => {
    const bg = await resolveStoredBackground(assetStore, record.id, record.beatmap.events.background);
    if (!current()) return;
    if (bg) setBackgroundBlob(bg.blob);
  };

  /** Phase 9：资产恢复（音频 → 播放器；内嵌样本 → ObjectURL；背景见 restoreBackground）。 */
  const restoreProjectAssets = async (record: StoredProject, current: () => boolean) => {
    const audio = await assetStore.loadAudio(record.id).catch(() => null);
    if (!current()) return;
    if (audio) {
      try {
        const bytes = await audio.blob.arrayBuffer();
        if (!current()) return;
        await player.load(bytes);
        if (!current()) return;
        updateTrackName(audio.filename);
      } catch {
        if (!current()) return;
        setNotice(`音频解码失败：${audio.filename}`);
        toast.error(`音频解码失败：${audio.filename}`);
      }
    } else {
      updateTrackName(null);
      if (record.beatmap.general.audioFilename) {
        setNotice(`已恢复：${record.name}（音频缺失：${record.beatmap.general.audioFilename}，请重新导入 .osz）`);
      }
    }
    for (const name of record.embeddedSamples ?? []) {
      const blob = await assetStore.loadEmbeddedSample(record.id, name).catch(() => null);
      if (!current()) return;
      if (blob) addEmbeddedSample(name, blob);
    }
  };

  const withReconciledEmbeddedSamples = (
    data: OsuParseResult['data'],
    embeddedNames: readonly string[],
  ): OsuParseResult['data'] => {
    if (!embeddedNames.length) return data;
    const sampleFiles = Object.assign(Object.create(null), data.sampleFiles) as OsuParseResult['data']['sampleFiles'];
    const excludeFilenames = data.hitObjects
      .map((o) => o.hitSample.rawFilename)
      .filter((n): n is string => Boolean(n));
    if (
      !reconcileUnlinkedEmbeddedSampleFiles(sampleFiles, embeddedNames, {
        excludeFilenames,
        excludeSlotKeys: data.unmountedSampleKeys,
        excludeIndices: collectReferencedSampleIndices(data),
      })
    ) {
      return data;
    }
    return { ...data, sampleFiles };
  };

  const applyProjectModel = (record: StoredProject, reconcileSamples = true): void => {
    projectLoadSeq.current++;
    deps.onLocalProjectLoaded?.();
    projectIdRef.current = record.id;
    createdAtRef.current = record.createdAt;
    neverSavedRef.current = Boolean(record.neverSaved);
    sampleMapRef.current = { ...record.sampleMap };
    // 立即同步 audioRef，避免音频异步解码完成前自动保存把 audioRef 覆盖为 null 或上一工程的音频名。
    updateTrackName(record.audioRef?.filename ?? null);
    setDifficultySet(record.difficultySet ?? null);
    clearEmbeddedSamples(record.embeddedSamples ?? []);
    setBackgroundBlob(null);
    extraFilesRef.current = [...(record.extraFiles ?? [])];
    const shouldReconcile = !record.difficultySet || record.difficultySet.entries.length <= 1;
    applyBeatmapData(
      reconcileSamples && shouldReconcile ? withReconciledEmbeddedSamples(record.beatmap, record.embeddedSamples ?? []) : record.beatmap,
      record.formatVersion,
    );
    isLiveCopyRef.current = record.isLiveCopy === true || record.id.startsWith('live_p_');
    localFolderPathRef.current = record.localFolderPath ?? null;
    legacyFolderNameRef.current = record.localFolderPath ? null : record.localFolderName ?? null;
    localSourceFolderRef.current = record.localSourceFolder ?? null;
    const approval = sessionSourceApprovals.get(record.id);
    sourceGenerationRef.current = approval && approval.folder === record.localSourceFolder ? approval.generation : undefined;
    audioReplacedRef.current = false;
    rememberedSaveTargetRef.current = null;
    setCurrentProjectId(record.id);
    // A restored local receipt proves local persistence only. Cloud ownership must
    // be confirmed by a save for this signed-in identity, not inferred from an old cache.
    statusCallback.current?.({ local: { projectId: record.id, revision: history.revision, at: record.updatedAt }, cloud: null });
    // 已存进云端的那份 → 「已保存」；没存到云端的草稿（启动恢复）→ 「未保存」
    setLastSavedAt(isCloudSynced(record) ? record.updatedAt : 0);
    setNotice(`已恢复：${record.name}`);
  };

  /** 收件先准备全部资产；返回的同步提交函数在最后一次取消检查后调用。 */
  const prepareReceivedProject = async (file: RestoredFile, reconcileSamples = true): Promise<() => void> => {
    const audio = file.audio ? await player.prepareAudio(await file.audio.blob.arrayBuffer()) : null;
    const backgroundName = file.record.beatmap.events.background?.toLowerCase();
    const background = file.backgroundFiles.find((f) => f.filename.toLowerCase() === backgroundName) ?? file.background;
    return () => {
      applyProjectModel(file.record, reconcileSamples);
      if (audio) player.loadBuffer(audio);
      else player.unload();
      setTrackName(file.audio?.filename ?? null);
      for (const sample of file.embeddedSamples) addEmbeddedSample(sample.filename, sample.blob);
      setBackgroundBlob(background?.blob ?? null);
    };
  };

  /** 恢复本机记录（启动恢复 / 读回云端版本）。返回值在背景图交给页面后完成（启动时等它再放开加载动画）。 */
  const applyProject = (record: StoredProject): Promise<void> => {
    // 先清除旧 buffer 并使未完成的解码失效，避免新谱面加载资源时播放上一首。
    player.unload();
    applyProjectModel(record);
    // 音频/背景/内嵌样本从 IndexedDB 恢复（异步，不阻塞谱面呈现；背景与音频并行）。
    const seq = projectLoadSeq.current;
    const current = () => aliveRef.current && projectLoadSeq.current === seq &&
      projectIdRef.current === record.id && !isImporting?.();
    void restoreProjectAssets(record, current);
    return restoreBackground(record, current);
  };

  /** 短码接管房主时先暂存并确认新副本，避免覆盖本机正在编辑的工程或复用原路径。 */
  const restoreLiveHostCopy = async (
    snapshot: LiveMapSnapshot, context: LiveHostRejoinContext,
    commit: (install: () => void) => void = install => install(),
  ): Promise<boolean> => {
    const userId = getUser()?.id;
    if (userId == null || promoting.current || uploadingRef.current || switchingRef.current || openingRef.current) return false;
    const previous = saveContext(), revision = history.revision;
    const active = () => aliveRef.current && !context.signal.aborted && context.isCurrent() && getUser()?.id === userId;
    const valid = () => active() && previous.current() && history.revision === revision && !isImporting?.();
    if (!valid()) return false;
    promoting.current = true;
    try {
      const { audio, background, embeddedSamples, backgroundFiles, difficulties } = context.assets;
      const files: StoredProjectAssets = {
        audio, background, embeddedSamples: [...embeddedSamples], backgroundFiles: [...(backgroundFiles ?? [])],
        difficulties: [], extraFiles: [],
      };
      for (const { id, blob } of difficulties ?? []) {
        const text = await blob.text();
        if (!valid()) return false;
        files.difficulties.push({ id, stored: parseLiveStoredDifficulty(text) });
      }
      // 直播只传输标准模式的难度，不保留没有文件的其他模式入口。
      const set = snapshot.difficultySet;
      const id = 'live_p_' + crypto.randomUUID();
      const now = Math.max(Date.now(), lastRecordTime.current + 1);
      const record: StoredProject = {
        id, version: PROJECT_FILE_VERSION, name: projectNameOf(snapshot.beatmap.metadata),
        beatmap: structuredClone(snapshot.beatmap), formatVersion: snapshot.formatVersion,
        sampleMap: { ...snapshot.sampleMap }, audioRef: audio ? { filename: audio.filename } : null,
        embeddedSamples: embeddedSamples.map(f => f.filename), extraFiles: [],
        difficultySet: set ? { ...set, entries: set.entries.filter(entry => entry.mode === 0) } : null,
        createdAt: now, updatedAt: now, unsavedChanges: false, isLiveCopy: true,
      };
      const apply = await prepareReceivedProject({ record, ...files }, false);
      if (!valid()) return false;
      const backend = createMemoryBackend();
      await new EditorProjectStore(backend).replaceWithAssets(record, files);
      if (!valid()) return false;
      const bundle = await buildCloudBundle(record, new ProjectAssetStore(backend));
      if (!valid()) return false;
      await uploadCloudBundle(guardedApi(valid), bundle, { fileKey: id, name: record.name });
      if (!valid()) return false;
      record.cloudSyncedAt = now;
      return await enqueueLocalWrite(async () => {
        if (!valid()) return false;
        await projectStore.replaceWithAssets(record, files, valid);
        if (!valid()) return false;
        commit(apply);
        if (!active() || projectIdRef.current !== id) return false;
        liveOwner.current = { id, userId };
        liveCloudCopyRef.current = true;
        lastRecordTime.current = now;
        const synced = { projectId: id, revision: history.revision, userId };
        lastCloudSyncedRef.current = synced;
        statusCallback.current?.({ cloud: { ...synced, at: now } });
        void refreshCloudSaves();
        return true;
      });
    } catch (err) {
      if (active()) toast.error('房主副本恢复失败：' + errMsg(err));
      return false;
    } finally {
      promoting.current = false;
    }
  };

  /** 读回云端的一版：下载 → 写进本机缓存（标为已同步 + 保存点）→ 恢复。 */
  const doOpenCloudSave = async (id: string) => {
    if (isImporting?.() || uploadingRef.current || openingRef.current || clearingOthersRef.current) return;
    const previousPid = projectIdRef.current;
    const revision = history.revision;
    const userId = getUser()?.id ?? null;
    if (history.dirty && !await confirmDialog('当前有没保存的修改，读取历史记录会丢弃它们。继续？')) return;
    if (isImporting?.() || uploadingRef.current || openingRef.current || clearingOthersRef.current) return;
    const controller = new AbortController();
    openingRef.current = controller;
    const current = () => !controller.signal.aborted && aliveRef.current && projectIdRef.current === previousPid &&
      history.revision === revision && (getUser()?.id ?? null) === userId;
    const stopHistory = history.subscribe(() => {
      if (history.revision !== revision) controller.abort();
    });
    const stopSession = useStore.subscribe((next, previous) => {
      if ((previous.view === 'editor' && next.view !== 'editor') || next.user?.id !== previous.user?.id) controller.abort();
    });
    setCloudBusy('正在读取…');
    let committing = false;
    try {
      const restored = await downloadCloudSave(cloudApi, id, controller.signal);
      if (!current() || isImporting?.()) return;
      const apply = await prepareReceivedProject(restored);
      if (!current() || isImporting?.()) return;
      committing = true;
      deps.setProjectBusy?.(true);
      await enqueueLocalWrite(async () => {
        if (!current()) return;
        await writeRestoredFile(projectStore, assetStore, restored, previousPid, { isCurrent: current });
      });
      if (!current()) return;
      apply();
      if (restored.record.cloudSyncedAt === undefined) {
        toast.success('已打开独立副本，原文件的本机修改和 MIDI 均已保留');
      } else {
        if (userId !== null) {
          const synced = { projectId: restored.record.id, revision: history.revision, userId };
          lastCloudSyncedRef.current = synced;
          statusCallback.current?.({ cloud: { ...synced, at: Date.now() } });
        }
        toast.success(`已读取：${restored.record.name}`);
      }
    } catch (err) {
      if (!controller.signal.aborted) toast.error(`读取失败：${errMsg(err)}`);
    } finally {
      stopSession();
      stopHistory();
      if (committing) deps.setProjectBusy?.(false);
      openingRef.current = null;
      setCloudBusy(null);
    }
  };

  const prepareCloudDeletion = async (fileKey: string) => {
    const receipt = lastCloudSyncedRef.current;
    const markers = await projectStore.cloudSyncMarkers(fileKey);
    return async () => {
      if (receipt === lastCloudSyncedRef.current) {
        if (receipt?.projectId === fileKey) lastCloudSyncedRef.current = { ...receipt, revision: null };
        if (projectIdRef.current === fileKey) statusCallback.current?.({ cloud: null });
      }
      try {
        await enqueueLocalWrite(() => projectStore.clearCloudSynced(fileKey, markers));
      } catch (err) {
        toast.error('云端已删除，本机同步状态更新失败：' + errMsg(err));
      }
    };
  };

  const doDeleteCloudSave = async (id: string, fileKey: string) => {
    const userId = getUser()?.id;
    if (!await confirmDialog({ tone: 'danger', description: '删除这条云端记录？不可恢复。若这是该文件最后一个云端版本，对应书签、评论和访问链接也会失效。' })) return;
    try {
      const invalidate = await prepareCloudDeletion(fileKey);
      if (userId == null || getUser()?.id !== userId) return;
      const result = await cloudApi.deleteSave(id);
      // Older servers lack the receipt. Keep the local copy safe from startup cleanup in that case.
      if (result.deletedLastVersion !== false) await invalidate();
      toast.success('已删除');
    } catch (err) {
      toast.error(`删除失败：${errMsg(err)}`);
    }
    void refreshCloudSaves();
  };

  const doDeleteCloudFile = async (
    fileKey: string, title: string, versionCount?: number, expectedLatestId?: string,
  ): Promise<boolean> => {
    const userId = getUser()?.id;
    const countText = versionCount && versionCount > 1 ? `全部 ${versionCount} 个云端版本` : '全部云端版本';
    if (!await confirmDialog({
      tone: 'danger',
      title: '删除整张云端图谱',
      description: `确定删除「${title}」的${countText}？此操作不可恢复，对应书签、评论和访问链接也会一并失效。`,
      confirmLabel: '确认全部删除',
    })) return false;
    setCloudBusy('删除中…');
    try {
      const invalidate = await prepareCloudDeletion(fileKey);
      if (userId == null || getUser()?.id !== userId) return false;
      const res = await cloudApi.deleteFile(fileKey, { expectedLatestId, expectedVersionCount: versionCount });
      await invalidate();
      toast.success(res.deletedCount > 1 ? `已删除「${title}」全部 ${res.deletedCount} 个云端版本` : `已删除「${title}」`);
      return true;
    } catch (err) {
      if (err instanceof CloudApiError && err.status === 409) {
        toast.error('云端版本已变化，请在列表刷新后重新确认删除');
      } else {
        toast.error('删除失败：' + errMsg(err));
      }
      return false;
    } finally {
      setCloudBusy(null);
      void refreshCloudSaves();
    }
  };

  /** 列出本机 IndexedDB 缓存的全部图谱（按更新时间倒序）。 */
  const listLocalProjects = async (): Promise<LocalProjectSummary[]> => {
    const all = await projectStore.cacheSummaries();
    const summaries = await Promise.all(
      all.map(async (item): Promise<LocalProjectSummary> => {
        if (isCloudSynced(item)) {
          return { id: item.id, name: item.name, updatedAt: item.updatedAt, status: 'cloud' };
        }
        const snapTime = await projectStore.snapshotTime(item.id).catch(() => undefined);
        if (snapTime === item.updatedAt) {
          return { id: item.id, name: item.name, updatedAt: item.updatedAt, status: 'saved' };
        }
        const record = await projectStore.load(item.id).catch(() => null);
        const status: LocalProjectSummary['status'] = record?.unsavedChanges === false ? 'saved' : 'unsaved';
        return { id: item.id, name: item.name, updatedAt: item.updatedAt, status };
      }),
    );
    return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
  };

  /** 切换到指定本地缓存图谱（有未保存修改时先确认，并把当前进度与待落盘资源暂存到本机再切换）。 */
  const doOpenLocalProject = async (id: string): Promise<boolean> => {
    if (isImporting?.() || uploadingRef.current || openingRef.current || clearingOthersRef.current) return false;
    if (id === projectIdRef.current) return false;
    if (deletingIdsRef.current.has(id)) {
      toast.info('该缓存图谱正在删除中，请稍候');
      return false;
    }
    const previousPid = projectIdRef.current;
    const initialGeneration = modelGeneration.current;
    const initialRevision = history.revision;
    const isDirtyNow = history.dirty || Boolean(deps.isMidiDirty?.());
    if (isDirtyNow) {
      const ok = await confirmDialog('当前有没保存的修改，切换缓存图谱会先将当前修改暂存到本机并切换，继续？');
      if (
        !ok ||
        !aliveRef.current ||
        projectIdRef.current !== previousPid ||
        modelGeneration.current !== initialGeneration ||
        history.revision !== initialRevision
      ) {
        return false;
      }
      if (deletingIdsRef.current.has(id)) {
        toast.info('该缓存图谱正在删除中，请稍候');
        return false;
      }
      if (isImporting?.() || uploadingRef.current || openingRef.current || clearingOthersRef.current) return false;
      const flushed = await deps.flushMidiTrack?.().catch(() => false);
      if (!aliveRef.current || projectIdRef.current !== previousPid || modelGeneration.current !== initialGeneration ||
          history.revision !== initialRevision || isImporting?.() || uploadingRef.current || openingRef.current || clearingOthersRef.current) return false;
      if (flushed === false) {
        toast.error('MIDI 轨道未能保存，已取消切换');
        return false;
      }
      const targetId = projectIdRef.current ?? `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const hadProjectId = projectIdRef.current !== null;
      if (!hadProjectId) pendingScratchIdRef.current = { id: targetId, generation: initialGeneration, flushedRevision: initialRevision };
      try {
        let persisted: FallbackAssetSave = undefined;
        if (deps.persistFallbackAssets) {
          try {
            persisted = await deps.persistFallbackAssets(targetId);
          } catch (err) {
            toast.error(`写入本机资源失败，已取消切换：${errMsg(err)}`);
            return false;
          }
          if (
            !aliveRef.current ||
            modelGeneration.current !== initialGeneration || history.revision !== initialRevision ||
            (projectIdRef.current ?? pendingScratchIdRef.current?.id) !== targetId
          ) {
            return false;
          }
        }
        const saved = await cacheWithRevision();
        const hasAnyContent =
          beatmap.data.hitObjects.length > 0 ||
          beatmap.data.timingPoints.length > 0 ||
          Boolean(trackNameRef.current) ||
          embeddedNamesRef.current.length > 0 ||
          Object.keys(beatmap.data.sampleFiles ?? {}).length > 0;
        if (!saved && hasAnyContent) {
          toast.error('暂存当前图谱失败，已取消切换');
          return false;
        }
        if (
          !aliveRef.current ||
          modelGeneration.current !== initialGeneration ||
          (saved && projectIdRef.current !== saved.record.id)
        ) {
          return false;
        }
        if (saved && saved.revision !== history.revision) {
          toast.info('暂存期间图谱有新修改，已取消切换，请重试');
          return false;
        }
        const fallbackCommit = typeof persisted === 'function' ? persisted : persisted?.commit;
        if (saved?.record.id === targetId && modelGeneration.current === initialGeneration) {
          fallbackCommit?.();
        }
      } finally {
        if (pendingScratchIdRef.current?.id === targetId && pendingScratchIdRef.current.generation === initialGeneration) {
          pendingScratchIdRef.current = null;
        }
      }
    }
    if (isImporting?.() || uploadingRef.current || openingRef.current || clearingOthersRef.current) return false;
    if (deletingIdsRef.current.has(id)) {
      toast.info('该缓存图谱正在删除中，请稍候');
      return false;
    }
    const expectedPid = projectIdRef.current;
    const expectedRevision = history.revision;
    const controller = new AbortController();
    openingRef.current = controller;
    const current = () =>
      !controller.signal.aborted &&
      aliveRef.current &&
      projectIdRef.current === expectedPid &&
      history.revision === expectedRevision &&
      !deletingIdsRef.current.has(id);
    const stopHistory = history.subscribe(() => {
      if (history.revision !== expectedRevision) controller.abort();
    });
    const stopSession = useStore.subscribe((next, previous) => {
      if (previous.view === 'editor' && next.view !== 'editor') controller.abort();
    });
    setCloudBusy('正在打开…');
    try {
      const record = await projectStore.load(id);
      if (!current() || isImporting?.()) return false;
      if (!record) {
        toast.error('未找到该缓存图谱（可能已被清理）');
        return false;
      }
      const snapTime = await projectStore.snapshotTime(record.id).catch(() => undefined);
      if (!current() || isImporting?.()) return false;
      const unsaved = !isCloudSynced(record) && record.unsavedChanges !== false && record.updatedAt !== snapTime;
      const bgPromise = applyProject(record);
      if (unsaved) {
        history.markUnsaved();
        setDirty(true);
      }
      const loadedSeq = projectLoadSeq.current;
      await bgPromise;
      const stillCurrent =
        aliveRef.current &&
        projectLoadSeq.current === loadedSeq &&
        projectIdRef.current === record.id &&
        !isImporting?.();
      if (!stillCurrent) return false;
      await projectStore.touch(record.id).catch(() => {});
      if (!aliveRef.current || projectLoadSeq.current !== loadedSeq || projectIdRef.current !== record.id) {
        return false;
      }
      toast.success(`已打开缓存图谱：${record.name}`);
      return true;
    } catch (err) {
      if (!controller.signal.aborted) toast.error(`打开失败：${errMsg(err)}`);
      return false;
    } finally {
      stopSession();
      stopHistory();
      openingRef.current = null;
      setCloudBusy(null);
    }
  };

  /** 删除非当前编辑中的本地缓存图谱及其资产与 MIDI 音轨。 */
  const doDeleteLocalProject = async (id: string): Promise<boolean> => {
    if (id === projectIdRef.current) {
      toast.info('当前正在编辑此图谱，请先切换到其他图谱后再删除');
      return false;
    }
    if (isImporting?.() || uploadingRef.current || openingRef.current || clearingOthersRef.current || deletingIdsRef.current.has(id)) return false;
    deletingIdsRef.current.add(id);
    try {
      let skipped = false;
      await enqueueLocalWrite(async () => {
        if (id === projectIdRef.current || openingRef.current !== null || isImporting?.() || uploadingRef.current) {
          skipped = true;
          return;
        }
        await projectStore.delete(id);
        await assetStore.deleteAllFor(id);
        await deleteMidiTracksByPrefix(id).catch(() => {});
      });
      if (skipped) {
        toast.info('当前正在打开或编辑此图谱，已取消删除');
        return false;
      }
      toast.success('已删除缓存图谱');
      return true;
    } catch (err) {
      toast.error(`删除失败：${errMsg(err)}`);
      return false;
    } finally {
      deletingIdsRef.current.delete(id);
    }
  };

  /** 批量清理除当前编辑中图谱外的全部本机缓存图谱（含资产与 MIDI 音轨）。 */
  const doClearOtherLocalProjects = async (): Promise<number> => {
    if (isImporting?.() || uploadingRef.current || openingRef.current || clearingOthersRef.current) return 0;
    let targets: LocalProjectSummary[];
    try {
      targets = (await listLocalProjects()).filter(
        (p) => p.id !== projectIdRef.current && !deletingIdsRef.current.has(p.id),
      );
    } catch (err) {
      toast.error(`读取缓存图谱失败：${errMsg(err)}`);
      return 0;
    }
    if (targets.length === 0) {
      toast.info('没有可清理的其它缓存图谱');
      return 0;
    }
    const unsavedCount = targets.filter((p) => p.status === 'unsaved').length;
    const description =
      unsavedCount > 0
        ? `确定清空其余 ${targets.length} 个缓存图谱？（其中 ${unsavedCount} 个包含未保存的修改，清空后不可恢复，当前编辑中的图谱会保留）`
        : `确定清空其余 ${targets.length} 个缓存图谱？（仅清理本机缓存，不影响已保存到云端或 Songs 目录的文件，当前编辑中的图谱会保留）`;
    let ok = false;
    try {
      ok = await confirmDialog({
        tone: 'danger',
        title: '清空其它缓存图谱',
        description,
        confirmLabel: '确认清空',
      });
    } catch (err) {
      toast.error(`清理失败：${errMsg(err)}`);
      return 0;
    }
    if (!ok || !aliveRef.current || isImporting?.() || uploadingRef.current || openingRef.current || clearingOthersRef.current) {
      return 0;
    }
    clearingOthersRef.current = true;
    const targetSnapshots = targets
      .filter((p) => p.id !== projectIdRef.current && !deletingIdsRef.current.has(p.id))
      .map((p) => ({ id: p.id, updatedAt: p.updatedAt }));
    for (const t of targetSnapshots) deletingIdsRef.current.add(t.id);
    let deleted = 0;
    let skipped = 0;
    let midiFailed = 0;
    try {
      await enqueueLocalWrite(async () => {
        for (const { id, updatedAt } of targetSnapshots) {
          if (id === projectIdRef.current || openingRef.current !== null || isImporting?.() || uploadingRef.current) {
            skipped += 1;
            continue;
          }
          const latest = await projectStore.load(id);
          if (!latest || latest.updatedAt !== updatedAt) {
            skipped += 1;
            continue;
          }
          await projectStore.delete(id);
          await assetStore.deleteAllFor(id);
          try {
            await deleteMidiTracksByPrefix(id);
          } catch {
            midiFailed += 1;
          }
          deleted += 1;
        }
      });
      if (midiFailed > 0) {
        toast.warning(`已清理 ${deleted} 个缓存图谱，但有 ${midiFailed} 个关联 MIDI 音轨清理失败`);
      } else if (skipped > 0) {
        toast.info(
          deleted > 0
            ? `已清理 ${deleted} 个缓存图谱，跳过 ${skipped} 个正在使用或已更新的图谱`
            : `已跳过 ${skipped} 个正在使用或已更新的图谱`,
        );
      } else if (deleted > 0) {
        toast.success(`已清理 ${deleted} 个缓存图谱`);
      }
      return deleted;
    } catch (err) {
      toast.error(`清理失败：${errMsg(err)}`);
      return deleted;
    } finally {
      for (const t of targetSnapshots) deletingIdsRef.current.delete(t.id);
      clearingOthersRef.current = false;
    }
  };

  // Capture immediately before replacing the model. Neither difficulty path changes lastSavedAt.
  const captureDifficultyRollback = (previous: EditorBeatmap['data']) => {
    const prevHistory = history.captureSnapshot();
    const prevFormatVersion = derived.formatVersion;
    const prevSelection = [...selection.ids];
    const prevDivisor = previous.editor.beatDivisor;
    const prevVisibleMs = viewport.visibleDuration;
    const prevZoom = visibleMsToZoom(prevVisibleMs);
    const prevTime = player.clock.currentTime;
    return () => {
      const run = (fn: () => void) => {
        try { fn(); } catch { /* Keep restoring independent state after a failure. */ }
      };
      // Beatmap listeners must see the restored history before they run.
      beatmap.beginBatch();
      try {
        run(() => beatmap.replaceData(previous, { preserveTimingHistory: true }));
        run(() => derived.setFormatVersion(prevFormatVersion));
        run(() => history.restoreSnapshot(prevHistory, { silent: true }));
      } finally {
        try { beatmap.endBatch(); } catch { /* isolate listener failure during rollback */ }
      }
      run(() => selection.setRange(prevSelection));
      run(() => setDirty(prevHistory.dirtyFlag));
      run(() => setDivisor(prevDivisor));
      run(() => setDistanceSpacing?.(previous.editor.distanceSpacing));
      run(() => {
        if (viewport.visibleDuration !== prevVisibleMs) viewport.setVisibleMs(prevVisibleMs);
      });
      run(() => setZoom(prevZoom));
      run(() => {
        if (player.clock.currentTime !== prevTime) player.clock.seek(prevTime);
      });
      run(() => setTime(prevTime));
      run(() => history.notifyListeners());
    };
  };

  /**
   * 切换谱面集难度（2026-10-08；ppy lazer 文件 → 切换难度）：当前难度的改动先写本机（自动缓存语义，不弹确认），
   * 读目标难度并应用；保留播放位置（lazer EditorState.Time，切换后停在原时间、不自动播放）与剪贴板
   * （clipboardRef 不动）；撤销历史 / 选择清空（lazer 切换 = 新的编辑器实例）。背景按目标难度的文件名换。
   * 切换前有没保存的改动 → 切换后仍算未保存（markUnsaved；显式保存时整个谱面集一起上传）。
   */
  const doSwitchDifficulty = async (targetId: string) => {
    if (uploadingRef.current) { toast.info('上一次保存还未完成，请稍等'); return; }
    const set = difficultySetRef.current;
    const pid = projectIdRef.current;
    if (!set || !pid || switchingRef.current || isImporting?.()) return;
    switchingRef.current = true;
    try {
      if (await deps.flushMidiTrack?.() === false) throw new Error('MIDI 轨道未保存');
      const time = player.clock.currentTime;
      const wasDirty = history.dirty;
      const revision = history.revision;
      player.clock.pause();
      const samples = buildSampleMap(collectReferencedEntryKeys(beatmap.data), sampleMapRef.current);
      const r = await switchDifficulty({
        assetStore,
        projectId: pid,
        set,
        targetId,
        current: { beatmap: beatmap.data, formatVersion: derived.formatVersion, sampleMap: samples },
      });
      if (projectIdRef.current !== pid || isImporting?.()) return;
      if (history.revision !== revision) {
        toast.info('内容已变化，已取消切换难度；当前修改已保留，请重试');
        return;
      }
      if (!r.ok) {
        toast.error(`切换难度失败：${r.reason}`);
        setNotice(`切换难度失败：${r.reason}`);
        return;
      }
      const prevBackground = beatmap.data.events.background;
      const nextBackground = r.target.beatmap.events.background;
      const prevSamples = sampleMapRef.current;
      const restore = captureDifficultyRollback(structuredClone(beatmap.data));
      try {
        sampleMapRef.current = { ...r.target.sampleMap };
        setDifficultySet(r.set);
        applyBeatmapData(r.target.beatmap, r.target.formatVersion, {
          seekTo: time, preserveLocalFolder: true, preserveTimingHistory: true,
        });
        if (wasDirty) {
          history.markUnsaved();
          setDirty(true);
        }
        history.pruneRemovedTiming();
      } catch (error) {
        sampleMapRef.current = prevSamples;
        setDifficultySet(set);
        restore();
        throw error;
      }
      void cacheNow();
      setNotice(`已切换难度：${difficultyDisplayName(r.target.beatmap.metadata.version)}`);
      if (nextBackground !== prevBackground) {
        await resolveAndApplyBackground(pid, nextBackground);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '切换难度失败';
      toast.error(message);
      setNotice(message);
    } finally {
      switchingRef.current = false;
    }
  };

  // Stage all reads before writing. Each successful write adds its inverse in
  // commit order so a late failure can restore even a previously absent entry.
  const difficultyWrites = (pid: string, set: DifficultySet | null) => {
    const context = saveContext();
    const revision = history.revision;
    const check = () => {
      if (!context.current() || isImporting?.() || history.revision !== revision) throw new Error('工程已变化，请重试');
    };
    const writes: { id: string; previous: StoredDifficulty | null; next: StoredDifficulty }[] = [];
    const undo: (() => void | Promise<void>)[] = [];
    const stage = async (id: string, next: StoredDifficulty) => {
      writes.push({ id, previous: await assetStore.loadDifficulty(pid, id), next });
    };
    const siblings = async (patch: (data: EditorBeatmap['data']) => EditorBeatmap['data']) => {
      if (!set) return;
      for (const entry of set.entries) {
        if (entry.id === set.currentId || entry.mode !== 0) continue;
        const previous = await assetStore.loadDifficulty(pid, entry.id);
        if (previous?.kind !== 'beatmap') throw new Error('无法读取难度：' + (entry.version || entry.filename));
        writes.push({ id: entry.id, previous, next: { ...previous, beatmap: patch(previous.beatmap) } });
      }
    };
    const commit = async () => {
      check();
      for (const { id, previous, next } of writes) {
        await assetStore.saveDifficulty(pid, id, next);
        undo.push(() => previous ? assetStore.saveDifficulty(pid, id, previous) : assetStore.deleteDifficulty(pid, id));
        check();
      }
    };
    const rollback = async (error: unknown) => {
      // Applying a new difficulty advances modelGeneration before it can throw.
      // Keep that generation for rollback, but leave a later import alone.
      const generation = modelGeneration.current;
      let partial = false;
      for (const restore of undo.reverse()) {
        try { await restore(); } catch { partial = true; }
      }
      if (partial && aliveRef.current && generation === modelGeneration.current &&
          projectIdRef.current === context.projectId && difficultySetRef.current?.currentId === set?.currentId) {
        try { history.markUnsaved(); } catch { /* isolate throwing history subscriber during genuine storage rollback failure */ }
        setDirty(true);
      }
      return { ok: false as const, error: errMsg(error) + (partial ? '（部分修改未能回滚，请检查工程）' : '') };
    };
    return { stage, siblings, commit, check, undo, rollback, current: context.current };
  };

  const resolveAndApplyBackground = async (pid: string, nextBg: string | undefined) => {
    const wanted = nextBg?.trim();
    if (!wanted) {
      setBackgroundBlob(null);
      return;
    }
    let bg = await assetStore.loadBackgroundFile(pid, wanted).catch(() => null);
    if (!bg) {
      const mainBg = await assetStore.loadBackground(pid).catch(() => null);
      if (
        mainBg &&
        (mainBg.filename.toLowerCase() === wanted.toLowerCase() ||
          baseName(mainBg.filename).toLowerCase() === baseName(wanted).toLowerCase())
      ) {
        bg = mainBg;
      }
    }
    if (!bg) {
      const fromExtra = await assetStore.loadExtraFile(pid, wanted).catch(() => null);
      if (fromExtra) {
        await assetStore.saveBackgroundFile(pid, wanted, fromExtra).catch(() => {});
        bg = { filename: wanted, blob: fromExtra };
      }
    }
    if (projectIdRef.current !== pid || isImporting?.()) return;
    setBackgroundBlob(bg?.blob ?? null);
  };

  // Hold the same lock across async metadata, difficulty and MIDI writes as during a switch.
  const runDifficultyMutation = async <T extends { ok: true }>(
    mutate: () => Promise<T | { ok: false; error: string; field?: SongSetupErrorField }>,
  ): Promise<T | { ok: false; error: string; field?: SongSetupErrorField }> => {
    if (uploadingRef.current) return { ok: false, error: '上一次保存还未完成，请稍候重试' };
    if (switchingRef.current || isImporting?.()) {
      return { ok: false, error: '当前正在切换或导入谱面，请稍候重试' };
    }
    switchingRef.current = true;
    try {
      return await mutate();
    } finally {
      switchingRef.current = false;
    }
  };

  const replaceMainAudio = (
    pid: string, filename: string, file: Blob, prepared: Parameters<TrackPlayer['loadBuffer']>[0],
  ) => runDifficultyMutation<{ ok: true }>(async () => {
    const batch = difficultyWrites(pid, difficultySetRef.current);
    const previous = {
      buffer: player.audioBuffer, time: player.clock.currentTime, track: trackNameRef.current,
      filename: beatmap.data.general.audioFilename,
    };
    try {
      const audio = await assetStore.loadAudio(pid);
      await batch.siblings(data => ({ ...data, general: { ...data.general, audioFilename: filename } }));
      await batch.commit();
      player.clock.pause();
      batch.undo.push(() => {
        if (!batch.current()) return;
        if (previous.buffer) player.loadBuffer(previous.buffer);
        else player.unload();
        player.clock.seek(previous.time);
      });
      player.loadBuffer(prepared);
      await assetStore.saveAudio(pid, filename, file);
      batch.undo.push(async () => {
        if (!audio) throw new Error('无法恢复空音频');
        await assetStore.saveAudio(pid, audio.filename, audio.blob);
      });
      batch.check();
      batch.undo.push(() => updateTrackName(previous.track));
      updateTrackName(filename);
      batch.undo.push(() => beatmap.setGeneralSettings({ audioFilename: previous.filename }));
      beatmap.setGeneralSettings({ audioFilename: filename });
    } catch (error) {
      return batch.rollback(error);
    }
    history.markUnsaved();
    setDirty(true);
    void cacheNow();
    return { ok: true };
  });

  /** 新建难度（空白 / 复制当前难度）：自动升级为多难度谱面集，同步共享元数据并切换到新建难度。 */
  const doCreateDifficulty = (
    draft: SongSetupDraft,
    createMode: CreateDifficultyMode,
  ) => runDifficultyMutation<{ ok: true; newId: string }>(async () => {
    const baseSet = difficultySetRef.current;
    const existingVersions = baseSet
      ? baseSet.entries.map((e) => e.version)
      : [beatmap.data.metadata.version];
    const check = validateSongSetupDraft(draft, existingVersions, 'create');
    if (!check.ok) return check;

    const oldPid = projectIdRef.current;
    const oldCreatedAt = createdAtRef.current;
    const oldSamples = sampleMapRef.current;
    const now = Date.now();
    const pid = oldPid ?? `p_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const batch = difficultyWrites(pid, baseSet);
    try {
      if (await deps.flushMidiTrack?.() === false) throw new Error('MIDI 轨道未保存');
      batch.check();
      const time = player.clock.currentTime;
      const prevBg = beatmap.data.events.background ?? '';
      const prevDiffId = baseSet?.currentId ?? 'main';
      const samples = buildSampleMap(collectReferencedEntryKeys(beatmap.data), oldSamples);
      const previous = structuredClone(beatmap.data);
      const ensuredSet: DifficultySet = baseSet
        ? refreshCurrentEntry(baseSet, beatmap.data)
        : {
            currentId: 'd1',
            entries: [
              {
                id: 'd1',
                version: beatmap.data.metadata.version,
                mode: 0,
                objectCount: beatmap.objects.length,
                filename: osuExportFilename(beatmap.data.metadata),
              },
            ],
          };

      const nextMeta = buildMetadataFromDraft(beatmap.data.metadata, draft, 'create');
      const sharedMetaChanged =
        nextMeta.title !== beatmap.data.metadata.title ||
        nextMeta.titleUnicode !== beatmap.data.metadata.titleUnicode ||
        nextMeta.artist !== beatmap.data.metadata.artist ||
        nextMeta.artistUnicode !== beatmap.data.metadata.artistUnicode ||
        nextMeta.source !== beatmap.data.metadata.source ||
        nextMeta.tags !== beatmap.data.metadata.tags;

      const currentSavedData = sharedMetaChanged
        ? applySharedMetadataPatch(structuredClone(beatmap.data), nextMeta)
        : structuredClone(beatmap.data);
      await batch.stage(ensuredSet.currentId, {
        kind: 'beatmap',
        beatmap: currentSavedData,
        formatVersion: derived.formatVersion,
        sampleMap: { ...samples },
      });

      if (sharedMetaChanged) {
        await batch.siblings(data => applySharedMetadataPatch(data, nextMeta));
      }

      const newId = nextDifficultyId(ensuredSet.entries);
      const createdBeatmap = buildBeatmapFromSongSetup(beatmap.data, draft, {
        mode: 'create',
        createMode,
      });
      const createdSampleMap = { ...samples };
      await batch.stage(newId, {
        kind: 'beatmap',
        beatmap: createdBeatmap,
        formatVersion: derived.formatVersion,
        sampleMap: createdSampleMap,
      });

      const oldMidiKey = midiTrackKey(oldPid ?? 'scratch', prevDiffId);
      const ensuredMidiKey = midiTrackKey(pid, ensuredSet.currentId);
      const dstMidiKey = createMode === 'copy' ? midiTrackKey(pid, newId) : null;
      const migrate = oldMidiKey && ensuredMidiKey && oldMidiKey !== ensuredMidiKey;
      const backupMidi = async (key: string) => {
        const track = await loadMidiTrackForBackup(key);
        return () => track ? saveMidiTrack(key, track) : deleteMidiTrack(key);
      };
      const restoreSource = migrate ? await backupMidi(oldMidiKey) : null;
      const restoreCurrent = migrate ? await backupMidi(ensuredMidiKey) : null;
      const restoreCopy = dstMidiKey ? await backupMidi(dstMidiKey) : null;
      await batch.commit();
      if (migrate && restoreCurrent && restoreSource) {
        batch.undo.push(restoreCurrent, restoreSource);
        await migrateMidiTrackKey(oldMidiKey, ensuredMidiKey);
        batch.check();
      }
      if (ensuredMidiKey && dstMidiKey && restoreCopy) {
        batch.undo.push(restoreCopy);
        await copyMidiTrack(ensuredMidiKey, dstMidiKey);
        batch.check();
      }

      const createdStars = calculateEditorBeatmapStars(createdBeatmap);
      const updatedEntries: DifficultyEntry[] = [
        ...ensuredSet.entries.map((entry) =>
          sharedMetaChanged && entry.mode === 0
            ? { ...entry, filename: osuExportFilename({ ...nextMeta, version: entry.version }) }
            : entry,
        ),
        {
          id: newId,
          version: createdBeatmap.metadata.version,
          mode: 0,
          objectCount: createdBeatmap.hitObjects.length,
          ...(createdStars !== null ? { stars: createdStars } : {}),
          filename: osuExportFilename(createdBeatmap.metadata),
        },
      ];
      const nextSet: DifficultySet = { currentId: newId, entries: updatedEntries };
      const restore = captureDifficultyRollback(previous);
      batch.undo.push(() => {
        projectIdRef.current = oldPid;
        createdAtRef.current = oldCreatedAt;
        sampleMapRef.current = oldSamples;
        if (!oldPid) setCurrentProjectId(null);
        setDifficultySet(baseSet);
        restore();
      });
      if (!oldPid) {
        projectIdRef.current = pid;
        createdAtRef.current ??= now;
        setCurrentProjectId(pid);
      }
      sampleMapRef.current = samples;
      setDifficultySet(nextSet);
      applyBeatmapData(createdBeatmap, derived.formatVersion, {
        seekTo: time, preserveLocalFolder: true, preserveTimingHistory: true,
      });
      history.markUnsaved();
      setDirty(true);
      history.pruneRemovedTiming();
      void cacheNow();
      setNotice(`已新建难度：${difficultyDisplayName(createdBeatmap.metadata.version)}`);

      const nextBg = createdBeatmap.events.background ?? '';
      if (nextBg !== prevBg) {
        await resolveAndApplyBackground(pid, createdBeatmap.events.background).catch(() => {});
      }
      return { ok: true, newId };
    } catch (error) {
      return batch.rollback(error);
    }
  });

  /** 应用谱面设置到当前难度（四标签页），并按 osu! 官方语义同步同谱面集共享元数据。 */
  const doApplySongSetup = (
    draft: SongSetupDraft,
  ) => runDifficultyMutation<{ ok: true; sharedMetadataChanged: boolean; backgroundChanged: boolean }>(async () => {
    const baseSet = difficultySetRef.current;
    const existingVersions = baseSet
      ? baseSet.entries.map((e) => e.version)
      : [beatmap.data.metadata.version];
    const check = validateSongSetupDraft(draft, existingVersions, 'edit', beatmap.data.metadata.version);
    if (!check.ok) return check;

    const prevBg = beatmap.data.events.background ?? '';
    const nextGeneral = buildGeneralFromDraft(beatmap.data.general, draft);
    const nextMeta = buildMetadataFromDraft(beatmap.data.metadata, draft, 'edit');
    const sharedMetaChanged =
      nextMeta.title !== beatmap.data.metadata.title ||
      nextMeta.titleUnicode !== beatmap.data.metadata.titleUnicode ||
      nextMeta.artist !== beatmap.data.metadata.artist ||
      nextMeta.artistUnicode !== beatmap.data.metadata.artistUnicode ||
      nextMeta.source !== beatmap.data.metadata.source ||
      nextMeta.tags !== beatmap.data.metadata.tags;
    const nextColours = buildColoursFromDraft(beatmap.data.colours.custom, draft);
    const nextBgStr = sanitizeOsuSingleLine(draft.backgroundFilename, 260);
    const nextBg = nextBgStr || undefined;
    const built = buildBeatmapFromSongSetup(beatmap.data, draft, { mode: 'edit' });

    const pid = projectIdRef.current;
    const batch = difficultyWrites(pid ?? '', baseSet);
    const { general, metadata, difficulty, colours, events, raw } = beatmap.data;
    const previous = structuredClone({ general, metadata, difficulty, colours, events, raw });
    try {
      if (pid && baseSet && sharedMetaChanged) {
        await batch.siblings(data => applySharedMetadataPatch(data, nextMeta));
        await batch.commit();
      }
      batch.undo.push(() => {
        Object.assign(beatmap.data, previous);
        if (difficultySetRef.current !== baseSet) setDifficultySet(baseSet);
      });
      beatmap.beginBatch();
      try {
        beatmap.setGeneralSettings(nextGeneral);
        beatmap.setMetadataField('title', nextMeta.title);
        beatmap.setMetadataField('titleUnicode', nextMeta.titleUnicode);
        beatmap.setMetadataField('artist', nextMeta.artist);
        beatmap.setMetadataField('artistUnicode', nextMeta.artistUnicode);
        beatmap.setMetadataField('creator', nextMeta.creator);
        beatmap.setMetadataField('version', nextMeta.version);
        beatmap.setMetadataField('source', nextMeta.source);
        beatmap.setMetadataField('tags', nextMeta.tags);
        beatmap.setDifficultyField('hp', built.difficulty.hp);
        beatmap.setDifficultyField('cs', built.difficulty.cs);
        beatmap.setDifficultyField('od', built.difficulty.od);
        beatmap.setDifficultyField('ar', built.difficulty.ar);
        beatmap.setDifficultyField('sliderMultiplier', built.difficulty.sliderMultiplier);
        beatmap.setDifficultyField('sliderTickRate', built.difficulty.sliderTickRate);
        beatmap.setColours(nextColours);
        beatmap.setBackgroundFilename(nextBg);
        if (beatmap.data.raw?.extraLines && built.raw?.extraLines) {
          if (built.raw.extraLines['General']) {
            beatmap.data.raw.extraLines['General'] = built.raw.extraLines['General'];
          } else {
            delete beatmap.data.raw.extraLines['General'];
          }
        }
      } catch (error) {
        beatmap.endBatch(true);
        throw error;
      }
      beatmap.endBatch();

      if (baseSet) {
        const updatedEntries = baseSet.entries.map((entry) => {
          if (entry.id === baseSet.currentId) {
            return {
              ...entry,
              version: nextMeta.version,
              objectCount: beatmap.objects.length,
              filename: osuExportFilename(nextMeta),
            };
          }
          if (sharedMetaChanged && entry.mode === 0) {
            return { ...entry, filename: osuExportFilename({ ...nextMeta, version: entry.version }) };
          }
          return entry;
        });
        setDifficultySet({ ...baseSet, entries: updatedEntries });
      }
    } catch (error) {
      return batch.rollback(error);
    }

    history.markUnsaved();
    setDirty(true);
    void cacheNow();
    setNotice(`已更新谱面设置：${difficultyDisplayName(nextMeta.version)}`);

    const backgroundChanged = (nextBg ?? '') !== prevBg;
    if (backgroundChanged && projectIdRef.current) {
      await resolveAndApplyBackground(projectIdRef.current, nextBg).catch(() => {});
    }
    return { ok: true, sharedMetadataChanged: sharedMetaChanged, backgroundChanged };
  });

  /** 删除非当前编辑中的 .osu 难度文件。 */
  const doDeleteDifficulty = (targetId: string) => runDifficultyMutation<{ ok: true }>(async () => {
    const set = difficultySetRef.current;
    const pid = projectIdRef.current;
    if (!set || !pid) return { ok: false, error: '当前没有可删除的其它难度' };
    if (targetId === set.currentId) return { ok: false, error: '不能删除当前正在编辑的难度' };
    if (!set.entries.some((e) => e.id === targetId)) return { ok: false, error: '找不到目标难度' };
    await assetStore.deleteDifficulty(pid, targetId);
    const deletedMidiKey = midiTrackKey(pid, targetId);
    if (deletedMidiKey) {
      await deleteMidiTrack(deletedMidiKey).catch(() => {});
    }
    const remaining = set.entries.filter((e) => e.id !== targetId);
    setDifficultySet({ ...set, entries: remaining });
    history.markUnsaved();
    setDirty(true);
    void cacheNow();
    return { ok: true };
  });

  return {
    resetForLiveProject,
    releaseLiveProject,
    liveCloudCopyRef: liveCloudCopyRef as Readonly<typeof liveCloudCopyRef>,
    promoteLocalMapToLiveCloudCopy,
    restoreLiveHostCopy,
    promoteLiveRef,
    saveNowRef,
    saveCloudNowRef,
    cacheNowRef,
    baselineRef,
    applyBeatmapData,
    applyProject,
    prepareReceivedProject,
    refreshCloudSaves: () => refreshCloudSaves(),
    loadMoreCloudSaves: () => refreshCloudSaves(true),
    doOpenCloudSave,
    doDeleteCloudSave,
    doDeleteCloudFile,
    listLocalProjects,
    doOpenLocalProject,
    doDeleteLocalProject,
    doClearOtherLocalProjects,
    discardUnsaved,
    discardUnsavedRef,
    setNeverSaved: (next: boolean) => { neverSavedRef.current = next; },
    doSwitchDifficulty,
    doCreateDifficulty,
    doApplySongSetup,
    replaceMainAudio,
    doDeleteDifficulty,
    markAudioReplaced: () => {
      audioReplacedRef.current = true;
    },
    getLocalAudioFolderPath: () =>
      audioReplacedRef.current ? null : (localFolderPathRef.current ?? localSourceFolderRef.current),
  };
}
