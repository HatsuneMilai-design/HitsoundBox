import type { Dispatch, DragEvent as ReactDragEvent, MutableRefObject, SetStateAction } from 'react';
import { toast } from 'sonner';
import { emitMascotSoundEvent } from '../lib/mascotEditorBridge';
import type { EditorBeatmap } from './beatmap/editorBeatmap';
import type { BeatmapSampleSource, EditorBeatmapData, HitObject, SampleSetName } from './beatmap/types';
import type { EditorCommand } from './history/commands';
import type { EditorHistory } from './history/history';
import {
  SOUND_ENTRY_DRAG_TYPE,
  addEmbeddedSampleFileOps,
  decodeSoundEntryDrag,
  guessSampleTarget,
  previewSampleFileName,
  suggestSampleIndex,
} from './hitsound/addSample';
import { sampleFileKey, type BeatmapSampleName } from './hitsound/beatmapSamples';
import { collectEmbeddedFilenames } from './hitsound/compositeSamples';
import { applyDraggedSample } from './hitsound/sampleIndexOps';
import { applyOpsAsTransaction } from './hitsound/soundEditOps';
import { classifyEditorDroppedFiles } from './import/createFromAudio';

export interface AddSampleDialogStateLike {
  entryKey: string;
  entryName: string;
  bank: SampleSetName;
  name: BeatmapSampleName;
  index: number;
  applyToSelection: boolean;
  localFile?: File;
  localUrl?: string;
}

export type SampleDragSourceLike =
  | { kind: 'cell-key'; sourceKey: string }
  | { kind: 'composite-layer'; sourceKey: string; layerIndex: number; label?: string; expectedSource?: BeatmapSampleSource }
  | { kind: 'stashed'; stashId: string; originKey: string; source: BeatmapSampleSource; label?: string }
  | { kind: 'library'; entryKey: string };

export type SampleTransferModeLike = 'move' | 'copy';
export type SampleTransferActionLike = 'replace' | 'combine';
export type SampleTransferTargetLike =
  | { kind: 'cell'; bank: SampleSetName; name: BeatmapSampleName; index: number }
  | { kind: 'group'; index: number };

export interface SampleTransferPlanLike {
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
}

export interface StashedSampleEntryLike {
  id: string;
}

export interface SampleDragAndAddHelpersLike {
  readonly beatmapSampleDragType: string;
  editorInputBlocked: () => boolean;
  describeIndexApply: (applied: ReturnType<typeof applyDraggedSample>) => string;
  formatEmbeddedDisplayFilename: (filename: string) => string;
  resolveSampleTransferTarget: (sourceKey: string, target: SampleTransferTargetLike, allowSameKey?: boolean) => string | null;
  buildCollisionSafeTransferredFilename: (
    dstKey: string,
    sourceFilename: string,
    data: EditorBeatmapData,
    extraUsedFilenames?: readonly string[],
  ) => string;
  buildCompositeTransferOps: (
    data: EditorBeatmapData,
    source: SampleDragSourceLike,
    target: SampleTransferTargetLike,
    mode: SampleTransferModeLike,
    action: SampleTransferActionLike,
    extraUsedFilenames?: readonly string[],
  ) => SampleTransferPlanLike | null;
}

