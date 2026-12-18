import { confirmDialog } from '@/components/ui/confirm-dialog';
// 文件管理 hook（2026-10-06 从 EditorView 拆出）：本机缓存 / 保存点 / 云端保存与历史记录 / 恢复 / 切换谱面集难度（2026-10-08）。
// 依赖由 EditorView 显式打包传入（ProjectOpsDeps 即该模块的完整依赖清单）。
// 2026-10-08 用户定（「工程」→「文件」）：去掉新建 / 打开本地工程 / 删除当前工程；
// 2026-11-25 拆分为本地保存与云端保存：
// - cacheNow：自动缓存（600ms 防抖）只写本机记录，不清 dirty——「编辑过但没保存」以显式保存为准；
// - snapshotNow：cacheNow + 写快照（导入 = 基线；替换地图时放弃旧修改可退回快照）；
// - saveNow（Ctrl+S / 文件 → 保存到本地 / 离开弹窗）：snapshotNow + markSaved；桌面端同步写入本地 Songs 文件夹；不自动上传云端；
// - saveCloudNow（文件 → 保存到云端 / 网页端状态按钮）：snapshotNow + markSaved + 显式上传云端，成功后标 cloudSyncedAt。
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
} from './beatmap/difficultySet';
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
import type { CloudApi, CloudSaveList } from './cloud/cloudApi';
import { buildCloudBundle, downloadCloudSave, uploadCloudBundle, writeRestoredFile, type RestoredFile } from './cloud/cloudBundle';
import { osuExportFilename } from './export/osuWriter';
import type { EditorSelection } from './core/selection';
import type { EditorHistory } from './history/history';
import { collectReferencedEntryKeys } from './hitsound/libraryBinding';
import { stopPreviewSlideLoop } from './hitsound/slideLoop';
import { baseName } from './import/fileNames';
import type { OsuParseResult } from './import/osuParser';
import type { EditorDerivedState } from './playfield/derivedState';
import { discardToSnapshot, isCloudSynced, writeLocalCache } from './persistence/localCache';
import type { EditorProjectStore, ProjectAssetStore, StoredProject } from './persistence/localStore';
import { switchDifficulty } from './persistence/difficultySwitch';
import { resolveStoredBackground } from './persistence/beatmapFiles';
import { PROJECT_FILE_VERSION, projectNameOf } from './persistence/projectFile';
import { buildSampleMap } from './persistence/sampleMap';
import { visibleMsToZoom, type TimelineViewport } from './timeline/viewport';
import { EMPTY_SAVE_STATUS, type SaveStatus } from './persistence/saveStatus';
import { copyMidiTrack, deleteMidiTrack, midiTrackKey, migrateMidiTrackKey } from './midi/midiStore';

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
  /** 桌面客户端本地保存：将当前谱面完整文件写入客户端 Songs/<谱面文件夹>/。 */
  saveLocalFolder?: (opts: {
    record: StoredProject;
    boundFolderPath: string | null;
    target: LocalSaveTarget;
    sourceFolderPath: string | null;
  }) => Promise<LocalFolderSave>;

  chooseLocalSaveTarget?: (ctx: {
    sourceFolderPath: string;
    mapName: string;
  }) => Promise<{ target: LocalSaveTarget; dontRemindThisMap: boolean } | null>;

  /** 桌面客户端快捷打开已保存的本地文件夹。 */
  onOpenLocalFolder?: (folderPath: string) => void;
}

// An IndexedDB path alone cannot restore the native process's source-folder approval.
const sessionApprovedSourceFolders = new Set<string>();

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface LocalFolderSave {
  folderName: string;
  folderPath: string;
  writtenFiles: number;
  skippedCount: number;
  sourceReceipt?: { ids: string[]; osuNames: string[]; writtenOsuNames: string[] };
}

