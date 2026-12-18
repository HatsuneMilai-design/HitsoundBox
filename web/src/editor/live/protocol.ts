import { collectLibraryEntryKeys, MAX_COMPOSITE_SAMPLE_LAYERS } from '../hitsound/compositeSamples';
// 协同直播房间共享协议（前端编辑器 + Cloudflare Worker / LiveRoomDO 共用，零 DOM 与环境依赖）。

import type { DifficultyEntry, DifficultySet } from '../beatmap/difficultySet';
import type {
  BeatmapMetadata,
  BeatmapSampleSource,
  DifficultySettings,
  EditorBeatmapData,
  HitObject,
  TimingPointRow,
} from '../beatmap/types';
import { normalizeBookmarks } from '../beatmap/bookmarks';

export const LIVE_ROOM_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
export const LIVE_ROOM_CODE_LEN = 6;
export const LIVE_ROOM_CODE_RE = /^[23456789abcdefghjkmnpqrstuvwxyz]{4,12}$/;
export const LIVE_SHA256_RE = /^[0-9a-f]{64}$/;

export const LIVE_MAX_PARTICIPANTS = 16;
export const LIVE_MAX_GUESTS_PER_IP = 4;
export const LIVE_WS_CLOSE_REPLACED = 4001;
export const LIVE_GUEST_ID_RE = /^[a-z0-9_-]{12,64}$/i;
export const LIVE_HOST_GRACE_MS = 120_000;
export const LIVE_ROOM_TTL_MS = 4 * 60 * 60 * 1000;
export const LIVE_CLOSED_RETAIN_MS = 5 * 60 * 1000;
export const LIVE_MAX_BLOB_BYTES = 32 * 1024 * 1024;
export const LIVE_MAX_ROOM_BYTES = 96 * 1024 * 1024;
export const LIVE_MAX_ROOM_BLOBS = 300;
export const LIVE_MAX_EMBEDDED_SAMPLE_KEYS = LIVE_MAX_ROOM_BLOBS;
export const LIVE_BATCH_MAX_ITEMS = 16;
export const LIVE_BATCH_MAX_BYTES = 4 * 1024 * 1024;
export const LIVE_BATCH_ITEM_MAX_BYTES = 512 * 1024;
export const LIVE_MAX_SNAPSHOT_BYTES = 1_750_000;
// Timing replacements carry the full list, including in a batch. Keep the old
// budget for everything else and the snapshot ceiling for the whole frame.
export const LIVE_MAX_OP_BYTES = LIVE_MAX_SNAPSHOT_BYTES;
const LIVE_STANDARD_OP_BYTES = 512_000;
export const LIVE_MAX_DIFFICULTIES = 64;
export const LIVE_MAX_BACKGROUND_FILES = 64;
export const LIVE_MAX_DIFFICULTY_BLOB_BYTES = 8 * 1024 * 1024;
export const LIVE_MAX_CHAT_LENGTH = 200;
export const LIVE_MAX_CHAT_HISTORY = 200;
export const LIVE_CHAT_COOLDOWN_MS = 350;
export const LIVE_MAX_COORD = 131_072;
export const LIVE_MAX_HIT_OBJECTS = 20_000;
export const LIVE_MAX_TIMING_POINTS = 10_000;

/** 自动消失画笔节奏：松手后停留 2.5s，随后 1.5s 平滑淡出。 */
export const LIVE_BRUSH_HOLD_MS = 2500;
export const LIVE_BRUSH_FADE_MS = 1500;
/** 游玩区跨时间点过滤阈值：仅显示相差 ±3 秒内（或同一跟随目标）成员的光标与画笔。 */
export const LIVE_TIME_PROXIMITY_MS = 3000;

/** 16 个高对比度暗色主题成员专属色（首位粉色留给主播）。 */
export const LIVE_PALETTE = [
  '#ff66ab',
  '#38bdf8',
  '#34d399',
  '#fbbf24',
  '#a78bfa',
  '#fb7185',
  '#2dd4bf',
  '#f97316',
  '#60a5fa',
  '#a3e635',
  '#e879f9',
  '#facc15',
  '#4ade80',
  '#818cf8',
  '#f472b6',
  '#22d3ee',
] as const;

export function pickLiveColor(index: number): string {
  const safe = Math.abs(Math.trunc(index)) % LIVE_PALETTE.length;
  return LIVE_PALETTE[safe];
}

export function sanitizeLiveUsername(raw: unknown, fallback = '访客'): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = Array.from(raw)
    .filter((ch) => {
      const cp = ch.codePointAt(0) ?? 0;
      return cp >= 0x20 && cp !== 0x7f;
    })
    .join('')
    .trim()
    .slice(0, 24);
  return cleaned || fallback;
}

