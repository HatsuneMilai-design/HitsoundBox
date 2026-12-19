// 协同直播核心会话管理器（前端编辑器唯一权威状态机）。
// - 兼容 React useSyncExternalStore（仅在房间/成员/权限/状态变化时通知 React）
// - 高频光标、画笔、时间标线、选区与拖拽预览留在 overlay 对象中供三块 Canvas 60fps 直读，零 React 重渲染。

import {
  difficultyDisplayName,
  prepareSwitchTarget,
  type DifficultySet,
  type StoredDifficulty,
} from '../beatmap/difficultySet';
import { getPublicSiteOrigin } from '@/lib/desktopBridge';
import type { EditorBeatmapData, HitObject } from '../beatmap/types';
import {
  LiveApiError,
  checkLiveBlobs,
  closeLiveRoom,
  createLiveRoom,
  liveBlobUrl,
  requestLiveTicket,
  sha256Blob,
  uploadLiveBlob,
  uploadLiveBlobBatch,
} from './liveApi';
import {
  LIVE_DOWNLOAD_CONCURRENCY,
  LIVE_UPLOAD_CONCURRENCY,
  P2P_ASSET_CHUNK_BYTES,
  P2P_IDLE_TIMEOUT_MS,
  P2P_MAX_CONCURRENT_STREAMS,
  buildLiveUploadUnits,
  decodeP2pAssetChunk,
  encodeP2pAssetChunk,
  hashCandidatesBounded,
  runWithTransientRetry,
  type LiveAssetCandidate,
  type LiveUploadGroup,
  type LiveUploadTask,
} from './liveAssetTransfer';
import {
  downloadAndUnpackMirrorBeatmap,
  extractMirrorSnapshotAssets,
  findMirrorBackgroundBlob,
  loadDifficultyFromMirrorArchive,
  mimeTypeForMediaName,
  probeMirrorBeatmapSet,
} from './liveMirror';
import type { OszArchive } from '../import/oszImport';
import {
  brushStrokeAlpha,
  type LiveBrushStroke,
  type LiveCanvasOverlaySource,
  type LiveRemoteCursor,
  type LiveRemotePreview,
  type LiveRemoteSelection,
} from './liveCanvasOverlay';
import {
  decideViewerHostSwitchAction,
  parseLiveStoredDifficulty,
  resolveLiveBackgroundRef,
} from './liveDifficulty';
import {
  LIVE_BRUSH_FADE_MS,
  LIVE_BRUSH_HOLD_MS,
  LIVE_CHAT_COOLDOWN_MS,
  LIVE_MAX_BACKGROUND_FILES,
  LIVE_MAX_BLOB_BYTES,
  LIVE_MAX_DIFFICULTIES,
  LIVE_MAX_DIFFICULTY_BLOB_BYTES,
  LIVE_MAX_EMBEDDED_SAMPLE_KEYS,
  LIVE_MAX_ROOM_BLOBS,
  LIVE_MAX_SNAPSHOT_BYTES,
  LIVE_SHA256_RE,
  LIVE_WS_CLOSE_REPLACED,
  applyLiveOpToData,
  isSafeLiveRecordKey,
  isValidLiveAssetRefInput,
  isValidLiveChatMessage,
  isValidLiveOp,
  isValidSnapshotBeatmap,
  liveOpsConflict,
  fitsLiveOpBytes,
  sanitizeMirrorHashes,
  sanitizeLiveChatText,
  sanitizeLiveDifficultySet,
  sanitizeLiveGuestId,
  sanitizeLiveUsername,
  type LiveAssetManifest,
  type LiveAssetRef,
  type LiveAtomicOp,
  type LiveClientToServerMessage,
  type LiveEphemeralMessage,
  type LiveIceServer,
  type LiveMapSnapshot,
  type LiveParticipant,
  type LiveRoomSettings,
  type LiveServerToClientMessage,
  isValidLiveHitObject,
} from './protocol';
import {
  appendOptimisticChatMessage,
  mergeChatHistory,
  reconcileIncomingChatMessage,
  removePendingChatMessage,
  type LiveChatUiMessage,
} from './liveChatFormat';
import { LiveRtcMesh } from './rtcMesh';

const HOST_SNAPSHOT_ACK_TIMEOUT_MS = 10_000;

export type LivePhase = 'idle' | 'starting' | 'joining' | 'connected' | 'reconnecting' | 'closed';

export interface LiveUploadProgress {
  done: number;
  total: number;
  /** 同步阶段：主播上传 / 观众从官网镜像加载 / 观众从直播源同步。 */
  mode?: 'upload' | 'mirror-download' | 'download';
  /** 0-100 字节进度百分比（可选）。 */
  percent?: number;
  /** 是否正在通过 WebRTC P2P 直连加速传输。 */
  viaP2p?: boolean;
}

export interface LiveUiSnapshot {
  phase: LivePhase;
  code: string | null;
  shareUrl: string | null;
  self: LiveParticipant | null;
  room: LiveRoomSettings | null;
  participants: LiveParticipant[];
  followClientId: string | null;
  hostDifficultyId: string | null;
  viewingDifficultyId: string | null;
  availableDifficultyIds: readonly string[];
  /** 已启用官网镜像直连加载时的谱面集 ID（null = 非官网图或走本地同步）。 */
  mirrorSetId: number | null;
  penActive: boolean;
  uploadProgress: LiveUploadProgress | null;
  audioUnlockNeeded: boolean;
  rtcOpenCount: number;
  error: string | null;
  closedReason: string | null;
}

export interface LiveLocalAssetsInput {
  audio: { filename: string; blob: Blob } | null;
  background: { filename: string; blob: Blob } | null;
  embeddedSamples: ReadonlyArray<{ filename: string; blob: Blob }>;
  /** 谱面集其余可查看难度（id + 序列化后的 StoredDifficulty JSON Blob）。 */
  difficulties?: ReadonlyArray<{ id: string; filename: string; blob: Blob }>;
  /** 谱面集其余难度使用的不同背景图。 */
  backgroundFiles?: ReadonlyArray<{ filename: string; blob: Blob }>;
  /** 已上传 osu! 官网的谱面集 ID（>0 时观众优先直连镜像加载，跳过本地音频/原包上传）。 */
  mirrorSetId?: number | null;
  /** true = 由镜像链接直接导入，已确认镜像存在无需二次探测。 */
  mirrorVerified?: boolean;
  /** 镜像原包中已包含的内嵌样本文件名（小写）；不在此集合内的属于主播本地新增，仍会同步。 */
  mirrorSampleNames?: ReadonlySet<string> | null;
}

interface HostSnapshotRefresh {
  isSameProject: () => boolean;
  refresh: () => void;
}

export interface LiveMapApplyOptions {
  preserveAudio?: boolean;
  preserveBackground?: boolean;
  preserveEmbeddedSamples?: boolean;
  preserveTime?: boolean;
}

export type LiveDifficultyLoadResult =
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

export interface LiveSessionCallbacks {
  onRemoteMapSnapshot: (snapshot: LiveMapSnapshot, opts?: LiveMapApplyOptions) => void;
  onRemoteDifficultySetUpdate?: (difficultySet: DifficultySet) => void;
  onReturnToHostDifficulty?: () => void;
  onRemoteOp: (op: LiveAtomicOp, actorId: string, rev: number) => void;
  /** Reconcile an already-open editor without switching project, assets or playback. */
  onReconciledBeatmap?: (beatmap: EditorBeatmapData) => void;
  onRemoteAudio: (filename: string, bytes: ArrayBuffer) => void;
  onRemoteBackground: (blob: Blob | null) => void;
  onRejectedEmbeddedSample?: (filename: string, rejectedSha256?: string) => void;
  onRemoteEmbeddedSample: (filename: string, blob: Blob, current?: () => boolean) => void;
  onFollowPlaybackSync: (timeMs: number, isPlaying: boolean, rate: number) => boolean;
  onReadOnlyChange: (readOnly: boolean) => void;
  onToast?: (kind: 'info' | 'success' | 'error' | 'warning', message: string) => void;
}

const RTC_CURSOR_INTERVAL_MS = 32;
const WS_CURSOR_INTERVAL_MS = 180;
const VIEWER_PRESENCE_INTERVAL_MS = 200;
const WS_RELAY_VIEWER_PRESENCE_INTERVAL_MS = 250;
const RTC_BRUSH_INTERVAL_MS = 28;
const WS_BRUSH_INTERVAL_MS = 140;
const RTC_PREVIEW_INTERVAL_MS = 45;
const WS_PREVIEW_INTERVAL_MS = 200;
const HEARTBEAT_MS = 25_000;
const GUEST_NAME_STORAGE_KEY = 'hsb_live_guest_name';
const GUEST_ID_STORAGE_KEY = 'hsb_live_guest_id';
let fallbackMemoryGuestId: string | null = null;

function getOrCreateGuestId(): string {
  try {
    const existing = sanitizeLiveGuestId(window.localStorage.getItem(GUEST_ID_STORAGE_KEY));
    if (existing) return existing;
  } catch {
    // ignore storage access errors
  }
  if (fallbackMemoryGuestId) return fallbackMemoryGuestId;
  let generated = '';
  try {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    generated = `g_${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  } catch {
    generated = `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  }
  fallbackMemoryGuestId = generated;
  try {
    window.localStorage.setItem(GUEST_ID_STORAGE_KEY, generated);
  } catch {
    // ignore storage quota
  }
  return generated;
}

function loadSavedGuestName(): string | undefined {
  try {
    const raw = window.localStorage.getItem(GUEST_NAME_STORAGE_KEY);
    return raw ? sanitizeLiveUsername(raw, '') || undefined : undefined;
  } catch {
    return undefined;
  }
}

function saveGuestName(name: string): void {
  try {
    window.localStorage.setItem(GUEST_NAME_STORAGE_KEY, name);
  } catch {
    // ignore storage quota
  }
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function positiveSetId(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 && raw <= 2_147_483_647 ? raw : null;
}

interface P2pIncomingTransfer {
  sha256: string;
  reqId: number | null;
  expectedSize: number;
  contentType: string;
  receivedBytes: number;
  chunks: Uint8Array<ArrayBuffer>[];
  timer: ReturnType<typeof setTimeout> | null;
  resolve: (blob: Blob) => void;
  reject: (err: Error) => void;
}

const ALLOWED_P2P_CONTENT_TYPES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/ogg',
  'audio/flac',
  'audio/webm',
  'audio/mp4',
  'audio/aac',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/bmp',
  'image/gif',
  'application/json',
  'application/octet-stream',
]);

function sanitizeP2pContentType(raw: unknown): string {
  const base =
    typeof raw === 'string'
      ? raw.split(';')[0]?.trim().toLowerCase() || 'application/octet-stream'
      : 'application/octet-stream';
  return ALLOWED_P2P_CONTENT_TYPES.has(base) ? base : 'application/octet-stream';
}

function sanitizeAssetRefRecord(
  raw: unknown,
  limit: number,
  lowercaseKeys: boolean,
): Record<string, LiveAssetRef> {
  const out = Object.create(null) as Record<string, LiveAssetRef>;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let count = 0;
  for (const [rawKey, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= limit) break;
    const key = lowercaseKeys ? rawKey.toLowerCase() : rawKey;
    if (key.length === 0 || key.length > 260 || !isSafeLiveRecordKey(key) || !isValidLiveAssetRefInput(v)) {
      continue;
    }
    out[key] = { ...v };
    count++;
  }
  return out;
}

function sanitizeLiveAssetManifestClient(raw: unknown): LiveAssetManifest {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const embeddedSamples = sanitizeAssetRefRecord(src.embeddedSamples, LIVE_MAX_ROOM_BLOBS, true);
  const difficulties = src.difficulties ? sanitizeAssetRefRecord(src.difficulties, LIVE_MAX_DIFFICULTIES, false) : undefined;
  const backgroundFiles = src.backgroundFiles ? sanitizeAssetRefRecord(src.backgroundFiles, LIVE_MAX_BACKGROUND_FILES, true) : undefined;
  const mirrorSetId = positiveSetId(src.mirrorSetId);
  const mirrorHashes = sanitizeMirrorHashes(src.mirrorHashes);
  return {
    audio: isValidLiveAssetRefInput(src.audio) ? { ...src.audio } : null,
    background: isValidLiveAssetRefInput(src.background) ? { ...src.background } : null,
    embeddedSamples,
    ...(difficulties && Object.keys(difficulties).length > 0 ? { difficulties } : {}),
    ...(backgroundFiles && Object.keys(backgroundFiles).length > 0 ? { backgroundFiles } : {}),
    ...(mirrorSetId ? { mirrorSetId } : {}),
    ...(mirrorHashes ? { mirrorHashes } : {}),
  };
}

function countHostPublishedSampleKeys(
  snapshot: LiveMapSnapshot,
  localAssets: LiveLocalAssetsInput,
  mirror = positiveSetId(localAssets.mirrorSetId) ?? positiveSetId(snapshot.beatmap.metadata.beatmapSetId),
): number {
  const keys = new Set<string>();
  for (const name of Object.keys(snapshot.assets?.embeddedSamples ?? {})) {
    if (isSafeLiveRecordKey(name)) keys.add(name.toLowerCase());
  }
  for (const { filename } of localAssets.embeddedSamples) {
    const key = filename.toLowerCase();
    if (mirror && (!localAssets.mirrorSampleNames || localAssets.mirrorSampleNames.has(key))) continue;
    if (isSafeLiveRecordKey(key)) keys.add(key);
  }
  return keys.size;
}

function collectOpEmbeddedAssets(op: LiveAtomicOp, out: LiveAssetRef[], depth = 0): void {
  if (depth > 8) return;
  if (op.kind === 'set-sample-file' && isValidLiveAssetRefInput(op.asset)) {
    out.push(op.asset);
  } else if (op.kind === 'batch') {
    for (const child of op.ops) collectOpEmbeddedAssets(child, out, depth + 1);
  }
}

function applyLiveOpAssetsToManifest(manifest: LiveAssetManifest, op: LiveAtomicOp): void {
  if (op.kind === 'batch') {
    for (const child of op.ops) applyLiveOpAssetsToManifest(manifest, child);
  } else if (op.kind === 'set-sample-file' && op.asset) {
    const key = op.asset.filename.toLowerCase();
    if (!isSafeLiveRecordKey(key)) return;
    manifest.embeddedSamples[key] = op.asset;
    if (manifest.mirrorHashes) delete manifest.mirrorHashes[`sample:${key}`];
  }
}

export class LiveSession {
  private callbacks: LiveSessionCallbacks;

  setCallbacks(callbacks: LiveSessionCallbacks): void {
    this.callbacks = callbacks;
  }
  private readonly listeners = new Set<() => void>();
  private readonly chatListeners = new Set<() => void>();
  private chatMessages: readonly LiveChatUiMessage[] = [];
  private chatRoomCode: string | null = null;
  private lastChatSentAt = 0;

  private ws: WebSocket | null = null;
  private rtc: LiveRtcMesh | null = null;
  private iceServers: LiveIceServer[] | undefined = undefined;
  private editToken: string | null = null;
  private currentMapId: string | null = null;
  private heartbeatTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private uploadAbort: AbortController | null = null;
  private downloadAbort: AbortController | null = null;
  // Collaborator samples belong to the project, even while no difficulty is active.
  private hostSampleAbort: AbortController | null = null;
  private hostProjectSetId: string | null = null;
  private readonly pendingHostSampleDownloads = new Map<string, { sha256: string; promise: Promise<void> }>();
  private readonly failedHostSampleDownloads = new Map<string, string>();
  private readonly incompleteHostSamples = new Map<string, LiveAssetRef>();
  private downloadMapId: string | null = null;
  private batchUploadSupported = true;
  private readonly downloadedBlobs = new Map<string, Blob>();
  private readonly inFlightDownloads = new Map<string, {
    job: Promise<Blob>;
    consumers: Set<() => boolean>;
  }>();
  private readonly cachedDifficulties = new Map<string, StoredDifficulty>();
  private readonly uploadedAssetRefs = new Map<string, LiveAssetRef>();
  private unpublishedAssetsMapId: string | null = null;
  private readonly hostUploadedTasks = new Map<string, { task: LiveUploadTask; versions: ReadonlyMap<string, number> }>();
  private hostPublishedMirror: {
    mapId: string;
    mirrorSetId: number;
    mirrorHashes: Record<string, string>;
    versions: ReadonlyMap<string, number>;
  } | null = null;
  private readonly uploadedToR2Shas = new Set<string>();
  private readonly localAssetBlobs = new Map<string, { blob: Blob; contentType: string }>();
  private localFullManifest: LiveAssetManifest | null = null;
  private hostLocalAssets: {
    mapId: string;
    tasks: LiveUploadTask[];
    snapshotSampleVersions: ReadonlyMap<string, number>;
  } | null = null;
  private hostFullUploadStartedForMapId: string | null = null;
  private preparingFallback: { mapId: string; full: boolean; samples: Set<string>; hashes: Set<string> } | null = null;
  private readonly pendingFallbackTasks = new Set<LiveUploadTask>();
  private fallbackUpload: Promise<void> = Promise.resolve();
  private readonly pendingLocalOps = new Map<string, { mapId: string; op: LiveAtomicOp }>();
  private reconciling = false;
  private awaitingAuthoritativeMap = false;
  private currentAssets: LiveAssetManifest = { audio: null, background: null, embeddedSamples: {} };
  private p2pAssets: LiveAssetManifest | null = null;
  private hostMapSnapshot: LiveMapSnapshot | null = null;
  private appliedAudioSha: string | null = null;
  private audioRead: Promise<ArrayBuffer> | null = null;
  private appliedBackgroundSha: string | null = null;
  private readonly sampleVersions = new Map<string, number>();
  private readonly appliedEmbeddedShas = new Map<string, string>();
  private difficultyLoadSeq = 0;
  private sessionEpoch = 0;

  // 官网镜像直连缓存（观众端）
  private readonly mirrorArchiveCache = new Map<number, OszArchive>();
  private readonly inFlightMirrorArchives = new Map<number, Promise<OszArchive>>();
  private readonly failedMirrorSetIds = new Set<number>();
  private activeMirrorSetId: number | null = null;
  private activeMirrorArchive: OszArchive | null = null;
  private mirrorDifficultyEntries = new Map<string, string>();
  private appliedMirrorAudioSetId: number | null = null;
  private appliedMirrorBgKey: string | null = null;
  private readonly appliedMirrorSamples = new Set<string>();
  private readonly mirrorSampleFilenames = new Map<string, string>();

  // WebRTC P2P 二进制资源传输状态
  private nextP2pReqId = 1;
  private activeP2pUploads = 0;
  private activeP2pDownloads = 0;
  private readonly waitingP2pDownloads = new Set<() => void>();
  private readonly p2pSendChains = new Map<string, Promise<void>>();
  private readonly p2pQueuedShasByPeer = new Map<string, Set<string>>();
  private readonly p2pPendingBySha = new Map<string, P2pIncomingTransfer>();
  private readonly p2pIncomingByReqId = new Map<number, P2pIncomingTransfer>();

  // 本地节流状态（快通道 RTC 与慢通道 WS 独立节流，避免回退观众拖垮全房）
  private lastPresenceSentAt = 0;
  private lastPreviewSentAt = 0;
  private lastBrushFlushAt = 0;
  private lastWsPresenceSentAt = 0;
  private lastWsPreviewSentAt = 0;
  private readonly lastWsRelayPresenceByPeer = new Map<string, number>();
  private lastSentViewerPresenceKey: string | null = null;
  private pendingBrush: { strokeId: string; timeMs: number; color: string; points: [number, number][] } | null = null;
  private brushFlushTimer: number | null = null;
  private lastLocalState = {
    timeMs: 0,
    isPlaying: false,
    rate: 1,
    area: null as 'playfield' | 'timeline' | null,
    cursor: null as { x: number; y: number } | null,
    selectedIds: [] as string[],
  };
  private serverSupportsSnapshotAck = false;
  private unconfirmedHostSnapshot: {
    snapshot: LiveMapSnapshot;
    assets: LiveLocalAssetsInput;
    code: string;
    snapshotSampleVersions: ReadonlyMap<string, number>;
    queuedOps: LiveAtomicOp[];
    remoteOps: Extract<LiveServerToClientMessage, { type: 'op' }>[];
    confirmationTimer: ReturnType<typeof setTimeout> | null;
  } | null = null;
  private hostMapSwitchPending = false;
  private pendingHostSnapshot: {
    snapshot: LiveMapSnapshot;
    assets: LiveLocalAssetsInput;
    isCurrent?: () => boolean;
    retry?: HostSnapshotRefresh;
    snapshotSampleVersions?: ReadonlyMap<string, number>;
    queuedOps?: LiveAtomicOp[];
  } | null = null;

  private ui: LiveUiSnapshot = {
    phase: 'idle',
    code: null,
    shareUrl: null,
    self: null,
    room: null,
    participants: [],
    followClientId: null,
    hostDifficultyId: null,
    viewingDifficultyId: null,
    availableDifficultyIds: [],
    mirrorSetId: null,
    penActive: false,
    uploadProgress: null,
    audioUnlockNeeded: false,
    rtcOpenCount: 0,
    error: null,
    closedReason: null,
  };

  private readonly cursorsMap = new Map<string, LiveRemoteCursor>();
  private readonly selectionsMap = new Map<string, LiveRemoteSelection>();
  private readonly previewsMap = new Map<string, LiveRemotePreview>();
  private readonly strokesMap = new Map<string, LiveBrushStroke>();
  private overlayVersion = 0;
  private lastOverlayTickAt = 0;
  private lastOverlayAnimating = false;

  readonly overlay: LiveCanvasOverlaySource;

