import { collectEmbeddedFilenames } from './hitsound/compositeSamples';
import { collectReferencedSampleIndices, reconcileUnlinkedEmbeddedSampleFiles } from './hitsound/sampleGroups';
import { confirmDialog } from '@/components/ui/confirm-dialog';
// 导入/导出 hook（2026-10-06 从 EditorView 拆出，纯搬运行为不变）：
// .osu/.osz 导入（含多难度弹窗与回配确认）、.osu/.osz 导出、DEV fixture 导入、
// 演示音轨/本地音频加载。依赖由 EditorView 显式打包传入（含 useProjectOps 的 saveNowRef）。

import { useEffect, useRef, type MutableRefObject } from 'react';
import { toast } from 'sonner';
import { renderMetronomeTrack } from './audio/demoTrack';
import type { AudioBufferLike, TrackPlayer } from './audio/trackPlayer';
import { bindSourceOsuNames, refreshCurrentEntry, type DifficultySet, type StoredDifficulty } from './beatmap/difficultySet';
import type { EditorBeatmap } from './beatmap/editorBeatmap';
import { getAudioBlob } from '../lib/audioCache';
import { entryKeyUrl } from '../lib/api';
import type { EditorHistory } from './history/history';
import { collectReferencedEntryKeys } from './hitsound/libraryBinding';
import { buildOsz, mergeExportAudio, type OszExportInput, oszExportFilename, type OszExportReport, type OszOtherDifficulty } from './export/oszExport';
import {
  bakeMultiDifficultyMidi,
  createMidiBaseSampleLoader,
  formatMidiExportSummary,
  type MidiExportReport,
} from './midi/midiExport';
import { renderChordPcm } from './midi/midiRender';
import type { MidiSampler } from './midi/midiSampler';
import {
  deleteMidiTrack,
  deleteMidiTracksByPrefix,
  loadCustomMidiSample,
  loadMidiTrack,
  midiTrackKey,
  pruneUnreferencedCustomMidiSamples,
  importCustomMidiSample,
  retainCustomSample,
  saveMidiTrack,
} from './midi/midiStore';
import { resolveMidiChannels, type MidiCustomSample, type MidiTrack } from './midi/midiTrack';
import { osuExportFilename, serializeOsu } from './export/osuWriter';
import { openableDifficulties, OSZ_DECODE_BUDGET, type OszArchive, type OszImportReport, type OszImportResult } from './import/oszImport';
import { assertOszAudioWithinBudget } from './import/audioGuard';
import { parseOszArchive, unpackOsz } from './oszArchive';
import { OsuModeError, parseOsu, type OsuParseResult, type OsuParseWarning } from './import/osuParser';
import {
  HSB_MAX_BYTES,
  packHsbProject,
  unpackHsbProject,
  type HsbArchiveBlob,
  type HsbCustomMidiSample,
} from './persistence/hsbProjectArchive';
import type { EditorProjectStore, ProjectAssetStore, StoredProject, StoredProjectAssets } from './persistence/localStore';
import { createBeatmapDataFromAudio, validateOsuBackgroundImage } from './import/createFromAudio';
import { MAX_AUDIO_TRACK_BYTES, MAX_SINGLE_ASSET_BYTES, resolveStoredBackground, sanitizeUploadedBeatmapFilename } from './persistence/beatmapFiles';
import { createProjectFile, parseProjectFile, PROJECT_FILE_VERSION, projectNameOf, type EditorProjectFile } from './persistence/projectFile';
import type { BeatmapLinkImportContext, BeatmapLinkImportResult } from './beatmapLinkCache';
import { samplePathKey } from './import/fileNames';
import type { LiveViewerAssetsSnapshot } from './live/liveViewerAssets';
import { buildSampleMap } from './persistence/sampleMap';
import { pickSaveFileTarget } from '@/lib/saveFile';

export interface ImportExportDeps {
  beatmap: EditorBeatmap;
  player: TrackPlayer;
  history: EditorHistory;
  assetStore: ProjectAssetStore;
  projectStore: EditorProjectStore;
  saveNowRef: MutableRefObject<() => void>;
  onLocalPersisted?: (record: StoredProject) => void;
  projectIdRef: MutableRefObject<string | null>;
  createdAtRef: MutableRefObject<number | null>;
  sampleMapRef: MutableRefObject<Record<string, string>>;
  setTrackName: (v: string | null) => void;
  setCurrentProjectId: (v: string | null) => void;
  /** 谱面集难度清单（导出 .osz 读 ref 打包全部难度）。 */
  difficultySetRef: MutableRefObject<DifficultySet | null>;
  setDifficultySet: (v: DifficultySet | null) => void;
  setNotice: (v: string) => void;
  setWarningsDialog: (v: { title: string; warnings: OsuParseWarning[] } | null) => void;
  setDifficultyDialog: (v: OszDifficultyDialog | null) => void;
  setImportReport: (v: OszImportReport | null) => void;
  setExportReport: (v: { filename: string; report: OszExportReport } | null) => void;
  applyBeatmapData: (data: OsuParseResult['data'], formatVersion: number, opts?: { localFolderPath?: string | null; localSourceFolder?: string | null; sourceGeneration?: number }) => void;
  clearEmbeddedSamples: () => void;
  addEmbeddedSample: (filename: string, blob: Blob) => void;
  setBackgroundBlob: (blob: Blob | null) => void;
  /** 谱面附带文件（皮肤图 / storyboard）的包内路径清单（2026-10-09；保存读 ref、导出按它打包）。 */
  extraFilesRef: MutableRefObject<string[]>;
  /** 账号范围的稳定令牌；每段异步完成后复核，切换后停止旧导出。 */
  getExportContext?: () => unknown;
  /** 本地谱面导入提交时通知，用于清除直播观看态。 */
  onLocalProjectLoaded?: () => void;
  /** 由 osu! 镜像链接导入 .osz 成功时回调，非镜像导入时传 null 清除。 */
  onMirrorOriginLoaded?: (origin: MirrorOriginInfo | null) => void;
  /** 当前是否为直播观看中的远端谱面。 */
  isLiveViewerMap?: () => boolean;
  /** 等待直播样本下载完成，避免导出旧的本地字节。 */
  waitForLiveAssets?: () => Promise<void>;
  /** 直播观看和主播写入失败时供导出使用的内存资产快照。 */
  getLiveViewerAssets?: () => LiveViewerAssetsSnapshot | null;
  /** 当前难度的 MIDI 音轨与采样器（导出 .osz 时按策略写入谱面包）。 */
  getMidiTrack?: () => MidiTrack | null;
  getMidiSampler?: () => MidiSampler | null;
  resolveDefaultSampleUrl?: OszExportInput['resolveDefaultSampleUrl'];
  /** 读取当前谱面的 .osu 格式版本号（用于 .hsb 归档保留真实版本）。 */
  getFormatVersion?: () => number;
  /** 导出/切换前立即刷盘当前 MIDI 轨，并感知未落盘脏状态。 */
  flushMidiTrack?: () => Promise<boolean>;
  isMidiDirty?: () => boolean;
}

export interface MirrorOriginInfo {
  projectId: string;
  setId: number;
  sampleNames: Set<string>;
}

export interface OszImportOptions {
  /** 优先直接打开的压缩包内 .osu 文件名（忽略大小写），匹配时跳过多难度选择弹窗。 */
  preferredDifficulty?: string;
  /** 从本地已保存谱面目录打开时绑定的原文件夹名。 */
  localFolderPath?: string;
  /** 从外部本地目录打开时的源路径（用于保存到源路径）。 */
  localSourceFolder?: string;
  sourceGeneration?: number;
  difficultyStars?: Record<string, number>;
}

export interface OszDifficultyDialog {
  archive: OszArchive;
  fileName: string;
  onSelect: (entry: string) => void;
  onCancel: () => void;
}

const u8ToArrayBuffer = (u8: Uint8Array): ArrayBuffer => u8.slice().buffer as ArrayBuffer;