/** 清洗单条直播聊天正文：折叠换行/制表符、剔除控制字符并按码点上限截断。 */
export function sanitizeLiveChatText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const collapsed = raw.replace(/[\r\n\t]+/g, ' ');
  const safeChars = Array.from(collapsed).filter((ch) => {
    const cp = ch.codePointAt(0) ?? 0;
    return cp >= 0x20 && cp !== 0x7f;
  });
  const trimmed = safeChars.join('').trim();
  if (!trimmed) return '';
  const chars = Array.from(trimmed);
  return chars.length > LIVE_MAX_CHAT_LENGTH ? chars.slice(0, LIVE_MAX_CHAT_LENGTH).join('').trim() : trimmed;
}

export function sanitizeLiveGuestId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return LIVE_GUEST_ID_RE.test(trimmed) ? trimmed : null;
}

export function isValidLiveRoomCode(raw: unknown): raw is string {
  return typeof raw === 'string' && LIVE_ROOM_CODE_RE.test(raw);
}

/** 从短链 URL 或路径（如 https://hitsoundbox.com/l/k7m3x9、/l/k7m3x9）提取房间短码；纯短码需开启 allowBareCode。 */
export function parseLiveRoomCodeFromInput(raw: string, allowBareCode = false): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (allowBareCode && LIVE_ROOM_CODE_RE.test(lower)) return lower;
  const pathMatch = /^\/l\/([a-z0-9]{4,12})\/?$/i.exec(trimmed);
  if (pathMatch && LIVE_ROOM_CODE_RE.test(pathMatch[1].toLowerCase())) return pathMatch[1].toLowerCase();
  try {
    const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    const m = /^\/l\/([a-z0-9]{4,12})\/?$/i.exec(url.pathname);
    if (m && LIVE_ROOM_CODE_RE.test(m[1].toLowerCase())) return m[1].toLowerCase();
  } catch {
    return null;
  }
  return null;
}

export interface LiveAssetRef {
  filename: string;
  sha256: string;
  size: number;
  contentType?: string;
}

export interface LiveAssetManifest {
  audio: LiveAssetRef | null;
  background: LiveAssetRef | null;
  /** 按小写 filename 索引的谱面内嵌自定义音效。 */
  embeddedSamples: Record<string, LiveAssetRef>;
  /** 按难度 id 索引的谱面集其余难度 JSON（按需拉取，不撑爆 WS 快照）。 */
  difficulties?: Record<string, LiveAssetRef>;
  /** 按小写 filename 索引的谱面集其余难度背景图（按需拉取）。 */
  backgroundFiles?: Record<string, LiveAssetRef>;
  /** 已上传 osu! 官网的谱面集 ID：观众优先直连镜像（Sayo / osu.direct）加载音频、背景、原包音效与多难度，无需主播本地上传。 */
  mirrorSetId?: number;
  /** 房主实际素材摘要；空字典表示仍在准备，旧版房间没有此字段。 */
  mirrorHashes?: Record<string, string>;
}

export function sanitizeMirrorHashes(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const hashes: Record<string, string> = Object.create(null);
  for (const [key, value] of Object.entries(raw).slice(0, LIVE_MAX_ROOM_BLOBS + 2)) {
    if (key !== 'audio' && key !== 'background' &&
      !(key.startsWith('sample:') && key.length > 7 && key.length <= 267 && isSafeLiveRecordKey(key.slice(7)))) continue;
    if (typeof value === 'string' && LIVE_SHA256_RE.test(value)) hashes[key.toLowerCase()] = value;
  }
  return hashes;
}

export interface LiveMapSnapshot {
  mapId: string;
  /** 所属谱面集标识（同谱面集切难度保持不变，用于音频复用与观众多难度状态协调）。 */
  setId?: string | null;
  rev: number;
  beatmap: EditorBeatmapData;
  formatVersion: number;
  sampleMap: Record<string, string>;
  /** 谱面集难度清单（null / 缺省 = 单难度）。 */
  difficultySet?: DifficultySet | null;
  assets: LiveAssetManifest;
}