  constructor(callbacks: LiveSessionCallbacks) {
    this.callbacks = callbacks;
    const getUi = () => this.ui;
    const getMapId = () => this.currentMapId;
    const getOverlayVersion = () => this.overlayVersion;
    const tick = (now: number) => this.tickOverlay(now);
    this.overlay = {
      get active() {
        const phase = getUi().phase;
        return phase === 'connected' || phase === 'reconnecting';
      },
      get selfClientId() {
        return getUi().self?.clientId ?? null;
      },
      get selfFollowClientId() {
        return getUi().followClientId;
      },
      get currentMapId() {
        return getMapId();
      },
      get hostDifficultyId() {
        return getUi().hostDifficultyId;
      },
      get viewingDifficultyId() {
        return getUi().viewingDifficultyId;
      },
      cursors: this.cursorsMap,
      selections: this.selectionsMap,
      previews: this.previewsMap,
      strokes: this.strokesMap,
      get version() {
        return getOverlayVersion();
      },
      tick,
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): LiveUiSnapshot => this.ui;

  /** 独立聊天记录订阅：聊天消息变更只刷新聊天层与未读提示，不触发 EditorView 整树重渲染。 */
  subscribeChat = (listener: () => void): (() => void) => {
    this.chatListeners.add(listener);
    return () => this.chatListeners.delete(listener);
  };

  getChatSnapshot = (): readonly LiveChatUiMessage[] => this.chatMessages;

  private setChatMessages(next: readonly LiveChatUiMessage[]): void {
    this.chatMessages = next;
    for (const listener of this.chatListeners) listener();
  }

  private clearChatMessages(): void {
    this.chatRoomCode = null;
    this.lastChatSentAt = 0;
    if (this.chatMessages.length > 0) {
      this.setChatMessages([]);
    }
  }

  private emitUi(patch: Partial<LiveUiSnapshot>): void {
    this.ui = { ...this.ui, ...patch };
    for (const listener of this.listeners) listener();
  }

  private bumpOverlay(): void {
    this.overlayVersion++;
  }

  get isActive(): boolean {
    return this.ui.phase !== 'idle' && this.ui.phase !== 'closed';
  }

  get isHost(): boolean {
    return Boolean(this.ui.self?.isHost);
  }

  get isViewingOtherDifficulty(): boolean {
    return (
      !this.isHost &&
      this.ui.hostDifficultyId !== null &&
      this.ui.viewingDifficultyId !== null &&
      this.ui.viewingDifficultyId !== this.ui.hostDifficultyId
    );
  }

  get hasRemoteMap(): boolean {
    return this.hostMapSnapshot !== null;
  }

  get canEdit(): boolean {
    if (!this.isActive) return true;
    if (this.ui.phase === 'reconnecting' || this.isViewingOtherDifficulty) return false;
    return Boolean(this.ui.self?.canEdit);
  }

  get canDraw(): boolean {
    if (!this.isActive) return false;
    if (this.isViewingOtherDifficulty) return false;
    return Boolean(this.ui.self?.isHost || this.ui.room?.allowViewerDraw);
  }

  get canChat(): boolean {
    if (!this.isActive) return false;
    return Boolean(this.ui.self?.isHost || this.ui.room?.allowViewerChat !== false);
  }

  // Edits target the sent snapshot even while its confirmation is in flight.
  get mapId(): string | null {
    return this.currentMapId ?? this.unconfirmedHostSnapshot?.snapshot.mapId ?? null;
  }

  /** 当前跟随目标是否通过已连通的 WebRTC 直连通道同步（用于播放纠偏容差选择）。 */
  isFollowingOverRtc(): boolean {
    if (!this.rtc || !this.ui.followClientId) return false;
    if (this.isHost) {
      return this.rtc.isPeerOpen(this.ui.followClientId);
    }
    const hostId = this.ui.room?.hostClientId ?? null;
    return hostId !== null && this.rtc.isPeerOpen(hostId);
  }

  private abortHostSampleDownloads(): void {
    // Teardown may retain the local map. Only its exact, unfinished bindings
    // should block a save after the transfer queue has been discarded.
    for (const [key, ref] of Object.entries(this.currentAssets.embeddedSamples)) {
      if (this.pendingHostSampleDownloads.get(key)?.sha256 === ref.sha256 ||
          this.failedHostSampleDownloads.get(key) === ref.sha256) this.incompleteHostSamples.set(key, ref);
    }
    this.hostSampleAbort?.abort();
    this.hostSampleAbort = null;
    this.pendingHostSampleDownloads.clear();
    this.failedHostSampleDownloads.clear();
  }

  clearIncompleteHostSamples(): void {
    this.incompleteHostSamples.clear();
  }

  hasIncompleteHostSamples(): boolean {
    return this.pendingHostSampleDownloads.size > 0 || this.failedHostSampleDownloads.size > 0 ||
      this.incompleteHostSamples.size > 0;
  }

  async waitForPendingHostSamples(opts?: { requireComplete?: boolean }): Promise<void> {
    await this.drainHostSampleDownloads();
    if (!opts?.requireComplete) return;

    const code = this.ui.code;
    if (code && this.isHost && this.isActive) {
      for (const [key, ref] of Object.entries(this.currentAssets.embeddedSamples)) {
        // A cached blob can still need applying under this filename.
        if (this.failedHostSampleDownloads.get(key) !== ref.sha256) continue;
        // Registration is synchronous. Drain the retries together, with the same abort guard.
        void this.downloadSingleSample(code, ref);
      }
      // A difficulty switch drops the map manifest but keeps unfinished project samples.
      for (const [key, ref] of this.incompleteHostSamples) {
        if (this.pendingHostSampleDownloads.get(key)?.sha256 === ref.sha256 ||
            this.appliedEmbeddedShas.get(key) === ref.sha256) continue;
        void this.downloadSingleSample(code, ref, true, true);
      }
      await this.drainHostSampleDownloads();
    }

    // Across a stop or difficulty switch only the project's unfinished bindings survive.
    const active = this.isHost && this.currentMapId
      ? Object.entries(this.currentAssets.embeddedSamples).filter(([key]) =>
        this.sampleVersions.has(key) || this.uploadedAssetRefs.has(key))
      : [];
    const missing = this.incompleteHostSamples.values().next().value ?? active.find(([key, ref]) => {
      const applied = this.appliedEmbeddedShas.get(key) === ref.sha256;
      const local = this.uploadedAssetRefs.get(key)?.sha256 === ref.sha256 && this.localAssetBlobs.has(ref.sha256);
      return !applied && !local;
    })?.[1];
    if (missing) throw new Error(`协作音效「${missing.filename}」尚未同步完成，请稍后重试保存`);
  }

  private async drainHostSampleDownloads(): Promise<void> {
    const signal = this.hostSampleAbort?.signal;
    if (!signal || !this.pendingHostSampleDownloads.size) return;
    // A persistence callback may still be awaiting IndexedDB after the project closes.
    let onAbort!: () => void;
    const aborted = new Promise<void>(resolve => { onAbort = resolve; });
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      while (!signal.aborted && this.pendingHostSampleDownloads.size) {
        const pending = [...this.pendingHostSampleDownloads.values()].map(entry => entry.promise);
        await Promise.race([Promise.allSettled(pending), aborted]);
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  private markEmbeddedSampleApplied(key: string, sha256: string): void {
    this.appliedEmbeddedShas.set(key, sha256);
    this.failedHostSampleDownloads.delete(key);
    if (this.incompleteHostSamples.get(key)?.sha256 === sha256) this.incompleteHostSamples.delete(key);
  }

  private bumpSampleVersion(key: string): void {
    this.sampleVersions.set(key, (this.sampleVersions.get(key) ?? 0) + 1);
  }

  invalidateEmbeddedSample(filename: string): void {
    const key = filename.toLowerCase();
    if (!isSafeLiveRecordKey(key)) return;
    this.bumpSampleVersion(key);
    this.pendingHostSampleDownloads.delete(key);
    this.failedHostSampleDownloads.delete(key);
    this.incompleteHostSamples.delete(key);
    this.appliedEmbeddedShas.delete(key);
    this.appliedMirrorSamples.delete(key);
    this.uploadedAssetRefs.delete(key);
    if (this.hostPublishedMirror) delete this.hostPublishedMirror.mirrorHashes[`sample:${key}`];
    for (const manifest of [this.currentAssets, this.p2pAssets, this.localFullManifest]) {
      if (!manifest) continue;
      delete manifest.embeddedSamples[key];
      if (manifest.mirrorHashes) delete manifest.mirrorHashes[`sample:${key}`];
    }
  }

  private bindEmbeddedSample(key: string, ref: LiveAssetRef | undefined): void {
    if (!isSafeLiveRecordKey(key)) return;
    this.invalidateEmbeddedSample(key);
    if (!ref) return;
    this.uploadedAssetRefs.set(key, ref);
    this.currentAssets.embeddedSamples[key] = ref;
    if (this.localFullManifest) this.localFullManifest.embeddedSamples[key] = ref;
  }

  resolveUploadedAsset(filename: string): LiveAssetRef | undefined {
    return this.uploadedAssetRefs.get(filename.toLowerCase());
  }

  /** 主播开播：先秒级建房拿短链并推送谱面 JSON；官网图观众直连镜像，本地图走 P2P + 并发/批量 R2。 */
  async startHosting(
    snapshot: LiveMapSnapshot, localAssets: LiveLocalAssetsInput, title?: string,
    isCurrent?: () => boolean, retry?: HostSnapshotRefresh,
  ): Promise<string | null> {
    const epoch = ++this.sessionEpoch;
    this.teardownConnections(true);
    this.hostProjectSetId = snapshot.setId ?? null;
    this.clearChatMessages();
    const { preparedSnapshot, verifiedMirrorId } = this.prepareHostSnapshot(snapshot, localAssets);
    const hostDiffId = preparedSnapshot.difficultySet?.currentId ?? null;
    this.emitUi({
      phase: 'starting',
      error: null,
      closedReason: null,
      hostDifficultyId: hostDiffId,
      viewingDifficultyId: hostDiffId,
      availableDifficultyIds: [],
      mirrorSetId: verifiedMirrorId,
      penActive: false,
      audioUnlockNeeded: false,
      uploadProgress: null,
    });
    try {
      const created = await createLiveRoom(title);
      if (epoch !== this.sessionEpoch || !(retry?.isSameProject() ?? isCurrent?.() ?? true)) {
        if (epoch === this.sessionEpoch) this.emitUi({ phase: 'idle' });
        void closeLiveRoom(created.code).catch(() => {});
        return null;
      }
      this.iceServers = created.iceServers;
      this.editToken = created.editToken;
      this.pendingHostSnapshot = { snapshot: preparedSnapshot, assets: localAssets, isCurrent, retry };
      this.emitUi({
        code: created.code,
        shareUrl: created.shareUrl,
        self: created.self,
        followClientId: null,
      });
      this.callbacks.onReadOnlyChange(false);
      this.openWebSocket(created.wsUrl, true);
      return created.shareUrl;
    } catch (err) {
      if (epoch !== this.sessionEpoch) return null;
      const message = err instanceof Error ? err.message : '开启直播失败';
      this.emitUi({
        phase: 'idle',
        hostDifficultyId: null,
        viewingDifficultyId: null,
        availableDifficultyIds: [],
        mirrorSetId: null,
        error: message,
      });
      this.callbacks.onToast?.('error', message);
      return null;
    }
  }

  /** 观众（或掉线主播）通过短码进房。 */
  async joinRoom(code: string, guestName?: string): Promise<boolean> {
    const epoch = ++this.sessionEpoch;
    this.teardownConnections(true);
    this.clearChatMessages();
    this.emitUi({
      phase: 'joining',
      code,
      shareUrl: `${getPublicSiteOrigin()}/l/${code}`,
      hostDifficultyId: null,
      viewingDifficultyId: null,
      availableDifficultyIds: [],
      mirrorSetId: null,
      error: null,
      closedReason: null,
      penActive: false,
      audioUnlockNeeded: false,
      uploadProgress: null,
    });
    try {
      const ticket = await requestLiveTicket(code, guestName ?? loadSavedGuestName(), undefined, getOrCreateGuestId());
      if (epoch !== this.sessionEpoch) return false;
      this.iceServers = ticket.iceServers;
      this.emitUi({
        code: ticket.code,
        shareUrl: ticket.shareUrl,
        self: ticket.self,
      });
      this.callbacks.onReadOnlyChange(!ticket.self.canEdit);
      this.openWebSocket(ticket.wsUrl, ticket.self.isHost);
      return true;
    } catch (err) {
      if (epoch !== this.sessionEpoch) return false;
      const message = err instanceof Error ? err.message : '加入直播间失败';
      this.emitUi({
        phase: 'idle',
        code: null,
        shareUrl: null,
        self: null,
        hostDifficultyId: null,
        viewingDifficultyId: null,
        availableDifficultyIds: [],
        mirrorSetId: null,
        error: message,
      });
      this.callbacks.onReadOnlyChange(false);
      this.callbacks.onToast?.('error', message);
      return false;
    }
  }

  /** Invalidate the old map synchronously, before the editor starts its debounce. */
  beginHostMapSwitch(): void {
    if (!this.isHost) return;
    this.clearUnconfirmedHostSnapshot();
    this.hostMapSwitchPending = true;
    this.downloadAbort?.abort();
    this.downloadAbort = null;
    this.inFlightDownloads.clear();
    this.failedHostSampleDownloads.clear();
    this.appliedEmbeddedShas.clear();
    this.appliedMirrorSamples.clear();
    this.mirrorSampleFilenames.clear();
    this.sampleVersions.clear();
    this.uploadedAssetRefs.clear();
    this.hostUploadedTasks.clear();
    this.hostPublishedMirror = null;
    this.unpublishedAssetsMapId = null;
    this.pendingLocalOps.clear();
    this.reconciling = false;
    this.awaitingAuthoritativeMap = false;
    this.pendingHostSnapshot = null;
    this.hostMapSnapshot = null;
    this.currentMapId = null;
    this.uploadAbort?.abort();
  }

  /** 主播直播中途切换难度或导入新谱面：保持短链不断线，同步新快照并按需镜像/增量同步资产。 */
  syncHostMapSwitch(
    snapshot: LiveMapSnapshot, localAssets: LiveLocalAssetsInput,
    isCurrent?: () => boolean, retry?: HostSnapshotRefresh,
  ): void {
    if (!this.isHost || !this.ui.code) return;
    const nextSetId = snapshot.setId ?? null;
    if (this.hostProjectSetId !== null && nextSetId !== null && nextSetId !== this.hostProjectSetId) {
      this.abortHostSampleDownloads();
      this.clearIncompleteHostSamples();
    }
    this.hostProjectSetId = nextSetId;
    this.beginHostMapSwitch();
    const { preparedSnapshot, verifiedMirrorId } = this.prepareHostSnapshot(snapshot, localAssets);
    const hostDiffId = preparedSnapshot.difficultySet?.currentId ?? null;
    this.currentAssets = {
      audio: null,
      background: null,
      embeddedSamples: {},
      ...(verifiedMirrorId ? { mirrorSetId: verifiedMirrorId } : {}),
    };
    this.localFullManifest = null;
    this.hostLocalAssets = null;
    this.hostFullUploadStartedForMapId = null;
    this.previewsMap.clear();
    this.strokesMap.clear();
    this.emitUi({
      hostDifficultyId: hostDiffId,
      viewingDifficultyId: hostDiffId,
      availableDifficultyIds: [],
      mirrorSetId: verifiedMirrorId,
      uploadProgress: null,
    });
    this.bumpOverlay();
    this.pendingHostSnapshot = { snapshot: preparedSnapshot, assets: localAssets, isCurrent, retry };
    if (this.ui.phase === 'connected') this.flushHostSnapshot(this.ui.code);
  }

  private flushHostSnapshot(code: string): void {
    const pending = this.pendingHostSnapshot;
    if (!pending) return;
    if (pending.isCurrent && !pending.isCurrent()) {
      if (pending.retry?.isSameProject()) {
        this.beginHostMapSwitch();
        pending.retry.refresh();
      } else {
        void this.stop().catch(() => {});
      }
      return;
    }
    const frame = { type: 'map-snapshot' as const, snapshot: pending.snapshot };
    if (typeof pending.snapshot.mapId !== 'string' || !pending.snapshot.mapId || pending.snapshot.mapId.length > 80 ||
        !isValidSnapshotBeatmap(pending.snapshot.beatmap) ||
        countHostPublishedSampleKeys(pending.snapshot, pending.assets) > LIVE_MAX_EMBEDDED_SAMPLE_KEYS ||
        !this.fitsHostSnapshotBytes(frame, pending.assets)) {
      this.disconnectHostPreservingLocal('谱面快照格式不合法或超过 1.75 MB 限制，已断开协作并保留本地工程');
      return;
    }
    if (!this.sendWs(frame)) {
      this.requestAuthoritativeMap();
      return;
    }
    this.pendingHostSnapshot = null;
    this.hostMapSwitchPending = true;
    const entry: NonNullable<typeof this.unconfirmedHostSnapshot> = {
      snapshot: structuredClone(pending.snapshot), assets: pending.assets, code,
      snapshotSampleVersions: pending.snapshotSampleVersions ?? new Map(this.sampleVersions),
      queuedOps: pending.queuedOps ?? [], remoteOps: [], confirmationTimer: null,
    };
    this.unconfirmedHostSnapshot = entry;
    const expectsAck = this.serverSupportsSnapshotAck;
    entry.confirmationTimer = setTimeout(() => {
      if (this.unconfirmedHostSnapshot !== entry) return;
      if (expectsAck) this.disconnectHostPreservingLocal('等待谱面确认超时，已断开协作并保留本地工程');
      else this.confirmUnconfirmedHostSnapshot();
    }, expectsAck ? HOST_SNAPSHOT_ACK_TIMEOUT_MS : 600);
  }

  private clearUnconfirmedHostSnapshot(): void {
    const entry = this.unconfirmedHostSnapshot;
    if (entry?.confirmationTimer != null) clearTimeout(entry.confirmationTimer);
    this.unconfirmedHostSnapshot = null;
  }

  disconnectHostPreservingLocal(message: string): void {
    this.teardownConnections(false);
    this.emitUi({
      phase: 'closed', closedReason: 'disconnected', error: message,
      code: null, shareUrl: null, self: null, room: null, participants: [], followClientId: null,
      hostDifficultyId: null, viewingDifficultyId: null, availableDifficultyIds: [], mirrorSetId: null,
      penActive: false, audioUnlockNeeded: false, uploadProgress: null, rtcOpenCount: 0,
    });
    this.callbacks.onReadOnlyChange(false);
    this.callbacks.onToast?.('error', message);
  }

  private confirmUnconfirmedHostSnapshot(rev = 1): void {
    const entry = this.unconfirmedHostSnapshot;
    if (!entry) return;
    this.clearUnconfirmedHostSnapshot();
    this.currentMapId = entry.snapshot.mapId;
    this.hostMapSnapshot = { ...entry.snapshot, rev };
    this.hostMapSwitchPending = false;
    void this.syncHostAssets(entry.code, entry.snapshot.mapId, entry.assets, entry.snapshot, entry.snapshotSampleVersions);
    for (const op of entry.queuedOps) this.sendLocalOp(op);
    // Replay after registering local edits so conflicting writes use the usual projection.
    for (const msg of entry.remoteOps) this.handleServerMessage(msg);
  }

  /** 停止直播（主播关房 / 观众退房）。 */
  async stop(): Promise<void> {
    this.sessionEpoch++;
    this.difficultyLoadSeq++;
    const code = this.ui.code;
    const wasHost = this.isHost;
    if (wasHost && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendWs({ type: 'close-room' });
    }
    this.teardownConnections(true);
    this.clearChatMessages();
    this.emitUi({
      phase: 'idle',
      code: null,
      shareUrl: null,
      self: null,
      room: null,
      participants: [],
      followClientId: null,
      hostDifficultyId: null,
      viewingDifficultyId: null,
      availableDifficultyIds: [],
      mirrorSetId: null,
      penActive: false,
      uploadProgress: null,
      audioUnlockNeeded: false,
      rtcOpenCount: 0,
      error: null,
      closedReason: null,
    });
    this.callbacks.onReadOnlyChange(false);
    if (wasHost && code) {
      await closeLiveRoom(code);
    }
  }

  /** 观众切换到本地新谱面后清理上一次直播残留的远端难度缓存。 */
  clearRemoteMapCache(): void {
    this.abortHostSampleDownloads();
    this.downloadAbort?.abort();
    this.downloadAbort = null;
    this.inFlightDownloads.clear();
    this.downloadMapId = null;
    if (!this.isHost) this.currentMapId = null;
    this.hostProjectSetId = null;
    this.difficultyLoadSeq++;
    this.hostMapSnapshot = null;
    this.cachedDifficulties.clear();
    this.appliedAudioSha = null;
    this.appliedBackgroundSha = null;
    this.appliedEmbeddedShas.clear();
    this.appliedMirrorAudioSetId = null;
    this.appliedMirrorBgKey = null;
    this.appliedMirrorSamples.clear();
    this.mirrorSampleFilenames.clear();
    this.activeMirrorSetId = null;
    this.activeMirrorArchive = null;
    this.mirrorDifficultyEntries.clear();
    if (!this.isActive) {
      this.downloadedBlobs.clear();
      this.mirrorArchiveCache.clear();
      this.p2pAssets = null;
      this.currentAssets = { audio: null, background: null, embeddedSamples: {} };
      if (
        this.ui.hostDifficultyId !== null ||
        this.ui.viewingDifficultyId !== null ||
        this.ui.availableDifficultyIds.length > 0 ||
        this.ui.mirrorSetId !== null
      ) {
        this.emitUi({
          hostDifficultyId: null,
          viewingDifficultyId: null,
          availableDifficultyIds: [],
          mirrorSetId: null,
        });
      }
    }
  }

  /** 同步切回主播当前广播难度（已实时合并全部远程 op，零网络延迟）。 */
  returnToHostDifficultySync(): LiveDifficultyLoadResult {
    this.difficultyLoadSeq++;
    const snap = this.hostMapSnapshot;
    if (!snap) return { ok: false, reason: '当前没有直播谱面数据' };
    const hostDiffId = this.ui.hostDifficultyId ?? snap.difficultySet?.currentId ?? null;
    const nextSet = snap.difficultySet ? structuredClone(snap.difficultySet) : null;
    if (nextSet && hostDiffId) nextSet.currentId = hostDiffId;
    const bgRef = this.resolveRemoteBackgroundRefForFilename(snap.beatmap.events.background, true);
    this.emitUi({ viewingDifficultyId: hostDiffId });
    this.bumpOverlay();
    this.callbacks.onReadOnlyChange(!this.canEdit);
    if (this.isActive) this.updateLocalPresence({}, true);
    return {
      ok: true,
      beatmap: structuredClone(snap.beatmap),
      formatVersion: snap.formatVersion,
      sampleMap: { ...snap.sampleMap },
      isHostDifficulty: true,
      backgroundRef: bgRef,
      difficultySet: nextSet,
    };
  }

  /** 观众按需读取谱面集内指定难度（优先读本地镜像包缓存，其次 P2P / R2）。 */
  async loadRemoteDifficulty(targetId: string): Promise<LiveDifficultyLoadResult> {
    if (this.isHost) return { ok: false, reason: '主播请直接切换本地谱面难度' };
    const snap = this.hostMapSnapshot;
    if (!snap) return { ok: false, reason: '当前没有直播谱面数据' };

    const hostDiffId = this.ui.hostDifficultyId ?? snap.difficultySet?.currentId ?? null;
    if (hostDiffId !== null && targetId === hostDiffId) {
      return this.returnToHostDifficultySync();
    }

    // 1. 官网镜像模式：已解包的 .osz 直接在本地零延迟解析目标难度与背景。
    const mirrorEntryName = this.mirrorDifficultyEntries.get(targetId);
    if (mirrorEntryName && this.activeMirrorArchive) {
      try {
        const { stored, backgroundBlob } = loadDifficultyFromMirrorArchive(
          this.activeMirrorArchive,
          mirrorEntryName,
          snap.beatmap,
        );
        const nextSet = snap.difficultySet ? { ...structuredClone(snap.difficultySet), currentId: targetId } : null;
        const bgName = stored.beatmap.events.background;
        let bgRef: LiveAssetRef | null = null;
        if (bgName && backgroundBlob) {
          bgRef = this.cacheMirrorBackgroundRef(bgName, backgroundBlob);
        } else {
          bgRef = this.resolveRemoteBackgroundRefForFilename(bgName, false);
        }
        this.emitUi({
          followClientId: null,
          penActive: false,
          viewingDifficultyId: targetId,
        });
        this.bumpOverlay();
        this.callbacks.onReadOnlyChange(true);
        if (this.isActive) this.updateLocalPresence({}, true);
        return {
          ok: true,
          beatmap: stored.beatmap,
          formatVersion: stored.formatVersion,
          sampleMap: { ...stored.sampleMap },
          isHostDifficulty: false,
          backgroundRef: bgRef,
          difficultySet: nextSet,
        };
      } catch {
        // 回退走远端资产表
      }
    }

    const r2Ref = this.currentAssets.difficulties?.[targetId];
    const p2pRef = this.p2pAssets?.difficulties?.[targetId];
    const ref = r2Ref ?? p2pRef;
    if (!ref) {
      return {
        ok: false,
        reason: this.ui.phase === 'closed' ? '直播已结束，该难度未缓存到本地' : '主播正在同步该难度，请稍等',
      };
    }

    const loadSeq = ++this.difficultyLoadSeq;
    const expectedSetId = snap.setId ?? null;
    const expectedMapId = snap.mapId;
    let stored = this.cachedDifficulties.get(ref.sha256);
    if (!stored) {
      const code = this.ui.code;
      if (!code) return { ok: false, reason: '直播连接不可用，无法读取该难度' };
      let blob: Blob;
      try {
        blob = await this.fetchAssetBlobPreferP2p(code, ref.sha256, {
          r2Available: Boolean(r2Ref),
          p2pAvailable: Boolean(p2pRef),
        });
      } catch (err) {
        if (loadSeq !== this.difficultyLoadSeq) return { ok: false, reason: '', cancelled: true };
        if (this.ui.phase === 'closed') {
          return { ok: false, reason: '直播已结束，该难度未缓存，无法继续读取' };
        }
        return { ok: false, reason: err instanceof Error ? err.message : '拉取难度数据失败' };
      }
      if (loadSeq !== this.difficultyLoadSeq) return { ok: false, reason: '', cancelled: true };
      if (blob.size > LIVE_MAX_DIFFICULTY_BLOB_BYTES) {
        return { ok: false, reason: '难度数据超过安全大小限制' };
      }
      const actualSha = await sha256Blob(blob);
      if (loadSeq !== this.difficultyLoadSeq) return { ok: false, reason: '', cancelled: true };
      if (actualSha !== ref.sha256) {
        this.downloadedBlobs.delete(ref.sha256);
        return { ok: false, reason: '难度数据校验失败，请重试' };
      }
      try {
        stored = parseLiveStoredDifficulty(await blob.text());
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : '难度数据解析失败' };
      }
      if (loadSeq !== this.difficultyLoadSeq) return { ok: false, reason: '', cancelled: true };
      this.cachedDifficulties.set(ref.sha256, stored);
    }

    if (loadSeq !== this.difficultyLoadSeq) return { ok: false, reason: '', cancelled: true };

    // 等待网络期间若主播换了另一套谱面集，则放弃过期切换。
    const latestSnap = this.hostMapSnapshot;
    if (!latestSnap) return { ok: false, reason: '直播谱面已关闭' };
    const sameSet = expectedSetId ? latestSnap.setId === expectedSetId : latestSnap.mapId === expectedMapId;
    if (!sameSet) return { ok: false, reason: '主播已切换到新谱面，请重新选择难度' };

    if (stored.kind !== 'beatmap') {
      return { ok: false, reason: '只能查看 osu!standard 难度' };
    }

    // 若主播刚好已切换到同一个目标难度，则直接接入主播实时快照。
    if (this.ui.hostDifficultyId !== null && targetId === this.ui.hostDifficultyId) {
      return this.returnToHostDifficultySync();
    }

    const beatmapData = prepareSwitchTarget(stored.beatmap, latestSnap.beatmap);
    const nextSet = latestSnap.difficultySet ? { ...structuredClone(latestSnap.difficultySet), currentId: targetId } : null;
    const bgRef = this.resolveRemoteBackgroundRefForFilename(beatmapData.events.background, false);

    this.emitUi({
      followClientId: null,
      penActive: false,
      viewingDifficultyId: targetId,
    });
    this.bumpOverlay();
    this.callbacks.onReadOnlyChange(true);
    if (this.isActive) this.updateLocalPresence({}, true);

    return {
      ok: true,
      beatmap: beatmapData,
      formatVersion: stored.formatVersion,
      sampleMap: { ...stored.sampleMap },
      isHostDifficulty: false,
      backgroundRef: bgRef,
      difficultySet: nextSet,
    };
  }

  /** 按需拉取直播谱面中指定背景图 Blob（已缓存时零网络请求，优先 P2P 再走 R2）。 */
  async fetchRemoteBackgroundBlob(ref: LiveAssetRef | null): Promise<Blob | null> {
    if (!ref) {
      this.appliedBackgroundSha = null;
      return null;
    }
    const cached = this.downloadedBlobs.get(ref.sha256);
    if (cached) {
      this.appliedBackgroundSha = ref.sha256;
      return cached;
    }
    const code = this.ui.code;
    if (!code) return null;
    try {
      const r2Available =
        this.currentAssets.background?.sha256 === ref.sha256 ||
        Object.values(this.currentAssets.backgroundFiles ?? {}).some((b) => b.sha256 === ref.sha256);
      const p2pAvailable =
        this.p2pAssets?.background?.sha256 === ref.sha256 ||
        Object.values(this.p2pAssets?.backgroundFiles ?? {}).some((b) => b.sha256 === ref.sha256);
      const blob = await this.fetchAssetBlobPreferP2p(code, ref.sha256, {
        r2Available: r2Available || !p2pAvailable,
        p2pAvailable,
      });
      this.appliedBackgroundSha = ref.sha256;
      return blob;
    } catch {
      return null;
    }
  }

  /** 将本地单个新导入的自定义采样上传至直播临时 R2（并登记进本地 P2P 池），返回 LiveAssetRef 供 op 附带。 */
  async uploadSingleEmbeddedSample(filename: string, blob: Blob): Promise<LiveAssetRef | undefined> {
    const staged = await this.prepareEmbeddedSample(filename, blob, () => true);
    staged?.publish(true);
    return staged?.ref;
  }

  /** Upload by content hash first. Only the committed history step may change the filename binding. */
  async prepareEmbeddedSample(filename: string, blob: Blob, owns: () => boolean) {
    const { code } = this.ui;
    const epoch = this.sessionEpoch;
    const mapId = this.mapId;
    const token = this.editToken;
    const current = () => this.isActive && this.canEdit && this.sessionEpoch === epoch &&
      this.ui.code === code && this.mapId === mapId;
    if (!code || !current() || !owns()) return;
    const key = filename.toLowerCase();
    const previous = this.uploadedAssetRefs.get(key) ?? this.currentAssets.embeddedSamples[key];
    try {
      const sha256 = await sha256Blob(blob);
      if (!current() || !owns()) return;
      const { missing } = await checkLiveBlobs(code, [sha256], token);
      if (!current() || !owns()) return;
      if (missing.includes(sha256)) {
        await runWithTransientRetry(() => {
          if (!current() || !owns()) throw new Error('直播工程已切换');
          return uploadLiveBlob(code, sha256, blob, token);
        });
        if (!current() || !owns()) return;
      }
      const ref: LiveAssetRef = { filename, sha256, size: blob.size, contentType: blob.type || undefined };
      const publish = (forward: boolean) => {
        if (!current()) return;
        if (forward) {
          this.localAssetBlobs.set(sha256, { blob, contentType: blob.type || 'application/octet-stream' });
          this.uploadedToR2Shas.add(sha256);
        }
        this.bindEmbeddedSample(key, forward ? ref : previous);
        if (this.localFullManifest) this.broadcastP2pManifest();
      };
      return { ref, publish };
    } catch {
      return undefined;
    }
  }

  /** 发送权威协同原子操作（仅在可编辑且已连接时发出）。 */
  sendLocalOp(op: LiveAtomicOp): void {
    if (!this.isActive || !this.canEdit) return;
    const entry = this.isHost ? this.unconfirmedHostSnapshot : null;
    const mapId = entry?.snapshot.mapId ?? this.currentMapId;
    if (!mapId) return;
    const opId = `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const frame = { type: 'op' as const, opId, mapId, op };
    const bytes = new TextEncoder().encode(JSON.stringify(frame)).byteLength;
    if (!isValidLiveOp(op) || !fitsLiveOpBytes(op, bytes)) {
      if (entry) {
        this.disconnectHostPreservingLocal('协同操作格式无效或超出容量限制，已断开协作并保留本地工程');
        return;
      }
      if (this.hostMapSnapshot?.mapId === this.currentMapId && this.callbacks.onReconciledBeatmap) {
        this.renderReconciledBeatmap(this.hostMapSnapshot);
      } else {
        this.requestAuthoritativeMap();
      }
      this.callbacks.onToast?.('error', '协同操作格式无效或超出容量限制，已取消本次编辑');
      return;
    }
    if (entry) {
      if (entry.queuedOps.length >= 256) {
        this.disconnectHostPreservingLocal('等待谱面确认时操作过多，已断开协作并保留本地工程');
        return;
      }
      entry.queuedOps.push(structuredClone(op));
      return;
    }
    this.pendingLocalOps.set(opId, { mapId, op: structuredClone(op) });
    // Don't discard the oldest op ID: its later rejection would be untraceable.
    if (!this.sendWs(frame) || this.pendingLocalOps.size > 256) this.requestAuthoritativeMap();
  }

  /** A fresh welcome also works with deployed Workers that omit authoritativeMap or opId. */
  private requestAuthoritativeMap(): void {
    if (this.ui.phase === 'reconnecting') return;
    this.awaitingAuthoritativeMap = true;
    const socket = this.ws;
    this.ws = null;
    this.stopHeartbeat();
    socket?.close(4000, 'resync');
    this.scheduleReconnect(this.isHost);
  }

  /** 更新并发送本地光标/时间/选区状态（主播/协作者高频，只读观众分层降频且静止跟随免发）。 */
  updateLocalPresence(
    patch: Partial<{
      timeMs: number;
      isPlaying: boolean;
      rate: number;
      area: 'playfield' | 'timeline' | null;
      cursor: { x: number; y: number } | null;
      selectedIds: string[];
    }>,
    force = false,
  ): void {
    if (!this.isActive || !this.ui.self) return;
    let important = force;
    if (patch.isPlaying !== undefined && patch.isPlaying !== this.lastLocalState.isPlaying) important = true;
    if (patch.rate !== undefined && patch.rate !== this.lastLocalState.rate) important = true;
    if (patch.area !== undefined && patch.area !== this.lastLocalState.area) important = true;
    if (patch.selectedIds !== undefined) {
      const prev = this.lastLocalState.selectedIds;
      if (prev.length !== patch.selectedIds.length || prev.some((id, i) => id !== patch.selectedIds![i])) {
        important = true;
      }
    }
    Object.assign(this.lastLocalState, patch);

    const highPriority = this.isHighPrioritySender();
    const roundedCursor = this.lastLocalState.cursor
      ? { x: Math.round(this.lastLocalState.cursor.x * 10) / 10, y: Math.round(this.lastLocalState.cursor.y * 10) / 10 }
      : null;
    const selectedIds = this.lastLocalState.selectedIds.slice(0, 64);

    // 只读观众分层降频与静止跟随免发：防止跟随播放时的逐帧 timeMs 触发 O(N^2) 消息风暴。
    let viewerKey: string | null = null;
    if (!highPriority) {
      if (
        !important &&
        this.ui.followClientId !== null &&
        patch.cursor === undefined &&
        patch.area === undefined &&
        patch.selectedIds === undefined
      ) {
        return;
      }
      viewerKey = `${this.lastLocalState.area ?? ''}|${roundedCursor ? `${roundedCursor.x},${roundedCursor.y}` : ''}|${this.ui.followClientId ?? ''}|${this.ui.viewingDifficultyId ?? ''}|${selectedIds.join(',')}`;
      if (!important && viewerKey === this.lastSentViewerPresenceKey && (this.ui.followClientId !== null || patch.timeMs === undefined)) {
        return;
      }
    }

    const now = performance.now();
    const minInterval = highPriority
      ? this.hasFastChannel()
        ? RTC_CURSOR_INTERVAL_MS
        : WS_CURSOR_INTERVAL_MS
      : VIEWER_PRESENCE_INTERVAL_MS;
    if (!important && now - this.lastPresenceSentAt < minInterval) return;
    this.lastPresenceSentAt = now;
    if (viewerKey !== null) this.lastSentViewerPresenceKey = viewerKey;

    this.sendEphemeral(
      {
        kind: 'presence',
        from: this.ui.self.clientId,
        timeMs: Math.round(this.lastLocalState.timeMs),
        isPlaying: this.lastLocalState.isPlaying,
        rate: this.lastLocalState.rate,
        followClientId: this.ui.followClientId,
        ...(this.ui.viewingDifficultyId !== null ? { difficultyId: this.ui.viewingDifficultyId } : {}),
        area: this.lastLocalState.area,
        cursor: roundedCursor,
        selectedIds,
      },
      important,
    );
  }

  /** 广播拖拽 / 旋转缩放实时预览（null 表示结束）。 */
  sendLocalPreview(objects: HitObject[] | null): void {
    if (!this.isActive || !this.canEdit || !this.ui.self || !this.currentMapId) return;
    const now = performance.now();
    const minInterval = this.hasFastChannel() ? RTC_PREVIEW_INTERVAL_MS : WS_PREVIEW_INTERVAL_MS;
    if (objects !== null && now - this.lastPreviewSentAt < minInterval) return;
    this.lastPreviewSentAt = now;
    this.sendEphemeral(
      {
        kind: 'preview',
        from: this.ui.self.clientId,
        mapId: this.currentMapId,
        objects: objects ? objects.slice(0, 40) : null,
      },
      objects === null,
    );
  }

  /** 画笔落笔 / 移动 / 抬笔（本地 0ms 即时渲染 + 批量流式同步）。 */
  startBrushStroke(x: number, y: number, timeMs: number): string | null {
    if (!this.isActive || !this.ui.self || !this.canDraw) return null;
    const strokeId = `s_${this.ui.self.clientId}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const px = Math.round(x * 10) / 10;
    const py = Math.round(y * 10) / 10;
    const now = performance.now();
    const stroke: LiveBrushStroke = {
      strokeId,
      from: this.ui.self.clientId,
      color: this.ui.self.color,
      timeMs: Math.round(timeMs),
      points: [[px, py]],
      finishedAt: null,
      updatedAt: now,
    };
    this.strokesMap.set(strokeId, stroke);
    this.bumpOverlay();
    this.sendEphemeral(
      {
        kind: 'brush',
        from: this.ui.self.clientId,
        strokeId,
        phase: 'start',
        timeMs: stroke.timeMs,
        color: stroke.color,
        points: [[px, py]],
      },
      true,
    );
    this.pendingBrush = { strokeId, timeMs: stroke.timeMs, color: stroke.color, points: [] };
    return strokeId;
  }

  appendBrushPoint(strokeId: string, x: number, y: number): void {
    const stroke = this.strokesMap.get(strokeId);
    if (!stroke || stroke.finishedAt !== null) return;
    const px = Math.round(x * 10) / 10;
    const py = Math.round(y * 10) / 10;
    const last = stroke.points[stroke.points.length - 1];
    if (last && Math.hypot(px - last[0], py - last[1]) < 1.8) return;
    if (stroke.points.length >= 600) return;
    stroke.points.push([px, py]);
    stroke.updatedAt = performance.now();
    this.bumpOverlay();

    if (this.pendingBrush && this.pendingBrush.strokeId === strokeId) {
      this.pendingBrush.points.push([px, py]);
      const interval = this.hasFastChannel() ? RTC_BRUSH_INTERVAL_MS : WS_BRUSH_INTERVAL_MS;
      if (performance.now() - this.lastBrushFlushAt >= interval || this.pendingBrush.points.length >= 12) {
        this.flushPendingBrush('move');
      } else if (this.brushFlushTimer === null) {
        this.brushFlushTimer = window.setTimeout(() => {
          this.brushFlushTimer = null;
          this.flushPendingBrush('move');
        }, interval);
      }
    }
  }

  endBrushStroke(strokeId: string): void {
    const stroke = this.strokesMap.get(strokeId);
    if (stroke && stroke.finishedAt === null) {
      stroke.finishedAt = performance.now();
      stroke.updatedAt = stroke.finishedAt;
      this.bumpOverlay();
    }
    if (this.brushFlushTimer !== null) {
      window.clearTimeout(this.brushFlushTimer);
      this.brushFlushTimer = null;
    }
    if (this.pendingBrush && this.pendingBrush.strokeId === strokeId) {
      this.flushPendingBrush('end');
      this.pendingBrush = null;
    } else if (this.ui.self && stroke) {
      this.sendEphemeral(
        {
          kind: 'brush',
          from: this.ui.self.clientId,
          strokeId,
          phase: 'end',
          timeMs: stroke.timeMs,
          color: stroke.color,
          points: [],
        },
        true,
      );
    }
  }

  setPenActive(active: boolean): void {
    if (!this.isActive) return;
    if (active && !this.canDraw) {
      this.callbacks.onToast?.(
        'info',
        this.isViewingOtherDifficulty ? '正在查看其他难度，切回主播当前难度后可使用画笔' : '主播已暂停观众画笔',
      );
      return;
    }
    if (this.ui.penActive === active) return;
    this.emitUi({ penActive: active });
  }

  togglePen(): void {
    this.setPenActive(!this.ui.penActive);
  }

  setFollow(clientId: string | null): void {
    if (!this.isActive || clientId === this.ui.self?.clientId) clientId = null;
    if (clientId && !this.isHost && this.isViewingOtherDifficulty) {
      const targetDiff = this.cursorsMap.get(clientId)?.difficultyId ?? this.ui.hostDifficultyId;
      if (targetDiff === this.ui.hostDifficultyId) {
        this.callbacks.onReturnToHostDifficulty?.();
      }
    }
    if (this.ui.followClientId === clientId) return;
    this.emitUi({ followClientId: clientId });
    this.updateLocalPresence({}, true);
    if (clientId) {
      const target = this.cursorsMap.get(clientId);
      if (target) {
        const audioOk = this.callbacks.onFollowPlaybackSync(target.timeMs, target.isPlaying, target.rate);
        if (!audioOk) this.emitUi({ audioUnlockNeeded: true });
      }
    }
  }

  breakFollow(): void {
    if (this.ui.followClientId !== null) {
      this.emitUi({ followClientId: null });
      this.updateLocalPresence({}, true);
    }
  }

  clearAudioUnlockNeeded(): void {
    if (this.ui.audioUnlockNeeded) {
      this.emitUi({ audioUnlockNeeded: false });
      if (this.ui.followClientId) {
        const target = this.cursorsMap.get(this.ui.followClientId);
        if (target) this.callbacks.onFollowPlaybackSync(target.timeMs, target.isPlaying, target.rate);
      }
    }
  }

  setParticipantEdit(targetClientId: string, canEdit: boolean): void {
    if (!this.isHost) return;
    this.sendWs({ type: 'set-permissions', targetClientId, canEdit });
  }

  setAllowAllEdit(allowAllEdit: boolean): void {
    if (!this.isHost) return;
    this.sendWs({ type: 'set-permissions', allowAllEdit });
  }

  setAllowViewerDraw(allowViewerDraw: boolean): void {
    if (!this.isHost) return;
    this.sendWs({ type: 'set-permissions', allowViewerDraw });
  }

  setAllowViewerChat(allowViewerChat: boolean): void {
    if (!this.isHost) return;
    this.sendWs({ type: 'set-permissions', allowViewerChat });
  }

  /** 发送直播聊天消息：本地乐观上屏并经可靠 WS 发送，收到服务端广播时按 clientMsgId 原位合并去重。 */
  sendChatMessage(
    rawText: string,
  ): { ok: true; message: LiveChatUiMessage } | { ok: false; reason: string } {
    if (!this.isActive || !this.ui.self) {
      return { ok: false, reason: '尚未加入直播间' };
    }
    if (this.ui.phase !== 'connected' || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return { ok: false, reason: '直播连接中，请稍后再发送' };
    }
    if (!this.canChat) {
      return { ok: false, reason: '主播已暂停观众发言' };
    }
    const text = sanitizeLiveChatText(rawText);
    if (!text) {
      return { ok: false, reason: '' };
    }
    const now = performance.now();
    if (now - this.lastChatSentAt < LIVE_CHAT_COOLDOWN_MS) {
      return { ok: false, reason: '发言太快了，请稍等片刻' };
    }
    this.lastChatSentAt = now;

    const clientMsgId = `chat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const optimistic: LiveChatUiMessage = {
      id: clientMsgId,
      clientMsgId,
      from: this.ui.self.clientId,
      username: this.ui.self.username,
      color: this.ui.self.color,
      isHost: this.ui.self.isHost,
      text,
      sentAt: Date.now(),
      pending: true,
    };
    this.setChatMessages(appendOptimisticChatMessage(this.chatMessages, optimistic));
    this.sendWs({ type: 'chat', clientMsgId, text });
    return { ok: true, message: optimistic };
  }

  renameGuest(name: string): void {
    if (!this.ui.self?.isGuest) return;
    const clean = sanitizeLiveUsername(name, this.ui.self.username);
    saveGuestName(clean);
    this.sendWs({ type: 'rename', username: clean });
  }

  dispose(): void {
    this.teardownConnections(true);
    this.clearChatMessages();
    this.listeners.clear();
    this.chatListeners.clear();
  }

  // ---- 内部网络与状态同步 ----

  private isHighPrioritySender(): boolean {
    return this.isHost || this.canEdit;
  }

  private hasFastChannel(): boolean {
    return Boolean(this.rtc && this.rtc.hasOpenPeer());
  }

  private isRtcConnectedToHost(): boolean {
    if (this.isHost || !this.rtc) return false;
    const hostId = this.ui.room?.hostClientId ?? null;
    return hostId !== null && this.rtc.isPeerOpen(hostId);
  }

  private shouldSendHostWsEphemeral(kind: LiveEphemeralMessage['kind'], now: number): boolean {
    if (kind === 'presence') {
      if (now - this.lastWsPresenceSentAt < WS_CURSOR_INTERVAL_MS) return false;
      this.lastWsPresenceSentAt = now;
      return true;
    }
    if (kind === 'preview') {
      if (now - this.lastWsPreviewSentAt < WS_PREVIEW_INTERVAL_MS) return false;
      this.lastWsPreviewSentAt = now;
      return true;
    }
    // brush move 是增量点序列，丢弃会导致回退观众笔迹断裂，直接放行。
    return true;
  }

  private flushPendingBrush(phase: 'move' | 'end'): void {
    const pending = this.pendingBrush;
    if (!pending || !this.ui.self) return;
    const points = pending.points.splice(0, 48);
    if (phase === 'move' && points.length === 0) return;
    this.lastBrushFlushAt = performance.now();
    this.sendEphemeral(
      {
        kind: 'brush',
        from: this.ui.self.clientId,
        strokeId: pending.strokeId,
        phase,
        timeMs: pending.timeMs,
        color: pending.color,
        points,
      },
      phase === 'end',
    );
  }

  private sendWs(msg: LiveClientToServerMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  private sendEphemeral(payload: LiveEphemeralMessage, forceWsFallbackIfNeeded = false): void {
    if (!this.ui.self) return;
    if (this.isHost) {
      const { sentPeerIds } = this.rtc ? this.rtc.broadcast(payload) : { sentPeerIds: new Set<string>() };
      const otherViewers = this.ui.participants.filter((p) => !p.isHost);
      const anyNotOnRtc = otherViewers.some((p) => !sentPeerIds.has(p.clientId));
      // 快通道 RTC 与慢通道 DO WS 独立节流：1 人回退绝不拖垮已直连观众，同时保护 DO 额度。
      if (anyNotOnRtc || (forceWsFallbackIfNeeded && payload.kind === 'presence')) {
        const now = performance.now();
        if (forceWsFallbackIfNeeded || this.shouldSendHostWsEphemeral(payload.kind, now)) {
          if (payload.kind === 'presence') this.lastWsPresenceSentAt = now;
          else if (payload.kind === 'preview') this.lastWsPreviewSentAt = now;
          this.sendWs({ type: 'ephemeral', payload });
        }
      }
      return;
    }
    // 观众端：优先经与主播的 WebRTC DataChannel 发送，未通则自动走 DO WS 回退。
    const hostId = this.ui.room?.hostClientId ?? null;
    if (hostId && this.rtc?.sendTo(hostId, payload)) {
      return;
    }
    this.sendWs({ type: 'ephemeral', payload });
  }

  private openWebSocket(wsUrl: string, isHost: boolean): void {
    // Older Workers ignore the optional capability. Older peers only parse 5k rows per op.
    const url = new URL(wsUrl);
    url.searchParams.set('fullTiming', '1');
    url.searchParams.set('libraryPipe', '1');
    const ws = new WebSocket(url.href);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.reconnectAttempts = 0;
      this.startHeartbeat();
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws || typeof event.data !== 'string') return;
      let msg: LiveServerToClientMessage;
      try {
        msg = JSON.parse(event.data) as LiveServerToClientMessage;
      } catch {
        return;
      }
      try {
        this.handleServerMessage(msg);
      } catch (err) {
        if (import.meta.env.DEV) console.warn('[liveSession] handleServerMessage failed', err);
      }
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.stopHeartbeat();
      this.ws = null;
      if (this.ui.phase === 'idle' || this.ui.phase === 'closed') return;
      if (ev.code === LIVE_WS_CLOSE_REPLACED || ev.reason === 'replaced' || ev.reason === 'host-reconnected') {
        this.handleRoomClosed('replaced');
        return;
      }
      this.scheduleReconnect(isHost);
    };

    ws.onerror = () => {
      // onclose 会接手重连逻辑。
    };
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      this.sendWs({ type: 'ping', t: Date.now() });
    }, HEARTBEAT_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(isHost: boolean): void {
    // Neither confirmation nor timeout belongs to the next socket. Wait for welcome.
    const entry = this.unconfirmedHostSnapshot;
    if (entry?.confirmationTimer != null) {
      clearTimeout(entry.confirmationTimer);
      entry.confirmationTimer = null;
    }
    const code = this.ui.code;
    const epoch = this.sessionEpoch;
    if (!code) return;
    if (this.reconnectAttempts >= 6) {
      this.teardownConnections(false);
      this.emitUi({ phase: 'closed', closedReason: 'disconnected', error: '直播连接已断开' });
      this.callbacks.onReadOnlyChange(false);
      return;
    }
    this.reconnectAttempts++;
    this.emitUi({ phase: 'reconnecting' });
    this.callbacks.onReadOnlyChange(true);
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const delay = Math.min(8000, 800 * Math.pow(1.6, this.reconnectAttempts - 1));
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (epoch !== this.sessionEpoch) return;
      void (async () => {
        try {
          const ticket = await requestLiveTicket(
            code,
            this.ui.self?.isGuest ? this.ui.self.username : undefined,
            undefined,
            getOrCreateGuestId(),
          );
          if (epoch !== this.sessionEpoch || this.ui.code !== code || this.ui.phase === 'idle' || this.ui.phase === 'closed') {
            return;
          }
          if (ticket.iceServers) this.iceServers = ticket.iceServers;
          this.openWebSocket(ticket.wsUrl, isHost);
        } catch {
          if (epoch === this.sessionEpoch && this.ui.code === code && this.ui.phase === 'reconnecting') {
            this.scheduleReconnect(isHost);
          }
        }
      })();
    }, delay);
  }

  private resetRtcMesh(): void {
    this.rejectAllPendingP2pTransfers(new Error('P2P 资源通道已关闭'));
    this.p2pSendChains.clear();
    this.p2pQueuedShasByPeer.clear();
    this.activeP2pUploads = 0;
    this.rtc?.dispose();
    this.rtc = null;
    for (const wake of this.waitingP2pDownloads) wake();
  }

  private initRtcMesh(self: LiveParticipant, participants: readonly LiveParticipant[]): void {
    this.resetRtcMesh();
    this.rtc = new LiveRtcMesh({
      isHost: self.isHost,
      selfClientId: self.clientId,
      iceServers: this.iceServers,
      sendSignal: (to, signal) => this.sendWs({ type: 'rtc-signal', to, signal }),
      onMessage: (fromPeerId, payload) => {
        if (self.isHost) {
          // 主播收到某观众的 P2P 临时消息 -> 校验边界后本地消费并转发给其余 P2P 观众。
          if (payload.kind === 'brush') {
            if (!this.ui.room?.allowViewerDraw) return;
            if (!Array.isArray(payload.points) || payload.points.length > 64) return;
          }
          const sender = this.ui.participants.find((p) => p.clientId === fromPeerId);
          if (payload.kind === 'preview') {
            if (!sender?.canEdit) return;
            if (
              payload.objects !== null &&
              (!Array.isArray(payload.objects) ||
                payload.objects.length > 2000 ||
                !payload.objects.every((obj) => isValidLiveHitObject(obj)))
            ) {
              return;
            }
          }
          if (payload.kind === 'presence' && Array.isArray(payload.selectedIds) && payload.selectedIds.length > 2000) {
            return;
          }
          const prevCursor = payload.kind === 'presence' ? this.cursorsMap.get(fromPeerId) : undefined;
          const presenceStateChanged =
            payload.kind === 'presence' &&
            (!prevCursor ||
              prevCursor.isPlaying !== payload.isPlaying ||
              prevCursor.rate !== payload.rate ||
              prevCursor.area !== payload.area);
          const stamped: LiveEphemeralMessage =
            payload.kind === 'brush' && sender
              ? { ...payload, from: fromPeerId, color: sender.color }
              : { ...payload, from: fromPeerId };
          this.applyEphemeral(stamped);
          this.rtc?.broadcast(stamped, fromPeerId);
          // 如有未连上 WebRTC 的回退观众，则按发送方独立节流经 DO WS 兜底，避免多人转发冲爆 WS。
          const hasFallbackPeers = this.ui.participants.some(
            (p) => !p.isHost && p.clientId !== fromPeerId && !this.rtc?.isPeerOpen(p.clientId),
          );
          if (hasFallbackPeers) {
            const now = performance.now();
            if (stamped.kind === 'presence') {
              const lastRelay = this.lastWsRelayPresenceByPeer.get(fromPeerId) ?? 0;
              if (presenceStateChanged || now - lastRelay >= WS_RELAY_VIEWER_PRESENCE_INTERVAL_MS) {
                this.lastWsRelayPresenceByPeer.set(fromPeerId, now);
                this.sendWs({ type: 'ephemeral', payload: stamped });
              }
            } else if (stamped.kind === 'preview') {
              if (stamped.objects === null || this.shouldSendHostWsEphemeral('preview', now)) {
                if (stamped.objects === null) this.lastWsPreviewSentAt = now;
                this.sendWs({ type: 'ephemeral', payload: stamped });
              }
            } else {
              this.sendWs({ type: 'ephemeral', payload: stamped });
            }
          }
          return;
        }
        // 观众仅接收主播中继过来的临时消息，防止同房其他观众直连伪造。
        const hostClientId = this.ui.room?.hostClientId;
        if (!hostClientId || fromPeerId !== hostClientId) return;
        if (payload.from === self.clientId) return;
        this.applyEphemeral(payload);
      },
      onPeerStateChange: (openIds) => {
        this.emitUi({ rtcOpenCount: openIds.size });
      },
      onAssetPeerStateChange: (openAssetIds) => {
        if (self.isHost) {
          for (const peerId of openAssetIds) {
            this.sendP2pManifestToPeer(peerId);
          }
          return;
        }
        const hostId = this.ui.room?.hostClientId ?? null;
        if (!hostId || !openAssetIds.has(hostId)) {
          this.rejectAllPendingP2pTransfers(new Error('P2P 资源通道已关闭'));
        }
      },
      onAssetControl: (fromPeerId, payload) => {
        this.handleP2pAssetControl(fromPeerId, payload);
      },
      onAssetBinary: (fromPeerId, data) => {
        this.handleP2pAssetBinary(fromPeerId, data);
      },
    });
    if (self.isHost) {
      for (const p of participants) {
        if (!p.isHost && p.clientId !== self.clientId) this.rtc.connectToViewer(p.clientId);
      }
    }
  }

  private async restoreMirrorSample(mapId: string, key: string, sha: string): Promise<void> {
    const name = `sample:${key}`;
    const version = this.sampleVersions.get(key) ?? 0;
    (this.currentAssets.mirrorHashes ??= {})[name] = sha;
    const mirror = this.hostPublishedMirror;
    if (this.isHost && mirror?.mapId === mapId) {
      mirror.mirrorHashes[name] = sha;
      mirror.versions = new Map(mirror.versions).set(key, version);
      // Only the matching original task may serve future viewer fallback requests.
      const local = this.hostLocalAssets;
      const task = local?.tasks.find(t => t.role === 'sample' && t.filename.toLowerCase() === key && t.sha256 === sha);
      if (local?.mapId === mapId && task) {
        local.snapshotSampleVersions = new Map(local.snapshotSampleVersions).set(key, version);
        if (this.localFullManifest) this.registerTaskIntoManifest(this.localFullManifest, task, false);
      }
    }

    const owns = () => this.currentMapId === mapId && (this.sampleVersions.get(key) ?? 0) === version &&
      !this.currentAssets.embeddedSamples[key] && this.currentAssets.mirrorHashes?.[name] === sha;
    let filename = this.mirrorSampleFilenames.get(key) ?? key;
    let blob = this.localAssetBlobs.get(sha)?.blob ?? this.downloadedBlobs.get(sha);
    const archive = this.activeMirrorArchive;
    if (!blob && archive) {
      const entry = Object.keys(archive.entries).find(path => path.toLowerCase() === key);
      if (entry) {
        const candidate = new Blob([archive.entries[entry].slice()], { type: mimeTypeForMediaName(entry) });
        if (await sha256Blob(candidate).catch(() => null) === sha) {
          filename = entry;
          blob = candidate;
        }
      }
    }
    if (!owns() || this.appliedEmbeddedShas.get(key) === sha) return;
    if (blob) {
      this.appliedMirrorSamples.add(key);
      this.markEmbeddedSampleApplied(key, sha);
      this.callbacks.onRemoteEmbeddedSample(filename, blob, owns);
      return;
    }
    const hostId = this.ui.room?.hostClientId;
    const setId = this.currentAssets.mirrorSetId ?? this.activeMirrorSetId;
    if (!this.isHost && hostId && !(setId && this.inFlightMirrorArchives.has(setId))) {
      this.sendWs({ type: 'rtc-signal', to: hostId, signal: { kind: 'asset-fallback', mapId, missingHashes: [sha] } });
    }
  }

  // A welcome has no op IDs. Capture pending uploads before replacing the bindings
  // so a removed filename still has its original casing and optimistic hash.
  private rejectMissingPendingSamples(mapId: string, assets: LiveAssetManifest): Set<string> {
    const missing = new Set<string>();
    const pending: LiveAssetManifest = { audio: null, background: null, embeddedSamples: {} };
    for (const entry of this.pendingLocalOps.values()) {
      if (entry.mapId === mapId) applyLiveOpAssetsToManifest(pending, entry.op);
    }
    for (const [key, ref] of Object.entries(pending.embeddedSamples)) {
      if (assets.embeddedSamples[key] || assets.mirrorHashes?.[`sample:${key}`]) continue;
      const current = this.uploadedAssetRefs.get(key) ?? this.currentAssets.embeddedSamples[key];
      if (current && current.sha256 !== ref.sha256) continue;
      if (current) missing.add(key);
      this.callbacks.onRejectedEmbeddedSample?.(ref.filename, ref.sha256);
    }
    return missing;
  }

  private renderReconciledBeatmap(confirmed: LiveMapSnapshot, manifestChanged = false): void {
    const pending = [...this.pendingLocalOps.values()].filter(entry => entry.mapId === confirmed.mapId);
    this.reconciling = pending.length > 0;
    if (this.isViewingOtherDifficulty) return;
    const projected = structuredClone(confirmed);
    if (this.isHost && confirmed.mapId === this.currentMapId) {
      this.mergeCurrentHostUploadsIntoManifest(projected.assets, false);
    }
    for (const entry of pending) applyLiveOpToData(projected.beatmap, projected.assets, entry.op);
    this.callbacks.onReconciledBeatmap?.(projected.beatmap);

    // Replay the same pending edits over the confirmed filename bindings as over the model.
    const samples = projected.assets.embeddedSamples;
    const keys = new Set([
      ...Object.keys(this.currentAssets.embeddedSamples), ...this.uploadedAssetRefs.keys(), ...Object.keys(samples),
    ]);
    for (const key of keys) {
      if (!isSafeLiveRecordKey(key)) continue;
      const next = samples[key];
      const uploaded = this.uploadedAssetRefs.get(key);
      if (this.currentAssets.embeddedSamples[key]?.sha256 === next?.sha256 &&
          (!uploaded || uploaded.sha256 === next?.sha256)) continue;
      if (this.localFullManifest && this.localFullManifest.embeddedSamples[key]?.sha256 !== next?.sha256) {
        manifestChanged = true;
      }
      const prev = uploaded ?? this.currentAssets.embeddedSamples[key];
      this.bindEmbeddedSample(key, next);
      const mirrorSha = confirmed.assets.mirrorHashes?.[`sample:${key}`];
      if (!next && !mirrorSha) this.callbacks.onRejectedEmbeddedSample?.(prev?.filename ?? key, prev?.sha256);
      else if (!next && mirrorSha) void this.restoreMirrorSample(confirmed.mapId, key, mirrorSha);
      else if (next && this.ui.code) void this.downloadSingleSample(this.ui.code, next);
    }
    if (this.isHost && manifestChanged) this.broadcastP2pManifest();
  }

  private handleServerMessage(msg: LiveServerToClientMessage): void {
    switch (msg.type) {
      case 'welcome': {
        this.serverSupportsSnapshotAck = msg.snapshotAck === true;
        this.editToken = msg.editToken;
        if (msg.iceServers) this.iceServers = msg.iceServers;
        const followId = msg.self.isHost || this.isViewingOtherDifficulty ? null : msg.room.hostClientId;
        this.cursorsMap.clear();
        for (const p of msg.participants) {
          if (p.clientId === msg.self.clientId) continue;
          this.cursorsMap.set(p.clientId, {
            clientId: p.clientId,
            username: p.username,
            color: p.color,
            area: null,
            x: 256,
            y: 192,
            renderX: 256,
            renderY: 192,
            timeMs: p.timeMs,
            isPlaying: p.isPlaying,
            rate: p.rate,
            followClientId: p.followClientId,
            difficultyId: p.difficultyId ?? null,
            updatedAt: performance.now(),
          });
        }
        this.bumpOverlay();
        const sameChatRoom = this.chatRoomCode !== null && this.chatRoomCode === msg.code;
        this.chatRoomCode = msg.code;
        if (msg.chatHistory !== undefined || !sameChatRoom) {
          this.setChatMessages(mergeChatHistory(this.chatMessages, msg.chatHistory, sameChatRoom));
        }
        this.emitUi({
          phase: 'connected',
          code: msg.code,
          self: msg.self,
          room: msg.room,
          participants: msg.participants,
          followClientId: followId,
          error: null,
        });
        this.initRtcMesh(msg.self, msg.participants);

        const entry = msg.self.isHost ? this.unconfirmedHostSnapshot : null;
        if (entry) {
          if (msg.map?.mapId === entry.snapshot.mapId) {
            this.confirmUnconfirmedHostSnapshot(msg.map.rev);
          } else {
            this.clearUnconfirmedHostSnapshot();
            this.pendingHostSnapshot = {
              snapshot: entry.snapshot, assets: entry.assets, queuedOps: entry.queuedOps,
              snapshotSampleVersions: entry.snapshotSampleVersions,
            };
          }
        }
        // During collection a reconnect may still carry the previous map.
        if (msg.self.isHost && (this.pendingHostSnapshot || this.hostMapSwitchPending)) {
          this.flushHostSnapshot(msg.code);
        } else if (msg.self.isHost && this.currentMapId) {
          // Never hydrate the host as a viewer: that would detach the local project and media.
          // Ops flushed by this welcome were never in flight before the reconnect.
          // Project them over any collaborator changes since the initial revision.
          const previousRev = entry ? 1 : this.hostMapSnapshot?.rev ?? 0;
          const uncertain = !entry && this.pendingLocalOps.size > 0;
          const needsReconcile = this.awaitingAuthoritativeMap || uncertain || (msg.map?.rev ?? 0) > previousRev;
          if (!msg.map || msg.map.mapId !== this.currentMapId || msg.map.rev < previousRev ||
              (needsReconcile && !this.callbacks.onReconciledBeatmap)) {
            this.disconnectHostPreservingLocal('直播间谱面或版本已变化，已断开协作并保留本地工程');
            return;
          }
          const serverAssets = sanitizeLiveAssetManifestClient(msg.map.assets);
          if (needsReconcile) {
            // Welcome does not carry acknowledged op IDs. Replaying in-flight edits could duplicate them.
            const superseded = uncertain ? this.rejectMissingPendingSamples(msg.map.mapId, serverAssets) : new Set<string>();
            if (uncertain) this.pendingLocalOps.clear();
            // A missing echo is retryable. A changed server binding supersedes the snapshot upload.
            const prevConfirmedSamples = this.hostMapSnapshot?.assets.embeddedSamples ?? {};
            // A confirmed sample can still be hashing, with no task or local binding yet.
            for (const key of Object.keys(prevConfirmedSamples)) {
              if (!serverAssets.embeddedSamples[key]) superseded.add(key);
            }
            for (const [taskKey, entry] of this.hostUploadedTasks) {
              if (entry.task.role !== 'sample') continue;
              const key = entry.task.filename.toLowerCase();
              const serverSha = serverAssets.embeddedSamples[key]?.sha256;
              const prevSha = prevConfirmedSamples[key]?.sha256;
              if (serverSha !== prevSha && serverSha !== entry.task.sha256) {
                this.hostUploadedTasks.delete(taskKey);
                superseded.add(key);
              }
            }
            for (const key of superseded) this.invalidateEmbeddedSample(key);
            this.hostMapSnapshot = structuredClone(msg.map);
            this.hostMapSnapshot.assets = serverAssets;
            const previousSamples = this.currentAssets.embeddedSamples;
            this.currentAssets = structuredClone(this.hostMapSnapshot.assets);
            this.currentAssets.embeddedSamples = previousSamples;
            this.mergeCurrentHostUploadsIntoManifest(this.currentAssets);
            this.renderReconciledBeatmap(this.hostMapSnapshot, superseded.size > 0);
            if (uncertain) this.callbacks.onToast?.('warning', '断线前有未确认的编辑，已同步服务器版本，请核对改动');
          }
          // Asset announcements are echoed separately and do not advance the map revision.
          if (this.unpublishedAssetsMapId === this.currentMapId || this.hasUnreflectedHostUploads(serverAssets)) {
            this.publishHostUploads(this.currentMapId);
          } else {
            this.unpublishedAssetsMapId = null;
          }
        } else if (msg.map) {
          if (this.pendingLocalOps.size) this.callbacks.onToast?.('warning', '断线前有未确认的编辑，已同步服务器版本，请核对改动');
          this.applyIncomingMapSnapshot(msg.code, msg.map);
        }
        this.awaitingAuthoritativeMap = false;
        this.callbacks.onReadOnlyChange(!this.canEdit);
        this.updateLocalPresence({}, true);
        break;
      }

      case 'participant-joined': {
        const nextList = [...this.ui.participants.filter((p) => p.clientId !== msg.participant.clientId), msg.participant];
        this.emitUi({ participants: nextList });
        if (msg.participant.clientId !== this.ui.self?.clientId) {
          this.cursorsMap.set(msg.participant.clientId, {
            clientId: msg.participant.clientId,
            username: msg.participant.username,
            color: msg.participant.color,
            area: null,
            x: 256,
            y: 192,
            renderX: 256,
            renderY: 192,
            timeMs: msg.participant.timeMs,
            isPlaying: msg.participant.isPlaying,
            rate: msg.participant.rate,
            followClientId: msg.participant.followClientId,
            difficultyId: msg.participant.difficultyId ?? null,
            updatedAt: performance.now(),
          });
          this.bumpOverlay();
          if (this.isHost) {
            this.rtc?.connectToViewer(msg.participant.clientId);
            // 立即把主播当前位置发给新观众。
            this.updateLocalPresence({}, true);
          }
        }
        break;
      }

      case 'participant-left': {
        const nextList = this.ui.participants.filter((p) => p.clientId !== msg.clientId);
        this.cursorsMap.delete(msg.clientId);
        this.selectionsMap.delete(msg.clientId);
        this.previewsMap.delete(msg.clientId);
        this.lastWsRelayPresenceByPeer.delete(msg.clientId);
        this.rtc?.disconnectPeer(msg.clientId);
        this.bumpOverlay();
        this.emitUi({
          participants: nextList,
          followClientId: this.ui.followClientId === msg.clientId ? null : this.ui.followClientId,
        });
        break;
      }

      case 'participant-updated': {
        const nextList = this.ui.participants.map((p) =>
          p.clientId === msg.participant.clientId ? msg.participant : p,
        );
        const existingCursor = this.cursorsMap.get(msg.participant.clientId);
        if (existingCursor) {
          existingCursor.username = msg.participant.username;
          existingCursor.color = msg.participant.color;
          this.bumpOverlay();
        }
        const isSelf = msg.participant.clientId === this.ui.self?.clientId;
        this.emitUi({
          participants: nextList,
          ...(isSelf ? { self: msg.participant } : {}),
        });
        if (isSelf) {
          this.callbacks.onReadOnlyChange(!this.canEdit);
          this.callbacks.onToast?.(
            'info',
            msg.participant.canEdit
              ? this.isViewingOtherDifficulty
                ? '主播已授予你协同编辑权限（切回主播当前难度后生效）'
                : '主播已授予你协同编辑权限'
              : '你的编辑权限已恢复为只读观看',
          );
        }
        break;
      }

      case 'room-settings': {
        const prevDraw = this.ui.room?.allowViewerDraw ?? true;
        const prevChat = this.ui.room?.allowViewerChat ?? true;
        const nextChat = msg.room.allowViewerChat ?? true;
        const nextPen = !this.isHost && !msg.room.allowViewerDraw ? false : this.ui.penActive;
        const nextFollow =
          !this.isHost && msg.room.hostClientId && this.ui.followClientId === this.ui.room?.hostClientId
            ? msg.room.hostClientId
            : this.ui.followClientId;
        this.emitUi({ room: msg.room, penActive: nextPen, followClientId: nextFollow });
        if (!this.isHost && prevDraw !== msg.room.allowViewerDraw) {
          this.callbacks.onToast?.('info', msg.room.allowViewerDraw ? '主播已开放观众画笔' : '主播已关闭观众画笔');
        }
        if (!this.isHost && prevChat !== nextChat) {
          this.callbacks.onToast?.('info', nextChat ? '主播已开放观众发言' : '主播已暂停观众发言');
        }
        break;
      }

      case 'edit-token': {
        this.editToken = msg.editToken;
        break;
      }

      case 'map-snapshot-ack': {
        if (this.isHost && this.unconfirmedHostSnapshot?.snapshot.mapId === msg.mapId) {
          this.confirmUnconfirmedHostSnapshot(msg.rev);
        }
        break;
      }

      case 'map-snapshot': {
        if (!this.ui.code || (this.isHost && (this.hostMapSwitchPending || this.pendingHostSnapshot))) return;
        this.applyIncomingMapSnapshot(this.ui.code, msg.snapshot);
        break;
      }

      case 'assets-updated': {
        if (!this.ui.code || msg.mapId !== this.currentMapId) return;
        const prevMirrorSetId = this.activeMirrorSetId;
        const previousSamples = this.currentAssets.embeddedSamples;
        const previousHashes = this.currentAssets.mirrorHashes;
        const hashesChanged = JSON.stringify(msg.assets.mirrorHashes) !== JSON.stringify(previousHashes);
        this.currentAssets = structuredClone(msg.assets);
        if (!hashesChanged && previousHashes) this.currentAssets.mirrorHashes = previousHashes;
        if (this.isHost) {
          // An older echo can itself contain a sample replaced or deleted since the snapshot.
          for (const key of this.sampleVersions.keys()) {
            const ref = previousSamples[key];
            if (ref) this.currentAssets.embeddedSamples[key] = ref;
            else delete this.currentAssets.embeddedSamples[key];
            if (this.currentAssets.mirrorHashes) delete this.currentAssets.mirrorHashes[`sample:${key}`];
          }
          // A fill-only echo can be the first notice that the server kept another editor's binding.
          let changed = false;
          for (const [key, ref] of Object.entries(msg.assets.embeddedSamples)) {
            if (this.sampleVersions.has(key)) continue;
            const hostSha = this.hostUploadedTasks.get('sample:' + key)?.task.sha256 ??
              this.hostPublishedMirror?.mirrorHashes['sample:' + key];
            if (!hostSha || hostSha === ref.sha256) continue;
            this.bindEmbeddedSample(key, ref);
            void this.downloadSingleSample(this.ui.code, ref);
            changed = true;
          }
          if (changed && this.localFullManifest) this.broadcastP2pManifest();
          this.mergeCurrentHostUploadsIntoManifest(this.currentAssets);
          if (!this.hasUnreflectedHostUploads(msg.assets)) this.unpublishedAssetsMapId = null;
        }
        if (this.hostMapSnapshot && this.hostMapSnapshot.mapId === msg.mapId) {
          this.hostMapSnapshot.assets = structuredClone(msg.assets);
        }
        for (const entry of this.pendingLocalOps.values()) {
          if (entry.mapId === msg.mapId) applyLiveOpAssetsToManifest(this.currentAssets, entry.op);
        }
        const nextAvail = this.computeAvailableDifficultyIds();
        const incomingMirrorSetId = positiveSetId(msg.assets.mirrorSetId);
        const uiPatch: Partial<LiveUiSnapshot> = {};
        if (!sameStringList(this.ui.availableDifficultyIds, nextAvail)) {
          uiPatch.availableDifficultyIds = nextAvail;
        }
        if (incomingMirrorSetId && this.ui.mirrorSetId !== incomingMirrorSetId) {
          uiPatch.mirrorSetId = incomingMirrorSetId;
        }
        if (Object.keys(uiPatch).length > 0) this.emitUi(uiPatch);
        if (!this.isHost) {
          if (
            incomingMirrorSetId &&
            (incomingMirrorSetId !== prevMirrorSetId || hashesChanged) &&
            !this.failedMirrorSetIds.has(incomingMirrorSetId) &&
            this.hostMapSnapshot?.mapId === msg.mapId
          ) {
            void this.loadMirrorAssetsForSnapshot(this.ui.code, this.hostMapSnapshot, incomingMirrorSetId);
          }
          void this.syncRemoteAssets(this.ui.code, msg.mapId);
        }
        break;
      }

      case 'op': {
        // Legacy Workers can already relay edits while the confirmation timer is running.
        const entry = this.unconfirmedHostSnapshot;
        if (entry && msg.mapId === entry.snapshot.mapId) {
          if (entry.remoteOps.length >= 256) {
            this.disconnectHostPreservingLocal('等待谱面确认时操作过多，已断开协作并保留本地工程');
          } else {
            entry.remoteOps.push(msg);
          }
          return;
        }
        if (msg.mapId !== this.currentMapId || !isValidLiveOp(msg.op)) return;
        const confirmed = this.hostMapSnapshot;
        if (confirmed?.mapId === msg.mapId) {
          if (msg.rev <= confirmed.rev) return;
          if (msg.rev !== confirmed.rev + 1) {
            this.requestAuthoritativeMap();
            return;
          }
          applyLiveOpToData(confirmed.beatmap, confirmed.assets, msg.op);
          confirmed.rev = msg.rev;
        }
        const ownEcho = msg.actorId === this.ui.self?.clientId && this.pendingLocalOps.delete(msg.opId);
        // Disjoint writes commute. Preserve undo history unless we need to replay server order.
        const hasConflict = !ownEcho && !this.reconciling && this.pendingLocalOps.size > 0 &&
          [...this.pendingLocalOps.values()].some(entry => liveOpsConflict(entry.op, msg.op));
        const reconcile = this.reconciling || hasConflict;
        if (reconcile && confirmed?.mapId === msg.mapId && this.callbacks.onReconciledBeatmap) {
          this.renderReconciledBeatmap(confirmed);
          // Only the active difficulty was projected. Other difficulties still share sample downloads.
          if (!this.isViewingOtherDifficulty) return;
        } else if (ownEcho && !reconcile) {
          return;
        } else if (!this.isViewingOtherDifficulty) {
          this.callbacks.onRemoteOp(msg.op, msg.actorId, msg.rev);
          this.reconciling = reconcile && this.pendingLocalOps.size > 0;
        }
        const opAssets: LiveAssetRef[] = [];
        collectOpEmbeddedAssets(msg.op, opAssets);
        if (opAssets.length > 0 && this.ui.code) {
          for (const asset of opAssets) {
            const key = asset.filename.toLowerCase();
            if (!isSafeLiveRecordKey(key)) continue;
            this.bindEmbeddedSample(key, asset);
            void this.downloadSingleSample(this.ui.code, asset);
          }
          if (this.isHost && this.localFullManifest) this.broadcastP2pManifest();
        }
        break;
      }

      case 'chat': {
        if (!isValidLiveChatMessage(msg.message)) break;
        this.setChatMessages(reconcileIncomingChatMessage(this.chatMessages, msg.message));
        break;
      }

      case 'rtc-signal': {
        const hostId = this.ui.room?.hostClientId;
        if (!this.isHost && (!hostId || msg.from !== hostId)) break;
        if (msg.signal.kind === 'asset-fallback') {
          this.handleHostAssetFallback(msg.signal.mapId, msg.signal.missingSamples, msg.signal.missingHashes);
          break;
        }
        this.rtc?.handleSignal(msg.from, msg.signal);
        break;
      }

      case 'ephemeral': {
        if (msg.payload.from === this.ui.self?.clientId) return;
        // 已与主播打通 WebRTC 的观众直接忽略 WS 重复副本（仅在播放状态/倍速变化兜底放行）。
        if (!this.isHost && this.isRtcConnectedToHost()) {
          if (msg.payload.kind === 'presence') {
            const existing = this.cursorsMap.get(msg.payload.from);
            const criticalChanged =
              !existing ||
              existing.isPlaying !== msg.payload.isPlaying ||
              existing.rate !== msg.payload.rate;
            if (!criticalChanged) return;
          } else {
            return;
          }
        }
        this.applyEphemeral(msg.payload);
        break;
      }

      case 'room-closed': {
        this.handleRoomClosed(msg.reason);
        break;
      }

      case 'error': {
        const entry = this.isHost ? this.unconfirmedHostSnapshot : null;
        const rejectedMap = msg.snapshotMapId && this.isHost &&
          (msg.snapshotMapId === entry?.snapshot.mapId || msg.snapshotMapId === this.currentMapId);
        if (rejectedMap || (entry && !msg.opId && !msg.clientMsgId && !msg.snapshotMapId)) {
          this.disconnectHostPreservingLocal(msg.message);
          return;
        }
        if (msg.opId && this.pendingLocalOps.delete(msg.opId)) {
          const recovery = msg.authoritativeMap;
          if (this.isHost && recovery && recovery.mapId !== this.currentMapId) {
            this.disconnectHostPreservingLocal(msg.message);
            return;
          }
          const confirmed = this.hostMapSnapshot;
          if (recovery && recovery.mapId === this.currentMapId && this.callbacks.onReconciledBeatmap) {
            // Never regress to a delayed error's older revision.
            this.hostMapSnapshot = confirmed?.mapId === recovery.mapId && confirmed.rev > recovery.rev
              ? confirmed : recovery;
            this.renderReconciledBeatmap(this.hostMapSnapshot);
          } else {
            if (confirmed?.mapId === this.currentMapId) this.renderReconciledBeatmap(confirmed);
            this.requestAuthoritativeMap();
          }
        } else if (!msg.opId && !msg.clientMsgId && !msg.snapshotMapId && this.pendingLocalOps.size) {
          // Cannot attribute a frame-level rejection to a particular optimistic edit.
          this.requestAuthoritativeMap();
        }
        if (msg.clientMsgId) {
          this.setChatMessages(removePendingChatMessage(this.chatMessages, msg.clientMsgId));
        }
        this.callbacks.onToast?.('error', msg.message);
        break;
      }

      case 'pong':
        break;
    }
  }

  private handleRoomClosed(reason: string): void {
    this.teardownConnections(false);
    const cachedIds = new Set<string>(this.mirrorDifficultyEntries.keys());
    for (const [id, ref] of Object.entries(this.currentAssets.difficulties ?? {})) {
      if (this.cachedDifficulties.has(ref.sha256) || this.downloadedBlobs.has(ref.sha256)) {
        cachedIds.add(id);
      }
    }
    for (const [id, ref] of Object.entries(this.p2pAssets?.difficulties ?? {})) {
      if (this.cachedDifficulties.has(ref.sha256) || this.downloadedBlobs.has(ref.sha256)) {
        cachedIds.add(id);
      }
    }
    const cachedDiffIds = [...cachedIds].sort();
    const isReplaced = reason === 'replaced';
    this.emitUi({
      phase: 'closed',
      closedReason: reason,
      error: isReplaced ? '已在其他页面或设备连接此直播间' : null,
      availableDifficultyIds: cachedDiffIds,
      uploadProgress: null,
      penActive: false,
      followClientId: null,
      rtcOpenCount: 0,
    });
    this.callbacks.onReadOnlyChange(false);
    const text = isReplaced
      ? '已在其他页面或设备连接此直播间，当前页面已断开'
      : reason === 'host-timeout'
        ? '主播掉线超时，直播已结束'
        : '主播已结束直播';
    this.callbacks.onToast?.(isReplaced ? 'warning' : 'info', text);
  }

  private applyEphemeral(payload: LiveEphemeralMessage): void {
    const participant = this.ui.participants.find((p) => p.clientId === payload.from);
    if (!participant) return;
    const now = performance.now();

    if (payload.kind === 'presence') {
      const existing = this.cursorsMap.get(payload.from);
      if (existing) {
        const areaChanged = existing.area !== payload.area;
        existing.username = participant.username;
        existing.color = participant.color;
        existing.timeMs = payload.timeMs;
        existing.isPlaying = payload.isPlaying;
        existing.rate = payload.rate;
        existing.followClientId = payload.followClientId;
        if (payload.difficultyId !== undefined) existing.difficultyId = payload.difficultyId;
        existing.area = payload.area;
        if (payload.cursor) {
          existing.x = payload.cursor.x;
          existing.y = payload.cursor.y;
          if (areaChanged) {
            existing.renderX = payload.cursor.x;
            existing.renderY = payload.cursor.y;
          }
        }
        existing.updatedAt = now;
      } else {
        const cx = payload.cursor?.x ?? 256;
        const cy = payload.cursor?.y ?? 192;
        this.cursorsMap.set(payload.from, {
          clientId: payload.from,
          username: participant.username,
          color: participant.color,
          area: payload.area,
          x: cx,
          y: cy,
          renderX: cx,
          renderY: cy,
          timeMs: payload.timeMs,
          isPlaying: payload.isPlaying,
          rate: payload.rate,
          followClientId: payload.followClientId,
          difficultyId: payload.difficultyId ?? null,
          updatedAt: now,
        });
      }

      // 更新选区高亮
      if (payload.selectedIds.length > 0) {
        this.selectionsMap.set(payload.from, {
          clientId: payload.from,
          username: participant.username,
          color: participant.color,
          ids: new Set(payload.selectedIds),
        });
      } else {
        this.selectionsMap.delete(payload.from);
      }

      // 若正在跟随此人，同步播放头 / 播放状态 / 倍速。
      if (this.ui.followClientId === payload.from) {
        const audioOk = this.callbacks.onFollowPlaybackSync(payload.timeMs, payload.isPlaying, payload.rate);
        if (!audioOk && !this.ui.audioUnlockNeeded) {
          this.emitUi({ audioUnlockNeeded: true });
        }
      }
      this.bumpOverlay();
      return;
    }

    if (payload.kind === 'preview') {
      if (!payload.objects || payload.objects.length === 0) {
        this.previewsMap.delete(payload.from);
      } else {
        this.previewsMap.set(payload.from, {
          clientId: payload.from,
          username: participant.username,
          color: participant.color,
          mapId: payload.mapId,
          objects: payload.objects,
          updatedAt: now,
        });
      }
      this.bumpOverlay();
      return;
    }

    if (payload.kind === 'brush') {
      if (typeof payload.strokeId !== 'string' || !Array.isArray(payload.points)) return;
      let stroke = this.strokesMap.get(payload.strokeId);
      if (!stroke) {
        if (this.strokesMap.size >= 120) {
          const oldest = this.strokesMap.keys().next().value;
          if (oldest) this.strokesMap.delete(oldest);
        }
        stroke = {
          strokeId: payload.strokeId,
          from: payload.from,
          color: participant.color,
          timeMs: Number.isFinite(payload.timeMs) ? payload.timeMs : 0,
          points: [],
          finishedAt: null,
          updatedAt: now,
        };
        this.strokesMap.set(payload.strokeId, stroke);
      }
      for (const pt of payload.points) {
        if (
          stroke.points.length < 600 &&
          Array.isArray(pt) &&
          pt.length === 2 &&
          typeof pt[0] === 'number' &&
          typeof pt[1] === 'number' &&
          Number.isFinite(pt[0]) &&
          Number.isFinite(pt[1])
        ) {
          stroke.points.push([pt[0], pt[1]]);
        }
      }
      stroke.updatedAt = now;
      if (payload.phase === 'end') stroke.finishedAt = now;
      this.bumpOverlay();
    }
  }

  /** 每帧由 Canvas 调用（多画布同帧幂等）：按真实 dt 做帧率无关的指数平滑插值，清理淡出笔迹与过期预览。 */
  private tickOverlay(now: number): boolean {
    const dt = this.lastOverlayTickAt > 0 ? now - this.lastOverlayTickAt : 16;
    if (this.lastOverlayTickAt > 0 && dt < 4) return this.lastOverlayAnimating;
    this.lastOverlayTickAt = now;
    const smooth = 1 - Math.exp(-Math.min(100, Math.max(4, dt)) / 38);
    let animating = false;
    for (const c of this.cursorsMap.values()) {
      if (c.isPlaying) animating = true;
      if (c.area !== null) {
        const dx = c.x - c.renderX;
        const dy = c.y - c.renderY;
        if (Math.abs(dx) > 0.25 || Math.abs(dy) > 0.25) {
          c.renderX += dx * smooth;
          c.renderY += dy * smooth;
          animating = true;
        } else {
          c.renderX = c.x;
          c.renderY = c.y;
        }
      }
    }
    for (const [id, prev] of this.previewsMap.entries()) {
      if (now - prev.updatedAt > 4000) {
        this.previewsMap.delete(id);
        this.bumpOverlay();
      } else {
        animating = true;
      }
    }
    for (const [id, stroke] of this.strokesMap.entries()) {
      const alpha = brushStrokeAlpha(stroke, now);
      if (alpha <= 0) {
        this.strokesMap.delete(id);
        this.bumpOverlay();
      } else if (stroke.finishedAt !== null) {
        const age = now - stroke.finishedAt;
        if (age >= LIVE_BRUSH_HOLD_MS || age < LIVE_BRUSH_HOLD_MS + LIVE_BRUSH_FADE_MS) {
          animating = true;
        }
      } else {
        animating = true;
      }
    }
    this.lastOverlayAnimating = animating;
    return animating;
  }

  private prepareHostSnapshot(
    snapshot: LiveMapSnapshot,
    localAssets: LiveLocalAssetsInput,
  ): { preparedSnapshot: LiveMapSnapshot; verifiedMirrorId: number | null } {
    const preparedSnapshot = structuredClone(snapshot);
    // Leave malformed input for the same rejection path as other snapshot validation errors.
    if (!preparedSnapshot.beatmap?.metadata) return { preparedSnapshot, verifiedMirrorId: null };
    const explicitSetId = positiveSetId(localAssets.mirrorSetId);
    const verifiedMirrorId = localAssets.mirrorVerified && explicitSetId !== null ? explicitSetId : null;
    if (explicitSetId || positiveSetId(snapshot.beatmap.metadata.beatmapSetId)) preparedSnapshot.assets.mirrorHashes = {};
    if (verifiedMirrorId !== null) {
      preparedSnapshot.assets = { ...preparedSnapshot.assets, mirrorSetId: verifiedMirrorId };
      if (!positiveSetId(preparedSnapshot.beatmap.metadata.beatmapSetId)) {
        preparedSnapshot.beatmap.metadata.beatmapSetId = verifiedMirrorId;
      }
    }
    return { preparedSnapshot, verifiedMirrorId };
  }

  private fitsHostSnapshotBytes(
    frame: { type: 'map-snapshot'; snapshot: LiveMapSnapshot }, input: LiveLocalAssetsInput,
  ): boolean {
    const encoder = new TextEncoder();
    const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;
    const frameBytes = bytes(frame);
    if (frameBytes > LIVE_MAX_SNAPSHOT_BYTES) return false;

    // The worker limits the initial frame, then the stored map without its envelope.
    const { snapshot } = frame;
    const envelopeBytes = bytes({ type: frame.type, snapshot: null }) - bytes(null);
    const budget = LIVE_MAX_SNAPSHOT_BYTES - frameBytes + envelopeBytes + bytes(snapshot.assets);
    const candidates = this.collectAssetCandidates(input);
    const mirror = positiveSetId(input.mirrorSetId) ?? positiveSetId(snapshot.beatmap.metadata.beatmapSetId);
    // Only digest length is needed. Never put placeholder hashes on the wire.
    const sha256 = '0'.repeat(64);
    const fits = (mirrorSetId: number | null) => {
      const assets = structuredClone(snapshot.assets);
      if (mirrorSetId) {
        assets.mirrorSetId = mirrorSetId;
        assets.mirrorHashes = {};
      }
      for (const candidate of candidates) {
        if (mirrorSetId && assets.mirrorHashes) {
          const { role, filename } = candidate;
          if (role === 'audio' || role === 'background') assets.mirrorHashes[role] = sha256;
          if (role !== 'sample') continue;
          const key = filename.toLowerCase();
          assets.mirrorHashes['sample:' + key] = sha256;
          if (!input.mirrorSampleNames || input.mirrorSampleNames.has(key)) continue;
        }
        this.registerTaskIntoManifest(assets, { ...candidate, sha256 }, false);
      }
      return bytes(assets) <= budget;
    };
    // A failed probe switches to ordinary uploads after the snapshot is acknowledged.
    return fits(mirror) && (!mirror || input.mirrorVerified === true || fits(null));
  }

  private computeAvailableDifficultyIds(): string[] {
    const ids = new Set<string>(Object.keys(this.currentAssets.difficulties ?? {}));
    for (const id of Object.keys(this.p2pAssets?.difficulties ?? {})) ids.add(id);
    for (const id of this.mirrorDifficultyEntries.keys()) ids.add(id);
    return [...ids].sort();
  }

  private cacheMirrorBackgroundRef(filename: string, blob: Blob): LiveAssetRef {
    const setPart = this.activeMirrorSetId ?? 0;
    const key = `mirror-bg:${setPart}:${filename.trim().toLowerCase()}`;
    this.downloadedBlobs.set(key, blob);
    return { filename, sha256: key, size: blob.size, contentType: blob.type || undefined };
  }

  public resolveRemoteBackgroundRefForFilename(
    filename: string | undefined,
    fallbackToHostMain = true,
  ): LiveAssetRef | null {
    const fromR2 = resolveLiveBackgroundRef(filename, this.currentAssets);
    if (fromR2) return fromR2;
    if (this.p2pAssets) {
      const fromP2p = resolveLiveBackgroundRef(filename, this.p2pAssets);
      if (fromP2p) return fromP2p;
    }
    if (filename && this.activeMirrorArchive) {
      const blob = findMirrorBackgroundBlob(this.activeMirrorArchive, filename);
      if (blob) return this.cacheMirrorBackgroundRef(filename, blob);
    }
    if (fallbackToHostMain && filename) {
      return this.currentAssets.background ?? this.p2pAssets?.background ?? null;
    }
    return null;
  }

  private collectAssetCandidates(input: LiveLocalAssetsInput): LiveAssetCandidate[] {
    const candidates: LiveAssetCandidate[] = [];
    if (input.audio) candidates.push({ role: 'audio', ...input.audio });
    if (input.background) candidates.push({ role: 'background', ...input.background });
    for (const s of input.embeddedSamples) {
      if (isSafeLiveRecordKey(s.filename)) candidates.push({ role: 'sample', ...s });
    }
    for (const d of input.difficulties ?? []) {
      candidates.push({ role: 'difficulty', diffId: d.id, filename: d.filename, blob: d.blob });
    }
    for (const bg of input.backgroundFiles ?? []) {
      candidates.push({ role: 'backgroundFile', filename: bg.filename, blob: bg.blob });
    }
    return candidates;
  }

  private buildManifestFromTasks(tasks: readonly LiveUploadTask[], mirrorSetId?: number | null): LiveAssetManifest {
    const manifest: LiveAssetManifest = {
      audio: null,
      background: null,
      embeddedSamples: {},
      ...(mirrorSetId ? { mirrorSetId } : {}),
    };
    for (const task of tasks) {
      this.registerTaskIntoManifest(manifest, task, false);
    }
    return manifest;
  }

  private registerTaskIntoManifest(manifest: LiveAssetManifest, task: LiveUploadTask, recordSampleRef: boolean): void {
    const ref: LiveAssetRef = {
      filename: task.filename,
      sha256: task.sha256,
      size: task.blob.size,
      contentType: task.blob.type || undefined,
    };
    if (task.role === 'audio') manifest.audio = ref;
    else if (task.role === 'background') manifest.background = ref;
    else if (task.role === 'sample') {
      manifest.embeddedSamples[task.filename.toLowerCase()] = ref;
      if (recordSampleRef) this.uploadedAssetRefs.set(task.filename.toLowerCase(), ref);
    } else if (task.role === 'difficulty' && task.diffId) {
      (manifest.difficulties ??= {})[task.diffId] = ref;
    } else if (task.role === 'backgroundFile') {
      (manifest.backgroundFiles ??= {})[task.filename.toLowerCase()] = ref;
    }
  }

  private *currentHostUploads(): Generator<LiveUploadTask> {
    for (const [key, entry] of this.hostUploadedTasks) {
      if (!this.isSnapshotTaskCurrent(entry.task, entry.versions)) {
        this.hostUploadedTasks.delete(key);
        continue;
      }
      yield entry.task;
    }
  }

  private currentHostMirror() {
    const mirror = this.hostPublishedMirror;
    if (!mirror) return null;
    for (const name of Object.keys(mirror.mirrorHashes)) {
      if (!name.startsWith('sample:')) continue;
      const key = name.slice('sample:'.length);
      if (this.sampleVersions.get(key) !== mirror.versions.get(key)) delete mirror.mirrorHashes[name];
    }
    return mirror;
  }

  private mergeCurrentHostUploadsIntoManifest(manifest: LiveAssetManifest, recordSampleRef = true): void {
    const mirror = this.currentHostMirror();
    if (mirror) {
      manifest.mirrorSetId = mirror.mirrorSetId;
      manifest.mirrorHashes = { ...mirror.mirrorHashes };
    }
    for (const task of this.currentHostUploads()) {
      if (task.role === 'sample' && Object.hasOwn(manifest.embeddedSamples, task.filename.toLowerCase())) continue;
      this.registerTaskIntoManifest(manifest, task, recordSampleRef);
    }
  }

  private buildHostUploadManifest(): LiveAssetManifest {
    // The working manifest also tracks op bindings. Only announce completed snapshot uploads.
    const { audio, background, mirrorSetId } = this.currentAssets;
    const assets: LiveAssetManifest = { audio, background, embeddedSamples: {}, ...(mirrorSetId ? { mirrorSetId } : {}) };
    this.mergeCurrentHostUploadsIntoManifest(assets, false);
    return assets;
  }

  private publishHostUploads(mapId: string): void {
    this.mergeCurrentHostUploadsIntoManifest(this.currentAssets);
    this.unpublishedAssetsMapId = mapId;
    this.sendWs({ type: 'assets-updated', mapId, assets: this.buildHostUploadManifest(), fillMissingSamples: true });
  }

  private hasUnreflectedHostUploads(manifest: LiveAssetManifest): boolean {
    const mirror = this.currentHostMirror();
    let missing = mirror !== null && (manifest.mirrorSetId !== mirror.mirrorSetId ||
      Object.entries(mirror.mirrorHashes).some(([key, hash]) => {
        // A bound sample takes precedence over its mirror hash in a fill-only echo.
        if (key.startsWith('sample:') && Object.hasOwn(manifest.embeddedSamples, key.slice(7))) return false;
        return manifest.mirrorHashes?.[key] !== hash;
      }));
    for (const task of this.currentHostUploads()) {
      let ref: LiveAssetRef | null | undefined;
      switch (task.role) {
        case 'audio':
        case 'background': ref = manifest[task.role]; break;
        case 'sample': ref = manifest.embeddedSamples[task.filename.toLowerCase()]; break;
        case 'difficulty': ref = task.diffId ? manifest.difficulties?.[task.diffId] : undefined; break;
        case 'backgroundFile': ref = manifest.backgroundFiles?.[task.filename.toLowerCase()]; break;
      }
      if (ref?.sha256 !== task.sha256) missing = true;
    }
    return missing;
  }

  private isSnapshotTaskCurrent(task: LiveAssetCandidate, versions: ReadonlyMap<string, number>): boolean {
    if (task.role !== 'sample') return true;
    const key = task.filename.toLowerCase();
    return this.sampleVersions.get(key) === versions.get(key);
  }

  /**
   * 主播侧资源同步总编排：
   * 1. 先并行计算本地 SHA-256 并登记本地 P2P 资源池（让 P2P 观众毫秒级可用）；
   * 2. 若属于已上传 osu! 官网的谱面且镜像可用，直接宣布 mirrorSetId 让所有观众走镜像加载，
   *    主播跳过本地音频/背景/原包样本与多难度上传（仅上传主播本地额外新增的自定义音效）；
   * 3. 否则走「并发 4 + 小文件批量打包 + 服务端同账号免重传」极速同步至 R2。
   */
  private async syncHostAssets(
    code: string,
    mapId: string,
    input: LiveLocalAssetsInput,
    snapshot: LiveMapSnapshot,
    snapshotSampleVersions: ReadonlyMap<string, number> = new Map(this.sampleVersions),
  ): Promise<void> {
    this.uploadAbort?.abort();
    const controller = new AbortController();
    this.uploadAbort = controller;
    const pending = { mapId, full: false, samples: new Set<string>(), hashes: new Set<string>() };
    this.preparingFallback = pending;

    try {
      const current = (task: LiveAssetCandidate) => this.isSnapshotTaskCurrent(task, snapshotSampleVersions);
      const candidates = this.collectAssetCandidates(input).filter(current);
      const hashed = await hashCandidatesBounded(candidates, controller.signal);
      if (controller.signal.aborted || this.currentMapId !== mapId) return;

      const candidateMirrorSetId =
        positiveSetId(input.mirrorSetId) ?? positiveSetId(snapshot.beatmap.metadata.beatmapSetId);
      let activeMirrorSetId: number | null = null;
      if (candidateMirrorSetId !== null) {
        if (input.mirrorVerified) {
          activeMirrorSetId = candidateMirrorSetId;
        } else {
          const ok = await probeMirrorBeatmapSet(candidateMirrorSetId, controller.signal);
          if (controller.signal.aborted || this.currentMapId !== mapId) return;
          if (ok) activeMirrorSetId = candidateMirrorSetId;
        }
      }

      // Both hashing and the mirror probe can outlive a local or remote sample edit.
      const tasks = hashed.filter(current);
      for (const task of tasks) {
        this.localAssetBlobs.set(task.sha256, {
          blob: task.blob,
          contentType: task.blob.type || 'application/octet-stream',
        });
      }
      this.hostLocalAssets = { mapId, tasks, snapshotSampleVersions };

      // After probing, count the actual hashed samples with the resolved mirror policy.
      const sampleTasks = tasks.filter(t => t.role === 'sample');
      if (countHostPublishedSampleKeys(snapshot, { ...input, embeddedSamples: sampleTasks }, activeMirrorSetId)
          > LIVE_MAX_EMBEDDED_SAMPLE_KEYS) {
        this.disconnectHostPreservingLocal('内嵌音效数量超过房间上限，已断开协作并保留本地工程');
        return;
      }
      this.localFullManifest = this.buildManifestFromTasks(tasks, activeMirrorSetId);
      Object.assign(this.localFullManifest.embeddedSamples, this.currentAssets.embeddedSamples);

      if (activeMirrorSetId !== null) {
        if (this.ui.mirrorSetId !== activeMirrorSetId) {
          this.emitUi({ mirrorSetId: activeMirrorSetId });
        }
        const hashes: Record<string, string> = {};
        for (const task of tasks) {
          if (task.role === 'audio' || task.role === 'background') hashes[task.role] = task.sha256;
          if (task.role === 'sample') {
            const key = task.filename.toLowerCase();
            hashes[`sample:${key}`] = task.sha256;
            this.mirrorSampleFilenames.set(key, task.filename);
          }
        }
        this.hostPublishedMirror = {
          mapId, mirrorSetId: activeMirrorSetId, mirrorHashes: { ...hashes }, versions: snapshotSampleVersions,
        };
        this.publishHostUploads(mapId);
        this.broadcastP2pManifest();

        // 若由镜像链接导入，仅上传主播后续额外添加的非原包自定义音效；否则跳过全部本地上传。
        const extraSampleTasks = input.mirrorSampleNames
          ? sampleTasks.filter(task => !input.mirrorSampleNames!.has(task.filename.toLowerCase()))
          : [];
        if (extraSampleTasks.length === 0) {
          this.emitUi({ uploadProgress: null });
          return;
        }
        await this.uploadTasksToR2(code, mapId, extraSampleTasks, controller.signal, snapshotSampleVersions);
        return;
      }

      // 非官网图 / 镜像不可用：立即向已连通 P2P 观众广播本地资源清单，并并发上传 R2。
      this.broadcastP2pManifest();
      this.hostFullUploadStartedForMapId = mapId;
      await this.uploadTasksToR2(code, mapId, tasks, controller.signal, snapshotSampleVersions);
    } catch (err) {
      if (controller.signal.aborted) return;
      this.emitUi({ uploadProgress: null });
      this.callbacks.onToast?.('warning', err instanceof Error ? err.message : '部分直播音频/采样上传失败');
    } finally {
      if (this.preparingFallback === pending) {
        this.preparingFallback = null;
        if (!controller.signal.aborted && this.hostLocalAssets?.mapId === mapId && this.hostFullUploadStartedForMapId !== mapId) {
          if (pending.full) this.handleHostAssetFallback(mapId);
          else if (pending.hashes.size || pending.samples.size) {
            for (const task of this.hostLocalAssets.tasks) {
              if (task.role === 'sample' && pending.samples.has(task.filename.toLowerCase())) pending.hashes.add(task.sha256);
            }
            if (pending.hashes.size) this.handleHostAssetFallback(mapId, undefined, [...pending.hashes]);
          }
        }
      }
    }
  }

  private async uploadTasksToR2(
    code: string,
    mapId: string,
    candidates: readonly LiveUploadTask[],
    signal: AbortSignal,
    snapshotSampleVersions: ReadonlyMap<string, number>,
  ): Promise<void> {
    const current = (task: LiveUploadTask) => this.isSnapshotTaskCurrent(task, snapshotSampleVersions);
    const tasks = candidates.filter(current);
    if (tasks.length === 0) {
      this.emitUi({ uploadProgress: null });
      return;
    }

    const uniqueHashes = [...new Set(tasks.map((t) => t.sha256))];
    const missingSet = new Set<string>();
    for (let i = 0; i < uniqueHashes.length; i += 300) {
      const { missing } = await runWithTransientRetry(
        () => checkLiveBlobs(code, uniqueHashes.slice(i, i + 300), this.editToken, signal),
        signal,
      );
      if (signal.aborted || this.currentMapId !== mapId) return;
      for (const h of missing) missingSet.add(h);
    }

    // Commit only the completed entries. Other bindings may change between any two awaits.
    const commitTask = (task: LiveUploadTask) => {
      const key = task.role === 'difficulty' ? (task.diffId ?? '') : task.filename.toLowerCase();
      if (task.role === 'sample' && !isSafeLiveRecordKey(key)) return;
      this.hostUploadedTasks.set(`${task.role}:${key}`, { task, versions: snapshotSampleVersions });
      this.registerTaskIntoManifest(this.currentAssets, task, true);
    };
    const publish = () => this.publishHostUploads(mapId);
    const active = tasks.filter(current);
    const toUpload: LiveUploadTask[] = [];
    for (const task of active) {
      if (!missingSet.has(task.sha256)) {
        this.uploadedToR2Shas.add(task.sha256);
        commitTask(task);
      } else {
        toUpload.push(task);
      }
    }

    const total = active.length;
    let done = total - toUpload.length;
    if (done > 0) publish();
    if (toUpload.length === 0) {
      this.emitUi({ uploadProgress: null });
      return;
    }

    const units = buildLiveUploadUnits(toUpload);
    const totalUploadBytes = units.reduce(
      (sum, u) =>
        sum + (u.kind === 'single' ? u.group.blob.size : u.groups.reduce((s, g) => s + g.blob.size, 0)),
      0,
    );
    let completedBytes = 0;
    const inFlightBytes = new Map<string, number>();

    const emitProgress = () => {
      if (signal.aborted || this.currentMapId !== mapId) return;
      if (done >= total) {
        this.emitUi({ uploadProgress: null });
        return;
      }
      let activeBytes = 0;
      for (const b of inFlightBytes.values()) activeBytes += b;
      const percent =
        totalUploadBytes > 0
          ? Math.min(99, Math.floor(((completedBytes + activeBytes) / totalUploadBytes) * 100))
          : Math.min(99, Math.floor((done / total) * 100));
      this.emitUi({
        uploadProgress: { done, total, mode: 'upload', percent },
      });
    };

    emitProgress();

    const needed = (group: LiveUploadGroup) => group.tasks.some(current);
    let unannounced = 0;
    const commitGroup = (group: LiveUploadGroup, forceNotify: boolean) => {
      if (needed(group)) this.uploadedToR2Shas.add(group.sha256);
      inFlightBytes.delete(group.sha256);
      completedBytes += group.blob.size;
      let critical = forceNotify;
      for (const task of group.tasks) {
        done++;
        if (!current(task)) continue;
        commitTask(task);
        unannounced++;
        if (task.role === 'audio' || task.role === 'background') critical = true;
      }
      emitProgress();
      if (unannounced && (critical || done === total || unannounced >= 4)) {
        unannounced = 0;
        publish();
      }
    };

    const uploadSingleGroup = async (group: LiveUploadGroup) => {
      if (signal.aborted || this.currentMapId !== mapId) return;
      if (!this.uploadedToR2Shas.has(group.sha256)) {
        await runWithTransientRetry(async () => {
          if (!needed(group)) return;
          await uploadLiveBlob(code, group.sha256, group.blob, this.editToken, signal, (loaded) => {
            inFlightBytes.set(group.sha256, loaded);
            emitProgress();
          });
        }, signal);
      }
      if (signal.aborted || this.currentMapId !== mapId) return;
      commitGroup(group, false);
    };

    let unitIdx = 0;
    const workerCount = Math.min(LIVE_UPLOAD_CONCURRENCY, units.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (unitIdx < units.length) {
          if (signal.aborted || this.currentMapId !== mapId) return;
          const unit = units[unitIdx++];
          if (unit.kind === 'single') {
            await uploadSingleGroup(unit.group);
            continue;
          }

          // 小文件打包批量上传；若旧版线上服务端尚未部署 /blobs/batch（404/405），自动降级并发单文件 PUT。
          if (this.batchUploadSupported) {
            try {
              await runWithTransientRetry(async () => {
                const pendingGroups = unit.groups.filter(g => needed(g) && !this.uploadedToR2Shas.has(g.sha256));
                if (!pendingGroups.length) return;
                await uploadLiveBlobBatch(
                  code,
                  pendingGroups.map((g) => ({ sha256: g.sha256, blob: g.blob })),
                  this.editToken,
                  signal,
                );
              }, signal);
              if (signal.aborted || this.currentMapId !== mapId) return;
              for (let i = 0; i < unit.groups.length; i++) {
                commitGroup(unit.groups[i], i === unit.groups.length - 1);
              }
              continue;
            } catch (err) {
              if (err instanceof LiveApiError && (err.status === 404 || err.status === 405)) {
                this.batchUploadSupported = false;
              } else {
                throw err;
              }
            }
          }
          for (const group of unit.groups) {
            await uploadSingleGroup(group);
          }
        }
      }),
    );

    if (!signal.aborted && this.currentMapId === mapId && unannounced) publish();
  }

  /** 观众镜像拉取失败或缺失主播本地新增音效时的兜底响应：按需仅补传缺失样本或启动全量 R2 同步。 */
  private handleHostAssetFallback(mapId: string, missingSamples?: string[], missingHashes?: string[]): void {
    if (!this.isHost || !this.ui.code || mapId !== this.currentMapId) return;
    const pending = this.preparingFallback;
    if (pending?.mapId === mapId) {
      if (!missingHashes?.length && !missingSamples?.length) pending.full = true;
      for (const name of missingSamples ?? []) {
        if (pending.samples.size >= LIVE_MAX_ROOM_BLOBS) break;
        pending.samples.add(name.toLowerCase());
      }
      for (const hash of missingHashes ?? []) {
        if (pending.hashes.size >= LIVE_MAX_ROOM_BLOBS + 2) break;
        pending.hashes.add(hash);
      }
      return;
    }
    const local = this.hostLocalAssets;
    if (!local || local.mapId !== mapId) return;
    const code = this.ui.code;

    if (missingHashes?.length || missingSamples?.length) {
      const wanted = new Set(missingSamples?.slice(0, 64).map((s) => s.toLowerCase()));
      const hashes = new Set(missingHashes?.slice(0, LIVE_MAX_ROOM_BLOBS + 2));
      const matchingTasks = local.tasks.filter((task) => {
        if (this.pendingFallbackTasks.has(task)) return false;
        const ref = task.role === 'audio' ? this.currentAssets.audio :
          task.role === 'background' ? this.currentAssets.background :
          task.role === 'sample' ? this.currentAssets.embeddedSamples[task.filename.toLowerCase()] : null;
        return ref?.sha256 !== task.sha256 && (hashes.has(task.sha256) ||
          (task.role === 'sample' && wanted.has(task.filename.toLowerCase())));
      });
      if (matchingTasks.length === 0) return;
      for (const task of matchingTasks) this.pendingFallbackTasks.add(task);
      const controller = this.uploadAbort ?? new AbortController();
      this.uploadAbort = controller;
      this.fallbackUpload = this.fallbackUpload.then(async () => {
        if (!controller.signal.aborted && this.hostLocalAssets === local) {
          await this.uploadTasksToR2(code, mapId, matchingTasks, controller.signal, local.snapshotSampleVersions);
        }
      }).catch((err) => {
        if (!controller.signal.aborted) this.callbacks.onToast?.('warning', err instanceof Error ? err.message : '直播素材补传失败');
      }).finally(() => {
        for (const task of matchingTasks) this.pendingFallbackTasks.delete(task);
      });
      return;
    }

    if (this.hostFullUploadStartedForMapId === mapId) return;
    this.hostFullUploadStartedForMapId = mapId;
    const controller = this.uploadAbort ?? new AbortController();
    this.uploadAbort = controller;
    void this.uploadTasksToR2(code, mapId, local.tasks, controller.signal, local.snapshotSampleVersions).catch((err) => {
      if (controller.signal.aborted) return;
      this.emitUi({ uploadProgress: null });
      this.callbacks.onToast?.('warning', err instanceof Error ? err.message : '回退同步直播资源失败');
    });
  }

  private applyIncomingMapSnapshot(code: string, snapshot: LiveMapSnapshot): void {
    this.reconciling = false;
    const sanitizedSet = sanitizeLiveDifficultySet(snapshot.difficultySet);
    const nextHostDiffId = sanitizedSet?.currentId ?? null;
    const nextSetId = typeof snapshot.setId === 'string' && snapshot.setId.length > 0 ? snapshot.setId : null;
    const prevSnap = this.hostMapSnapshot;
    const prevSetId = prevSnap?.setId ?? null;
    const prevHostDiffId = this.ui.hostDifficultyId;
    const prevViewingDiffId = this.ui.viewingDifficultyId;
    const prevBgName = prevSnap?.beatmap.events.background?.trim().toLowerCase() ?? null;
    const nextBgName = snapshot.beatmap.events.background?.trim().toLowerCase() ?? null;

    const explicitMirrorSetId = positiveSetId(snapshot.assets?.mirrorSetId);
    const metaSetId = positiveSetId(snapshot.beatmap?.metadata?.beatmapSetId);
    const resolvedMirrorSetId =
      explicitMirrorSetId ?? (!snapshot.assets?.audio && metaSetId !== null ? metaSetId : null);

    const normalizedSnap: LiveMapSnapshot = {
      ...structuredClone(snapshot),
      ...(nextSetId ? { setId: nextSetId } : {}),
      difficultySet: sanitizedSet,
      assets: sanitizeLiveAssetManifestClient(snapshot.assets),
    };

    if (this.pendingLocalOps.size && this.currentMapId === normalizedSnap.mapId) {
      const missing = this.rejectMissingPendingSamples(normalizedSnap.mapId, normalizedSnap.assets);
      for (const key of missing) this.invalidateEmbeddedSample(key);
    }
    this.pendingLocalOps.clear();

    const action = decideViewerHostSwitchAction({
      prevSetId,
      nextSetId,
      viewingDifficultyId: prevViewingDiffId,
      prevHostDifficultyId: prevHostDiffId,
      nextDifficultySet: sanitizedSet,
    });

    // 仅在切换到新 mapId 时重置本图下载上下文；同 mapId 的后续 assets-updated 绝不中断在途下载。
    const mapChanged = this.downloadMapId !== normalizedSnap.mapId;
    if (mapChanged) {
      this.sampleVersions.clear();
      this.uploadedAssetRefs.clear();
      this.hostUploadedTasks.clear();
      this.hostPublishedMirror = null;
      this.unpublishedAssetsMapId = null;
      this.downloadAbort?.abort();
      this.inFlightMirrorArchives.clear();
      this.downloadAbort = new AbortController();
      this.downloadMapId = normalizedSnap.mapId;
      this.inFlightDownloads.clear();
      this.p2pAssets = null;
      this.rejectAllPendingP2pTransfers(new Error('谱面已切换'));
    }

    this.currentMapId = normalizedSnap.mapId;
    this.hostMapSnapshot = normalizedSnap;
    this.currentAssets = structuredClone(normalizedSnap.assets);
    // Same-map welcomes can contain replacements or deletions missed while offline.
    for (const [key, ref] of [...this.uploadedAssetRefs.entries()]) {
      const next = normalizedSnap.assets.embeddedSamples[key];
      if (next?.sha256 === ref.sha256) continue;
      if (next) this.uploadedAssetRefs.set(key, next);
      else this.uploadedAssetRefs.delete(key);
      this.bumpSampleVersion(key);
    }
    this.previewsMap.clear();
    this.strokesMap.clear();

    const sameMirrorSet = resolvedMirrorSetId !== null && resolvedMirrorSetId === this.activeMirrorSetId;
    if (!sameMirrorSet) {
      this.mirrorSampleFilenames.clear();
      this.activeMirrorSetId = resolvedMirrorSetId;
      this.activeMirrorArchive = resolvedMirrorSetId ? (this.mirrorArchiveCache.get(resolvedMirrorSetId) ?? null) : null;
      this.mirrorDifficultyEntries.clear();
    }

    const availIds = this.computeAvailableDifficultyIds();

    if (action === 'keep-local' && prevViewingDiffId && sanitizedSet) {
      this.emitUi({
        followClientId: null,
        hostDifficultyId: nextHostDiffId,
        availableDifficultyIds: availIds,
        mirrorSetId: resolvedMirrorSetId,
      });
      this.bumpOverlay();
      this.callbacks.onReadOnlyChange(true);
      this.callbacks.onRemoteDifficultySetUpdate?.({
        ...structuredClone(sanitizedSet),
        currentId: prevViewingDiffId,
      });
      if (prevHostDiffId !== nextHostDiffId) {
        const hostDiffName = difficultyDisplayName(normalizedSnap.beatmap.metadata.version);
        this.callbacks.onToast?.('info', `主播已切换到难度 [${hostDiffName}]，点击「回到跟随主播」可切回`);
      }
      if (resolvedMirrorSetId !== null && !this.failedMirrorSetIds.has(resolvedMirrorSetId)) {
        void this.loadMirrorAssetsForSnapshot(code, normalizedSnap, resolvedMirrorSetId);
      }
      void this.syncRemoteAssets(code, normalizedSnap.mapId);
      return;
    }

    const sameSet = Boolean(prevSetId && nextSetId && prevSetId === nextSetId) || sameMirrorSet;
    const wasOnHostDiff = !prevViewingDiffId || prevViewingDiffId === prevHostDiffId;
    const hasAudioAlready =
      this.appliedAudioSha !== null ||
      (resolvedMirrorSetId !== null && this.appliedMirrorAudioSetId === resolvedMirrorSetId);
    const hasBgAlready = this.appliedBackgroundSha !== null || this.appliedMirrorBgKey !== null;
    const preserveAudio = sameSet && hasAudioAlready;
    const preserveEmbeddedSamples = sameSet;
    const preserveBackground = sameSet && wasOnHostDiff && prevBgName === nextBgName && hasBgAlready;
    const preserveTime = sameSet;

    if (!preserveAudio) {
      this.appliedAudioSha = null;
      this.appliedMirrorAudioSetId = null;
    }
    if (!preserveBackground) {
      this.appliedBackgroundSha = null;
      this.appliedMirrorBgKey = null;
    }
    if (!preserveEmbeddedSamples) {
      this.appliedEmbeddedShas.clear();
      this.appliedMirrorSamples.clear();
    }
    this.difficultyLoadSeq++;

    this.emitUi({
      hostDifficultyId: nextHostDiffId,
      viewingDifficultyId: nextHostDiffId,
      availableDifficultyIds: availIds,
      mirrorSetId: resolvedMirrorSetId,
    });
    this.bumpOverlay();
    this.callbacks.onReadOnlyChange(!this.canEdit);
    this.callbacks.onRemoteMapSnapshot(normalizedSnap, {
      preserveAudio,
      preserveBackground,
      preserveEmbeddedSamples,
      preserveTime,
    });
    this.updateLocalPresence({}, true);

    if (resolvedMirrorSetId !== null && !this.failedMirrorSetIds.has(resolvedMirrorSetId)) {
      void this.loadMirrorAssetsForSnapshot(code, normalizedSnap, resolvedMirrorSetId);
    }
    void this.syncRemoteAssets(code, normalizedSnap.mapId);
  }

  /** 观众端官网镜像加载：直连 Sayo / osu.direct 拉取 .osz 并在本机解包音频、背景、原包音效与全部兄弟难度。 */
  private async loadMirrorAssetsForSnapshot(
    code: string,
    snapshot: LiveMapSnapshot,
    mirrorSetId: number,
  ): Promise<void> {
    const controller = this.downloadAbort ?? new AbortController();
    this.downloadAbort = controller;
    const signal = controller.signal;
    const epoch = this.sessionEpoch;
    const mapId = snapshot.mapId;

    try {
      let archive = this.mirrorArchiveCache.get(mirrorSetId);
      if (!archive) {
        let inflight = this.inFlightMirrorArchives.get(mirrorSetId);
        if (!inflight) {
          this.emitUi({
            uploadProgress: { done: 0, total: 1, mode: 'mirror-download', percent: 0 },
          });
          inflight = downloadAndUnpackMirrorBeatmap(mirrorSetId, {
            signal,
            onProgress: (p) => {
              if (signal.aborted || this.currentMapId !== mapId) return;
              const percent =
                p.total && p.total > 0 ? Math.min(99, Math.floor((p.loaded / p.total) * 100)) : undefined;
              this.emitUi({
                uploadProgress: { done: 0, total: 1, mode: 'mirror-download', percent },
              });
            },
          });
          this.inFlightMirrorArchives.set(mirrorSetId, inflight);
          const cleanup = () => {
            if (this.inFlightMirrorArchives.get(mirrorSetId) === inflight) {
              this.inFlightMirrorArchives.delete(mirrorSetId);
            }
          };
          void inflight.then(cleanup, cleanup);
        }
        archive = await inflight;
        if (signal.aborted || this.currentMapId !== mapId) return;
        if (this.mirrorArchiveCache.size >= 2) {
          const oldest = this.mirrorArchiveCache.keys().next().value;
          if (oldest !== undefined) this.mirrorArchiveCache.delete(oldest);
        }
        this.mirrorArchiveCache.set(mirrorSetId, archive);
      }

      if (signal.aborted || this.currentMapId !== mapId) return;
      this.activeMirrorSetId = mirrorSetId;
      this.activeMirrorArchive = archive;

      const latestSnap = this.hostMapSnapshot?.mapId === mapId ? this.hostMapSnapshot : snapshot;
      const extracted = extractMirrorSnapshotAssets(archive, latestSnap);

      const expected = this.currentAssets.mirrorHashes;
      const missingKeys = new Set(Object.keys(expected ?? {}));
      const matches = async (key: string, blob: Blob | ArrayBuffer) => {
        if (!expected) return true;
        if (!expected[key] || await sha256Blob(blob) !== expected[key]) return false;
        missingKeys.delete(key);
        return true;
      };
      const current = () => !signal.aborted && this.sessionEpoch === epoch && this.currentMapId === mapId &&
        this.hostMapSnapshot === latestSnap && this.currentAssets.mirrorHashes === expected;
      if (extracted.audio && await matches('audio', extracted.audio.buffer) && current() &&
        !this.currentAssets.audio && (expected ? this.appliedAudioSha !== expected.audio :
          this.appliedAudioSha === null && this.appliedMirrorAudioSetId !== mirrorSetId)) {
        this.appliedMirrorAudioSetId = mirrorSetId;
        this.appliedAudioSha = expected?.audio ?? null;
        this.callbacks.onRemoteAudio(extracted.audio.filename, extracted.audio.buffer);
      }

      if (extracted.background && await matches('background', extracted.background.blob) && current() &&
        !this.isViewingOtherDifficulty && !this.currentAssets.background) {
        const bgKey = `${mirrorSetId}:${extracted.background.filename.toLowerCase()}`;
        if (expected ? this.appliedBackgroundSha !== expected.background :
          this.appliedBackgroundSha === null && this.appliedMirrorBgKey !== bgKey) {
          this.appliedMirrorBgKey = bgKey;
          this.appliedBackgroundSha = expected?.background ?? null;
          this.callbacks.onRemoteBackground(extracted.background.blob);
        }
      } else if (!extracted.background && !latestSnap.beatmap.events.background && current() &&
        !this.isViewingOtherDifficulty && this.appliedBackgroundSha === null) {
        this.appliedMirrorBgKey = null;
        this.callbacks.onRemoteBackground(null);
      }

      for (const sample of extracted.embeddedSamples) {
        if (!current()) return;
        const lower = sample.filename.toLowerCase();
        const key = `sample:${lower}`;
        this.mirrorSampleFilenames.set(lower, sample.filename);
        const sha = expected?.[key];
        const version = this.sampleVersions.get(lower);
        const owns = () => current() && this.sampleVersions.get(lower) === version &&
          !this.currentAssets.embeddedSamples[lower] && expected?.[key] === sha;
        if (!owns() || !await matches(key, sample.blob) || !owns()) continue;
        if (expected ? this.appliedEmbeddedShas.get(lower) === expected[key] :
          this.appliedEmbeddedShas.has(lower) || this.appliedMirrorSamples.has(lower)) continue;
        this.appliedMirrorSamples.add(lower);
        if (expected) this.markEmbeddedSampleApplied(lower, expected[key]);
        this.callbacks.onRemoteEmbeddedSample(sample.filename, sample.blob, owns);
      }
      if (!current()) return;
      const hostId = this.ui.room?.hostClientId;
      if (expected && hostId && missingKeys.size) {
        const uploaded = (key: string) => key === 'audio' ? this.currentAssets.audio :
          key === 'background' ? this.currentAssets.background : this.currentAssets.embeddedSamples[key.slice(7)];
        const missingHashes = [...new Set([...missingKeys].filter((key) => uploaded(key)?.sha256 !== expected[key]).map((key) => expected[key]))];
        if (missingHashes.length) this.sendWs({ type: 'rtc-signal', to: hostId,
          signal: { kind: 'asset-fallback', mapId, missingHashes } });
      }

      this.mirrorDifficultyEntries = extracted.difficultyEntryById;
      const nextAvail = this.computeAvailableDifficultyIds();
      this.emitUi({
        availableDifficultyIds: nextAvail,
        uploadProgress: null,
      });

      // 若主播在官网图基础上本地额外加了镜像包里没有的自定义音效，向主播精准请求补传那几个文件。
      if (!expected && extracted.missingEmbeddedFilenames.length > 0) {
        const missing = extracted.missingEmbeddedFilenames.filter((name) => {
          const lower = name.toLowerCase();
          return !this.appliedEmbeddedShas.has(lower) && !this.currentAssets.embeddedSamples[lower];
        });
        const hostId = this.ui.room?.hostClientId;
        if (hostId) {
          for (let start = 0; start < missing.length; start += 64) {
            this.sendWs({ type: 'rtc-signal', to: hostId,
              signal: { kind: 'asset-fallback', mapId, missingSamples: missing.slice(start, start + 64) } });
          }
        }
      }
    } catch {
      if (signal.aborted || this.currentMapId !== mapId) return;
      this.failedMirrorSetIds.add(mirrorSetId);
      if (this.ui.uploadProgress?.mode === 'mirror-download') {
        this.emitUi({ uploadProgress: null });
      }
      // 镜像拉取失败时自动通知主播兜底同步（优先走 P2P 直连，否则主播按需补传 R2）。
      const hostId = this.ui.room?.hostClientId;
      if (hostId) {
        this.sendWs({
          type: 'rtc-signal',
          to: hostId,
          signal: { kind: 'asset-fallback', mapId },
        });
      }
      void this.syncRemoteAssets(code, mapId);
    }
  }

  private async fetchAssetBlobPreferP2p(
    code: string,
    sha256: string,
    opts: { r2Available: boolean; p2pAvailable: boolean; signal?: AbortSignal; current?: () => boolean },
  ): Promise<Blob> {
    const cached = this.downloadedBlobs.get(sha256);
    if (cached) return cached;
    const current = opts.current ?? (() => !opts.signal?.aborted);
    const inflight = this.inFlightDownloads.get(sha256);
    if (inflight) {
      inflight.consumers.add(current);
      return inflight.job;
    }

    // Different filenames (or audio/background) can share a SHA. Stop only
    // when none of the waiting consumers still owns that content.
    const consumers = new Set([current]);
    const checkConsumers = () => {
      for (const owns of consumers) if (owns()) return;
      throw new DOMException('Aborted', 'AbortError');
    };

    const job = (async () => {
      const hostId = this.ui.room?.hostClientId ?? null;
      if (opts.p2pAvailable && hostId && this.rtc?.isAssetPeerOpen(hostId)) {
        try {
          const blob = await this.fetchBlobViaP2p(hostId, sha256, opts.signal);
          checkConsumers();
          this.downloadedBlobs.set(sha256, blob);
          return blob;
        } catch {
          if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
          // P2P 失败/超时/主播忙碌时无缝回退 HTTP R2
        }
      }
      if (!opts.r2Available) {
        throw new Error('直播资源尚未就绪');
      }
      checkConsumers();
      const res = await fetch(liveBlobUrl(code, sha256), { signal: opts.signal });
      checkConsumers();
      if (!res.ok) throw new Error(`拉取直播资源失败（${res.status}）`);
      const declaredLen = Number(res.headers.get('Content-Length'));
      if (Number.isFinite(declaredLen) && declaredLen > LIVE_MAX_BLOB_BYTES) {
        throw new Error('直播资源超过大小限制');
      }
      const blob = await res.blob();
      checkConsumers();
      if (blob.size > LIVE_MAX_BLOB_BYTES) {
        throw new Error('直播资源超过大小限制');
      }
      const actualSha = await sha256Blob(blob);
      checkConsumers();
      if (actualSha !== sha256) {
        throw new Error('直播资源校验和不匹配');
      }
      this.downloadedBlobs.set(sha256, blob);
      return blob;
    })();

    this.inFlightDownloads.set(sha256, { job, consumers });
    try {
      return await job;
    } finally {
      if (this.inFlightDownloads.get(sha256)?.job === job) {
        this.inFlightDownloads.delete(sha256);
      }
    }
  }

  private async downloadSingleSample(code: string, asset: LiveAssetRef, r2Available = true, allowIncomplete = false): Promise<void> {
    const mapId = this.currentMapId;
    const epoch = this.sessionEpoch;
    const key = asset.filename.toLowerCase();
    const { sha256 } = asset;
    const incomplete = () => allowIncomplete && this.isHost && this.incompleteHostSamples.get(key)?.sha256 === sha256;
    const bound = () => incomplete() ||
      (this.currentAssets.embeddedSamples[key] ?? (!r2Available ? this.p2pAssets?.embeddedSamples[key] : undefined))?.sha256 === sha256;
    // Only a retained host binding can be retried while the next map awaits its ACK.
    if ((!mapId && !incomplete()) || !bound() || this.appliedEmbeddedShas.get(key) === sha256) return;
    const p2pAvailable = this.p2pAssets?.embeddedSamples[key]?.sha256 === sha256;
    const download = async (signal: AbortSignal, current: () => boolean) => {
      try {
        const blob = this.localAssetBlobs.get(sha256)?.blob ?? this.downloadedBlobs.get(sha256)
          ?? await this.fetchAssetBlobPreferP2p(code, sha256, { r2Available, p2pAvailable, signal, current });
        if (!current() || this.appliedEmbeddedShas.get(key) === sha256) return;
        await this.callbacks.onRemoteEmbeddedSample(asset.filename, blob, current);
        if (!current()) return;
        if (this.isHost) this.localAssetBlobs.set(sha256, { blob, contentType: blob.type || 'application/octet-stream' });
        this.markEmbeddedSampleApplied(key, sha256);
      } catch {
        // Viewer delivery is best effort. The host checks completion in finally.
      }
    };

    if (this.isHost) {
      const pending = this.pendingHostSampleDownloads.get(key);
      if (pending?.sha256 === sha256) return pending.promise;
      const { signal } = this.hostSampleAbort ??= new AbortController();
      // Register before fetching: shared transfers check ownership synchronously.
      const entry = { sha256, promise: Promise.resolve() };
      this.incompleteHostSamples.set(key, asset);
      this.pendingHostSampleDownloads.set(key, entry);
      const current = () => this.isHost && !signal.aborted && this.sessionEpoch === epoch &&
        this.pendingHostSampleDownloads.get(key) === entry && (this.currentMapId !== mapId || bound());
      entry.promise = download(signal, current).finally(() => {
        if (this.pendingHostSampleDownloads.get(key) !== entry) return;
        this.pendingHostSampleDownloads.delete(key);
        if (this.currentAssets.embeddedSamples[key]?.sha256 === sha256 && this.appliedEmbeddedShas.get(key) !== sha256) {
          this.failedHostSampleDownloads.set(key, sha256);
        }
      });
      return entry.promise;
    }

    if (!this.downloadAbort) {
      this.downloadAbort = new AbortController();
      this.downloadMapId = mapId;
    }
    const signal = this.downloadAbort.signal;
    const version = this.sampleVersions.get(key);
    return download(signal, () => !signal.aborted && this.sessionEpoch === epoch &&
      this.currentMapId === mapId && this.sampleVersions.get(key) === version && bound());
  }

  /**
   * 观众端同步远端资源（不中断在途下载！音频/背景与自定义音效并发拉取，优先 WebRTC P2P 直连，自动回退 R2）。
   */
  private async syncRemoteAssets(code: string, mapId: string): Promise<void> {
    if (this.currentMapId !== mapId) return;
    if (!this.downloadAbort || this.downloadMapId !== mapId) {
      this.downloadAbort?.abort();
      this.downloadAbort = new AbortController();
      this.downloadMapId = mapId;
      this.inFlightDownloads.clear();
    }
    const signal = this.downloadAbort.signal;
    const epoch = this.sessionEpoch;
    const current = () => !signal.aborted && this.sessionEpoch === epoch && this.currentMapId === mapId;

    const mirrorHealthy =
      this.activeMirrorSetId !== null && !this.failedMirrorSetIds.has(this.activeMirrorSetId);

    const r2 = this.currentAssets;
    const p2p = this.p2pAssets;

    const audioR2 = r2.audio;
    const audioP2p = mirrorHealthy ? null : (p2p?.audio ?? null);
    const audioRef = audioR2 ?? audioP2p;

    const bgR2 = r2.background;
    const bgP2p = mirrorHealthy ? null : (p2p?.background ?? null);
    const bgRef = bgR2 ?? bgP2p;

    const sampleMap = new Map<string, { ref: LiveAssetRef; r2Available: boolean }>();
    for (const [k, ref] of Object.entries(r2.embeddedSamples)) {
      sampleMap.set(k.toLowerCase(), {
        ref,
        r2Available: true,
      });
    }
    if (!mirrorHealthy && p2p) {
      for (const [k, ref] of Object.entries(p2p.embeddedSamples)) {
        const lower = k.toLowerCase();
        if (!sampleMap.has(lower)) {
          sampleMap.set(lower, { ref, r2Available: false });
        }
      }
    }

    const jobs: Array<() => Promise<void>> = [];

    if (audioRef && audioRef.sha256 !== this.appliedAudioSha) {
      jobs.push(async () => {
        const blob = await this.fetchAssetBlobPreferP2p(code, audioRef.sha256, {
          r2Available: Boolean(audioR2),
          p2pAvailable: Boolean(audioP2p),
          signal, current,
        });
        // Repeated welcomes/manifests share downloads, but decoding also needs a full buffer.
        const needed = () => current() && this.appliedAudioSha !== audioRef.sha256 &&
          (this.currentAssets.audio ?? this.p2pAssets?.audio)?.sha256 === audioRef.sha256;
        while (this.audioRead && needed()) await this.audioRead.catch(() => {});
        if (!needed()) return;
        this.audioRead = blob.arrayBuffer();
        try {
          const bytes = await this.audioRead;
          if (!needed()) return;
          this.appliedAudioSha = audioRef.sha256;
          this.callbacks.onRemoteAudio(audioRef.filename, bytes);
        } finally {
          this.audioRead = null;
        }
      });
    }

    if (!this.isViewingOtherDifficulty) {
      if (bgRef && bgRef.sha256 !== this.appliedBackgroundSha) {
        jobs.push(async () => {
          const blob = await this.fetchAssetBlobPreferP2p(code, bgRef.sha256, {
            r2Available: Boolean(bgR2),
            p2pAvailable: Boolean(bgP2p),
            signal, current,
          });
          if (!current() || this.isViewingOtherDifficulty) return;
          if (this.appliedBackgroundSha === bgRef.sha256) return;
          this.appliedBackgroundSha = bgRef.sha256;
          this.callbacks.onRemoteBackground(blob);
        });
      } else if (!bgRef && !mirrorHealthy && !this.hostMapSnapshot?.beatmap.events.background) {
        this.appliedBackgroundSha = null;
        this.callbacks.onRemoteBackground(null);
      }
    }

    for (const [lower, item] of sampleMap.entries()) {
      if (this.appliedEmbeddedShas.get(lower) === item.ref.sha256) continue;
      const version = this.sampleVersions.get(lower);
      jobs.push(async () => {
        if (!current() || version !== this.sampleVersions.get(lower)) return;
        await this.downloadSingleSample(code, item.ref, item.r2Available);
      });
    }

    if (jobs.length === 0) return;

    const hostId = this.ui.room?.hostClientId ?? null;
    const viaP2p = Boolean(!mirrorHealthy && hostId && this.rtc?.isAssetPeerOpen(hostId));
    let done = 0;
    const total = jobs.length;
    const showProgress = total >= 2 && this.ui.uploadProgress?.mode !== 'mirror-download';
    if (showProgress) {
      this.emitUi({
        uploadProgress: { done: 0, total, mode: 'download', percent: 0, viaP2p },
      });
    }

    let nextIdx = 0;
    const workerCount = Math.min(LIVE_DOWNLOAD_CONCURRENCY, jobs.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (nextIdx < jobs.length) {
          if (!current()) return;
          const job = jobs[nextIdx++];
          try {
            await job();
          } catch {
            // 单个资源失败不阻塞其余资源下载
          } finally {
            done++;
            if (showProgress && current() && this.ui.uploadProgress?.mode === 'download') {
              this.emitUi({
                uploadProgress:
                  done < total
                    ? { done, total, mode: 'download', percent: Math.floor((done / total) * 100), viaP2p }
                    : null,
              });
            }
          }
        }
      }),
    );
  }

  // ---- WebRTC P2P 二进制资源通道（hsb-live-assets） ----

  private sendP2pManifestToPeer(peerId: string): void {
    if (!this.isHost || !this.localFullManifest || !this.currentMapId || !this.rtc?.isAssetPeerOpen(peerId)) {
      return;
    }
    this.rtc.sendAssetControl(peerId, {
      type: 'manifest',
      mapId: this.currentMapId,
      assets: this.localFullManifest,
    });
  }

  private broadcastP2pManifest(): void {
    if (!this.isHost || !this.localFullManifest || !this.currentMapId || !this.rtc) return;
    for (const peerId of this.rtc.getOpenAssetPeerIds()) {
      this.sendP2pManifestToPeer(peerId);
    }
  }

  private handleP2pAssetControl(fromPeerId: string, payload: Record<string, unknown>): void {
    const type = payload.type;
    if (this.isHost) {
      if (type === 'request' && typeof payload.sha256 === 'string' && LIVE_SHA256_RE.test(payload.sha256)) {
        this.enqueueP2pSend(fromPeerId, payload.sha256);
      }
      return;
    }

    // 观众端只接收来自当前房主的 P2P 控制帧
    const hostClientId = this.ui.room?.hostClientId;
    if (!hostClientId || fromPeerId !== hostClientId) return;

    if (type === 'manifest' && typeof payload.mapId === 'string' && payload.assets && typeof payload.assets === 'object') {
      if (payload.mapId !== this.currentMapId || !this.ui.code) return;
      this.p2pAssets = sanitizeLiveAssetManifestClient(payload.assets);
      const nextAvail = this.computeAvailableDifficultyIds();
      if (!sameStringList(this.ui.availableDifficultyIds, nextAvail)) {
        this.emitUi({ availableDifficultyIds: nextAvail });
      }
      void this.syncRemoteAssets(this.ui.code, payload.mapId);
      return;
    }

    if (type === 'miss' && typeof payload.sha256 === 'string') {
      const pending = this.p2pPendingBySha.get(payload.sha256);
      if (pending) {
        this.settlePendingP2pTransfer(pending, new Error('P2P 资源暂不可用'));
      }
      return;
    }

    if (type === 'meta' && typeof payload.sha256 === 'string' && typeof payload.reqId === 'number') {
      const pending = this.p2pPendingBySha.get(payload.sha256);
      if (!pending) return;
      const size = typeof payload.size === 'number' ? payload.size : -1;
      if (!Number.isSafeInteger(size) || size < 0 || size > LIVE_MAX_BLOB_BYTES) {
        this.settlePendingP2pTransfer(pending, new Error('P2P 资源大小不合法'));
        return;
      }
      pending.reqId = payload.reqId;
      pending.expectedSize = size;
      pending.contentType = sanitizeP2pContentType(payload.contentType);
      this.p2pIncomingByReqId.set(payload.reqId, pending);
      this.bumpP2pTransferTimer(pending);
      return;
    }

    if (type === 'end' && typeof payload.reqId === 'number') {
      const pending = this.p2pIncomingByReqId.get(payload.reqId);
      if (!pending) return;
      this.p2pIncomingByReqId.delete(payload.reqId);
      this.p2pPendingBySha.delete(pending.sha256);
      if (pending.timer !== null) {
        globalThis.clearTimeout(pending.timer);
        pending.timer = null;
      }
      if (pending.receivedBytes !== pending.expectedSize) {
        pending.reject(new Error('P2P 资源接收不完整'));
        return;
      }
      const blob = new Blob(pending.chunks, { type: pending.contentType });
      void sha256Blob(blob)
        .then((actualSha) => {
          if (actualSha !== pending.sha256) {
            pending.reject(new Error('P2P 资源校验和不匹配'));
          } else {
            pending.resolve(blob);
          }
        })
        .catch(() => pending.reject(new Error('P2P 资源校验失败')));
    }
  }

  private handleP2pAssetBinary(fromPeerId: string, data: ArrayBuffer): void {
    const hostClientId = this.ui.room?.hostClientId;
    if (this.isHost || !hostClientId || fromPeerId !== hostClientId) return;
    const frame = decodeP2pAssetChunk(data);
    if (!frame) return;
    const pending = this.p2pIncomingByReqId.get(frame.reqId);
    if (!pending) return;
    pending.receivedBytes += frame.payload.byteLength;
    if (pending.receivedBytes > pending.expectedSize || pending.receivedBytes > LIVE_MAX_BLOB_BYTES) {
      this.settlePendingP2pTransfer(pending, new Error('P2P 资源超出声明长度'));
      return;
    }
    const copy = new Uint8Array(new ArrayBuffer(frame.payload.byteLength));
    copy.set(frame.payload);
    pending.chunks.push(copy);
    this.bumpP2pTransferTimer(pending);
  }

  private uploadLimitReached(sha256: string): boolean {
    const limit = this.uploadedToR2Shas.has(sha256) ? P2P_MAX_CONCURRENT_STREAMS : P2P_MAX_CONCURRENT_STREAMS * 2;
    return this.activeP2pUploads >= limit;
  }

  private enqueueP2pSend(peerId: string, sha256: string): void {
    if (!this.localAssetBlobs.has(sha256) || this.uploadLimitReached(sha256)) {
      this.rtc?.sendAssetControl(peerId, { type: 'miss', sha256 });
      return;
    }
    let queued = this.p2pQueuedShasByPeer.get(peerId);
    if (!queued) {
      queued = new Set();
      this.p2pQueuedShasByPeer.set(peerId, queued);
    }
    if (queued.has(sha256)) return;
    if (queued.size >= 32) {
      this.rtc?.sendAssetControl(peerId, { type: 'miss', sha256 });
      return;
    }
    queued.add(sha256);
    const prev = this.p2pSendChains.get(peerId) ?? Promise.resolve();
    const next = prev
      .then(() => {
        if (this.p2pQueuedShasByPeer.get(peerId) === queued) return this.streamBlobToPeer(peerId, sha256);
      })
      .catch(() => {})
      .finally(() => {
        const peerQueue = this.p2pQueuedShasByPeer.get(peerId);
        if (peerQueue && peerQueue === queued) {
          peerQueue.delete(sha256);
          if (peerQueue.size === 0) this.p2pQueuedShasByPeer.delete(peerId);
        }
        if (this.p2pSendChains.get(peerId) === next) {
          this.p2pSendChains.delete(peerId);
        }
      });
    this.p2pSendChains.set(peerId, next);
  }

  private async streamBlobToPeer(peerId: string, sha256: string): Promise<void> {
    const rtc = this.rtc;
    if (!rtc?.isAssetPeerOpen(peerId)) return;
    const current = () => this.rtc === rtc && rtc.isAssetPeerOpen(peerId);
    const entry = this.localAssetBlobs.get(sha256);
    if (!entry || this.uploadLimitReached(sha256)) {
      rtc.sendAssetControl(peerId, { type: 'miss', sha256 });
      return;
    }
    this.activeP2pUploads++;
    try {
      const reqId = this.nextP2pReqId++;
      if (
        !rtc.sendAssetControl(peerId, {
          type: 'meta',
          reqId,
          sha256,
          size: entry.blob.size,
          contentType: entry.contentType,
        })
      ) {
        return;
      }
      for (let offset = 0; offset < entry.blob.size; offset += P2P_ASSET_CHUNK_BYTES) {
        if (!current() || !(await rtc.waitForAssetDrain(peerId)) || !current()) return;
        const chunk = await entry.blob.slice(offset, offset + P2P_ASSET_CHUNK_BYTES).arrayBuffer();
        if (!current() || !rtc.sendAssetBinary(peerId, encodeP2pAssetChunk(reqId, new Uint8Array(chunk)))) return;
      }
      rtc.sendAssetControl(peerId, { type: 'end', reqId, sha256 });
    } finally {
      if (this.rtc === rtc) this.activeP2pUploads--;
    }
  }

  private bumpP2pTransferTimer(transfer: P2pIncomingTransfer): void {
    if (transfer.timer !== null) globalThis.clearTimeout(transfer.timer);
    transfer.timer = globalThis.setTimeout(() => {
      this.settlePendingP2pTransfer(transfer, new Error('P2P 资源传输超时'));
    }, P2P_IDLE_TIMEOUT_MS);
  }

  private settlePendingP2pTransfer(transfer: P2pIncomingTransfer, err: Error): void {
    if (transfer.timer !== null) {
      globalThis.clearTimeout(transfer.timer);
      transfer.timer = null;
    }
    if (transfer.reqId !== null) this.p2pIncomingByReqId.delete(transfer.reqId);
    if (this.p2pPendingBySha.get(transfer.sha256) === transfer) {
      this.p2pPendingBySha.delete(transfer.sha256);
    }
    transfer.reject(err);
  }

  private rejectAllPendingP2pTransfers(err: Error): void {
    for (const transfer of [...this.p2pPendingBySha.values()]) {
      this.settlePendingP2pTransfer(transfer, err);
    }
    this.p2pPendingBySha.clear();
    this.p2pIncomingByReqId.clear();
  }

  // Multiple asset syncs may overlap. Hold the slot through checksum verification,
  // when the receiver can still have a whole blob in memory.
  private async fetchBlobViaP2p(hostId: string, sha256: string, signal?: AbortSignal): Promise<Blob> {
    const rtc = this.rtc;
    while (this.activeP2pDownloads >= P2P_MAX_CONCURRENT_STREAMS) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (this.waitingP2pDownloads.size >= 32) throw new Error('P2P 资源队列已满');
      await new Promise<void>(resolve => {
        const wake = () => {
          this.waitingP2pDownloads.delete(wake);
          signal?.removeEventListener('abort', wake);
          resolve();
        };
        this.waitingP2pDownloads.add(wake);
        signal?.addEventListener('abort', wake, { once: true });
      });
      if (rtc !== this.rtc) throw new Error('P2P 资源通道已切换');
    }
    this.activeP2pDownloads++;
    try {
      return await this.requestP2pBlob(hostId, sha256, signal);
    } finally {
      this.activeP2pDownloads--;
      this.waitingP2pDownloads.values().next().value?.();
    }
  }

  private requestP2pBlob(hostId: string, sha256: string, signal?: AbortSignal): Promise<Blob> {
    if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
    if (!this.rtc?.isAssetPeerOpen(hostId)) return Promise.reject(new Error('P2P 资源通道未就绪'));
    if (this.p2pPendingBySha.has(sha256)) return Promise.reject(new Error('P2P 重复请求'));

    return new Promise<Blob>((resolve, reject) => {
      const transfer: P2pIncomingTransfer = {
        sha256,
        reqId: null,
        expectedSize: -1,
        contentType: 'application/octet-stream',
        receivedBytes: 0,
        chunks: [],
        timer: null,
        resolve: (blob) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(blob);
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
      };
      const onAbort = () => {
        this.settlePendingP2pTransfer(transfer, new DOMException('Aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.p2pPendingBySha.set(sha256, transfer);
      this.bumpP2pTransferTimer(transfer);

      if (!this.rtc?.sendAssetControl(hostId, { type: 'request', sha256 })) {
        this.settlePendingP2pTransfer(transfer, new Error('发送 P2P 资源请求失败'));
      }
    });
  }

  private teardownConnections(clearCache: boolean): void {
    this.abortHostSampleDownloads();
    this.hostProjectSetId = null;
    this.serverSupportsSnapshotAck = false;
    this.clearUnconfirmedHostSnapshot();
    this.stopHeartbeat();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.brushFlushTimer !== null) {
      window.clearTimeout(this.brushFlushTimer);
      this.brushFlushTimer = null;
    }
    this.uploadAbort?.abort();
    this.uploadAbort = null;
    this.downloadAbort?.abort();
    this.downloadAbort = null;
    this.downloadMapId = null;
    this.inFlightDownloads.clear();
    this.inFlightMirrorArchives.clear();
    this.resetRtcMesh();
    this.reconnectAttempts = 0;
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close(1000, 'client-leave');
      } catch {
        // ignore
      }
    }
    this.cursorsMap.clear();
    this.selectionsMap.clear();
    this.previewsMap.clear();
    this.strokesMap.clear();
    this.pendingLocalOps.clear();
    this.reconciling = false;
    this.pendingHostSnapshot = null;
    this.hostMapSwitchPending = false;
    this.awaitingAuthoritativeMap = false;
    this.pendingBrush = null;
    this.lastWsPresenceSentAt = 0;
    this.lastWsPreviewSentAt = 0;
    this.lastWsRelayPresenceByPeer.clear();
    this.lastSentViewerPresenceKey = null;
    if (clearCache) {
      this.sampleVersions.clear();
      this.downloadedBlobs.clear();
      this.cachedDifficulties.clear();
      this.uploadedAssetRefs.clear();
      this.hostUploadedTasks.clear();
      this.hostPublishedMirror = null;
      this.unpublishedAssetsMapId = null;
      this.uploadedToR2Shas.clear();
      this.localAssetBlobs.clear();
      this.localFullManifest = null;
      this.hostLocalAssets = null;
      this.hostFullUploadStartedForMapId = null;
      this.p2pAssets = null;
      this.mirrorArchiveCache.clear();
      this.failedMirrorSetIds.clear();
      this.activeMirrorSetId = null;
      this.activeMirrorArchive = null;
      this.mirrorDifficultyEntries.clear();
      this.appliedMirrorAudioSetId = null;
      this.appliedMirrorBgKey = null;
      this.appliedMirrorSamples.clear();
      this.mirrorSampleFilenames.clear();
      this.hostMapSnapshot = null;
      this.appliedAudioSha = null;
      this.appliedBackgroundSha = null;
      this.appliedEmbeddedShas.clear();
      this.currentAssets = { audio: null, background: null, embeddedSamples: {} };
      this.editToken = null;
      this.currentMapId = null;
      this.iceServers = undefined;
    }
    this.bumpOverlay();
  }
}