export interface UseSampleDragAndAddParams<TStash extends StashedSampleEntryLike> {
  beatmap: EditorBeatmap;
  history: EditorHistory;
  helpers: SampleDragAndAddHelpersLike;
  sampleCache: { forget(url: string): void };
  rootRef: MutableRefObject<HTMLElement | null>;
  linkImportBusyRef: MutableRefObject<boolean>;
  receivedBusy: boolean;
  dragOverEditor: boolean;
  setDragOverEditor: (next: boolean) => void;
  dragOverFile: boolean;
  setDragOverFile: (next: boolean) => void;
  liveReadOnlyRef: MutableRefObject<boolean>;
  liveReadOnlyMessage: () => string;
  embeddedEditBusy: MutableRefObject<boolean>;
  embeddedNamesRef: MutableRefObject<string[]>;
  stashedSamplesRef: MutableRefObject<TStash[]>;
  collectStashedEmbeddedNames: (excludeStashId?: string) => string[];
  makeStashCommand: (key: string, source: BeatmapSampleSource) => EditorCommand;
  makeUnstashCommand: (entry: TStash) => EditorCommand;
  selectedObjects: () => HitObject[];
  addSampleDialog: AddSampleDialogStateLike | null;
  setAddSampleDialog: Dispatch<SetStateAction<AddSampleDialogStateLike | null>>;
  addSampleDialogSerialRef: MutableRefObject<number>;
  addSampleLocalUrlRef: MutableRefObject<string | null>;
  fetchLibrarySampleBlob: (entryKey: string) => Promise<Blob>;
  runEmbeddedEdit: (
    label: string,
    dstKey: string,
    requestedName: string,
    input: { sourceKey?: string; sourceFilename?: string; removeSourceFilename?: string }
      | { localFile: Blob }
      | { loadBlob: () => Promise<Blob>; isValid?: () => boolean },
    commit: (bytes: EditorCommand) => void,
  ) => void;
  getCreatorName: () => string;
  doImportHsb: (file: File) => Promise<unknown> | void;
  doImportOsz: (file: File) => Promise<unknown> | void;
  doImportOsu: (file: File) => Promise<unknown> | void;
  doCreateBeatmapFromAudio: (
    audioFile: File,
    options: { backgroundFile?: File; creator: string; onCreated: () => void },
  ) => Promise<unknown> | void;
  handleDropBackgroundImage: (file: File) => Promise<unknown> | void;
  onAudioBeatmapCreated: () => void;
  onImportSkinFile: (file: File) => void;
}