export type LiveAtomicOp =
  | { kind: 'add-objects'; objects: HitObject[] }
  | { kind: 'remove-objects'; ids: string[] }
  | { kind: 'update-objects'; objects: HitObject[] }
  | { kind: 'replace-timing-points'; timingPoints: TimingPointRow[] }
  | { kind: 'set-bookmarks'; bookmarks: number[] }
  | { kind: 'set-sample-file'; key: string; source: BeatmapSampleSource | null; asset?: LiveAssetRef }
  | { kind: 'set-difficulty'; difficulty: DifficultySettings }
  | { kind: 'set-metadata'; metadata: BeatmapMetadata }
  | { kind: 'set-general'; general: EditorBeatmapData['general'] }
  | { kind: 'set-colours'; colours: EditorBeatmapData['colours'] }
  | { kind: 'set-background'; background: string | null | undefined }
  | { kind: 'batch'; ops: LiveAtomicOp[] };

/** A batch conflicts if any of its writes intersects the other operation. */
export function liveOpsConflict(a: LiveAtomicOp, b: LiveAtomicOp): boolean {
  const writes = new Set<string>();
  function visit(op: LiveAtomicOp, check: boolean): boolean {
    const touch = (key: string) => {
      if (check) return writes.has(key);
      writes.add(key);
      return false;
    };
    switch (op.kind) {
      case 'batch': return op.ops.some(child => visit(child, check));
      // Stable time sorting preserves insertion order, so ties must follow server order.
      case 'add-objects':
      case 'update-objects': return op.objects.some(obj =>
        touch('object:' + obj.id) || touch('time:' + Math.round(obj.time)));
      case 'remove-objects': return op.ids.some(id => touch('object:' + id));
      case 'set-sample-file': {
        const slot = touch('sample:' + op.key.toLowerCase());
        const file = op.asset ? touch('asset:' + op.asset.filename.toLowerCase()) : false;
        return slot || file;
      }
      default: return touch(op.kind);
    }
  }
  visit(a, false);
  return visit(b, true);
}

function usesPipeLibraryKey(source: BeatmapSampleSource | null | undefined): boolean {
  return !!source && collectLibraryEntryKeys(source).some(key => key.includes('|'));
}

export function liveOpUsesPipeLibraryKey(op: LiveAtomicOp): boolean {
  switch (op.kind) {
    case 'batch': return op.ops.some(liveOpUsesPipeLibraryKey);
    case 'set-sample-file': return usesPipeLibraryKey(op.source);
    case 'add-objects':
    case 'update-objects': return op.objects.some(obj => usesPipeLibraryKey(obj.hitSample?.sampleRef));
    default: return false;
  }
}

/** Only call on validated operations. -1 means the operation does not replace timing. */
export function liveTimingReplacementSize(op: LiveAtomicOp): number {
  if (op.kind === 'replace-timing-points') return op.timingPoints.length;
  if (op.kind !== 'batch') return -1;
  return op.ops.reduce((max, child) => Math.max(max, liveTimingReplacementSize(child)), -1);
}

export function fitsLiveOpBytes(op: LiveAtomicOp, bytes: number): boolean {
  if (bytes <= LIVE_STANDARD_OP_BYTES) return true;
  if (bytes > LIVE_MAX_OP_BYTES) return false;
  // Discount only the actual timing arrays, never other children in a mixed batch.
  const timingBytes = (change: LiveAtomicOp): number => {
    if (change.kind === 'batch') return change.ops.reduce((n, child) => n + timingBytes(child), 0);
    return change.kind === 'replace-timing-points'
      ? new TextEncoder().encode(JSON.stringify(change.timingPoints)).byteLength - 2 : 0;
  };
  return bytes - timingBytes(op) <= LIVE_STANDARD_OP_BYTES;
}

export interface LiveParticipant {
  clientId: string;
  username: string;
  color: string;
  isHost: boolean;
  isGuest: boolean;
  osuId: number | null;
  /** 已登录玩家的头像 URL（游客为 null/缺省）。 */
  avatar?: string | null;
  canEdit: boolean;
  timeMs: number;
  isPlaying: boolean;
  rate: number;
  followClientId: string | null;
  /** 成员当前查看的难度 id（缺省视为与主播当前难度一致）。 */
  difficultyId?: string | null;
}

export interface LiveRoomSettings {
  hostClientId: string | null;
  hostUsername: string;
  hostConnected: boolean;
  hostGraceUntil: number | null;
  allowAllEdit: boolean;
  allowViewerDraw: boolean;
  /** 缺省（兼容旧服务端）视为 true。 */
  allowViewerChat?: boolean;
}

export interface LiveChatMessage {
  id: string;
  /** 发送端生成的幂等去重键，用于将本地乐观消息合并为服务端权威消息。 */
  clientMsgId?: string;
  from: string;
  username: string;
  color: string;
  isHost: boolean;
  text: string;
  sentAt: number;
}

