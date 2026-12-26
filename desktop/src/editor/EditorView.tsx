import { collectEmbeddedFilenames, layersOfSampleSource, removeCompositeLayer, sameSampleSource } from './hitsound/compositeSamples';
// 编辑器视图（Phase 5：Audio 系统 + Playfield 放置工具；Phase 9：.osz 导入导出）。
// 布局（2026-10 布局整改 v2，参考 osu!stable 顶 tab + 大按钮风格）：
//   顶栏（白名单：← 返回 │ 菜单栏[工程 ▾ / 帮助 ▾ / 开发 ▾(DEV)]——2026-10-08 起 ppy 式下拉菜单，
//   不再整页跳转；设置页删除）
//   编辑区（唯一视图）：
//     详细时间轴（物件+网格+红绿线+波形；右端缩放 ± + 细分下拉）
//     → 左音效库 │ 工具大按钮竖排（工具×4 + 撤销/重做）│ Playfield（中央框显示
//       谱面背景图 object-cover + 轻 dim，无背景工程保持深色）│ 右 Hitsound 面板
//       （Sampleset/Additions 大号下拉 + Whistle/Finish/Clap 140×100 自绘图标大按钮）
//     → 底部单行（stable 底栏布局：时间 + 整曲全览轴[kiai/break/红绿线+播放头，
//       点击/拖动按比例 seek] + 播放/暂停 + 停止 + 变速 + 循环）
//   2026-10-08 可拆卡片：音效库 / Hitsound / 谱面音效组改为独立卡片（layout/DockWorkspace），可停靠左右侧栏
//   （同侧上下堆叠）、拖出成浮窗、拖近边缘吸附停靠、单独关闭；工具竖排保持固定；「视图」菜单 = 面板开关 /
//   时间轴波形 / 底栏自动收起 / 重置布局（模型 layout/panelLayout.ts，存 localStorage）。
//   「文件」菜单（2026-10-08 用户定，原「工程」）：保存（本机缓存；登录后同时存云端）/ 云端历史记录（读回 / 删除）+
//   导入 .osz/.osu + 导出 .osu/.osz。本机缓存保留到存进云端为止（启动清理 / 恢复见 persistence/localCache.ts）；
//   编辑过但没保存就换页面 / 后退 → 离开弹窗（LeaveDialog + lib/leaveGuard.ts）。
//   「帮助」菜单：快捷键面板 / 使用帮助；「开发」菜单（DEV 门控）：演示音轨 / 本地音频 / 测试图。
//   2026-10-08「功能」菜单 = 鼠标右键快速加音效开关（默认关，featurePrefs.ts；右键删除物件同日删除）：
//   放置默认值 = 右键预设，右键单击物件 / 按住右键框选 → 预设覆盖到物件（hitsound/quickHitsound.ts）。
//   顶栏右端全屏按钮：整页全屏 + 键盘锁定，全屏期间屏蔽浏览器快捷键（input/browserShortcutGuard.ts）。
//   音量：编辑区 Alt+滚轮音量条（主音量 / 音效 / 音乐）。
// 全局滚轮调时间（根容器 passive:false；上滚=往前，下滚=往后；步长=beatLength/divisor；
// 可滚动面板/输入控件放行原生滚动；Ctrl+滚轮=节奏细分、Alt+滚轮=时间轴缩放 / 中间区音量）。
// 时钟 = TrackPlayer.clock（AudioContext 主时钟，无轨时静默走字 = 原演示时钟语义）。
// 进入编辑器时停掉音效库的全局播放（playingPath 互斥）。
// Phase 9：谱面音频唯一来源 = .osz 导入（音频/背景/内嵌样本 blob 存 IndexedDB 同库
// 资产 store）；导出 .osz 仅打包音效库条目，内嵌样本跳过并在导出报告明示。
// 2026-10-05（工作项 B）：每次页面加载清空上一会话全部 .osz 缓存（clearAllEditorData），
// 跳过「恢复最近工程」，以空工程启动（自动保存/Ctrl+S 仍工作，只是不再跨刷新恢复）。
// 2026-10-05（A2/L2）：sliderslide 循环声道（hitsound/slideLoop.ts）——播放头处于
// 滑条 [time, endTime) 区间时循环该滑条生效 bank 的 sliderslide，每帧重算（sobe，
// seek 天然安全），停止复用 sampleCache 淡出路径。
// Sound Editor 收缩（Phase 2）：距吸/网格按钮、CS·AR 演示按钮、Y/G/nudge 快捷键、
// 物件拖动改位置手势已删除（CS/AR 数据仍随 .osu 导入供渲染，仅删 dev 切换入口）。

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type DragEvent as ReactDragEvent } from 'react';
import { toast } from 'sonner';
import { EditorToaster } from './EditorToaster';
import { resetTutorial, TUTORIAL_RESTART_EVENT } from '../lib/tutorial';
import { EDITOR_MODAL_ATTR, editorInputBlocked, editorModalAttr, useModalEscape } from './editorModal';
import { ArrowLeft, AudioLines, Circle, Grid3X3, ListRestart, MousePointer2, Music2, Pencil, Play, Redo2, RotateCw, Ruler, Spline, Undo2, Volume2 } from 'lucide-react';
import { selectionNewComboState, toggleSelectionNewCombo } from './input/newCombo';
import { apiSessionVersion, entryKey, entryUrl } from '../lib/api';
import { soundLibraryService } from '../lib/sounds/soundLibraryService';
import { useStore } from '../store';
import type { SoundEntry } from '../types';
import { stopBeatmapPreview } from '../lib/beatmapPreview';
import { stopAllAuditions } from '../lib/audio/auditionGate';
import { audioDebug } from './audio/debugAudio';
import { HeardClock, OutputLatencyTracker } from './audio/heardClock';
import { InterpolatingClock } from './audio/interpolatingClock';
import { getMasterBusLatencyMs } from './audio/outputBus';
import { TrackPlayer } from './audio/trackPlayer';
import { EditorWaveform } from './audio/waveform';
import {
  difficultyDisplayName,
  difficultyMenuGroups,
  refreshCurrentEntry,
  sourceSaveNames,
  type DifficultySet,
} from './beatmap/difficultySet';
import { EditorBeatmap } from './beatmap/editorBeatmap';
import { useAutomaticMascotChecks } from '@/components/mascot/mascotSettings';
import { formatEditorTimestamp, inspectBeatmapIssues } from './beatmap/mascotInspector';
import { inspectBeatmapSnap } from './beatmap/snapInspector';
import {
  emitMascotSoundEvent,
  publishEditorMascotState,
  registerEditorMascotControls,
} from '@/lib/mascotEditorBridge';
import { buildEditorMapsetSnapshot } from './beatmap/mascotMapsetReader';
import {
  applyMascotEditProposal,
  previewMascotEditProposal,
  rollbackMascotEditRecord,
  type MascotEditRollbackRecord,
} from './beatmap/mascotEditEngine';
import type { MascotEditProposal, MascotEditRollbackToken } from './beatmap/mascotEditTypes';
import { createEmptyBeatmapData, type BeatmapSampleSource, type HitObject, type HitSample, type HitSoundFlags, type SampleRef, type SampleSetName, type Slider, type TimingPointRow } from './beatmap/types';
import { formatTime } from './core/formatTime';
import { EditorSelection } from './core/selection';
import { beatmapFolderName, buildBeatmapFiles, mergeExportAudio, packStoredZip, type OszExportReport, type OszOtherDifficulty } from './export/oszExport';
import { buildSampleMap } from './persistence/sampleMap';
import { getAudioBlob } from '@/lib/audioCache';
import {
  isTauriRuntime,
  openLocalFolder,
  saveLocalBeatmapFolder,
} from '../desktop/tauriApi';
import { openableDifficulties, type OszImportReport } from './import/oszImport';
import type { OsuParseWarning } from './import/osuParser';
import { baseName as sampleBaseName, samplePathKey } from './import/fileNames';
import { AutosaveScheduler, EditorProjectStore, ProjectAssetStore } from './persistence/localStore';
import { startupLocalCache, watchHistoryCache } from './persistence/localCache';
import { createCloudApi, type CloudSaveList } from './cloud/cloudApi';
import { createEditorTransferApi } from './cloud/transferApi';
import { openTransferInbox } from './cloud/transferInbox';
import { SendMapDialog } from './SendMapDialog';
import { useReceivedMap } from './useReceivedMap';
import { CloudHistory } from './CloudHistory';
import { LocalHistory } from './LocalHistory';
import { setLeaveGuard } from '../lib/leaveGuard';
import { requestEditorReturn } from '../lib/editorReturn';
import { usePageReady } from '../lib/pageTransition';
import { usePresence } from '../lib/usePresence';
import { editorPageReady } from './editorPageReady';
import { LeaveDialog } from './LeaveDialog';
import { SaveTargetDialog } from './SaveTargetDialog';
import type { LocalProjectSummary, LocalSaveTarget } from './useProjectOps';
import {
  AddObjectCommand,
  AddTimingPointCommand,
  CommandGroup,
  MoveGreenTimingCommand,
  RemoveObjectsCommand,
  RemoveTimingPointCommand,
  SetBackgroundCommand,
  SetBookmarksCommand,
  SetGeneralSettingsCommand,
  SetSampleFileCommand,
  UpdateTimingPointCommand,
  type EditorCommand,
} from './history/commands';
import {
  buildQuickTimingRow,
  existingTimingAt,
  quickTimingState,
  type QuickAddHit,
  type QuickTimingKind,
} from './timeline/quickTiming';
import {
  markedTimingRows,
  remapTimingMarks,
  NO_TIMING_MARKS,
  setTimingMark,
  timingMarkStatus,
  timingPatchPairs,
  type TimingMarks,
  type TimingPatch,
} from './timeline/timingMarks';
import { QuickTimingAdd } from './QuickTimingAdd';
import { TutorialCursorDemo } from './TutorialCursorDemo';
import { TUTORIAL_DEMO_EVENT, type TutorialDemoDetail, type TutorialDemoId } from '../lib/tutorial';
import type { CommandApplyResult } from './history/commands';
import { EditorHistory } from './history/history';
import { EditorAuditioner } from './hitsound/audition';
import { quickHitsoundPreviewSpecs } from './hitsound/quickHitsoundPreview';
import { CONTROL_POINT_LENIENCY, HitSoundEventTable } from './hitsound/eventTable';
import { clampPartFocus, cyclePartFocus, resolveBodyEditTarget, resolveNodeEditTarget, type PartFocus } from './hitsound/nodeFocus';
import { buildPasteHitSoundCommands, copyHitSoundFrom, type HitSoundClipboard } from './hitsound/hitsoundClipboard';
import {
  quickHitsoundFocus,
  QuickHitsoundToggle,
  quickHitsoundPresetSummary,
  resolveQuickHitsoundTargets,
  type QuickHitsoundGesture,
} from './hitsound/quickHitsound';
import { loadFeaturePrefs, saveFeaturePrefs, type EditorFeaturePrefs } from './featurePrefs';
import { GRID_SPACINGS, loadPositionGrid, savePositionGrid, snapToPositionGrid, type PositionGridPrefs } from './playfield/positionGrid';
import {
  computeDistanceSnapRing,
  findDistanceSnapAnchor,
  formatDistanceSpacing,
  loadDistanceSnapEnabled,
  normalizeDistanceSpacing,
  saveDistanceSnapEnabled,
  snapPointToDistanceRing,
  stepDistanceSpacing,
  type DistanceSnapOverlay,
} from './playfield/distanceSnap';
import {
  attachBrowserShortcutGuard,
  exitEditorFullscreen,
  type NavigatorWithKeyboard,
} from './input/browserShortcutGuard';
import { buildBindingUsageIndex, buildRebindCommands, collectReferencedEntryKeys, findMissingRefs } from './hitsound/libraryBinding';
import { enterRebindMode, exitRebindMode, SOUND_PANEL_MODES_INITIAL, type SoundPanelModes } from './hitsound/rebindMode';
import {
  applyBankAuto,
  applyBankScope,
  applyOpsAsTransaction,
  setAdditionOps,
  setBankAutoOps,
  setBankOps,
  setNodeFlagOps,
  setNodesBankAutoOps,
  setNodesBankOps,
  toggleAdditionTarget,
  toggleBodyWhistleOps,
  uniformSliderBankAutoOps,
  uniformSliderBankOps,
  uniformSliderFlagOps,
} from './hitsound/soundEditOps';
import { SampleCache } from './hitsound/sampleCache';
import { SampleResolver } from './hitsound/sampleResolver';
import { HitSoundScheduler } from './hitsound/scheduler';
import {
  buildSlideLoopSpecs,
  previewSlideLoop,
  SlideLoopPlayer,
  stopPreviewSlideLoop,
  SPINNER_SPIN_FADE_IN_MS,
  spinnerSpinRate,
  spinnerSpinSpec,
} from './hitsound/slideLoop';
import { HitsoundPanel } from './HitsoundPanel';
import { previewSampleIndex } from './hitsound/sampleImpact';
import type { RangeHighlight } from './timeline/rangeHighlights';
import { EMPTY_SAVE_STATUS, describeSaveStatus, type SaveStatus } from './persistence/saveStatus';
import { BeatmapSamplesPanel } from './BeatmapSamplesPanel';
import { TimingPointsPanel, type AddTimingOptions } from './TimingPointsPanel';
import { beatLengthFromBpm, buildNewTimingRow, type TimingObjectTimeChange, type TimingPointRowLike } from './timing/timingPanelModel';
import { AddSampleDialog, type AddSampleDialogState } from './AddSampleDialog';
import { DistanceSnapPopover } from './DistanceSnapPopover';
import { TransformPopover } from './TransformPopover';
import { MoveObjectTimesCommand } from './timeline/objectTimeDrag';
import {
  SOUND_ENTRY_DRAG_TYPE,
  addEmbeddedSampleFileOps,
  decodeSoundEntryDrag,
  guessSampleTarget,
  previewSampleFileName,
  suggestSampleIndex,
  usedSampleIndices,
} from './hitsound/addSample';
import { applyDraggedSample, applySampleIndex, type ApplySampleIndexResult } from './hitsound/sampleIndexOps';
import {
  WHEEL_DEADZONE_RADIUS,
  WHEEL_OUTER_RADIUS,
  buildSampleIndexWheelSlots,
  clampWheelCenter,
  formatSampleIndexLabel,
  hitTestWheelSector,
} from './hitsound/sampleIndexWheel';
import { ArmedSampleIndexBadge, SampleIndexRadialMenu } from './SampleIndexRadialMenu';
import {
  BEATMAP_SAMPLE_DRAG_TYPE,
  buildCollisionSafeTransferredFilename,
  buildCompositeTransferOps,
  canRemoveEmbeddedSampleInSiblings,
  collectUnreferencedEmbeddedFilenamesForRemoval,
  commitEmbeddedDelete,
  commitEmbeddedEdit,
  formatEmbeddedDisplayFilename,
  resolveSampleTransferTarget,
  type SampleDragSource,
  type SampleTransferAction,
  type SampleTransferMode,
  type SampleTransferTarget,
} from './hitsound/beatmapSampleTransfer';
import { findSamplePoint } from './hitsound/samplePoints';

/** 应用序号结果的提示文案（绿线增改 / 清物件自带序号）。 */
function describeIndexApply(r: ApplySampleIndexResult): string {
  const parts: string[] = [];
  if (r.inserted > 0) parts.push(`新增绿线 ${r.inserted} 条`);
  if (r.updated > 0) parts.push(`修改绿线 ${r.updated} 条`);
  if (r.cleared > 0) parts.push(`清除物件自带序号 ${r.cleared} 个`);
  return parts.length > 0 ? `：${parts.join('、')}` : '';
}
import {
  buildSampleGroups,
  createSampleStashCommands,
  type StashedSampleEntry,
  type StashUpdater,
} from './hitsound/sampleGroups';
import { parseSampleFileKey, sampleFileKey, type BeatmapSampleName } from './hitsound/beatmapSamples';
import { createValueStore } from './core/valueStore';
import { BottomTimeLabel } from './BottomTimeLabel';
import { AnchoredTimingPointPopover } from './TimingPointPopover';
import { createTimingAnchorStore } from './timingPopoverPlacement';
import { entryKeyUrl } from '@/lib/api';
import { SoundLibraryPanel } from './SoundLibraryPanel';
import { copyObjects, duplicateObjects, pasteObjects, serializeClipboardText, type ClipboardContent } from './input/clipboard';
import {
  attachEditorShortcuts,
  formatBindingGroup,
  formatBindings,
  getSharedShortcutManager,
  isTypingTarget,
  notifyShortcutChanges,
  subscribeShortcutChanges,
  type SetBindingResult,
  type ShortcutBinding,
  type TransformKind,
} from './input/shortcutManager';
import { PlacementController, REPLACE_LENIENCY_MS, type EditorTool, type EditorEditMode } from './input/tools';
import { routeWheel, seekWheelDelta, WHEEL_STEP_THRESHOLD_PX, WheelStepAccumulator, clampSeekTime, shouldHandleWheel, wheelSnapSeekTime } from './input/wheelSeek';
import { ShortcutsPanel } from './ShortcutsPanel';
import { defaultHitSample, defaultHitSound } from './objects/hitObject';
import { adjacentBookmark, withBookmarkAdded, withBookmarkToggled, withClosestBookmarkRemoved } from './beatmap/bookmarks';
import { EditorDerivedState } from './playfield/derivedState';
import { PlayfieldCanvas, playfieldTransform } from './playfield/PlayfieldCanvas';
import { isClientPointInPlayfieldInnerRect } from './playfield/playfieldRect';
import { collectOffscreenObjects, pickNextOffscreenObject, type OffscreenJumpCursor } from './playfield/offscreenHighlight';
import { OffscreenWarningPopup } from './OffscreenWarningPopup';
import { attachPlayfieldInteraction, type BoxSelectRect, type PlayfieldInteraction } from './playfield/interaction';
import { ObjectSnapProvider, snapToNearbyObject } from './playfield/objectPositionSnap';
import { resizeSliderSpanArrays, SetSliderSpanStateCommand, snapshotSliderSpans, TransformObjectsCommand, type GeometryPreview } from './playfield/geometryEditing';
import {
  buildFlipEntries,
  buildReverseEntries,
  buildRotate90Entries,
  buildRotateEntries,
  buildScaleEntries,
  cloneWithTransformState,
  buildRestoreSpatialEntries,
  snapshotTransformState,
  type TransformObjectState,
  type TransformEntry,
} from './playfield/selectionTransforms';
import { selectionCornersEligible, selectedSpatialBounds, type SelectionBounds } from './playfield/selectionBounds';
import { visualCircleRadius } from './playfield/objectSkin';
import { renderedCircleRadius } from './playfield/circleSize';
import { stackOffset } from './core/stacking';
import { decodeSliderAnchors } from './input/sliderConstruction';
import {
  clampNumber,
  commitDelta,
  type TransformDelta,
  type TransformDraft,
} from './playfield/transformPopoverLogic';
import { loadComboNumberFont, type BitmapNumberFont } from './playfield/numberFont';
import type { RenderMode } from './playfield/objectRenderer';
import { coincidentNodeIndices, partToNodeIndex, type PartHit } from './playfield/sliderParts';
import { OverviewCanvas } from './timeline/OverviewCanvas';
import { TimelineCanvas, type TimingAnchor } from './timeline/TimelineCanvas';
import { useImportExport, type MirrorOriginInfo, type OszDifficultyDialog } from './useImportExport';
import { BeatmapLinkInput } from './BeatmapLinkInput';
import { canKeepLocal, loadLocalSiblings, useProjectOps } from './useProjectOps';
import { DEFAULT_VISIBLE_MS, TimelineViewport, visibleMsToZoom } from './timeline/viewport';
import { generateGridTicks, snapTimeToGridLine, stepDivisor } from './timeline/grid';
import {
  MidiPianoRoll,
  type CustomTimbreDropTarget,
  type CustomTimbreImportPayload,
} from './midi/MidiPianoRoll';
import { collectObjectSnapTimes } from './midi/pianoRollGeometry';
import { bakeMultiDifficultyMidi, createMidiBaseSampleLoader } from './midi/midiExport';
import { renderChordPcm } from './midi/midiRender';
import { MidiSampler, type MidiSamplerStatus } from './midi/midiSampler';
import { MidiScheduler } from './midi/midiScheduler';
import { midiTrackKey, importCustomMidiSample, pruneUnreferencedCustomMidiSamples } from './midi/midiStore';
import {
  CUSTOM_MIDI_MAX_BYTES,
  detectRootNoteFromAudioBuffer,
  beginCustomTimbreImport,
  isSupportedCustomAudioFile,
  stripAudioExtension,
} from './midi/customTimbre';
import { decodeAudioDataWithFallback } from '@/lib/audio/wavFallback';
import {
  DEFAULT_MIDI_TRACK,
  MAX_CUSTOM_SAMPLE_NAME_LEN,
  MAX_SYNTH_CHANNELS,
  addCustomSynthChannel,
  collectEnabledMidiNotes,
  createCustomSampleId,
  getActiveMidiChannel,
  isBuiltinMidiTimbre,
  midiNoteName,
  resolveMidiChannels,
  setSynthChannelCustomSample,
  type BuiltinMidiTimbreId,
  type MidiCustomSample,
  type MidiTimbreId,
  type MidiTrack,
} from './midi/midiTrack';
import {
  createInitialTimbreStates,
  getMidiTimbreCatalogItem,
  type MidiTimbreDownloadState,
} from './midi/midiTimbres';
import {
  deleteMidiTimbrePack,
  downloadMidiTimbrePack,
  getMidiTimbreStates,
} from './midi/midiTimbreStore';
import { useMidiTrack } from './midi/useMidiTrack';
import { resolveTimingPopover, timingMarkerKey } from './timeline/timingMarkers';
import type { GreenLineMove } from './timeline/greenLineDrag';
import {
  divisorOptionsFor,
  EDITOR_MENUS,
  RATE_OPTIONS,
  TOOL_RAIL_ACTIONS,
  TOOL_RAIL_ITEMS,
  TOOL_RAIL_MODE_TOGGLE,
  menuItemDisabledReason,
  visibleMenusForState,
  viewMenuPanel,
  type MenuItemId,
  type DevMenuItemId,
  type EditMenuItemId,
  type MenuState,
} from './toolbarLayout';
import { EditorMenuBar, type EditorMenuBarHandle } from './EditorMenuBar';
import { EditorHelpDialog } from './EditorHelpDialog';
import { SkinDialog } from './SkinDialog';
import { SongSetupDialog } from './SongSetupDialog';
import { MapsetToolsDialog } from './MapsetToolsDialog';
import { BeatmapFilesWindow } from './BeatmapFilesWindow';
import { type CreateDifficultyMode, type SongSetupDraft, type SongSetupErrorField, type SongSetupMode } from './beatmap/songSetup';
import { sampleFileKeyOf } from './hitsound/beatmapSamples';
import { classifyEditorDroppedFiles, isOsuBackgroundImageFilename, validateOsuBackgroundImage } from './import/createFromAudio';
import { assertOszAudioWithinBudget } from './import/audioGuard';
import {
  collectBeatmapFileItems,
  isPreviewableImageFilename,
  MAX_BATCH_ADD_FILES,
  MAX_SINGLE_ASSET_BYTES,
  resolveStoredBackground,
  sanitizeUploadedBeatmapFilename,
  validateReplacementAudioFile,
  type BeatmapFileItem,
} from './persistence/beatmapFiles';
import { useCustomSkin, getCustomSkinRuntime, getSkinSampleUrl, subscribeSkinRuntime } from './skin/useCustomSkin';
import {
  getEditorAudioSnapshot,
  registerEditorTransport,
  subscribeEditorAudio,
  updateEditorTransportState,
} from '../lib/audio/editorAudioBridge';
import { musicDucking } from '../lib/audio/musicDucking';
import { DockWorkspace } from './layout/DockWorkspace';
import { AccountQueuePanel } from './EditorQueuePanel';
import { queueBeatmapIdentity, type EditorBeatmapIdentity } from '../lib/editorQueueContext';
import { readEditorQueuePrefs } from '../lib/editorQueuePrefs';
import type { BeatmapEditorQueueSource } from '../lib/beatmapLinkIntent';
import { downloadBeatmapArchive, parseBeatmapDownloadLink } from '../lib/beatmapDownload';
import { TIMELINE_COMPACT_BELOW, TimelineRow } from './layout/TimelineRow';
import { objectVolumeCommands } from './hitsound/objectVolumeOps';
import { TimelineVolumeLane, type VolumeLaneObject } from './layout/TimelineVolumeLane';
import { createVolumeLaneCache } from './timeline/volumeLaneModel';
import { FooterDock } from './layout/FooterDock';
import { resolveOverviewLength } from './timeline/overviewMapping';
import './EditorView.css';
import { EditorModeBar } from './ui/EditorModeBar';
import { EditorTransport } from './ui/EditorTransport';
import { EditorAppNavigation } from './ui/EditorAppNavigation';
import { getDesktopShell, postDesktopMessage, respondToEditorFlush, subscribeDesktopHostMessages } from '../lib/desktopBridge';
import { queueBeatmapEditorIntent } from '../lib/beatmapLinkIntent';
import { requestOpenTransfer } from './cloud/transferInbox';
import { applyRemoteOpToBeatmap, buildLiveOpFromEvents } from './live/beatmapSync';
import { liveDifficultyDisabledReason } from './live/liveDifficulty';
import { collectHostEmbeddedSamples, LiveViewerAssetStore } from './live/liveViewerAssets';
import {
  LiveSession,
  type LiveDifficultyLoadResult,
  type LiveLocalAssetsInput,
  type LiveSessionCallbacks,
} from './live/liveSession';
import { JoinLiveDialog, LiveTopBarControl } from './live/LiveTopBarControl';
import { LiveChatOverlay } from './live/LiveChatOverlay';
import { LiveOverviewPins } from './live/LiveOverviewPins';
import type { LiveMapSnapshot } from './live/protocol';
import './ui/EditorTheme.css';
import { useDeviceAdaptation } from '../lib/useDeviceAdaptation';
import { createFullscreenOrientationController, type FullscreenOrientationController, type ScreenOrientationLockLike } from './input/fullscreenOrientation';
import {
  LAYOUT_STORAGE_KEY,
  layoutReducer,
  loadLayout,
  panelPlace,
  saveLayout,
  TIMELINE_HEIGHTS,
  timelineHeight,
  type EditorLayout,
  type PanelId,
} from './layout/panelLayout';
import { AppSelect } from '@/components/ui/app-select';
import { promptDialog } from '@/components/ui';

const TOOL_ICONS: Record<EditorTool, typeof MousePointer2> = {
  select: MousePointer2,
  circle: Circle,
  slider: Spline,
  spinner: RotateCw,
};

const RAIL_ACTION_ICONS: Record<'undo' | 'redo', typeof Undo2> = {
  undo: Undo2,
  redo: Redo2,
};

/** 渲染模式切换按钮图标（editor = 铅笔 / gameplay = 播放键）。 */
const MODE_TOGGLE_ICONS: Record<RenderMode, typeof Pencil> = {
  editor: Pencil,
  gameplay: Play,
};

/** DEV-only：浏览器实测用的 fixture 快速导入（走与文件选择相同的 doImportOsu/doImportOsz 路径）。 */
const DEV_FIXTURES: { label: string; url: string }[] = import.meta.env.DEV ? [
  { label: 'MIMI - Slowly Night.osz（测试谱面）', url: '/tmp-phase9/MIMI - Slowly Night.osz' },
] : [];

const pillBtn =
  'rounded px-2.5 py-1 text-xs transition-colors bg-[#1b192e] text-zinc-300 hover:bg-[#28243c] cursor-pointer';

/** 动作 testid（保持与整改前浏览器断言兼容）。 */
function actionTestId(id: string): string {
  if (id === 'project.new') return 'new-project-btn';
  if (id === 'project.save') return 'save-project-btn';
  if (id === 'project.delete') return 'delete-project-btn';
  if (id === 'help.shortcuts') return 'shortcuts-open-btn';
  if (id === 'help.guide') return 'help-open-btn';
  return `menu-${id}`;
}

/**
 * 音频偏移固定值（2026-10-07 用户定）：beatmap 时间 = 音频位置 − 21ms，作用于原始时钟（音频 / 音效排程 /
 * 波形同域）。固定硬编码——设置项已删除，无 UI、不持久化。
 * 2026-10-08 复核：它对应的是谱面惯例而非浏览器输出延迟——ppy 编辑器 Editor.WAVEFORM_VISUAL_OFFSET = 20
 * （「osu! beatmaps have an assumption of full system latency baked in」），MIMI 等三图音头实测也比物件晚
 * 10–18ms；音效与音乐鼓点因此对齐（同游戏）。浏览器输出延迟由可闻时钟（audio/heardClock.ts）单独补在画面层。
 */
const DEFAULT_AUDIO_OFFSET_MS = 21;
/** 整曲全览轴高度（2026-10-06 底部单行整合：stable 底栏风格，与按钮行同高）。 */
const OVERVIEW_HEIGHT = 36;

/**
 * 初始布局：localStorage 里的布局；首次使用（还没存过布局）时沿用旧版音效库侧栏宽度
 * （'osu-sound-lib.sidebarWidth.editorSounds'，可拆卡片之前的 useSidebarWidth 键）。
 */
function initEditorLayout(): EditorLayout {
  const l = loadLayout();
  try {
    if (localStorage.getItem(LAYOUT_STORAGE_KEY) !== null) return l;
    const legacy = Number(localStorage.getItem('osu-sound-lib.sidebarWidth.editorSounds'));
    return legacy > 0 ? layoutReducer(l, { type: 'sideWidth', side: 'left', width: legacy }) : l;
  } catch {
    return l;
  }
}

const NOOP_LIVE_CALLBACKS: LiveSessionCallbacks = {
  onRemoteMapSnapshot: () => {},
  onRemoteDifficultySetUpdate: () => {},
  onReturnToHostDifficulty: () => {},
  onRemoteOp: () => {},
  onRemoteAudio: () => {},
  onRemoteBackground: () => {},
  onRemoteEmbeddedSample: () => {},
  onFollowPlaybackSync: () => true,
  onReadOnlyChange: () => {},
  onToast: () => {},
};

function showHistoryConflicts(result: CommandApplyResult, redo = false) {
  if (!result.skippedConflicts) return;
  const action = redo ? '重做' : '撤销';
  toast.info(result.applied
    ? `已${action}本人修改，跳过 ${result.skippedConflicts} 项他人已改动的冲突内容`
    : `该步骤内容已被他人修改，已跳过${redo ? '重做' : '撤回'}`);
}

export default function EditorView() {
  const adaptDevice = useDeviceAdaptation();
  const setView = useStore((s) => s.setView);
  const navigateLibrary = useStore((s) => s.navigateLibrary);
  const openModQueue = useStore((s) => s.openModQueue);
  const editorActive = useStore((s) => s.view === 'editor');
  const editorActiveRef = useRef(editorActive);
  const playfieldCanvasRef = useRef<PlayfieldCanvas | null>(null);
  const timelineCanvasRef = useRef<TimelineCanvas | null>(null);
  const overviewCanvasRef = useRef<OverviewCanvas | null>(null);
  const offscreenObjectIdSetRef = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    editorActiveRef.current = editorActive;
    if (!editorActive) return;
    playfieldCanvasRef.current?.invalidate();
    timelineCanvasRef.current?.invalidate();
    overviewCanvasRef.current?.invalidate();
  }, [editorActive]);
  const liveRoomCode = useStore((s) => s.liveRoomCode);
  const setLiveRoomCode = useStore((s) => s.setLiveRoomCode);

  const rootRef = useRef<HTMLDivElement>(null);
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  const orientationRef = useRef<FullscreenOrientationController | null>(null);
  const fullscreenRequestRef = useRef<AbortController | null>(null);
  const playfieldHostRef = useRef<HTMLDivElement>(null);
  const [playfieldHostEl, setPlayfieldHostEl] = useState<HTMLDivElement | null>(null);
  const closeTimingPopoverRef = useRef<() => void>(() => {});
  const doPartHitRef = useRef<(hit: PartHit, wasSoleSelected: boolean, source?: 'playfield' | 'timeline') => void>(() => {});
  /** 编辑区 Alt+滚轮音量条（2026-10-08）：根滚轮监听先问它要不要消费。 */
  const togglePlayRef = useRef<() => void>(() => {});
  const timelineHostRef = useRef<HTMLDivElement>(null);
  const wheelSeekRef = useRef<(e: WheelEvent) => void>(() => {});
  const overviewHostRef = useRef<HTMLDivElement>(null);
  const cancelPlayfieldGestureRef = useRef<() => void>(() => {});
  const endVolumeDragsRef = useRef<() => void>(() => {});
  const [volumeCancelSeq, cancelVolumeLane] = useReducer((seq: number) => seq + 1, 0);
  const cancelTimelineGestureRef = useRef<() => void>(() => {});
  const fileInputRef = useRef<HTMLInputElement>(null);
  const osuImportRef = useRef<HTMLInputElement>(null);
  const lastShownTimeRef = useRef(-1);
  const clipboardRef = useRef<ClipboardContent | null>(null);

  // 2026-10-08 用户定：删除演示谱面（kimi-code Playfield Demo），以空工程启动；本地开发用「开发 → 导入测试图」（MIMI）。
  const [beatmap] = useState(() => new EditorBeatmap(createEmptyBeatmapData()));
  const [derived] = useState(() => new EditorDerivedState(beatmap));
  const [player] = useState(() => new TrackPlayer());
  // 时间模型（2026-10-08 可闻时钟）：原始时钟 audioClock（= player.clock，beatmap = 音频位置 − 21ms）驱动音频播放
  // 与音效 / 滑条循环音排程——同一条 Web Audio 输出通道、延迟相同，天然对齐；画面与编辑交互用可闻时钟 clock
  // （播放中 = 原始时钟 − 实测输出延迟：浏览器输出管线 + 主总线，见 audio/heardClock.ts；暂停中 ≡ 原始时钟）。
  const audioClock = player.clock;
  const [outputLatency] = useState(
    () => new OutputLatencyTracker(() => player.audioContext, { graphLatencyMs: () => player.audioContext ? getMasterBusLatencyMs(player.audioContext) : 0 }),
  );
  // 2026-10-08 画面时钟先过插值层（audio/interpolatingClock.ts，osu-framework InterpolatingFramedClock）：
  // AudioContext.currentTime 每 10.67ms 成块跳动，直接读会让时间轴一顿一顿、竖线出残影。
  const [smoothAudioClock] = useState(() => new InterpolatingClock(player.clock));
  const [clock] = useState(() => new HeardClock(smoothAudioClock, () => outputLatency.read()));
  const [waveform] = useState(() => new EditorWaveform());
  // Phase 6 hitsound：事件表（防抖重建）→ scheduler（lookahead 排程）→ sampleCache
  // （解码缓存 + voice 上限）→ resolver（bank/name/index/ref → URL，缺失清单）。
  const [sampleCache] = useState(() => new SampleCache());
  // Phase 9：内嵌样本 ObjectURL 表（key = basename 小写；.osz 导入/工程恢复时填充）。
  const embeddedUrlsRef = useRef(new Map<string, string>());
  const skinPrefs = useCustomSkin();
  // Phase 7：resolver 注入音效库 exists 判定——被删条目 → ref-missing 入清单 + 回退默认 bank。
  // Phase 9：resolver 注入内嵌样本通道（rawFilename 命中 → ObjectURL）。
  // 2026-10-08：谱面音效文件表（ppy 序号查找；内嵌来源同走 embeddedUrlsRef）。
  const [resolver] = useState(
    () =>
      new SampleResolver({
        getSkinSample: (bank, name) => getSkinSampleUrl(bank, name),
        getSampleFile: (key) => beatmap.data.sampleFiles[key],
        exists: (key) => soundLibraryService.exists(key),
      }),
  );
  useLayoutEffect(() => {
    resolver.setEmbeddedUrlResolver((raw) => embeddedUrlsRef.current.get(samplePathKey(raw)) ?? null);
  }, [resolver]);
  const [eventTable] = useState(() => new HitSoundEventTable(beatmap, derived));
  const [scheduler] = useState(
    () =>
      new HitSoundScheduler({
        clock: audioClock,
        cache: sampleCache,
        resolver,
        context: sampleCache.audioContext,
        playbackRate: () => player.playbackRate,
      }),
  );
  // 2026-10-05（A2/L2）：sliderslide 循环声道——每帧从播放头重算活跃区间（sobe，
  // seek 天然安全）；暂停/seek/scrub 停止（clock 事件 → reset，淡出路径复用）。
  const [slideLoops] = useState(
    () =>
      new SlideLoopPlayer({
        clock: audioClock,
        cache: sampleCache,
        resolver,
        playbackRate: () => player.playbackRate,
      }),
  );
  const [midiSampler] = useState(() => new MidiSampler({ context: sampleCache.audioContext }));
  const midiTrackRef = useRef<MidiTrack>(DEFAULT_MIDI_TRACK);
  const [midiScheduler] = useState(
    () =>
      new MidiScheduler({
        clock: audioClock,
        sampler: midiSampler,
        context: sampleCache.audioContext,
        playbackRate: () => player.playbackRate,
      }),
  );
  const subscribeMidiSampler = useCallback((listener: () => void) => midiSampler.subscribe(listener), [midiSampler]);
  const midiSamplerStatus: MidiSamplerStatus = useSyncExternalStore(
    subscribeMidiSampler,
    () => midiSampler.getStatus(),
  );
  const [midiOpen, setMidiOpen] = useState(false);
  const [importingCustomMidiTimbre, setImportingCustomMidiTimbre] = useState(false);
  const [midiTimbreStates, setMidiTimbreStates] = useState<Record<BuiltinMidiTimbreId, MidiTimbreDownloadState>>(
    () => createInitialTimbreStates(),
  );
  const [viewport] = useState(() => {
    const v = new TimelineViewport();
    v.loadTimelineZoom(beatmap.data.editor);
    return v;
  });
  const [selection] = useState(() => new EditorSelection(beatmap));
  const [history] = useState(() => {
    const next = new EditorHistory(beatmap);
    next.setObjectEditingEnabled(false);
    return next;
  });
  const [quickHitsoundToggle] = useState(() => new QuickHitsoundToggle());

  // ---- Phase 6（Sound Editor）：Shortcut Manager（§十二-十七）----
  /** 动作注册表 + 用户覆盖（与桌面端全局快捷键弹窗共享单例）。 */
  const [shortcutManager] = useState(() => getSharedShortcutManager());
  /** 快捷键面板开合（模态；打开时全局快捷键挂起，仅面板内捕获）。 */
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const menuBarRef = useRef<EditorMenuBarHandle>(null);
  const difficultyTriggerRef = useRef<HTMLButtonElement>(null);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  /** 帮助弹窗开合（帮助菜单「使用帮助」）。 */
  const [helpOpen, setHelpOpen] = useState(false);
  const [skinOpen, setSkinOpen] = useState(false);
  const [songSetupDialog, setSongSetupDialog] = useState<{ open: boolean; mode: SongSetupMode }>({ open: false, mode: 'edit' });
  const [mapsetToolsOpen, setMapsetToolsOpen] = useState(false);
  const [songSetupImageChoices, setSongSetupImageChoices] = useState<string[]>([]);
  const [songSetupImagePreviews, setSongSetupImagePreviews] = useState<Record<string, string>>({});
  const [beatmapFilesOpen, setBeatmapFilesOpen] = useState(false);
  const [beatmapFileItems, setBeatmapFileItems] = useState<BeatmapFileItem[]>([]);
  const [beatmapFilesTick, setBeatmapFilesTick] = useState(0);
  const bumpBeatmapFiles = useCallback(() => setBeatmapFilesTick((n) => n + 1), []);
  const shortcutsOpenRef = useRef(shortcutsOpen);
  useEffect(() => {
    shortcutsOpenRef.current = shortcutsOpen;
  }, [shortcutsOpen]);
  /** 绑定版本（写覆盖后 +1 驱动重渲染读取最新键位显示）。 */
  const [shortcutsVersion, setShortcutsVersion] = useState(0);
  void shortcutsVersion;

  // ---- Phase 8：工程持久化状态 ----
  const [projectStore] = useState(() => new EditorProjectStore());
  /** 当前工程 id（首次保存时分配）。 */
  const projectIdRef = useRef<string | null>(null);
  const createdAtRef = useRef<number | null>(null);
  /** entryKey → 净化文件名（F.4 侧车映射；随工程持久化）。 */
  const sampleMapRef = useRef<Record<string, string>>({});
  /** 启动清缓存只跑一次（StrictMode 双执行防护）。 */
  const cacheStartedRef = useRef(false);
  /** 2026-10-05（工作项 B）：启动清缓存完成后才放开工程读路径（列表/自动保存）。 */
  /** 启动的本机缓存清理 / 恢复已完成（之后才放开自动缓存与云端列表）。 */
  const [cacheReady, setCacheReady] = useState(false);
  const [linkImportBusy, setLinkImportBusy] = useState(false);
  const [receivedBusy, setReceivedBusy] = useState(false);
  const receivedBusyRef = useRef(false);
  const onReceivedBusyChange = useCallback((busy: boolean) => {
    receivedBusyRef.current = busy;
    setReceivedBusy(busy);
  }, []);
  const linkImportBusyRef = useRef(false);
  const onLinkImportBusyChange = useCallback((busy: boolean) => {
    linkImportBusyRef.current = busy;
    setLinkImportBusy(busy);
  }, []);
  const autosaveRef = useRef<AutosaveScheduler | null>(null);
  const [dirty, setDirty] = useState(false);
  /** 导入 warnings 弹窗（不静默；null=关闭）。 */
  /**
   * 引导演示（2026-10-11）：引导走到某一步时临时调出平时藏着的界面——「+」与加线菜单、拖音效动画、「功能」菜单；
   * 位置按当时界面实际位置量一次，离开这一步就收起。
   * 这一步要高亮的卡片若被用户关掉了，引导期间临时打开（tutorialPanels，只影响显示、不存布局），否则目标不在页面上会被跳过。
   */
  const [tutorialPanels, setTutorialPanels] = useState<readonly PanelId[]>([]);
  const [tutorialDemo, setTutorialDemo] = useState<{
    id: TutorialDemoId;
    quick?: { x: number; y: number };
    cursor?: { from: { x: number; y: number }; to: { x: number; y: number } };
  } | null>(null);
  useEffect(() => {
    let raf = 0;
    const onDemo = (e: Event) => {
      const detail = (e as CustomEvent<TutorialDemoDetail>).detail;
      const id = detail?.demo ?? null;
      const panels = detail?.panels ?? [];
      const activeEditor = useStore.getState().view === 'editor';
      setTutorialPanels((cur) => {
        const next = activeEditor ? panels : [];
        return cur.join() === next.join() ? cur : next;
      });
      cancelAnimationFrame(raf);
      if (!id || !activeEditor || id === 'sidebar-expand') { setTutorialDemo(null); return; }
      if (id === 'footer-reveal') { setTutorialDemo({ id }); return; }
      // 等临时打开的卡片渲染、排版好再量位置
      raf = requestAnimationFrame(() => { raf = requestAnimationFrame(() => measure(id)); });
    };
    const measure = (id: TutorialDemoId) => {
      const rectOf = (sel: string) => {
        const r = document.querySelector(sel)?.getBoundingClientRect();
        return r && r.width > 0 && r.height > 0 ? r : null;
      };
      const timeline = timelineHostRef.current?.getBoundingClientRect();
      const library = rectOf('[data-tour="editor-library"]');
      const playfield = rectOf('[data-tour="editor-playfield"]');
      // 右键演示落在画面上一个真实物件上（离当前时间最近的可见物件；没有谱面就用编辑区中间）
      let target: { x: number; y: number } | null = null;
      if (playfield) {
        const { scale, ox, oy } = playfieldTransform(playfield.width, playfield.height);
        const now = clock.currentTime;
        let best: { x: number; y: number; d: number } | null = null;
        for (const d of derived.visibleAt(now, 'editor')) {
          const dist = Math.abs(d.time - now);
          if (!best || dist < best.d) best = { x: d.object.x, y: d.object.y, d: dist };
        }
        target = best
          ? { x: playfield.left + ox + best.x * scale, y: playfield.top + oy + best.y * scale }
          : { x: playfield.left + playfield.width / 2, y: playfield.top + playfield.height / 2 };
      }
      let cursor: { from: { x: number; y: number }; to: { x: number; y: number } } | undefined;
      if (id === 'drag-sample' && library && playfield) {
        cursor = {
          from: { x: library.left + library.width * 0.45, y: library.top + Math.min(library.height * 0.3, 160) },
          to: { x: playfield.left + playfield.width / 2, y: playfield.top + playfield.height / 2 },
        };
      } else if (id === 'right-click' && target) {
        cursor = { from: { x: target.x + 110, y: target.y + 80 }, to: target };
      } else if (id === 'right-box' && target && playfield) {
        const clampX = (x: number) => Math.min(playfield.right - 12, Math.max(playfield.left + 12, x));
        const clampY = (y: number) => Math.min(playfield.bottom - 12, Math.max(playfield.top + 12, y));
        cursor = {
          from: { x: clampX(target.x - 90), y: clampY(target.y - 70) },
          to: { x: clampX(target.x + 90), y: clampY(target.y + 70) },
        };
      }
      setTutorialDemo({
        id,
        quick: timeline ? { x: timeline.left + timeline.width * 0.62, y: timeline.bottom } : undefined,
        cursor,
      });
    };
    window.addEventListener(TUTORIAL_DEMO_EVENT, onDemo);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener(TUTORIAL_DEMO_EVENT, onDemo);
    };
  }, [derived, clock]);
  const [warningsDialog, setWarningsDialog] = useState<{ title: string; warnings: OsuParseWarning[] } | null>(null);
  /** 调试行断言用：最近保存时间戳 / 工程 id。 */
  const [, setLastSavedAt] = useState(0);
  // 文件 id 只由各 hook 写（projectIdRef 是读口；2026-10-08 本地工程列表删除后界面不再读它）。
  const [currentProjectId, setCurrentProjectId] = useState<string | null>(null);

  // ---- Phase 9：.osz 导入导出 / 工程资产状态 ----
  const [assetStore] = useState(() => new ProjectAssetStore());
  /** 内嵌样本文件名清单（随工程持久化；导入/恢复时维护）。 */
  const embeddedNamesRef = useRef<string[]>([]);
  const remoteAudioSeqRef = useRef(0);
  /** 谱面附带文件（皮肤图 / storyboard）的包内路径清单（2026-10-09；导入写、保存 / 导出读）。 */
  const extraFilesRef = useRef<string[]>([]);
  const [embeddedNames, setEmbeddedNames] = useState<string[]>([]);
  /** 页面级背景（.osz 导入）：ObjectURL state 驱动 <img> 背景层（cover+blur+黑罩）；ref 同步供卸载 revoke。 */
  const [bgUrl, setBgUrl] = useState<string | null>(null);
  /** 最近一次 load / error 的背景图 URL（跳转加载动画等它，2026-10-09）。 */
  const [bgLoadedUrl, setBgLoadedUrl] = useState<string | null>(null);
  // 跳转加载动画：本机缓存恢复完，且谱面背景图已加载出来（没有背景则不等）才算好
  usePageReady(editorPageReady({ cacheReady, bgUrl, bgLoadedUrl }));
  const bgUrlRef = useRef<string | null>(null);
  /** 谱面集难度清单（2026-10-08 切换难度；null = 单难度）：ref 供保存读取，state 驱动菜单。 */
  const difficultySetRef = useRef<DifficultySet | null>(null);
  const [difficultySet, setDifficultySetState] = useState<DifficultySet | null>(null);
  const setDifficultySet = (v: DifficultySet | null) => {
    difficultySetRef.current = v;
    setDifficultySetState(v);
  };
  const midiKey = midiTrackKey(currentProjectId ?? 'scratch', difficultySet?.currentId ?? 'main');
  const [midiTrack, updateMidiTrack, flushMidiTrack, midiMeta] = useMidiTrack(midiKey);
  const setMidiTrack = useCallback((edit: Parameters<typeof updateMidiTrack>[0]) => {
    updateMidiTrack(edit);
    history.markUnsaved();
  }, [history, updateMidiTrack]);
  const flushMidiTrackRef = useRef(flushMidiTrack);
  const midiDirtyRef = useRef(false);
  const midiMaxEndTimeRef = useRef(0);
  const wasMidiOpenRef = useRef(false);
  const activeMidiChannel = getActiveMidiChannel(midiTrack);
  const activeMidiTimbre = activeMidiChannel?.timbre ?? midiTrack.timbre;
  const activeMidiCustomSample =
    activeMidiChannel?.timbre === 'custom' ? (activeMidiChannel.customSample ?? null) : null;
  const activeMidiCustomKey = activeMidiCustomSample
    ? `${activeMidiCustomSample.id}:${activeMidiCustomSample.rootNote}`
    : '';
  const activeMidiTimbreRef = useRef<MidiTimbreId>(activeMidiTimbre);
  const activeMidiCustomSampleRef = useRef<MidiCustomSample | null>(activeMidiCustomSample);
  useLayoutEffect(() => {
    flushMidiTrackRef.current = flushMidiTrack;
    midiDirtyRef.current = midiMeta.dirty;
    activeMidiTimbreRef.current = activeMidiTimbre;
    activeMidiCustomSampleRef.current = activeMidiCustomSample;
  }, [flushMidiTrack, midiMeta.dirty, activeMidiTimbre, activeMidiCustomSample]);
  useLayoutEffect(() => { midiTrackRef.current = midiTrack; }, [midiTrack]);
  useEffect(() => {
    const enabledNotes = collectEnabledMidiNotes(midiTrack);
    let maxEnd = 0;
    for (const n of enabledNotes) {
      const end = n.time + n.length;
      if (end > maxEnd) maxEnd = end;
    }
    midiMaxEndTimeRef.current = maxEnd;
    viewport.setContentRange(0, Math.max(derived.maxEndTime, player.durationMs, maxEnd));
    midiScheduler.setTrackData(enabledNotes, midiTrack.muted);
    const resolvedChannels = resolveMidiChannels(midiTrack);
    const activeCh = getActiveMidiChannel(midiTrack);
    midiSampler.setChannelMixes(resolvedChannels, activeCh?.id ?? null);
  }, [midiTrack, midiScheduler, midiSampler, viewport, derived, player]);
  const enabledMidiTimbresKey = resolveMidiChannels(midiTrack)
    .filter((ch) => ch.enabled && isBuiltinMidiTimbre(ch.timbre))
    .map((ch) => ch.timbre)
    .join(',');
  const enabledCustomSamples = resolveMidiChannels(midiTrack)
    .filter((ch) => ch.enabled && ch.timbre === 'custom' && ch.customSample)
    .map((ch) => ch.customSample!);
  const enabledCustomSamplesKey = enabledCustomSamples
    .map((s) => `${s.id}:${s.rootNote}`)
    .join(',');
  useEffect(() => {
    midiSampler.setActiveTimbre(activeMidiTimbre, activeMidiCustomSample);
  }, [midiSampler, activeMidiTimbre, activeMidiCustomKey, activeMidiCustomSample]);
  useEffect(() => {
    if (midiOpen) {
      if (activeMidiTimbreRef.current === 'custom' && activeMidiCustomSampleRef.current) {
        void midiSampler.preloadCustomSample(activeMidiCustomSampleRef.current);
      } else {
        void midiSampler.preload(activeMidiTimbreRef.current);
      }
    } else if (wasMidiOpenRef.current) {
      midiSampler.stopAudition(40);
    }
    wasMidiOpenRef.current = midiOpen;
  }, [midiOpen, midiSampler]);
  useEffect(() => {
    if (midiOpen) {
      if (activeMidiTimbre === 'custom' && activeMidiCustomSample) {
        void midiSampler.preloadCustomSample(activeMidiCustomSample);
      } else {
        void midiSampler.preload(activeMidiTimbre);
      }
    }
  }, [midiOpen, midiSampler, activeMidiTimbre, activeMidiCustomKey, activeMidiCustomSample]);
  useEffect(() => {
    const extra = enabledMidiTimbresKey.split(',').filter(Boolean) as BuiltinMidiTimbreId[];
    for (const timbre of new Set(extra)) {
      void midiSampler.ensureTimbreLoaded(timbre);
    }
  }, [midiSampler, enabledMidiTimbresKey]);
  useEffect(() => {
    if (!enabledCustomSamplesKey) return;
    for (const s of enabledCustomSamples) {
      void midiSampler.getSamplesForChannel('custom', s);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [midiSampler, enabledCustomSamplesKey]);
  useEffect(() => {
    if (!midiOpen) return;
    let cancelled = false;
    void getMidiTimbreStates()
      .then((states) => {
        if (!cancelled) setMidiTimbreStates(states);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [midiOpen]);
  const handleDownloadMidiTimbre = useCallback(
    async (id: BuiltinMidiTimbreId) => {
      const info = getMidiTimbreCatalogItem(id);
      setMidiTimbreStates((prev) => ({
        ...prev,
        [id]: { ...prev[id], downloading: true, progress: 0, error: null },
      }));
      try {
        const next = await downloadMidiTimbrePack(id, (progress) => {
          setMidiTimbreStates((prev) => ({
            ...prev,
            [id]: { ...prev[id], downloading: true, progress, error: null },
          }));
        });
        setMidiTimbreStates((prev) => ({ ...prev, [id]: next }));
        midiSampler.invalidateTimbre(id);
        if (id === activeMidiTimbreRef.current) {
          void midiSampler.preload(id);
        } else {
          void midiSampler.ensureTimbreLoaded(id);
        }
        toast.success(`${info.name} 音色已保存`, {
          description: next.dirPath ? `本地路径：${next.dirPath}` : '已缓存到本地离线存储',
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setMidiTimbreStates((prev) => ({
          ...prev,
          [id]: { ...prev[id], downloading: false, error: msg },
        }));
        toast.error(`${info.name} 音色下载失败`, { description: msg });
      }
    },
    [midiSampler],
  );
  const handleDeleteMidiTimbre = useCallback(
    async (id: BuiltinMidiTimbreId) => {
      const info = getMidiTimbreCatalogItem(id);
      try {
        const next = await deleteMidiTimbrePack(id);
        setMidiTimbreStates((prev) => ({ ...prev, [id]: next }));
        midiSampler.invalidateTimbre(id);
        if (activeMidiTimbreRef.current === id) {
          void midiSampler.preload(id);
        }
        toast.success(`已删除 ${info.name} 本地音色`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        toast.error(`删除 ${info.name} 失败`, { description: msg });
      }
    },
    [midiSampler],
  );
  const customImportLock = useRef({ busy: false, serial: 0 });
  useLayoutEffect(() => {
    const lock = customImportLock.current;
    return () => {
      lock.serial++;
      if (lock.busy) {
        lock.busy = false;
        setImportingCustomMidiTimbre(false);
      }
    };
  }, [midiKey]);
  const handleImportCustomMidiTimbre = useCallback(
    async (target: CustomTimbreDropTarget, payload: CustomTimbreImportPayload) => {
      if (midiMeta.loading || midiKey !== midiTrackKey(projectIdRef.current ?? 'scratch', difficultySetRef.current?.currentId ?? 'main')) return;
      const channelsNow = resolveMidiChannels(midiTrackRef.current);
      if (target.mode === 'add' && channelsNow.length >= MAX_SYNTH_CHANNELS) {
        toast.info(`最多支持 ${MAX_SYNTH_CHANNELS} 个合成器，请拖到左侧已有合成器卡片上替换音色`);
        return;
      }
      const channelId = target.mode === 'replace' ? target.channelId : null;
      const request = beginCustomTimbreImport(customImportLock.current, channelId, () => ({
        projectId: projectIdRef.current,
        midiKey: midiTrackKey(projectIdRef.current ?? 'scratch', difficultySetRef.current?.currentId ?? 'main'),
        channelIds: resolveMidiChannels(midiTrackRef.current).map(ch => ch.id),
      }));
      if (!request) return;
      setImportingCustomMidiTimbre(true);
      let claim: Awaited<ReturnType<typeof importCustomMidiSample>> | undefined;
      let applied = false;
      try {
        let bytes: Uint8Array;
        let mime = 'audio/wav';
        let rawName: string;
        let source: 'library' | 'local';
        let entryKeyValue: string | undefined;

        if (payload.kind === 'library') {
          const url = entryKeyUrl(payload.entryKey);
          if (!url) throw new Error('无法解析音效库地址');
          const blob = await getAudioBlob(url, { maxBytes: CUSTOM_MIDI_MAX_BYTES });
          if (!request.owns()) return;
          const ab = await blob.arrayBuffer();
          if (!request.owns()) return;
          if (ab.byteLength <= 0) throw new Error('音效文件内容为空');
          if (ab.byteLength > CUSTOM_MIDI_MAX_BYTES) throw new Error('音效文件不能超过 20 MiB');
          bytes = new Uint8Array(ab);
          mime = blob.type || mime;
          rawName = payload.name;
          source = 'library';
          entryKeyValue = payload.entryKey;
        } else {
          const check = isSupportedCustomAudioFile(payload.file);
          if (!check.ok) throw new Error(check.reason);
          const ab = await payload.file.arrayBuffer();
          if (!request.owns()) return;
          if (ab.byteLength <= 0) throw new Error('音频文件内容为空');
          if (ab.byteLength > CUSTOM_MIDI_MAX_BYTES) throw new Error('音频文件不能超过 20 MiB');
          bytes = new Uint8Array(ab);
          mime = payload.file.type || mime;
          rawName = payload.file.name;
          source = 'local';
        }

        const decoded = await decodeAudioDataWithFallback(
          midiSampler.audioContext as unknown as AudioContext,
          bytes.slice().buffer,
          { allowSilentEmpty: false },
        );
        if (!request.owns()) return;
        const { rootNote, detectedPitch } = detectRootNoteFromAudioBuffer(decoded);
        const cleanName = stripAudioExtension(rawName).slice(0, MAX_CUSTOM_SAMPLE_NAME_LEN);
        claim = await importCustomMidiSample({ id: createCustomSampleId(), bytes, mime, name: cleanName }, new Set());
        if (!request.owns()) return;
        const { id } = claim;
        midiSampler.invalidateCustomSample(id);

        const customSample: MidiCustomSample = {
          id,
          name: cleanName,
          source,
          ...(entryKeyValue ? { entryKey: entryKeyValue } : {}),
          rootNote,
          detectedPitch,
          mime,
        };

        setMidiTrack((prev) => {
          const channels = resolveMidiChannels(prev);
          if (channelId !== null) {
            if (!channels.some(ch => ch.id === channelId)) return prev;
            applied = true;
            return setSynthChannelCustomSample(prev, channelId, customSample);
          }
          if (channels.length >= MAX_SYNTH_CHANNELS) return prev;
          applied = true;
          return addCustomSynthChannel(prev, customSample);
        });
        if (!applied) return;

        const rootLabel = midiNoteName(rootNote);
        toast.success(
          target.mode === 'replace'
            ? `已替换为自定义音色「${cleanName}」`
            : `已添加自定义音色「${cleanName}」`,
          {
            description:
              detectedPitch !== null
                ? `自动识别基准音高 ${rootLabel}，可在顶部「根音」微调`
                : `未检出明显音高，默认按 ${rootLabel} 移调，可在顶部「根音」校准`,
          },
        );

        await midiSampler.preloadCustomSample(customSample);
        if (!request.owns()) return;
        const voice = midiSampler.audition(rootNote, 0.8, channelId, customSample);
        window.setTimeout(() => voice.release(), 220);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (request.owns()) toast.error('导入自定义 MIDI 音色失败', { description: msg });
      } finally {
        claim?.release();
        if (claim?.created && !applied) void pruneUnreferencedCustomMidiSamples(undefined, new Set([claim.id]));
        if (request.finish()) setImportingCustomMidiTimbre(false);
      }
    },
    [midiKey, midiMeta.loading, midiSampler, setMidiTrack],
  );
  /** 多难度选择弹窗（>1 个 .osu 时；null=关闭）。 */
  const [difficultyDialog, setDifficultyDialog] = useState<OszDifficultyDialog | null>(null);
  const [stashedSamples, setStashedSamples] = useState<StashedSampleEntry[]>([]);
  const stashedSamplesRef = useRef<StashedSampleEntry[]>([]);
  const stashSeqRef = useRef(0);
  const updateStashedSamples = (updater: StashUpdater) => {
    const next = updater(stashedSamplesRef.current);
    stashedSamplesRef.current = next;
    setStashedSamples(next);
  };
  const { makeStashCommand, makeUnstashCommand, makeDismissMatchingStashCommand } =
    createSampleStashCommands(updateStashedSamples, () => String(++stashSeqRef.current));

  /** 2026-10-08 拖入音效浮窗（null = 关闭）；dragOverEditor = 拖动音效经过编辑区时的提示遮罩。 */
  const [addSampleDialog, setAddSampleDialog] = useState<AddSampleDialogState | null>(null);
  const [dragOverEditor, setDragOverEditor] = useState(false);
  const [dragOverFile, setDragOverFile] = useState(false);
  useEffect(() => {
    const clearDrop = () => {
      setDragOverEditor(false);
      setDragOverFile(false);
    };
    const preventUnhandledFileDragOver = (e: DragEvent) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault();
      }
    };
    const preventUnhandledFileDrop = (e: DragEvent) => {
      if (e.dataTransfer && (Array.from(e.dataTransfer.types).includes('Files') || e.dataTransfer.files.length > 0)) {
        e.preventDefault();
        clearDrop();
      }
    };
    window.addEventListener('dragend', clearDrop);
    window.addEventListener('blur', clearDrop);
    window.addEventListener('dragover', preventUnhandledFileDragOver);
    window.addEventListener('drop', preventUnhandledFileDrop);
    return () => {
      window.removeEventListener('dragend', clearDrop);
      window.removeEventListener('blur', clearDrop);
      window.removeEventListener('dragover', preventUnhandledFileDragOver);
      window.removeEventListener('drop', preventUnhandledFileDrop);
    };
  }, []);
  /** 四角范围与上方变换条；高频范围变化只更新局部外部 store。 */
  const [transformPopover, setTransformPopover] = useState<{ revision: number; manual: boolean } | null>(null);
  const [tfBoundsStore] = useState(() => createValueStore<SelectionBounds | null>(null));
  const tfInteractingRef = useRef(false);
  const tfDismissedRevisionRef = useRef<number | null>(null);
  const tfBaselineRef = useRef(new Map<string, TransformObjectState>());
  const tfGeometryKeyRef = useRef('');
  const tfOwnPreviewRef = useRef<GeometryPreview | null>(null);
  const tfOpenRef = useRef(false);
  const [tfDraft, setTfDraft] = useState<TransformDraft>({ rotate: 0, scale: 100 });
  /** 上次提交基线：胶囊每次松手提交后推进，下一次拖动按增量提交。 */
  const tfCommittedRef = useRef<TransformDraft>({ rotate: 0, scale: 100 });
  /**
   * 2026-10-08 红 / 绿线浮窗（点击时间轴上的线标签打开；null = 关闭）。优先按行 ID 定位；旧数据无 ID 时才用类型 + 时间：
   * 改动 / 撤销把行对象换新后仍能找回同一条线。activeTimingKeyRef 同步记（时间轴逐帧读，不等 React 重渲染）。
   */
  const [timingPopover, setTimingPopover] = useState<{ key: string; rowId?: string | null } | null>(null);
  const activeTimingRowIdRef = useRef<string | null>(null);
  const activeTimingKeyRef = useRef<string | null>(null);
  /**
   * 红 / 绿线区域标记（2026-10-09 用户要求，timeline/timingMarks.ts）：浮窗里勾起点 / 终点；时间轴物件行下沿画粉色线（读 ref）；
   * 改已标记的一条 → 全部跟着改。用户定只在本次编辑有效：不存档、不进撤销，换难度 / 导入时清空（useProjectOps）。
   */
  const [timingMarks, setTimingMarks] = useState<TimingMarks>(NO_TIMING_MARKS);
  const timingMarksRef = useRef(timingMarks);
  useEffect(() => {
    timingMarksRef.current = timingMarks;
  }, [timingMarks]);
  /** 浮窗锚点（时间轴逐帧上报；浮窗跟着线走，只重渲染浮窗本身）。 */
  const [timingAnchorStore] = useState(createTimingAnchorStore);
  /** 音量拖动事务进行中（整次拖动折叠为一步撤销）。 */
  const timingVolumeTxnRef = useRef(false);
  /** 音量拖动结束监听（pointerup / pointercancel / blur）；结束事务时一并移除。 */
  const timingVolumeAbortRef = useRef<AbortController | null>(null);
  /** 时间轴下方物件音量拖动事务进行中。 */
  const objectVolumeTxnRef = useRef(false);
  const objectVolumeAbortRef = useRef<AbortController | null>(null);
  const timingClickRef = useRef<(hit: { row: TimingPointRow; anchor: TimingAnchor } | null) => void>(() => {});
  const moveGreenTimingRef = useRef<(moves: readonly GreenLineMove[], opts?: { shiftObjectsDelta?: number; shiftObjectIds?: readonly string[] }) => void>(() => {});
  /** 导入报告弹窗（不静默；null=关闭）。 */
  const [importReport, setImportReport] = useState<OszImportReport | null>(null);
  /** 导出报告弹窗（文件清单 + 跳过清单；null=关闭）。 */
  const [exportReport, setExportReport] = useState<{ filename: string; report: OszExportReport } | null>(null);
  /** 工程列表（下拉切换；保存/删除后刷新）。 */
  // 2026-10-08 云端保存：接口客户端 / 历史记录列表 / 进行中提示 / 离开弹窗。
  const [cloudApi] = useState(() => createCloudApi());
  const [transferApi] = useState(() => createEditorTransferApi());
  const [sendOpen, setSendOpen] = useState(false);
  const [cloudSavesState, setCloudSavesState] = useState<{ userId: number | null; value: CloudSaveList | null }>({ userId: null, value: null });
  const [cloudErrorState, setCloudErrorState] = useState<{ userId: number | null; value: string | null }>({ userId: null, value: null });
  const [cloudBusy, setCloudBusy] = useState<string | null>(null);
  const [localProjects, setLocalProjects] = useState<LocalProjectSummary[] | null>(null);
  const [localProjectsError, setLocalProjectsError] = useState<string | null>(null);
  const [leavePrompt, setLeavePrompt] = useState<{ proceed: () => void; action?: 'join-live' } | null>(null);
  const [saveTargetPrompt, setSaveTargetPrompt] = useState<{
    sourceFolderPath: string;
    mapName: string;
    resolve: (choice: { target: LocalSaveTarget; dontRemindThisMap: boolean } | null) => void;
  } | null>(null);
  type CloseSaveRequest = { requestId: unknown; onTimeout?: () => void };
  const closeSaveRef = useRef<CloseSaveRequest | null>(null);
  const [localLeaveBusy, setLocalLeaveBusy] = useState(false);
  const retainingForLeaveRef = useRef(false);
  const cloudUserId = useStore((s) => s.user?.osu_id ?? null);
  const cloudSaves = cloudSavesState.userId === cloudUserId ? cloudSavesState.value : null;
  const cloudError = cloudErrorState.userId === cloudUserId ? cloudErrorState.value : null;
  const setCloudSaves = (value: CloudSaveList | null) => setCloudSavesState({ userId: useStore.getState().user?.osu_id ?? null, value });
  const setCloudError = (value: string | null) => setCloudErrorState({ userId: useStore.getState().user?.osu_id ?? null, value });
  const oszImportRef = useRef<HTMLInputElement>(null);
  const hsbImportRef = useRef<HTMLInputElement>(null);

  // 播放头显示时间：外部 store，只有底部时间标签订阅（2026-10-08 性能整改——原 useState 每 33ms
  // 整树重渲染编辑器，音效库列表长时一次 130ms+）。setTime 名称保留，调用点不变。
  const [timeStore] = useState(() => createValueStore(0));
  /** 细分线快速加线（2026-10-09）：时间轴每帧上报的命中，只有 QuickTimingAdd 订阅。 */
  const [quickAddStore] = useState(() => createValueStore<QuickAddHit | null>(null));
  const setTime = timeStore.set;
  const [playing, setPlaying] = useState(false);
  const [, setObjectCount] = useState(() => beatmap.objects.length);
  const [selectionCount, setSelectionCount] = useState(0);
  const [selectionRevision, setSelectionRevision] = useState(selection.revision);
  const [divisor, setDivisor] = useState(() => beatmap.data.editor.beatDivisor);
  const [zoom, setZoom] = useState(() => visibleMsToZoom(viewport.visibleDuration));
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [tool, setToolState] = useState<EditorTool>('select');
  const [editMode, setEditModeState] = useState<EditorEditMode>('sound');
  const [rate, setRateState] = useState(1);
  const [looping, setLooping] = useState(false);
  const rangeHighlightsRef = useRef<readonly RangeHighlight[]>([]);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>(EMPTY_SAVE_STATUS);
  const [historyLabels, setHistoryLabels] = useState({ undo: '', redo: '' });
  const [trackName, setTrackName] = useState<string | null>(null);
  const [trackDuration, setTrackDuration] = useState(0);
  const [audioGeneration, setAudioGeneration] = useState(0);
  const lastAudioBufferRef = useRef<typeof player.audioBuffer>(null);
  /**
   * 最近一次编辑器通知（toast 同发；2026-10-06 调试行删除后仅作记录）。记在 ref 里——原 useState
   * 每次通知都整树重渲染（2026-10-08 性能整改）。
   */
  const lastNoticeRef = useRef('');
  const [setNotice] = useState(() => (msg: string) => {
    lastNoticeRef.current = msg;
  });
  /** Phase 6：模型版本号（derived 任何变更 +1，驱动面板重渲染读取最新物件数据）。 */
  const [modelVersion, setModelVersion] = useState(0);
  /** Phase 6：放置默认值（无选中时 Hitsound 面板写入；新物件继承，见 tools.ts）。 */
  const [placementDefaults, setPlacementDefaults] = useState<{ hitSound: HitSoundFlags; hitSample: HitSample } | null>(null);
  const placementDefaultsRef = useRef(placementDefaults);
  useEffect(() => {
    placementDefaultsRef.current = placementDefaults;
  }, [placementDefaults]);
  const hitsoundClipboardRef = useRef<HitSoundClipboard | null>(null);
  /** 「功能」菜单开关（2026-10-08，本机记住；与布局分开存）。ref 供画布交互每次右键时查询。 */
  const [positionGrid, setPositionGrid] = useState<PositionGridPrefs>(() => loadPositionGrid());
  const positionGridRef = useRef(positionGrid);
  const updatePositionGrid = (next: PositionGridPrefs) => {
    cancelPlayfieldGestureRef.current();
    positionGridRef.current = next;
    setPositionGrid(next);
    savePositionGrid(next);
  };
  const togglePositionGrid = () => {
    const current = positionGridRef.current;
    updatePositionGrid({ ...current, enabled: !current.enabled });
  };
  const cyclePositionGridSpacing = () => {
    const current = positionGridRef.current;
    updatePositionGrid({ ...current,
      spacing: GRID_SPACINGS[(GRID_SPACINGS.indexOf(current.spacing) + 1) % GRID_SPACINGS.length] });
  };
  const editModeRef = useRef<EditorEditMode>('sound');
  const [distanceSnapEnabled, setDistanceSnapEnabled] = useState<boolean>(() => loadDistanceSnapEnabled());
  const distanceSnapEnabledRef = useRef(distanceSnapEnabled);
  const [distanceSpacing, setDistanceSpacingState] = useState<number>(() => normalizeDistanceSpacing(beatmap.data.editor.distanceSpacing));
  const distanceSpacingRef = useRef(distanceSpacing);
  const [altDsMode, setAltDsModeState] = useState<'idle' | 'invert' | 'adjusting-ds' | 'suppressed'>('idle');
  const altDsModeRef = useRef<'idle' | 'invert' | 'adjusting-ds' | 'suppressed'>('idle');
  const setAltDsMode = useCallback((next: 'idle' | 'invert' | 'adjusting-ds' | 'suppressed') => {
    if (altDsModeRef.current === next) return;
    altDsModeRef.current = next;
    setAltDsModeState(next);
  }, []);
  const altDsUsedRef = useRef(false);
  const [dsPopoverOpen, setDsPopoverOpen] = useState(false);
  const dsButtonRef = useRef<HTMLButtonElement>(null);
  const [dsButtonEl, setDsButtonEl] = useState<HTMLButtonElement | null>(null);
  const [dsBadgeVisible, setDsBadgeVisible] = useState(false);
  const dsBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playfieldInteractionRef = useRef<PlayfieldInteraction | null>(null);
  const dragDistanceInfoRef = useRef<{ time: number; excludeIds: ReadonlySet<string>; targetPoint: { x: number; y: number } | null } | null>(null);
  const lastPointerClientRef = useRef<{ x: number; y: number } | null>(null);

  const isEffectiveDistanceSnapEnabled = useCallback((): boolean => {
    if (editModeRef.current !== 'objects') return false;
    const mode = altDsModeRef.current;
    if (mode === 'adjusting-ds') return true;
    if (mode === 'invert') return !distanceSnapEnabledRef.current;
    return distanceSnapEnabledRef.current;
  }, []);

  const flashDsBadge = useCallback(() => {
    setDsBadgeVisible(true);
    if (dsBadgeTimerRef.current !== null) clearTimeout(dsBadgeTimerRef.current);
    dsBadgeTimerRef.current = setTimeout(() => {
      dsBadgeTimerRef.current = null;
      setDsBadgeVisible(false);
    }, 1200);
  }, []);
  useEffect(() => () => {
    if (dsBadgeTimerRef.current !== null) clearTimeout(dsBadgeTimerRef.current);
  }, []);

  const syncDistanceSpacingFromBeatmap = (raw: number) => {
    const normalized = normalizeDistanceSpacing(raw);
    distanceSpacingRef.current = normalized;
    setDistanceSpacingState(normalized);
  };

  const updateDistanceSpacing = (raw: number) => {
    const next = normalizeDistanceSpacing(raw);
    distanceSpacingRef.current = next;
    setDistanceSpacingState(next);
    beatmap.setEditorField('distanceSpacing', next);
    playfieldInteractionRef.current?.refreshDrag();
  };

  const toggleDistanceSnap = () => {
    const next = !distanceSnapEnabledRef.current;
    distanceSnapEnabledRef.current = next;
    setDistanceSnapEnabled(next);
    saveDistanceSnapEnabled(next);
    playfieldInteractionRef.current?.refreshDrag();
  };
  const [featurePrefs, setFeaturePrefs] = useState<EditorFeaturePrefs>(() => loadFeaturePrefs());
  const effectiveQuickHitsound = editMode === 'sound' && featurePrefs.quickHitsound;
  const quickHitsoundEnabledRef = useRef(featurePrefs.quickHitsound);
  const isQuickHitsoundActive = () => editModeRef.current === 'sound' && quickHitsoundEnabledRef.current;
  useEffect(() => {
    quickHitsoundEnabledRef.current = featurePrefs.quickHitsound;
  }, [featurePrefs.quickHitsound]);
  const instantTimelineSeekRef = useRef(featurePrefs.instantTimelineSeek);
  useEffect(() => {
    instantTimelineSeekRef.current = featurePrefs.instantTimelineSeek;
  }, [featurePrefs.instantTimelineSeek]);
  /** 右键手势处理（画布 effect 只建一次，经 ref 取最新处理器）。 */
  const quickHitsoundRef = useRef<(g: QuickHitsoundGesture, source: 'playfield' | 'timeline') => void>(() => {});

  // ---- Phase 7：试听器（样本解析→缓存→播放→序号回调，单测覆盖见 tests/editor/audition.test.ts）----
  const [auditioner] = useState(
    () =>
      new EditorAuditioner({
        resolver,
        cache: sampleCache,
        samplePointAt: (t) => beatmap.controlPoints.samplePointAt(t, beatmap.data.general),
        onNotice: (msg) => setNotice(msg),
      }),
  );

  // 导入、恢复和切换难度建立新基线，不能沿用上一张图的右键恢复记录或在途试听。
  useEffect(() => beatmap.subscribe((event) => {
    if (event.type === 'objects-removed' && event.objects.length === 0) {
      quickHitsoundToggle.clear();
      auditioner.stopUrl();
    }
  }), [beatmap, quickHitsoundToggle, auditioner]);

  // ---- Phase 7 起：滑条节点/部位聚焦（2026-10-05 直点部位编辑统一写口）----
  // PartFocus = 节点（头/折返/尾）或身子；Playfield 点击与 Tab 循环写同一处，
  // W/E/R、Shift / Ctrl + Q/W/E/R 经 resolveNodeEditTarget 作用于聚焦节点（无聚焦 → 物件级）。
  const [partFocus, setPartFocus] = useState<PartFocus | null>(null);
  /** 快捷键等长效回调读取的最新聚焦（避免闭包过期）。 */
  const partFocusRef = useRef<PartFocus | null>(null);
  /** 同步 state 与 ref 的聚焦写入（函数式更新，订阅回调内安全）。 */
  const updatePartFocus = (updater: (cur: PartFocus | null) => PartFocus | null) => {
    setPartFocus((cur) => {
      const next = updater(cur);
      partFocusRef.current = next;
      return next;
    });
  };
  /** 节点级路由读取：聚焦为节点集合时取下标数组，否则 null（body/无聚焦 → 物件级语义）。 */
  const focusedNodeIndicesForEdit = (): number[] | null => {
    const cur = partFocusRef.current;
    return cur?.kind === 'nodes' ? cur.nodeIndices : null;
  };

  // ---- 渲染模式（2026-10-05 双模式规格：gameplay 游玩动画 / editor 物件常显 + 编辑装饰）----
  // 默认 editor（音效编辑器主模式）；状态会话内保留。PlayfieldCanvas/interaction 每帧
  // 经 ref 读取（两者所在 effect 不随模式切换重建）。
  const [renderMode, setRenderModeState] = useState<RenderMode>(TOOL_RAIL_MODE_TOGGLE.defaultMode);
  const renderModeRef = useRef<RenderMode>(TOOL_RAIL_MODE_TOGGLE.defaultMode);
  const setRenderMode = (m: RenderMode) => {
    renderModeRef.current = m;
    setRenderModeState(m);
  };

  // ---- combo 数字位图字体：挂载后异步加载一次，未就绪回退 fillText。 ----
  const numberFontRef = useRef<BitmapNumberFont | null>(null);
  useEffect(() => {
    let live = true;
    void loadComboNumberFont().then((f) => {
      if (live) numberFontRef.current = f;
    });
    return () => {
      live = false;
    };
  }, []);

  // ---- Phase 7：音效库面板状态 ----
  /**
   * 面板布局（2026-10-08 可拆卡片：音效库 / Hitsound / 谱面音效组可停靠、浮出、关闭；时间轴波形与高度；
   * 底栏自动收起）。模型见 layout/panelLayout.ts；拖动中的逐帧位置只在 DockWorkspace 内部，松手才派发到这里。
   */
  const [layout, dispatchLayout] = useReducer(layoutReducer, undefined, initEditorLayout);
  const layoutRef = useRef(layout);
  useLayoutEffect(() => {
    layoutRef.current = layout;
  }, [layout]);
  /** 显示用布局：引导临时打开的卡片叠加在保存的布局上（不派发、不保存）。 */
  const shownLayout = useMemo(
    () => tutorialPanels.reduce((l, id) => layoutReducer(l, { type: 'open', id }), layout),
    [layout, tutorialPanels],
  );
  const [compactPanelRequest, setCompactPanelRequest] = useState<{ id: PanelId; serial: number } | null>(null);
  const revealPanel = (id: PanelId) => setCompactPanelRequest((previous) => ({ id, serial: (previous?.serial ?? 0) + 1 }));
  const [queueMountRequest, setQueueMountRequest] = useState<{ source: BeatmapEditorQueueSource; serial: number; beatmap: EditorBeatmapIdentity | null } | null>(null);
  const [reviewPanelHost, setReviewPanelHost] = useState<HTMLDivElement | null>(null);
  const startPanelDragRef = useRef<((id: PanelId, clientX: number, clientY: number) => void) | null>(null);
  const beatmapMeta = beatmap.data.metadata;
  const beatmapHasContent = beatmap.objects.length > 0 || beatmap.data.timingPoints.length > 0;
  const currentBeatmapInfo = useMemo(() => queueBeatmapIdentity(beatmapMeta, beatmapHasContent, currentProjectId), [beatmapHasContent, beatmapMeta, currentProjectId]);
  const getLoadedQueueBeatmap = () => queueBeatmapIdentity(beatmap.data.metadata,
    beatmap.objects.length > 0 || beatmap.data.timingPoints.length > 0, projectIdRef.current);
  const queueLoadRef = useRef<{ controller: AbortController; session: number } | null>(null);
  useEffect(() => {
    const abort = () => queueLoadRef.current?.controller.abort();
    const unsubscribe = useStore.subscribe((next, prev) => {
      if (next.view !== 'editor' || next.user?.osu_id !== prev.user?.osu_id || queueLoadRef.current?.session !== apiSessionVersion()) abort();
    });
    window.addEventListener('pagehide', abort);
    return () => {
      abort();
      unsubscribe();
      window.removeEventListener('pagehide', abort);
    };
  }, []);
  const loadQueueArchive = async (
    download: (signal: AbortSignal) => Promise<{ blob: Blob; filename: string }>,
    meta?: { beatmapId?: number | null; setId?: number | null },
  ) => {
    queueLoadRef.current?.controller.abort();
    const controller = new AbortController();
    const session = apiSessionVersion();
    queueLoadRef.current = { controller, session };
    const { signal } = controller;
    const isCurrent = () => !signal.aborted && apiSessionVersion() === session && useStore.getState().view === 'editor' &&
      (useStore.getState().user?.osu_id ?? null) === cloudUserId;
    try {
      if (!isCurrent()) return 'cancelled' as const;
      const { blob, filename } = await download(signal);
      if (!isCurrent()) return 'cancelled' as const;
      const file = new File([blob], filename, { type: 'application/x-osu-beatmap-archive' });
      return await doImportOsz(file, {
        signal, isCurrent, beatmapId: meta?.beatmapId ?? null, setId: meta?.setId ?? null,
      });
    } catch (err) {
      if (signal.aborted) return 'cancelled' as const;
      throw err;
    } finally {
      if (queueLoadRef.current?.controller === controller) queueLoadRef.current = null;
    }
  };
  const handleQueueLoadOsz = (
    downloadUrl: string,
    filename: string,
    meta?: { beatmapId?: number | null; setId?: number | null },
  ) => loadQueueArchive(async (signal) => {
    const res = await fetch(downloadUrl, { credentials: 'include', signal });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error || `下载 .osz 失败 (${res.status})`);
    }
    return { blob: await res.blob(), filename };
  }, meta);
  const handleQueueLoadLink = (osuUrl: string) => {
    const target = parseBeatmapDownloadLink(osuUrl);
    return loadQueueArchive((signal) => downloadBeatmapArchive(target, { signal }), target);
  };
  useEffect(() => saveLayout(layout), [layout]);
  /** 音效库数据版本（store 缓存/官方索引变化 +1，驱动徽记与缺失清单重算）。 */
  const [libVersion, setLibVersion] = useState(0);
  /** 音效库面板模式（缺失重绑，见 hitsound/rebindMode.ts；替换音效模式 2026-10-08 已删）。 */
  const [panelModes, setPanelModes] = useState<SoundPanelModes>(SOUND_PANEL_MODES_INITIAL);
  /** 缺失清单跳转请求（面板设置搜索词；focus=true 时聚焦搜索框）。 */
  const [panelFocus, setPanelFocus] = useState<{ query: string; ts: number; focus?: boolean } | null>(null);
  /** 已发起过惰性 exists 拉取的 entryKey（防重复；库数据变化后清空重判）。 */
  const existsAttemptedRef = useRef(new Set<string>());

  // 交互层读取的实时状态（避免重建 canvas/交互）。
  const divisorRef = useRef(divisor);
  useEffect(() => {
    divisorRef.current = divisor;
  }, [divisor]);
  const waveformVisibleRef = useRef(layout.timeline.waveform);
  useEffect(() => {
    waveformVisibleRef.current = layout.timeline.waveform;
  }, [layout.timeline.waveform]);

  const [objectSnapper] = useState(() => new ObjectSnapProvider(derived, selection));
  const [placement] = useState(
    () =>
      new PlacementController({
        beatmap,
        history,
        getDivisor: () => 4,
        getPlayheadTime: () => clock.currentTime,
        getSliderMultiplier: () => beatmap.data.difficulty.sliderMultiplier,
        notify: (msg) => {
          setNotice(msg);
          toast.warning(msg);
        },
        onObjectPlaced: (obj) => {
          selection.select(obj.id);
        },
      }),
  );
  useLayoutEffect(() => {
    placement.setHooks({
      getDivisor: () => divisorRef.current,
      getPositionSnap: (position, context) => {
        const nearby = snapToNearbyObject(position, objectSnapper.getTargets(clock.currentTime, renderModeRef.current));
        if (nearby) return nearby;
        if (
          context &&
          (context.stage === 'circle' || context.stage === 'slider-head') &&
          isEffectiveDistanceSnapEnabled()
        ) {
          const ring = computeDistanceSnapRing(derived, context.time, distanceSpacingRef.current, {
            replaceLeniencyMs: REPLACE_LENIENCY_MS,
          });
          if (ring) {
            const dsPoint = snapPointToDistanceRing(position, ring);
            if (dsPoint) return dsPoint;
          }
        }
        return snapToPositionGrid(position, positionGridRef.current);
      },
      getPlacementDefaults: () => placementDefaultsRef.current,
    });
  }, [placement, objectSnapper, clock, derived, isEffectiveDistanceSnapEnabled]);

  const setTool = (t: EditorTool) => {
    cancelTimelineGestureRef.current();
    placement.setTool(t);
    setToolState(placement.activeTool);
    if (placement.activeTool !== 'select') selection.clear();
  };

  const [pendingNewCombo, setPendingNewCombo] = useState(false);
  const [placementIsPlacing, setPlacementIsPlacing] = useState(false);
  const [, refreshComboSelection] = useReducer((v: number) => v + 1, 0);
  useEffect(() => placement.subscribe(() => {
    setToolState(placement.activeTool);
    setPendingNewCombo(placement.pendingNewCombo);
    setPlacementIsPlacing(placement.isPlacing);
  }), [placement]);
  useEffect(() => selection.subscribe(() => refreshComboSelection()), [selection]);
  const doToggleNewCombo = useCallback(() => {
    if (placement.editMode !== 'objects') return false;
    const objects = [...selection.ids].map((id) => beatmap.getObject(id)).filter((o): o is HitObject => !!o);
    if (objects.length > 0 && !placement.isPlacing) toggleSelectionNewCombo(history, objects);
    else placement.setPendingNewCombo(!placement.pendingNewCombo);
  }, [beatmap, history, placement, selection]);

  const liveViewerMapRef = useRef(false);
  const viewerFallbackRef = useRef(false);
  const [isLiveViewerMap, setIsLiveViewerMap] = useState(false);
  const liveDiffSwitchSeqRef = useRef(0);
  const [liveDiffLoadingId, setLiveDiffLoadingId] = useState<string | null>(null);
  const liveSessionRef = useRef<LiveSession | null>(null);
  const [liveViewerAssets] = useState(() => new LiveViewerAssetStore());
  const localProjectInstanceRef = useRef(0);
  const optimisticEmbeddedEditsRef = useRef(new Map<string, {
    projectId: string; filename: string; blob: Blob; sha256: string; version: number; rollback: () => void;
  }>());
  const mirrorOriginRef = useRef<MirrorOriginInfo | null>(null);
  const waitForViewerAssets = async () => {
    const session = liveSessionRef.current;
    await session?.waitForPendingViewerAssets();
    const missing = liveViewerAssets.getMissingAssets(session?.viewerManifest ?? null, beatmap.data);
    if (missing.length) throw new Error('直播资源尚未就绪，缺少' + missing.join('、') + '，请等待下载完成后重试');
  };
  const resetLiveViewerState = useCallback((clearAssets: boolean) => {
    optimisticEmbeddedEditsRef.current.clear();
    liveViewerMapRef.current = false;
    setIsLiveViewerMap(false);
    liveDiffSwitchSeqRef.current++;
    setLiveDiffLoadingId(null);
    liveSessionRef.current?.clearRemoteMapCache();
    if (clearAssets) {
      localProjectInstanceRef.current++;
      viewerFallbackRef.current = false;
      liveViewerAssets.clear();
      liveSessionRef.current?.clearIncompleteHostSamples();
    }
  }, [liveViewerAssets, setIsLiveViewerMap, setLiveDiffLoadingId]);
  const markLocalProjectLoaded = useCallback(() => {
    stashedSamplesRef.current = [];
    setStashedSamples([]);
    const session = liveSessionRef.current;
    resetLiveViewerState(true);
    // 建房或通过短码重新入房时，主播身份可能尚未确认。
    const phase = session?.getSnapshot?.().phase;
    if (session?.isActive && !session.isHost && phase !== 'starting' && phase !== 'joining') {
      void session.stop();
      setLiveRoomCode(null);
      toast.info('已打开本地谱面，并退出当前协同直播');
    }
  }, [resetLiveViewerState, setLiveRoomCode]);
  const liveReadOnlyMessage = () =>
    liveSessionRef.current?.getSnapshot().phase === 'reconnecting'
      ? '直播连接已中断，重连期间暂时只读'
      : liveSessionRef.current?.isViewingOtherDifficulty
        ? '正在查看其他难度（只读），切回主播当前难度后可编辑'
        : '当前为只读观看模式，请联系主播授予编辑权限';

  const setEditMode = (mode: EditorEditMode) => {
    if (mode === 'objects' && liveReadOnlyRef.current) {
      toast.info(liveReadOnlyMessage());
      return;
    }
    cancelTimelineGestureRef.current();
    if (mode === 'objects') {
      cancelPlayfieldGestureRef.current();
      if (isQuickHitsoundActive()) auditioner.stopUrl();
      tfDismissedRevisionRef.current = null;
      setMidiOpen(false);
    } else {
      setDsPopoverOpen(false);
      setAltDsMode('idle');
      dragDistanceInfoRef.current = null;
    }
    editModeRef.current = mode;
    placement.setEditMode(mode);
    history.setObjectEditingEnabled(mode === 'objects');
    setEditModeState(mode);
    setToolState(placement.activeTool);
  };

  useEffect(() => {
    const resetAlt = () => {
      altDsUsedRef.current = false;
      if (altDsModeRef.current !== 'idle') {
        setAltDsMode('idle');
        playfieldInteractionRef.current?.refreshDrag();
      }
    };
    const onPointerTrack = (e: PointerEvent) => {
      lastPointerClientRef.current = { x: e.clientX, y: e.clientY };
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Alt' || e.repeat) return;
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (useStore.getState().view !== 'editor') return;
      if (editModeRef.current !== 'objects') return;
      if (shortcutsOpenRef.current || editorInputBlocked()) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return;
      const isDraggingObject = dragDistanceInfoRef.current !== null;
      const wrap = playfieldHostRef.current?.parentElement ?? null;
      const pt = lastPointerClientRef.current;
      const pointerInPlayfield =
        !!wrap && !!pt && isClientPointInPlayfieldInnerRect(wrap, pt.x, pt.y);
      if (!isDraggingObject && !pointerInPlayfield) return;
      altDsUsedRef.current = true;
      setAltDsMode('invert');
      playfieldInteractionRef.current?.refreshDrag();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key !== 'Alt') return;
      if (altDsUsedRef.current) e.preventDefault();
      resetAlt();
    };
    const onWindowWheel = (e: WheelEvent) => {
      if (!e.altKey || editModeRef.current !== 'objects') return;
      const wrap = playfieldHostRef.current?.parentElement ?? null;
      const inPlayfieldEditArea =
        !!wrap && e.target instanceof Node && wrap.contains(e.target) && isClientPointInPlayfieldInnerRect(wrap, e.clientX, e.clientY);
      if (!inPlayfieldEditArea && altDsModeRef.current !== 'suppressed') {
        setAltDsMode('suppressed');
        playfieldInteractionRef.current?.refreshDrag();
      }
    };
    const onVisibilityChange = () => {
      if (document.hidden) resetAlt();
    };
    window.addEventListener('pointermove', onPointerTrack, { passive: true });
    window.addEventListener('pointerdown', onPointerTrack, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('wheel', onWindowWheel, { capture: true, passive: true });
    window.addEventListener('blur', resetAlt);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pointermove', onPointerTrack);
      window.removeEventListener('pointerdown', onPointerTrack);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('wheel', onWindowWheel, true);
      window.removeEventListener('blur', resetAlt);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [setAltDsMode]);

  // 导入、切难度、恢复云端版本都替换同一个模型实例；旧草稿不得进入新文件。
  useEffect(() => beatmap.subscribe((event) => {
    if (event.type === 'objects-removed' && event.objects.length === 0) placement.cancel();
  }), [beatmap, placement]);

  // ---- Phase 8：保存 / 导入 / 导出 ----

  /** 立即保存（Ctrl+S / 保存按钮 / 自动保存共用）：写 IndexedDB + markSaved——实现见 useProjectOps。 */

  /** 释放旧ObjectURL；恢复时立即保留完整样本清单，不随异步解码进度截断。 */
  const clearEmbeddedSamples = (names: readonly string[] = []) => {
    for (const url of embeddedUrlsRef.current.values()) { sampleCache.forget(url); URL.revokeObjectURL(url); }
    embeddedUrlsRef.current.clear();
    embeddedNamesRef.current = [...names];
    setEmbeddedNames([...names]);
  };

  /** 登记内嵌样本（ObjectURL 去重换新；清单保持有序）。 */
  const addEmbeddedSample = (filename: string, blob: Blob) => {
    const key = samplePathKey(filename);
    const old = embeddedUrlsRef.current.get(key);
    if (old) { sampleCache.forget(old); URL.revokeObjectURL(old); }
    embeddedUrlsRef.current.set(key, URL.createObjectURL(blob));
    if (!embeddedNamesRef.current.some((n) => samplePathKey(n) === key)) {
      embeddedNamesRef.current = [...embeddedNamesRef.current, filename].sort();
    }
    setEmbeddedNames([...embeddedNamesRef.current]); // 清单可能已安装，但新ObjectURL仍需刷新消费者。
  };

  /** 设置页面级背景（blob → ObjectURL；null 清除）。旧 URL 立即 revoke（工程切换无残留）。 */
  const setBackgroundBlob = (blob: Blob | null) => {
    if (bgUrlRef.current) {
      URL.revokeObjectURL(bgUrlRef.current);
      bgUrlRef.current = null;
    }
    if (!blob) {
      setBgUrl(null);
      return;
    }
    const url = URL.createObjectURL(blob);
    bgUrlRef.current = url;
    setBgUrl(url);
  };

  const editorAliveRef = useRef(true);
  const addSampleLocalUrlRef = useRef<string | null>(null);
  const addSampleDialogSerialRef = useRef(0);
  // 组件卸载：释放背景、内嵌样本与本机加入弹窗的 ObjectURL（切回音效库/工程切换无泄漏）。
  useEffect(() => {
    editorAliveRef.current = true;
    const embeddedUrls = embeddedUrlsRef.current;
    return () => {
      editorAliveRef.current = false;
      if (bgUrlRef.current) {
        URL.revokeObjectURL(bgUrlRef.current);
        bgUrlRef.current = null;
      }
      for (const url of embeddedUrls.values()) {
        sampleCache.forget(url);
        URL.revokeObjectURL(url);
      }
      embeddedUrls.clear();
      if (addSampleLocalUrlRef.current) {
        sampleCache.forget(addSampleLocalUrlRef.current);
        URL.revokeObjectURL(addSampleLocalUrlRef.current);
        addSampleLocalUrlRef.current = null;
      }
      liveViewerAssets.clear();
    };
  }, [sampleCache, liveViewerAssets]);

  // ---- 工程管理与导入/导出（2026-10-06 拆出：useProjectOps / useImportExport，行为不变）----
  const {
    resetForLiveProject,
    releaseLiveProject,
    restoreLiveHostCopy,
    promoteLiveRef,
    saveNowRef,
    saveCloudNowRef,
    cacheNowRef,
    baselineRef,
    applyBeatmapData,
    applyProject,
    prepareReceivedProject,
    refreshCloudSaves,
    loadMoreCloudSaves,
    doOpenCloudSave,
    doDeleteCloudSave,
    doDeleteCloudFile,
    listLocalProjects,
    doOpenLocalProject,
    doDeleteLocalProject,
    doClearOtherLocalProjects,
    discardUnsaved,
    discardUnsavedRef,
    doSwitchDifficulty,
    doCreateDifficulty,
    doApplySongSetup,
    replaceMainAudio,
    doDeleteDifficulty,
    markAudioReplaced,
  } = useProjectOps({
    onSaveStatus: patch => setSaveStatus(previous => ({ ...previous, ...patch })),
    onResetPreview: () => endVolumeDragsRef.current(),
    beatmap,
    derived,
    player,
    history,
    selection,
    viewport,
    projectStore,
    assetStore,
    isImporting: () => linkImportBusyRef.current || receivedBusyRef.current,
    cloudApi,
    getUser: () => useStore.getState().user,
    projectIdRef,
    createdAtRef,
    sampleMapRef,
    embeddedNamesRef,
    extraFilesRef,
    difficultySetRef,
    setDifficultySet,
    setDirty,
    setDivisor,
    setDistanceSpacing: syncDistanceSpacingFromBeatmap,
    setZoom,
    setTime,
    setTrackName,
    trackName,
    setLastSavedAt,
    setCurrentProjectId,
    setNotice,
    setCloudBusy,
    setProjectBusy: onReceivedBusyChange,
    setCloudSaves,
    setCloudError,
    clearEmbeddedSamples,
    addEmbeddedSample,
    setBackgroundBlob,
    clearTimingMarks: () => {
      setTimingMarks(NO_TIMING_MARKS);
      setArmedSampleIndexSync(null);
    },
    flushMidiTrack: () => flushMidiTrackRef.current(),
    isMidiDirty: () => midiDirtyRef.current,
    isLiveViewerMap: () => liveViewerMapRef.current,
    isLiveHost: () => !!liveSessionRef.current?.isHost && liveSessionRef.current.isActive,
    getLiveMapId: () => liveSessionRef.current?.mapId ?? null,
    getLiveViewerAssets: () => liveViewerAssets.snapshot(),
    waitForViewerAssets,
    waitForHostAssets: async () => { await liveSessionRef.current?.waitForPendingHostSamples({ requireComplete: true }); },
    persistFallbackAssets: async (pid) => {
      const onSaveSample = (filename: string, blob: Blob, prevVersion: number, nextVersion: number) => {
        const entry = optimisticEmbeddedEditsRef.current.get(samplePathKey(filename));
        if (entry && entry.projectId === pid && entry.filename === filename &&
            entry.blob === blob && entry.version === prevVersion) {
          entry.version = nextVersion;
        }
      };
      if (liveViewerMapRef.current || viewerFallbackRef.current) {
        const revision = history.revision;
        await liveViewerAssets.persistToAssetStore(assetStore, pid, onSaveSample);
        return { revision };
      }
      const session = liveSessionRef.current;
      const commits: (() => void)[] = [];
      const commit = () => commits.forEach(fn => fn());
      let revision = history.revision;
      for (let pass = 0; pass < 4; pass++) {
        await session?.waitForPendingHostSamples({ requireComplete: true });
        revision = history.revision;
        commits.push(await liveViewerAssets.persistEmbeddedSamplesToAssetStore(assetStore, pid, onSaveSample));
        if (history.revision === revision && !session?.hasIncompleteHostSamples()) return { commit, revision };
      }
      // Continuous edits must stay dirty even if the final download succeeds.
      await session?.waitForPendingHostSamples({ requireComplete: true });
      return { commit, revision };
    },
    onLocalProjectLoaded: markLocalProjectLoaded,
    ...(isTauriRuntime() ? {
      chooseLocalSaveTarget: ({ sourceFolderPath, mapName }) =>
        new Promise((resolve) => {
          const request = closeSaveRef.current;
          let settled = false;
          const prompt: NonNullable<typeof saveTargetPrompt> = {
            sourceFolderPath, mapName,
            resolve(choice) {
              if (settled) return;
              settled = true;
              if (request) request.onTimeout = undefined;
              setSaveTargetPrompt(null);
              resolve(choice);
            },
          };
          if (request) request.onTimeout = () => prompt.resolve(null);
          setSaveTargetPrompt(prompt);
        }),
      saveLocalFolder: async ({ record, boundFolderPath, target, sourceFolderPath, sourceGeneration, isLiveCopy, assets: assetStore, isCurrent }) => {
        if (!isCurrent()) throw new Error('谱面已切换');
        const pid = record.id;
        let exportBeatmap = structuredClone(record.beatmap);
        const unlinkLiveCopy = Boolean(isLiveCopy && target === 'client');
        const forceNewFolder = unlinkLiveCopy && !boundFolderPath;
        const sampleMap = buildSampleMap(collectReferencedEntryKeys(exportBeatmap), record.sampleMap);
        const set = record.difficultySet ? structuredClone(record.difficultySet) : null;
        const extraFiles = [...(record.extraFiles ?? [])];
        const fallbackAssets = liveViewerAssets.snapshot();
        const bgName = exportBeatmap.events.background;
        const [storedAudio, storedBg] = await Promise.all([
          assetStore.loadAudio(pid).catch(() => null),
          resolveStoredBackground(assetStore, pid, bgName),
        ]);
        const audio = storedAudio ?? fallbackAssets?.audio ?? null;
        const bg = storedBg ?? (bgName ? fallbackAssets?.background ?? null : null);
        const toBytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

        const otherDifficulties: OszOtherDifficulty[] = [];
        const siblingStoredList = set && !liveViewerMapRef.current ? await loadLocalSiblings(assetStore, pid, set) : [];
        const extraBackgrounds: { filename: string; bytes: Uint8Array }[] = [];

        const currentDiffId = set?.currentId ?? 'main';
        const loadExistingEmbedded = async (filename: string) => {
          const stored = await assetStore.loadEmbeddedSample(pid, filename).catch(() => null);
          const blob = stored ?? fallbackAssets?.getEmbeddedSample(filename) ?? null;
          return blob ? toBytes(blob) : null;
        };
        const baked = await bakeMultiDifficultyMidi({
          projectId: liveViewerMapRef.current ? null : pid,
          currentId: currentDiffId,
          beatmap: exportBeatmap,
          track: midiTrackRef.current,
          otherDifficulties: siblingStoredList.map((d) => ({ id: d.id, mode: d.mode, stored: d.stored })),
          preload: async (timbre) => {
            await midiSampler.ensureTimbreLoaded(timbre);
          },
          render: (notes, anchor, base) => renderChordPcm(midiSampler, notes, anchor, base),
          createLoadBase: (bm) =>
            createMidiBaseSampleLoader({
              context: midiSampler.audioContext,
              sampleFiles: bm.sampleFiles,
              loadEmbeddedSample: loadExistingEmbedded,
              resolveDefaultSampleUrl: (bank, name) => resolver.resolve(bank, name, 0),
            }),
          loadExistingEmbedded,
        });
        const currentOut = baked.difficulties.get(currentDiffId);
        if (currentOut) {
          exportBeatmap = currentOut.beatmap;
        }
        const midiFiles = baked.files;
        const midiWarnings: string[] = [];
        for (const out of baked.difficulties.values()) {
          for (const w of out.report.warnings) midiWarnings.push(w);
        }
        if (midiWarnings.length > 0) {
          toast.warning(midiWarnings.join('；'));
        }

        if (set && !liveViewerMapRef.current) {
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
          const otherBgs = new Set(
            otherDifficulties.flatMap((d) => (d.kind === 'beatmap' && d.beatmap.events.background ? [d.beatmap.events.background] : [])),
          );
          for (const name of otherBgs) {
            if (name.toLowerCase() === bgName?.toLowerCase()) continue;
            const b = await assetStore.loadBackgroundFile(pid, name).catch(() => null);
            if (b) extraBackgrounds.push({ filename: name, bytes: await toBytes(b.blob) });
          }
        }

        const sourceOsuNames = target === 'source' ? sourceSaveNames(set, siblingStoredList) : undefined;
        const built = await buildBeatmapFiles({
          resolveDefaultSampleUrl: (bank, name) => resolver.resolve(bank, name, 0),
          mergeCompositeAudio: (layers, opts) => mergeExportAudio(midiSampler.audioContext, layers, opts),
          sourceOsuNames,
          unlinkLiveCopy,
          beatmap: exportBeatmap,
          sampleMap,
          audio: audio ? { filename: audio.filename, bytes: await toBytes(audio.blob) } : null,
          background: bg ? { filename: bg.filename, bytes: await toBytes(bg.blob) } : null,
          loadEmbeddedSample: async (filename) => {
            const generated = midiFiles.get(filename);
            if (generated) return generated;
            const stored = await assetStore.loadEmbeddedSample(pid, filename).catch(() => null);
            const blob = stored ?? fallbackAssets?.getEmbeddedSample(filename) ?? null;
            return blob ? toBytes(blob) : null;
          },
          fetchSample: async (url) => toBytes(await getAudioBlob(url)),
          otherDifficulties,
          extraBackgrounds,
          extraSampleFiles: baked.addedSampleFiles,
          extraFiles,
          loadExtraFile: async (filename) => {
            const blob = await assetStore.loadExtraFile(pid, filename).catch(() => null);
            return blob ? toBytes(blob) : null;
          },
        });
        const zipBytes = await packStoredZip(built.files);
        if (!isCurrent()) throw new Error('谱面已切换，已取消本次保存');
        const saved = await saveLocalBeatmapFolder(
          zipBytes,
          unlinkLiveCopy ? `${beatmapFolderName(record.beatmap.metadata)} (Live Copy)` : beatmapFolderName(exportBeatmap.metadata),
          boundFolderPath,
          target === 'source' ? sourceFolderPath : null,
          sourceOsuNames?.filter((name): name is string => !!name) ?? [],
          target === 'source' ? { sourceGeneration } : forceNewFolder ? { forceNewFolder: true } : undefined,
        );
        return {
          folderName: saved.folderName,
          folderPath: saved.folderPath,
          writtenFiles: saved.writtenFiles,
          sourceReceipt: target === 'source' && set && saved.writtenOsuNames ? {
            ids: [set.currentId, ...siblingStoredList.map(d => d.id)],
            osuNames: built.osuNames,
            writtenOsuNames: saved.writtenOsuNames,
          } : undefined,
          skippedCount: built.report.skipped.length,
        };
      },
      onOpenLocalFolder: (folderPath) => {
        void openLocalFolder(folderPath).catch((err) => {
          toast.error(err instanceof Error ? err.message : '打开文件夹失败');
        });
      },
    } : {}),
  });
  const receivedMap = useReceivedMap({
    ready: cacheReady,
    userId: cloudUserId,
    api: transferApi,
    history,
    projectStore,
    assetStore,
    prepareProject: prepareReceivedProject,
    getCurrentProjectId: () => projectIdRef.current,
    saveCurrent: () => saveNowRef.current(),
    getDiscardCurrent: () => { const id = projectIdRef.current; return () => discardUnsaved(id); },
    isBusy: () => linkImportBusyRef.current || receivedBusyRef.current || !!cloudBusy,
    setBusy: onReceivedBusyChange,
  });
  const doAddBookmark = () => {
    const prev = beatmap.data.editor.bookmarks;
    const next = withBookmarkAdded(prev, clock.currentTime);
    if (next.length === prev.length && next.every((t, i) => t === prev[i])) return;
    history.execute(new SetBookmarksCommand(prev, next, '添加书签'));
  };
  const doRemoveClosestBookmark = () => {
    const prev = beatmap.data.editor.bookmarks;
    const { bookmarks: next, removed } = withClosestBookmarkRemoved(prev, clock.currentTime);
    if (removed === null) return;
    history.execute(new SetBookmarksCommand(prev, next, '移除书签'));
  };
  const doToggleBookmark = () => {
    const prev = beatmap.data.editor.bookmarks;
    const { bookmarks: next, added, time } = withBookmarkToggled(prev, clock.currentTime);
    if (time === null) return;
    history.execute(new SetBookmarksCommand(prev, next, added ? '添加书签' : '移除书签'));
  };
  const doSeekBookmark = (dir: -1 | 1) => {
    const target = adjacentBookmark(beatmap.data.editor.bookmarks, Math.round(clock.currentTime), dir);
    if (target === null) return;
    liveSession.breakFollow();
    clock.seek(target);
    viewport.followTime(clock.currentTime);
    setTime(clock.currentTime);
  };

  useModalEscape(receivedMap.loading, receivedMap.cancel);
  const {
    doCreateBeatmapFromAudio,
    doImportOsu,
    doExportOsu,
    doImportOsz,
    doExportOsz,
    doImportHsb,
    doExportHsb,
    importDevFixture,
    loadDemoTrack,
    loadLocalFile,
  } = useImportExport({
    resolveDefaultSampleUrl: (bank, name) => resolver.resolve(bank, name, 0),
    beatmap,
    player,
    history,
    assetStore,
    projectStore,
    // 导入完成 = 保存点基线（缓存 + 快照；不算显式保存、不上传云端）
    saveNowRef: baselineRef,
    onLocalPersisted: record => setSaveStatus({ local: { projectId: record.id, revision: history.revision, at: record.updatedAt }, cloud: null }),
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
    getExportContext: () => (useStore.getState().user?.osu_id ?? null) === cloudUserId ? cloudUserId : null,
    onLocalProjectLoaded: markLocalProjectLoaded,
    onMirrorOriginLoaded: (origin) => { mirrorOriginRef.current = origin; },
    isLiveViewerMap: () => liveViewerMapRef.current,
    waitForLiveAssets: () => liveViewerMapRef.current ? waitForViewerAssets()
      : liveSession.waitForPendingHostSamples({ requireComplete: true }),
    getLiveViewerAssets: () => liveViewerAssets.snapshot(),
    getMidiTrack: () => midiTrackRef.current,
    getMidiSampler: () => midiSampler,
    getFormatVersion: () => derived.formatVersion,
    flushMidiTrack: () => flushMidiTrackRef.current(),
    isMidiDirty: () => midiDirtyRef.current,
  });

  // ---- 协同直播（实时协同 + 自动消失画笔）----
  const [joinLiveOpen, setJoinLiveOpen] = useState(false);
  const applyingRemoteLiveRef = useRef(false);
  const syncingFollowRef = useRef(false);
  const liveReadOnlyRef = useRef(false);
  const [liveReadOnly, setLiveReadOnly] = useState(false);
  const lastFollowSeekAtRef = useRef(0);
  const followTimeRafRef = useRef<number | null>(null);
  const prevSampleFilesRef = useRef(structuredClone(beatmap.data.sampleFiles));

  useEffect(() => {
    return () => {
      if (followTimeRafRef.current !== null) {
        cancelAnimationFrame(followTimeRafRef.current);
        followTimeRafRef.current = null;
      }
    };
  }, []);
  const liveCallbacksRef = useRef<LiveSessionCallbacks>(NOOP_LIVE_CALLBACKS);
  const [liveSession] = useState(() => new LiveSession(NOOP_LIVE_CALLBACKS));
  useEffect(() => {
    liveSessionRef.current = liveSession;
  }, [liveSession]);
  const liveSnapshot = useSyncExternalStore(liveSession.subscribe, liveSession.getSnapshot);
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
    snapshot: LiveMapSnapshot; assets: LiveLocalAssetsInput;
    isSameProject: () => boolean; isCurrent: () => boolean;
  } | null> => {
    const seq = ++liveSnapshotSeqRef.current;
    const editRev = liveEditRevRef.current;
    const projectInstance = localProjectInstanceRef.current;
    const pid = projectIdRef.current;
    // replaceData mutates the existing model, so keeping the reference alone is unsafe.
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
        const stored = await assetStore.loadDifficulty(pid, entry.id).catch(() => null);
        if (!isLatestCollection()) return null;
        if (!stored || stored.kind !== 'beatmap') continue;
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
  }, [assetStore, beatmap, derived, liveViewerAssets]);

  const finalizeLiveExit = async () => {
    const viewer = liveViewerMapRef.current;
    // Keep fallback reads enabled even if the local store fails or Ctrl+S races this handoff.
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
    result: Extract<LiveDifficultyLoadResult, { ok: true }>,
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
    // 同房间断线又重连也属于另一次会话，不能仅比较下载前后的房间号。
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
      const accepted = await restoreLiveHostCopy(snapshot, context, (apply) => {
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
      return accepted && editorAliveRef.current && context.isCurrent();
    },
    onReconciledBeatmap: (data, conflictKeys) => {
      // This is still the same local project (especially for the host). Keep its files,
      // native save binding, media, difficulty selection and playhead in place.
      const previousBg = beatmap.data.events.background;
      applyingRemoteLiveRef.current = true;
      try {
        beatmap.replaceData({
          ...data,
          // Editor viewport settings, non-background events and raw file data never travel as ops.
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
        markAudioReplaced();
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
        // IndexedDB keys preserve case even when the live binding uses a different spelling.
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
        // A save may already have captured the sample binding without its bytes.
        history.markUnsaved();
        setDirty(true);
        if (pid && canPersist) {
          // Keep failed writes available for export and retry on explicit save.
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
            // 平滑优先：直连 300ms / WS 回退 450ms 容差 + 600ms 冷却，避免抖动引发连续硬 seek 卡顿。
            const driftThreshold = liveSession.isFollowingOverRtc() ? 300 : 450;
            const cooldownPassed = rateChanged || now - lastFollowSeekAtRef.current >= 600;
            if (cooldownPassed && Math.abs(clock.currentTime - target) > driftThreshold) {
              clock.seek(target);
              lastFollowSeekAtRef.current = now;
            }
          }
          if (player.audioContext?.state === 'suspended') {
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
            // 暂停快速拖动时按帧合并 React setTime，避免单帧多次整页重渲染。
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

  // 本地谱面变更 → 权威协同原子操作（replaceData 整图替换时改为触发主播切图快照同步）。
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
        // beginHostMapSwitch 已暂停发送旧图操作。断开只清理连接，还要释放本机直播绑定。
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
  }, [collectCurrentLiveSnapshotAndAssets, promoteLiveRef]);

  useEffect(() => {
    let suppressingReplace = false;
    const unsub = beatmap.subscribeChanges((events) => {
      if (events.some((e) => e.type === 'objects-removed' && e.objects.length === 0)) {
        // Invalidate immediately, including the debounce window before the next collection.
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
  }, [beatmap, liveSession, syncLiveHostIfNeeded]);

  // Direct entry and short links must pass the same unsaved-project guard.
  const joiningRef = useRef<string | null>(null);
  const requestLiveJoin = useCallback((code: string, fromRoute = false) => {
    if (joiningRef.current === code) return;
    const proceed = () => {
      joiningRef.current = code;
      setLiveRoomCode(code);
      void liveSession.joinRoom(code).then(ok => {
        if (!ok && useStore.getState().liveRoomCode === code) setLiveRoomCode(null);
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
  }, [beatmap, history, liveSession, setLiveRoomCode]);
  useEffect(() => {
    if (!cacheReady || !liveRoomCode) return;
    if (liveSession.getSnapshot().code === liveRoomCode && liveSession.isActive) return;
    if (useStore.getState().liveRoomCode === liveRoomCode) requestLiveJoin(liveRoomCode, true);
  }, [cacheReady, liveRoomCode, liveSession, requestLiveJoin]);

  // 画笔模式时在游玩区切换十字准星光标。
  useEffect(() => {
    const host = playfieldHostRef.current;
    if (!host) return;
    host.classList.toggle('live-pen-cursor', liveSnapshot.penActive);
  }, [liveSnapshot.penActive]);

  // 退出编辑器视图时自动结束/退出直播。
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
    // A local host may still have unpersisted samples from the previous broadcast.
    resetLiveViewerState(liveViewerMapRef.current);
    const promoted = await promoteLiveRef.current();
    if (!promoted.ok) { toast.error('未能开启直播：' + promoted.reason); return; }
    let result = await collectCurrentLiveSnapshotAndAssets();
    for (let retry = 0; retry < 2 && result?.isSameProject() && !result.isCurrent(); retry++) {
      result = await collectCurrentLiveSnapshotAndAssets();
    }
    if (!result?.isSameProject()) return;
    // If edits continue, create the room once. The welcome guard refreshes before sending.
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
  }, [cloudUserId, promoteLiveRef, collectCurrentLiveSnapshotAndAssets, setLiveRoomCode, resetLiveViewerState, syncLiveHostIfNeeded]);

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

  const ensureProjectId = useCallback(() => {
    if (!projectIdRef.current) {
      const now = Date.now();
      projectIdRef.current = `p_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      if (createdAtRef.current === null) createdAtRef.current = now;
      setCurrentProjectId(projectIdRef.current);
    }
    return projectIdRef.current;
  }, []);

  useEffect(() => {
    if (!beatmapFilesOpen) return;
    let cancelled = false;
    const pid = projectIdRef.current;
    const sampleMap = buildSampleMap(collectReferencedEntryKeys(beatmap.data), sampleMapRef.current);
    void collectBeatmapFileItems({
      projectId: pid,
      beatmap: beatmap.data,
      difficultySet: difficultySetRef.current,
      trackName,
      sampleMap,
      embeddedNames,
      extraFiles: extraFilesRef.current,
      assetStore,
      liveViewerMode: liveViewerMapRef.current,
      liveAudioBlob: liveViewerAssets.getAudio()?.blob ?? null,
      liveBackgroundBlob: liveViewerAssets.getBackground()?.blob ?? null,
      getLiveEmbeddedBlob: (name) => liveViewerAssets.getEmbeddedSample(name),
    }).then((items) => {
      if (!cancelled && editorAliveRef.current && projectIdRef.current === pid) {
        setBeatmapFileItems(items);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    beatmapFilesOpen,
    beatmapFilesTick,
    beatmap,
    beatmap.data,
    difficultySet,
    trackName,
    embeddedNames,
    bgUrl,
    currentProjectId,
    assetStore,
    liveViewerAssets,
  ]);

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
  }, [songSetupDialog.open, beatmap.data.events.background, currentProjectId, assetStore, bgUrl, liveViewerAssets]);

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

  const handleAddBeatmapFiles = async (
    files: File[],
  ): Promise<{ added: number; skipped: string[]; error?: string }> => {
    if (liveReadOnlyRef.current) return { added: 0, skipped: [], error: liveReadOnlyMessage() };
    if (files.length === 0) return { added: 0, skipped: [] };
    if (files.length > MAX_BATCH_ADD_FILES) {
      return { added: 0, skipped: [], error: `一次最多添加 ${MAX_BATCH_ADD_FILES} 个文件` };
    }
    const pid = ensureProjectId();
    const mainAudioLower = (trackName ?? beatmap.data.general.audioFilename ?? '').trim().toLowerCase();
    const skipped: string[] = [];
    let added = 0;

    for (const file of files) {
      const checked = sanitizeUploadedBeatmapFilename(file.name);
      if (!checked.ok) {
        skipped.push(`${file.name}（${checked.reason}）`);
        continue;
      }
      if (file.size <= 0 || file.size > MAX_SINGLE_ASSET_BYTES) {
        skipped.push(`${file.name}（文件为空或超过 ${Math.round(MAX_SINGLE_ASSET_BYTES / (1024 * 1024))}MB 限制）`);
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
          // A file upload may use different casing and leave the old IndexedDB key's version unchanged.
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
    const checked = validateReplacementAudioFile(file);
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
      markAudioReplaced();
      bumpBeatmapFiles();
      syncLiveHostIfNeeded();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '音频解码或写入失败' };
    }
  };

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
      setBackgroundBlob(null);
      bumpBeatmapFiles();
      return;
    }
    void resolveStoredBackground(assetStore, pid, nextBg).then(resolved => {
      if (!editorAliveRef.current || projectIdRef.current !== pid || bgSyncSeqRef.current !== seq) return;
      setBackgroundBlob(resolved?.blob ?? null);
      bumpBeatmapFiles();
    }).catch(() => {});
  }), [assetStore, beatmap, bumpBeatmapFiles]);

  const applyBackgroundImage = async (
    filename: string, blob: Blob | null, addExtra: boolean,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    const previousPid = projectIdRef.current;
    const projectChanged = { ok: false, error: '当前工程已切换' } as const;
    if (!isOsuBackgroundImageFilename(filename)) {
      return { ok: false, error: '背景图片仅支持 .jpg / .jpeg 格式（osu! 官方要求）' };
    }
    try {
      blob ??= previousPid ? (await resolveStoredBackground(assetStore, previousPid, filename))?.blob ?? null : null;
      if (blob) {
        if (blob.size > MAX_SINGLE_ASSET_BYTES) return { ok: false, error: '背景图片不能超过 2.5 MB' };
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

  const handleSetBackground = async (item: BeatmapFileItem) => {
    if (liveReadOnlyRef.current) return { ok: false as const, error: liveReadOnlyMessage() };
    return applyBackgroundImage(item.filename, item.blob ?? null, false);
  };

  const handleDropBackgroundImage = async (file: File) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    const checked = sanitizeUploadedBeatmapFilename(file.name);
    if (!checked.ok) { toast.error(checked.reason); return; }
    const result = await applyBackgroundImage(checked.filename, file, true);
    if (!result.ok) { toast.error(result.error); return; }
    toast.success(`已设为背景：${checked.filename}（Ctrl+Z 撤销）`);
  };

  const handleDeleteBeatmapFile = async (
    item: BeatmapFileItem,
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

  // 自动缓存（2026-10-08：只写本机记录，不算保存）：模型任何变更 600ms 防抖落盘；beforeunload 兜底 flush，
  // 并在有没保存的修改时触发浏览器自带的离开确认（刷新 / 关标签页网页不能自定义弹窗）。
  // （启动的缓存清理 / 恢复完成后才挂，避免恢复过程被当成新改动写回。）
  useEffect(() => {
    if (!cacheReady) return;
    const autosave = new AutosaveScheduler(() => { if (history.dirty && !liveViewerMapRef.current) void cacheNowRef.current(); }, 600);
    autosaveRef.current = autosave;
    const unsubscribe = watchHistoryCache(history, autosave);
    if (history.dirty) autosave.trigger();
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      autosave.flush();
      if (midiDirtyRef.current) void flushMidiTrackRef.current();
      if (!history.dirty && !midiDirtyRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      unsubscribe();
      autosave.dispose();
    };
  }, [history, cacheReady, cacheNowRef]);

  // 返回编辑器恢复最后打开的谱面；已同步的当前图也保留，未保存草稿恢复后仍置脏。
  useEffect(() => {
    if (cacheStartedRef.current) return;
    cacheStartedRef.current = true;
    void (async () => {
      if (!useStore.getState().liveRoomCode) {
        try {
          const { restored, unsaved } = await startupLocalCache(projectStore, assetStore);
          if (restored && !useStore.getState().liveRoomCode) {
            // 等背景图从本机读出并交给页面再标记恢复完（加载动画还要等图片真正加载出来，见 editorPageReady）
            await applyProject(restored);
            if (unsaved) { history.markUnsaved(); setDirty(true); }
            else setLastSavedAt(restored.updatedAt);
            toast.info(`已恢复上次打开的谱面：${restored.name}`);
          }
        } catch {
          // IndexedDB 不可用（隐私模式等）：以空文件启动
        }
      }
      setCacheReady(true);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const listLocalProjectsRef = useRef(listLocalProjects);
  useLayoutEffect(() => {
    listLocalProjectsRef.current = listLocalProjects;
  });
  const refreshLocalProjects = useCallback(async () => {
    try {
      const list = await listLocalProjectsRef.current();
      setLocalProjects(list);
      setLocalProjectsError(null);
    } catch (err) {
      setLocalProjectsError(err instanceof Error ? err.message : String(err));
    }
  }, []);
  const loadLocalThumb = useCallback(
    (projectId: string) =>
      assetStore
        .loadBackground(projectId)
        .then((bg) => bg?.blob ?? null)
        .catch(() => null),
    [assetStore],
  );

  // 云端历史记录（登录后）：进入编辑器 / 登录状态变化时拉取；每次存到云端 / 删除后由 useProjectOps 刷新。
  useEffect(() => {
    if (!cacheReady) return;
    void refreshCloudSaves();
    void refreshLocalProjects();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheReady, cloudUserId, currentProjectId]);

  // 离开守卫（2026-10-08）：有没保存的修改时换页面 / 浏览器后退先弹窗（lib/leaveGuard.ts；store 换页面前询问）。
  // 桌面端 Keep-Alive 壳下切换侧边栏不会卸载编辑器，未保存进度由主窗口关闭拦截（editorDirtyChanged/flushBeforeClose）守护。
  useEffect(
    () =>
      setLeaveGuard((proceed) => {
        if (getDesktopShell()?.sidebarNav) {
          if (receivedBusyRef.current && useStore.getState().view === 'editor') {
            toast.info('正在接收地图，请稍等或取消加载');
            return true;
          }
          return false;
        }
        if (receivedBusyRef.current) {
          toast.info('正在接收地图，请稍等或取消加载');
          return true;
        }
        if (liveSession.isActive && !liveSession.isHost) return false;
        if (!history.dirty && !midiDirtyRef.current) return false;
        setLeavePrompt({ proceed });
        return true;
      }),
    [history, liveSession],
  );

  // History combines the project and Live locks. Either can change independently.
  useEffect(
    () =>
      history.subscribe(() => {
        setDirty(history.dirty);
        liveReadOnlyRef.current = history.readOnly;
        setLiveReadOnly(history.readOnly);
      }),
    [history],
  );

  // 与音效库试听互斥（SoundCard wavesurfer 走 playingPath；谱面预览 sharedAudio 走 stopBeatmapPreview）。
  useEffect(() => {
    useStore.getState().setPlayingPath(null);
    stopBeatmapPreview();
  }, []);

  // Phase 7：音效库数据订阅（上传/删除后 communityFiles 缓存更新 → 徽记/缺失清单即时重算）。
  useEffect(
    () =>
      soundLibraryService.subscribe(() => {
        existsAttemptedRef.current.clear();
        setLibVersion((v) => v + 1);
      }),
    [],
  );

  // Phase 7：预热官方索引与库列表（面板数据 + exists 判定的官方半边）。
  useEffect(() => {
    void soundLibraryService.getOfficialSounds().catch(() => {});
    void soundLibraryService.getOfficialTree().catch(() => {});
    void soundLibraryService.listLibraries().catch(() => {});
  }, []);

  // Phase 7：谱面引用的 entryKey 惰性拉取目录（unknown → yes/no），完成后刷新缺失清单。
  useEffect(() => {
    const pending = collectReferencedEntryKeys(beatmap.data).filter(
      (k) => !existsAttemptedRef.current.has(k) && soundLibraryService.exists(k) === 'unknown',
    );
    if (pending.length === 0) return;
    for (const k of pending) existsAttemptedRef.current.add(k);
    void Promise.all(pending.map((k) => soundLibraryService.loadExists(k))).then(() =>
      setLibVersion((v) => v + 1),
    );
  }, [modelVersion, libVersion, beatmap]);

  // Phase 7：「已绑定 N」反查索引（模型任何变更后重建；O(物件数)）。
  const boundCounts = useMemo(() => {
    void modelVersion; // 版本计数依赖：derived 任何变更后重建
    return buildBindingUsageIndex(beatmap.data);
  }, [modelVersion, beatmap]);

  // Phase 7：缺失引用清单（exists=no；unknown 不误判）。
  const missingRefs = useMemo(() => {
    void modelVersion;
    void libVersion;
    return findMissingRefs(beatmap.data, (k) => soundLibraryService.exists(k));
  }, [modelVersion, libVersion, beatmap]);

  // 时钟状态 → React + 协同直播播放态锚点广播。
  useEffect(
    () =>
      clock.subscribe(() => {
        setPlaying(clock.isPlaying);
        if (liveSession.isActive && !syncingFollowRef.current && liveSession.getSnapshot().followClientId === null) {
          liveSession.updateLocalPresence(
            { timeMs: clock.currentTime, isPlaying: clock.isPlaying, rate: player.playbackRate },
            true,
          );
        }
      }),
    [clock, liveSession, player],
  );

  // DEV：可闻时钟观测（window.__osuClockDebug：原始 / 画面时间与输出延迟估计，验证同步用）。
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as { __osuClockDebug?: unknown };
    w.__osuClockDebug = {
      raw: () => audioClock.currentTime,
      visual: () => clock.currentTime,
      latencyMs: () => outputLatency.read(),
      playing: () => clock.isPlaying,
    };
    return () => {
      delete w.__osuClockDebug;
    };
  }, [audioClock, clock, outputLatency]);

  // 播放器状态 → React + 波形（换了音频才重算 1ms peaks——setBuffer 同一 buffer 直接返回；
  // 2026-10-08 修复：原先调音量 / 开关循环等任何通知都整首重算，一次 20–30ms，调音量明显卡）。
  useEffect(
    () =>
      player.subscribe(() => {
        waveform.setBuffer(player.audioBuffer);
        setTrackDuration(player.durationMs);
        if (player.audioBuffer !== lastAudioBufferRef.current) {
          lastAudioBufferRef.current = player.audioBuffer;
          setAudioGeneration((g) => g + 1);
        }
      }),
    [player, waveform],
  );

  // 内容末尾 = max(末物件, 轨长)（Phase 4 既定改法）；滚动范围与自动暂停共用。
  const getContentEnd = () => Math.max(derived.maxEndTime, player.durationMs, midiMaxEndTimeRef.current);

  // Changing a skin also replaces queued URLs and loop voices before old URLs are released.
  useEffect(() => {
    const apply = () => {
      const runtime = getCustomSkinRuntime();
      for (const [url, buffer] of runtime?.decoded ?? []) sampleCache.prime(url, buffer);
      auditioner.stopUrl();
      stopPreviewSlideLoop();
      scheduler.setEvents(eventTable.events);
      slideLoops.reset();
      slideLoops.setSliders(buildSlideLoopSpecs(beatmap, derived));
    };
    apply();
    return subscribeSkinRuntime((old) => {
      apply();
      for (const url of old?.decoded.keys() ?? []) sampleCache.forget(url);
    });
  }, [sampleCache, auditioner, scheduler, eventTable, slideLoops, beatmap, derived]);

  // Phase 6：事件表 → scheduler（初始 + 防抖重建后换表）。
  // 2026-10-05（A2/L2）：同一重建节拍换滑条循环区间规格（slideLoops）。
  useEffect(() => {
    const apply = () => {
      scheduler.setEvents(eventTable.events);
      slideLoops.setSliders(buildSlideLoopSpecs(beatmap, derived));
    };
    apply();
    return eventTable.subscribe(apply);
  }, [eventTable, scheduler, slideLoops, beatmap, derived]);

  // 2026-10-08 谱面音效组：文件表 / 红绿线 / 物件变化 → 面板重算；文件表变化另立即重建事件表
  // （新查找结果即刻预取，避免首次发声晚到）。
  const [beatmapRev, setBeatmapRev] = useState(0);
  const [difficultyRev, setDifficultyRev] = useState(0);
  const lastSliderMultiplierRef = useRef(beatmap.data.difficulty.sliderMultiplier);
  const [timingRows, setTimingRows] = useState(() => [...beatmap.controlPoints.rows]);
  const [armedSampleIndex, setArmedSampleIndex] = useState<number | null>(null);
  const armedSampleIndexRef = useRef<number | null>(null);
  const setArmedSampleIndexSync = useCallback((next: number | null) => {
    armedSampleIndexRef.current = next;
    setArmedSampleIndex(next);
  }, []);
  const [wheelState, setWheelState] = useState<{ open: boolean; x: number; y: number; hoveredSector: number | null }>({
    open: false,
    x: 0,
    y: 0,
    hoveredSector: null,
  });
  const wheelStateRef = useRef(wheelState);
  const setWheelStateSync = useCallback((update: typeof wheelState | ((prev: typeof wheelState) => typeof wheelState)) => {
    const next = typeof update === 'function' ? update(wheelStateRef.current) : update;
    wheelStateRef.current = next;
    setWheelState(next);
  }, []);
  const lastPointerRef = useRef({ x: typeof window !== 'undefined' ? window.innerWidth / 2 : 400, y: typeof window !== 'undefined' ? window.innerHeight / 2 : 300 });
  useEffect(
    () => {
      lastSliderMultiplierRef.current = beatmap.data.difficulty.sliderMultiplier;
      return beatmap.subscribe((e) => {
        if (e.type === 'difficulty-changed') {
          if (beatmap.data.difficulty.sliderMultiplier !== lastSliderMultiplierRef.current) {
            lastSliderMultiplierRef.current = beatmap.data.difficulty.sliderMultiplier;
            setDifficultyRev((n) => n + 1);
          }
          return;
        }
        if (e.type === 'combo-recalculated' || e.type === 'metadata-changed') return;
        if (e.type === 'control-points-changed') setTimingRows([...beatmap.controlPoints.rows]);
        setBeatmapRev((n) => n + 1);
        if (e.type === 'sample-files-changed') eventTable.flush();
      });
    },
    [beatmap, eventTable],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sampleGroupsView = useMemo(() => buildSampleGroups(beatmap.data, stashedSamples), [beatmapRev, stashedSamples]);
  const wheelSlots = useMemo(
    () => buildSampleIndexWheelSlots(sampleGroupsView.groups, beatmap.data.sampleGroupNames, beatmap.data.pinnedSampleIndices),
    [sampleGroupsView, beatmap.data.sampleGroupNames, beatmap.data.pinnedSampleIndices],
  );
  const wheelSlotsRef = useRef(wheelSlots);
  useLayoutEffect(() => {
    wheelSlotsRef.current = wheelSlots;
  });
  const timingHitObjects = useMemo(
    () =>
      derived.objects.map((d) => ({
        id: d.object.id,
        kind: d.object.kind,
        time: d.object.time,
        endTime: d.endTime,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [beatmapRev, difficultyRev, derived],
  );
  // 红 / 绿线浮窗对应的线已不在谱面里（撤销删线 / 换难度）→ 关闭；只是数值变了（含撤销 / 重做）→ 浮窗显示新值。
  const timingPopoverRow = timingPopover
    ? resolveTimingPopover(beatmap, timingPopover)
    : null;
  useEffect(() => {
    if (timingPopover && !timingPopoverRow) closeTimingPopoverRef.current();
  }, [timingPopover, timingPopoverRow]);

  // Phase 6：rAF（onTimeChange）之外的兜底排程——后台/降频标签页 rAF 可能低至 1Hz，
  // 100ms 间隔 < 250ms lookahead 保证事件总在发声时刻之前排程（update 幂等，游标防重）。
  // slideLoops.update 同节拍（循环声道逐帧重算活跃区间，100ms 兜底同样收敛）。
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => {
      scheduler.update();
      slideLoops.update();
      midiScheduler.update();
      if (!editorActiveRef.current && liveSession.isActive && !syncingFollowRef.current && liveSession.getSnapshot().followClientId === null) {
        liveSession.updateLocalPresence({ timeMs: clock.currentTime, isPlaying: clock.isPlaying, rate: player.playbackRate });
      }
      // Hidden canvases sleep, but background playback must still stop at the end.
      if (clock.isPlaying && clock.currentTime >= Math.max(derived.maxEndTime, player.durationMs, midiMaxEndTimeRef.current) + 700) clock.pause();
    }, 100);
    return () => clearInterval(id);
  }, [playing, clock, derived, liveSession, player, scheduler, slideLoops, midiScheduler]);

  // 组件卸载：停掉全部循环声道（避免切回音效库后残留循环音）与循环试听。
  // 注意只 reset 不 dispose：dev StrictMode 双挂载会跑一遍 cleanup，useState 单例
  // 在第二轮挂载复用——dispose 会把实例永久杀死（循环声道静默）；reset 只停音清
  // tracker，实例可继续用（与 scheduler 同一生命周期哲学；真实卸载后整个对象图
  // 随视图 GC）。
  useEffect(() => () => {
    stopPreviewSlideLoop();
    slideLoops.reset();
    midiScheduler.reset();
  }, [slideLoops, midiScheduler]);

  // Playfield + 指针交互。
  // 几何预览（滑条锚点/整体拖动与时间轴拖尾折返共用；2026-10-14）：Playfield 与时间轴读同一份，
  // 任一画布拖动中双画布同步；预览只影响绘制，模型提交由各手势的命令负责。
  const geometryPreviewRef = useRef<GeometryPreview | null>(null);
  const setGeometryPreview = (preview: GeometryPreview | null) => {
    geometryPreviewRef.current = preview;
    liveSession.sendLocalPreview(preview ? [...preview.objects] : null);
  };
  useEffect(() => {
    const host = playfieldHostRef.current;
    if (!host) return;
    // 框选矩形（interaction onBoxChange 写入，PlayfieldCanvas 每帧读取绘制；quick = 右键加音效的粉色框）。
    let boxSelectRect: BoxSelectRect | null = null;
    const playfield = new PlayfieldCanvas(
      host,
      derived,
      clock,
      {
        onTimeChange: (t) => {
          // hitsound 排程：每帧把未来 ~250ms 窗口内事件排到 AudioContext 时间线。
          scheduler.update();
          // sliderslide 循环声道：每帧从播放头重算活跃区间（sobe，seek 天然安全）。
          slideLoops.update();
          midiScheduler.update();
          // 逐帧回调刷新时间显示：播放中节流 33ms；暂停中（平滑跳转动画）每帧都刷新，落点精确。
          if (Math.abs(t - lastShownTimeRef.current) >= (clock.isPlaying ? 33 : 0.5)) {
            lastShownTimeRef.current = t;
            setTime(t);
          }
          if (liveSession.isActive && !syncingFollowRef.current && liveSession.getSnapshot().followClientId === null) {
            liveSession.updateLocalPresence({ timeMs: t, isPlaying: clock.isPlaying, rate: player.playbackRate });
          }
        },
      },
      {
        selection,
        ghostProvider: () => placement.getGhost(),
        getEditMode: () => placement.editMode,
        getPositionGrid: () => positionGridRef.current,
        getDistanceSnapOverlay: (): DistanceSnapOverlay | null => {
          if (placement.editMode !== 'objects' || !isEffectiveDistanceSnapEnabled()) return null;
          const temporary = altDsModeRef.current === 'invert' || altDsModeRef.current === 'adjusting-ds';
          const dragInfo = dragDistanceInfoRef.current;
          if (dragInfo) {
            const ring = computeDistanceSnapRing(derived, dragInfo.time, distanceSpacingRef.current, {
              excludeIds: dragInfo.excludeIds,
            });
            return ring ? { ring, targetPoint: dragInfo.targetPoint, temporary } : null;
          }
          const ghost = placement.getGhost();
          if (ghost && (ghost.kind === 'circle' || (ghost.kind === 'slider' && ghost.anchors.length === 0))) {
            const ring = computeDistanceSnapRing(derived, ghost.time, distanceSpacingRef.current, {
              replaceLeniencyMs: REPLACE_LENIENCY_MS,
            });
            if (!ring) return null;
            const targetPoint = ghost.kind === 'circle' ? { x: ghost.x, y: ghost.y } : ghost.cursor;
            return { ring, targetPoint, temporary };
          }
          if (altDsModeRef.current === 'adjusting-ds') {
            const selectedAnchor =
              selection.size > 0 ? findDistanceSnapAnchor(beatmap.objects, selection.ids) : null;
            const ring = selectedAnchor
              ? computeDistanceSnapRing(derived, selectedAnchor.time, distanceSpacingRef.current, {
                  excludeIds: new Set(selection.ids),
                })
              : computeDistanceSnapRing(
                  derived,
                  beatmap.controlPoints.snapTime(Math.max(0, clock.currentTime), divisorRef.current),
                  distanceSpacingRef.current,
                  { replaceLeniencyMs: REPLACE_LENIENCY_MS },
                );
            return ring ? { ring, targetPoint: null, temporary: true } : null;
          }
          return null;
        },
        getGeometryPreview: () => geometryPreviewRef.current,
        onSelectionBoundsChange: tfBoundsStore.set,
        getContentEndTime: getContentEnd,
        // 中央框显示谱面背景图时 canvas 透明化（DOM 层 img 在下透出）。
        getBackgroundImageVisible: () => bgUrlRef.current !== null,
        // 直点部位编辑：聚焦部位高亮（节点红环 / body 红边），每帧读 ref。
        getPartFocus: () => partFocusRef.current,
        // 渲染模式（gameplay/editor），每帧读 ref（切换无需重建 canvas）。
        getRenderMode: () => renderModeRef.current,
        getBoxSelectRect: () => boxSelectRect,
        getNumberFont: () => numberFontRef.current,
        getSkin: () => getCustomSkinRuntime()?.renderer ?? null,
        getLiveOverlay: () => liveSession.overlay,
        isActive: () => editorActiveRef.current,
        getOffscreenIds: () => offscreenObjectIdSetRef.current,
      },
    );
    playfieldCanvasRef.current = playfield;
    const interaction = attachPlayfieldInteraction(playfield.canvasElement, {
      derived,
      selection,
      clock,
      placement,
      history,
      onGeometryPreview: setGeometryPreview,
      getPositionGrid: () => positionGridRef.current,
      getDistanceSnap: () => ({ enabled: isEffectiveDistanceSnapEnabled(), spacing: distanceSpacingRef.current }),
      onDistanceSnapDrag: (info) => {
        dragDistanceInfoRef.current = info;
      },
      isInputBlocked: () => tfInteractingRef.current || linkImportBusyRef.current || receivedBusyRef.current || editorInputBlocked(),
      // 直点部位编辑：点击部位 → 选中（物件级）后写部位聚焦（与 Tab 同一写口）。
      onPartHit: (hit, wasSoleSelected) => doPartHitRef.current(hit, wasSoleSelected),
      getRenderMode: () => renderModeRef.current,
      onBoxChange: (rect) => {
        boxSelectRect = rect;
      },
      // 右键快速加音效（「功能」菜单开关；右键删除物件已删除）。
      isQuickHitsoundEnabled: () => isQuickHitsoundActive(),
      onQuickHitsound: (g) => quickHitsoundRef.current(g, 'playfield'),
    });

    // 协同直播游玩区光标上报 + 画笔模式（捕获阶段优先接管左键落笔，避免误触发物件点选/拖拽）。
    const pfCanvas = playfield.canvasElement;
    let activeStrokeId: string | null = null;
    let activeStrokePointerId = -1;
    let swallowStrokePointerId = -1;
    const finishActiveStroke = (swallowRemainingPointer: boolean) => {
      if (activeStrokeId === null) return;
      liveSession.endBrushStroke(activeStrokeId);
      if (swallowRemainingPointer && activeStrokePointerId !== -1) {
        swallowStrokePointerId = activeStrokePointerId;
        try { pfCanvas.releasePointerCapture(activeStrokePointerId); } catch { /* ignore */ }
      }
      activeStrokeId = null;
      activeStrokePointerId = -1;
    };
    const unsubscribePen = liveSession.subscribe(() => {
      if (!liveSession.getSnapshot().penActive && activeStrokeId !== null) finishActiveStroke(true);
    });
    const toOsuCoords = (e: PointerEvent): { x: number; y: number } | null => {
      const rect = pfCanvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const { scale, ox, oy } = playfieldTransform(rect.width, rect.height);
      if (scale <= 0) return null;
      return { x: (e.clientX - rect.left - ox) / scale, y: (e.clientY - rect.top - oy) / scale };
    };
    const onLivePointerDown = (e: PointerEvent) => {
      swallowStrokePointerId = -1;
      if (!liveSession.getSnapshot().penActive || e.button !== 0 || editorInputBlocked()) return;
      const pt = toOsuCoords(e);
      if (!pt) return;
      e.preventDefault();
      e.stopPropagation();
      const id = liveSession.startBrushStroke(pt.x, pt.y, clock.currentTime);
      if (!id) return;
      activeStrokeId = id;
      activeStrokePointerId = e.pointerId;
      try { pfCanvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    };
    const onLivePointerMove = (e: PointerEvent) => {
      if (swallowStrokePointerId !== -1 && e.pointerId === swallowStrokePointerId) {
        if ((e.buttons & 1) === 0) {
          // 画布外或窗口失焦期间已松开左键，恢复后续鼠标移动处理。
          swallowStrokePointerId = -1;
        } else {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }
      if (!liveSession.isActive) return;
      const pt = toOsuCoords(e);
      if (!pt) return;
      liveSession.updateLocalPresence({
        area: 'playfield',
        cursor: pt,
        timeMs: clock.currentTime,
        isPlaying: clock.isPlaying,
        rate: player.playbackRate,
      });
      if (activeStrokeId !== null && e.pointerId === activeStrokePointerId) {
        e.preventDefault();
        e.stopPropagation();
        liveSession.appendBrushPoint(activeStrokeId, pt.x, pt.y);
      }
    };
    const onLivePointerUp = (e: PointerEvent) => {
      if (swallowStrokePointerId !== -1 && e.pointerId === swallowStrokePointerId) {
        // 主动释放捕获会先收到 lostpointercapture，仍需拦截后续抬起或取消。
        if (e.type === 'lostpointercapture') return;
        e.preventDefault();
        e.stopPropagation();
        swallowStrokePointerId = -1;
        return;
      }
      if (activeStrokeId === null || e.pointerId !== activeStrokePointerId) return;
      e.stopPropagation();
      finishActiveStroke(false);
    };
    const onWindowLivePointerEnd = (e: PointerEvent) => {
      if (swallowStrokePointerId === -1 || e.pointerId !== swallowStrokePointerId) return;
      if (e.target === pfCanvas) return;
      swallowStrokePointerId = -1;
    };
    const onLivePointerLeave = () => {
      if (!liveSession.isActive) return;
      liveSession.updateLocalPresence({ area: null, cursor: null }, true);
    };
    pfCanvas.addEventListener('pointerdown', onLivePointerDown, true);
    pfCanvas.addEventListener('pointermove', onLivePointerMove, true);
    pfCanvas.addEventListener('pointerup', onLivePointerUp, true);
    pfCanvas.addEventListener('pointercancel', onLivePointerUp, true);
    pfCanvas.addEventListener('lostpointercapture', onLivePointerUp, true);
    pfCanvas.addEventListener('pointerleave', onLivePointerLeave);
    window.addEventListener('pointerup', onWindowLivePointerEnd, true);
    window.addEventListener('pointercancel', onWindowLivePointerEnd, true);

    playfieldInteractionRef.current = interaction;
    cancelPlayfieldGestureRef.current = interaction.cancel;
    return () => {
      unsubscribePen();
      finishActiveStroke(true);
      pfCanvas.removeEventListener('pointerdown', onLivePointerDown, true);
      pfCanvas.removeEventListener('pointermove', onLivePointerMove, true);
      pfCanvas.removeEventListener('pointerup', onLivePointerUp, true);
      pfCanvas.removeEventListener('pointercancel', onLivePointerUp, true);
      pfCanvas.removeEventListener('lostpointercapture', onLivePointerUp, true);
      pfCanvas.removeEventListener('pointerleave', onLivePointerLeave);
      window.removeEventListener('pointerup', onWindowLivePointerEnd, true);
      window.removeEventListener('pointercancel', onWindowLivePointerEnd, true);
      playfieldInteractionRef.current = null;
      dragDistanceInfoRef.current = null;
      cancelPlayfieldGestureRef.current = () => {};
      interaction.dispose();
      playfieldCanvasRef.current = null;
      playfield.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [derived, clock, selection, history, beatmap, placement, player, scheduler, slideLoops]);

  // Timeline（滚动范围 = max(谱面内容, 轨长)）。
  useEffect(() => {
    const host = timelineHostRef.current;
    if (!host) return;
    viewport.setContentRange(0, getContentEnd());
    const timeline = new TimelineCanvas(host, {
      derived,
      clock,
      viewport,
      selection,
      getDivisor: () => divisorRef.current,
      getRangeHighlights: () => rangeHighlightsRef.current,
      ghostProvider: () => placement.getGhost(),
      waveform,
      getWaveformVisible: () => waveformVisibleRef.current,
      onZoomChange: setZoom,
      getPartFocus: () => partFocusRef.current,
      // 物件轨道部位级点选（2026-10-07）：命中 → 写部位聚焦（单节点/身子；与 Playfield 同一写口）。
      onPartHit: (hit, wasSole) => doPartHitRef.current(hit, wasSole, 'timeline'),
      getNumberFont: () => numberFontRef.current,
      getSkin: () => getCustomSkinRuntime()?.renderer ?? null,
      // 2026-10-08：点击红 / 绿线标签 → 浮窗（ref 取最新处理器，effect 只建一次）；打开中的线高亮 + 锚点上报。
      onTimingClick: (hit) => timingClickRef.current(hit),
      canDragGreenTiming: () => !liveReadOnlyRef.current && !history.readOnly,
      onGreenTimingMove: (moves, opts) => moveGreenTimingRef.current(moves, opts),
      getActiveTiming: () => {
        const key = activeTimingKeyRef.current;
        return key ? resolveTimingPopover(derived.beatmap, { key, rowId: activeTimingRowIdRef.current }) : null;
      },
      onActiveTimingAnchor: (a) => timingAnchorStore.set(a),
      getTimingMarks: () => timingMarksRef.current,
      // 细分线快速加红 / 绿线（2026-10-09）：光标停在细分线上 → 时间轴下边缘外出现「+」（QuickTimingAdd）
      onQuickAddHover: (hit) => quickAddStore.set(hit),
      // 右键快速加音效：物件轨道单击 = 单个节点 / 拖框 = 时间范围内物件。
      isQuickHitsoundEnabled: () => isQuickHitsoundActive(),
      onQuickHitsound: (g) => quickHitsoundRef.current(g, 'timeline'),
      onSecondaryAction: () => {
        if (!placement.isPlacing) return false;
        placement.secondaryClick();
        return true;
      },
      onDeleteObject: (id) => {
        if (placement.editMode !== 'objects') return;
        const object = beatmap.getObject(id);
        if (object) history.execute(new RemoveObjectsCommand([object]));
      },
      // 时间轴拖尾折返（2026-10-14，lazer DragArea 语义）：拖动中经共享几何预览双画布同步，
      // 松手一步撤销；音效专注不允许拖尾（与删除同一层门控）。
      onGeometryPreview: setGeometryPreview,
      getGeometryPreview: () => geometryPreviewRef.current,
      isObjectEditing: () => placement.editMode === 'objects' && !placement.isPlacing,
      onObjectTimeMove: (changes) => {
        if (placement.editMode !== 'objects' || placement.isPlacing) return;
        history.execute(new MoveObjectTimesCommand(beatmap, changes));
      },
      onSliderTailAdjust: (id, spanCount) => {
        if (placement.editMode !== 'objects') return;
        const object = beatmap.getObject(id);
        if (!object || object.kind !== 'slider' || object.spanCount === spanCount) return;
        const updated = structuredClone(object);
        updated.spanCount = spanCount;
        resizeSliderSpanArrays(updated, spanCount);
        history.execute(new SetSliderSpanStateCommand(object, snapshotSliderSpans(updated)));
      },
      isInputBlocked: () => tfInteractingRef.current || linkImportBusyRef.current || receivedBusyRef.current || editorInputBlocked(),
      getLiveOverlay: () => liveSession.overlay,
      onPointerPosition: (pos) => {
        if (!liveSession.isActive) return;
        liveSession.updateLocalPresence(
          pos
            ? {
                area: 'timeline',
                cursor: { x: pos.timeMs, y: pos.normY },
                timeMs: clock.currentTime,
                isPlaying: clock.isPlaying,
                rate: player.playbackRate,
              }
            : { area: null, cursor: null },
          pos === null,
        );
      },
      onUserScrub: () => liveSession.breakFollow(),
      isActive: () => editorActiveRef.current,
    });
    timelineCanvasRef.current = timeline;
    cancelTimelineGestureRef.current = () => timeline.cancelInteraction();
    const unsub = derived.subscribe(() => viewport.setContentRange(0, getContentEnd()));
    const unsubPlayer = player.subscribe(() => viewport.setContentRange(0, getContentEnd()));
    return () => {
      unsub();
      unsubPlayer();
      timelineCanvasRef.current = null;
      timeline.dispose();
      cancelTimelineGestureRef.current = () => {};
      setGeometryPreview(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [derived, clock, viewport, selection, history, player, waveform]);

  // 整曲全览轴：kiai/break 带 + 红绿线 + 播放头 + 标准书签蓝线，
  // 点击/拖动 = 按比例 seek（scrub 既有模式：拖动中暂停、松手按原状态恢复）。
  useEffect(() => {
    const host = overviewHostRef.current;
    if (!host) return;
    const overview = new OverviewCanvas(host, {
      derived,
      clock,
      getTrackLength: () => player.durationMs,
      getRangeHighlights: () => rangeHighlightsRef.current,
      viewport,
      onScrub: (t) => {
        viewport.setCenterTime(t); // 详细时间轴跟随播放头
        lastShownTimeRef.current = t;
        setTime(t);
      },
      getLiveOverlay: () => liveSession.overlay,
      onUserScrub: () => liveSession.breakFollow(),
      isActive: () => editorActiveRef.current,
    });
    overviewCanvasRef.current = overview;
    return () => {
      overviewCanvasRef.current = null;
      overview.dispose();
    };
  }, [derived, clock, viewport, player, setTime, liveSession]);

  // 全局滚轮调时间（布局整改 §4 硬需求）：编辑器根挂 wheel（passive:false）。
  // 上滚（deltaY<0）= 往前（更早），下滚 = 往后（更晚）——2026-10-06 起滚轮落点
  // 方向性吸附到网格线上（wheelSnapSeekTime）：**播放中 = 1/1 整拍线**，
  // **暂停时 = 工具栏当前选择的拍点细分线**（divisorRef，详细时间轴右端下拉；
  // 线距 = beatLength/divisor，即 60000 ÷ 当前 BPM ÷ 拍点细分数）；
  // 按住 Shift = 4 倍线距（4 根线一跳）；触摸板小增量累计阈值；播放中 seek 后继续播放。
  // 排除区（可滚动面板/输入控件）放行原生滚动。修饰键（2026-10-08 用户定，routeWheel）：Ctrl / Cmd+滚轮 =
  // 节奏细分（全编辑器，上滚 = 更细；拦截浏览器页面缩放）；Alt+滚轮 = 上方时间轴缩放（画布内由 TimelineCanvas
  // 按固定中央标记缩放，右端控件区同样以中心缩放）/ 中间编辑区音量（VolumeControl 先行）。
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const acc = new WheelStepAccumulator();
    const divisorAcc = new WheelStepAccumulator();
    const dsAcc = new WheelStepAccumulator();
    const applyWheelSeek = (e: WheelEvent) => {
      if (linkImportBusyRef.current || shortcutsOpenRef.current || editorInputBlocked()) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? WHEEL_STEP_THRESHOLD_PX : 1;
      const steps = acc.push(seekWheelDelta(e) * unit); // Shift 时浏览器可能报成横向
      if (steps === 0) return;
      // 平滑跳转动画中按目标累加（lazer CurrentTimeAccurate），快速连滚不因动画中间值少走。
      const cur = clock.targetTime;
      const { beatLength, time: refTime } = beatmap.controlPoints.timingPointAt(cur);
      const divisor = clock.isPlaying ? 1 : divisorRef.current; // 播放 1/1；暂停跟随工具栏当前细分
      const step = (beatLength / divisor) * (e.shiftKey ? 4 : 1);
      const next = clampSeekTime(wheelSnapSeekTime(cur, steps, step, refTime), getContentEnd());
      if (next === cur) return;
      liveSession.breakFollow();
      // 滚轮跳转时画面以 300ms OutQuint 过渡；播放继续，目标随可闻时钟推进。
      // 距离 > 5s 保留直接定位，暂停时仍精确落到目标。
      if (instantTimelineSeekRef.current) {
        clock.seek(next);
        viewport.setCenterTime(next);
      } else {
        clock.seekSmoothly(next);
        if (!clock.seekAnimating) viewport.setCenterTime(next);
      }
    };
    wheelSeekRef.current = applyWheelSeek;
    const onWheel = (e: WheelEvent) => {
      if (linkImportBusyRef.current) return;
      if (e.defaultPrevented) return; // 子元素已处理（时间轴画布 Alt 缩放）
      // 任一弹窗 / 帮助 / 引导 / 快捷键面板开着：滚轮不调时间、不改细分、不缩放（2026-10-11 交互审查）。
      if (shortcutsOpenRef.current || editorInputBlocked()) return;
      // 2026-10-08 ppy Alt+滚轮音量：鼠标在中间编辑区（或音量条上）时优先交给音量条，消费了就不调时间。
      const wrap = playfieldHostRef.current?.parentElement ?? null;
      const inCentral =
        !!wrap && e.target instanceof Node && wrap.contains(e.target) && isClientPointInPlayfieldInnerRect(wrap, e.clientX, e.clientY);
      const timelineRow = timelineHostRef.current?.parentElement ?? null;
      const inTimeline = (!!timelineRow && e.target instanceof Node && timelineRow.contains(e.target)) ||
        (e.target instanceof Element && !!e.target.closest('[data-testid="timeline-volume-lane"]'));
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? WHEEL_STEP_THRESHOLD_PX : 1;
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && dsButtonRef.current && e.target instanceof Node && dsButtonRef.current.contains(e.target)) {
        e.preventDefault();
        const dsSteps = dsAcc.push(e.deltaY * unit);
        if (dsSteps === 0) return;
        updateDistanceSpacing(stepDistanceSpacing(distanceSpacingRef.current, -dsSteps));
        flashDsBadge();
        return;
      }
      const action = routeWheel(e, inCentral ? 'central' : inTimeline ? 'timeline' : 'other', placement.editMode);
      if (action === 'distance-spacing') {
        e.preventDefault();
        const dsSteps = dsAcc.push(e.deltaY * unit);
        if (dsSteps !== 0) {
          updateDistanceSpacing(stepDistanceSpacing(distanceSpacingRef.current, -dsSteps));
        }
        altDsUsedRef.current = true;
        setAltDsMode('adjusting-ds');
        playfieldInteractionRef.current?.refreshDrag();
        flashDsBadge();
        return;
      }
      if (action === 'divisor') {
        e.preventDefault();
        const divSteps = divisorAcc.push(e.deltaY * unit);
        if (divSteps === 0) return;
        const next = stepDivisor(divisorRef.current, -divSteps); // 上滚（deltaY<0）= 下一档（更细）
        if (next === divisorRef.current) return;
        beatmap.setEditorField('beatDivisor', next);
        setDivisor(next);
        return;
      }
      if (action === 'zoom') {
        e.preventDefault();
        viewport.zoomBy(Math.pow(1.002, -e.deltaY * unit));
        viewport.saveTimelineZoom(beatmap.data.editor);
        setZoom(visibleMsToZoom(viewport.visibleDuration));
        return;
      }
      if (action !== 'seek') return;
      if (!shouldHandleWheel(e.target)) return;
      applyWheelSeek(e);
    };
    root.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      wheelSeekRef.current = () => {};
      root.removeEventListener('wheel', onWheel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beatmap, clock, viewport, player, derived]);

  const selectedObjects = (): HitObject[] =>
    [...selection.ids]
      .map((id) => beatmap.getObject(id))
      .filter((o): o is HitObject => o !== undefined)
      .sort((a, b) => a.time - b.time);

  /** 复制到内部剪贴板 + 系统剪贴板（stable 文本）。返回复制数量。 */
  const doCopy = (): number => {
    const objects = selectedObjects();
    if (objects.length === 0) return 0;
    clipboardRef.current = copyObjects(objects);
    const text = serializeClipboardText(objects, beatmap.objects, (o) => beatmap.comboInfoOf(o));
    if (navigator.clipboard) void navigator.clipboard.writeText(text).catch(() => {});
    return objects.length;
  };

  // ---- 2026-10-14 选区变换（ppy stable 作曲菜单，见 playfield/selectionTransforms）----

  /** 提交一组变换条目为一步撤销；全都没变化时提示。 */
  const commitTransform = (label: string, entries: readonly TransformEntry[]) => {
    if (entries.length === 0) {
      toast.info('选区没有可变换的物件');
      return;
    }
    history.execute(new TransformObjectsCommand(label, entries));
  };

  /** 反选：结束时间取派生数据（滑条 = 自身时长；转盘 = endTime）。 */
  const doTransform = (kind: TransformKind) => {
    if (placement.editMode !== 'objects' || placement.isPlacing) return;
    const objects = selectedObjects();
    if (objects.length === 0) return;
    switch (kind) {
      case 'reverse': {
        const endById = new Map(derived.objects.map((d) => [d.object.id, d.endTime]));
        const targets = objects.map((o) => ({ object: o, endTime: endById.get(o.id) ?? o.time }));
        commitTransform('反选', buildReverseEntries(targets));
        break;
      }
      case 'flip-h':
        commitTransform('左右翻转', buildFlipEntries(objects, 'h'));
        break;
      case 'flip-v':
        commitTransform('上下翻转', buildFlipEntries(objects, 'v'));
        break;
      case 'rotate-cw':
        commitTransform('顺时针旋转 90°', buildRotate90Entries(objects, 'cw'));
        break;
      case 'rotate-ccw':
        commitTransform('逆时针旋转 90°', buildRotate90Entries(objects, 'ccw'));
        break;
      case 'rotate-popover':
      case 'scale-popover':
        openTransformPopover();
        break;
    }
  };

  const transformGeometryKey = (objects: readonly HitObject[]) => JSON.stringify(objects
    .filter((object) => object.kind !== 'spinner')
    .map((object) => ({ id: object.id, x: object.x, y: object.y,
      points: object.kind === 'slider' ? object.curvePoints : undefined,
      length: object.kind === 'slider' ? object.pixelLength : undefined })));

  /** Each selection/session starts at its current geometry; toolbar reset restores only this baseline. */
  const startTransformSession = (manual: boolean) => {
    const objects = selectedObjects().filter((object) => object.kind !== 'spinner');
    if (objects.length === 0 || placement.editMode !== 'objects' || placement.isPlacing) return;
    tfBaselineRef.current = new Map(objects.map((object) => [object.id, snapshotTransformState(object)]));
    tfGeometryKeyRef.current = transformGeometryKey(objects);
    tfBoundsStore.set(selectedSpatialBounds(derived.objects, selection.ids,
      renderedCircleRadius(visualCircleRadius(derived.circleRadius), !!getCustomSkinRuntime()?.renderer),
      derived.circleScale, renderModeRef.current));
    tfCommittedRef.current = { rotate: 0, scale: 100 };
    setTfDraft({ rotate: 0, scale: 100 });
    setGeometryPreview(null);
    setTransformPopover({ revision: selection.revision, manual });
    tfOpenRef.current = true;
  };

  const openTransformPopover = () => {
    if (placement.editMode !== 'objects' || placement.isPlacing) return;
    updatePartFocus(() => null);
    tfDismissedRevisionRef.current = null;
    if (!tfOpenRef.current) startTransformSession(true);
  };

  /** Hiding for mode/part selection is temporary; explicit close stays closed for this selection. */
  const hideTransformPopover = useCallback((dismiss: boolean) => {
    if (dismiss) tfDismissedRevisionRef.current = selection.revision;
    tfInteractingRef.current = false;
    setTransformPopover(null);
    tfOpenRef.current = false;
    geometryPreviewRef.current = null;
    tfOwnPreviewRef.current = null;
  }, [selection]);
  const closeTransformPopover = useCallback(() => {
    // This Escape handler runs in capture phase: cancel canvas gestures before swallowing the event.
    cancelPlayfieldGestureRef.current();
    cancelTimelineGestureRef.current();
    hideTransformPopover(true);
  }, [hideTransformPopover]);

  /**
   * 胶囊增量 → 合并变换条目：先旋转后缩放；before 恒为物件原始状态、after 为最终状态
   * （旋转 + 缩放同一次提交时合成一条，undo 直接回到原始位置）。
   */
  const buildTransformDeltaEntries = (objects: readonly HitObject[], delta: TransformDelta): TransformEntry[] => {
    const byId = new Map(objects.map((o) => [o.id, o]));
    const rotated = Math.abs(delta.rotateDelta) > 1e-9 ? buildRotateEntries(objects, delta.rotateDelta) : null;
    const rotatedById = new Map((rotated ?? []).map((e) => [e.id, e]));
    const scaled =
      Math.abs(delta.scalePercent - 100) > 1e-9
        ? buildScaleEntries(
            rotated ? rotated.map((e) => cloneWithTransformState(byId.get(e.id)!, e.after)) : objects,
            delta.scalePercent,
          )
        : null;
    if (scaled) {
      return scaled.map((se) => {
        const re = rotatedById.get(se.id);
        return re ? { id: se.id, before: re.before, after: se.after } : se;
      });
    }
    return rotated ?? [];
  };

  // Multi-object/full-slider selections show the toolbar automatically. Same-count replacement is a new session.
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const objects = selectedObjects().filter((object) => object.kind !== 'spinner');
      const available = editMode === 'objects' && tool === 'select' && !placementIsPlacing && objects.length > 0 && !partFocus;
      if (!available) {
        if (transformPopover) hideTransformPopover(false);
        return;
      }
      const eligible = selectionCornersEligible(derived.objects, selection.ids, editMode, partFocus);
      if (transformPopover) {
        const selectionChanged = transformPopover.revision !== selection.revision;
        const externalGeometryChanged = tfGeometryKeyRef.current !== transformGeometryKey(objects);
        if (selectionChanged && !eligible) hideTransformPopover(false);
        else if (selectionChanged || externalGeometryChanged) startTransformSession(transformPopover.manual && !selectionChanged);
      } else if (eligible && tfDismissedRevisionRef.current !== selection.revision) startTransformSession(false);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editMode, tool, placementIsPlacing, partFocus, selectionRevision, modelVersion, transformPopover]);

  /**
   * 胶囊拖动实时预览：相对上次提交的增量（先旋转后缩放），
   * 经共享 geometryPreviewRef 双画布下一帧生效；无净变化 / 关胶囊写回 null。
   */
  useEffect(() => {
    if (!transformPopover) return;
    const objects = selectedObjects();
    const delta = commitDelta(tfCommittedRef.current, tfDraft);
    if (objects.length === 0 || !delta) {
      // Another canvas gesture may currently own the shared preview.
      if (geometryPreviewRef.current === tfOwnPreviewRef.current) setGeometryPreview(null);
      tfOwnPreviewRef.current = null;
      return;
    }
    const entries = buildTransformDeltaEntries(objects, delta);
    const byId = new Map(objects.map((o) => [o.id, o]));
    const preview =
      entries.length > 0
        ? { objects: entries.map((e) => cloneWithTransformState(byId.get(e.id)!, e.after)) }
        : null;
    tfOwnPreviewRef.current = preview;
    setGeometryPreview(preview);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transformPopover, tfDraft, selectionRevision]);

  /** 胶囊提交：相对上次提交的增量为 0 不出命令；否则一步撤销并把基线推进到本次 draft。 */
  const doConfirmTransform = (final?: TransformDraft) => {
    if (!transformPopover || placement.editMode !== 'objects' || placement.isPlacing || transformPopover.revision !== selection.revision) return;
    const objects = selectedObjects();
    const draft = final ?? tfDraft;
    const delta = commitDelta(tfCommittedRef.current, draft);
    if (objects.length === 0 || !delta) return;
    const entries = buildTransformDeltaEntries(objects, delta);
    if (entries.length === 0) return;
    const parts: string[] = [];
    if (Math.abs(delta.rotateDelta) > 1e-9) parts.push(`旋转 ${Math.round(delta.rotateDelta)}°`);
    if (Math.abs(delta.scalePercent - 100) > 1e-9) parts.push(`缩放 ${Math.round(delta.scalePercent)}%`);
    tfCommittedRef.current = draft;
    history.execute(new TransformObjectsCommand(parts.join(' + '), entries));
    tfGeometryKeyRef.current = transformGeometryKey(selectedObjects());
    setGeometryPreview(null);
    setTfDraft(draft);
  };

  const resetTransformSession = () => {
    if (!transformPopover || placement.editMode !== 'objects' || transformPopover.revision !== selection.revision) return;
    const entries = buildRestoreSpatialEntries(selectedObjects(), tfBaselineRef.current);
    setGeometryPreview(null);
    if (entries.length > 0) history.execute(new TransformObjectsCommand('重置本次变换', entries));
    tfGeometryKeyRef.current = transformGeometryKey(selectedObjects());
    tfCommittedRef.current = { rotate: 0, scale: 100 };
    setTfDraft({ rotate: 0, scale: 100 });
  };

  const transformAvoidAnchors = () => {
    if (selection.size !== 1 || partFocusRef.current) return [];
    const id = selection.ids.values().next().value;
    const object = geometryPreviewRef.current?.objects.find((candidate) => candidate.id === id) ?? beatmap.getObject(id!);
    if (object?.kind !== 'slider') return [];
    const item = derived.objects.find((candidate) => candidate.object.id === id);
    const offset = renderModeRef.current === 'editor' ? 0 : stackOffset(item?.stackHeight ?? 0, derived.circleScale);
    return decodeSliderAnchors(object.curvePoints).map((point) => ({ x: point.x + offset, y: point.y + offset }));
  };

  // ---- Phase 6：hitsound 编辑动作（选中物件 / 无选中写放置默认值）----
  // 2026-10-13：右键功能开启时，Addition / bank 的面板及快捷键修改试听新组合；
  // 关闭时维持原来的只改数据行为。粘贴、重绑和右键套用本身不触发试听。

  // ---- 2026-10-08 谱面音效组面板 ----

  /** 格子试听：该序号下该组该子音效实际会播放的声音（支持组合音效多层同时试听）。 */
  const doPreviewSampleCell = (bank: SampleSetName, name: BeatmapSampleName, index: number) => {
    const urls = resolver.resolveAll(bank, name, index);
    if (urls.length) auditioner.auditionUrls(urls);
    else toast.warning(`样本缺失：${bank}-${name}`);
  };

  const collectStashedEmbeddedNames = (excludeStashId?: string) =>
    stashedSamplesRef.current.flatMap(entry => entry.id === excludeStashId ? [] : collectEmbeddedFilenames(entry.source));

  const previewSampleSource = (key: string, source: BeatmapSampleSource | undefined) => {
    if (!source) { toast.warning(`音效文件不可用：${key}`); return; }
    const urls = layersOfSampleSource(source)
      .map((layer) => resolver.resolveLayer(layer))
      .filter((u): u is string => Boolean(u));
    if (urls.length) auditioner.auditionUrls(urls);
    else toast.warning(`音效文件不可用：${key}`);
  };

  const doPreviewSampleFile = (key: string) => previewSampleSource(key, beatmap.data.sampleFiles[key]);

  const doPreviewStashedSample = (stashId: string) => {
    const entry = stashedSamplesRef.current.find(item => item.id === stashId);
    if (entry) previewSampleSource(entry.originKey, entry.source);
  };

  const doDismissStashedSample = (stashId: string) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    if (history.readOnly || embeddedEditBusy.current) return;
    const entry = stashedSamplesRef.current.find(item => item.id === stashId);
    if (!entry) return;
    const remainingStashed = stashedSamplesRef.current.filter(item => item.id !== stashId);
    const filenames = collectUnreferencedEmbeddedFilenamesForRemoval(beatmap.data, entry.source, {
      remainingStashed, embeddedNames: embeddedNamesRef.current,
    });
    if (!filenames.length) {
      updateStashedSamples(list => list.filter(item => item.id !== stashId));
      return;
    }
    runEmbeddedDelete('移除未挂载音效', undefined, filenames, bytes => {
      applyOpsAsTransaction(history, '移除未挂载音效', [bytes, makeUnstashCommand(entry)]);
    }, () => stashedSamplesRef.current.some(item => item.id === stashId));
  };

  const doPreviewCompositeLayer = (key: string, layerIndex: number) => {
    const source = beatmap.data.sampleFiles[key];
    if (!source) { toast.warning(`音效文件不可用：${key}`); return; }
    const layer = layersOfSampleSource(source)[layerIndex];
    const url = layer ? resolver.resolveLayer(layer) : null;
    if (url) auditioner.auditionUrl(url);
    else toast.warning(`音效层不可用：${key}`);
  };

  /** 槽位、同组匹配的暂存项和不再引用的内嵌文件一起撤销。 */
  const doRemoveSampleFile = (key: string) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    if (history.readOnly || embeddedEditBusy.current) return;
    const source = beatmap.data.sampleFiles[key];
    if (!source) return;
    const removedGroupIndex = parseSampleFileKey(key)?.index ?? null;
    const remainingStashed = stashedSamplesRef.current.filter(item =>
      item.groupIndex !== removedGroupIndex || !sameSampleSource(item.source, source));
    const filenames = collectUnreferencedEmbeddedFilenamesForRemoval(beatmap.data, source, {
      removedKey: key, remainingStashed, embeddedNames: embeddedNamesRef.current,
    });
    const commit = (bytes?: EditorCommand) => {
      applyOpsAsTransaction(history, '移除谱面音效', [
        ...(bytes ? [bytes] : []), new SetSampleFileCommand(key, source, null),
        makeDismissMatchingStashCommand(removedGroupIndex, source),
      ]);
      toast.info(`已移除谱面音效：${key}（Ctrl+Z 撤销）`);
    };
    if (!filenames.length) commit();
    else runEmbeddedDelete('移除谱面音效', key, filenames, commit);
  };

  const doUnmountSampleCell = (key: string) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    const source = beatmap.data.sampleFiles[key];
    if (!source || history.readOnly) return;
    applyOpsAsTransaction(history, '卸下谱面音效', [
      new SetSampleFileCommand(key, source, null), makeStashCommand(key, source),
    ]);
    toast.info(`已卸下谱面音效：${key}，保留在下方列表（Ctrl+Z 撤销）`);
  };

  const doRemoveCompositeLayer = (key: string, layerIndex: number) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    const source = beatmap.data.sampleFiles[key];
    if (!source || history.readOnly) return;
    const removedLayer = layersOfSampleSource(source)[layerIndex];
    if (!removedLayer) return;
    const next = removeCompositeLayer(source, layerIndex);
    applyOpsAsTransaction(history, '移除组合音效层', [
      new SetSampleFileCommand(key, source, next), makeStashCommand(key, removedLayer),
    ]);
    toast.info(next ? `已移除组合音效第 ${layerIndex + 1} 层（Ctrl+Z 撤销）` : `已移除谱面音效：${key}（Ctrl+Z 撤销）`);
  };

  // ---- 2026-10-08 拖入音效 → 浮窗加入谱面音效组 ----

  const embeddedEditSerial = useRef(0);
  const embeddedEditBusy = useRef(false);
  const fetchLibrarySampleBlob = async (entryKey: string): Promise<Blob> => {
    const url = entryKeyUrl(entryKey);
    if (!url) throw new Error('无法解析音效库地址');
    const blob = await getAudioBlob(url, { maxBytes: 20 * 1024 * 1024 });
    if (blob.size <= 0) throw new Error('音效文件内容为空');
    return blob;
  };

  const canRemoveEmbeddedInSiblings = (originalPid: string | null, name: string): Promise<boolean> =>
    canRemoveEmbeddedSampleInSiblings(assetStore, originalPid, difficultySetRef.current, name);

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
    // A failed edit must leave a scratch project (and its MIDI key) untouched.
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
      // Undo/redo can outlive the session that staged the bytes.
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
    void commitEmbeddedEdit({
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
              const optimisticEntry = {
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
          // A same-name byte replacement is invisible to the sample table diff.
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
    void commitEmbeddedDelete({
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

  const isSoundEntryDrag = (e: ReactDragEvent) => e.dataTransfer.types.includes(SOUND_ENTRY_DRAG_TYPE);
  const isBeatmapSampleDrag = (e: ReactDragEvent) => e.dataTransfer.types.includes(BEATMAP_SAMPLE_DRAG_TYPE);
  const isExternalFileDrag = (e: ReactDragEvent) =>
    !isSoundEntryDrag(e) && !isBeatmapSampleDrag(e) && (Array.from(e.dataTransfer.types).includes('Files') || e.dataTransfer.files.length > 0);
  /** 拖回左侧音效库本身不算（只在编辑区松开才加入）；整张卡片都算，含标题条（2026-10-11 交互审查）。 */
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
      if (linkImportBusyRef.current || receivedBusy || editorInputBlocked()) {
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
    // 离开编辑器根（relatedTarget 不在根内）才收起遮罩。
    if (!rootRef.current?.contains(e.relatedTarget as Node | null)) {
      setDragOverEditor(false);
      setDragOverFile(false);
    }
  };

  /** 替换 / 关闭加入浮窗时释放本机试听 URL。 */
  const replaceAddSampleDialog = (next: AddSampleDialogState | null) => {
    addSampleDialogSerialRef.current++;
    const old = addSampleLocalUrlRef.current;
    addSampleLocalUrlRef.current = next?.localUrl ?? null;
    if (old && old !== addSampleLocalUrlRef.current) {
      sampleCache.forget(old);
      URL.revokeObjectURL(old);
    }
    setAddSampleDialog(next);
  };

  /** 拖入与条目上的「加入谱面音效组」共用同一浮窗；触屏／键盘不再只能依赖 HTML5 拖拽。 */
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

  /** 本机 WAV / OGG：先校验，再走同一个加入浮窗；确认时才写入工程资产。 */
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
      if (editorInputBlocked()) return;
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
            creator: useStore.getState().user?.username ?? '',
            onCreated: () => setSongSetupDialog({ open: true, mode: 'edit' }),
          });
          return;
        case 'background-image': void handleDropBackgroundImage(classified.imageFile); return;
        case 'unsupported-background-image':
          toast.error('背景图片仅支持 .jpg / .jpeg 格式（osu! 官方要求：160×120 ~ 2560×1440，≤ 2.5 MB）');
          return;
        case 'local-sample': doImportLocalSample(classified.sampleFile); return;
        case 'skin':
          setSkinOpen(true);
          void skinPrefs.importFile(classified.skinFile);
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

  /** 浮窗选择变化：改组 / 子音效时序号重新取该组合的第一个空位（递进命名）。 */
  const onAddSampleChange = (
    patch: Partial<Pick<AddSampleDialogState, 'bank' | 'name' | 'index' | 'applyToSelection'>>,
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
      const filename = buildCollisionSafeTransferredFilename(key, rawFilename, beatmap.data, [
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
        const displayFilename = formatEmbeddedDisplayFilename(filename);
        toast.success(
          applied
            ? `已导入 ${displayFilename} 并应用到 ${targets.length} 个物件${describeIndexApply(applied)}（Ctrl+Z 撤销）`
            : `已导入谱面音效组：${displayFilename}（Ctrl+Z 撤销）`,
        );
      });
      return;
    }
    const key = sampleFileKey(d.bank, d.name, d.index);
    const rawFilename = previewSampleFileName(d.bank, d.name, d.index, d.entryKey);
    const prev = beatmap.data.sampleFiles[key] ?? null;
    const filename = buildCollisionSafeTransferredFilename(key, rawFilename, beatmap.data, [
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
      const displayFilename = formatEmbeddedDisplayFilename(filename);
      toast.success(
        applied
          ? `已加入 ${displayFilename} 并应用到 ${targets.length} 个物件${describeIndexApply(applied)}（Ctrl+Z 撤销）`
          : `已加入谱面音效组：${displayFilename}（Ctrl+Z 撤销）`,
      );
    });
  };

  const doTransferSampleFile = (sourceKey: string, target: SampleTransferTarget, mode: SampleTransferMode) =>
    doTransferSample({ kind: 'cell-key', sourceKey }, target, mode, 'replace');

  const doTransferSample = (
    source: SampleDragSource,
    target: SampleTransferTarget,
    mode: SampleTransferMode,
    action: SampleTransferAction,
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
    // 替换后旧目标也会进入未挂载列表，复制字节时就要保护它的文件名。
    if (action === 'replace') {
      const originKey = source.kind === 'stashed' ? source.originKey : 'sourceKey' in source ? source.sourceKey : '';
      const dstKey = resolveSampleTransferTarget(originKey, target, true);
      const prev = dstKey && beatmap.data.sampleFiles[dstKey];
      if (prev) extraUsedFilenames.push(...collectEmbeddedFilenames(prev));
    }
    const plan = buildCompositeTransferOps(beatmap.data, source, target, mode, action, extraUsedFilenames);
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
          ? formatEmbeddedDisplayFilename(activePlan.nextSource.filename)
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

  // ---- 2026-10-08 红 / 绿线浮窗（点击标签打开；再点同一条 / 点外面 / Esc / × 关闭） ----

  const endTimingVolumeDrag = () => {
    timingVolumeAbortRef.current?.abort();
    timingVolumeAbortRef.current = null;
    if (!timingVolumeTxnRef.current) return;
    timingVolumeTxnRef.current = false;
    history.end();
  };

  const closeTimingPopover = (reason?: 'escape') => {
    if (!activeTimingKeyRef.current) return;
    const active = document.activeElement;
    if (reason !== 'escape' && active instanceof HTMLElement && active.closest('[data-testid="timing-popover"]')) {
      active.blur();
    }
    endTimingVolumeDrag();
    activeTimingKeyRef.current = null;
    activeTimingRowIdRef.current = null;
    timingAnchorStore.set(null);
    setTimingPopover(null);
  };
  useLayoutEffect(() => {
    closeTimingPopoverRef.current = closeTimingPopover;
  });
  useLayoutEffect(() => {
    moveGreenTimingRef.current = (moves, opts) => {
      if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
      if (!moves.length || history.readOnly) return;
      endVolumeDragsRef.current();
      closeTimingPopover();
      const forwardMap = new Map(moves.map(({ before, after }) => [timingMarkerKey(before), timingMarkerKey(after)]));
      const reverseMap = new Map(moves.map(({ before, after }) => [timingMarkerKey(after), timingMarkerKey(before)]));
      const cmd = new MoveGreenTimingCommand(moves, forwardMap, reverseMap, (keyMap) => {
        setTimingMarks(state => remapTimingMarks(state, keyMap));
      });
      const shiftDelta = opts?.shiftObjectsDelta ?? 0;
      const cmds: EditorCommand[] = [cmd];
      let label = cmd.label;
      if (shiftDelta !== 0) {
        const shiftIdSet = opts?.shiftObjectIds ? new Set(opts.shiftObjectIds) : null;
        const targetObjects = shiftIdSet ? beatmap.data.hitObjects.filter(o => shiftIdSet.has(o.id)) : beatmap.data.hitObjects;
        if (targetObjects.length > 0) {
          const objectChanges = targetObjects.map(object =>
            object.kind === 'spinner'
              ? { id: object.id, time: object.time + shiftDelta, endTime: object.endTime + shiftDelta }
              : { id: object.id, time: object.time + shiftDelta },
          );
          cmds.push(new MoveObjectTimesCommand(beatmap, objectChanges));
          label = shiftIdSet ? '平移红线区间' : '整体平移谱面';
        }
      }
      // 整组校验几何权限，避免禁止移动物件时只挪动红绿线。
      history.executeBatch([new CommandGroup(label, cmds)]);
    };
  });
  useEffect(() => {
    timingClickRef.current = (hit) => {
      if (!hit) {
        closeTimingPopover(); // 时间轴上按在别处
        return;
      }
      const key = timingMarkerKey(hit.row);
      const rowId = hit.row.id ?? null;
      if (rowId != null ? activeTimingRowIdRef.current === rowId : activeTimingKeyRef.current === key) {
        closeTimingPopover(); // 再点同一条 = 收起
        return;
      }
      endTimingVolumeDrag();
      activeTimingKeyRef.current = key;
      activeTimingRowIdRef.current = rowId;
      timingAnchorStore.set(hit.anchor);
      setTimingPopover({ key, rowId });
    };
  });
  /**
   * 细分线快速加红 / 绿线（2026-10-09 用户要求）：按当前位置的设置加一条（一步撤销），然后打开这条线的编辑浮窗
   * （锚点由时间轴下一帧上报）。这条细分线上（matchMs 范围内）已有同类线 → 不加，直接打开那条（防加出重叠线）。
   */
  const doQuickAddTiming = (kind: QuickTimingKind, hit: QuickAddHit) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    const row = buildQuickTimingRow(beatmap, kind, hit.time, hit.matchMs);
    const existing = quickTimingState(beatmap, hit.time, hit.matchMs)[kind] ?? existingTimingAt(beatmap.controlPoints.rows, kind, row.time);
    if (!existing) applyOpsAsTransaction(history, kind === 'red' ? '添加红线' : '添加绿线', [new AddTimingPointCommand(row)]);
    endTimingVolumeDrag();
    const key = timingMarkerKey(existing ?? row);
    const rowId = (existing ?? row).id ?? null;
    activeTimingRowIdRef.current = rowId;
    activeTimingKeyRef.current = key;
    timingAnchorStore.set(null);
    setTimingPopover({ key, rowId });
  };
  const buildRemoveTimingCommands = (targetRows: readonly TimingPointRow[]): EditorCommand[] =>
    targetRows.map((r) => new RemoveTimingPointCommand(r));
  /** 靠近红 / 绿线时的「−」：删掉对准的那条（2026-10-09 用户定只认线本身、不看细分线；一步撤销；打开着它的浮窗随行消失自动关）。 */
  const doQuickRemoveTiming = (kind: QuickTimingKind, hit: QuickAddHit) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    const key = hit.targets[kind];
    const row = key ? beatmap.controlPoints.rows.find((r) => timingMarkerKey(r) === key) : undefined;
    if (row) applyOpsAsTransaction(history, kind === 'red' ? '删除红线' : '删除绿线', buildRemoveTimingCommands([row]));
  };

  // 点击浮窗与时间轴以外 → 收起（时间轴内的按下由 onTimingClick 处理：切换 / 收起）。
  useEffect(() => {
    if (!timingPopover) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t && (t.closest?.('[data-testid="timing-popover"]') || timelineHostRef.current?.contains(t))) return;
      closeTimingPopover();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timingPopover]);

  /**
   * 改当前线（可撤销；音量拖动中并入拖动事务）。按键现查行：连续拖动时不依赖重渲染。
   * 2026-10-09：当前线已标记 → 改了的那一项同步到全部已标记的线（一步撤销；BPM / SV 等不动）。
   */
  const doChangeTimingPoint = (patch: TimingPatch, targetKey = activeTimingKeyRef.current) => {
    if (!targetKey) return;
    const rows = beatmap.controlPoints.rows;
    const cur = resolveTimingPopover(beatmap, { key: targetKey, rowId: activeTimingRowIdRef.current });
    if (!cur) return;
    const key = timingMarkerKey(cur);
    const marks = timingMarksRef.current;
    const targets = !cur.uninherited && marks.marked.has(key) ? markedTimingRows(marks, rows) : [cur];
    const cmds = timingPatchPairs(targets, patch).map(({ before, after }) => new UpdateTimingPointCommand(before, after));
    if (cmds.length === 0) return;
    if (timingVolumeTxnRef.current) history.executeBatch(cmds);
    else {
      const svOnly = patch.beatLength !== undefined && patch.sampleSet === undefined && patch.sampleIndex === undefined && patch.volume === undefined;
      const label = svOnly
        ? (targets.length > 1 ? '修改已标记绿线滑条速度' : '修改绿线滑条速度')
        : (targets.length > 1 ? '修改已标记线的音效' : cur.uninherited ? '修改红线音效' : '修改绿线音效');
      applyOpsAsTransaction(history, label, cmds);
    }
  };
  /** 浮窗里勾 / 取消「标记」（第一次勾 = 起点，再勾一条 = 终点，区间内全部标记）。 */
  const doMarkTiming = (on: boolean) => {
    const key = timingPopoverRow && timingMarkerKey(timingPopoverRow);
    if (!key) return;
    setTimingMarks((m) => setTimingMark(m, beatmap.controlPoints.rows, key, on));
  };

  const beginTimingVolumeDrag = (label = '修改音量') => {
    if (liveReadOnlyRef.current || timingVolumeTxnRef.current) return;
    timingVolumeTxnRef.current = true;
    history.begin(label);
    // 在滑条外松手、系统打断或窗口失焦都要收尾，避免事务永久悬挂。
    const controller = new AbortController();
    timingVolumeAbortRef.current = controller;
    const finish = () => endTimingVolumeDrag();
    window.addEventListener('pointerup', finish, { signal: controller.signal });
    window.addEventListener('pointercancel', finish, { signal: controller.signal });
    window.addEventListener('blur', finish, { signal: controller.signal });
  };

  const endObjectVolumeDrag = () => {
    objectVolumeAbortRef.current?.abort();
    objectVolumeAbortRef.current = null;
    if (!objectVolumeTxnRef.current) return;
    objectVolumeTxnRef.current = false;
    history.end();
  };
  const beginObjectVolumeDrag = (pointerId?: number): boolean => {
    if (liveReadOnlyRef.current) {
      toast.info(liveReadOnlyMessage());
      return false;
    }
    if (objectVolumeTxnRef.current) return true;
    objectVolumeTxnRef.current = true;
    history.begin('修改绿线音量');
    const controller = new AbortController();
    objectVolumeAbortRef.current = controller;
    const finish = (e: PointerEvent) => {
      if (pointerId === undefined || e.pointerId === pointerId) endObjectVolumeDrag();
    };
    window.addEventListener('pointerup', finish, { signal: controller.signal });
    window.addEventListener('pointercancel', finish, { signal: controller.signal });
    window.addEventListener('blur', () => {
      endObjectVolumeDrag();
      cancelVolumeLane();
    }, { signal: controller.signal });
    return true;
  };
  useLayoutEffect(() => {
    endVolumeDragsRef.current = () => {
      endObjectVolumeDrag();
      endTimingVolumeDrag();
      cancelVolumeLane();
    };
  });
  const volumeLane = useMemo(() => createVolumeLaneCache(() => ({
    objects: derived.objects, selected: selection.ids, rows: beatmap.controlPoints.rows,
  })), [beatmap, derived, selection]);
  useEffect(() => {
    const model = beatmap.subscribeChanges(volumeLane.invalidate);
    const selected = selection.subscribe(volumeLane.invalidateSelection);
    const geometry = derived.subscribe(volumeLane.invalidate);
    return () => { model(); selected(); geometry(); };
  }, [beatmap, derived, selection, volumeLane]);

  const applyObjectVolumes = (targets: readonly VolumeLaneObject[], volumePct: number) => {
    if (liveReadOnlyRef.current) return;
    const cmds = objectVolumeCommands(beatmap, targets, volumePct);
    if (cmds.length === 0) return;
    if (objectVolumeTxnRef.current) history.executeBatch(cmds);
    else applyOpsAsTransaction(history, '修改绿线音量', cmds);
  };

  const doAddTimingFromPanel = (
    kind: 'red' | 'green',
    timeMs: number,
    options?: AddTimingOptions,
  ): TimingPointRow | null => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return null; }
    const cp = beatmap.controlPoints;
    const red = cp.timingPointAt(timeMs);
    const activeSv = cp.svAt(timeMs);
    const sample = cp.samplePointAt(timeMs, {
      sampleSet: beatmap.data.general.sampleSet,
      sampleVolume: beatmap.data.general.sampleVolume,
    });
    const hasCustomBpm =
      kind === 'red' &&
      options?.bpm !== undefined &&
      Number.isFinite(options.bpm) &&
      options.bpm >= 1 &&
      options.bpm <= 10000;
    const row = buildNewTimingRow(kind, timeMs, {
      activeRedBeatLength: hasCustomBpm ? beatLengthFromBpm(options!.bpm!) : red.beatLength,
      activeRedMeter: red.meter,
      activeSv,
      sampleSet: sample.sampleSet,
      sampleIndex: sample.sampleIndex,
      volume: sample.volume,
      kiai: cp.kiaiAt(timeMs),
    }) as TimingPointRow;
    const ops: EditorCommand[] = [new AddTimingPointCommand(row)];
    if (
      kind === 'red' &&
      options?.preserveSv &&
      Math.abs(activeSv - 1) > 1e-4 &&
      !cp.rows.some((r) => !r.uninherited && Math.abs(r.time - row.time) < 0.5)
    ) {
      const greenRow = buildNewTimingRow('green', row.time, {
        activeRedBeatLength: row.beatLength,
        activeRedMeter: row.meter,
        activeSv,
        sampleSet: sample.sampleSet,
        sampleIndex: sample.sampleIndex,
        volume: sample.volume,
        kiai: cp.kiaiAt(timeMs),
      }) as TimingPointRow;
      ops.push(new AddTimingPointCommand(greenRow));
    }
    applyOpsAsTransaction(history, options?.label ?? (kind === 'red' ? '添加红线' : '添加绿线'), ops);
    return row;
  };

  const doRemoveTimingsFromPanel = (rows: readonly TimingPointRowLike[]) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    const cmds = buildRemoveTimingCommands(rows as readonly TimingPointRow[]);
    if (cmds.length > 0) applyOpsAsTransaction(history, rows.length > 1 ? '批量删除时间点' : '删除时间点', cmds);
  };

  const doUpdateTimingsFromPanel = (
    updates: readonly { before: TimingPointRowLike; after: TimingPointRowLike }[],
    label: string,
    objectChanges?: readonly TimingObjectTimeChange[],
  ) => {
    if (liveReadOnlyRef.current) {
      if (!timingVolumeTxnRef.current) toast.info(liveReadOnlyMessage());
      return;
    }
    const cmds: EditorCommand[] = updates.map(
      ({ before, after }) => new UpdateTimingPointCommand(before as TimingPointRow, after as TimingPointRow),
    );
    if (objectChanges && objectChanges.length > 0) {
      cmds.push(new MoveObjectTimesCommand(beatmap, objectChanges));
    }
    if (cmds.length === 0) return;
    if (timingVolumeTxnRef.current) history.executeBatch(cmds);
    else applyOpsAsTransaction(history, label, cmds);
  };

  const doSetPreviewTime = (timeMs: number) => {
    if (liveReadOnlyRef.current) { toast.info(liveReadOnlyMessage()); return; }
    const prev = beatmap.data.general;
    const nextPreview = timeMs < 0 ? -1 : Math.round(timeMs);
    if (prev.previewTime === nextPreview) return;
    const label = nextPreview < 0 ? '清除预览点' : '设置预览点';
    applyOpsAsTransaction(
      history,
      label,
      [new SetGeneralSettingsCommand(prev, { ...prev, previewTime: nextPreview }, label)],
    );
  };

  /** 放置默认值写入（无选中时）。返回写入后的新值。 */
  const mutatePlacementDefaults = (
    mutate: (d: { hitSound: HitSoundFlags; hitSample: HitSample }) => { hitSound: HitSoundFlags; hitSample: HitSample },
  ): { hitSound: HitSoundFlags; hitSample: HitSample } => {
    const cur = placementDefaultsRef.current ?? { hitSound: defaultHitSound(), hitSample: defaultHitSample() };
    const next = mutate({ hitSound: { ...cur.hitSound }, hitSample: { ...cur.hitSample } });
    placementDefaultsRef.current = next;
    setPlacementDefaults(next);
    return next;
  };

  const auditionHitsoundEdit = () => {
    if (!isQuickHitsoundActive()) return;
    auditioner.auditionPreviewSpecs(quickHitsoundPreviewSpecs({
      beatmap,
      derived,
      selected: selectedObjects(),
      focus: partFocusRef.current,
      preset: placementDefaultsRef.current ?? { hitSound: defaultHitSound(), hitSample: defaultHitSample() },
      timeMs: clock.currentTime,
    }));
  };

  function sliderNodeTimes(slider: Slider, nodeIndices: readonly number[]): number[] {
    const d = derived.objects.find((item) => item.object.id === slider.id);
    return nodeIndices.flatMap((i) => {
      if (i === 0) return [slider.time];
      if (!d) return [];
      return [i === slider.spanCount ? d.endTime : slider.time + i * d.spanDuration];
    });
  }

  const runHitsoundEditWithArmedIndex = (
    label: string,
    targets: readonly HitObject[],
    runPrimaryOps: () => void,
    nodeTimesByObjectId?: ReadonlyMap<string, readonly number[]>,
  ) => {
    const armed = armedSampleIndexRef.current;
    if (armed === null || targets.length === 0) {
      runPrimaryOps();
      return null;
    }
    history.begin(label);
    try {
      runPrimaryOps();
      const applyRes = applySampleIndex(history, beatmap, targets, armed, nodeTimesByObjectId);
      setArmedSampleIndexSync(null);
      const indexLabel = formatSampleIndexLabel(armed, beatmap.data.sampleGroupNames);
      setNotice(applyRes.inserted || applyRes.updated || applyRes.cleared
        ? `已写入备用音效序号 ${indexLabel}（${describeIndexApply(applyRes).slice(1)}）`
        : `备用音效序号 ${indexLabel} 已生效（沿用前序绿线，无需新增）`);
      return { armed, result: applyRes };
    } finally {
      history.end();
    }
  };

  const editToggleAddition = (flag: keyof HitSoundFlags) => {
    const targets = selectedObjects();
    // 2026-10-07 用户定：身子聚焦 + 单选滑条 → W 只切本体 whistle（= sliderwhistle 循环开关，
    // 不动头/折返/尾）；E/R 不作用于身子（ppy 身子只有 sliderslide / sliderwhistle 两种循环）。
    const bodyTarget = resolveBodyEditTarget(targets, partFocusRef.current);
    if (bodyTarget.kind === 'body') {
      if (flag !== 'whistle') {
        toast.warning('滑条身子只有 sliderslide / sliderwhistle：Finish / Clap 不作用于身子（请聚焦头 / 折返 / 尾，或整选滑条）');
        return false;
      }
      runHitsoundEditWithArmedIndex('切换身子 Whistle（sliderwhistle）', targets, () => {
        applyOpsAsTransaction(history, '切换身子 Whistle（sliderwhistle）', toggleBodyWhistleOps(bodyTarget.slider));
      });
      return;
    }
    // 聚焦节点（点击部位 / ] [）+ 单选同一条滑条 → 节点级命令（作用于全部聚焦节点）；否则物件级。
    const nodeTarget = resolveNodeEditTarget(targets, focusedNodeIndicesForEdit());
    if (nodeTarget.kind === 'nodes') {
      const target = !nodeTarget.nodeIndices.every((i) => nodeTarget.slider.edgeSounds[i]?.[flag]);
      runHitsoundEditWithArmedIndex('切换节点 Addition', targets, () => {
        applyOpsAsTransaction(history, '切换节点 Addition', setNodeFlagOps(nodeTarget.slider, nodeTarget.nodeIndices, flag, target));
      }, new Map([[nodeTarget.slider.id, sliderNodeTimes(nodeTarget.slider, nodeTarget.nodeIndices)]]));
      return;
    }
    if (targets.length === 0) {
      mutatePlacementDefaults((d) => ({ ...d, hitSound: { ...d.hitSound, [flag]: !d.hitSound[flag] } }));
      return;
    }
    // ppy 全缴（2026-10-08 对齐 lazer AddHitSample/RemoveHitSample）：对整个选择统一判定——
    // 全部样本组（滑条 = 本体 + 全部节点）都已开 → 全关，否则全开；滑条整条（本体 + 节点）覆盖。
    const turningOn = toggleAdditionTarget(targets, flag);
    const cmds: EditorCommand[] = [...setAdditionOps(targets.filter((t) => t.kind !== 'slider'), flag, turningOn)];
    for (const t of targets) {
      if (t.kind === 'slider') cmds.push(...uniformSliderFlagOps(t as Slider, flag, turningOn));
    }
    runHitsoundEditWithArmedIndex('切换 Addition', targets, () => {
      applyOpsAsTransaction(history, '切换 Addition', cmds);
    });
  };

  const doToggleAddition = (flag: keyof HitSoundFlags) => {
    if (editToggleAddition(flag) !== false) {
      auditionHitsoundEdit();
      emitMascotSoundEvent({ name: flag, action: 'addition' });
    }
  };

  /**
   * scope（ppy 对齐，2026-10-08）：normal = SampleSet（面板下拉 / Shift+Q/W/E/R，只改 hitnormal 侧，
   * 附加组 Auto 自动跟随、显式附加组不动——lazer SetSampleBank）；addition = Additions。
   * bank='auto' = 继承（inherit 标记）：normal 侧跟随红/绿线，附加侧跟随 SampleSet。
   */
  const editSetBank = (scope: 'normal' | 'addition', bank: SampleSetName | 'auto') => {
    const targets = selectedObjects();
    // 聚焦节点 → 节点级（作用于全部聚焦节点）。
    const nodeTarget = resolveNodeEditTarget(targets, focusedNodeIndicesForEdit());
    if (nodeTarget.kind === 'nodes') {
      doSetNodeBank(nodeTarget.nodeIndices, scope, bank);
      return;
    }
    // 聚焦身子（2026-10-08 统一面板）→ 只改滑条本体 bank（sliderslide / sliderwhistle 的来源），
    // 不动头 / 折返 / 尾的 edgeSets。
    const bodyTarget = resolveBodyEditTarget(targets, partFocusRef.current);
    if (bodyTarget.kind === 'body') {
      const ops =
        bank === 'auto' ? setBankAutoOps([bodyTarget.slider], scope) : setBankOps([bodyTarget.slider], scope, bank);
      runHitsoundEditWithArmedIndex('修改身子 SampleSet', targets, () => {
        applyOpsAsTransaction(history, '修改身子 SampleSet', ops);
      });
      return;
    }
    if (bank === 'auto') {
      const autoScope = scope;
      if (targets.length === 0) {
        mutatePlacementDefaults((d) => ({ ...d, hitSample: applyBankAuto(d.hitSample, autoScope) }));
        return;
      }
      // 2026-10-07：滑条目标 → 全部 edgeSets 置 inherit（整滑条统一 Auto）。
      const cmds: EditorCommand[] = [...setBankAutoOps(targets.filter((t) => t.kind !== 'slider'), autoScope)];
      for (const t of targets) {
        if (t.kind === 'slider') cmds.push(...uniformSliderBankAutoOps(t as Slider, autoScope));
      }
      const label = scope === 'addition' ? 'Additions → Auto' : 'SampleSet → Auto';
      runHitsoundEditWithArmedIndex(label, targets, () => {
        applyOpsAsTransaction(history, label, cmds);
      });
      return;
    }
    if (targets.length === 0) {
      mutatePlacementDefaults((d) => ({ ...d, hitSample: applyBankScope(d.hitSample, scope, bank) }));
      return;
    }
    // 2026-10-07：滑条目标 → 全部 edgeSets 统一覆盖（整滑条同 bank）。
    const cmds: EditorCommand[] = [...setBankOps(targets.filter((t) => t.kind !== 'slider'), scope, bank)];
    for (const t of targets) {
      if (t.kind === 'slider') cmds.push(...uniformSliderBankOps(t as Slider, scope, bank));
    }
    runHitsoundEditWithArmedIndex('修改 SampleSet', targets, () => {
      applyOpsAsTransaction(history, '修改 SampleSet', cmds);
    });
  };

  const doSetBank = (scope: 'normal' | 'addition', bank: SampleSetName | 'auto') => {
    editSetBank(scope, bank);
    auditionHitsoundEdit();
    emitMascotSoundEvent({ name: bank, action: 'bank' });
  };

  /**
   * 滑条逐节点 bank（作用于全部传入节点）：scope normal = 节点 SampleSet（附加组 Auto 跟随）/
   * addition = 节点附加组；'auto' = 继承（lazer SamplePointPiece setBank / setAdditionBank）。
   */
  function doSetNodeBank(nodeIndices: number[], scope: 'normal' | 'addition', bank: SampleSetName | 'auto') {
    const targets = selectedObjects();
    if (targets.length !== 1 || targets[0].kind !== 'slider') return;
    const s = targets[0] as Slider;
    const ops = bank === 'auto' ? setNodesBankAutoOps(s, nodeIndices, scope) : setNodesBankOps(s, nodeIndices, scope, bank);
    runHitsoundEditWithArmedIndex('修改节点 SampleSet', targets, () => {
      applyOpsAsTransaction(history, '修改节点 SampleSet', ops);
    }, new Map([[s.id, sliderNodeTimes(s, nodeIndices)]]));
  }

  /**
   * 部位命中（直点部位编辑）：选中已由 interaction/时间轴落定，这里写部位聚焦（与 Tab 同一写口）。
   * 2026-10-07（用户定）：首次点选 = 整滑条（清部位聚焦）；
   * 已整选后再点部位 = 聚焦——Playfield 点 = 该位置全部叠层节点（重合集合，另一边不受影响）；
   * 时间轴物件轨道点 = 该单个节点；点身子（双端）→ body。
   */
  const doPartHit = (hit: PartHit, wasSoleSelected: boolean, source: 'playfield' | 'timeline' = 'playfield') => {
    const targets = selectedObjects();
    updatePartFocus(() => {
      if (targets.length === 1 && targets[0].id === hit.objectId && targets[0].kind === 'slider') {
        if (!wasSoleSelected) return null; // 首次点 = 整滑条，不聚焦部位
        const slider = targets[0] as Slider;
        if (hit.part.kind === 'body') return { kind: 'body' };
        const nodeIndex = partToNodeIndex(hit.part, slider.spanCount);
        if (nodeIndex === null) return null;
        if (source === 'timeline') return { kind: 'nodes', nodeIndices: [nodeIndex] };
        const d = derived.objects.find((o) => o.object.id === slider.id);
        if (!d) return { kind: 'nodes', nodeIndices: [nodeIndex] };
        return { kind: 'nodes', nodeIndices: coincidentNodeIndices(d, nodeIndex) };
      }
      // Ctrl 加选成多选 / 取消选中 / circle·spinner（whole）→ 清除部位聚焦。
      return null;
    });
  };
  useLayoutEffect(() => {
    doPartHitRef.current = doPartHit;
  });

  /**
   * 右键快速加音效（2026-10-08 用户定）：放置默认值（未设置 = 默认值）覆盖到右键单击 / 框选到的物件；
   * Playfield 点节点 = 该位置重合的全部节点，时间轴点节点 = 单个节点。一次右键 = 一步撤销。
   * 物件已由手势层选中（2026-10-08 用户要求右键也触发选中效果）；这里写部位聚焦：点滑条节点 = 聚焦这些节点。
   */
  const doQuickHitsound = (gesture: QuickHitsoundGesture, source: 'playfield' | 'timeline') => {
    if (!isQuickHitsoundActive()) return;
    const targets = resolveQuickHitsoundTargets(gesture, {
      getObject: (id) => beatmap.getObject(id),
      coincidentNodes:
        source === 'playfield'
          ? (objectId, nodeIndex) => {
              const d = derived.objects.find((o) => o.object.id === objectId);
              return d ? coincidentNodeIndices(d, nodeIndex) : [nodeIndex];
            }
          : undefined,
    });
    if (targets.length === 0) return;
    const preset = placementDefaultsRef.current ?? { hitSound: defaultHitSound(), hitSample: defaultHitSample() };
    const wholeObjects = new Set(targets.filter((t) => !t.nodeIndices).map((t) => t.object.id));
    const nodeTimes = new Map<string, number[]>();
    for (const { object, nodeIndices } of targets) {
      if (object.kind === 'slider' && nodeIndices && !wholeObjects.has(object.id)) {
        nodeTimes.set(object.id, [...(nodeTimes.get(object.id) ?? []), ...sliderNodeTimes(object, nodeIndices)]);
      }
    }
    const applied = runHitsoundEditWithArmedIndex(
      '右键覆盖／恢复音效',
      targets.map((t) => t.object),
      () => applyOpsAsTransaction(history, '右键覆盖／恢复音效', quickHitsoundToggle.ops(targets, preset)),
      nodeTimes,
    );
    updatePartFocus(() => quickHitsoundFocus(gesture, targets));
    if (!applied) setNotice(`右键覆盖／恢复音效：${targets.length} 个物件`);
  };
  useEffect(() => {
    quickHitsoundRef.current = doQuickHitsound;
  });

  const toggleQuickHitsound = () => {
    if (editModeRef.current !== 'sound') return;
    const next = { ...featurePrefs, quickHitsound: !featurePrefs.quickHitsound };
    quickHitsoundEnabledRef.current = next.quickHitsound;
    if (!next.quickHitsound) auditioner.stopUrl();
    setFeaturePrefs(next);
    saveFeaturePrefs(next);
    toast.success(next.quickHitsound ? '已开启鼠标右键快速加音效' : '已关闭鼠标右键快速加音效');
  };

  const toggleInstantTimelineSeek = () => {
    const next = { ...featurePrefs, instantTimelineSeek: !instantTimelineSeekRef.current };
    instantTimelineSeekRef.current = next.instantTimelineSeek;
    setFeaturePrefs(next);
    saveFeaturePrefs(next);
    toast.success(next.instantTimelineSeek
      ? '已开启时间轴瞬间跳转（无滚动动画）'
      : '已关闭时间轴瞬间跳转（恢复滚动动画）');
  };

  // ---- 全屏（2026-10-08 用户要求：尝试屏蔽浏览器自带的全部快捷键）----
  // 全屏期间捕获阶段拦浏览器默认动作（编辑器快捷键照常）；退出全屏（按住 Esc / 浏览器）时解除键盘锁定；
  // 离开编辑器时退出全屏。
  useEffect(() => {
    const nav = navigator as unknown as NavigatorWithKeyboard;
    const orientation = adaptDevice ? createFullscreenOrientationController(document, screen.orientation as ScreenOrientationLockLike) : null;
    orientationRef.current = orientation;
    const detach = attachBrowserShortcutGuard(window, () => document.fullscreenElement !== null);
    const onChange = () => {
      const on = document.fullscreenElement !== null;
      if (!on) {
        if (adaptDevice) fullscreenRequestRef.current?.abort();
        nav.keyboard?.unlock?.();
      }
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => {
      fullscreenRequestRef.current?.abort();
      fullscreenRequestRef.current = null;
      orientation?.dispose();
      if (orientationRef.current === orientation) orientationRef.current = null;
      detach();
      document.removeEventListener('fullscreenchange', onChange);
      if (document.fullscreenElement) void exitEditorFullscreen(document, nav).catch(() => {});
    };
  }, [adaptDevice]);

  // Page transitions keep the outgoing editor mounted briefly; cancel on navigation intent too.
  useEffect(() => {
    if (!adaptDevice || editorActive) return;
    fullscreenRequestRef.current?.abort();
    orientationRef.current?.release();
    if (document.fullscreenElement) void exitEditorFullscreen(document, navigator as unknown as NavigatorWithKeyboard).catch(() => {});
  }, [editorActive, adaptDevice]);

  /** Tab / Shift+Tab 节点循环聚焦。返回 false = 无单选滑条（快捷键层不拦截原生 Tab）。 */
  const doCycleNodeFocus = (dir: 1 | -1): boolean => {
    const targets = selectedObjects();
    if (targets.length !== 1 || targets[0].kind !== 'slider') return false;
    const count = (targets[0] as Slider).spanCount + 1;
    updatePartFocus((cur) => cyclePartFocus(cur, count, dir));
    return true;
  };

  /** 聚焦收敛：选择不再是单选滑条 → 清除；spanCount 变化 → 钳制（body 在滑条仍在时保持）。 */
  const reconcileNodeFocus = () => {
    const targets = selectedObjects();
    updatePartFocus((cur) => {
      if (targets.length === 1 && targets[0].kind === 'slider') {
        return clampPartFocus(cur, (targets[0] as Slider).spanCount + 1);
      }
      return null;
    });
  };

  const doCopyHitsound = () => {
    const targets = selectedObjects();
    if (targets.length === 0) return;
    hitsoundClipboardRef.current = copyHitSoundFrom(targets[0]);
    setNotice(`已复制 hitsound（${targets[0].kind}）`);
  };

  const doPasteHitsound = () => {
    const clip = hitsoundClipboardRef.current;
    const targets = selectedObjects();
    if (!clip || targets.length === 0) return;
    const applied = runHitsoundEditWithArmedIndex('粘贴 hitsound', targets, () => {
      applyOpsAsTransaction(history, '粘贴 hitsound', buildPasteHitSoundCommands(targets, clip));
    });
    if (!applied) setNotice(`已粘贴 hitsound → ${targets.length} 个物件`);
  };

  const closeRadialWheel = useCallback(() => {
    setWheelStateSync((w) => (w.open ? { ...w, open: false, hoveredSector: null } : w));
  }, [setWheelStateSync]);

  const renameSampleGroup = useCallback(async (index: number) => {
    closeRadialWheel();
    const current = beatmap.data.sampleGroupNames?.[String(index)] ?? '';
    const next = await promptDialog({
      title: `重命名音效序号 #${index}`,
      description: index === 0 ? '输入默认序号（#0）的名称，留空恢复默认。' : `输入序号 #${index} 的自定义名称，留空清除命名。`,
      defaultValue: current,
      placeholder: index === 0 ? '例如：基础默认' : '例如：副歌鼓组 / 钢琴高潮',
      confirmLabel: '保存',
      cancelLabel: '取消',
    });
    if (next === null) return;
    beatmap.setSampleGroupName(index, next);
    history.markUnsaved();
    setDirty(true);
  }, [beatmap, closeRadialWheel, history]);

  const togglePinSampleIndex = useCallback((index: number) => {
    if (index === 0) return;
    const cur = beatmap.data.pinnedSampleIndices ?? [];
    const next = cur.includes(index) ? cur.filter((x) => x !== index) : [...cur, index];
    beatmap.setPinnedSampleIndices(next);
    history.markUnsaved();
    setDirty(true);
  }, [beatmap, history]);

  const addPinnedSampleIndex = useCallback(async () => {
    closeRadialWheel();
    const existing = new Set(wheelSlotsRef.current.map((s) => s.index));
    let suggested = 1;
    while (existing.has(suggested)) suggested++;
    const raw = await promptDialog({
      title: '添加常用音效序号到 Tab 圆盘',
      description: '输入非负整数序号（可用空格附带名称，例如：3 副歌铃铛）。圆盘最多展示 8 个扇区。',
      defaultValue: String(suggested),
      placeholder: '例如：2 钢琴 / 3 鼓组',
      confirmLabel: '添加',
      cancelLabel: '取消',
    });
    if (raw === null) return;
    const m = /^(\d+)(?:[\s:：]+(.+))?$/.exec(raw.trim());
    if (!m) {
      toast.error('请输入有效序号（例如 2 或 2 钢琴）');
      return;
    }
    const idx = Number(m[1]);
    if (!Number.isInteger(idx) || idx < 0) {
      toast.error('序号必须是非负整数');
      return;
    }
    if (idx > 0) {
      const cur = beatmap.data.pinnedSampleIndices ?? [];
      if (!cur.includes(idx)) {
        beatmap.setPinnedSampleIndices([...cur, idx]);
      }
    }
    const label = m[2]?.trim().slice(0, 32);
    if (label) {
      beatmap.setSampleGroupName(idx, label);
    }
    history.markUnsaved();
    setDirty(true);
  }, [beatmap, closeRadialWheel, history]);

  // ---- Phase 7：音效库联动动作（试听/替换模式绑定/缺失重绑；2026-10-07 普通绑定与入槽已删）----

  /** 试听库条目（走编辑器 sampleCache 链路；不串主音量；计数/调试行与 hitsound 试听统一）。 */
  const doAuditionEntry = (entry: SoundEntry) => {
    emitMascotSoundEvent({ name: entry.name, category: entry.category, action: 'audition' });
    auditioner.auditionUrl(entryUrl(entry));
  };

  /**
   * 绑定条目（仅重绑模式；普通绑定与替换音效模式已删）：改写对旧条目的全部引用
   * （物件级 + 谱面音效文件，一步 undo）。绑定后不自动试听（2026-10-08 用户定；选条目时可先点击试听）。
   */
  const doBindEntry = (entry: SoundEntry) => {
    emitMascotSoundEvent({ name: entry.name, category: entry.category, action: 'bind' });
    const key = entryKey(entry);
    const ref: SampleRef = { kind: 'library', entryKey: key };
    const rebindTarget = panelModes.rebindTarget;
    if (rebindTarget) {
      const oldKey = rebindTarget;
      const cmds = buildRebindCommands(beatmap.data, oldKey, ref);
      if (cmds.length > 0) {
        history.begin('重绑缺失样本');
        try {
          history.executeBatch(cmds);
        } finally {
          history.end();
        }
      }
      setPanelModes((m) => exitRebindMode(m));
      setNotice(`已重绑：${oldKey} → ${key}（${cmds.length} 处）`);
    }
  };

  /** 缺失清单「查找重绑」：展开音效面板 + 搜索该文件名 + 进入重绑模式。 */
  const doLocateMissing = (key: string) => {
    dispatchLayout({ type: 'open', id: 'sounds' });
    revealPanel('sounds');
    setPanelModes(enterRebindMode(key));
    const base = key.slice(key.indexOf('|') + 1).split('/').pop() ?? key;
    setPanelFocus({ query: base, ts: Date.now() });
  };

  /** 播放/暂停切换（工具栏按钮 + Space 共用；到内容末尾后再播放从头开始）。 */
  const togglePlay = () => {
    liveSession.breakFollow();
    audioDebug.playToggleCall();
    if (clock.isPlaying) {
      clock.pause();
    } else {
      if (clock.currentTime >= getContentEnd()) clock.seek(0);
      player.play();
    }
  };

  /** 停止 = seek 0 + 暂停（TrackPlayer.stop 同语义 + 时间显示同步）。 */
  const doStop = () => {
    liveSession.breakFollow();
    player.stop();
    lastShownTimeRef.current = 0;
    setTime(0);
  };

  /** 跳转收尾（同滚轮：lazer SeekSmoothlyTo 平滑过渡；时间轴 / 时间显示逐帧跟随，直接跳时这里居中）。 */
  const seekToTime = (target: number) => {
    liveSession.breakFollow();
    const next = clampSeekTime(target, getContentEnd());
    if (instantTimelineSeekRef.current) {
      clock.seek(next);
      viewport.setCenterTime(next);
    } else {
      clock.seekSmoothly(next);
      if (!clock.seekAnimating) viewport.setCenterTime(next);
    }
  };

  /** Z / V：跳到第一个 / 最后一个物件。 */
  const jumpToObject = (which: 'first' | 'last') => {
    const objs = derived.objects;
    if (objs.length === 0) return;
    seekToTime(which === 'first' ? objs[0].object.time : objs[objs.length - 1].object.time);
  };

  /**
   * Ctrl+Shift+←/→：跳到上一个 / 下一个样本点（lazer seekSamplePoint，见 hitsound/samplePoints）。
   * lazer 跳到后在该点弹音效浮窗；这里选中该物件并聚焦该部位（头 / 身子 / 折返 / 尾），面板即编辑它。
   */
  const doSeekSamplePoint = (dir: 1 | -1) => {
    const target = findSamplePoint(derived.objects, clock.currentTime, dir);
    if (!target) return;
    seekToTime(target.time);
    selection.setRange([target.objectId]); // 选择订阅先收敛聚焦，下面再写入目标部位
    updatePartFocus(() => target.focus);
  };

  // ---- Shortcut Manager 写操作（面板回调：写 manager + 持久化 + 重渲染）----

  const applyShortcutBinding = (actionId: string, binding: ShortcutBinding): SetBindingResult => {
    const result = shortcutManager.setBinding(actionId, binding);
    if (result.ok) {
      shortcutManager.save(window.localStorage);
      setShortcutsVersion((v) => v + 1);
      notifyShortcutChanges();
    }
    return result;
  };

  const resetShortcutBinding = (actionId: string) => {
    shortcutManager.resetBinding(actionId);
    shortcutManager.save(window.localStorage);
    setShortcutsVersion((v) => v + 1);
    notifyShortcutChanges();
  };

  const resetAllShortcuts = () => {
    shortcutManager.resetAll();
    shortcutManager.save(window.localStorage);
    setShortcutsVersion((v) => v + 1);
    notifyShortcutChanges();
  };

  useEffect(() => subscribeShortcutChanges(() => setShortcutsVersion((v) => v + 1)), []);

  // 快捷键（绑定表驱动；面板打开时挂起）。
  useEffect(
    () =>
      attachEditorShortcuts(
        window,
        shortcutManager,
        {
          onDelete: () => {
            if (placement.editMode !== 'objects' || placement.isPlacing) return;
            const objects = [...selection.ids]
              .map((id) => beatmap.getObject(id))
              .filter((o): o is HitObject => o !== undefined);
            if (objects.length > 0) history.execute(new RemoveObjectsCommand(objects));
          },
          onUndo: () => {
            endVolumeDragsRef.current();
            if (!placement.cancel()) showHistoryConflicts(history.undo());
          },
          onRedo: () => {
            endVolumeDragsRef.current();
            if (!placement.isPlacing) showHistoryConflicts(history.redo(), true);
          },
          onSave: () => void saveNowRef.current(),
          onSaveCloud: () => void saveCloudNowRef.current(),
          onTool: (next) => setTool(next),
          onToggleNewCombo: doToggleNewCombo,
          onCycleGridSpacing: cyclePositionGridSpacing,
          onTogglePositionGrid: togglePositionGrid,
          onToggleDistanceSnap: toggleDistanceSnap,
          onSelectAll: () => selection.setRange(beatmap.objects.map((o) => o.id)),
          // 没选中物件时返回 false：不拦截，Ctrl+C / X 交还浏览器（2026-10-11 交互审查）。
          onCopy: () => (doCopy() > 0 ? undefined : false),
          onCut: () => {
            if (placement.editMode !== 'objects' || placement.isPlacing) return;
            if (doCopy() === 0) return false;
            const objects = selectedObjects();
            history.execute(new RemoveObjectsCommand(objects));
          },
          onPaste: () => {
            if (placement.editMode !== 'objects' || placement.isPlacing) return;
            const clip = clipboardRef.current;
            if (!clip || clip.objects.length === 0) return;
            const target = beatmap.controlPoints.snapTime(Math.max(0, clock.currentTime), divisorRef.current);
            const pasted = pasteObjects(clip, target);
            history.begin('粘贴');
            try {
              history.executeBatch(pasted.map((o) => new AddObjectCommand(o)));
            } finally {
              history.end();
            }
            selection.setRange(pasted.map((o) => o.id));
          },
          onDuplicate: () => {
            if (placement.editMode !== 'objects' || placement.isPlacing) return;
            const objects = selectedObjects();
            if (objects.length === 0) return;
            doCopy(); // ppy Clone = Copy + Paste（剪贴板同步填充）
            const dup = duplicateObjects(objects, beatmap.controlPoints, divisorRef.current);
            history.begin('复制放置');
            try {
              history.executeBatch(dup.map((o) => new AddObjectCommand(o)));
            } finally {
              history.end();
            }
            selection.setRange(dup.map((o) => o.id));
          },
          onCancel: () => {
            if (liveSession.getSnapshot().penActive) {
              liveSession.setPenActive(false);
              return;
            }
            if (placement.cancel()) return;
            // Esc 逐层取消：先收起红 / 绿线浮窗，再清空选区，最后从放置工具切回选择工具。
            if (activeTimingKeyRef.current) {
              closeTimingPopover('escape');
              return;
            }
            if (selection.size > 0) {
              selection.clear();
              return;
            }
            if (placement.activeTool !== 'select') {
              setTool('select');
              return;
            }
            return false;
          },
          onToggleAddition: doToggleAddition,
          onSetBank: (scope, bank) => doSetBank(scope, bank),
          onSeekSamplePoint: doSeekSamplePoint,
          onCopyHitsound: doCopyHitsound,
          onPasteHitsound: doPasteHitsound,
          onTogglePlay: togglePlay,
          onStop: doStop,
          onJumpFirstObject: () => jumpToObject('first'),
          onJumpLastObject: () => jumpToObject('last'),
          onAddBookmark: doAddBookmark,
          onRemoveBookmark: doRemoveClosestBookmark,
          onSeekBookmark: doSeekBookmark,
          onLivePenHoldStart: () => {
            const res = liveSession.beginPenHold();
            return res !== 'ignored';
          },
          onLivePenHoldEnd: () => {
            liveSession.endPenHold();
          },
          onFocusLiveChat: () => {
            const snap = liveSession.getSnapshot();
            if (snap.phase !== 'connected' && snap.phase !== 'reconnecting') return false;
            const active = document.activeElement as HTMLElement | null;
            if (
              active &&
              (active.tagName === 'BUTTON' ||
                active.tagName === 'A' ||
                active.tagName === 'SUMMARY' ||
                active.getAttribute('role') === 'button' ||
                active.getAttribute('role') === 'menuitem' ||
                active.getAttribute('role') === 'tab' ||
                active.getAttribute('role') === 'option')
            ) {
              return false;
            }
            setLiveChatVisible(true);
            setLiveChatFocusReq((n) => n + 1);
            return true;
          },
          onOpenShortcuts: () => setShortcutsOpen((o) => !o),
          onOpenDifficulty: () => menuBarRef.current?.open('difficulty', difficultyTriggerRef.current),
          onToggleTimingPanel: () => {
            if (panelPlace(layoutRef.current, 'timing') === 'closed') revealPanel('timing');
            dispatchLayout({ type: 'toggle', id: 'timing' });
          },
          onCycleNodeFocus: doCycleNodeFocus,
          onTransform: doTransform,
        },
        { isSuspended: () => useStore.getState().view !== 'editor' || wheelStateRef.current.open || tfInteractingRef.current || linkImportBusyRef.current || receivedBusyRef.current || shortcutsOpenRef.current || editorInputBlocked() },
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [beatmap, selection, history, placement, clock, shortcutManager, doToggleNewCombo],
  );

  // Tab 按住呼出音效序号组圆盘：记录指针坐标，松开 Tab 选中悬停扇区或停在中心取消备用。
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
      const cur = wheelStateRef.current;
      if (!cur.open) return;
      const sector = hitTestWheelSector(
        e.clientX - cur.x,
        e.clientY - cur.y,
        wheelSlotsRef.current.length,
        WHEEL_DEADZONE_RADIUS,
      );
      if (sector !== cur.hoveredSector) {
        setWheelStateSync((w) => (w.open ? { ...w, hoveredSector: sector } : w));
      }
    };
    const isWheelSuspended = () =>
      !editorActiveRef.current ||
      tfInteractingRef.current ||
      linkImportBusyRef.current ||
      receivedBusyRef.current ||
      shortcutsOpenRef.current ||
      editorInputBlocked();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && wheelStateRef.current.open) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeRadialWheel();
        return;
      }
      if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isWheelSuspended()) return;
      const el = e.target as HTMLElement | null;
      if (el && isTypingTarget(el, e.key)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat || wheelStateRef.current.open) return;
      const center = clampWheelCenter(
        lastPointerRef.current.x,
        lastPointerRef.current.y,
        window.innerWidth,
        window.innerHeight,
        WHEEL_OUTER_RADIUS,
      );
      setWheelStateSync({ open: true, x: center.x, y: center.y, hoveredSector: null });
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const cur = wheelStateRef.current;
      if (!cur.open) return;
      e.preventDefault();
      const { x, y } = lastPointerRef.current;
      const sector = hitTestWheelSector(x - cur.x, y - cur.y, wheelSlotsRef.current.length, WHEEL_DEADZONE_RADIUS) ?? cur.hoveredSector;
      if (sector === null) {
        setArmedSampleIndexSync(null);
      } else {
        const slot = wheelSlotsRef.current[sector];
        setArmedSampleIndexSync(slot ? slot.index : null);
      }
      closeRadialWheel();
    };

    const onBlur = () => {
      closeRadialWheel();
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [closeRadialWheel, setArmedSampleIndexSync, setWheelStateSync]);

  // 兜底：即使 cancel 快捷键被改绑，编辑器内选中物件时按 Esc 仍优先取消选择。
  useEffect(() => {
    const onEscapeDeselect = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== 'Escape' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (useStore.getState().view !== 'editor') return;
      if (tfInteractingRef.current || linkImportBusyRef.current || receivedBusyRef.current || shortcutsOpenRef.current || editorInputBlocked()) return;
      const el = e.target as HTMLElement | null;
      if (el && isTypingTarget(el, e.key)) return;
      if (selection.size > 0) {
        e.preventDefault();
        selection.clear();
      }
    };
    window.addEventListener('keydown', onEscapeDeselect);
    return () => window.removeEventListener('keydown', onEscapeDeselect);
  }, [selection]);

  // 任何模型变更（含 canvas 内拖拽编辑、撤销重做）都刷新调试计数与面板数据版本。
  useEffect(
    () =>
      derived.subscribe(() => {
        setObjectCount(beatmap.objects.length);
        setModelVersion((v) => v + 1);
        reconcileNodeFocus(); // Phase 7：spanCount 变化等 → 聚焦钳制
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [derived, beatmap],
  );

  // 撤销/重做按钮状态走 history 订阅（模型事件在事务中间触发，读到的栈态是中间态）。
  useEffect(
    () =>
      history.subscribe(() => {
        setCanUndo(history.canUndo);
        setCanRedo(history.canRedo);
        setHistoryLabels({ undo: history.undoLabel ?? '', redo: history.redoLabel ?? '' });
      }),
    [history],
  );

  // 选择计数（调试行/联动显示）+ Phase 7：选择变化后聚焦收敛（非单选滑条 → 清除）+ 协同直播选区广播。
  useEffect(
    () =>
      selection.subscribe((ids) => {
        setSelectionCount(ids.size);
        setSelectionRevision(selection.revision);
        reconcileNodeFocus();
        if (liveSession.isActive) liveSession.updateLocalPresence({ selectedIds: [...ids] });
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selection, liveSession],
  );

  // 卸载清理（StrictMode 安全）：暂停播放、断开挂载在共享 MasterBus 的音频节点与 WASM 变速器、
  // 停止在途音效并收尾挂起的音量拖拽事务；保留 useState 订阅，若 StrictMode 重挂可惰性恢复。
  useEffect(
    () => () => {
      player.releaseAudioNodes();
      sampleCache.disconnectBus();
      midiSampler.stopAll(40);
      midiSampler.disconnectBus();
      auditioner.stopUrl();
      timingVolumeAbortRef.current?.abort();
      timingVolumeAbortRef.current = null;
      if (timingVolumeTxnRef.current) {
        timingVolumeTxnRef.current = false;
        history.end();
      }
      objectVolumeAbortRef.current?.abort();
      objectVolumeAbortRef.current = null;
      if (objectVolumeTxnRef.current) {
        objectVolumeTxnRef.current = false;
        history.end();
      }
    },
    [player, sampleCache, midiSampler, auditioner, history],
  );

  const desktopImportOsuRef = useRef(doImportOsu);
  const desktopImportOszRef = useRef(doImportOsz);
  const desktopImportHsbRef = useRef(doImportHsb);
  const desktopImportSkinRef = useRef(skinPrefs.importFile);
  const desktopRefreshCloudSavesRef = useRef(refreshCloudSaves);
  useEffect(() => {
    desktopImportOsuRef.current = doImportOsu;
    desktopImportOszRef.current = doImportOsz;
    desktopImportHsbRef.current = doImportHsb;
    desktopImportSkinRef.current = skinPrefs.importFile;
    desktopRefreshCloudSavesRef.current = refreshCloudSaves;
  }, [doImportOsu, doImportOsz, doImportHsb, skinPrefs.importFile, refreshCloudSaves]);

  const isEditorDirty = dirty || midiMeta.dirty;
  useEffect(() => {
    if (!getDesktopShell()?.sidebarNav) return;
    postDesktopMessage({ type: 'editorDirtyChanged', dirty: isEditorDirty });
    return () => {
      postDesktopMessage({ type: 'editorDirtyChanged', dirty: false });
    };
  }, [isEditorDirty]);

  useEffect(() => {
    return subscribeDesktopHostMessages(
      (msg) => {
        if (msg.type === 'openShortcuts') {
          setHelpOpen(false);
          setShortcutsOpen(true);
        } else if (msg.type === 'openHelp') {
          if (useStore.getState().view !== 'editor') return;
          setShortcutsOpen(false);
          setHelpOpen(true);
        } else if (msg.type === 'closeHelp') {
          setHelpOpen(false);
        } else if (msg.type === 'openFileMenu') {
          const trigger = document.querySelector<HTMLButtonElement>('[data-testid="menu-file"]');
          if (trigger && trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
        } else if (msg.type === 'save') {
          void saveNowRef.current();
        } else if (msg.type === 'cancelSaveTargetPrompt') {
          const request = closeSaveRef.current;
          if (!request || request.requestId !== msg.requestId) return;
          closeSaveRef.current = null;
          request.onTimeout?.();
        } else if (msg.type === 'flushBeforeClose') {
          void respondToEditorFlush(msg, async (wantSave) => {
            if (closeSaveRef.current) return false;
            autosaveRef.current?.cancel();
            if (wantSave) {
              const midiWasDirty = midiDirtyRef.current;
              const request: CloseSaveRequest = {
                requestId: msg.requestId,
                onTimeout: () => { if (history.dirty) autosaveRef.current?.trigger(); },
              };
              closeSaveRef.current = request;
              try {
                const midiOk = await flushMidiTrackRef.current().catch(() => false);
                // A timeout during MIDI persistence must not open a late target prompt.
                if (closeSaveRef.current !== request) return false;
                request.onTimeout = undefined;
                if (!history.dirty && !midiWasDirty) return midiOk;
                const ok = Boolean(await saveNowRef.current());
                if (!ok && history.dirty) autosaveRef.current?.trigger();
                return ok && midiOk;
              } finally {
                if (closeSaveRef.current === request) closeSaveRef.current = null;
              }
            }
            await discardUnsavedRef.current();
            history.markSaved(history.revision);
            setDirty(false);
            return true;
          });
        } else if (msg.type === 'openSendMap') {
          setSendOpen(true);
          void desktopRefreshCloudSavesRef.current();
        } else if (msg.type === 'openMapInbox') {
          openTransferInbox(useStore.getState().user?.osu_id ?? undefined);
        } else if (msg.type === 'hostDeactivated') {
          // 切出编辑器时保持谱面音乐后台继续播放（音效总线由 editorActive effect 平滑渐隐），仅关闭帮助并停掉手动试听。
          setHelpOpen(false);
          auditioner.stopUrl();
        } else if (msg.type === 'openBeatmapLink' && typeof msg.url === 'string' && msg.url.trim()) {
          const url = msg.url.trim();
          queueBeatmapEditorIntent(url);
          window.dispatchEvent(new CustomEvent('hsb-desktop-open-beatmap-link', { detail: { url } }));
        } else if (
          msg.type === 'openEditorTransfer' &&
          typeof msg.transferId === 'string' &&
          typeof msg.userId === 'number'
        ) {
          requestOpenTransfer(msg.transferId, msg.userId);
        } else if (
          msg.type === 'importLocalSkin' &&
          typeof msg.url === 'string' &&
          typeof msg.filename === 'string'
        ) {
          const fileUrl = msg.url;
          const filename = msg.filename;
          setSkinOpen(true);
          void (async () => {
            try {
              const res = await fetch(fileUrl);
              if (!res.ok) throw new Error(`读取本机皮肤失败（${res.status}）`);
              const blob = await res.blob();
              const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
              await desktopImportSkinRef.current(file);
            } catch (error) {
              toast.error(error instanceof Error ? error.message : '导入本机皮肤失败');
            }
          })();
        } else if (
          msg.type === 'importLocalFile' &&
          typeof msg.url === 'string' &&
          typeof msg.filename === 'string'
        ) {
          const fileUrl = msg.url;
          const filename = msg.filename;
          const preferredDifficulty = typeof msg.preferredDifficulty === 'string' ? msg.preferredDifficulty : undefined;
          const localFolderPath = typeof msg.localFolderPath === 'string' ? msg.localFolderPath : undefined;
          const localSourceFolder = typeof msg.localSourceFolder === 'string' ? msg.localSourceFolder : undefined;
          const sourceGeneration = typeof msg.sourceGeneration === 'number' ? msg.sourceGeneration : undefined;
          void (async () => {
            try {
              const res = await fetch(fileUrl);
              if (!res.ok) throw new Error(`读取本机文件失败（${res.status}）`);
              const blob = await res.blob();
              const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
              if (filename.toLowerCase().endsWith('.hsb')) {
                await desktopImportHsbRef.current(file);
              } else if (filename.toLowerCase().endsWith('.osu')) {
                await desktopImportOsuRef.current(file);
              } else {
                const oszOptions = (preferredDifficulty || localFolderPath || localSourceFolder)
                  ? {
                      ...(preferredDifficulty ? { preferredDifficulty } : {}),
                      ...(localFolderPath ? { localFolderPath } : {}),
                      ...(localSourceFolder ? { localSourceFolder, sourceGeneration } : {}),
                    }
                  : undefined;
                await desktopImportOszRef.current(file, undefined, oszOptions);
              }
            } catch (error) {
              toast.error(error instanceof Error ? error.message : '导入本机谱面失败');
            }
          })();
        }
      },
      [
        'openShortcuts',
        'openHelp',
        'closeHelp',
        'openFileMenu',
        'save',
        'flushBeforeClose',
        'cancelSaveTargetPrompt',
        'openSendMap',
        'openMapInbox',
        'hostDeactivated',
        'openBeatmapLink',
        'openEditorTransfer',
        'importLocalSkin',
        'importLocalFile',
      ],
    );
  }, [player, auditioner, discardUnsavedRef, history, saveNowRef]);

  const applyZoom = (factor: number) => {
    viewport.zoomBy(factor);
    viewport.saveTimelineZoom(beatmap.data.editor);
    setZoom(visibleMsToZoom(viewport.visibleDuration));
  };

  /** 时间轴缩放重置（1.00×，时间轴右端大按钮）。 */
  const resetZoom = () => {
    viewport.setVisibleMs(DEFAULT_VISIBLE_MS);
    viewport.saveTimelineZoom(beatmap.data.editor);
    setZoom(visibleMsToZoom(viewport.visibleDuration));
  };

  const offscreenObjects = useMemo(() => {
    void modelVersion;
    return collectOffscreenObjects(derived.objects, derived.circleRadius, derived.circleScale);
  }, [modelVersion, derived]);
  const offscreenObjectIdSet = useMemo(() => new Set(offscreenObjects.map((o) => o.id)), [offscreenObjects]);
  useEffect(() => {
    offscreenObjectIdSetRef.current = offscreenObjectIdSet;
  }, [offscreenObjectIdSet]);
  const [offscreenCursor, setOffscreenCursor] = useState<OffscreenJumpCursor | null>(null);
  const offscreenCursorRef = useRef<OffscreenJumpCursor | null>(null);
  useEffect(() => {
    if (offscreenObjects.length === 0) offscreenCursorRef.current = null;
  }, [offscreenObjects.length]);
  useEffect(
    () =>
      beatmap.subscribe((event) => {
        if (event.type === 'objects-removed' && event.objects.length === 0) {
          offscreenCursorRef.current = null;
          setOffscreenCursor(null);
        }
      }),
    [beatmap],
  );
  const offscreenActiveIndex = useMemo(() => {
    void selectionRevision;
    if (!offscreenCursor || selection.size !== 1 || !selection.has(offscreenCursor.id)) return null;
    const idx = offscreenObjects.findIndex((item) => item.id === offscreenCursor.id);
    return idx >= 0 ? idx : null;
  }, [offscreenCursor, offscreenObjects, selection, selectionRevision]);
  const focusEditorObject = (item: Pick<HitObject, 'id' | 'time'>) => {
    cancelPlayfieldGestureRef.current();
    cancelTimelineGestureRef.current();
    placement.cancel();
    clock.pause();
    if (tool !== 'select') setTool('select');
    clock.seek(item.time);
    const actualTime = clock.currentTime;
    viewport.followTime(actualTime);
    lastShownTimeRef.current = actualTime;
    setTime(actualTime);
    selection.setRange([item.id]);
    updatePartFocus(() => null);
    return actualTime;
  };
  const [keyboardObjectStatus, setKeyboardObjectStatus] = useState('');
  const moveToObject = (direction: -1 | 1) => {
    const objects = beatmap.objects;
    const selected = selection.size === 1 ? selection.ids.values().next().value : undefined;
    const index = selected ? objects.findIndex(item => item.id === selected) : -1;
    let target = index >= 0 ? index + direction : objects.findIndex(item => item.time >= clock.targetTime);
    if (index < 0 && target < 0) target = objects.length;
    if (index < 0 && direction < 0) target--;
    const item = objects[target];
    if (!item) {
      setKeyboardObjectStatus(direction < 0 ? '没有上一个物件' : '没有下一个物件');
      return;
    }
    focusEditorObject(item);
    setKeyboardObjectStatus(`物件 ${target + 1} / ${objects.length}，${formatTime(item.time)}`);
  };
  const jumpToNextOffscreen = () => {
    if (offscreenObjects.length === 0) return;
    const soleSelectedId = selection.size === 1 ? ([...selection.ids][0] ?? null) : null;
    const target = pickNextOffscreenObject(offscreenObjects, clock.targetTime, offscreenCursorRef.current, soleSelectedId);
    if (!target) return;
    const nextCursor: OffscreenJumpCursor = { id: target.item.id, time: focusEditorObject(target.item) };
    offscreenCursorRef.current = nextCursor;
    setOffscreenCursor(nextCursor);
  };

  const computeEditorMascotState = (useLiveOffscreen: boolean) => {
    const currentDiffId = difficultySetRef.current?.currentId ?? '';
    const entryVersion =
      difficultySetRef.current?.entries.find((e) => e.id === currentDiffId)?.version?.trim() ?? '';
    const difficultyVersion = beatmap.data.metadata.version.trim() || entryVersion || '当前难度';
    const pid = projectIdRef.current ?? currentProjectId ?? 'scratch';
    const meta = beatmap.data.metadata;
    const beatmapKey = `${pid}::${currentDiffId || difficultyVersion}::${meta.title}|${beatmap.data.general.audioFilename}`;
    const active =
      editorActive &&
      (beatmap.objects.length > 0 || beatmap.data.timingPoints.length > 0 || Boolean(difficultySetRef.current));
    if (!active) {
      return { active: false, beatmapKey: '', difficultyId: '', difficultyVersion: '', issues: [] };
    }
    const targetOffscreen = useLiveOffscreen
      ? collectOffscreenObjects(derived.objects, derived.circleRadius, derived.circleScale)
      : offscreenObjects;
    const issues = inspectBeatmapIssues({
      timingPoints: beatmap.data.timingPoints,
      objects: beatmap.objects,
      offscreenObjects: targetOffscreen,
      sliderMultiplier: beatmap.data.difficulty.sliderMultiplier,
    });
    return { active: true, beatmapKey, difficultyId: currentDiffId, difficultyVersion, issues };
  };
  const computeEditorMascotStateRef = useRef(computeEditorMascotState);
  const mascotPreviewRef = useRef<{ proposal: MascotEditProposal; context: string } | null>(null);
  const mascotPreviewSeqRef = useRef(0);
  const mascotEditContext = () => JSON.stringify([
    editorActive, projectIdRef.current, difficultySetRef.current?.currentId,
    history.revision, [...selection.ids].sort(), editModeRef.current,
    liveReadOnlyRef.current, divisorRef.current,
  ]);
  const mascotContextRef = useRef(mascotEditContext);
  const mascotRollbackStoreRef = useRef(new Map<string, MascotEditRollbackRecord>());
  const refreshMascotBackground = async (nextBg: string | undefined) => {
    if (!nextBg) {
      setBackgroundBlob(null);
      return;
    }
    const pid = projectIdRef.current ?? currentProjectId;
    if (!pid) {
      setBackgroundBlob(null);
      return;
    }
    const resolved = await resolveStoredBackground(assetStore, pid, nextBg).catch(() => null);
    setBackgroundBlob(resolved ? resolved.blob : null);
  };

  const mascotControls = {
    seekToTime: (ms: number, objectId?: string) => {
      const target = objectId ? beatmap.getObject(objectId) : undefined;
      if (target) {
        focusEditorObject({ id: target.id, time: ms });
        return;
      }
      cancelPlayfieldGestureRef.current();
      cancelTimelineGestureRef.current();
      placement.cancel();
      clock.pause();
      clock.seek(ms);
      const actualTime = clock.currentTime;
      viewport.followTime(actualTime);
      lastShownTimeRef.current = actualTime;
      setTime(actualTime);
    },
    openHelp: () => setHelpOpen(true),
    openAddSample: (entryKeyValue: string, entryName: string) => openAddSample(entryKeyValue, entryName),
    readMapsetSnapshot: (query?: string) =>
      buildEditorMapsetSnapshot({
        beatmap: beatmap.data,
        difficultySet: difficultySetRef.current,
        projectId: projectIdRef.current ?? currentProjectId,
        assetStore,
        extraFiles: extraFilesRef.current,
        audioDurationSec: player.durationMs > 0 ? player.durationMs / 1000 : null,
        isLiveViewer: liveViewerMapRef.current,
        liveViewerAssets: liveViewerMapRef.current ? liveViewerAssets.snapshot() : null,
        query,
        selectionIds: [...selection.ids],
        playheadMs: Math.round(clock.currentTime),
        editMode: editModeRef.current,
        beatDivisor: divisorRef.current,
      }),
    getLiveState: () => computeEditorMascotState(true),
    getContextKey: () => mascotContextRef.current(),
    getProjectSaveKey: () => String(projectIdRef.current ?? currentProjectId ?? ''),
    inspectCurrentSnap: (divisors?: number[]) => {
      const rep = inspectBeatmapSnap(beatmap.data, {
        detectDivisors: divisors && divisors.length > 0 ? divisors : undefined,
      });
      return {
        totalIssues: rep.totalIssues,
        samples: rep.items.map((s) => ({
          timeMs: s.timeMs,
          timestamp: formatEditorTimestamp(s.timeMs),
          partLabel: s.partLabel,
          offsetMs: s.offsetMs,
        })),
      };
    },
    previewEditProposal: async (proposal: MascotEditProposal) => {
      const context = mascotContextRef.current();
      const reqSeq = ++mascotPreviewSeqRef.current;
      if (mascotPreviewRef.current?.proposal.id === proposal.id) {
        mascotPreviewRef.current = null;
      }
      const sim = await previewMascotEditProposal({
        proposal,
        beatmap: beatmap.data,
        difficultySet: difficultySetRef.current,
        projectId: projectIdRef.current ?? currentProjectId,
        assetStore,
        formatVersion: derived.formatVersion,
        sampleMap: sampleMapRef.current,
        selectedIds: [...selection.ids],
        editMode: editModeRef.current,
        liveReadOnly: liveReadOnlyRef.current,
        beatDivisor: divisorRef.current,
      });
      if (context !== mascotContextRef.current()) {
        mascotPreviewRef.current = null;
        throw new Error('谱面已变化，请重新预览。');
      }
      if (reqSeq === mascotPreviewSeqRef.current) {
        if (sim.preview.canApply) {
          mascotPreviewRef.current = { proposal, context };
        } else if (mascotPreviewRef.current?.proposal.id === proposal.id) {
          mascotPreviewRef.current = null;
        }
      }
      return sim.preview;
    },
    applyEditProposal: async (proposal: MascotEditProposal) => {
      const approved = mascotPreviewRef.current;
      if (!approved || approved.proposal !== proposal || approved.context !== mascotContextRef.current()) {
        return { ok: false as const, error: '谱面或选区已变化，请重新预览。' };
      }
      const { result, rollbackRecord } = await applyMascotEditProposal({
        isCurrent: () => approved.context === mascotContextRef.current(),
        proposal,
        beatmap,
        history,
        difficultySet: difficultySetRef.current,
        projectId: projectIdRef.current ?? currentProjectId,
        assetStore,
        formatVersion: derived.formatVersion,
        sampleMap: sampleMapRef.current,
        selectedIds: [...selection.ids],
        editMode: editModeRef.current,
        liveReadOnly: liveReadOnlyRef.current,
        beatDivisor: divisorRef.current,
        onDifficultySetUpdate: setDifficultySet,
        onBackgroundRefresh: refreshMascotBackground,
      });
      if (result.ok) {
        if (mascotPreviewRef.current === approved) {
          mascotPreviewRef.current = null;
        }
        if (rollbackRecord) {
          mascotRollbackStoreRef.current.set(result.rollbackToken.id, rollbackRecord);
          if (mascotRollbackStoreRef.current.size > 12) {
            const oldestKey = mascotRollbackStoreRef.current.keys().next().value;
            if (oldestKey) mascotRollbackStoreRef.current.delete(oldestKey);
          }
          setDirty(true);
          void cacheNowRef.current();
          bumpBeatmapFiles();
          syncLiveHostIfNeeded();
        }
      }
      return result;
    },
    rollbackEdit: async (token: MascotEditRollbackToken) => {
      const record = mascotRollbackStoreRef.current.get(token.id);
      if (!record) return { ok: false, message: '没有找到对应的撤销快照，可能已被清理或已撤销。' };
      const isSameProject =
        record.projectId === (projectIdRef.current ?? currentProjectId) ||
        (record.projectId === null && record.otherDiffSnapshots.length === 0);
      if (liveReadOnlyRef.current || !isSameProject ||
        record.currentDiffId !== (difficultySetRef.current?.currentId ?? 'current')) {
        return { ok: false, message: '请回到原谱面和难度后再撤销。' };
      }
      const res = await rollbackMascotEditRecord({
        record,
        beatmap,
        history,
        assetStore,
        onDifficultySetUpdate: setDifficultySet,
        onBackgroundRefresh: refreshMascotBackground,
      });
      if (!res.ok) return res;
      mascotRollbackStoreRef.current.delete(token.id);
      setDirty(true);
      void cacheNowRef.current();
      bumpBeatmapFiles();
      syncLiveHostIfNeeded();
      return res;
    },
    clearGeometryPreview: (proposalId?: string) => {
      if (!proposalId) {
        mascotPreviewSeqRef.current += 1;
        mascotPreviewRef.current = null;
        return;
      }
      if (mascotPreviewRef.current?.proposal.id === proposalId) {
        mascotPreviewSeqRef.current += 1;
        mascotPreviewRef.current = null;
      }
    },
    switchToObjectsMode: () => {
      setEditMode('objects');
      return editModeRef.current === 'objects';
    },
    triggerSave: async (expectedProjectKey?: string) => {
      const currentKey = String(projectIdRef.current ?? currentProjectId ?? '');
      if (expectedProjectKey !== undefined && expectedProjectKey !== currentKey) {
        toast.info('当前已切换到其他工程，请在新工程中手动保存。');
        return false;
      }
      return saveNowRef.current();
    },
  };
  const mascotControlsRef = useRef(mascotControls);
  useEffect(() => {
    mascotContextRef.current = mascotEditContext;
    computeEditorMascotStateRef.current = computeEditorMascotState;
    mascotControlsRef.current = mascotControls;
  });
  useEffect(() => {
    registerEditorMascotControls({
      seekToTime: (ms, objectId) => mascotControlsRef.current.seekToTime(ms, objectId),
      openHelp: () => mascotControlsRef.current.openHelp(),
      openAddSample: (entryKeyValue, entryName) => mascotControlsRef.current.openAddSample(entryKeyValue, entryName),
      openMapsetTools: () => setMapsetToolsOpen(true),
      readMapsetSnapshot: (query?: string) => mascotControlsRef.current.readMapsetSnapshot(query),
      getLiveState: () => mascotControlsRef.current.getLiveState(),
      getContextKey: () => mascotControlsRef.current.getContextKey(),
      getProjectSaveKey: () => mascotControlsRef.current.getProjectSaveKey?.() ?? '',
      inspectCurrentSnap: (divisors?: number[]) => mascotControlsRef.current.inspectCurrentSnap?.(divisors) ?? null,
      previewEditProposal: (proposal) => mascotControlsRef.current.previewEditProposal(proposal),
      applyEditProposal: (proposal) => mascotControlsRef.current.applyEditProposal(proposal),
      rollbackEdit: (token) => mascotControlsRef.current.rollbackEdit(token),
      clearGeometryPreview: (proposalId?: string) => mascotControlsRef.current.clearGeometryPreview(proposalId),
      switchToObjectsMode: () => mascotControlsRef.current.switchToObjectsMode(),
      triggerSave: (expectedProjectKey?: string) => mascotControlsRef.current.triggerSave(expectedProjectKey),
    });
    return () => {
      mascotPreviewSeqRef.current += 1;
      mascotPreviewRef.current = null;
      registerEditorMascotControls(null);
      publishEditorMascotState({ active: false, beatmapKey: '', difficultyId: '', difficultyVersion: '', issues: [] });
    };
  }, []);
  const automaticMascotChecks = useAutomaticMascotChecks();
  const [inspectionRevision, setInspectionRevision] = useState(0);
  useEffect(() => {
    if (!automaticMascotChecks || !editorActive) return;
    return beatmap.subscribeChanges(events => {
      if (events.some(e => e.type.startsWith('objects-') || e.type === 'control-points-changed' || e.type === 'difficulty-changed' || e.type === 'general-changed')) {
        setInspectionRevision(n => n + 1);
      }
    });
  }, [automaticMascotChecks, beatmap, editorActive]);
  const inspectionVersion = beatmap.data.metadata.version;
  const lastMascotDiffKeyRef = useRef('');
  const mascotDiffId = difficultySet?.currentId ?? '';
  useEffect(() => {
    mascotPreviewSeqRef.current += 1;
    mascotPreviewRef.current = null;
  }, [editorActive, currentProjectId, mascotDiffId]);
  useEffect(() => {
    if (!editorActive || !automaticMascotChecks) {
      lastMascotDiffKeyRef.current = '';
      publishEditorMascotState({ active: false, beatmapKey: '', difficultyId: '', difficultyVersion: '', issues: [] });
      return;
    }
    const diffKey = `${currentProjectId ?? 'scratch'}::${mascotDiffId}::${inspectionVersion}`;
    const diffChanged = lastMascotDiffKeyRef.current !== diffKey;
    lastMascotDiffKeyRef.current = diffKey;
    const delayMs = diffChanged ? 0 : 450;
    const timer = window.setTimeout(() => {
      publishEditorMascotState(computeEditorMascotStateRef.current(false));
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [automaticMascotChecks, editorActive, currentProjectId, mascotDiffId, inspectionRevision, inspectionVersion]);

  // 全局胶囊音量条 → 音频链：音乐/音效独立通道由 editorAudioBridge 同步（主音量由 GlobalVolumeHud 同步主总线）。
  useEffect(() => {
    const sync = () => {
      const snap = getEditorAudioSnapshot();
      player.setVolume(snap.music);
      sampleCache.setBusVolume(snap.effect);
      midiSampler.setBusVolume(snap.effect);
    };
    sync();
    return subscribeEditorAudio(sync);
  }, [player, sampleCache, midiSampler]);

  // 注册编辑器音乐源到全局避让（Ducking）引擎：试听音效时渐降音乐，非编辑器页播整曲时自动暂停后台音乐。
  useEffect(() => {
    return musicDucking.registerMusicSource({
      id: 'editor-music',
      isPlaying: () => clock.isPlaying,
      setDuckMultiplier: (mult, rampMs) => player.setDuckMultiplier(mult, rampMs),
      pauseForExternalMusic: () => {
        if (useStore.getState().view !== 'editor' && clock.isPlaying) {
          player.pause();
        }
      },
    });
  }, [clock, player]);

  // 客户端 Keep-Alive 切页：离开编辑器时保持音乐继续播放，但编辑器音效总线平滑渐隐静音；切回时渐显恢复。
  useEffect(() => {
    sampleCache.setSceneMultiplier(editorActive ? 1 : 0, 300);
    midiSampler.setSceneMultiplier(editorActive ? 1 : 0, 300);
  }, [editorActive, sampleCache, midiSampler]);

  // 暴露编辑器播放/暂停给全局胶囊音量条（非编辑器页左侧按钮）
  useEffect(() => {
    togglePlayRef.current = togglePlay;
  });
  useEffect(() => {
    registerEditorTransport({
      hasTrack: trackDuration > 0,
      playing,
      togglePlay: () => {
        if (useStore.getState().view !== 'editor' && !clock.isPlaying) {
          stopAllAuditions();
        }
        togglePlayRef.current();
      },
      pause: () => player.pause(),
    });
    return () => registerEditorTransport(null);
    // 仅在卸载时注销，状态变更由下方 effect 增量同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clock, player]);
  useEffect(() => {
    updateEditorTransportState({ hasTrack: trackDuration > 0, playing });
  }, [trackDuration, playing]);

  const toggleLoop = () => {
    const next = !looping;
    player.setLoop(next, 0);
    setLooping(next);
  };

  /** 音频偏移固定 +21ms（DEFAULT_AUDIO_OFFSET_MS，设置项已删）：挂载时写入 player 映射 + 波形前移。 */
  useEffect(() => {
    player.setAudioOffset(DEFAULT_AUDIO_OFFSET_MS);
    waveform.setOffsetMs(DEFAULT_AUDIO_OFFSET_MS);
  }, [player, waveform]);

  // ---- 菜单项 handler（toolbarLayout.EDITOR_MENUS → 动作；Record 类型强制穷尽接线）----

  const menuHandlers: Record<Exclude<MenuItemId, DevMenuItemId>, () => void> & Partial<Record<DevMenuItemId, () => void>> = {
    'file.save': () => void saveNowRef.current(),
    'file.save-cloud': () => void saveCloudNowRef.current(),
    'file.local-history': () => {}, // 动态段（缓存图谱列表渲染在菜单内）
    'file.history': () => {}, // 动态段（云端历史记录渲染在菜单内）
    'file.send': () => { setSendOpen(true); void refreshCloudSaves(); },
    'file.inbox': () => openTransferInbox(cloudUserId ?? undefined),
    'file.import-osz': () => oszImportRef.current?.click(),
    'file.import-osu': () => osuImportRef.current?.click(),
    'file.import-hsb': () => hsbImportRef.current?.click(),
    'file.export-osu': doExportOsu,
    'file.export-osz': () => void doExportOsz(),
    'file.export-hsb': () => void doExportHsb(),
    'file.new-difficulty': () => setSongSetupDialog({ open: true, mode: 'create' }),
    'file.song-setup': () => setSongSetupDialog({ open: true, mode: 'edit' }),
    'file.beatmap-files': () => setBeatmapFilesOpen(true),
    'edit.reverse': () => doTransform('reverse'),
    'edit.flip-h': () => doTransform('flip-h'),
    'edit.flip-v': () => doTransform('flip-v'),
    'edit.rotate-cw': () => doTransform('rotate-cw'),
    'edit.rotate-ccw': () => doTransform('rotate-ccw'),
    'edit.rotate': () => doTransform('rotate-popover'),
    'edit.scale': () => doTransform('scale-popover'),
    'difficulty.list': () => {}, // 动态段（谱面集难度列表渲染在菜单内）
    'view.panel.sounds': () => { if (panelPlace(layout, 'sounds') === 'closed') revealPanel('sounds'); dispatchLayout({ type: 'toggle', id: 'sounds' }); },
    'view.panel.hitsound': () => { if (panelPlace(layout, 'hitsound') === 'closed') revealPanel('hitsound'); dispatchLayout({ type: 'toggle', id: 'hitsound' }); },
    'view.panel.samples': () => { if (panelPlace(layout, 'samples') === 'closed') revealPanel('samples'); dispatchLayout({ type: 'toggle', id: 'samples' }); },
    'view.panel.timing': () => { if (panelPlace(layout, 'timing') === 'closed') revealPanel('timing'); dispatchLayout({ type: 'toggle', id: 'timing' }); },
    'view.panel.queue': () => { if (panelPlace(layout, 'queue') === 'closed') revealPanel('queue'); dispatchLayout({ type: 'toggle', id: 'queue' }); },
    'view.panel.review': () => { if (panelPlace(layout, 'review') === 'closed') revealPanel('review'); dispatchLayout({ type: 'toggle', id: 'review' }); },
    'view.timeline-waveform': () => dispatchLayout({ type: 'timeline', waveform: !layout.timeline.waveform }),
    'view.timeline-volume': () => dispatchLayout({ type: 'timeline', volumeLane: !layout.timeline.volumeLane }),
    'view.timeline-instant-seek': toggleInstantTimelineSeek,
    'view.footer-autohide': () => dispatchLayout({ type: 'footerAutoHide', value: !layout.footerAutoHide }),
    'view.reset-layout': () => dispatchLayout({ type: 'reset' }),
    'custom-skin': () => setSkinOpen(true),
    'feature.quick-hitsound': toggleQuickHitsound,
    'feature.position-grid': togglePositionGrid,
    'feature.grid-spacing': cyclePositionGridSpacing,
    'feature.distance-snap': toggleDistanceSnap,
    'feature.bookmark-toggle': doToggleBookmark,
    'feature.mapset-tools': () => setMapsetToolsOpen(true),
    'feature.live-broadcast': toggleLiveBroadcast,
    'feature.live-join': () => setJoinLiveOpen(true),
    'help.shortcuts': () => setShortcutsOpen(true),
    'help.guide': () => setHelpOpen(true),
    'help.changelog': () => useStore.getState().setView('changelog'),
    ...(import.meta.env.DEV ? {
      'dev.demo-track': () => void loadDemoTrack?.(),
      'dev.local-audio': () => fileInputRef.current?.click(),
      'dev.fixture-list': () => {}, // 动态段（测试图列表渲染在菜单内）
    } satisfies Record<DevMenuItemId, () => void> : {}),
  };

  /** 时间轴高度（视图：关波形 = 只留红绿线标签道 + 物件轨；也可拖下沿调，见 layout/TimelineRow）。 */
  const tlHeight = timelineHeight(layout);

  /** 谱面有内容（物件或红绿线）；还没导入 = false（菜单可点判定 / 空状态提示）。 */
  const hasContent = beatmap.objects.length > 0 || beatmap.data.timingPoints.length > 0;
  const midiVisible = midiOpen && editMode === 'sound' && hasContent;
  /** 菜单可点判定（2026-10-08：点了也没用的项灰掉，见 toolbarLayout.menuItemDisabledReason）。 */
  const menuState: MenuState = {
    hasContent,
    selectedCount: selectionCount,
    objectEditing: placement.editMode === 'objects',
    liveLoggedIn: cloudUserId !== null,
    liveActive: liveSnapshot.phase !== 'idle' && liveSnapshot.phase !== 'closed',
    liveIsHost: Boolean(liveSnapshot.self?.isHost),
    cloudLoggedIn: cloudUserId !== null,
  };

  /** 编辑菜单项 → 快捷键动作 id（菜单右侧键位提示）。 */
  const EDIT_MENU_HOTKEY: Partial<Record<EditMenuItemId, string>> = {
    'edit.reverse': 'reverse-selection',
    'edit.flip-h': 'flip-horizontal',
    'edit.flip-v': 'flip-vertical',
    'edit.rotate-cw': 'rotate-cw90',
    'edit.rotate-ccw': 'rotate-ccw90',
    'edit.rotate': 'rotate-popover',
    'edit.scale': 'scale-popover',
  };

  /** 菜单动态段：云端历史记录 / 难度列表 / 测试图列表。 */
  const renderMenuDynamic = (id: MenuItemId, close: () => void) => {
    const rowBtn =
      'flex h-8 w-full items-center gap-2 rounded-md px-3 text-left text-[12px] text-zinc-300 transition-colors enabled:cursor-pointer enabled:hover:bg-[#28243c] disabled:cursor-default disabled:opacity-60';
    if (id === 'file.local-history') {
      return (
        <LocalHistory
          label="缓存图谱"
          projects={localProjects}
          currentProjectId={currentProjectId}
          busy={!!cloudBusy || linkImportBusy || receivedBusy}
          error={localProjectsError}
          loadThumb={loadLocalThumb}
          onRefresh={refreshLocalProjects}
          onOpen={(pid) => {
            close();
            void doOpenLocalProject(pid).then(() => refreshLocalProjects());
          }}
          onDelete={(pid) => {
            void doDeleteLocalProject(pid).then(() => refreshLocalProjects());
          }}
          onClearOthers={() => doClearOtherLocalProjects().finally(() => { void refreshLocalProjects(); })}
        />
      );
    }
    if (id === 'file.history') {
      // 云端历史记录（2026-10-08）：每次保存一版（每个文件保留 20 版）；点一条读回，可删除单条。
      if (!cloudUserId) {
        return (
          <div className="px-3 py-2 text-[12px] text-zinc-600" data-testid="cloud-history-login">
            登录后可用：通过「保存到云端」上传的版本会显示在这里
          </div>
        );
      }
      return <CloudHistory key={cloudUserId} api={cloudApi} userId={cloudUserId}
        files={cloudSaves} error={cloudError} busy={!!cloudBusy || linkImportBusy || receivedBusy}
        onRefresh={refreshCloudSaves} onLoadMore={loadMoreCloudSaves}
        onOpen={(saveId) => { close(); void doOpenCloudSave(saveId); }} onDelete={doDeleteCloudSave}
        onDeleteFile={doDeleteCloudFile} />;
    }
    if (id === 'difficulty.list') {
      // 谱面集难度（lazer 文件 → 切换难度：按模式分组、组内按难度排序、当前打勾不可点）。
      const { currentId, groups } = difficultyMenuGroups(difficultySet, beatmap.data);
      if (groups.length === 0) {
        return (
          <div className="px-3 py-2 text-[12px] text-zinc-600" data-testid="difficulty-list-empty">
            （还没有谱面——导入 .osz 后这里列出谱面集的全部难度）
          </div>
        );
      }
      const modeLabel = ['osu!', 'osu!taiko', 'osu!catch', 'osu!mania'];
      return (
        <div className="max-h-72 overflow-y-auto px-1 py-1">
          {groups.map((group, gi) => (
            <div key={group[0].mode}>
              {gi > 0 && <div className="mx-2 my-1 h-px bg-[#28243c]" />}
              {groups.length > 1 && <div className="px-2 pb-0.5 pt-1 text-[11px] text-zinc-500">{modeLabel[group[0].mode] ?? `Mode ${group[0].mode}`}</div>}
              {group.map((e) => {
                const reason = liveDifficultyDisabledReason({
                  entry: e,
                  currentId,
                  isLiveViewer: isLiveViewerMap,
                  hostDifficultyId: liveSnapshot.hostDifficultyId,
                  availableDifficultyIds: liveSnapshot.availableDifficultyIds,
                  roomClosed: liveSnapshot.phase === 'closed',
                });
                const isCurrent = e.id === currentId;
                const isHostDiff = isLiveViewerMap && liveSnapshot.hostDifficultyId !== null && e.id === liveSnapshot.hostDifficultyId;
                const isLoadingDiff = isLiveViewerMap && liveDiffLoadingId === e.id;
                const isSyncingDiff = isLiveViewerMap && !isCurrent && !isHostDiff && e.mode === 0 && !liveSnapshot.availableDifficultyIds.includes(e.id) && liveSnapshot.phase !== 'closed';
                return (
                  <button
                    key={e.id}
                    className={`${rowBtn} h-9 text-[13px] disabled:opacity-100 ${isCurrent ? 'text-zinc-100' : reason ? 'text-zinc-600' : ''}`}
                    disabled={reason !== null || linkImportBusy || liveDiffLoadingId !== null}
                    title={
                      reason
                        ?? (isLiveViewerMap
                          ? isHostDiff
                            ? `切回主播当前难度 ${difficultyDisplayName(e.version)}`
                            : `查看 ${difficultyDisplayName(e.version)}（仅本端只读浏览）`
                          : `切换到 ${difficultyDisplayName(e.version)}（保留播放位置）`)
                    }
                    onClick={() => {
                      close();
                      if (isLiveViewerMap) {
                        void doSwitchLiveDifficulty(e.id);
                      } else {
                        void doSwitchDifficulty(e.id);
                      }
                    }}
                    data-testid="difficulty-item"
                    data-current={isCurrent ? 'true' : undefined}
                    data-host-difficulty={isHostDiff ? 'true' : undefined}
                  >
                    <span className="w-3 text-[#ff66ab]">{isCurrent ? '✓' : ''}</span>
                    <span className="flex-1 truncate">{difficultyDisplayName(e.version)}</span>
                    {isHostDiff && (
                      <span className="shrink-0 rounded bg-[#ff66ab]/20 px-1.5 py-0.5 text-[10px] font-medium text-[#ff99c7]">
                        主播
                      </span>
                    )}
                    {isLoadingDiff ? (
                      <span className="shrink-0 text-[11px] text-[#ff99c7]">加载中…</span>
                    ) : isSyncingDiff ? (
                      <span className="shrink-0 text-[11px] text-zinc-500">同步中…</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ))}
          {groups.flat().length === 1 && (
            <div className="px-2 pb-1 pt-1.5 text-[11px] text-zinc-600" data-testid="difficulty-list-single">
              这个谱面集只有一个难度
            </div>
          )}
        </div>
      );
    }
    if (import.meta.env.DEV && id === 'dev.fixture-list') {
      return (
        <div className="px-1 py-1">
          <div className="px-2 pb-1 text-[11px] text-zinc-500">导入测试图（.osu/.osz fixture）</div>
          {DEV_FIXTURES.map((f) => (
            <button
              key={f.label}
              className={`${rowBtn} font-mono text-[11px]`}
              disabled={linkImportBusy}
              title={linkImportBusy ? '正在加载谱面，请稍等' : undefined}
              onClick={() => {
                close();
                importDevFixture?.(f);
              }}
              data-testid="dev-fixture-item"
            >
              {f.label}
            </button>
          ))}
        </div>
      );
    }
    return null;
  };

  // modelVersion 仅用于订阅派生变更后强制重渲染（面板读取 beatmap 最新数据）。
  void modelVersion;

  // 单选转盘 → spinnerspin 行数据（2026-10-07）。滑条「身子」行已于 2026-10-08 随部位卡删除
  // （统一面板：聚焦身子时面板控件直接作用于滑条本体）。
  const targetsNow = selectedObjects();
  const impact = useMemo(() => {
    void modelVersion; void selectionRevision;
    if (!addSampleDialog?.applyToSelection || !targetsNow.length) return null;
    const index = addSampleDialog.index;
    const targets = ['slidertick', 'sliderslide', 'sliderwhistle'].includes(addSampleDialog.name) ? targetsNow.filter(o => o.kind === 'slider') : targetsNow;
    return targets.length ? previewSampleIndex(beatmap, targets, index, Math.max(derived.maxEndTime, player.durationMs)) : null;
    // targets are read from the mutable selection/model; revisions are their subscriptions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beatmap, derived, player, modelVersion, selectionRevision, addSampleDialog]);
  useEffect(() => {
    rangeHighlightsRef.current = impact?.ranges ?? [];
  }, [impact]);
  const saveIndicator = describeSaveStatus(saveStatus, currentProjectId, history.revision, useStore.getState().user?.id ?? null, cloudBusy);
  const comboState = selectionNewComboState(targetsNow);
  const comboActive = targetsNow.length > 0 && !placementIsPlacing ? comboState.enabled : pendingNewCombo;
  const comboMixed = targetsNow.length > 0 && !placementIsPlacing && comboState.mixed;
  const singleSpinnerDerived =
    targetsNow.length === 1 && targetsNow[0].kind === 'spinner'
      ? (derived.objects.find((o) => o.object.id === targetsNow[0].id) ?? null)
      : null;
  const spinnerSpin = singleSpinnerDerived ? spinnerSpinSpec(beatmap, singleSpinnerDerived) : null;

  /** 转盘 spinnerspin 试听：1s = 300ms 淡入 + 该转盘开头 1s 的 autoplay 变频（缺失不静默）。 */
  const doAuditionSpinnerSpin = () => {
    if (!spinnerSpin) return;
    const url = resolver.resolve(spinnerSpin.bank, 'spinnerspin', 0);
    if (!url) {
      setNotice(`样本缺失：spinnerspin`);
      return;
    }
    previewSlideLoop(sampleCache, url, spinnerSpin.volume, 1000, {
      fadeInMs: SPINNER_SPIN_FADE_IN_MS,
      rateAt: (elapsed) => spinnerSpinRate(spinnerSpin, spinnerSpin.startTime + elapsed),
      volumeChanges: spinnerSpin.volumeChanges?.map(change => ({ time: change.time - spinnerSpin.startTime, volume: change.volume })),
    });
    setNotice(`试听转盘循环音：spinnerspin（1s，autoplay 变频）`);
  };

  // Hitsound 面板键位提示与 Shortcut Manager 实时联动（默认键位时与旧文案一致）。
  const hsHotkeys = {
    whistle: formatBindings(shortcutManager.getBindings('toggle-whistle')),
    finish: formatBindings(shortcutManager.getBindings('toggle-finish')),
    clap: formatBindings(shortcutManager.getBindings('toggle-clap')),
    sampleSet: formatBindingGroup(
      ['bank-auto', 'bank-normal', 'bank-soft', 'bank-drum'].map((id) => shortcutManager.getBindings(id)),
    ),
    additions: formatBindingGroup(
      ['addition-bank-auto', 'addition-bank-normal', 'addition-bank-soft', 'addition-bank-drum'].map((id) =>
        shortcutManager.getBindings(id),
      ),
    ),
  };


  // 弹窗进 / 出场（2026-10-09 用户要求：瞬时弹窗都加过渡）：关掉后保留内容播完出场再卸载（lib/usePresence）。
  const shortcutsP = usePresence(shortcutsOpen);
  const addSampleP = usePresence(addSampleDialog);
  const addSampleShown = addSampleP.value;
  const difficultyP = usePresence(difficultyDialog);
  const difficultyShown = difficultyP.value;
  const importP = usePresence(importReport);
  const importShown = importP.value;
  const exportP = usePresence(exportReport);
  const exportShown = exportP.value;
  const warningsP = usePresence(warningsDialog);
  const warningsShown = warningsP.value;
  const helpP = usePresence(helpOpen);
  const skinP = usePresence(skinOpen);
  const leaveP = usePresence(leavePrompt);
  const leaveShown = leaveP.value;
  const saveTargetP = usePresence(saveTargetPrompt);
  const saveTargetShown = saveTargetP.value;
  const receiveP = usePresence(receivedMap.prompt?.userId === cloudUserId ? receivedMap.prompt : null);
  const receiveLoadingP = usePresence(receivedMap.loading);
  // 编辑器自写弹窗接管 Esc（捕获阶段拦下，不再落到全局「取消」清空选择；2026-10-11 交互审查）。
  useModalEscape(!!addSampleShown && addSampleP.state !== 'closed', () => replaceAddSampleDialog(null));
  useModalEscape(!!difficultyShown && difficultyP.state !== 'closed', () => difficultyShown?.onCancel());
  useModalEscape(!!importShown && importP.state !== 'closed', () => setImportReport(null));
  useModalEscape(!!exportShown && exportP.state !== 'closed', () => setExportReport(null));
  useModalEscape(!!warningsShown && warningsP.state !== 'closed', () => setWarningsDialog(null));
  useEffect(() => {
    if (!transformPopover) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('[data-hsb-select-content], [data-bs-tracking="true"]')) return;
      const target = e.target;
      if (target instanceof HTMLInputElement && target.type !== 'range' && target.closest('.editor-transform-toolbar')) {
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      cancelPlayfieldGestureRef.current();
      cancelTimelineGestureRef.current();
      hideTransformPopover(true);
      if (selection.size > 0) selection.clear();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [transformPopover, hideTransformPopover, selection]);
  const desktopMergeHeader = Boolean(getDesktopShell()?.hideEditorNav);
  const editorModeBar = (
    <EditorModeBar mode={editMode} onMode={setEditMode} hasContent={hasContent}
      title={beatmap.data.metadata.title} artist={beatmap.data.metadata.artist}
      difficulty={difficultyDisplayName(beatmap.data.metadata.version)}
      difficultyRef={difficultyTriggerRef} difficultyOpen={openMenu === 'difficulty'}
      difficultyHotkey={formatBindings(shortcutManager.getBindings('open-difficulty'))}
      onDifficulty={() => { if (difficultyTriggerRef.current) menuBarRef.current?.toggle('difficulty', difficultyTriggerRef.current); }}
      save={saveIndicator} saving={!!cloudBusy} onSave={() => void saveCloudNowRef.current()}
      hideSaveStatus={Boolean(getDesktopShell()?.localServer)} />
  );
  return (
    <div
      ref={(el) => { rootRef.current = el; setRootEl(el); }}
      className={`editor-view relative flex h-dvh ${adaptDevice ? 'w-full' : 'w-screen'} flex-col overflow-hidden bg-[#0b0b11] text-zinc-200`}
      onDragOver={onEditorDragOver}
      onDragLeave={onEditorDragLeave}
      onDrop={onEditorDrop}
    >
      {/* 页面级背景层（.osz 背景）：cover 等比铺满不拉伸 + 毛玻璃 + 75% 黑罩；内容之下。 */}
      {bgUrl && (
        <>
          <img
            src={bgUrl}
            alt=""
            data-testid="editor-bg-layer"
            className="pointer-events-none absolute inset-0 z-0 h-full w-full object-cover"
            style={{ filter: 'blur(24px)', transform: 'scale(1.1)' }}
          />
          <div className="pointer-events-none absolute inset-0 z-0 bg-black/75" data-testid="editor-bg-dim" />
        </>
      )}
      <div className="relative z-10 flex min-h-0 flex-1 flex-col">
      <header className="editor-main-header flex items-center gap-x-3 border-b border-[#28243c] px-3 py-1.5"
        onKeyDown={event => {
          if ((event.key === ' ' || event.key === 'Enter') && event.target instanceof HTMLButtonElement) event.stopPropagation();
        }}>
        {/* 顶栏：返回 / 下拉菜单 / 链接调取（2026-10-10）/ 全屏 */}
        {!getDesktopShell()?.hideEditorNav && (
          <>
            <button className="editor-nav-button" onClick={() => requestEditorReturn(() => navigateLibrary('official'))} data-testid="editor-back-btn">
              <ArrowLeft size={14} aria-hidden="true" />返回
            </button>
            <EditorAppNavigation
              onNavigate={destination => {
                if (destination === 'home') navigateLibrary('official');
                else if (destination === 'modqueue') openModQueue(null, 'events');
                else setView(destination);
              }}
            />
          </>
        )}
        <EditorMenuBar
          controlRef={menuBarRef}
          onOpenChange={setOpenMenu}
          menuHotkeyOf={id => id === 'difficulty' ? formatBindings(shortcutManager.getBindings('open-difficulty')) : undefined}
          menus={visibleMenusForState(
            EDITOR_MENUS.filter((m) => (!m.devOnly || import.meta.env.DEV) && !(getDesktopShell()?.hideEditorHelpMenu && m.id === 'help')),
            { objectEditing: editMode === 'objects' },
          ).map(menu => !isLiveViewerMap || menu.id !== 'file' ? menu : {
            ...menu, items: menu.items.map(item => {
              if (item.id === 'file.save') return { ...item, label: '保存直播副本到本地', desc: '保存为独立副本' };
              if (item.id === 'file.save-cloud') return { ...item, label: '保存直播副本到我的云端' };
              return item;
            }),
          })}
          demoOpen={tutorialDemo?.id === 'feature-menu' ? 'feature' : null}
          onItem={(id) => menuHandlers[id]?.()}
          renderDynamic={renderMenuDynamic}
          renderHeader={(id) =>
            id === 'file' ? (
              <div className="mb-1 border-b border-[#28243c] px-3 pb-2 pt-1.5 text-[12px] text-zinc-400" data-testid="file-current-info">
                <div className="truncate text-zinc-200">
                  {hasContent
                    ? `${beatmap.data.metadata.artist} - ${beatmap.data.metadata.title} [${beatmap.data.metadata.version}]`
                    : '还没有导入谱面'}
                </div>
                <div className="truncate text-[11px] text-zinc-500">
                  {!hasContent ? '导入 .osz 开始编辑' : saveIndicator.text}
                  {difficultySet && difficultySet.entries.length > 1 ? ` ｜ 谱面集 ${difficultySet.entries.length} 个难度` : ''}
                  {trackName ? ` ｜ 音频：${trackName}` : ''}
                </div>
              </div>
            ) : id === 'difficulty' && hasContent ? (
              <div className="mb-1 border-b border-[#28243c] px-3 pb-2 pt-1.5 text-[12px]" data-testid="difficulty-menu-header">
                <div className="truncate text-zinc-200">
                  {beatmap.data.metadata.artist} - {beatmap.data.metadata.title}
                </div>
                <div className="truncate text-[11px] text-zinc-500">
                  {isLiveViewerMap
                    ? liveSnapshot.phase === 'closed'
                      ? '直播已结束，可切换查看已缓存的其他难度（只读）'
                      : '切换查看本谱面集的其他难度（仅本端浏览，不影响主播）'
                    : '切换难度：保留播放位置，当前难度的改动会先保存'}
                </div>
              </div>
            ) : null
          }
          hotkeyOf={(id) => {
            if (id === 'file.save') return formatBindings(shortcutManager.getBindings('save'));
            if (id === 'file.save-cloud') return formatBindings(shortcutManager.getBindings('save-cloud'));
            if (id === 'help.shortcuts') return formatBindings(shortcutManager.getBindings('open-shortcuts'));
            if (id === 'feature.grid-spacing') return formatBindings(shortcutManager.getBindings('cycle-grid-spacing'));
            if (id === 'feature.position-grid') return formatBindings(shortcutManager.getBindings('toggle-position-grid'));
            if (id === 'feature.distance-snap') return formatBindings(shortcutManager.getBindings('toggle-distance-snap'));
            if (id === 'feature.bookmark-toggle') return formatBindings(shortcutManager.getBindings('bookmark-add'));
            const editAction = EDIT_MENU_HOTKEY[id as EditMenuItemId];
            return editAction ? formatBindings(shortcutManager.getBindings(editAction)) : undefined;
          }}
          suffixOf={(id) => {
            if (id === 'feature.grid-spacing') return `：${positionGrid.spacing} osu!px`;
            if (id === 'feature.distance-snap') return `：${formatDistanceSpacing(distanceSpacing)}`;
            return id === 'file.save' && dirty ? ' ●' : undefined;
          }}
          testIdOf={actionTestId}
          disabledReasonOf={(id) => (linkImportBusy || receivedBusy) && (id.startsWith('file.') || id.startsWith('dev.') || id === 'difficulty.list') ? '正在加载谱面，请稍等' : menuItemDisabledReason(id, menuState)}
          checkedOf={(id) => {
            const panel = viewMenuPanel(id);
            if (panel) return panelPlace(layout, panel) !== 'closed';
            if (id === 'view.timeline-waveform') return layout.timeline.waveform;
            if (id === 'view.timeline-volume') return layout.timeline.volumeLane;
            if (id === 'view.timeline-instant-seek') return featurePrefs.instantTimelineSeek;
            if (id === 'view.footer-autohide') return layout.footerAutoHide;
            if (id === 'feature.quick-hitsound') return effectiveQuickHitsound;
            if (id === 'feature.position-grid') return positionGrid.enabled;
            if (id === 'feature.distance-snap') return isEffectiveDistanceSnapEnabled();
            if (id === 'feature.live-broadcast') return Boolean(liveSnapshot.self?.isHost) && liveSnapshot.phase !== 'idle' && liveSnapshot.phase !== 'closed';
            return false;
          }}
        />
        {desktopMergeHeader && (
          <div className="editor-header-mode-slot" inert={linkImportBusy || receivedBusy}>
            {editorModeBar}
          </div>
        )}
        <div className="contents" inert={receivedBusy}>
          <BeatmapLinkInput
            ready={cacheReady && !receivedBusy}
            onImport={doImportOsz}
            onImportBusyChange={onLinkImportBusyChange}
            onSeekToTime={seekToTime}
            onIntentStart={(intent) => {
              if (!intent.source) return;
              const loaded = getLoadedQueueBeatmap();
              setQueueMountRequest({ source: intent.source, serial: intent.id, beatmap: loaded });
              if (readEditorQueuePrefs().autoOpenQueuePanel && panelPlace(layout, 'queue') === 'closed') {
                revealPanel('queue');
                dispatchLayout({ type: 'open', id: 'queue' });
              }
            }}
          />
        </div>
        <LiveTopBarControl
          session={liveSession}
          snapshot={liveSnapshot}
          penHotkey={formatBindings(shortcutManager.getBindings('live-pen'))}
          chatHotkey={formatBindings(shortcutManager.getBindings('live-chat'))}
          chatVisible={liveChatVisible}
          onToggleChatVisible={() => setLiveChatVisible((v) => !v)}
          onReturnToHostDifficulty={() => returnToHostLiveDifficulty(true)}
          onRejoinRoom={requestLiveJoin}
          onAfterStop={finalizeLiveExit}
        />
      </header>

      {/* 隐藏文件输入（文件/开发菜单项触发） */}
      <input
        ref={osuImportRef}
        type="file"
        accept=".osu"
        className="hidden"
        data-testid="import-osu-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void doImportOsu(f);
          e.target.value = '';
        }}
      />
      <input
        ref={oszImportRef}
        type="file"
        accept=".osz"
        className="hidden"
        data-testid="import-osz-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void doImportOsz(f);
          e.target.value = '';
        }}
      />
      <input
        ref={hsbImportRef}
        type="file"
        accept=".hsb"
        className="hidden"
        data-testid="import-hsb-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void doImportHsb(f);
          e.target.value = '';
        }}
      />
      {import.meta.env.DEV && <input
        ref={fileInputRef}
        type="file"
        accept="audio/*"
        className="hidden"
        data-testid="local-audio-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void loadLocalFile?.(f);
          e.target.value = '';
        }}
      />}

      {/* ============ 编辑区（唯一视图；工程 / 帮助走顶部下拉菜单） ============ */}
      <div className="flex min-h-0 flex-1 flex-col" data-testid="editor-main" inert={linkImportBusy || receivedBusy}>
      {!desktopMergeHeader && editorModeBar}
      <div className="contents" id="editor-workspace" role="tabpanel" aria-labelledby={`edit-mode-${editMode}`}>
      {/* 详细时间轴（2026-10-06：物件+网格+红绿线+波形，整体在顶栏之下；五轨已删除；
          缩放/框选/拖物件/scrub 交互全保留；右端缩放 ± + 细分下拉） */}
      <TimelineRow
        height={tlHeight}
        onCommit={(r) =>
          dispatchLayout(r.waveform ? { type: 'timeline', waveform: true, height: r.height } : { type: 'timeline', waveform: false })
        }
        onLiveWaveform={(v) => {
          waveformVisibleRef.current = v;
        }}
        onReset={() => dispatchLayout({ type: 'timeline', waveform: true, height: TIMELINE_HEIGHTS.full })}
      >
        {(compact) => (
          <>
            <div className="relative min-w-0 flex-1" role="region" aria-label="谱面时间轴">
              <div ref={timelineHostRef} className="absolute inset-0" data-testid="timeline-host" data-tour="editor-timeline" />
              <div role="status" className="sr-only">{keyboardObjectStatus}</div>
              <div className="sr-only focus-within:not-sr-only focus-within:absolute z-10 rounded bg-slate-950 p-2 text-white">
                <button type="button" className="mr-3" onClick={() => moveToObject(-1)}>上一个物件</button>
                <button type="button" onClick={() => moveToObject(1)}>下一个物件</button>
              </div>
            </div>
            {/* 时间轴矮（关波形 / 拖矮）时缩放三键改横排：− 1.00× ＋，下面细分下拉 */}
            <div
              className={`flex shrink-0 flex-col border-l border-[#28243c] bg-[#101018] ${compact ? 'w-[88px]' : 'w-[58px]'}`}
              data-testid="timeline-controls"
              data-compact={compact ? '' : undefined}
            >
              <div className={`flex min-h-0 flex-1 ${compact ? 'flex-row-reverse' : 'flex-col'}`}>
                <button
                  className="flex flex-1 cursor-pointer items-center justify-center text-lg text-zinc-300 transition-colors hover:bg-[#1b192e] hover:text-[#ff66ab]"
                  onClick={() => applyZoom(1.5)}
                  title="放大时间轴"
                  data-testid="timeline-zoom-in"
                >
                  ＋
                </button>
                <button
                  className={`flex flex-1 cursor-pointer items-center justify-center border-[#28243c] font-mono text-[10px] text-zinc-400 transition-colors hover:bg-[#1b192e] hover:text-[#ff66ab] ${
                    compact ? 'border-x' : 'border-y'
                  }`}
                  onClick={resetZoom}
                  title="重置缩放（1.00×）"
                  data-testid="timeline-zoom-reset"
                >
                  {zoom.toFixed(2)}×
                </button>
                <button
                  className="flex flex-1 cursor-pointer items-center justify-center text-lg text-zinc-300 transition-colors hover:bg-[#1b192e] hover:text-[#ff66ab]"
                  onClick={() => applyZoom(1 / 1.5)}
                  title="缩小时间轴"
                  data-testid="timeline-zoom-out"
                >
                  −
                </button>
              </div>
              <AppSelect
                className={`mx-0.5 mb-1 shrink-0 cursor-pointer rounded bg-[#1b192e] text-center text-[11px] text-zinc-300 outline-hidden hover:bg-[#28243c] ${
                  compact ? 'h-7' : 'h-8'
                }`}
                value={divisor}
                data-testid="divisor-select"
                title="拍细分（滚轮步长 = 一拍/细分）"
                aria-label="拍细分"
                onChange={(e) => {
                  const v = Number(e.target.value);
                  beatmap.setEditorField('beatDivisor', v);
                  setDivisor(v);
                }}
              >
                {divisorOptionsFor(divisor).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </AppSelect>
            </div>
          </>
        )}
      </TimelineRow>

      <TimelineVolumeLane
        cancelSeq={volumeCancelSeq}
        visible={layout.timeline.volumeLane}
        compact={tlHeight < TIMELINE_COMPACT_BELOW}
        onClose={() => dispatchLayout({ type: 'timeline', volumeLane: false })}
        getVisibleRange={() => ({ start: viewport.visibleStart, end: viewport.visibleEnd })}
        getCenterTime={() => viewport.centerTime}
        getTimelineRect={() => {
          const r = timelineHostRef.current?.getBoundingClientRect();
          return r && r.width > 1 ? { left: r.left, width: r.width } : null;
        }}
        getCurrentTime={() => clock.currentTime}
        subscribeViewport={(fn) => viewport.subscribe(fn)}
        subscribeClock={(fn) => clock.subscribe(fn)}
        subscribeData={(fn) => {
          const u1 = beatmap.subscribe(() => fn());
          const u2 = selection.subscribe(() => fn());
          const u3 = derived.subscribe(fn);
          return () => {
            u1();
            u2();
            u3();
          };
        }}
        getObjects={volumeLane.getObjects}
        getInheritedVolume={(time) =>
          beatmap.controlPoints.samplePointAt(time + CONTROL_POINT_LENIENCY, {
            sampleSet: beatmap.data.general.sampleSet,
            sampleVolume: beatmap.data.general.sampleVolume,
          }).volume
        }
        onDragBegin={beginObjectVolumeDrag}
        onSetVolumes={applyObjectVolumes}
        onDragEnd={endObjectVolumeDrag}
        onDragCancel={endObjectVolumeDrag}
        onWheelSeek={(e) => wheelSeekRef.current(e)}
        viewRev={zoom * 1000 + divisor}
      />

      <DockWorkspace
        layout={shownLayout}
        dispatch={dispatchLayout}
        focusPanel={compactPanelRequest}
        startPanelDragRef={startPanelDragRef}
        bodyAttrs={{
          sounds: { 'data-sound-library': '', 'data-tour': 'editor-library' },
          hitsound: { 'data-tour': 'editor-hitsounds' },
          samples: { 'data-tour': 'editor-samplefiles' },
        }}
        panels={{
          sounds: (
            <SoundLibraryPanel
              selectionCount={selectionCount}
              boundCounts={boundCounts}
              rebindTarget={panelModes.rebindTarget}
              onCancelRebind={() => setPanelModes((m) => exitRebindMode(m))}
              focusRequest={panelFocus}
              onAudition={doAuditionEntry}
              onBind={doBindEntry}
              onAdd={(entry) => openAddSample(entryKey(entry), entry.name)}
            />
          ),
          hitsound: (
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              <HitsoundPanel
                targets={targetsNow}
                defaults={placementDefaults}
                missingCount={resolver.missing.length}
                missingRefs={missingRefs}
                onLocateMissing={doLocateMissing}
                onToggleAddition={doToggleAddition}
                onSetBank={doSetBank}
                focusedPart={partFocus}
                spinnerSpin={
                  spinnerSpin
                    ? { bank: spinnerSpin.bank, volume: spinnerSpin.volume, spinsRequired: spinnerSpin.spinsRequired ?? 0 }
                    : null
                }
                onAuditionSpinnerSpin={doAuditionSpinnerSpin}
                hotkeys={hsHotkeys}
                skinSounds={{
                  enabled: skinPrefs.useSkinSounds,
                  available: (!!skinPrefs.selectedId || !!skinPrefs.activeLocalSkin) && (getCustomSkinRuntime()?.decoded.size ?? 0) > 0,
                  busy: skinPrefs.loading || skinPrefs.busy,
                  onChange: (enabled) => { void skinPrefs.setUseSkinSounds(enabled); },
                }}
                quickHitsound={
                  effectiveQuickHitsound
                    ? {
                        summary: quickHitsoundPresetSummary(
                          placementDefaults ?? { hitSound: defaultHitSound(), hitSample: defaultHitSample() },
                        ),
                      }
                    : null
                }
              />
            </div>
          ),
          samples: (
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              <BeatmapSamplesPanel
                view={sampleGroupsView}
                sampleGroupNames={beatmap.data.sampleGroupNames}
                pinnedSampleIndices={beatmap.data.pinnedSampleIndices}
                onRenameGroup={(idx) => void renameSampleGroup(idx)}
                onTogglePinGroup={togglePinSampleIndex}
                onAddPinnedGroup={() => void addPinnedSampleIndex()}
                onPreviewCell={doPreviewSampleCell}
                onPreviewFile={doPreviewSampleFile}
                onRemoveFile={doRemoveSampleFile}
                onUnmountCell={doUnmountSampleCell}
                onPreviewStashedSample={doPreviewStashedSample}
                onDismissStashedSample={doDismissStashedSample}
                onTransferFile={doTransferSampleFile}
                onTransferSample={doTransferSample}
                onPreviewCompositeLayer={doPreviewCompositeLayer}
                onRemoveCompositeLayer={doRemoveCompositeLayer}
              />
            </div>
          ),
          timing: (
            <TimingPointsPanel
              visible={panelPlace(shownLayout, 'timing') !== 'closed'}
              rows={timingRows}
              hitObjects={timingHitObjects}
              usedIndices={usedSampleIndices(beatmap.data.sampleFiles)}
              previewTime={beatmap.data.general.previewTime}
              getCurrentTimeMs={() => clock.currentTime}
              onSeekToTime={seekToTime}
              onAddTiming={doAddTimingFromPanel}
              onRemoveTimings={doRemoveTimingsFromPanel}
              onUpdateTimings={doUpdateTimingsFromPanel}
              onDragBegin={beginTimingVolumeDrag}
              onDragEnd={endTimingVolumeDrag}
              onSetPreviewTime={doSetPreviewTime}
              getAudioBuffer={() => player.audioBuffer}
              audioGeneration={audioGeneration}
              audioOffsetMs={player.clock.audioOffsetMs}
              readOnly={liveReadOnly}
              getActiveSvAt={(t) => beatmap.controlPoints.svAt(t)}
            />
          ),
          queue: (
            <AccountQueuePanel
              visible={panelPlace(shownLayout, 'queue') !== 'closed'}
              accountId={cloudUserId}
              mountRequest={queueMountRequest}
              getLoadedBeatmap={getLoadedQueueBeatmap}
              onLoadLink={handleQueueLoadLink}
              onLoadOsz={handleQueueLoadOsz}
              onSeekToTime={seekToTime}
              getCurrentTimeMs={() => player.clock.currentTime}
              getCurrentTimestampText={() => {
                const objects = selectedObjects();
                if (objects.length > 0) {
                  return serializeClipboardText(objects, beatmap.objects, (o) => beatmap.comboInfoOf(o));
                }
                return null;
              }}
              reviewPanelOpen={panelPlace(shownLayout, 'review') !== 'closed'}
              reviewPanelHost={reviewPanelHost}
              currentBeatmap={currentBeatmapInfo}
              onOpenReviewPanel={(clientX, clientY) => {
                revealPanel('review');
                if (clientX !== undefined && clientY !== undefined && startPanelDragRef.current) {
                  startPanelDragRef.current('review', clientX, clientY);
                } else {
                  dispatchLayout({ type: 'open', id: 'review' });
                }
              }}
            />
          ),
          review: <div ref={setReviewPanelHost} className="flex h-full min-h-0 flex-col" />,
        }}
      >
        {/* 工具大按钮竖排（整改 §5：Playfield 左缘，≥56×56 图标+文字，当前工具高亮；快捷键 1–4 不变；
            撤销/重做独立大按钮同排——顶栏白名单之外的编辑动作） */}
        <EditorToaster />
        <div className="osu-scroll flex w-[76px] shrink-0 flex-col items-center gap-2 overflow-y-auto border-r border-[#28243c] bg-[#101018] py-2" data-testid="tool-rail" data-tour="editor-tools" data-wheel-scroll={adaptDevice ? '' : undefined}>
          {TOOL_RAIL_ITEMS.filter((item) => editMode === 'objects' || item.tool === 'select').map((item) => {
            const Icon = TOOL_ICONS[item.tool];
            const active = tool === item.tool;
            return (
              <button
                key={item.tool}
                className={`flex h-14 w-14 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border text-[11px] font-medium transition-colors ${
                  active
                    ? 'border-[#ff66ab] bg-[#ff66ab] text-black'
                    : 'border-[#28243c] bg-[#1b192e] text-zinc-300 hover:bg-[#28243c]'
                }`}
                title={`${item.label}（快捷键 ${formatBindings(shortcutManager.getBindings(`tool-${item.tool}`))}）`}
                aria-pressed={active}
                data-testid={`tool-${item.tool}`}
                onClick={() => setTool(item.tool)}
              >
                <Icon size={20} />
                {item.label}
              </button>
            );
          })}
          {editMode === 'objects' && (
            <button
              className={`flex h-14 w-14 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                comboActive ? 'border-[#ff66ab] bg-[#ff66ab] text-black'
                  : comboMixed ? 'border-dashed border-[#ff66ab] bg-[#1b192e] text-[#ff66ab]'
                    : 'border-[#28243c] bg-[#1b192e] text-zinc-300 hover:bg-[#28243c]'
              }`}
              title={`New Combo：选中时切换新连击；未选中时用于下一个圆圈／滑条（${formatBindings(shortcutManager.getBindings('new-combo'))}）`}
              aria-label="New Combo"
              aria-pressed={comboMixed ? 'mixed' : comboActive}
              data-testid="new-combo-btn"
              disabled={targetsNow.length > 0 && comboState.count === 0 && !placementIsPlacing}
              onClick={doToggleNewCombo}
            >
              <ListRestart size={20} />
              New Combo
            </button>
          )}
          {editMode === 'objects' && (
            <button
              type="button"
              className={`flex h-14 w-14 shrink-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border text-[11px] font-medium transition-colors ${
                positionGrid.enabled
                  ? 'border-[#ff66ab] bg-[#ff66ab] text-black'
                  : 'border-[#28243c] bg-[#1b192e] text-zinc-300 hover:bg-[#28243c]'
              }`}
              aria-label="位置网格"
              title={`开关网格（${formatBindings(shortcutManager.getBindings('toggle-position-grid'))}）`}
              aria-pressed={positionGrid.enabled}
              data-testid="position-grid-toggle"
              onKeyDown={(event) => {
                if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
              }}
              onClick={togglePositionGrid}
            >
              <Grid3X3 size={20} />
              网格
            </button>
          )}
          {editMode === 'objects' && (() => {
            const effectiveDs =
              altDsMode === 'adjusting-ds' ? true : altDsMode === 'invert' ? !distanceSnapEnabled : distanceSnapEnabled;
            const tempMode = altDsMode === 'invert' || altDsMode === 'adjusting-ds';
            return (
              <button
                ref={(el) => { dsButtonRef.current = el; setDsButtonEl(el); }}
                type="button"
                className="flex h-14 w-14 shrink-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border text-[10px] font-medium leading-tight transition-colors"
                aria-label="固定间距"
                title={`固定间距 DS：${formatDistanceSpacing(distanceSpacing)}（点击开关，快捷键 ${formatBindings(shortcutManager.getBindings('toggle-distance-snap'))}；右键调倍率，按住 Alt 临时切换）`}
                aria-pressed={effectiveDs}
                data-temp={tempMode ? 'true' : undefined}
                data-testid="distance-snap-toggle"
                data-wheel-scroll=""
                onKeyDown={(event) => {
                  if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
                }}
                onClick={toggleDistanceSnap}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setDsPopoverOpen((open) => !open);
                }}
              >
                <Ruler size={18} />
                <span>间距</span>
                <span className="font-mono text-[9px] leading-none opacity-90" data-testid="distance-snap-value">
                  {formatDistanceSpacing(distanceSpacing)}
                </span>
              </button>
            );
          })()}
          <div className="my-0.5 h-px w-10 bg-[#28243c]" />
          {TOOL_RAIL_ACTIONS.map((a) => {
            const Icon = RAIL_ACTION_ICONS[a.id];
            const disabled = a.id === 'undo' ? !canUndo : !canRedo;
            return (
              <button
                key={a.id}
                className="flex h-14 w-14 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border border-[#28243c] bg-[#1b192e] text-[11px] font-medium text-zinc-300 transition-colors hover:bg-[#28243c] disabled:cursor-not-allowed disabled:opacity-40"
                title={disabled && editMode === 'sound' && (a.id === 'undo' ? history.undoLabel : history.redoLabel)
                  ? `${a.label}：${historyLabels[a.id]}。此步骤会改变物件，请切换到物件编辑模式`
                  : `${a.label}${historyLabels[a.id] ? `：${historyLabels[a.id]}` : ''}（${formatBindings(shortcutManager.getBindings(a.id))}）`}
                aria-label={`${a.label}${historyLabels[a.id] ? `：${historyLabels[a.id]}` : ''}`}
                data-testid={a.id === 'undo' ? 'undo-btn' : 'redo-btn'}
                disabled={disabled}
                onClick={() => {
                  endVolumeDragsRef.current();
                  if (placement.cancel()) return;
                  if (a.id === 'undo') showHistoryConflicts(history.undo()); else showHistoryConflicts(history.redo(), true);
                }}
              >
                <Icon size={20} />
                {a.label}
                {historyLabels[a.id] && <span className="editor-history-label">{historyLabels[a.id]}</span>}
              </button>
            );
          })}
          {editMode === 'sound' && (
            <button
              type="button"
              disabled={!hasContent}
              className={`flex h-14 w-14 shrink-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                midiVisible
                  ? 'border-[#ff66ab]/60 bg-[#ff66ab]/20 text-[#ff99c7] shadow-[0_0_12px_rgba(255,102,171,0.25)]'
                  : 'border-[#28243c] bg-[#1b192e] text-zinc-300 hover:bg-[#28243c]'
              }`}
              aria-label="MIDI 钢琴卷帘"
              aria-pressed={midiVisible}
              data-testid="midi-roll-toggle"
              title={hasContent ? '在中央区域展开 MIDI 钢琴卷帘' : '请先导入谱面后再使用 MIDI 钢琴卷帘'}
              onKeyDown={(event) => {
                if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
              }}
              onClick={() => setMidiOpen((v) => !v)}
            >
              <Music2 size={20} />
              MIDI
            </button>
          )}
          <div className="my-0.5 h-px w-10 bg-[#28243c]" />
          {/* 渲染模式切换（2026-10-05 双模式规格）：编辑 = 物件常显 + 编辑装饰（默认）；
              游玩 = preempt 淡入/approach/ball 游玩动画。状态会话内保留。 */}
          {(() => {
            const ModeIcon = MODE_TOGGLE_ICONS[renderMode];
            const label = TOOL_RAIL_MODE_TOGGLE.labels[renderMode];
            const next = renderMode === 'editor' ? 'gameplay' : 'editor';
            return (
              <button
                className="flex h-14 w-14 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border border-[#28243c] bg-[#1b192e] text-[11px] font-medium text-zinc-300 transition-colors hover:bg-[#28243c]"
                title={`渲染模式：${label}（点击切换为${TOOL_RAIL_MODE_TOGGLE.labels[next]}）`}
                data-testid="render-mode-toggle"
                onClick={() => setRenderMode(next)}
              >
                <ModeIcon size={20} />
                {label}
              </button>
            );
          })()}
        </div>
        {/* 中央框（整改 v2 §4：显示谱面背景图 object-cover 不拉伸 + 轻 dim 保物件可读；
            无背景工程保持深色；页面级毛玻璃层在最底，两者不冲突） */}
        <div className={adaptDevice ? 'flex min-h-0 min-w-0 flex-1 flex-col' : 'contents'} style={adaptDevice ? { paddingTop: 'var(--editor-toast-reserve, 0px)' } : undefined}>
        <div className={`relative ${adaptDevice ? 'min-h-0 ' : ''}min-w-0 flex-1 overflow-hidden bg-[#0b0b11]`} data-testid="playfield-wrap" data-playfield-edit-mode={editMode} data-midi-open={midiVisible ? 'true' : undefined}>
          {bgUrl && (
            <>
              <img
                src={bgUrl}
                alt=""
                className="pointer-events-none absolute inset-0 h-full w-full object-cover"
                data-testid="playfield-bg"
                onLoad={(e) => setBgLoadedUrl(e.currentTarget.getAttribute('src'))}
                onError={(e) => setBgLoadedUrl(e.currentTarget.getAttribute('src'))}
              />
              <div className="pointer-events-none absolute inset-0 bg-black/60" data-testid="playfield-bg-dim" />
            </>
          )}
          <div ref={(el) => { playfieldHostRef.current = el; setPlayfieldHostEl(el); }} className="absolute inset-0" role="region" aria-label="谱面编辑区，可通过时间轴选择物件" data-tour="editor-playfield" />
          <OffscreenWarningPopup items={offscreenObjects} activeIndex={offscreenActiveIndex} onJumpNext={jumpToNextOffscreen} />
          {dsBadgeVisible && editMode === 'objects' && (
            <div
              className="pointer-events-none absolute left-1/2 top-3 z-25 -translate-x-1/2 rounded-full border border-[#ff66ab]/55 bg-[#14141e]/92 px-3 py-1 font-mono text-[12px] font-semibold text-[#ff99c7] shadow-lg"
              data-testid="distance-snap-badge"
            >
              DS {formatDistanceSpacing(distanceSpacing)}
            </div>
          )}
          {armedSampleIndex !== null && (
            <div className={`pointer-events-auto absolute left-1/2 z-25 -translate-x-1/2 ${dsBadgeVisible && editMode === 'objects' ? 'top-12' : 'top-3'}`}>
              <ArmedSampleIndexBadge
                index={armedSampleIndex}
                names={beatmap.data.sampleGroupNames}
                onClear={() => setArmedSampleIndexSync(null)}
              />
            </div>
          )}
          <LiveChatOverlay
            session={liveSession}
            snapshot={liveSnapshot}
            visible={liveChatVisible}
            focusRequest={liveChatFocusReq}
            onSeekTimestamp={seekToTime}
          />
          <MidiPianoRoll
            open={midiVisible}
            active={editorActive}
            track={midiTrack}
            onTrackChange={setMidiTrack}
            onClose={() => setMidiOpen(false)}
            samplerStatus={midiSamplerStatus}
            onAudition={(pitch, velocity, preview) => midiSampler.audition(pitch, velocity, activeMidiChannel?.id, preview)}
            onStopAll={() => midiSampler.stopAll(40)}
            getVisibleRange={() => ({ start: viewport.visibleStart, end: viewport.visibleEnd })}
            getTimelineRect={() => {
              const r = timelineHostRef.current?.getBoundingClientRect();
              return r && r.width > 1 ? { left: r.left, width: r.width } : null;
            }}
            onWheelSeek={(e) => wheelSeekRef.current(e)}
            getCurrentTime={() => clock.currentTime}
            isPlaying={() => clock.isPlaying}
            subscribeClock={(fn) => clock.subscribe(fn)}
            viewRev={zoom * 1000 + divisor}
            getGridTicks={(t0, t1) => generateGridTicks(t0, t1, beatmap.controlPoints.rows.filter((r) => r.uninherited), divisor)}
            getObjectSnapTimes={(t0, t1) => collectObjectSnapTimes(derived.objects, t0, t1)}
            snapTime={(t) => snapTimeToGridLine(t, beatmap.controlPoints.rows.filter((r) => r.uninherited), divisor)}
            getDefaultNoteLength={(t) => {
              const tp = beatmap.controlPoints.timingPointAt(t);
              return Math.max(40, Math.round(tp.beatLength / Math.max(1, divisor)));
            }}
            timbreStates={midiTimbreStates}
            onDownloadTimbre={(id) => void handleDownloadMidiTimbre(id)}
            onDeleteTimbre={(id) => void handleDeleteMidiTimbre(id)}
            onImportCustomTimbre={handleImportCustomMidiTimbre}
            importingCustomTimbre={importingCustomMidiTimbre || midiMeta.loading}
          />
          {liveSnapshot.audioUnlockNeeded && (
            <button
              type="button"
              className="absolute left-1/2 top-3 z-25 flex -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full border border-[#ff66ab]/60 bg-[#14141e]/95 px-3.5 py-1.5 text-[12px] font-medium text-[#ffd6e9] shadow-lg hover:bg-[#201d30]"
              onClick={() => liveSession.clearAudioUnlockNeeded()}
              data-testid="live-audio-unlock-btn"
            >
              <Volume2 size={14} className="text-[#ff66ab]" />
              点击开启直播同步音频
            </button>
          )}
          {!hasContent && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center" data-testid="editor-empty-hint">
              <div className="pointer-events-auto flex flex-col items-center gap-3 rounded-2xl border border-[#2b2842] bg-[#11101d] px-8 py-6 text-center">
                <div className="editor-empty-symbol"><AudioLines size={29} aria-hidden="true" /></div>
                <div className="editor-empty-title">从一张谱面开始</div>
                <div className="editor-empty-description">导入 .osz，一起载入谱面、音频与音效。也可以在顶部粘贴谱面链接。</div>
                <button
                  className="h-9 cursor-pointer rounded-md bg-[#ff66ab] px-5 text-[13px] font-semibold text-black transition-colors hover:bg-[#ff7fbb]"
                  onClick={() => oszImportRef.current?.click()}
                  data-testid="empty-import-osz"
                >
                  导入 .osz
                </button>
              </div>
            </div>
          )}
        </div>
        </div>
      </DockWorkspace>
      {/* 底部单行（2026-10-06，stable 底栏布局）：时间 + 整曲全览轴（kiai/break/红绿线
          + 播放头，点击/拖动按比例 seek）+ 播放/暂停 + 停止 + 变速 + 循环（2026-10-08 设置页删除后迁入）；
          音量 = 编辑区 Alt+滚轮音量条 */}
      {/* 电脑保留原悬停浮出；触控设备可点开并占用空间，保证物件不被遮挡。 */}
      <FooterDock
        autoHide={layout.footerAutoHide}
        keepOpen={tutorialDemo?.id === 'footer-reveal'}
        time={timeStore}
        trackDuration={trackDuration}
        overviewLength={resolveOverviewLength(trackDuration, derived.maxEndTime, beatmap.data.editor.bookmarks)}
      >
        <EditorTransport
          time={<BottomTimeLabel time={timeStore} trackDuration={trackDuration} />}
          overview={(
            <>
              <LiveOverviewPins
                session={liveSession}
                snapshot={liveSnapshot}
                derived={derived}
                clock={clock}
                getTrackLength={() => player.durationMs}
                onSeekToTime={(t) => setTime(t)}
              />
              <div ref={overviewHostRef} style={{ height: OVERVIEW_HEIGHT }} data-testid="overview-host" data-tour="editor-overview" />
            </>
          )}
          playing={playing} onPlay={togglePlay} onStop={doStop}
          rates={RATE_OPTIONS} rate={rate}
          onRate={(value) => {
            liveSession.breakFollow();
            clock.setRate(value);
            setRateState(value);
            if (liveSession.isActive) liveSession.updateLocalPresence({ rate: value }, true);
          }}
          looping={looping} onLoop={toggleLoop}
        />
      </FooterDock>
      </div>
      </div>

      </div>

      {shortcutsP.value && (
        <ShortcutsPanel
          presence={shortcutsP.state}
          manager={shortcutManager}
          onSetBinding={applyShortcutBinding}
          onResetBinding={resetShortcutBinding}
          onResetAll={resetAllShortcuts}
          onClose={() => setShortcutsOpen(false)}
        />
      )}

      <div inert={linkImportBusy || receivedBusy}>
      <QuickTimingAdd
        store={quickAddStore}
        onAdd={doQuickAddTiming}
        onRemove={doQuickRemoveTiming}
        demo={tutorialDemo?.id === 'quick-timing' ? tutorialDemo.quick ?? null : null}
      />
      {tutorialDemo?.cursor && (tutorialDemo.id === 'drag-sample' || tutorialDemo.id === 'right-click' || tutorialDemo.id === 'right-box') && (
        <TutorialCursorDemo
          variant={tutorialDemo.id === 'drag-sample' ? 'drag' : tutorialDemo.id}
          from={tutorialDemo.cursor.from}
          to={tutorialDemo.cursor.to}
        />
      )}
      {timingPopoverRow && (
        <AnchoredTimingPointPopover
          key={timingPopover?.rowId ?? timingPopover?.key}
          anchorStore={timingAnchorStore}
          row={timingPopoverRow}
          svText={`${(Math.round(beatmap.controlPoints.svAt(timingPopoverRow.time) * 100) / 100).toFixed(2)}×`}
          usedIndices={usedSampleIndices(beatmap.data.sampleFiles)}
          onChange={(patch) => doChangeTimingPoint(patch, timingPopover?.key ?? activeTimingKeyRef.current)}
          onVolumeBegin={beginTimingVolumeDrag}
          onVolumeEnd={endTimingVolumeDrag}
          onClose={closeTimingPopover}
          mark={timingMarkStatus(timingMarks, beatmap.controlPoints.rows, timingMarkerKey(timingPopoverRow))}
          onMark={doMarkTiming}
          onClearMarks={() => setTimingMarks(NO_TIMING_MARKS)}
        />
      )}
      {dragOverEditor && (
        <div
          className="anim-overlay pointer-events-none absolute inset-0 z-40 flex items-center justify-center border-4 border-dashed border-[#ff66ab]/70 bg-[#ff66ab]/5"
          data-testid="drop-overlay"
        >
          <div className="rounded-lg bg-[#151322]/90 px-4 py-2 text-sm text-[#ff9cc8]">松开：加入谱面音效组</div>
        </div>
      )}
      {dragOverFile && (
        <div
          className="anim-overlay pointer-events-none absolute inset-0 z-40 flex items-center justify-center border-4 border-dashed border-[#ff66ab]/80 bg-[#0b0b11]/65 backdrop-blur-[2px]"
          data-testid="drop-file-overlay"
        >
          <div className="flex flex-col items-center gap-1.5 rounded-xl border border-[#ff66ab]/45 bg-[#151322]/95 px-6 py-4 text-center shadow-2xl">
            <div className="text-sm font-semibold text-[#ff9cc8]">松开以导入谱面、音乐或背景图片</div>
            <div className="text-xs text-[#c7b9d6]">支持 .hsb / .osz / .osu、.mp3 新建图谱、.jpg 设为 BG（≤2.5MB，160×120~2560×1440）、.wav / .ogg 音效与 .osk 皮肤</div>
          </div>
        </div>
      )}
      {addSampleShown && (
        <AddSampleDialog
          impact={addSampleDialog?.applyToSelection ? impact : null}
          presence={addSampleP.state}
          state={addSampleShown}
          selectionCount={targetsNow.length}
          usedIndices={usedSampleIndices(beatmap.data.sampleFiles)}
          fileName={previewSampleFileName(addSampleShown.bank, addSampleShown.name, addSampleShown.index, addSampleShown.entryKey)}
          replaces={(() => {
            const cur = beatmap.data.sampleFiles[sampleFileKey(addSampleShown.bank, addSampleShown.name, addSampleShown.index)];
            if (!cur) return null;
            if (cur.kind === 'embedded') return cur.filename;
            if (cur.kind === 'library') return cur.entryKey.slice(cur.entryKey.indexOf('|') + 1);
            if (cur.kind === 'default') return `${cur.bank}-${cur.name}`;
            return `组合音效（${cur.layers.length} 个）`;
          })()}
          onChange={onAddSampleChange}
          onAudition={() => {
            if (addSampleShown.localUrl) {
              auditioner.auditionUrl(addSampleShown.localUrl);
              return;
            }
            const url = entryKeyUrl(addSampleShown.entryKey);
            if (url) auditioner.auditionUrl(url);
          }}
          onConfirm={doConfirmAddSample}
          onCancel={() => replaceAddSampleDialog(null)}
        />
      )}
      {transformPopover && playfieldHostEl && (
        <TransformPopover
          host={playfieldHostEl}
          anchor={{ x: 256, y: 192 }}
          boundsStore={tfBoundsStore}
          portalTarget={rootEl ?? undefined}
          draft={tfDraft}
          onRotateChange={(v) => setTfDraft((d) => ({ ...d, rotate: clampNumber(v, -180, 180) }))}
          onScaleChange={(v) => setTfDraft((d) => ({ ...d, scale: clampNumber(v, 10, 400) }))}
          onRotateCommit={(v) => doConfirmTransform(v === undefined ? undefined : { rotate: clampNumber(v, -180, 180), scale: tfDraft.scale })}
          onScaleCommit={(v) => doConfirmTransform(v === undefined ? undefined : { rotate: tfDraft.rotate, scale: clampNumber(v, 10, 400) })}
          onClose={closeTransformPopover}
          onReset={resetTransformSession}
          getAvoidAnchors={transformAvoidAnchors}
          onInteractionChange={(active) => { tfInteractingRef.current = active; }}
        />
      )}
      {dsPopoverOpen && editMode === 'objects' && (
        <DistanceSnapPopover
          anchorEl={dsButtonEl}
          spacing={distanceSpacing}
          onChange={updateDistanceSpacing}
          onClose={() => setDsPopoverOpen(false)}
        />
      )}
      </div>
      {difficultyShown && (
        <div
          className="anim-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/60"
          {...{ [EDITOR_MODAL_ATTR]: editorModalAttr(difficultyP.state) }} data-state={difficultyP.state} onClick={() => difficultyShown.onCancel()}>
          <div
            data-state={difficultyP.state}
            className="anim-dialog flex max-h-[70vh] w-[520px] flex-col rounded border border-[#3c375b] bg-[#151322] p-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
            data-testid="difficulty-dialog"
            data-wheel-scroll
          >
            <div className="mb-1 text-sm font-medium text-zinc-100">先打开哪个难度？</div>
            <div className="mb-2 text-[11px] text-zinc-500">
              {difficultyShown.fileName}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto rounded bg-[#0d0b15] p-2">
              {openableDifficulties(difficultyShown.archive).map((d) => (
                <button
                  key={d.entryName}
                  className="mb-1 block w-full cursor-pointer rounded bg-[#1b192e] px-2 py-1.5 text-left text-xs text-zinc-200 hover:bg-[#28243c]"
                  data-testid="difficulty-option"
                  onClick={() => {
                    difficultyShown.onSelect(d.entryName);
                  }}
                >
                  {d.artist} - {d.title} [{d.version}]
                </button>
              ))}
            </div>
            <div className="mt-3 flex justify-end">
              <button className={pillBtn} onClick={() => difficultyShown.onCancel()}>
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {importShown && (
        <div
          className="anim-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/60"
          {...{ [EDITOR_MODAL_ATTR]: editorModalAttr(importP.state) }} data-state={importP.state} onClick={() => setImportReport(null)}>
          <div
            data-state={importP.state}
            className="anim-dialog flex max-h-[75vh] w-[620px] flex-col rounded border border-[#3c375b] bg-[#151322] p-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
            data-testid="import-report-dialog"
            data-wheel-scroll
          >
            <div className="mb-2 text-sm font-medium text-zinc-100">
              导入报告：{importShown.difficulty.artist} - {importShown.difficulty.title} [{importShown.difficulty.version}]
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto rounded bg-[#0d0b15] p-3 text-[11px] leading-5 text-zinc-400">
              <div data-testid="import-report-summary">
                难度：{importShown.difficulties.length - importShown.excludedDifficulties.length} 个
                {importShown.difficulties.length - importShown.excludedDifficulties.length > 1 ? '（顶部「难度」菜单切换）' : ''} ｜ 音频：
                {importShown.audio
                  ? `${importShown.audio.filename}（${(importShown.audio.size / 1024).toFixed(1)} KB${importShown.audio.fromFallback ? '，回退查找' : ''}）`
                  : '无（静音编辑）'}{' '}
                ｜ 背景：{importShown.background ? `${importShown.background.filename}（${(importShown.background.size / 1024).toFixed(1)} KB）` : '无'}
              </div>
              <div className="mt-2" data-testid="import-report-samples">
                谱面音效：{importShown.samplesEmbedded.length} 个文件（按序号使用的自定义音效 {importShown.beatmapSampleCount} 个），已全部登记进谱面音效组并随导出打包
              </div>
              {importShown.samplesEmbedded.map((s) => (
                <div key={s.filename} className="ml-2 text-zinc-500" data-testid="import-report-embedded">
                  ◆ {s.filename}（内嵌样本，{(s.size / 1024).toFixed(1)} KB）
                </div>
              ))}
              {importShown.extraFiles.length > 0 && (
                <div className="mt-2" data-testid="import-report-extra-files">
                  附带文件：{importShown.extraFiles.length} 个（谱面皮肤图 / storyboard 等），原样保留并随导出打包
                  {importShown.extraFiles.map((f) => (
                    <div key={f.filename} className="ml-2 text-zinc-500">
                      ◆ {f.filename}（{(f.size / 1024).toFixed(1)} KB）
                    </div>
                  ))}
                </div>
              )}
              {importShown.excludedDifficulties.length > 0 && (
                <div className="mt-2" data-testid="import-report-excluded-difficulties">
                  <div className="text-[#ffcc66]">没有纳入谱面集的难度：</div>
                  {importShown.excludedDifficulties.map((d, i) => (
                    <div key={i} className="ml-2 text-zinc-500">
                      [{d.version}] {d.reason}
                    </div>
                  ))}
                </div>
              )}
              {importShown.unsupported.length > 0 && (
                <div className="mt-2" data-testid="import-report-unsupported">
                  <div className="text-[#ffcc66]">不支持项（已保留原始数据/引用，不静默）：</div>
                  {importShown.unsupported.map((u, i) => (
                    <div key={i} className="ml-2 text-zinc-500">
                      {u}
                    </div>
                  ))}
                </div>
              )}
              {importShown.warnings.length > 0 && (
                <div className="mt-2" data-testid="import-report-warnings">
                  <div className="text-[#ffcc66]">解析警告（{importShown.warnings.length} 行未按常规解析，已原样保留）：</div>
                  {importShown.warnings.map((w, i) => (
                    <div key={i} className="ml-2 text-zinc-600">
                      行 {w.line}：{w.reason}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="mt-3 flex justify-end">
              <button className={pillBtn} onClick={() => setImportReport(null)} data-testid="import-report-close">
                知道了
              </button>
            </div>
          </div>
        </div>
      )}

      {exportShown && (
        <div
          className="anim-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/60"
          {...{ [EDITOR_MODAL_ATTR]: editorModalAttr(exportP.state) }} data-state={exportP.state} onClick={() => setExportReport(null)}>
          <div
            data-state={exportP.state}
            className="anim-dialog flex max-h-[70vh] w-[560px] flex-col rounded border border-[#3c375b] bg-[#151322] p-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
            data-testid="export-report-dialog"
            data-wheel-scroll
          >
            <div className="mb-2 text-sm font-medium text-zinc-100">导出报告：{exportShown.filename}</div>
            <div className="min-h-0 flex-1 overflow-y-auto rounded bg-[#0d0b15] p-3 text-[11px] leading-5 text-zinc-400">
              <div className="mb-1 text-zinc-300">包含文件（{exportShown.report.files.length}）：</div>
              {exportShown.report.files.map((f) => (
                <div key={f.name} className="ml-2" data-testid="export-report-file">
                  {f.name}（{(f.size / 1024).toFixed(1)} KB）
                </div>
              ))}
              {exportShown.report.skipped.length > 0 && (
                <>
                  <div className="mb-1 mt-2 text-[#ffcc66]">跳过（{exportShown.report.skipped.length}）：</div>
                  {exportShown.report.skipped.map((s, i) => (
                    <div key={i} className="ml-2 text-zinc-500" data-testid="export-report-skipped">
                      {s.name} — {s.reason}
                    </div>
                  ))}
                </>
              )}
            </div>
            <div className="mt-3 flex justify-end">
              <button className={pillBtn} onClick={() => setExportReport(null)} data-testid="export-report-close">
                知道了
              </button>
            </div>
          </div>
        </div>
      )}

      {warningsShown && (
        <div
          className="anim-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/60"
          {...{ [EDITOR_MODAL_ATTR]: editorModalAttr(warningsP.state) }} data-state={warningsP.state} onClick={() => setWarningsDialog(null)}>
          <div
            data-state={warningsP.state}
            className="anim-dialog flex max-h-[70vh] w-[560px] flex-col rounded border border-[#3c375b] bg-[#151322] p-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
            data-testid="import-warnings-dialog"
            data-wheel-scroll
          >
            <div className="mb-2 text-sm font-medium text-zinc-100">{warningsShown.title}</div>
            <div className="min-h-0 flex-1 overflow-y-auto rounded bg-[#0d0b15] p-2 font-mono text-[11px] leading-5 text-zinc-400">
              {warningsShown.warnings.map((w, i) => (
                <div key={i} className="border-b border-[#1d1a31] py-0.5">
                  <span className="text-[#ffcc66]">行 {w.line}</span> <span className="text-zinc-500">{w.reason}</span>
                  <div className="truncate text-zinc-500">{w.text}</div>
                </div>
              ))}
            </div>
            <div className="mt-3 flex justify-end">
              <button className={pillBtn} onClick={() => setWarningsDialog(null)}>
                知道了
              </button>
            </div>
          </div>
        </div>
      )}

      {skinP.value && <SkinDialog presence={skinP.state} onClose={() => setSkinOpen(false)} />}
      {helpP.value && <EditorHelpDialog presence={helpP.state} onClose={() => setHelpOpen(false)} onRestartTutorial={() => {
        setHelpOpen(false);
        resetTutorial(useStore.getState().user?.osu_id ?? 'guest', 'editor');
        window.dispatchEvent(new Event(TUTORIAL_RESTART_EVENT));
      }} />}
      {saveTargetShown && (
        <SaveTargetDialog
          presence={saveTargetP.state}
          mapName={saveTargetShown.mapName}
          sourceFolderPath={saveTargetShown.sourceFolderPath}
          onSelect={(target, dontRemindThisMap) => saveTargetShown.resolve({ target, dontRemindThisMap })}
          onCancel={() => saveTargetShown.resolve(null)}
        />
      )}
      {leaveShown && (
        <LeaveDialog
          action={leaveShown.action}
          presence={leaveP.state}
          name={hasContent ? `${beatmap.data.metadata.artist} - ${beatmap.data.metadata.title} [${beatmap.data.metadata.version}]` : '当前文件'}
          busy={cloudBusy ?? (localLeaveBusy ? '正在暂存本机…' : null)}
          onCancel={() => setLeavePrompt(null)}
          onDiscard={() => {
            if (retainingForLeaveRef.current) return;
            if (leaveShown.action === 'join-live') {
              retainingForLeaveRef.current = true;
              setLocalLeaveBusy(true);
              autosaveRef.current?.cancel();
              const revision = history.revision;
              void discardUnsaved().then(() => {
                if (revision !== history.revision) return;
                setLeavePrompt(null);
                leaveShown.proceed();
              }).finally(() => { retainingForLeaveRef.current = false; setLocalLeaveBusy(false); });
              return;
            }
            retainingForLeaveRef.current = true;
            setLocalLeaveBusy(true);
            const proceed = leaveShown.proceed;
            void canKeepLocal(cacheNowRef.current(), flushMidiTrackRef.current(), hasContent).then(ok => {
              if (ok) { setLeavePrompt(null); proceed(); }
              else toast.error('工程或 MIDI 轨道未能保存到本机，请检查存储后重试');
            }).finally(() => { retainingForLeaveRef.current = false; setLocalLeaveBusy(false); });
          }}
          onSave={() => {
            const proceed = leaveShown.proceed;
            if (leaveShown.action === 'join-live') {
              if (retainingForLeaveRef.current) return;
              retainingForLeaveRef.current = true;
              setLocalLeaveBusy(true);
              void saveNowRef.current().then(ok => {
                if (ok) { setLeavePrompt(null); proceed(); }
              }).finally(() => { retainingForLeaveRef.current = false; setLocalLeaveBusy(false); });
              return;
            }
            if (!history.dirty && midiDirtyRef.current) {
              void flushMidiTrackRef.current().then((ok) => {
                if (ok) { setLeavePrompt(null); proceed(); }
              });
              return;
            }
            void saveNowRef.current().then((ok) => {
              if (ok) { setLeavePrompt(null); proceed(); }
            });
          }}
        />
      )}
      <JoinLiveDialog
        open={joinLiveOpen}
        onClose={() => setJoinLiveOpen(false)}
        onJoin={requestLiveJoin}
      />
      <MapsetToolsDialog
        open={mapsetToolsOpen}
        onClose={() => setMapsetToolsOpen(false)}
        currentDifficultyVersion={beatmap.data.metadata.version || 'Current'}
        difficulties={
          difficultySet
            ? difficultySet.entries.map((entry) => ({
                id: entry.id,
                version: entry.version,
                mode: entry.mode,
                isCurrent: entry.id === difficultySet.currentId,
              }))
            : [{ id: 'current', version: beatmap.data.metadata.version || 'Current', mode: 0, isCurrent: true }]
        }
        issues={mapsetToolsOpen ? computeEditorMascotStateRef.current(true).issues : []}
        editMode={editMode}
        selectedCount={selection.size}
        liveReadOnly={liveReadOnlyRef.current}
        onJumpToIssue={(ms, objectId) => mascotControlsRef.current.seekToTime(ms, objectId)}
        onSwitchToObjectsMode={() => mascotControlsRef.current.switchToObjectsMode()}
        onPreviewProposal={(proposal) => mascotControlsRef.current.previewEditProposal(proposal)}
        onApplyProposal={(proposal) => mascotControlsRef.current.applyEditProposal(proposal)}
        onRollbackEdit={(token) => mascotControlsRef.current.rollbackEdit(token)}
      />
      <SendMapDialog key={cloudUserId ?? 'guest'} open={sendOpen} onClose={() => setSendOpen(false)} api={transferApi} cloudApi={cloudApi} saves={cloudSaves} error={cloudError}
        userId={cloudUserId} currentFileKey={currentProjectId} onRefresh={() => void refreshCloudSaves()} onLoadMore={loadMoreCloudSaves} />
      <SongSetupDialog
        open={songSetupDialog.open}
        mode={songSetupDialog.mode}
        beatmap={beatmap.data}
        currentTimeMs={player.clock.currentTime}
        imageChoices={songSetupImageChoices}
        imagePreviewUrls={songSetupDialog.open ? songSetupImagePreviews : undefined}
        onClose={() => setSongSetupDialog((prev) => ({ ...prev, open: false }))}
        onSubmit={handleSubmitSongSetup}
      />
      <BeatmapFilesWindow
        open={beatmapFilesOpen}
        readOnly={liveSnapshot.phase !== 'idle' && liveSnapshot.phase !== 'closed' && !liveSnapshot.self?.isHost}
        items={beatmapFileItems}
        onClose={() => setBeatmapFilesOpen(false)}
        onPauseEditorTrack={() => player.clock.pause()}
        onSwitchDifficulty={(id) => void doSwitchDifficulty(id)}
        onAddFiles={handleAddBeatmapFiles}
        onReplaceMainAudio={handleReplaceMainAudio}
        onSetBackground={handleSetBackground}
        onDeleteItem={handleDeleteBeatmapFile}
      />
      <SampleIndexRadialMenu
        open={editorActive && wheelState.open}
        centerX={wheelState.x}
        centerY={wheelState.y}
        slots={wheelSlots}
        hoveredSector={wheelState.hoveredSector}
        armedIndex={armedSampleIndex}
        onHoverSector={(sector) => setWheelStateSync((w) => (w.open ? { ...w, hoveredSector: sector } : w))}
        onSelectIndex={(idx) => {
          setArmedSampleIndexSync(idx);
          closeRadialWheel();
        }}
        onRenameIndex={(idx) => void renameSampleGroup(idx)}
        onTogglePinIndex={togglePinSampleIndex}
        onAddPinnedIndex={() => void addPinnedSampleIndex()}
        onClose={closeRadialWheel}
      />
      {receiveP.value && <LeaveDialog action="receive" presence={receiveP.state} name={hasContent ? `${beatmap.data.metadata.artist} - ${beatmap.data.metadata.title} [${beatmap.data.metadata.version}]` : '当前文件'}
        busy={receivedMap.saving ? cloudBusy ?? '正在保存…' : null} onCancel={receivedMap.cancel}
        onSave={() => void receivedMap.saveAndLoad()} onDiscard={() => void receivedMap.discardAndLoad()} />}
      {receiveLoadingP.value && <div className="anim-overlay fixed inset-0 z-60 flex items-center justify-center bg-black/60 p-4" {...{ [EDITOR_MODAL_ATTR]: editorModalAttr(receiveLoadingP.state) }} data-state={receiveLoadingP.state} data-wheel-scroll>
        <div role="dialog" aria-modal="true" aria-label="正在接收地图" className="anim-dialog w-[min(400px,100%)] rounded-xl border border-[#2f2c49] bg-[#151322] p-5 shadow-2xl" data-state={receiveLoadingP.state} data-testid="receive-loading">
          <h2 className="text-[15px] font-semibold text-zinc-100">正在接收地图…</h2>
          <div className="mt-5 flex justify-end"><button autoFocus disabled={receivedMap.committing} className={pillBtn} onKeyDown={(event) => { if (event.key === 'Tab') event.preventDefault(); }} onClick={receivedMap.cancel}>{receivedMap.committing ? '正在加载…' : '取消加载'}</button></div>
        </div>
      </div>}
    </div>
  );
}