export type LocalSaveTarget = 'client' | 'source';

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
  const pendingScratchIdRef = useRef<{ id: string; generation: number } | null>(null);
  const aliveRef = useRef(true);
  const openingRef = useRef<AbortController | null>(null);
  const trackNameRef = useRef(trackName);
  const localFolderPathRef = useRef<string | null>(null);
  const legacyFolderNameRef = useRef<string | null>(null);
  const localSourceFolderRef = useRef<string | null>(null);
  const audioReplacedRef = useRef(false);
  const rememberedSaveTargetRef = useRef<LocalSaveTarget | null>(null);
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
  const buildRecord = (now: number): StoredProject | null => {
    const hadProjectId = projectIdRef.current !== null;
    if (!projectIdRef.current && beatmap.objects.length === 0 && beatmap.data.timingPoints.length === 0) return null;
    if (!projectIdRef.current) {
      const pending = pendingScratchIdRef.current;
      projectIdRef.current = pending?.generation === modelGeneration.current
        ? pending.id : `p_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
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
      ...(localFolderPathRef.current ? { localFolderPath: localFolderPathRef.current } :
        legacyFolderNameRef.current ? { localFolderName: legacyFolderNameRef.current } : {}),
      ...(localSourceFolderRef.current ? { localSourceFolder: localSourceFolderRef.current } : {}),
    };
  };

  /** 自动缓存：只写本机记录（不清 dirty）。删到完全空白且从没保存过 → 本机这份整份删掉，下次有内容时另起一份。 */
  const cacheWithRevision = async () => {
    const revision = history.revision, generation = modelGeneration.current;
    const hadProjectId = projectIdRef.current !== null;
    let scratchPending = !hadProjectId;
    const record = buildRecord(Date.now());
    if (!record) return null;
    const current = () => aliveRef.current && projectIdRef.current === record.id && generation === modelGeneration.current && revision === history.revision;
    try {
      if (!hadProjectId) {
        if (pendingScratchIdRef.current?.id !== record.id && await deps.flushMidiTrack?.() === false) {
          throw new Error('MIDI 轨道未保存');
        }
        const diffId = difficultySetRef.current?.currentId ?? 'main';
        const fromKey = midiTrackKey('scratch', diffId);
        const toKey = midiTrackKey(record.id, diffId);
        if (fromKey && toKey) {
          await migrateMidiTrackKey(fromKey, toKey);
        }
        scratchPending = false;
      }
      const writeResult = await enqueueLocalWrite(() => writeLocalCache(projectStore, assetStore, record));
      if (!aliveRef.current) return null;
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

  const cacheNow = async () => (await cacheWithRevision())?.record ?? null;

  /** 保存点：缓存 + 快照（导入后的基线 / 显式保存）。 */
  const snapshotWithRevision = async () => {
    const generation = modelGeneration.current;
    const saved = await cacheWithRevision();
    if (!saved) return null;
    const { record, revision } = saved;
    try {
      const snapAssets = await assetStore.snapshotAllFor(record.id);
      await enqueueLocalWrite(() => projectStore.saveSnapshotWithAssets(record, snapAssets));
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

  const snapshotForSave = async (generation: number) => {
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
      return generation === modelGeneration.current ? snapshotWithRevision() : null;
    };
    if (generation !== modelGeneration.current) return null;
    if (!deps.persistFallbackAssets) return snapshotAfterFlush();

    const targetId = projectIdRef.current ?? `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    // Whichever cacheNow builds the first record also owns scratch MIDI migration.
    if (!projectIdRef.current) pendingScratchIdRef.current = { id: targetId, generation };
    try {
      let persisted: FallbackAssetSave;
      try {
        persisted = await deps.persistFallbackAssets(targetId);
      } catch (err) {
        toast.error(`写入本机资源失败：${errMsg(err)}`);
        return null;
      }
      if (generation !== modelGeneration.current ||
          (projectIdRef.current ?? pendingScratchIdRef.current?.id) !== targetId) return null;
      const saved = await snapshotAfterFlush();
      if (saved?.record.id !== targetId || generation !== modelGeneration.current) return null;
      const { commit, revision } = typeof persisted === 'function' ? { commit: persisted } : persisted ?? {};
      commit?.();
      // The snapshot may include edits newer than the last verified asset batch.
      return revision !== undefined && saved.revision > revision ? { ...saved, revision } : saved;
    } finally {
      pendingScratchIdRef.current = null;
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
  const saveNow = async (): Promise<boolean> => {
    if (switchingRef.current) { toast.info('当前正在切换或新建难度，请稍等'); return false; }
    if (isImporting?.()) return false;
    if (uploadingRef.current) { toast.info('上一次保存还未完成，请稍等'); return false; }
    if (beatmap.objects.length === 0 && beatmap.data.timingPoints.length === 0) {
      toast.warning('还没有谱面可保存（先导入 .osz / .osu）'); return false;
    }
    uploadingRef.current = true; // Include the source target prompt, even when cancelled.
    try {
      let saveTarget: LocalSaveTarget = 'client';
      const sourcePath = localSourceFolderRef.current;
      let pendingRememberTarget: LocalSaveTarget | null = null;
      if (!sourcePath || !sessionApprovedSourceFolders.has(sourcePath.trim().toLowerCase())) {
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
          if (!choice) return false;
          saveTarget = choice.target;
          pendingRememberTarget = choice.dontRemindThisMap ? choice.target : null;
        }
      }
      const generation = modelGeneration.current;
      const saved = await snapshotForSave(generation);
      if (!saved) return false;
      const { record, revision } = saved;
      const sameModel = () => projectIdRef.current === record.id && generation === modelGeneration.current && !isImporting?.();
      const current = () => sameModel() && history.revision === revision;

      if (deps.saveLocalFolder) {
        let savedFolder: LocalFolderSave;
        try {
          savedFolder = await deps.saveLocalFolder({
            record,
            boundFolderPath: localFolderPathRef.current ?? legacyFolderNameRef.current,
            target: saveTarget,
            sourceFolderPath: sourcePath,
          });
        } catch (err) {
          if (saveTarget === 'source' && rememberedSaveTargetRef.current === 'source' && sameModel()) {
            rememberedSaveTargetRef.current = null;
          }
          toast.error(`保存到本地文件夹失败：${errMsg(err)}`);
          return false;
        }
        if (pendingRememberTarget && sameModel()) rememberedSaveTargetRef.current = pendingRememberTarget;
        const receipt = savedFolder.sourceReceipt;
        if (saveTarget === 'source' && receipt && record.difficultySet && record.localSourceFolder === sourcePath) {
          const bind = (set: DifficultySet) =>
            bindWrittenSourceNames(set, receipt.ids, receipt.osuNames, receipt.writtenOsuNames);
          if (bind(record.difficultySet) !== record.difficultySet) {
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
                const snap = await projectStore.loadSnapshot(record.id);
                if (snap?.difficultySet && snap.updatedAt === record.updatedAt && snap.localSourceFolder === sourcePath) {
                  await projectStore.saveSnapshot({ ...snap, difficultySet: bind(snap.difficultySet) });
                }
              });
            } catch (err) {
              toast.error('源路径已写入，但本机难度清单更新失败：' + errMsg(err));
              return false;
            }
          }
        }
        if (saveTarget === 'client' && sameModel() && localFolderPathRef.current !== savedFolder.folderPath) {
          localFolderPathRef.current = savedFolder.folderPath;
          legacyFolderNameRef.current = null;
          const boundRecord: StoredProject = { ...record, localFolderPath: savedFolder.folderPath };
          await enqueueLocalWrite(async () => {
            const latest = await projectStore.load(record.id).catch(() => null);
            if (latest && latest.updatedAt === record.updatedAt) {
              await projectStore.save({ ...latest, localFolderPath: savedFolder.folderPath }, { updateLastOpened: sameModel() });
            }
            const snap = await projectStore.loadSnapshot(record.id).catch(() => null);
            if (snap && snap.updatedAt === record.updatedAt) {
              await projectStore.saveSnapshot(boundRecord);
            }
          }).catch(() => {});
        }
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

      if (current()) {
        history.markSaved(revision);
        setDirty(history.dirty);
        setLastSavedAt(record.updatedAt);
      }
      setNotice(`已保存到本地：${record.name}`);
      toast.success(current() ? '已保存到本地' : '已保存本地快照，仍有后续修改');
      return current();
    } finally {
      uploadingRef.current = false;
    }
  };

  /**
   * 手动保存到云端（文件 → 保存到云端 / 网页端状态按钮）：保存点 + markSaved + 打包上传云端。
   */
  const saveCloudNow = async (): Promise<boolean> => {
    if (switchingRef.current) { toast.info('当前正在切换或新建难度，请稍等'); return false; }
    if (isImporting?.()) return false;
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
    const generation = modelGeneration.current;
    const toastId = 'hsb-cloud-save';
    try {
      const saved = await snapshotForSave(generation);
      if (!saved) return false;
      const { record, revision } = saved;
      const sameModel = () => projectIdRef.current === record.id && generation === modelGeneration.current && !isImporting?.();
      const current = () => sameModel() && history.revision === revision;
      if (current()) {
        history.markSaved(revision);
        setDirty(history.dirty);
        setLastSavedAt(record.updatedAt);
      }
      const sameUser = () => (getUser()?.id ?? null) === userId;
      if (!sameUser()) return false;
      if (sameModel()) statusCallback.current?.({ cloud: { projectId: record.id, revision, userId, at: Date.now(), pending: true } });
      setCloudBusy('正在存到云端…');
      toast.loading('正在保存到云端…', { id: toastId });
      try {
        const bundle = await buildCloudBundle(record, assetStore);
        // 请求逐次带当前 cookie；身份改变后不得继续提交旧账号的内容。
        const checkUser = () => { if (!sameUser()) throw new Error('登录身份已变化，请重新保存'); };
        const ownedApi: CloudApi = { ...cloudApi,
          missingBlobs: (shas) => { checkUser(); return cloudApi.missingBlobs(shas); },
          putBlob: (sha, blob) => { checkUser(); return cloudApi.putBlob(sha, blob); },
          createSave: (body) => { checkUser(); return cloudApi.createSave(body); },
        };
        const r = await uploadCloudBundle(ownedApi, bundle, { fileKey: record.id, name: record.name }, (done, total) => {
          if (total > 0) {
            const label = `上传 ${done}/${total}`;
            setCloudBusy(label);
            toast.loading(`正在保存到云端（${label}）…`, { id: toastId });
          }
        });
        if (current() && sameUser()) await enqueueLocalWrite(() => projectStore.markCloudSynced(record.id, record.updatedAt)).catch(() => {});
        if (!sameUser()) {
          toast.dismiss(toastId);
          return false;
        }
        if (sameModel()) statusCallback.current?.({ cloud: { projectId: record.id, revision, userId, at: Date.now() } });
        setNotice(`已保存到云端：${record.name}`);
        toast.success(current() ? (r.unchanged ? '云端已是最新' : '已保存到云端') : '云端已保存快照，仍有后续修改', { id: toastId });
        void refreshCloudSaves();
      } catch (err) {
        if (sameModel() && sameUser()) statusCallback.current?.({ cloud: { projectId: record.id, revision, userId, at: Date.now(), error: errMsg(err) } });
        toast.error(`保存到云端失败：${errMsg(err)}`, { id: toastId });
        return false;
      }
      return current() && sameUser();
    } finally {
      uploadingRef.current = false;
      setCloudBusy(null);
    }
  };

  /** 替换为收到的地图／公开讨论图时放弃旧修改；桌面关闭选择「不保存退出」也复用此路径回滚到上次保存点。 */
  const discardUnsaved = async (pid = projectIdRef.current) => {
    if (!pid) return;
    await enqueueLocalWrite(() => discardToSnapshot(projectStore, assetStore, pid)).catch(() => {});
  };

  const saveNowRef = useRef(saveNow);
  const saveCloudNowRef = useRef(saveCloudNow);
  const cacheNowRef = useRef(cacheNow);
  const baselineRef = useRef(snapshotNow);
  const discardUnsavedRef = useRef<(pid?: string | null) => Promise<void>>(discardUnsaved);
  useEffect(() => {
    saveNowRef.current = saveNow;
    saveCloudNowRef.current = saveCloudNow;
    cacheNowRef.current = cacheNow;
    baselineRef.current = snapshotNow;
    discardUnsavedRef.current = discardUnsaved;
  });

  /** 应用解析结果（导入 .osu / 恢复 / 切换难度共用的替换路径）；seekTo = 应用后的播放位置（缺省 0）。 */
  const applyBeatmapData = (data: OsuParseResult['data'], formatVersion: number, opts: { seekTo?: number; preserveLocalFolder?: boolean; localFolderPath?: string | null; localSourceFolder?: string | null } = {}) => {
    modelGeneration.current++;
    pendingScratchIdRef.current = null;
    if (opts.localFolderPath !== undefined || !opts.preserveLocalFolder) legacyFolderNameRef.current = null;
    if (opts.localFolderPath !== undefined) localFolderPathRef.current = opts.localFolderPath;
    else if (!opts.preserveLocalFolder) localFolderPathRef.current = null;
    if (opts.localSourceFolder !== undefined) {
      localSourceFolderRef.current = opts.localSourceFolder;
      const key = opts.localSourceFolder?.trim().toLowerCase();
      if (key) sessionApprovedSourceFolders.add(key);
      rememberedSaveTargetRef.current = null;
    } else if (!opts.preserveLocalFolder) {
      localSourceFolderRef.current = null;
      audioReplacedRef.current = false;
      rememberedSaveTargetRef.current = null;
    }
    statusCallback.current?.(EMPTY_SAVE_STATUS);
    stopPreviewSlideLoop();
    player.clock.pause();
    deps.onResetPreview?.();
    beatmap.replaceData(data);
    derived.setFormatVersion(formatVersion);
    history.clear();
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
  const restoreBackground = async (record: StoredProject) => {
    const bg = await resolveStoredBackground(assetStore, record.id, record.beatmap.events.background);
    if (!aliveRef.current || projectIdRef.current !== record.id || isImporting?.()) return;
    if (bg) setBackgroundBlob(bg.blob);
  };

  /** Phase 9：资产恢复（音频 → 播放器；内嵌样本 → ObjectURL；背景见 restoreBackground）。 */
  const restoreProjectAssets = async (record: StoredProject) => {
    const audio = await assetStore.loadAudio(record.id).catch(() => null);
    if (!aliveRef.current || projectIdRef.current !== record.id || isImporting?.()) return;
    if (audio) {
      try {
        const bytes = await audio.blob.arrayBuffer();
        if (!aliveRef.current || projectIdRef.current !== record.id || isImporting?.()) return;
        await player.load(bytes);
        if (!aliveRef.current || projectIdRef.current !== record.id || isImporting?.()) return;
        updateTrackName(audio.filename);
      } catch {
        if (!aliveRef.current) return;
        setNotice(`音频解码失败：${audio.filename}`);
        toast.error(`音频解码失败：${audio.filename}`);
      }
    } else {
      player.unload();
      updateTrackName(null);
      if (record.beatmap.general.audioFilename) {
        setNotice(`已恢复：${record.name}（音频缺失：${record.beatmap.general.audioFilename}，请重新导入 .osz）`);
      }
    }
    for (const name of record.embeddedSamples ?? []) {
      const blob = await assetStore.loadEmbeddedSample(record.id, name).catch(() => null);
      if (!aliveRef.current || projectIdRef.current !== record.id || isImporting?.()) return;
      if (blob) addEmbeddedSample(name, blob);
    }
  };

  const applyProjectModel = (record: StoredProject): void => {
    deps.onLocalProjectLoaded?.();
    projectIdRef.current = record.id;
    createdAtRef.current = record.createdAt;
    sampleMapRef.current = { ...record.sampleMap };
    // 立即同步 audioRef，避免音频异步解码完成前自动保存把 audioRef 覆盖为 null 或上一工程的音频名。
    updateTrackName(record.audioRef?.filename ?? null);
    setDifficultySet(record.difficultySet ?? null);
    clearEmbeddedSamples(record.embeddedSamples ?? []);
    setBackgroundBlob(null);
    extraFilesRef.current = [...(record.extraFiles ?? [])];
    applyBeatmapData(record.beatmap, record.formatVersion);
    localFolderPathRef.current = record.localFolderPath ?? null;
    legacyFolderNameRef.current = record.localFolderPath ? null : record.localFolderName ?? null;
    localSourceFolderRef.current = record.localSourceFolder ?? null;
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
  const prepareReceivedProject = async (file: RestoredFile): Promise<() => void> => {
    const audio = file.audio ? await player.prepareAudio(await file.audio.blob.arrayBuffer()) : null;
    const backgroundName = file.record.beatmap.events.background?.toLowerCase();
    const background = file.backgroundFiles.find((f) => f.filename.toLowerCase() === backgroundName) ?? file.background;
    return () => {
      applyProjectModel(file.record);
      if (audio) player.loadBuffer(audio);
      else player.unload();
      setTrackName(file.audio?.filename ?? null);
      for (const sample of file.embeddedSamples) addEmbeddedSample(sample.filename, sample.blob);
      setBackgroundBlob(background?.blob ?? null);
    };
  };

  /** 恢复本机记录（启动恢复 / 读回云端版本）。返回值在背景图交给页面后完成（启动时等它再放开加载动画）。 */
  const applyProject = (record: StoredProject): Promise<void> => {
    applyProjectModel(record);
    // 音频/背景/内嵌样本从 IndexedDB 恢复（异步，不阻塞谱面呈现；背景与音频并行）。
    void restoreProjectAssets(record);
    return restoreBackground(record);
  };

  /** 读回云端的一版：下载 → 写进本机缓存（标为已同步 + 保存点）→ 恢复。 */
  const doOpenCloudSave = async (id: string) => {
    if (isImporting?.() || uploadingRef.current || openingRef.current) return;
    const previousPid = projectIdRef.current;
    const revision = history.revision;
    const userId = getUser()?.id ?? null;
    if (history.dirty && !await confirmDialog('当前有没保存的修改，读取历史记录会丢弃它们。继续？')) return;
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
      await writeRestoredFile(projectStore, assetStore, restored, previousPid);
      if (!current()) return;
      apply();
      if (restored.record.cloudSyncedAt === undefined) {
        toast.success('已打开独立副本，原文件的本机 MIDI 已保留');
      } else {
        if (userId !== null) statusCallback.current?.({ cloud: { projectId: restored.record.id, revision: history.revision, userId, at: Date.now() } });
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

  const doDeleteCloudSave = async (id: string) => {
    if (!await confirmDialog({ tone: 'danger', description: '删除这条云端记录？不可恢复。若这是该文件最后一个云端版本，对应书签、评论和访问链接也会失效。' })) return;
    try {
      await cloudApi.deleteSave(id);
      toast.success('已删除');
    } catch (err) {
      toast.error(`删除失败：${errMsg(err)}`);
    }
    void refreshCloudSaves();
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
      sampleMapRef.current = buildSampleMap(collectReferencedEntryKeys(beatmap.data), sampleMapRef.current);
      const r = await switchDifficulty({
        assetStore,
        projectId: pid,
        set,
        targetId,
        current: { beatmap: beatmap.data, formatVersion: derived.formatVersion, sampleMap: sampleMapRef.current },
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
      sampleMapRef.current = { ...r.target.sampleMap };
      setDifficultySet(r.set);
      applyBeatmapData(r.target.beatmap, r.target.formatVersion, { seekTo: time, preserveLocalFolder: true });
      if (wasDirty) history.markUnsaved();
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

  const propagateSharedMetadata = async (
    pid: string,
    set: DifficultySet,
    excludeId: string,
    shared: ReturnType<typeof buildMetadataFromDraft>,
  ) => {
    const sharedPatch = {
      title: shared.title,
      titleUnicode: shared.titleUnicode,
      artist: shared.artist,
      artistUnicode: shared.artistUnicode,
      source: shared.source,
      tags: shared.tags,
    };
    for (const entry of set.entries) {
      if (entry.id === excludeId || entry.mode !== 0) continue;
      const stored = await assetStore.loadDifficulty(pid, entry.id).catch(() => null);
      if (!stored || stored.kind !== 'beatmap') continue;
      await assetStore.saveDifficulty(pid, entry.id, {
        ...stored,
        beatmap: applySharedMetadataPatch(stored.beatmap, sharedPatch),
      });
    }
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

    try {
      if (await deps.flushMidiTrack?.() === false) throw new Error('MIDI 轨道未保存');
      const time = player.clock.currentTime;
      const prevBg = beatmap.data.events.background ?? '';
      player.clock.pause();
      const hadProjectId = projectIdRef.current !== null;
      const prevDiffId = baseSet?.currentId ?? 'main';
      if (!projectIdRef.current) {
        const now = Date.now();
        projectIdRef.current = `p_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        if (createdAtRef.current === null) createdAtRef.current = now;
      }
      const pid = projectIdRef.current;
      sampleMapRef.current = buildSampleMap(collectReferencedEntryKeys(beatmap.data), sampleMapRef.current);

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

      const oldMidiKey = midiTrackKey(hadProjectId ? pid : 'scratch', prevDiffId);
      const ensuredMidiKey = midiTrackKey(pid, ensuredSet.currentId);
      if (oldMidiKey && ensuredMidiKey && oldMidiKey !== ensuredMidiKey) {
        await migrateMidiTrackKey(oldMidiKey, ensuredMidiKey);
      }
      if (!hadProjectId) {
        setCurrentProjectId(pid);
      }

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
      await assetStore.saveDifficulty(pid, ensuredSet.currentId, {
        kind: 'beatmap',
        beatmap: currentSavedData,
        formatVersion: derived.formatVersion,
        sampleMap: { ...sampleMapRef.current },
      });

      if (sharedMetaChanged) {
        await propagateSharedMetadata(pid, ensuredSet, ensuredSet.currentId, nextMeta);
      }

      const newId = nextDifficultyId(ensuredSet.entries);
      const createdBeatmap = buildBeatmapFromSongSetup(beatmap.data, draft, {
        mode: 'create',
        createMode,
      });
      const createdSampleMap = { ...sampleMapRef.current };
      await assetStore.saveDifficulty(pid, newId, {
        kind: 'beatmap',
        beatmap: createdBeatmap,
        formatVersion: derived.formatVersion,
        sampleMap: createdSampleMap,
      });

      if (createMode === 'copy') {
        const srcMidiKey = midiTrackKey(pid, ensuredSet.currentId);
        const dstMidiKey = midiTrackKey(pid, newId);
        if (srcMidiKey && dstMidiKey) {
          await copyMidiTrack(srcMidiKey, dstMidiKey);
        }
      }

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
          filename: osuExportFilename(createdBeatmap.metadata),
        },
      ];
      const nextSet: DifficultySet = { currentId: newId, entries: updatedEntries };
      setDifficultySet(nextSet);
      applyBeatmapData(createdBeatmap, derived.formatVersion, { seekTo: time, preserveLocalFolder: true });
      history.markUnsaved();
      setDirty(true);
      void cacheNow();
      setNotice(`已新建难度：${difficultyDisplayName(createdBeatmap.metadata.version)}`);

      const nextBg = createdBeatmap.events.background ?? '';
      if (nextBg !== prevBg) {
        await resolveAndApplyBackground(pid, createdBeatmap.events.background);
      }
      return { ok: true, newId };
    } catch (error) {
      const msg = error instanceof Error ? error.message : '新建难度失败';
      return { ok: false, error: msg };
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

    if (baseSet && sharedMetaChanged && projectIdRef.current) {
      try {
        await propagateSharedMetadata(projectIdRef.current, baseSet, baseSet.currentId, nextMeta);
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : '同步共享元数据失败' };
      }
    }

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
    } finally {
      beatmap.endBatch();
    }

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
    discardUnsaved,
    discardUnsavedRef,
    doSwitchDifficulty,
    doCreateDifficulty,
    doApplySongSetup,
    doDeleteDifficulty,
    markAudioReplaced: () => {
      audioReplacedRef.current = true;
    },
    getLocalAudioFolderPath: () =>
      audioReplacedRef.current ? null : (localFolderPathRef.current ?? localSourceFolderRef.current),
  };
}