export interface LiveIceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export type LiveRtcSignal =
  | { kind: 'offer'; sdp: string; assetChannel?: boolean }
  | { kind: 'answer'; sdp: string; assetChannel?: boolean }
  | { kind: 'ice'; candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null }
  | { kind: 'asset-fallback'; mapId: string; missingSamples?: string[]; missingHashes?: string[] };

export interface LivePresencePayload {
  kind: 'presence';
  from: string;
  timeMs: number;
  isPlaying: boolean;
  rate: number;
  followClientId: string | null;
  /** 发送端当前查看的难度 id（缺省视为与主播当前难度一致）。 */
  difficultyId?: string | null;
  area: 'playfield' | 'timeline' | null;
  /** playfield: osu! 512×384 坐标；timeline: x=毫秒时间, y=相对纵坐标 [0..1]。 */
  cursor: { x: number; y: number } | null;
  selectedIds: string[];
}

export interface LivePreviewPayload {
  kind: 'preview';
  from: string;
  mapId: string;
  /** 正在拖拽/旋转缩放/放置的物件预览；null 表示结束预览。 */
  objects: HitObject[] | null;
}

export interface LiveBrushPayload {
  kind: 'brush';
  from: string;
  strokeId: string;
  phase: 'start' | 'move' | 'end';
  /** 作画时刻的谱面时间（ms），用于跨时间点邻近过滤。 */
  timeMs: number;
  color: string;
  /** osu! 512×384 逻辑坐标点序列。 */
  points: [number, number][];
}

export type LiveEphemeralMessage = LivePresencePayload | LivePreviewPayload | LiveBrushPayload;

export type LiveClientToServerMessage =
  | { type: 'map-snapshot'; snapshot: LiveMapSnapshot }
  | { type: 'assets-updated'; mapId: string; assets: LiveAssetManifest; fillMissingSamples?: boolean }
  | { type: 'op'; opId: string; mapId: string; op: LiveAtomicOp }
  | { type: 'set-permissions'; targetClientId?: string; canEdit?: boolean; allowAllEdit?: boolean; allowViewerDraw?: boolean; allowViewerChat?: boolean }
  | { type: 'chat'; clientMsgId: string; text: string }
  | { type: 'rename'; username: string }
  | { type: 'close-room' }
  | { type: 'rtc-signal'; to: string; signal: LiveRtcSignal }
  | { type: 'ephemeral'; payload: LiveEphemeralMessage }
  | { type: 'ping'; t: number };

export type LiveServerToClientMessage =
  | {
      type: 'welcome';
      snapshotAck?: boolean;
      code: string;
      self: LiveParticipant;
      room: LiveRoomSettings;
      participants: LiveParticipant[];
      map: LiveMapSnapshot | null;
      editToken: string | null;
      iceServers?: LiveIceServer[];
      chatHistory?: LiveChatMessage[];
    }
  | { type: 'participant-joined'; participant: LiveParticipant }
  | { type: 'participant-left'; clientId: string }
  | { type: 'participant-updated'; participant: LiveParticipant }
  | { type: 'room-settings'; room: LiveRoomSettings }
  | { type: 'edit-token'; editToken: string | null }
  | { type: 'map-snapshot-ack'; mapId: string; rev: number }
  | { type: 'map-snapshot'; snapshot: LiveMapSnapshot }
  | { type: 'assets-updated'; mapId: string; assets: LiveAssetManifest }
  | { type: 'op'; rev: number; mapId: string; actorId: string; opId: string; op: LiveAtomicOp }
  | { type: 'chat'; message: LiveChatMessage }
  | { type: 'rtc-signal'; from: string; signal: LiveRtcSignal }
  | { type: 'ephemeral'; payload: LiveEphemeralMessage }
  | { type: 'room-closed'; reason: string }
  | { type: 'error'; message: string; snapshotMapId?: string; opId?: string; clientMsgId?: string; authoritativeMap?: LiveMapSnapshot }
  | { type: 'pong'; t: number };

export interface LiveCreateRoomResponse {
  code: string;
  shareUrl: string;
  wsUrl: string;
  editToken: string;
  expiresAt: number;
  self: LiveParticipant;
  iceServers?: LiveIceServer[];
}

export interface LiveJoinTicketResponse {
  code: string;
  shareUrl: string;
  wsUrl: string;
  roomTitle: string;
  hostUsername: string;
  self: LiveParticipant;
  iceServers?: LiveIceServer[];
}