async function resolveEmbeddedSample(
  assets: LiveViewerAssetsSnapshot | null,
  filename: string,
  loadPersisted: () => Promise<Blob | null> | null,
): Promise<Blob | null> {
  // Older snapshots expose only one lookup. Preserve their live-first behavior.
  if (!assets?.getExactEmbeddedSample) return assets?.getEmbeddedSample(filename) ?? loadPersisted();
  return assets.getExactEmbeddedSample(filename) ?? await loadPersisted() ?? assets.getEmbeddedSample(filename);
}

function matchingLiveBackground(assets: LiveViewerAssetsSnapshot | null, name: string | undefined) {
  const bg = assets?.background;
  return bg && name && samplePathKey(bg.filename) === samplePathKey(name.trim()) ? bg : null;
}

export function useImportExport(deps: ImportExportDeps) {
  const {
    beatmap,
    player,
    history,
    assetStore,
    projectStore,
    saveNowRef,
    projectIdRef,
    createdAtRef,
    sampleMapRef,
    setTrackName,
    setCurrentProjectId,
    difficultySetRef,
    setDifficultySet,
    setNotice,
    setWarningsDialog,
    setDifficultyDialog,
    setImportReport,
    setExportReport,
    applyBeatmapData,
    clearEmbeddedSamples,
    addEmbeddedSample,
    setBackgroundBlob,
    extraFilesRef,
  } = deps;
  const alive = useRef(true);
  const importSerial = useRef(0);
  const exportController = useRef<AbortController | null>(null);
  const unpackController = useRef<AbortController | null>(null);
  const pendingDifficultyCancel = useRef<(() => void) | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // 请求编号要在真正 cleanup 时失效，不能捕获 effect 建立时的旧值。
      // eslint-disable-next-line react-hooks/exhaustive-deps
      importSerial.current++;
      exportController.current?.abort();
      unpackController.current?.abort();
      pendingDifficultyCancel.current?.();
    };
  }, []);

  // MIDI 改动不一定触发谱面事件，确认期间也要检查它的脏状态。
  const confirmReplacement = async (description: string, isCurrent: () => boolean) => {
    const project = projectIdRef.current;
    const midiWasDirty = deps.isMidiDirty?.();
    let changed = false;
    const offModel = beatmap.subscribeChanges(() => { changed = true; });
    const offHistory = history.subscribe(() => { changed = true; });
    try {
      return await confirmDialog({ description, tone: 'danger' }) && !changed &&
        projectIdRef.current === project && deps.isMidiDirty?.() === midiWasDirty && isCurrent();
    } finally {
      offModel();
      offHistory();
    }
  };

  const doCreateBeatmapFromAudio = async (
    audioFile: File,
    opts?: { backgroundFile?: File; creator?: string; onCreated?: () => void },
  ): Promise<'loaded' | 'cancelled' | 'failed'> => {
    unpackController.current?.abort();
    pendingDifficultyCancel.current?.();
    const serial = ++importSerial.current;
    const ownsRequest = () => alive.current && serial === importSerial.current;
    const checkedAudio = sanitizeUploadedBeatmapFilename(audioFile.name);
    if (!checkedAudio.ok || checkedAudio.kind !== 'sample' || checkedAudio.ext !== 'mp3') {
      toast.error('新建图谱仅支持 .mp3 音乐文件');
      return 'failed';
    }
    if (audioFile.size <= 0 || audioFile.size > MAX_AUDIO_TRACK_BYTES) {
      toast.error(`音乐文件为空或超过 ${MAX_AUDIO_TRACK_BYTES / (1024 * 1024)} MiB 限制`);
      return 'failed';
    }

    let backgroundFilename: string | undefined;
    let bgBlob: Blob | null = null;
    const bgFile = opts?.backgroundFile;
    if (bgFile) {
      const checkedBg = sanitizeUploadedBeatmapFilename(bgFile.name);
      if (!checkedBg.ok) { toast.error(checkedBg.reason); return 'failed'; }
      if (bgFile.size > MAX_SINGLE_ASSET_BYTES) { toast.error('背景图片不能超过 2.5 MB'); return 'failed'; }
      try {
        const bytes = new Uint8Array(await bgFile.arrayBuffer());
        if (!ownsRequest()) return 'cancelled';
        const validation = validateOsuBackgroundImage({ name: checkedBg.filename, size: bgFile.size, bytes });
        if (!validation.ok) { toast.error(validation.reason); return 'failed'; }
        backgroundFilename = checkedBg.filename;
        bgBlob = new Blob([bytes.slice()]);
      } catch (error) {
        if (!ownsRequest()) return 'cancelled';
        toast.error(`背景图片读取失败：${String(error)}`);
        return 'failed';
      }
    }

    if ((history.dirty || deps.isMidiDirty?.()) && !await confirmReplacement('当前有未保存的改动，新建图谱将丢弃这些改动。继续新建？', ownsRequest)) return 'cancelled';
    const previousPid = projectIdRef.current;
    let changed = false;
    const unsubscribeModel = beatmap.subscribeChanges(() => { changed = true; });
    const unsubscribeHistory = history.subscribe(() => { changed = true; });
    const isCurrent = () => ownsRequest() && !changed && projectIdRef.current === previousPid;
    try {
      const audioBytes = new Uint8Array(await audioFile.arrayBuffer());
      if (!isCurrent()) return 'cancelled';
      await assertOszAudioWithinBudget(audioBytes, player.audioContext?.sampleRate ?? 48000);
      if (!isCurrent()) return 'cancelled';
      const preparedAudio = await player.prepareAudio(u8ToArrayBuffer(audioBytes));
      if (!isCurrent()) return 'cancelled';

      const data = createBeatmapDataFromAudio({ audioFilename: checkedAudio.filename, backgroundFilename, creator: opts?.creator ?? '' });
      const now = Date.now();
      const pid = `p_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const extraFiles = backgroundFilename ? [backgroundFilename] : [];
      const record: StoredProject = {
        id: pid, version: PROJECT_FILE_VERSION, name: projectNameOf(data.metadata), beatmap: data, formatVersion: 14,
        sampleMap: {}, audioRef: { filename: checkedAudio.filename }, embeddedSamples: [], extraFiles,
        difficultySet: null, createdAt: now, updatedAt: now, neverSaved: true,
      };
      const removeStaged = async () => {
        await projectStore.delete(pid).catch(() => {});
        await assetStore.deleteAllFor(pid).catch(() => {});
      };
      try {
        const background = backgroundFilename && bgBlob ? { filename: backgroundFilename, blob: bgBlob } : null;
        await projectStore.replaceWithAssets(record, {
          audio: { filename: checkedAudio.filename, blob: new Blob([audioBytes.slice()]) },
          background, backgroundFiles: background ? [background] : [], extraFiles: background ? [background] : [],
          embeddedSamples: [], difficulties: [],
        });
        if (!isCurrent()) { await removeStaged(); return 'cancelled'; }
        const scratchKey = midiTrackKey('scratch', 'main');
        if (scratchKey) {
          await deleteMidiTrack(scratchKey).catch(() => {});
          if (!isCurrent()) { await removeStaged(); return 'cancelled'; }
        }
      } catch (error) {
        await removeStaged();
        throw error;
      }

      unsubscribeModel();
      unsubscribeHistory();
      deps.onLocalProjectLoaded?.();
      deps.onMirrorOriginLoaded?.(null);
      player.loadBuffer(preparedAudio);
      setTrackName(checkedAudio.filename);
      projectIdRef.current = pid;
      createdAtRef.current = now;
      setBackgroundBlob(bgBlob);
      clearEmbeddedSamples();
      extraFilesRef.current = extraFiles;
      setDifficultySet(null);
      sampleMapRef.current = {};
      applyBeatmapData(data, 14);
      deps.onLocalPersisted?.(record);
      setCurrentProjectId(pid);
      toast.success(`已新建图谱：${data.metadata.artist ? `${data.metadata.artist} - ` : ''}${data.metadata.title} [Normal]`);
      opts?.onCreated?.();
      return 'loaded';
    } catch (error) {
      if (!isCurrent()) return 'cancelled';
      toast.error(`新建图谱失败：${String(error)}`);
      return 'failed';
    } finally {
      unsubscribeModel();
      unsubscribeHistory();
    }
  };

  /** 导入 .osu 文件：解析 → 确认替换（有未保存改动时）→ 应用 + warnings 弹窗。 */
  const doImportOsu = async (file: File) => {
    unpackController.current?.abort();
    pendingDifficultyCancel.current?.();
    const serial = ++importSerial.current;
    const text = await file.text();
    if (!alive.current || serial !== importSerial.current) return;
    let result: OsuParseResult;
    try {
      result = parseOsu(text);
    } catch (e) {
      if (e instanceof OsuModeError) {
        toast.error(`导入失败：${e.message}`);
        setNotice(`导入失败：${e.message}`);
      } else {
        toast.error(`导入失败：${String(e)}`);
      }
      return;
    }
    if ((history.dirty || deps.isMidiDirty?.()) && !await confirmReplacement('当前有未保存的改动，导入将丢弃这些改动。继续导入？', () => alive.current && serial === importSerial.current)) return;

    deps.onLocalProjectLoaded?.();
    deps.onMirrorOriginLoaded?.(null);
    applyBeatmapData(result.data, result.formatVersion);
    projectIdRef.current = null; // 导入视为新工程（首次保存时重新分配 id）
    createdAtRef.current = null;
    setCurrentProjectId(null);
    setDifficultySet(null); // 裸 .osu = 单难度
    // 裸 .osu 无音频/资产：清掉上一工程的音频、内嵌样本与背景（保持「音频=.osz」语义）。
    player.unload();
    setTrackName(null);
    clearEmbeddedSamples();
    setBackgroundBlob(null);
    extraFilesRef.current = [];

    const { metadata, general } = result.data;
    setNotice(`已导入：${metadata.artist} - ${metadata.title} [${metadata.version}]（v${result.formatVersion}）`);
    toast.success(`已导入 ${result.data.hitObjects.length} 个物件 / ${result.data.timingPoints.length} 行红绿线`);
    if (general.audioFilename && !player.audioBuffer) {
      setNotice(`音频缺失：${general.audioFilename}（音频随 .osz 导入）`);
      toast.warning(`音频缺失：${general.audioFilename}`);
    }
    if (result.warnings.length > 0) {
      setWarningsDialog({ title: `导入警告（${result.warnings.length} 行未按常规解析，已原样保留）`, warnings: result.warnings });
    }
    // Commit first. Clearing the previous scratch key must never be part of a cancellable preparation.
    // replaceData keeps the outer data object but replaces its metadata.
    const installedMetadata = beatmap.data.metadata;
    const scratchKey = midiTrackKey('scratch', 'main');
    if (scratchKey) await deleteMidiTrack(scratchKey).catch(() => {});
    if (alive.current && serial === importSerial.current && beatmap.data.metadata === installedMetadata && projectIdRef.current === null) {
      saveNowRef.current();
    }
  };

  /** 导出 .osu：模型 → 文本 → 下载（文件名净化）。 */
  const beginExport = () => {
    if (exportController.current) { toast.info('正在准备导出，请稍等'); return null; }
    const controller = new AbortController();
    exportController.current = controller;
    const projectId = projectIdRef.current;
    const difficultyKey = difficultySetRef.current?.currentId ?? 'current';
    const exportContext = deps.getExportContext?.();
    const serial = importSerial.current;
    const check = () => {
      if (!alive.current || serial !== importSerial.current || projectIdRef.current !== projectId || (difficultySetRef.current?.currentId ?? 'current') !== difficultyKey || !Object.is(deps.getExportContext?.(), exportContext)) controller.abort();
      controller.signal.throwIfAborted();
    };
    return { controller, projectId, difficultyKey, check, finish: () => { if (exportController.current === controller) exportController.current = null; } };
  };
  const exportError = (error: unknown, operation: NonNullable<ReturnType<typeof beginExport>>) => {
    // 拒绝结果也可能在切图之后到达，不能把旧导出的错误写到新图。
    try { operation.check(); } catch { return; }
    const message = error instanceof Error ? error.message : String(error);
    toast.error(`导出失败：${message}`);
    setNotice(`导出失败：${message}`);
  };
  const doExportOsu = async () => {
    const operation = beginExport();
    if (!operation) return;
    try {
      const suggestedName = osuExportFilename(beatmap.data.metadata);
      const target = await pickSaveFileTarget({
        suggestedName,
        types: [{ description: 'osu! 谱面文件', accept: { 'text/plain': ['.osu'] } }],
      });
      if (!target) return;
      operation.check();
      if (deps.isLiveViewerMap?.()) {
        await deps.waitForLiveAssets?.();
        operation.check();
      }
      await deps.flushMidiTrack?.().catch(() => false);
      operation.check();
      const snapshot = structuredClone(beatmap.data);
      const sampleMap = buildSampleMap(collectReferencedEntryKeys(snapshot), sampleMapRef.current);
      operation.check();
      const text = serializeOsu(snapshot, { sampleMap });
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      await target.write(blob);
      setNotice(`已导出：${target.filename}`);
    } catch (error) { exportError(error, operation); }
    finally { operation.finish(); }
  };

  /** 导入 .osz：解包 → （多难度弹窗）→ runImportOsz。 */
  const doImportOsz = async (file: File, context?: BeatmapLinkImportContext, options?: OszImportOptions): Promise<BeatmapLinkImportResult> => {
    unpackController.current?.abort();
    pendingDifficultyCancel.current?.();
    const serial = ++importSerial.current;
    const isCurrent = () => alive.current && serial === importSerial.current && (context?.isCurrent() ?? true);
    if (!isCurrent()) return 'cancelled';
    const controller = new AbortController();
    unpackController.current = controller;
    const signal = context ? AbortSignal.any([controller.signal, context.signal]) : controller.signal;
    const progress = toast.loading('正在解包谱面…', {
      action: { label: '取消', onClick: () => controller.abort() },
    });
    let archive: OszArchive;
    try {
      if (file.size > OSZ_DECODE_BUDGET.maxInputBytes) throw new Error('.osz 输入超过容量限制');
      setNotice('正在解包谱面…');
      archive = await unpackOsz(new Uint8Array(await file.arrayBuffer()), signal);
    } catch (err) {
      if (signal.aborted || !isCurrent()) {
        if (isCurrent()) setNotice('已取消导入');
        return 'cancelled';
      }
      toast.error(`.osz 解包失败：${String(err)}`);
      setNotice(`.osz 解包失败`);
      return 'failed';
    } finally {
      toast.dismiss(progress);
      if (unpackController.current === controller) unpackController.current = null;
    }
    if (!isCurrent()) return 'cancelled';
    if (archive.difficulties.length === 0) {
      toast.error('压缩包中没有 .osu 谱面文件');
      setNotice('导入失败：没有 .osu 谱面文件');
      return 'failed';
    }
    const openable = openableDifficulties(archive);
    if (openable.length === 0) {
      toast.error('仅支持 osu!standard 谱面（包内难度均为其他模式）');
      setNotice('导入失败：无 osu!standard 难度');
      return 'failed';
    }
    const mirrorSetId =
      typeof context?.setId === 'number' && Number.isSafeInteger(context.setId) && context.setId > 0
        ? context.setId
        : null;
    const linkedDifficulty = context?.beatmapId ? openable.find((d) => d.beatmapId === context.beatmapId) : null;
    if (linkedDifficulty) return runImportOsz(archive, linkedDifficulty.entryName, isCurrent, mirrorSetId, options, signal);
    const preferredName = options?.preferredDifficulty?.trim().toLowerCase();
    const preferredDifficulty = preferredName
      ? openable.find((d) => d.entryName.toLowerCase() === preferredName || d.entryName.split('/').pop()?.toLowerCase() === preferredName)
      : null;
    if (preferredDifficulty) return runImportOsz(archive, preferredDifficulty.entryName, isCurrent, mirrorSetId, options, signal);
    // 只有一个能打开的难度（其余是其他模式）就直接打开，不弹选择框。
    if (openable.length > 1) {
      return new Promise((resolve) => {
        let done = false;
        let selected = false;
        const finish = (result: BeatmapLinkImportResult) => {
          if (done) return;
          done = true;
          context?.signal.removeEventListener('abort', cancel);
          if (pendingDifficultyCancel.current === cancel) pendingDifficultyCancel.current = null;
          setDifficultyDialog(null);
          resolve(result);
        };
        const cancel = () => finish('cancelled');
        pendingDifficultyCancel.current = cancel;
        context?.signal.addEventListener('abort', cancel, { once: true });
        setDifficultyDialog({ archive, fileName: file.name, onCancel: cancel, onSelect: (entry) => {
          if (done || selected) return;
          selected = true;
          setDifficultyDialog(null);
          void runImportOsz(archive, entry, () => !done && isCurrent(), mirrorSetId, options, signal).then(finish);
        } });
      });
    }
    return runImportOsz(archive, openable[0].entryName, isCurrent, mirrorSetId, options, signal);
  };

  /** 执行 .osz 导入：独立准备资产/解码，仍属于原文件时才提交本机记录并同步安装。 */
  const runImportOsz = async (
    archive: OszArchive,
    difficultyEntry: string,
    ownsRequest: () => boolean = () => alive.current,
    mirrorSetId: number | null = null,
    options?: OszImportOptions,
    signal?: AbortSignal,
  ): Promise<BeatmapLinkImportResult> => {
    const { localFolderPath, localSourceFolder, sourceGeneration, difficultyStars } = options ?? {};
    if (!ownsRequest() || ((history.dirty || deps.isMidiDirty?.()) && !await confirmReplacement('当前有未保存的改动，导入将丢弃这些改动。继续导入？', ownsRequest))) return 'cancelled';
    const previousPid = projectIdRef.current;
    let changed = false;
    const unsubscribeModel = beatmap.subscribeChanges(() => { changed = true; });
    const unsubscribeHistory = history.subscribe(() => { changed = true; });
    const isCurrent = () => ownsRequest() && !changed && projectIdRef.current === previousPid;
    try {
      let result: OszImportResult;
      try {
        const parsing = new AbortController();
        unpackController.current = parsing;
        try {
          result = await parseOszArchive(
            archive,
            difficultyEntry,
            signal ? AbortSignal.any([signal, parsing.signal]) : parsing.signal,
            difficultyStars,
          );
        } finally {
          if (unpackController.current === parsing) unpackController.current = null;
        }
      } catch (e) {
        if (!isCurrent()) return 'cancelled';
        const msg = e instanceof Error ? e.message : String(e);
        toast.error(`导入失败：${msg}`);
        setNotice(`导入失败：${msg}`);
        return 'failed';
      }
      if (!isCurrent()) return 'cancelled';
      if (result.audio) {
        try {
          await assertOszAudioWithinBudget(result.audio.bytes, player.audioContext?.sampleRate ?? 48000);
        } catch (e) {
          if (!isCurrent()) return 'cancelled';
          const msg = e instanceof Error ? e.message : String(e);
          toast.error(`导入失败：${msg}`);
          setNotice(`导入失败：${msg}`);
          return 'failed';
        }
        if (!isCurrent()) return 'cancelled';
      }
      if (localSourceFolder) bindSourceOsuNames(result.difficultySet);
      // 资产仅写到新 id；准备期间没有可供启动恢复的新文件记录，不改旧谱面/音频。
      const now = Date.now();
      const pid = `p_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const sampleMap = buildSampleMap(collectReferencedEntryKeys(result.data), {});
      const record: StoredProject = { id: pid, version: PROJECT_FILE_VERSION, name: projectNameOf(result.data.metadata), beatmap: result.data, formatVersion: result.formatVersion,
        sampleMap, audioRef: result.audio ? { filename: result.audio.filename } : null, embeddedSamples: result.embeddedSampleFiles.map((f) => f.filename),
        extraFiles: result.extraFiles.map((f) => f.filename), difficultySet: result.difficultySet, createdAt: now, updatedAt: now, neverSaved: true };
      const removeStaged = async () => { await projectStore.delete(pid).catch(() => {}); await assetStore.deleteAllFor(pid).catch(() => {}); };
      let preparedAudio: AudioBufferLike | null = null;
      try {
        if (result.audio) preparedAudio = await player.prepareAudio(u8ToArrayBuffer(result.audio.bytes));
        if (!isCurrent()) return 'cancelled';
        const toAsset = ({ filename, bytes }: { filename: string; bytes: Uint8Array }) =>
          ({ filename, blob: new Blob([bytes.slice()]) });
        // 工程、资产和放弃修改时使用的基线必须来自同一次导入。
        await projectStore.replaceWithAssets(record, {
          audio: result.audio ? toAsset(result.audio) : null,
          background: result.background ? toAsset(result.background) : null,
          backgroundFiles: result.extraBackgrounds.map(toAsset),
          embeddedSamples: result.embeddedSampleFiles.map(toAsset),
          extraFiles: result.extraFiles.map(toAsset),
          difficulties: result.siblings.map(({ id, stored }) => ({ id, stored })),
        });
        if (!isCurrent()) { await removeStaged(); return 'cancelled'; }
      } catch (error) {
        await removeStaged();
        if (!isCurrent()) return 'cancelled';
        const message = error instanceof Error ? error.message : String(error);
        toast.error(`导入失败：${message}`); setNotice(`导入失败：${message}`);
        return 'failed';
      }

      // 自此没有 await：记录/资产完整后一次性安装，取消或失败从不装载/暂停旧音轨。
      unsubscribeModel(); unsubscribeHistory();
      deps.onLocalProjectLoaded?.();
      deps.onMirrorOriginLoaded?.(
        mirrorSetId !== null
          ? {
              projectId: pid,
              setId: mirrorSetId,
              sampleNames: new Set(result.embeddedSampleFiles.map((f) => f.filename.toLowerCase())),
            }
          : null,
      );
      if (preparedAudio) player.loadBuffer(preparedAudio);
      else player.unload();
      setTrackName(result.audio?.filename ?? null);
      projectIdRef.current = pid;
      createdAtRef.current = now;

      // 背景：IndexedDB + Playfield dim 显示。
      if (result.background) {
        const bgBlob = new Blob([result.background.bytes.slice()]);
        setBackgroundBlob(bgBlob);
      } else {
        setBackgroundBlob(null);
      }

      // 内嵌样本（全部登记进谱面音效文件表）：IndexedDB + ObjectURL。
      clearEmbeddedSamples();
      for (const f of result.embeddedSampleFiles) {
        const blob = new Blob([f.bytes.slice()]);
        addEmbeddedSample(f.filename, blob);
      }

      // 谱面附带文件（2026-10-09：皮肤图 / storyboard 原样保留，随保存 / 云端 / 导出一起走）。
      extraFilesRef.current = result.extraFiles.map((f) => f.filename);

      // 谱面集其余难度（2026-10-08 切换难度）：难度数据 + 与当前不同的背景入库。
      setDifficultySet(result.difficultySet);

      sampleMapRef.current = sampleMap;
      applyBeatmapData(
        result.data,
        result.formatVersion,
        localFolderPath || localSourceFolder
          ? {
              ...(localFolderPath ? { localFolderPath } : {}),
              ...(localSourceFolder ? { localSourceFolder, sourceGeneration } : {}),
            }
          : undefined,
      );
      deps.onLocalPersisted?.(record);
      setCurrentProjectId(pid);
      setImportReport(result.report);
      const { metadata } = result.data;
      setNotice(
        `已导入 .osz：${metadata.artist} - ${metadata.title} [${metadata.version}]` +
          `（谱面音效 ${result.report.samplesEmbedded.length} 个文件，其中按序号使用的自定义音效 ${result.report.beatmapSampleCount} 个）`,
      );
      return 'loaded';
    } finally {
      unsubscribeModel(); unsubscribeHistory();
    }
  };

  /**
   * 导出 .osz：.osu + 音频 + 背景 + 谱面音效文件表 + 逐物件引用音效 → 下载 + 报告。
   * 2026-10-08：导出整个谱面集（lazer「导出谱面包」）——其余难度从 difficulties store 取。
   */
  const doExportOsz = async () => {
    const operation = beginExport();
    if (!operation) return;
    let progress: string | number | undefined;
    try {
      const suggestedName = oszExportFilename(beatmap.data.metadata);
      const target = await pickSaveFileTarget({
        suggestedName,
        types: [{ description: 'osu! 谱面包', accept: { 'application/octet-stream': ['.osz'] } }],
      });
      if (!target) return;
      operation.check();
      progress = toast.loading('正在导出谱面包…', {
        action: { label: '取消', onClick: () => operation.controller.abort() },
      });
      await deps.waitForLiveAssets?.();
      operation.check();
      await deps.flushMidiTrack?.().catch(() => false);
      operation.check();
      const snapshot = structuredClone(beatmap.data);
      const sampleMap = buildSampleMap(collectReferencedEntryKeys(snapshot), sampleMapRef.current);
      const pid = operation.projectId;
      const set = structuredClone(difficultySetRef.current);
      const extraFiles = [...extraFilesRef.current];
      operation.check();
      let exportBeatmap = snapshot;
      const fallbackAssets = deps.getLiveViewerAssets?.() ?? null;
      // 当前难度的背景按文件名取（谱面集各难度背景可以不同），取不到用主背景；直播观看态兜底读内存资产。
      const bgName = exportBeatmap.events.background;
      const [storedAudio, storedBg] = await Promise.all([
        pid ? assetStore.loadAudio(pid).catch(() => null) : Promise.resolve(null),
        pid ? resolveStoredBackground(assetStore, pid, bgName) : Promise.resolve(null),
      ]);
      const audio = storedAudio ?? fallbackAssets?.audio ?? null;
      const bg = storedBg ?? matchingLiveBackground(fallbackAssets, bgName);
      operation.check();
      const toBytes = async (b: Blob) => {
        operation.check();
        const bytes = new Uint8Array(await b.arrayBuffer());
        operation.check();
        return bytes;
      };

      await deps.flushMidiTrack?.().catch(() => false);
      operation.check();

      const otherDifficulties: OszOtherDifficulty[] = [];
      const siblingStoredList: { id: string; mode: number; version: string; filename: string; stored: StoredDifficulty }[] = [];
      const extraBackgrounds: { filename: string; bytes: Uint8Array }[] = [];
      const missing: string[] = [];
      if (pid && set && !deps.isLiveViewerMap?.()) {
        for (const e of set.entries) {
          if (e.id === set.currentId) continue;
          const stored = await assetStore.loadDifficulty(pid, e.id).catch(() => null);
          operation.check();
          if (!stored) missing.push(e.version);
          else siblingStoredList.push({ id: e.id, mode: e.mode, version: e.version, filename: e.filename, stored });
        }
      }
      if (missing.length > 0) toast.warning(`有 ${missing.length} 个难度的本地存档丢失，未导出：${missing.join('、')}`);

      const midiTrack = deps.getMidiTrack?.() ?? null;
      const midiSampler = deps.getMidiSampler?.() ?? null;
      let midiFiles = new Map<string, Uint8Array>();
      let midiExtraSampleFiles: OszExportInput['extraSampleFiles'];
      let midiSummary: string | null = null;
      const currentDiffId = set?.currentId ?? 'main';
      const storedSampleNames = pid && !deps.isLiveViewerMap?.()
        ? await assetStore.listEmbeddedSamples(pid).catch(() => [] as string[]) : [];
      operation.check();
      const storedSampleSet = new Set(storedSampleNames);
      const storedSampleByKey = new Map<string, string>();
      for (const name of storedSampleNames) storedSampleByKey.set(samplePathKey(name), name);
      const loadExistingEmbedded = async (filename: string) => {
        operation.check();
        const storedName = storedSampleSet.has(filename) ? filename : (storedSampleByKey.get(samplePathKey(filename)) ?? filename);
        const resolvedName = fallbackAssets?.getExactEmbeddedSample?.(filename) ? filename : storedName;
        const blob = await resolveEmbeddedSample(fallbackAssets, resolvedName, () =>
          pid && !fallbackAssets?.isRemovedEmbeddedSample?.(storedName)
            ? assetStore.loadEmbeddedSample(pid, storedName).catch(() => null) : null);
        operation.check();
        return blob ? toBytes(blob) : null;
      };
      if (midiSampler) {
        const baked = await bakeMultiDifficultyMidi({
          projectId: deps.isLiveViewerMap?.() ? null : pid,
          currentId: currentDiffId,
          beatmap: exportBeatmap,
          track: midiTrack,
          otherDifficulties: siblingStoredList.map((d) => ({ id: d.id, mode: d.mode, stored: d.stored })),
          preload: async (timbre) => {
            await midiSampler.ensureTimbreLoaded(timbre);
            operation.check();
          },
          render: (notes, anchor, base) =>
            renderChordPcm(midiSampler, notes, anchor, base, operation.controller.signal),
          createLoadBase: (bm) =>
            createMidiBaseSampleLoader({
              context: midiSampler.audioContext,
              sampleFiles: bm.sampleFiles,
              loadEmbeddedSample: loadExistingEmbedded,
              resolveDefaultSampleUrl: deps.resolveDefaultSampleUrl,
            }),
          loadExistingEmbedded,
        });
        operation.check();
        const currentOut = baked.difficulties.get(currentDiffId);
        if (currentOut) {
          exportBeatmap = currentOut.beatmap;
        }
        midiFiles = baked.files;
        midiExtraSampleFiles = baked.addedSampleFiles;

        const combined: MidiExportReport = {
          totalNotes: 0,
          matchedNotes: 0,
          unmatchedNotes: 0,
          chordsRendered: 0,
          anchorsApplied: 0,
          mountAnchors: 0,
          freeSlotAnchors: 0,
          freeSlotFallbacks: 0,
          skippedSpinners: 0,
          skippedCustomSampleObjects: 0,
          uniqueIndicesUsed: [],
          warnings: [],
        };
        const idxSet = new Set<number>();
        for (const out of baked.difficulties.values()) {
          const r = out.report;
          combined.totalNotes += r.totalNotes;
          combined.matchedNotes += r.matchedNotes;
          combined.unmatchedNotes += r.unmatchedNotes;
          combined.chordsRendered += r.chordsRendered;
          combined.anchorsApplied += r.anchorsApplied;
          combined.mountAnchors += r.mountAnchors;
          combined.freeSlotAnchors += r.freeSlotAnchors;
          combined.freeSlotFallbacks += r.freeSlotFallbacks;
          combined.skippedSpinners += r.skippedSpinners;
          combined.skippedCustomSampleObjects += r.skippedCustomSampleObjects;
          for (const idx of r.uniqueIndicesUsed) idxSet.add(idx);
          for (const w of r.warnings) combined.warnings.push(w);
        }
        combined.uniqueIndicesUsed = [...idxSet].sort((a, b) => a - b);
        if (combined.totalNotes > 0) {
          midiSummary = formatMidiExportSummary(combined);
        }
        if (combined.warnings.length > 0) {
          toast.warning(combined.warnings.join('；'));
        }

        for (const d of siblingStoredList) {
          const bakedDiff = baked.difficulties.get(d.id);
          if (d.stored.kind === 'raw') {
            if (bakedDiff && bakedDiff.report.anchorsApplied > 0) {
              otherDifficulties.push({ kind: 'beatmap', beatmap: bakedDiff.beatmap, sampleMap: {} });
            } else {
              otherDifficulties.push({ kind: 'raw', filename: d.filename, text: d.stored.text });
            }
          } else {
            const bm = bakedDiff ? bakedDiff.beatmap : d.stored.beatmap;
            const otherSampleMap = buildSampleMap(collectReferencedEntryKeys(bm), d.stored.sampleMap);
            otherDifficulties.push({ kind: 'beatmap', beatmap: bm, sampleMap: otherSampleMap });
          }
        }
      } else {
        for (const d of siblingStoredList) {
          if (d.stored.kind === 'raw') {
            otherDifficulties.push({ kind: 'raw', filename: d.filename, text: d.stored.text });
          } else {
            const otherSampleMap = buildSampleMap(collectReferencedEntryKeys(d.stored.beatmap), d.stored.sampleMap);
            otherDifficulties.push({ kind: 'beatmap', beatmap: d.stored.beatmap, sampleMap: otherSampleMap });
          }
        }
      }

      if (pid && set && !deps.isLiveViewerMap?.()) {
        const otherBgs = new Set(otherDifficulties.flatMap((d) => (d.kind === 'beatmap' && d.beatmap.events.background ? [d.beatmap.events.background] : [])));
        for (const name of otherBgs) {
          if (name.toLowerCase() === bgName?.toLowerCase()) continue;
          const b = await assetStore.loadBackgroundFile(pid, name).catch(() => null);
          operation.check();
          if (b) extraBackgrounds.push({ filename: name, bytes: await toBytes(b.blob) });
        }
      }

      operation.check();
      const result = await buildOsz({
          beatmap: exportBeatmap,
          sampleMap,
          audio: audio ? { filename: audio.filename, bytes: await toBytes(audio.blob) } : null,
          background: bg ? { filename: bg.filename, bytes: await toBytes(bg.blob) } : null,
          loadEmbeddedSample: async (filename) => {
            operation.check();
            return midiFiles.get(filename) ?? loadExistingEmbedded(filename);
          },
          resolveDefaultSampleUrl: deps.resolveDefaultSampleUrl,
          mergeCompositeAudio: async (layers, opts) => {
            operation.check();
            if (!midiSampler) throw new Error('音频上下文不可用');
            return mergeExportAudio(midiSampler.audioContext, layers, opts);
          },
          fetchSample: async (url) => { operation.check(); return toBytes(await getAudioBlob(url)); },
          otherDifficulties,
          extraBackgrounds,
          extraFiles,
          extraSampleFiles: midiExtraSampleFiles,
          loadExtraFile: async (filename) => {
            operation.check();
            const blob = pid ? await assetStore.loadExtraFile(pid, filename).catch(() => null) : null;
            operation.check();
            return blob ? toBytes(blob) : null;
          },
        }, operation.controller.signal);
      operation.check();
      const blob = new Blob([result.bytes.slice()], { type: 'application/x-osu-archive' });
      await target.write(blob);
      setExportReport({ filename: target.filename, report: result.report });
      setNotice(
        `已导出：${target.filename}（${result.report.files.length} 个文件，跳过 ${result.report.skipped.length} 项）${
          midiSummary ? ` · ${midiSummary}` : ''
        }`,
      );
      if (midiSummary) toast.success(midiSummary);
    } catch (error) { exportError(error, operation); }
    finally {
      if (progress !== undefined) toast.dismiss(progress);
      operation.finish();
    }
  };

  /** 导出 HitsoundBox 专属 `.hsb` 工程存档（原谱面 + 全部难度 + 音效 + MIDI 多合成器）。 */
  const doExportHsb = async () => {
    const operation = beginExport();
    if (!operation) return;
    let progress: string | number | undefined;
    try {
      const osuName = osuExportFilename(beatmap.data.metadata);
      const baseName = osuName.replace(/\.osu$/i, '').trim() || 'hitsoundbox-project';
      const suggestedName = `${baseName}.hsb`;
      const target = await pickSaveFileTarget({
        suggestedName,
        types: [{ description: 'HitsoundBox 工程存档', accept: { 'application/octet-stream': ['.hsb'] } }],
      });
      if (!target) return;
      operation.check();
      progress = toast.loading('正在打包 .hsb 工程存档…', {
        action: { label: '取消', onClick: () => operation.controller.abort() },
      });
      await deps.waitForLiveAssets?.();
      operation.check();
      if (await deps.flushMidiTrack?.() === false) throw new Error('MIDI 轨道写入失败，无法打包完整 .hsb');
      operation.check();
      const snapshot = structuredClone(beatmap.data);
      const sampleMap = buildSampleMap(collectReferencedEntryKeys(snapshot), sampleMapRef.current);
      const pid = operation.projectId;
      const rawSet = difficultySetRef.current;
      const set = rawSet ? refreshCurrentEntry(structuredClone(rawSet), snapshot) : null;
      const currentDiffId = set?.currentId ?? 'main';
      const viewer = deps.isLiveViewerMap?.();
      const fallbackAssets = deps.getLiveViewerAssets?.() ?? null;

      const readAsset = async <T>(label: string, read: Promise<T>): Promise<T> => {
        try {
          return await read;
        } catch (error) {
          throw new Error(`${label}读取失败：${error instanceof Error ? error.message : String(error)}`);
        }
      };
      const toArchiveBlob = async (filename: string, blob: Blob): Promise<HsbArchiveBlob> => {
        operation.check();
        const bytes = new Uint8Array(await readAsset(filename, blob.arrayBuffer()));
        operation.check();
        return { filename, mime: blob.type || 'application/octet-stream', bytes };
      };

      const [storedAudio, storedMainBg] = await Promise.all([
        pid ? readAsset('音频', assetStore.loadAudio(pid)) : null,
        pid ? readAsset('主背景', assetStore.loadBackground(pid)) : null,
      ]);
      const audioSrc = storedAudio ?? fallbackAssets?.audio;
      if (!audioSrc && snapshot.general.audioFilename.trim()) {
        throw new Error(`缺少音频「${snapshot.general.audioFilename}」，无法打包完整 .hsb`);
      }
      const audio = audioSrc ? await toArchiveBlob(audioSrc.filename, audioSrc.blob) : null;
      const bgName = snapshot.events.background?.trim();
      const currentBg = bgName && pid
        ? await readAsset('背景', resolveStoredBackground(assetStore, pid, bgName, true))
        : null;
      const resolvedBg = currentBg ?? matchingLiveBackground(fallbackAssets, bgName);
      if (bgName && !resolvedBg) throw new Error(`缺少背景「${bgName}」，无法打包完整 .hsb`);
      const bgSrc = storedMainBg ?? (bgName ? resolvedBg : null);
      const background = bgSrc ? await toArchiveBlob(bgSrc.filename, bgSrc.blob) : null;

      const backgroundFiles: HsbArchiveBlob[] = [];
      const bgFileList = pid && !viewer ? await readAsset('背景列表', assetStore.listBackgroundFiles(pid)) : [];
      for (const f of bgFileList) {
        backgroundFiles.push(await toArchiveBlob(f.filename, f.blob));
      }
      if (bgName && resolvedBg && bgSrc?.filename !== resolvedBg.filename &&
          !backgroundFiles.some(f => f.filename === resolvedBg.filename)) {
        backgroundFiles.push(await toArchiveBlob(resolvedBg.filename, resolvedBg.blob));
      }

      const difficulties: StoredProjectAssets['difficulties'] = [];
      const midiTracks: Record<string, MidiTrack> = {};
      const liveMidi = deps.getMidiTrack?.();
      if (liveMidi) {
        midiTracks[currentDiffId] = liveMidi;
      } else {
        const key = midiTrackKey(pid ?? 'scratch', currentDiffId);
        const storedMidi = key ? await readAsset('MIDI 轨道', loadMidiTrack(key)) : null;
        if (storedMidi) midiTracks[currentDiffId] = storedMidi;
      }

      if (pid && set && !viewer) {
        for (const e of set.entries) {
          if (e.id === currentDiffId) continue;
          const storedDiff = await assetStore.loadDifficulty(pid, e.id);
          operation.check();
          if (!storedDiff) {
            throw new Error(`本地存档缺少难度「${e.version}」，无法打包完整 .hsb`);
          }
          difficulties.push({ id: e.id, stored: storedDiff });
          const key = midiTrackKey(pid, e.id);
          const storedMidi = key ? await loadMidiTrack(key) : null;
          if (storedMidi) {
            midiTracks[e.id] = storedMidi;
          }
        }
      } else if (set) {
        // The archive must declare exactly the difficulties it can restore.
        const current = set.entries.find(entry => entry.id === currentDiffId);
        if (!current) throw new Error('当前难度不在谱面集中，无法打包 .hsb');
        set.entries = [current];
      }

      const embeddedSamples: HsbArchiveBlob[] = [];
      const storedNames = pid && !viewer ? await readAsset('内嵌音效列表', assetStore.listEmbeddedSamples(pid)) : [];
      const storedSet = new Set(storedNames);
      const storedByKey = new Map<string, string>();
      for (const name of storedNames) storedByKey.set(samplePathKey(name), name);
      const fallbackSamples = fallbackAssets?.listEmbeddedSamples?.() ?? [];
      const fallbackByKey = new Map(fallbackSamples.map(({ filename }) => [samplePathKey(filename), filename]));
      const embeddedByKey = new Map<string, string>();
      const includeReferences = (files: typeof snapshot.sampleFiles) => {
        for (const filename of Object.values(files ?? {}).flatMap(collectEmbeddedFilenames)) {
          const key = samplePathKey(filename);
          if (embeddedByKey.has(key)) continue;
          const fallbackName = fallbackByKey.get(key);
          const exact = storedSet.has(filename) || fallbackName === filename ||
            (!fallbackName && fallbackAssets?.getExactEmbeddedSample?.(filename));
          embeddedByKey.set(key, exact ? filename : (storedByKey.get(key) ?? fallbackName ?? filename));
        }
      };
      includeReferences(snapshot.sampleFiles);
      for (const name of storedNames) {
        if (fallbackAssets?.isRemovedEmbeddedSample?.(name)) continue;
        const key = samplePathKey(name);
        if (!embeddedByKey.has(key)) embeddedByKey.set(key, name);
      }
      if (!viewer) {
        for (const [key, name] of fallbackByKey) {
          if (!embeddedByKey.has(key)) embeddedByKey.set(key, name);
        }
      }
      for (const name of embeddedByKey.values()) {
        const blob = await resolveEmbeddedSample(fallbackAssets, name, () =>
          pid && !fallbackAssets?.isRemovedEmbeddedSample?.(name)
            ? readAsset(`内嵌音效「${name}」`, assetStore.loadEmbeddedSample(pid, name)) : null);
        if (!blob) throw new Error(`缺少内嵌音效「${name}」，无法打包完整 .hsb`);
        embeddedSamples.push(await toArchiveBlob(name, blob));
      }

      const extraFiles: HsbArchiveBlob[] = [];
      const extraNames: string[] = [];
      const extraCandidates = new Set<string>([
        ...extraFilesRef.current,
        ...(pid && !viewer ? await readAsset('附带文件列表', assetStore.listExtraFiles(pid)) : []),
      ]);
      for (const name of extraCandidates) {
        const blob = pid ? await readAsset(name, assetStore.loadExtraFile(pid, name)) : null;
        if (blob) {
          extraNames.push(name);
          extraFiles.push(await toArchiveBlob(name, blob));
        }
      }

      const customMidiMap = new Map<string, MidiCustomSample>();
      for (const track of Object.values(midiTracks)) {
        for (const ch of resolveMidiChannels(track)) {
          if (ch.timbre === 'custom' && ch.customSample && !customMidiMap.has(ch.customSample.id)) {
            customMidiMap.set(ch.customSample.id, ch.customSample);
          }
        }
      }
      const customMidiSamples: HsbCustomMidiSample[] = [];
      for (const sample of customMidiMap.values()) {
        const stored = await readAsset('自定义 MIDI 音色', loadCustomMidiSample(sample.id));
        if (stored && stored.bytes.byteLength > 0) {
          customMidiSamples.push({
            id: sample.id,
            filename: stored.name || sample.name,
            mime: stored.mime || sample.mime || 'audio/wav',
            bytes: stored.bytes,
          });
          continue;
        }
        if (sample.source === 'library' && sample.entryKey) {
          const url = entryKeyUrl(sample.entryKey);
          if (url) {
            const blob = await readAsset('自定义 MIDI 音频', getAudioBlob(url, { maxBytes: 20 * 1024 * 1024 }));
            operation.check();
            if (blob) {
              const bytes = new Uint8Array(await blob.arrayBuffer());
              if (bytes.byteLength > 0) {
                customMidiSamples.push({
                  id: sample.id,
                  filename: sample.name,
                  mime: blob.type || sample.mime || 'audio/wav',
                  bytes,
                });
                continue;
              }
            }
          }
        }
        throw new Error(`找不到自定义 MIDI 音色「${sample.name}」的音频数据，无法打包完整 .hsb`);
      }

      const projectFile: EditorProjectFile = {
        ...createProjectFile({
          beatmap: snapshot,
          formatVersion: deps.getFormatVersion?.() ?? 14,
          sampleMap,
          audioRef: audio ? { filename: audio.filename } : null,
          embeddedSamples: embeddedSamples.map((b) => b.filename),
          difficultySet: set,
        }),
        extraFiles: extraNames,
      };

      const bytes = await packHsbProject({
        project: projectFile,
        midiTracks,
        customMidiSamples,
        audio,
        background,
        backgroundFiles,
        embeddedSamples,
        extraFiles,
        difficulties,
      });
      operation.check();

      const blob = new Blob([bytes.slice()], { type: 'application/octet-stream' });
      await target.write(blob);

      setNotice(`已导出专属存档：${target.filename}`);
      toast.success(`已导出 .hsb：${target.filename}`);
    } catch (error) { exportError(error, operation); }
    finally {
      if (progress !== undefined) toast.dismiss(progress);
      operation.finish();
    }
  };

  /** 导入 HitsoundBox 专属 `.hsb` 工程存档，原子写入本地库并恢复谱面与全部多合成器 MIDI 轨道。 */
  const doImportHsb = async (file: File): Promise<BeatmapLinkImportResult> => {
    unpackController.current?.abort();
    pendingDifficultyCancel.current?.();
    const serial = ++importSerial.current;
    const isCurrent = () => alive.current && serial === importSerial.current;
    if (!isCurrent()) return 'cancelled';
    if ((history.dirty || deps.isMidiDirty?.()) && !await confirmReplacement('当前有未保存的改动，导入 .hsb 存档将替换当前谱面。继续导入？', isCurrent)) {
      return 'cancelled';
    }

    const previousPid = projectIdRef.current;
    let changed = false;
    const unsubscribeModel = beatmap.subscribeChanges(() => { changed = true; });
    const unsubscribeHistory = history.subscribe(() => { changed = true; });
    const owns = () => isCurrent() && !changed && projectIdRef.current === previousPid;
    const releaseSamples: (() => void)[] = [];
    const progress = toast.loading('正在解包 .hsb 工程存档…');
    try {
      if (file.size > HSB_MAX_BYTES) {
        throw new Error('.hsb 文件超过 128 MiB 导入上限');
      }
      const rawBytes = new Uint8Array(await file.arrayBuffer());
      if (!owns()) return 'cancelled';

      const bundle = await unpackHsbProject<EditorProjectFile>(rawBytes);
      if (!owns()) return 'cancelled';
      for (const sample of bundle.customMidiSamples ?? []) releaseSamples.push(retainCustomSample(sample.id));
      const parsedProject = parseProjectFile(JSON.stringify(bundle.project));
      if (
        bundle.embeddedSamples.length > 0 &&
        (!parsedProject.difficultySet || parsedProject.difficultySet.entries.length <= 1)
      ) {
        const reconciledFiles = Object.assign(
          Object.create(null),
          parsedProject.beatmap.sampleFiles,
        ) as typeof parsedProject.beatmap.sampleFiles;
        const excludeFilenames = parsedProject.beatmap.hitObjects
          .map((o) => o.hitSample.rawFilename)
          .filter((n): n is string => Boolean(n));
        if (
          reconcileUnlinkedEmbeddedSampleFiles(
            reconciledFiles,
            bundle.embeddedSamples.map((b) => b.filename),
            {
              excludeFilenames,
              excludeSlotKeys: parsedProject.beatmap.unmountedSampleKeys,
              excludeIndices: collectReferencedSampleIndices(parsedProject.beatmap),
            },
          )
        ) {
          parsedProject.beatmap = { ...parsedProject.beatmap, sampleFiles: reconciledFiles };
        }
      }

      if (bundle.audio) {
        await assertOszAudioWithinBudget(bundle.audio.bytes, player.audioContext?.sampleRate ?? 48000);
        if (!owns()) return 'cancelled';
      }

      const now = Date.now();
      const pid = `p_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const toStoredBlob = (b: HsbArchiveBlob) => ({
        filename: b.filename,
        blob: new Blob([b.bytes.slice()], { type: b.mime || 'application/octet-stream' }),
      });

      const preparedAudio = bundle.audio ? await player.prepareAudio(u8ToArrayBuffer(bundle.audio.bytes)) : null;
      if (!owns()) return 'cancelled';

      const record: StoredProject = {
        id: pid,
        version: parsedProject.version,
        name: parsedProject.name,
        beatmap: parsedProject.beatmap,
        formatVersion: parsedProject.formatVersion,
        sampleMap: parsedProject.sampleMap,
        difficultySet: parsedProject.difficultySet,
        audioRef: bundle.audio ? { filename: bundle.audio.filename } : null,
        embeddedSamples: bundle.embeddedSamples.map((b) => b.filename),
        extraFiles: bundle.extraFiles.map((b) => b.filename),
        createdAt: parsedProject.createdAt || now,
        updatedAt: now,
        unsavedChanges: false,
        neverSaved: true,
      };
      const assets: StoredProjectAssets = {
        audio: bundle.audio ? toStoredBlob(bundle.audio) : null,
        background: bundle.background ? toStoredBlob(bundle.background) : null,
        backgroundFiles: bundle.backgroundFiles.map(toStoredBlob),
        embeddedSamples: bundle.embeddedSamples.map(toStoredBlob),
        difficulties: bundle.difficulties.map((d) => ({ id: d.id, stored: d.stored as StoredDifficulty })),
        extraFiles: bundle.extraFiles.map(toStoredBlob),
      };

      let committedPid: string | null = null;
      const cleanupCommitted = async () => {
        if (!committedPid) return;
        const target = committedPid;
        committedPid = null;
        await projectStore.delete(target).catch(() => {});
        await assetStore.deleteAllFor(target).catch(() => {});
        await deleteMidiTracksByPrefix(target, false).catch(() => {});
      };
      const claims = new Map<string, Awaited<ReturnType<typeof importCustomMidiSample>>>();
      const reserved = new Set(bundle.customMidiSamples?.map(sample => sample.id));
      try {
        for (const custom of bundle.customMidiSamples ?? []) {
          const claim = await importCustomMidiSample({
            id: custom.id, bytes: custom.bytes, mime: custom.mime, name: custom.filename,
          }, reserved);
          claims.set(custom.id, claim);
          if (claim.created) deps.getMidiSampler?.()?.invalidateCustomSample(claim.id);
          reserved.add(claim.id);
          if (!owns()) return 'cancelled';
        }
        await projectStore.replaceWithAssets(record, assets);
        committedPid = pid;
        if (!owns()) {
          await cleanupCommitted();
          return 'cancelled';
        }
        for (const [diffId, track] of Object.entries(bundle.midiTracks)) {
          for (const { customSample } of track.channels ?? []) {
            if (customSample) customSample.id = claims.get(customSample.id)?.id ?? customSample.id;
          }
          const key = midiTrackKey(pid, diffId);
          if (key) await saveMidiTrack(key, track);
          if (!owns()) {
            await cleanupCommitted();
            return 'cancelled';
          }
        }
      } catch (err) {
        await cleanupCommitted();
        throw err;
      } finally {
        const created = new Set<string>();
        for (const claim of claims.values()) {
          claim.release();
          if (claim.created) created.add(claim.id);
        }
        if (!committedPid && created.size) {
          releaseSamples.splice(0).forEach(release => release());
          await pruneUnreferencedCustomMidiSamples(undefined, created);
        }
      }

      unsubscribeModel();
      unsubscribeHistory();
      deps.onLocalProjectLoaded?.();
      deps.onMirrorOriginLoaded?.(null);
      if (preparedAudio) player.loadBuffer(preparedAudio);
      else player.unload();
      setTrackName(bundle.audio?.filename ?? null);
      projectIdRef.current = pid;
      createdAtRef.current = record.createdAt;
      setBackgroundBlob(assets.background?.blob ?? null);

      clearEmbeddedSamples();
      for (const f of assets.embeddedSamples) {
        addEmbeddedSample(f.filename, f.blob);
      }
      extraFilesRef.current = [...(record.extraFiles ?? [])];
      setDifficultySet(parsedProject.difficultySet ? structuredClone(parsedProject.difficultySet) : null);
      sampleMapRef.current = { ...parsedProject.sampleMap };
      applyBeatmapData(parsedProject.beatmap, parsedProject.formatVersion);
      deps.onLocalPersisted?.(record);
      setCurrentProjectId(pid);

      const midiCount = Object.keys(bundle.midiTracks).length;
      setNotice(`已恢复 .hsb 存档：${record.name}${midiCount > 0 ? `（含 ${midiCount} 组 MIDI 轨道）` : ''}`);
      toast.success(`已导入 .hsb 存档：${record.name}`);
      return 'loaded';
    } catch (error) {
      if (!owns()) return 'cancelled';
      const msg = error instanceof Error ? error.message : String(error);
      toast.error(`.hsb 导入失败：${msg}`);
      setNotice(`.hsb 导入失败：${msg}`);
      return 'failed';
    } finally {
      releaseSamples.forEach(release => release());
      toast.dismiss(progress);
      unsubscribeModel();
      unsubscribeHistory();
    }
  };

  /** DEV fixture 导入（走与文件选择相同的 doImportOsu/doImportOsz 路径）。 */
  const importDevFixture = import.meta.env.DEV ? (entry: { label: string; url: string }) => {
    void (async () => {
      try {
        const resp = await fetch(entry.url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const blob = await resp.blob();
        const name = entry.url.split('/').pop() ?? entry.label;
        if (name.toLowerCase().endsWith('.osz')) {
          await doImportOsz(new File([blob], name));
        } else {
          await doImportOsu(new File([await blob.text()], name));
        }
      } catch (err) {
        toast.error(`fixture 导入失败：${String(err)}`);
      }
    })();
  } : undefined;

  const loadDemoTrack = import.meta.env.DEV ? async () => {
    try {
      const buffer = await renderMetronomeTrack();
      player.loadBuffer(buffer);
      setTrackName('演示节拍器 120 BPM（2 分钟）');
    } catch (err) {
      toast.error(`演示音轨生成失败：${String(err)}`);
    }
  } : undefined;

  const loadLocalFile = import.meta.env.DEV ? async (file: File) => {
    try {
      await player.load(await file.arrayBuffer());
      setTrackName(file.name);
    } catch {
      toast.error('音频解码失败');
    }
  } : undefined;

  return {
    doCreateBeatmapFromAudio,
    doImportOsu,
    doExportOsu,
    doImportOsz,
    runImportOsz,
    doExportOsz,
    doImportHsb,
    doExportHsb,
    ...(import.meta.env.DEV ? { importDevFixture, loadDemoTrack, loadLocalFile } : {}),
  };
}