export function useSampleDragAndAdd<TStash extends StashedSampleEntryLike>({
  beatmap,
  history,
  helpers,
  sampleCache,
  rootRef,
  linkImportBusyRef,
  receivedBusy,
  dragOverEditor,
  setDragOverEditor,
  dragOverFile,
  setDragOverFile,
  liveReadOnlyRef,
  liveReadOnlyMessage,
  embeddedEditBusy,
  embeddedNamesRef,
  stashedSamplesRef,
  collectStashedEmbeddedNames,
  makeStashCommand,
  makeUnstashCommand,
  selectedObjects,
  addSampleDialog,
  setAddSampleDialog,
  addSampleDialogSerialRef,
  addSampleLocalUrlRef,
  fetchLibrarySampleBlob,
  runEmbeddedEdit,
  getCreatorName,
  doImportHsb,
  doImportOsz,
  doImportOsu,
  doCreateBeatmapFromAudio,
  handleDropBackgroundImage,
  onAudioBeatmapCreated,
  onImportSkinFile,
}: UseSampleDragAndAddParams<TStash>) {
  const isSoundEntryDrag = (e: ReactDragEvent) => e.dataTransfer.types.includes(SOUND_ENTRY_DRAG_TYPE);
  const isBeatmapSampleDrag = (e: ReactDragEvent) => e.dataTransfer.types.includes(helpers.beatmapSampleDragType);
  const isExternalFileDrag = (e: ReactDragEvent) =>
    !isSoundEntryDrag(e) && !isBeatmapSampleDrag(e) && (Array.from(e.dataTransfer.types).includes('Files') || e.dataTransfer.files.length > 0);
  const isOverLibrary = (e: ReactDragEvent) =>
    (e.target as Element | null)?.closest?.('[data-sound-library], [data-panel-card="sounds"]') != null;
  const isOverMidiRoll = (e: ReactDragEvent) =>
    (e.target as Element | null)?.closest?.('[data-testid="midi-piano-roll"]') != null;

  const onEditorDragOver = (e: ReactDragEvent) => {
    if (isBeatmapSampleDrag(e)) {
      if (dragOverEditor) setDragOverEditor(false);
      if (dragOverFile) setDragOverFile(false);
      return;
    }
    if (isOverMidiRoll(e)) {
      if (dragOverEditor) setDragOverEditor(false);
      if (dragOverFile) setDragOverFile(false);
      return;
    }
    if (isExternalFileDrag(e)) {
      e.preventDefault();
      if (dragOverEditor) setDragOverEditor(false);
      if (linkImportBusyRef.current || receivedBusy || helpers.editorInputBlocked()) {
        e.dataTransfer.dropEffect = 'none';
        if (dragOverFile) setDragOverFile(false);
        return;
      }
      e.dataTransfer.dropEffect = 'copy';
      if (!dragOverFile) setDragOverFile(true);
      return;
    }
    if (linkImportBusyRef.current) return;
    if (!isSoundEntryDrag(e) || isOverLibrary(e)) {
      if (dragOverEditor && isOverLibrary(e)) setDragOverEditor(false);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!dragOverEditor) setDragOverEditor(true);
  };

  const onEditorDragLeave = (e: ReactDragEvent) => {
    if (!rootRef.current?.contains(e.relatedTarget as Node | null)) {
      setDragOverEditor(false);
      setDragOverFile(false);
    }
  };

  const replaceAddSampleDialog = (next: AddSampleDialogStateLike | null) => {
    addSampleDialogSerialRef.current++;
    const old = addSampleLocalUrlRef.current;
    addSampleLocalUrlRef.current = next?.localUrl ?? null;
    if (old && old !== addSampleLocalUrlRef.current) {
      sampleCache.forget(old);
      URL.revokeObjectURL(old);
    }
    setAddSampleDialog(next);
  };

  const openAddSample = (entryKeyValue: string, entryName: string) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    emitMascotSoundEvent({ name: entryName, action: 'add' });
    const guess = guessSampleTarget(entryName);
    replaceAddSampleDialog({
      entryKey: entryKeyValue,
      entryName,
      ...guess,
      index: suggestSampleIndex(beatmap.data.sampleFiles, guess.bank, guess.name),
      applyToSelection: selectedObjects().length > 0,
    });
  };

  const doTransferSample = (
    source: SampleDragSourceLike,
    target: SampleTransferTargetLike,
    mode: SampleTransferModeLike,
    action: SampleTransferActionLike,
  ) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    if (embeddedEditBusy.current || history.readOnly) return;
    const stashed = source.kind === 'stashed'
      ? stashedSamplesRef.current.find(entry => entry.id === source.stashId)
      : undefined;
    if (source.kind === 'stashed' && !stashed) return;
    const movingStash = mode === 'move' ? stashed : undefined;
    const extraUsedFilenames = collectStashedEmbeddedNames(movingStash?.id);
    if (source.kind === 'library') extraUsedFilenames.push(...embeddedNamesRef.current);
    if (action === 'replace') {
      const originKey = source.kind === 'stashed' ? source.originKey : 'sourceKey' in source ? source.sourceKey : '';
      const dstKey = helpers.resolveSampleTransferTarget(originKey, target, true);
      const prev = dstKey && beatmap.data.sampleFiles[dstKey];
      if (prev) extraUsedFilenames.push(...collectEmbeddedFilenames(prev));
    }
    const plan = helpers.buildCompositeTransferOps(beatmap.data, source, target, mode, action, extraUsedFilenames);
    if (!plan) return;
    if (plan.ops.length === 0) {
      if (plan.truncated) toast.warning('单个组合音效最多叠加 8 个音效');
      return;
    }
    const txLabel = plan.combined ? '叠加组合音效' : mode === 'copy' ? '复制谱面音效' : '转移谱面音效';
    const commitPlan = (activePlan: typeof plan) => {
      const stashOps: EditorCommand[] = [];
      if (activePlan.replacedSource) stashOps.push(makeStashCommand(activePlan.dstKey, activePlan.replacedSource));
      if (movingStash) stashOps.push(makeUnstashCommand(movingStash));
      applyOpsAsTransaction(history, txLabel, [...activePlan.ops, ...stashOps]);
      if (activePlan.truncated) {
        toast.warning('单个组合音效最多叠加 8 个音效');
      } else if (activePlan.combined && activePlan.nextSource.kind === 'composite') {
        toast.success(`已叠加为 ${activePlan.nextSource.layers.length} 层组合音效：${activePlan.dstKey}（Ctrl+Z 撤销）`);
      } else {
        const targetLabel = activePlan.nextSource.kind === 'embedded'
          ? helpers.formatEmbeddedDisplayFilename(activePlan.nextSource.filename)
          : activePlan.dstKey;
        const actionLabel = mode === 'copy' ? '复制' : activePlan.replaced ? '替换' : '转移';
        toast.success(`已${actionLabel}为 ${targetLabel}（Ctrl+Z 撤销）`);
      }
    };
    if (plan.needsLibraryEntryKey && plan.libraryEmbeddedFilename) {
      runEmbeddedEdit(txLabel, plan.dstKey, plan.libraryEmbeddedFilename, {
        loadBlob: () => fetchLibrarySampleBlob(plan.needsLibraryEntryKey!),
      }, bytes => {
        commitPlan({ ...plan, ops: [bytes, ...plan.ops] });
      });
      return;
    }
    if ((!plan.needsEmbeddedCopyFromKey && !plan.needsEmbeddedCopyFromFilename) || plan.nextSource.kind !== 'embedded') {
      commitPlan(plan);
      return;
    }
    runEmbeddedEdit(txLabel, plan.dstKey, plan.nextSource.filename, {
      ...(plan.needsEmbeddedCopyFromKey ? { sourceKey: plan.needsEmbeddedCopyFromKey } : {}),
      ...(plan.needsEmbeddedCopyFromFilename ? { sourceFilename: plan.needsEmbeddedCopyFromFilename } : {}),
      ...(plan.deleteEmbeddedSourceFilename ? { removeSourceFilename: plan.deleteEmbeddedSourceFilename } : {}),
    }, bytes => {
      commitPlan({ ...plan, ops: [bytes, ...plan.ops] });
    });
  };

  const doTransferSampleFile = (sourceKey: string, target: SampleTransferTargetLike, mode: SampleTransferModeLike) =>
    doTransferSample({ kind: 'cell-key', sourceKey }, target, mode, 'replace');

  const doImportLocalSample = (file: File) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    if (!/\.(wav|ogg)$/i.test(file.name)) {
      toast.error('只支持 .wav / .ogg 音效文件（.mp3 仅用于音乐主音轨）');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      toast.error('音效文件不能超过 20 MiB');
      return;
    }
    const guess = guessSampleTarget(file.name);
    replaceAddSampleDialog({
      entryKey: `local|${file.name}`,
      entryName: file.name,
      ...guess,
      index: suggestSampleIndex(beatmap.data.sampleFiles, guess.bank, guess.name),
      applyToSelection: selectedObjects().length > 0,
      localFile: file,
      localUrl: URL.createObjectURL(file),
    });
  };

  const onEditorDrop = (e: ReactDragEvent) => {
    setDragOverEditor(false);
    setDragOverFile(false);
    if (isExternalFileDrag(e)) {
      e.preventDefault();
      e.stopPropagation();
      if (helpers.editorInputBlocked()) return;
      if (linkImportBusyRef.current || receivedBusy) {
        toast.info('正在加载谱面，请稍等');
        return;
      }
      const files = Array.from(e.dataTransfer.files);
      const classified = classifyEditorDroppedFiles(files);
      switch (classified.kind) {
        case 'hsb': void doImportHsb(classified.file); return;
        case 'osz': void doImportOsz(classified.file); return;
        case 'osu': void doImportOsu(classified.file); return;
        case 'new-beatmap-audio':
          if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
          if (classified.rejectedImageFile) toast.warning('背景图片仅支持 .jpg / .jpeg 格式，已跳过非 JPG 图片');
          void doCreateBeatmapFromAudio(classified.audioFile, {
            backgroundFile: classified.imageFile,
            creator: getCreatorName(),
            onCreated: onAudioBeatmapCreated,
          });
          return;
        case 'background-image': void handleDropBackgroundImage(classified.imageFile); return;
        case 'unsupported-background-image':
          toast.error('背景图片仅支持 .jpg / .jpeg 格式（osu! 官方要求：160×120 ~ 2560×1440，≤ 2.5 MB）');
          return;
        case 'local-sample': doImportLocalSample(classified.sampleFile); return;
        case 'skin':
          onImportSkinFile(classified.skinFile);
          return;
      }
      const hasDir = Array.from(e.dataTransfer.items ?? []).some((item) => {
        const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => { isDirectory?: boolean } | null }).webkitGetAsEntry?.();
        return Boolean(entry?.isDirectory);
      });
      if (hasDir) {
        toast.info('暂不支持直接拖入文件夹；请拖入 .osz / .osu 文件，或在「自定义皮肤 → osu! 本地皮肤」中选择文件夹');
        return;
      }
      if (files.length > 0) toast.error('请拖入 .osz / .osu / .hsb 谱面、.mp3 音乐（新建图谱）、.jpg 背景图、.wav / .ogg 音效或 .osk 皮肤文件');
      return;
    }
    if (linkImportBusyRef.current) return;
    if (!isSoundEntryDrag(e) || isOverLibrary(e)) return;
    e.preventDefault();
    const payload = decodeSoundEntryDrag(e.dataTransfer.getData(SOUND_ENTRY_DRAG_TYPE));
    if (!payload) return;
    openAddSample(payload.entryKey, payload.name);
  };

  const onAddSampleChange = (
    patch: Partial<Pick<AddSampleDialogStateLike, 'bank' | 'name' | 'index' | 'applyToSelection'>>,
  ) => {
    setAddSampleDialog((cur) => {
      if (!cur) return cur;
      const next = { ...cur, ...patch };
      if ((patch.bank !== undefined || patch.name !== undefined) && patch.index === undefined) {
        next.index = suggestSampleIndex(beatmap.data.sampleFiles, next.bank, next.name);
      }
      return next;
    });
  };

  const doConfirmAddSample = () => {
    const d = addSampleDialog;
    if (!d || embeddedEditBusy.current) return;
    if (d.localFile) {
      const key = sampleFileKey(d.bank, d.name, d.index);
      const rawFilename = previewSampleFileName(d.bank, d.name, d.index, `local|${d.localFile.name}`);
      const prev = beatmap.data.sampleFiles[key] ?? null;
      const filename = helpers.buildCollisionSafeTransferredFilename(key, rawFilename, beatmap.data, [
        ...embeddedNamesRef.current, ...collectStashedEmbeddedNames(), ...(prev ? collectEmbeddedFilenames(prev) : []),
      ]);
      const { ops } = addEmbeddedSampleFileOps(beatmap.data, d.bank, d.name, d.index, filename);
      const targets = d.applyToSelection ? selectedObjects() : [];
      runEmbeddedEdit('导入本机音效', key, filename, { localFile: d.localFile }, bytes => {
        let applied: ReturnType<typeof applyDraggedSample> | null = null;
        history.begin('导入本机音效');
        try {
          history.executeBatch([bytes, ...ops, ...(prev ? [makeStashCommand(key, prev)] : [])]);
          applied = targets.length > 0 ? applyDraggedSample(history, beatmap, targets, d.bank, d.name, d.index) : null;
        } finally {
          history.end();
        }
        replaceAddSampleDialog(null);
        const displayFilename = helpers.formatEmbeddedDisplayFilename(filename);
        toast.success(
          applied
            ? `已导入 ${displayFilename} 并应用到 ${targets.length} 个物件${helpers.describeIndexApply(applied)}（Ctrl+Z 撤销）`
            : `已导入谱面音效组：${displayFilename}（Ctrl+Z 撤销）`,
        );
      });
      return;
    }
    const key = sampleFileKey(d.bank, d.name, d.index);
    const rawFilename = previewSampleFileName(d.bank, d.name, d.index, d.entryKey);
    const prev = beatmap.data.sampleFiles[key] ?? null;
    const filename = helpers.buildCollisionSafeTransferredFilename(key, rawFilename, beatmap.data, [
      ...embeddedNamesRef.current, ...collectStashedEmbeddedNames(), ...(prev ? collectEmbeddedFilenames(prev) : []),
    ]);
    const { ops } = addEmbeddedSampleFileOps(beatmap.data, d.bank, d.name, d.index, filename);
    const targets = d.applyToSelection ? selectedObjects() : [];
    const dialogSerial = addSampleDialogSerialRef.current;
    runEmbeddedEdit('加入谱面音效', key, filename, {
      loadBlob: () => fetchLibrarySampleBlob(d.entryKey),
      isValid: () => addSampleDialogSerialRef.current === dialogSerial,
    }, bytes => {
      let applied: ReturnType<typeof applyDraggedSample> | null = null;
      history.begin('加入谱面音效');
      try {
        history.executeBatch([bytes, ...ops, ...(prev ? [makeStashCommand(key, prev)] : [])]);
        applied = targets.length > 0 ? applyDraggedSample(history, beatmap, targets, d.bank, d.name, d.index) : null;
      } finally {
        history.end();
      }
      replaceAddSampleDialog(null);
      const displayFilename = helpers.formatEmbeddedDisplayFilename(filename);
      toast.success(
        applied
          ? `已加入 ${displayFilename} 并应用到 ${targets.length} 个物件${helpers.describeIndexApply(applied)}（Ctrl+Z 撤销）`
          : `已加入谱面音效组：${displayFilename}（Ctrl+Z 撤销）`,
      );
    });
  };

  return {
    onEditorDragOver,
    onEditorDragLeave,
    replaceAddSampleDialog,
    openAddSample,
    doTransferSampleFile,
    doTransferSample,
    doImportLocalSample,
    onEditorDrop,
    onAddSampleChange,
    doConfirmAddSample,
  };
}