/** 将原子操作应用到纯数据对象（用于 DO 权威状态同步，不依赖 EditorBeatmap 类）。 */
export function applyLiveOpToData(
  data: EditorBeatmapData,
  assets: LiveAssetManifest,
  op: LiveAtomicOp,
  depth = 0,
): void {
  if (depth > 8) return;
  switch (op.kind) {
    case 'add-objects': {
      const existing = new Set(data.hitObjects.map((o) => o.id));
      let added = false;
      for (const obj of op.objects) {
        if (!obj || typeof obj.id !== 'string' || existing.has(obj.id)) continue;
        existing.add(obj.id);
        data.hitObjects.push(structuredClone(obj));
        added = true;
      }
      if (added) data.hitObjects.sort((a, b) => a.time - b.time);
      break;
    }
    case 'remove-objects': {
      if (op.ids.length === 0) break;
      const removeSet = new Set(op.ids);
      data.hitObjects = data.hitObjects.filter((o) => !removeSet.has(o.id));
      break;
    }
    case 'update-objects': {
      if (op.objects.length === 0) break;
      const patchById = new Map<string, HitObject>();
      for (const obj of op.objects) {
        if (obj && typeof obj.id === 'string') patchById.set(obj.id, obj);
      }
      let timeChanged = false;
      for (let i = 0; i < data.hitObjects.length; i++) {
        const cur = data.hitObjects[i];
        const next = patchById.get(cur.id);
        if (!next) continue;
        if (cur.time !== next.time) timeChanged = true;
        data.hitObjects[i] = structuredClone(next);
      }
      if (timeChanged) data.hitObjects.sort((a, b) => a.time - b.time);
      break;
    }
    case 'replace-timing-points': {
      data.timingPoints = structuredClone(op.timingPoints).sort((a, b) => {
        if (a.time !== b.time) return a.time - b.time;
        return a.uninherited === b.uninherited ? 0 : a.uninherited ? -1 : 1;
      });
      break;
    }
    case 'set-bookmarks': {
      data.editor.bookmarks = normalizeBookmarks(op.bookmarks);
      break;
    }
    case 'set-sample-file': {
      const key = op.key.toLowerCase();
      if (!isSafeLiveRecordKey(key)) break;
      if (op.source === null) {
        delete data.sampleFiles[key];
      } else {
        data.sampleFiles[key] = structuredClone(op.source);
        if (op.asset && LIVE_SHA256_RE.test(op.asset.sha256) && isSafeLiveRecordKey(op.asset.filename)) {
          assets.embeddedSamples[op.asset.filename.toLowerCase()] = { ...op.asset };
        }
      }
      break;
    }
    case 'set-general': data.general = structuredClone(op.general); break;
    case 'set-colours': data.colours = structuredClone(op.colours); data.colours.custom = Object.assign(Object.create(null), op.colours.custom); break;
    case 'set-background': data.events.background = op.background ?? undefined; break;
    case 'set-difficulty': {
      if (isPlainRecord(op.difficulty)) {
        const next = { ...data.difficulty };
        for (const key of ['hp', 'cs', 'od', 'ar', 'sliderMultiplier', 'sliderTickRate'] as const) {
          const val = op.difficulty[key];
          if (typeof val === 'number' && Number.isFinite(val)) next[key] = val;
        }
        data.difficulty = next;
      }
      break;
    }
    case 'set-metadata': {
      if (isPlainRecord(op.metadata)) {
        const next = { ...data.metadata };
        for (const key of ['title', 'titleUnicode', 'artist', 'artistUnicode', 'creator', 'version', 'source', 'tags'] as const) {
          const val = op.metadata[key];
          if (typeof val === 'string') next[key] = val;
        }
        for (const key of ['beatmapId', 'beatmapSetId'] as const) {
          const val = op.metadata[key];
          if (typeof val === 'number' && Number.isFinite(val)) next[key] = val;
        }
        data.metadata = next;
      }
      break;
    }
    case 'batch': {
      for (const child of op.ops) applyLiveOpToData(data, assets, child, depth + 1);
      break;
    }
  }
}

const FORBIDDEN_LIVE_RECORD_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '__definegetter__',
  '__definesetter__',
  '__lookupgetter__',
  '__lookupsetter__',
]);

export function isSafeLiveRecordKey(key: string): boolean {
  return !FORBIDDEN_LIVE_RECORD_KEYS.has(key.toLowerCase());
}

export function isBoundedLiveCoord(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= LIVE_MAX_COORD;
}

function isSafeControlFreeString(raw: unknown, maxLen: number): raw is string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > maxLen) return false;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

export function isValidLiveSampleSource(raw: unknown): boolean {
  if (!isPlainRecord(raw)) return false;
  if (raw.kind !== 'composite') return isValidLiveSampleLayer(raw);
  return Array.isArray(raw.layers) && raw.layers.length >= 2 && raw.layers.length <= MAX_COMPOSITE_SAMPLE_LAYERS &&
    Array.from(raw.layers).every(isValidLiveSampleLayer);
}

const WINDOWS_RESERVED_SEGMENT_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9]) *(\.|$)/i;

export function isSafeLiveAssetPath(filename: unknown): filename is string {
  if (!isSafeControlFreeString(filename, 260) || !isSafeLiveRecordKey(filename)) return false;
  if (filename.includes('\\') || filename.includes(':') || /[<>:"|?*]/.test(filename)) return false;
  const parts = filename.split('/');
  if (!parts.length) return false;
  return parts.every(
    (part) =>
      part.length > 0 &&
      part !== '.' &&
      part !== '..' &&
      !/[. ]$/.test(part) &&
      !WINDOWS_RESERVED_SEGMENT_RE.test(part),
  );
}

function isValidLiveSampleLayer(raw: unknown): boolean {
  if (isPlainRecord(raw) && raw.kind === 'default') {
    return isBank(raw.bank) && isSafeControlFreeString(raw.name, 260) &&
      /^[a-z0-9_-]+$/i.test(raw.name) && isSafeLiveRecordKey(raw.name);
  }
  if (!isPlainRecord(raw)) return false;
  if (raw.kind === 'embedded') {
    return isSafeLiveAssetPath(raw.filename);
  }
  if (raw.kind === 'library') {
    if (!isSafeControlFreeString(raw.entryKey, 260)) return false;
    const isDot = (part: string) => part === '.' || part === '..';
    const validBase = (base: string) =>
      /^\/(?:community\/\d+|sounds|sounds-extra|samples(?:\/[\w.-]+)*)$/.test(base) && !base.split('/').some(isDot);
    const sep = raw.entryKey.indexOf('|');
    if (sep > 0 && !validBase(raw.entryKey.slice(0, sep))) return false;
    const path = raw.entryKey.slice(sep + 1);
    if (path.includes('|') || path.includes('://') || path.includes('\\') ||
        path.split('/').some(part => !part || isDot(part))) return false;
    return raw.localBase === undefined || (isSafeControlFreeString(raw.localBase, 260) && validBase(raw.localBase));
  }
  return false;
}

export function isValidLiveAssetRefInput(ref: unknown, maxSize = LIVE_MAX_BLOB_BYTES): ref is LiveAssetRef {
  if (!isPlainRecord(ref)) return false;
  if (!isSafeLiveAssetPath(ref.filename)) return false;
  if (typeof ref.sha256 !== 'string' || !LIVE_SHA256_RE.test(ref.sha256)) return false;
  if (typeof ref.size !== 'number' || !Number.isFinite(ref.size) || ref.size < 0 || ref.size > maxSize) return false;
  if (ref.contentType !== undefined && (typeof ref.contentType !== 'string' || ref.contentType.length > 128)) {
    return false;
  }
  return true;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
}

export function isValidSnapshotBeatmap(raw: unknown): raw is EditorBeatmapData {
  if (!isPlainRecord(raw)) return false;
  if (!isPlainRecord(raw.metadata) || !isPlainRecord(raw.difficulty) || !isPlainRecord(raw.editor)) return false;
  if (!isPlainRecord(raw.sampleFiles)) return false;
  for (const k of Object.keys(raw.sampleFiles)) {
    if (!isSafeLiveRecordKey(k) || !isValidLiveSampleSource(raw.sampleFiles[k])) return false;
  }
  if (!Array.isArray(raw.hitObjects) || raw.hitObjects.length > LIVE_MAX_HIT_OBJECTS) return false;
  for (const obj of raw.hitObjects) {
    if (!isValidLiveHitObject(obj)) return false;
  }
  if (!Array.isArray(raw.timingPoints) || raw.timingPoints.length > LIVE_MAX_TIMING_POINTS) return false;
  for (const tp of raw.timingPoints) {
    if (!isPlainRecord(tp) || typeof tp.time !== 'number' || !Number.isFinite(tp.time) || typeof tp.beatLength !== 'number' || !Number.isFinite(tp.beatLength)) {
      return false;
    }
  }
  return true;
}

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

const isBank = (v: unknown) => v === 'normal' || v === 'soft' || v === 'drum';
const validFlags = (v: unknown) => isPlainRecord(v) && ['whistle', 'finish', 'clap'].every(k => v[k] === undefined || typeof v[k] === 'boolean');
const validBanks = (v: unknown) => isPlainRecord(v) && ['normalSet', 'additionSet'].every(k => v[k] === undefined || isBank(v[k]));
export function isValidLiveColours(v: unknown): boolean {
  return isPlainRecord(v) && Array.isArray(v.combo) && v.combo.every(c => Array.isArray(c) && c.length === 3 && c.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) && isPlainRecord(v.custom) && Object.entries(v.custom).every(([k, value]) => isSafeLiveRecordKey(k) && typeof value === 'string' && value.length <= 260 && !hasControlChars(value));
}
export function isValidLiveHitObject(raw: unknown): boolean {
  if (!isPlainRecord(raw)) return false;
  if (typeof raw.id !== 'string' || raw.id.length === 0 || raw.id.length > 128) return false;
  if (raw.kind !== 'circle' && raw.kind !== 'slider' && raw.kind !== 'spinner') return false;
  if (typeof raw.time !== 'number' || !Number.isFinite(raw.time)) return false;
  if (!isBoundedLiveCoord(raw.x) || !isBoundedLiveCoord(raw.y)) return false;
  if (raw.hitSound !== undefined && !validFlags(raw.hitSound)) return false;
  if (raw.hitSample !== undefined) {
    const h = raw.hitSample;
    if (!validBanks(h) || !isPlainRecord(h)) return false;
    if (['index', 'customIndex', 'volume'].some(k => h[k] !== undefined && (typeof h[k] !== 'number' || !Number.isFinite(h[k])))) return false;
    if (h.rawFilename !== undefined && (typeof h.rawFilename !== 'string' || h.rawFilename.length > 260 || hasControlChars(h.rawFilename) || /[/\\:]/.test(h.rawFilename) || h.rawFilename.includes('..'))) return false;
    if (h.sampleRef !== undefined && (!isPlainRecord(h.sampleRef) || h.sampleRef.kind !== 'library' ||
        !isValidLiveSampleLayer(h.sampleRef))) return false;
  }
  if (raw.kind === 'spinner') {
    if (typeof raw.endTime !== 'number' || !Number.isFinite(raw.endTime)) return false;
  }
  if (raw.kind === 'slider') {
    if (
      typeof raw.spanCount !== 'number' ||
      !Number.isInteger(raw.spanCount) ||
      raw.spanCount < 1 ||
      raw.spanCount > 4096
    ) {
      return false;
    }
    if (
      raw.pixelLength !== null &&
      raw.pixelLength !== undefined &&
      (typeof raw.pixelLength !== 'number' || !Number.isFinite(raw.pixelLength) || raw.pixelLength < 0 || raw.pixelLength > 10_000_000)
    ) {
      return false;
    }
    if (!Array.isArray(raw.curvePoints) || raw.curvePoints.length > 512) return false;
    for (const pt of raw.curvePoints) {
      if (!isPlainRecord(pt) || !isBoundedLiveCoord(pt.x) || !isBoundedLiveCoord(pt.y)) {
        return false;
      }
    }
    if (raw.edgeSounds !== undefined && (!Array.isArray(raw.edgeSounds) || raw.edgeSounds.length > 4097 || !raw.edgeSounds.every(validFlags))) {
      return false;
    }
    if (raw.edgeSets !== undefined && (!Array.isArray(raw.edgeSets) || raw.edgeSets.length > 4097 || !raw.edgeSets.every(validBanks))) {
      return false;
    }
  }
  return true;
}

export function isValidLiveTimingPoint(raw: unknown): boolean {
  if (!isPlainRecord(raw)) return false;
  if (typeof raw.time !== 'number' || !Number.isFinite(raw.time)) return false;
  if (typeof raw.beatLength !== 'number' || !Number.isFinite(raw.beatLength)) return false;
  return true;
}

/** 校验房间入站原子操作结构，拒绝畸形、原型键或超大载荷。 */
export function isValidLiveOp(op: unknown, depth = 0): op is LiveAtomicOp {
  if (!isPlainRecord(op) || depth > 8) return false;
  const o = op;
  switch (o.kind) {
    case 'add-objects':
    case 'update-objects':
      return Array.isArray(o.objects) && o.objects.length <= 2000 && o.objects.every(isValidLiveHitObject);
    case 'remove-objects':
      return Array.isArray(o.ids) && o.ids.length <= 2000 && o.ids.every((id) => typeof id === 'string' && id.length <= 128);
    case 'replace-timing-points':
      return Array.isArray(o.timingPoints) && o.timingPoints.length <= LIVE_MAX_TIMING_POINTS && o.timingPoints.every(isValidLiveTimingPoint);
    case 'set-bookmarks':
      return Array.isArray(o.bookmarks) && o.bookmarks.length <= 4000;
    case 'set-sample-file':
      return (
        typeof o.key === 'string' &&
        o.key.length > 0 &&
        o.key.length <= 200 &&
        isSafeLiveRecordKey(o.key) &&
        (o.source === null || isValidLiveSampleSource(o.source)) &&
        (o.asset === undefined || isValidLiveAssetRefInput(o.asset))
      );
    case 'set-general': {
      const g = o.general; if (!isPlainRecord(g)) return false;
      return typeof g.audioFilename === 'string' && g.audioFilename.length <= 260 && !hasControlChars(g.audioFilename) && isBank(g.sampleSet) && ['audioLeadIn','previewTime','sampleVolume','stackLeniency'].every(k => typeof g[k] === 'number' && Number.isFinite(g[k])) && ['sampleSetNone','letterboxInBreaks','widescreenStoryboard','epilepsyWarning','samplesMatchPlaybackRate'].every(k => g[k] === undefined || typeof g[k] === 'boolean') && (g.countdown === undefined || (typeof g.countdown === 'number' && Number.isFinite(g.countdown))) && Object.keys(g).every(k => ['audioFilename','sampleSet','audioLeadIn','previewTime','sampleVolume','stackLeniency','sampleSetNone','countdown','letterboxInBreaks','widescreenStoryboard','epilepsyWarning','samplesMatchPlaybackRate'].includes(k));
    }
    case 'set-colours': return isValidLiveColours(o.colours);
    case 'set-background': return o.background === undefined || o.background === null || (typeof o.background === 'string' && o.background.length <= 260 && !hasControlChars(o.background) && !o.background.includes('..'));
    case 'set-difficulty':
    case 'set-metadata':
      return isPlainRecord(o[o.kind === 'set-difficulty' ? 'difficulty' : 'metadata']);
    case 'batch':
      return Array.isArray(o.ops) && o.ops.length <= 64 && o.ops.every((child) => isValidLiveOp(child, depth + 1));
    default:
      return false;
  }
}

/** 校验入站聊天消息载荷，避免畸形消息破坏列表渲染。 */
export function isValidLiveChatMessage(raw: unknown): raw is LiveChatMessage {
  if (!raw || typeof raw !== 'object') return false;
  const m = raw as Record<string, unknown>;
  if (typeof m.id !== 'string' || m.id.length === 0 || m.id.length > 128) return false;
  if (m.clientMsgId !== undefined && (typeof m.clientMsgId !== 'string' || m.clientMsgId.length === 0 || m.clientMsgId.length > 128)) {
    return false;
  }
  if (typeof m.from !== 'string' || m.from.length === 0 || m.from.length > 128) return false;
  if (typeof m.username !== 'string' || m.username.length === 0 || m.username.length > 48) return false;
  if (typeof m.color !== 'string' || m.color.length === 0 || m.color.length > 32) return false;
  if (typeof m.isHost !== 'boolean') return false;
  if (typeof m.text !== 'string' || sanitizeLiveChatText(m.text).length === 0) return false;
  if (typeof m.sentAt !== 'number' || !Number.isFinite(m.sentAt) || m.sentAt < 0) return false;
  return true;
}

/** 清洗并校验谱面集难度清单（前端与 DO 共用），拒绝畸形或超量条目。 */
export function sanitizeLiveDifficultySet(raw: unknown): DifficultySet | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.currentId !== 'string' || obj.currentId.length === 0 || obj.currentId.length > 80) return null;
  if (!Array.isArray(obj.entries) || obj.entries.length === 0) return null;
  const entries: DifficultyEntry[] = [];
  const seen = new Set<string>();
  for (const item of obj.entries) {
    if (entries.length >= LIVE_MAX_DIFFICULTIES) break;
    if (!item || typeof item !== 'object') continue;
    const e = item as Record<string, unknown>;
    if (typeof e.id !== 'string' || e.id.length === 0 || e.id.length > 80 || seen.has(e.id)) continue;
    if (typeof e.version !== 'string' || e.version.length > 260) continue;
    if (typeof e.mode !== 'number' || !Number.isInteger(e.mode) || e.mode < 0 || e.mode > 3) continue;
    if (typeof e.objectCount !== 'number' || !Number.isFinite(e.objectCount) || e.objectCount < 0) continue;
    const filename = typeof e.filename === 'string' && e.filename.length <= 260 ? e.filename : '';
    seen.add(e.id);
    entries.push({
      id: e.id,
      version: e.version,
      mode: e.mode,
      objectCount: Math.trunc(e.objectCount),
      filename,
    });
  }
  if (entries.length === 0 || !seen.has(obj.currentId)) return null;
  return { currentId: obj.currentId, entries };
}
