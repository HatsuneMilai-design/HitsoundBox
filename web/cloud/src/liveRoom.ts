import { assignTimingPointIds, compareTimingPoints } from '../../src/editor/beatmap/controlPoints';
import { normalizeBookmarks } from '@shared/editor/beatmap/bookmarks';
import { DEFAULT_DIFFICULTY_FIELDS, normalizeDifficultyPatch } from '@shared/editor/core/difficulty';
/**
 * liveRoom.ts — 协同直播房间 SQLite Durable Object（WebSocket Hibernation API）。
 *
 * 兼容 Cloudflare Workers 免费版（new_sqlite_classes）：
 * - 权威房间状态、初始谱面快照、原子协同操作（op）、权限变更与 WebRTC 信令走 DO WebSocket；
 * - 高频光标、画笔与拖拽预览优先走主机星型 WebRTC DataChannel（零 DO 额度消耗），
 *   穿透失败的成员自动回退到本 DO 的节流 ephemeral 转发。
 */

import type { Env } from './env';
import {
  applyLiveOpToData,
  isBoundedLiveCoord,
  isSafeLiveAssetPath,
  isSafeLiveRecordKey,
  isValidLiveHitObject,
  isValidLiveOp,
  LIVE_CHAT_COOLDOWN_MS,
  LIVE_CLOSED_RETAIN_MS,
  LIVE_HOST_GRACE_MS,
  LIVE_MAX_BACKGROUND_FILES,
  LIVE_MAX_CHAT_HISTORY,
  LIVE_MAX_DIFFICULTIES,
  LIVE_MAX_GUESTS_PER_IP,
  LIVE_MAX_HIT_OBJECTS,
  LIVE_PROTOCOL_VERSION,
  LIVE_MAX_TIMING_POINTS,
  fitsLiveOpBytes,
  liveOpUsesPipeLibraryKey,
  liveTimingPatchSize,
  LIVE_MAX_PARTICIPANTS,
  LIVE_MAX_SNAPSHOT_BYTES,
  isValidSnapshotBeatmap,
  isValidLiveTimingBeatLength,
  normalizeLiveTimingPointsInPlace,
  LIVE_ROOM_TTL_MS,
  LIVE_SHA256_RE,
  LIVE_WS_CLOSE_REPLACED,
  pickLiveColor,
  sanitizeMirrorHashes,
  LIVE_MAX_ROOM_BLOBS,
  LIVE_MAX_EMBEDDED_SAMPLE_KEYS,
  sanitizeLiveChatText,
  sanitizeLiveDifficultySet,
  sanitizeLiveGuestId,
  sanitizeLiveUsername,
  type LiveAssetManifest,
  type LiveAtomicOp,
  type LiveChatMessage,
  type LiveClientToServerMessage,
  type LiveEphemeralMessage,
  type LiveMapSnapshot,
  type LiveParticipant,
  type LiveRoomSettings,
  type LiveServerToClientMessage,
} from '../../src/editor/live/protocol';
import type { EditorBeatmapData } from '../../src/editor/beatmap/types';

import { liveRoomAccess, liveRoomAccesses, type LiveWriter } from './liveAuthorization';

interface RoomMeta {
  protocolVersion?: number;
  code: string;
  hostUserId: number;
  hostOsuId: number;
  hostUsername: string;
  hostAvatar?: string | null;
  title: string;
  mapSummary?: { artist: string; title: string; version: string; creator: string } | null;
  createdAt: number;
  generation?: number;
  expiresAt: number;
  allowAllEdit: boolean;
  allowViewerDraw: boolean;
  allowViewerChat?: boolean;
  hostClientId: string | null;
  hostDisconnectedAt: number | null;
  hostFullTiming?: boolean;
  hostLibraryPipe?: boolean;
  hostPatchOps?: boolean;
  closed: boolean;
  nextColorIndex: number;
}

interface PendingTicket {
  clientId: string;
  identityKey: string;
  sessionHash?: string | null;
  userId: number | null;
  osuId: number | null;
  username: string;
  avatar: string | null;
  color: string;
  isHost: boolean;
  isGuest: boolean;
  ipHash: string | null;
  editToken: string | null;
  expiresAt: number;
}

interface ClientAttachment {
  fullTiming?: boolean;
  libraryPipe?: boolean;
  patchOps?: boolean;
  generation?: number;
  clientId: string;
  identityKey?: string;
  sessionHash?: string | null;
  userId: number | null;
  osuId: number | null;
  username: string;
  avatar?: string | null;
  color: string;
  isHost: boolean;
  isGuest: boolean;
  ipHash?: string | null;
  canEdit: boolean;
  timeMs: number;
  isPlaying: boolean;
  rate: number;
  followClientId: string | null;
  difficultyId?: string | null;
  joinedAt: number;
  replaced?: boolean;
}

const TICKET_TTL_MS = 90_000;
const MAX_PENDING_TICKETS = 64;
const MAX_STORED_COLORS = 128;
const MAX_EPHEMERAL_PRESENCE_BYTES = 4_096;
const MAX_EPHEMERAL_BRUSH_BYTES = 8_192;
const MAX_EPHEMERAL_PREVIEW_BYTES = 65_536;
const EPHEMERAL_WINDOW_MS = 1_000;
const EPHEMERAL_MAX_PER_WINDOW = 60;
const PING_MAX_PER_WINDOW = 2;
const RTC_SIGNAL_HOST_MAX_PER_WINDOW = 120;
const RTC_SIGNAL_VIEWER_MAX_PER_WINDOW = 20;
const OP_MAX_PER_WINDOW = 40;
const CONTROL_MAX_PER_WINDOW = 10;
const LIVE_RENAME_COOLDOWN_MS = 3_000;
const PARTICIPANT_ACCESS_CACHE_MS = 2_000;
const KEY_META = 'meta';
const KEY_MAP = 'map';
const KEY_OP_LOG = 'oplog';
const MAX_OP_LOG_ENTRIES = 32;
const MAX_OP_LOG_ITEM_BYTES = 32_768;
const KEY_TICKETS = 'tickets';
const KEY_EDITORS = 'editors';
const KEY_COLORS = 'colors';
const KEY_TOKENS = 'tokens';
const KEY_CHAT = 'chat';

interface StoredOpLogEntry {
  mapId?: string;
  rev: number;
  op: LiveAtomicOp;
}

function sanitizeAvatarUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) return trimmed;
  return null;
}

function resolveIdentityKey(att: Pick<ClientAttachment, 'identityKey' | 'userId' | 'clientId'>): string {
  if (typeof att.identityKey === 'string' && att.identityKey.length > 0) return att.identityKey;
  if (att.userId !== null) return `u:${att.userId}`;
  return `g_tmp:${att.clientId}`;
}

function opContainsMetadataChange(op: LiveAtomicOp, depth = 0): boolean {
  if (depth > 8) return false;
  if (op.kind === 'set-metadata') return true;
  if (op.kind === 'batch') return op.ops.some((child) => opContainsMetadataChange(child, depth + 1));
  return false;
}

function buildRoomMetaFromBeatmap(
  meta: RoomMeta,
  bmMeta: EditorBeatmapData['metadata'] | undefined,
): RoomMeta {
  const mapSummary = bmMeta
    ? {
        artist: String(bmMeta.artist || ''),
        title: String(bmMeta.title || ''),
        version: String(bmMeta.version || ''),
        creator: String(bmMeta.creator || ''),
      }
    : null;
  const artist = String(bmMeta?.artist ?? '').trim();
  const songTitle = String(bmMeta?.title ?? '').trim();
  const nextTitle = [artist, songTitle].filter(Boolean).join(' - ');
  return { ...meta, title: nextTitle ? nextTitle.slice(0, 140) : meta.title, mapSummary };
}

function doJson(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function randomToken(bytes = 24): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function toParticipant(att: ClientAttachment): LiveParticipant {
  return {
    clientId: att.clientId,
    username: att.username,
    color: att.color,
    isHost: att.isHost,
    isGuest: att.isGuest,
    osuId: att.osuId,
    ...(att.avatar ? { avatar: att.avatar } : {}),
    canEdit: att.canEdit,
    timeMs: att.timeMs,
    isPlaying: att.isPlaying,
    rate: att.rate,
    followClientId: att.followClientId,
    ...(att.difficultyId !== undefined ? { difficultyId: att.difficultyId } : {}),
  };
}

function isValidAssetRef(ref: unknown): boolean {
  if (!ref || typeof ref !== 'object') return false;
  const r = ref as Record<string, unknown>;
  return (
    isSafeLiveAssetPath(r.filename) &&
    typeof r.sha256 === 'string' &&
    LIVE_SHA256_RE.test(r.sha256) &&
    typeof r.size === 'number' &&
    Number.isFinite(r.size) &&
    r.size >= 0
  );
}

function isSafeRecordKey(key: string): boolean {
  return isSafeLiveRecordKey(key);
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function snapshotId(snapshot: LiveMapSnapshot | undefined): string | undefined {
  return typeof snapshot?.mapId === 'string' ? snapshot.mapId.slice(0, 80) : undefined;
}

function sanitizeSampleMapRecord(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlainRecord(raw)) return out;
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 4096) break;
    if (typeof v !== 'string' || k.length === 0 || k.length > 260 || v.length > 260 || !isSafeRecordKey(k)) {
      continue;
    }
    out[k] = v;
    count++;
  }
  return out;
}

/** An op (including all nested batches) commits as one revision. Check its final size in wire order. */
function fitsHitObjectLimit(objects: EditorBeatmapData['hitObjects'], op: LiveAtomicOp): boolean {
  function addedUpperBound(change: LiveAtomicOp): number {
    if (change.kind === 'add-objects') return change.objects.length;
    if (change.kind === 'batch') return change.ops.reduce((n, child) => n + addedUpperBound(child), 0);
    return 0;
  }
  if (objects.length + addedUpperBound(op) <= LIVE_MAX_HIT_OBJECTS) return true;

  // Only near the limit do we need exact membership. The reducer ignores duplicate adds
  // and removes every matching row, including duplicate IDs in older snapshots.
  const counts = new Map<string, number>();
  for (const obj of objects) counts.set(obj.id, (counts.get(obj.id) ?? 0) + 1);
  let size = objects.length;
  function project(change: LiveAtomicOp): void {
    if (change.kind === 'batch') {
      for (const child of change.ops) project(child);
    } else if (change.kind === 'add-objects') {
      for (const obj of change.objects) {
        if (counts.has(obj.id)) continue;
        counts.set(obj.id, 1);
        size++;
      }
    } else if (change.kind === 'remove-objects') {
      for (const id of change.ids) {
        size -= counts.get(id) ?? 0;
        counts.delete(id);
      }
    }
  }
  project(op);
  return size <= LIVE_MAX_HIT_OBJECTS;
}

function projectedEmbeddedSampleKeyCount(map: LiveMapSnapshot, op: LiveAtomicOp): number {
  const existing = map.assets.embeddedSamples;
  const added = new Set<string>();
  function visit(change: LiveAtomicOp): void {
    if (change.kind === 'batch') {
      for (const child of change.ops) visit(child);
    } else if (change.kind === 'set-sample-file' && change.source && change.asset) {
      // Removing a sample slot does not remove the published asset from the manifest.
      const key = change.asset.filename.toLowerCase();
      if (isSafeLiveRecordKey(key) && !Object.hasOwn(existing, key)) added.add(key);
    }
  }
  visit(op);
  return Object.keys(existing).length + added.size;
}

function hasDuplicateIds(map: LiveMapSnapshot): boolean {
  const objects = map.beatmap.hitObjects;
  return new Set(objects.map(obj => obj.id)).size !== objects.length;
}

function snapshotBytes(map: LiveMapSnapshot): number {
  return new TextEncoder().encode(JSON.stringify(map)).byteLength;
}

// Only durable recovery accepts v1 operations. Never admit them on the v2 wire.
// Return true when the log must be checkpointed instead of reused for new edits.
function replayStoredOp(map: LiveMapSnapshot, op: unknown, legacy: boolean, depth = 0): boolean {
  const invalid = () => new Error(`直播操作日志损坏或操作不受支持（版本 ${map.rev + 1}）`);
  if (!isPlainRecord(op) || depth > 8) throw invalid();
  const data = map.beatmap;
  if (op.kind === 'batch') {
    if (!Array.isArray(op.ops) || op.ops.length > 64 || Object.keys(op).some(k => k !== 'kind' && k !== 'ops')) throw invalid();
    let migrated = false;
    for (const child of op.ops) {
      if (replayStoredOp(map, child, legacy, depth + 1)) migrated = true;
    }
    return migrated;
  }
  if (op.kind === 'set-bookmarks') {
    if (!Array.isArray(op.bookmarks) || op.bookmarks.length > 4000 || !op.bookmarks.every(Number.isFinite)) throw invalid();
    data.editor.bookmarks = normalizeBookmarks(op.bookmarks);
    return true;
  }
  if (op.kind === 'replace-timing-points') {
    if (!Array.isArray(op.timingPoints) || op.timingPoints.length > LIVE_MAX_TIMING_POINTS ||
        !op.timingPoints.every(row => isPlainRecord(row) && Number.isFinite(row.time) && isValidLiveTimingBeatLength(row.beatLength, row.uninherited))) throw invalid();
    data.timingPoints = assignTimingPointIds(structuredClone(op.timingPoints).sort(compareTimingPoints));
    normalizeLiveTimingPointsInPlace(data.timingPoints);
    return true;
  }
  if (op.kind === 'update-objects' || (legacy && op.kind === 'add-objects')) {
    if (!Array.isArray(op.objects) || op.objects.length > 2000 || !op.objects.every(isValidLiveHitObject)) throw invalid();
    const objects: EditorBeatmapData['hitObjects'] = structuredClone(op.objects);
    if (op.kind === 'update-objects') {
      const byId = new Map(objects.map(obj => [obj.id, obj]));
      data.hitObjects = data.hitObjects.map(obj => byId.get(obj.id) ?? obj);
    } else {
      const ids = new Set(data.hitObjects.map(obj => obj.id));
      for (const obj of objects) if (!ids.has(obj.id)) {
        data.hitObjects.push(obj);
        ids.add(obj.id);
      }
    }
    // v1 used stable time order, without the v2 ID tie-breaker.
    data.hitObjects.sort((a, b) => a.time - b.time);
    return true;
  }
  if (!isValidLiveOp(op, depth)) throw invalid();
  applyLiveOpToData(data, map.assets, op);
  return false;
}

function needsPatchOps(op: LiveAtomicOp): boolean {
  if (op.kind === 'batch') return op.ops.some(needsPatchOps);
  return op.kind === 'patch-objects' || op.kind === 'patch-timing-points' || op.kind === 'patch-bookmarks' ||
    (op.kind === 'set-sample-file' && op.unmounted !== undefined);
}

// A small spanCount patch can materialize thousands of missing node entries.
function expandsSliderNodes(op: LiveAtomicOp): boolean {
  return op.kind === 'batch' ? op.ops.some(expandsSliderNodes)
    : op.kind === 'patch-objects' && op.patches.some(p => p.spanCount !== undefined);
}

// applyLiveOpToData replaces whole records except for these in-place writes.
// Isolate only the affected containers until storage has accepted the revision.
function draftForOp(map: LiveMapSnapshot, op: LiveAtomicOp): LiveMapSnapshot {
  const beatmap = { ...map.beatmap };
  const assets = { ...map.assets };
  function isolate(change: LiveAtomicOp): void {
    switch (change.kind) {
      case 'batch':
        for (const child of change.ops) isolate(child);
        break;
      case 'add-objects':
      case 'patch-objects':
        if (beatmap.hitObjects === map.beatmap.hitObjects) beatmap.hitObjects = beatmap.hitObjects.slice();
        break;
      case 'patch-timing-points': break; // Shared slot-aware reducer allocates a new sorted array.
      case 'patch-bookmarks': beatmap.editor = { ...beatmap.editor }; break;
      case 'set-background': beatmap.events = { ...beatmap.events }; break;
      case 'set-sample-file':
        if (beatmap.sampleFiles === map.beatmap.sampleFiles) {
          beatmap.sampleFiles = { ...beatmap.sampleFiles };
          assets.embeddedSamples = { ...assets.embeddedSamples };
        }
        break;
    }
  }
  isolate(op);
  return { ...map, beatmap, assets };
}

function sanitizeEphemeralPayload(
  raw: unknown,
  rawBytes: number,
  att: ClientAttachment,
): LiveEphemeralMessage | null {
  if (!isPlainRecord(raw) || typeof raw.kind !== 'string') return null;
  if (raw.kind === 'presence') {
    if (rawBytes > MAX_EPHEMERAL_PRESENCE_BYTES) return null;
    const area = raw.area === 'playfield' || raw.area === 'timeline' ? raw.area : null;
    let cursor: { x: number; y: number } | null = null;
    if (isPlainRecord(raw.cursor) && isBoundedLiveCoord(raw.cursor.x) && isBoundedLiveCoord(raw.cursor.y)) {
      cursor = { x: raw.cursor.x, y: raw.cursor.y };
    }
    const selectedIds: string[] = [];
    if (Array.isArray(raw.selectedIds)) {
      for (const id of raw.selectedIds) {
        if (selectedIds.length >= 256) break;
        if (typeof id === 'string' && id.length > 0 && id.length <= 128) selectedIds.push(id);
      }
    }
    const followClientId =
      typeof raw.followClientId === 'string' && raw.followClientId.length > 0 && raw.followClientId.length <= 80
        ? raw.followClientId
        : null;
    const difficultyId =
      typeof raw.difficultyId === 'string' && raw.difficultyId.length > 0 && raw.difficultyId.length <= 80
        ? raw.difficultyId
        : raw.difficultyId === null
          ? null
          : undefined;
    return {
      kind: 'presence',
      from: att.clientId,
      timeMs: typeof raw.timeMs === 'number' && Number.isFinite(raw.timeMs) ? raw.timeMs : att.timeMs,
      isPlaying: typeof raw.isPlaying === 'boolean' ? raw.isPlaying : att.isPlaying,
      rate: typeof raw.rate === 'number' && Number.isFinite(raw.rate) && raw.rate > 0 && raw.rate <= 4 ? raw.rate : att.rate,
      followClientId,
      ...(difficultyId !== undefined ? { difficultyId } : {}),
      area,
      cursor,
      selectedIds,
    };
  }
  if (raw.kind === 'brush') {
    if (rawBytes > MAX_EPHEMERAL_BRUSH_BYTES) return null;
    if (typeof raw.strokeId !== 'string' || raw.strokeId.length === 0 || raw.strokeId.length > 80) return null;
    if (raw.phase !== 'start' && raw.phase !== 'move' && raw.phase !== 'end') return null;
    if (typeof raw.timeMs !== 'number' || !Number.isFinite(raw.timeMs)) return null;
    if (!Array.isArray(raw.points) || raw.points.length > 64) return null;
    const points: [number, number][] = [];
    for (const pt of raw.points) {
      if (!Array.isArray(pt) || pt.length < 2 || !isBoundedLiveCoord(pt[0]) || !isBoundedLiveCoord(pt[1])) {
        return null;
      }
      points.push([pt[0], pt[1]]);
    }
    return {
      kind: 'brush',
      from: att.clientId,
      strokeId: raw.strokeId,
      phase: raw.phase,
      timeMs: raw.timeMs,
      color: att.color,
      points,
    };
  }
  if (raw.kind === 'preview') {
    if (rawBytes > MAX_EPHEMERAL_PREVIEW_BYTES) return null;
    if (typeof raw.mapId !== 'string' || raw.mapId.length === 0 || raw.mapId.length > 80) return null;
    let objects: EditorBeatmapData['hitObjects'] | null = null;
    if (raw.objects !== null) {
      if (!Array.isArray(raw.objects) || raw.objects.length > 256 || !raw.objects.every(isValidLiveHitObject)) {
        return null;
      }
      objects = raw.objects;
    }
    return {
      kind: 'preview',
      from: att.clientId,
      mapId: raw.mapId,
      objects,
    };
  }
  return null;
}

function isValidRtcSignal(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const s = raw as Record<string, unknown>;
  if (s.kind === 'asset-fallback') {
    return typeof s.mapId === 'string' && s.mapId.length > 0 && s.mapId.length <= 80 &&
      (s.missingSamples === undefined || (Array.isArray(s.missingSamples) && s.missingSamples.length <= 64 &&
        s.missingSamples.every((name) => typeof name === 'string' && name.length > 0 && name.length <= 260 && isSafeLiveRecordKey(name)))) &&
      (s.missingHashes === undefined || (Array.isArray(s.missingHashes) && s.missingHashes.length <= LIVE_MAX_ROOM_BLOBS + 2 &&
        s.missingHashes.every((sha) => typeof sha === 'string' && LIVE_SHA256_RE.test(sha))));
  }
  if (s.kind === 'offer' || s.kind === 'answer') {
    return (
      typeof s.sdp === 'string' &&
      s.sdp.length > 0 &&
      s.sdp.length <= 65_536 &&
      (s.assetChannel === undefined || typeof s.assetChannel === 'boolean')
    );
  }
  if (s.kind === 'ice') {
    if (typeof s.candidate === 'string') {
      const index = s.sdpMLineIndex;
      return s.candidate.length <= 4096 &&
        (s.sdpMid == null || (typeof s.sdpMid === 'string' && s.sdpMid.length <= 128)) &&
        (index == null || (typeof index === 'number' && Number.isInteger(index) && index >= 0 && index <= 64));
    }
    if (!isPlainRecord(s.candidate) || typeof s.candidate.candidate !== 'string') return false;
    try {
      return JSON.stringify(s.candidate).length <= 8_192;
    } catch {
      return false;
    }
  }
  return false;
}

function sanitizeAssetManifest(raw: unknown): LiveAssetManifest | null {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const audio = isValidAssetRef(src.audio) ? (src.audio as LiveAssetManifest['audio']) : null;
  const background = isValidAssetRef(src.background) ? (src.background as LiveAssetManifest['background']) : null;
  const embeddedSamples: LiveAssetManifest['embeddedSamples'] = {};
  if (src.embeddedSamples && typeof src.embeddedSamples === 'object') {
    let count = 0;
    for (const [k, v] of Object.entries(src.embeddedSamples as Record<string, unknown>)) {
      if (k.length > 0 && k.length <= 260 && isSafeRecordKey(k) && isValidAssetRef(v)) {
        const key = k.toLowerCase();
        if (!Object.hasOwn(embeddedSamples, key) && ++count > LIVE_MAX_EMBEDDED_SAMPLE_KEYS) return null;
        embeddedSamples[key] = v as LiveAssetManifest['embeddedSamples'][string];
      }
    }
  }
  const difficulties: Record<string, NonNullable<LiveAssetManifest['difficulties']>[string]> = {};
  if (src.difficulties && typeof src.difficulties === 'object') {
    let count = 0;
    for (const [k, v] of Object.entries(src.difficulties as Record<string, unknown>)) {
      if (count >= LIVE_MAX_DIFFICULTIES) break;
      if (k.length > 0 && k.length <= 80 && isSafeRecordKey(k) && isValidAssetRef(v)) {
        difficulties[k] = v as NonNullable<LiveAssetManifest['difficulties']>[string];
        count++;
      }
    }
  }
  const backgroundFiles: Record<string, NonNullable<LiveAssetManifest['backgroundFiles']>[string]> = {};
  if (src.backgroundFiles && typeof src.backgroundFiles === 'object') {
    let count = 0;
    for (const [k, v] of Object.entries(src.backgroundFiles as Record<string, unknown>)) {
      if (count >= LIVE_MAX_BACKGROUND_FILES) break;
      if (k.length > 0 && k.length <= 260 && isSafeRecordKey(k) && isValidAssetRef(v)) {
        backgroundFiles[k.toLowerCase()] = v as NonNullable<LiveAssetManifest['backgroundFiles']>[string];
        count++;
      }
    }
  }
  const mirrorHashes = sanitizeMirrorHashes(src.mirrorHashes);
  const mirrorSetId =
    typeof src.mirrorSetId === 'number' &&
    Number.isSafeInteger(src.mirrorSetId) &&
    src.mirrorSetId > 0 &&
    src.mirrorSetId <= 2_147_483_647
      ? src.mirrorSetId
      : undefined;
  return {
    audio,
    background,
    embeddedSamples,
    ...(Object.keys(difficulties).length > 0 ? { difficulties } : {}),
    ...(Object.keys(backgroundFiles).length > 0 ? { backgroundFiles } : {}),
    ...(mirrorSetId !== undefined ? { mirrorSetId } : {}),
    ...(mirrorHashes ? { mirrorHashes } : {}),
  };
}

export class LiveRoomDO {
  private readonly state: DurableObjectState;
  private readonly env: Env;
  private metaCache: RoomMeta | null | undefined = undefined;
  private mapCache: LiveMapSnapshot | null | undefined = undefined;
  private mapLoading?: Promise<LiveMapSnapshot | null>;
  private mapBytesEstimate = 0;
  private mapHasDuplicateIds = false;
  private opLogCache: StoredOpLogEntry[] | undefined = undefined;
  private editorsCache: Set<string> | undefined = undefined;
  private colorsCache: Map<string, string> | undefined = undefined;
  private tokensCache: Map<string, string> | undefined = undefined;
  private chatCache: LiveChatMessage[] | undefined = undefined;
  // Preserve the order of authenticated edits even when a D1 read yields to another WS event.
  private mutationTail: Promise<void> = Promise.resolve();
  private wsConnectTail: Promise<void> = Promise.resolve();
  private readonly lastChatByClient = new Map<string, number>();
  private readonly lastRenameByClient = new Map<string, number>();
  private readonly ephemeralRateByClient = new Map<string, { windowStart: number; count: number }>();
  private readonly pingRateByClient = new Map<string, { windowStart: number; count: number }>();
  private readonly rtcSignalRateByClient = new Map<string, { windowStart: number; count: number }>();
  private readonly opRateByClient = new Map<string, { windowStart: number; count: number }>();
  private readonly controlRateByClient = new Map<string, { windowStart: number; count: number }>();
  private participantAccessCache: {
    key: string;
    expiresAt: number;
    access: Map<string, 'read' | 'write'>;
  } | null = null;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  private async loadMeta(): Promise<RoomMeta | null> {
    if (this.metaCache !== undefined) return this.metaCache;
    const stored = (await this.state.storage.get<RoomMeta>(KEY_META)) ?? null;
    this.metaCache = stored;
    return stored;
  }

  private async syncLease(meta:RoomMeta, renew=false):Promise<boolean> {
    const now=Date.now();
    const row=renew
      ? await this.env.DB.prepare("UPDATE live_rooms SET expires_at=MAX(expires_at,?) WHERE code=? AND status='active' AND expires_at>? AND (? IS NULL OR created_at=?) RETURNING expires_at")
          .bind(now+LIVE_ROOM_TTL_MS,meta.code,now,meta.generation??null,meta.generation??null).first<{expires_at:number}>()
      : await this.env.DB.prepare("SELECT expires_at FROM live_rooms WHERE code=? AND status='active' AND expires_at>? AND (? IS NULL OR created_at=?)")
          .bind(meta.code,now,meta.generation??null,meta.generation??null).first<{expires_at:number}>();
    if (!row) return false;
    meta.expiresAt=row.expires_at;
    await this.saveMeta(meta);
    const nextAlarm = meta.hostDisconnectedAt === null ? meta.expiresAt :
      Math.min(meta.expiresAt, meta.hostDisconnectedAt + LIVE_HOST_GRACE_MS);
    await this.state.storage.setAlarm(nextAlarm);
    return true;
  }

  private async saveMeta(meta: RoomMeta): Promise<void> {
    try {
      await this.state.storage.put(KEY_META, meta);
      this.metaCache = meta;
    } catch (error) {
      this.metaCache = undefined;
      throw error;
    }
  }

  private async loadMap(): Promise<LiveMapSnapshot | null> {
    if (this.mapCache !== undefined) return this.mapCache;
    // Concurrent wakeups must all observe the same durable timing IDs.
    return this.mapLoading ??= this.recoverMap().finally(() => { this.mapLoading = undefined; });
  }

  private async recoverMap(): Promise<LiveMapSnapshot | null> {
    const [stored, log, meta] = await Promise.all([
      this.state.storage.get<LiveMapSnapshot>(KEY_MAP),
      this.state.storage.get<StoredOpLogEntry[]>(KEY_OP_LOG),
      this.loadMeta(),
    ]);
    const opLog = log === undefined ? [] : log;
    if (!Array.isArray(opLog) || (!stored && opLog.length)) throw new Error('直播操作日志或基础快照损坏');
    if (!stored) {
      this.opLogCache = [];
      return this.mapCache = null;
    }
    const version = meta?.protocolVersion ?? 1;
    if (version !== 1 && version !== LIVE_PROTOCOL_VERSION) throw new Error('直播操作日志协议版本不受支持');
    if (!Number.isSafeInteger(stored.rev) || stored.rev < 1) throw new Error('直播操作日志基础版本无效');
    const rows = stored.beatmap.timingPoints;
    const ids = rows.map(row => row.id);
    normalizeLiveTimingPointsInPlace(rows);
    assignTimingPointIds(rows);
    if (!isValidSnapshotBeatmap(stored.beatmap)) throw new Error('直播基础快照格式损坏');
    const legacy = version < LIVE_PROTOCOL_VERSION;
    let migrate = legacy || rows.some((row, i) => row.id !== ids[i]);
    for (const entry of opLog) {
      if (!entry || (entry.mapId !== undefined && entry.mapId !== stored.mapId) ||
          !Number.isSafeInteger(entry.rev) || entry.rev !== stored.rev + 1) {
        throw new Error(`直播操作日志谱面不匹配或版本不连续（预期版本 ${stored.rev + 1}）`);
      }
      if (replayStoredOp(stored, entry.op, legacy)) migrate = true;
      // Historical rooms truncated only after each complete revision.
      if (stored.beatmap.hitObjects.length > LIVE_MAX_HIT_OBJECTS) stored.beatmap.hitObjects.length = LIVE_MAX_HIT_OBJECTS;
      stored.rev = entry.rev;
    }
    const bytes = snapshotBytes(stored);
    if (migrate) {
      await this.saveMap(stored, bytes, meta ? { ...meta, protocolVersion: LIVE_PROTOCOL_VERSION } : undefined);
      // A caller may still hold the meta read before loading the map.
      if (meta) meta.protocolVersion = LIVE_PROTOCOL_VERSION;
    } else {
      this.opLogCache = opLog;
      this.mapBytesEstimate = bytes;
      this.mapHasDuplicateIds = hasDuplicateIds(stored);
      this.mapCache = stored;
    }
    return stored;
  }

  private async persistMapState(write: () => Promise<void>) {
    try { await write(); }
    catch (error) {
      // A lost acknowledgement may follow a commit. Reload the actual durable
      // checkpoint before accepting any further edit in this instance.
      this.mapCache = undefined;
      this.mapBytesEstimate = 0;
      this.opLogCache = undefined;
      this.metaCache = undefined;
      throw error;
    }
  }

  private async saveMap(map: LiveMapSnapshot, bytes: number, meta?: RoomMeta): Promise<void> {
    // A new map starts again at revision one. Hibernation must see both keys from the same checkpoint.
    await this.persistMapState(() => this.state.storage.put({ [KEY_MAP]: map, [KEY_OP_LOG]: [], ...(meta ? { [KEY_META]: meta } : {}) }));
    if (meta) this.metaCache = meta;
    this.mapCache = map;
    this.mapBytesEstimate = bytes;
    if (meta) this.mapHasDuplicateIds = hasDuplicateIds(map);
    this.opLogCache = [];
  }

  private async loadEditors(): Promise<Set<string>> {
    if (this.editorsCache) return this.editorsCache;
    const list = (await this.state.storage.get<string[]>(KEY_EDITORS)) ?? [];
    this.editorsCache = new Set(list);
    return this.editorsCache;
  }

  private async saveEditors(editors: Set<string>): Promise<void> {
    this.editorsCache = editors;
    await this.state.storage.put(KEY_EDITORS, [...editors]);
  }

  private async loadColors(): Promise<Map<string, string>> {
    if (this.colorsCache) return this.colorsCache;
    const rec = (await this.state.storage.get<Record<string, string>>(KEY_COLORS)) ?? {};
    this.colorsCache = new Map(Object.entries(rec));
    return this.colorsCache;
  }

  private async saveColors(colors: Map<string, string>): Promise<void> {
    this.colorsCache = colors;
    await this.state.storage.put(KEY_COLORS, Object.fromEntries(colors));
  }

  private isIdentityEditor(editors: ReadonlySet<string>, att: Pick<ClientAttachment, 'identityKey' | 'userId' | 'clientId'>): boolean {
    return editors.has(resolveIdentityKey(att)) || editors.has(att.clientId);
  }

  private async accountAccess(meta: RoomMeta, identity: Pick<ClientAttachment, 'userId' | 'sessionHash' | 'isGuest' | 'isHost'>) {
    if (identity.isGuest && identity.userId === null && !identity.isHost) return liveRoomAccess(this.env.DB, meta.code, meta.generation, null);
    if (!identity.userId || !identity.sessionHash) return 'revoked';
    return liveRoomAccess(this.env.DB, meta.code, meta.generation, { userId: identity.userId, sessionHash: identity.sessionHash });
  }

  // Validate passive receivers as well as the sender before relaying anything.
  // Mark every invalid attachment first, so even leave events skip those sockets.
  private participantCacheKey(meta: RoomMeta, peers: Array<{ ws: WebSocket; att: ClientAttachment }>): string {
    const ids = peers
      .map((p) => `${p.att.clientId}:${p.att.userId ?? ''}:${p.att.sessionHash ?? ''}`)
      .sort()
      .join(',');
    return `${meta.generation ?? ''}|${ids}`;
  }

  private clearClientRateState(clientId: string): void {
    this.lastChatByClient.delete(clientId);
    this.lastRenameByClient.delete(clientId);
    this.ephemeralRateByClient.delete(clientId);
    this.pingRateByClient.delete(clientId);
    this.rtcSignalRateByClient.delete(clientId);
    this.opRateByClient.delete(clientId);
    const controlPrefix = `${clientId}:`;
    for (const key of this.controlRateByClient.keys()) {
      if (key === clientId || key.startsWith(controlPrefix)) {
        this.controlRateByClient.delete(key);
      }
    }
  }

  private clearAllClientRateStates(): void {
    this.lastChatByClient.clear();
    this.lastRenameByClient.clear();
    this.ephemeralRateByClient.clear();
    this.pingRateByClient.clear();
    this.rtcSignalRateByClient.clear();
    this.opRateByClient.clear();
    this.controlRateByClient.clear();
  }

  private checkRateLimit(
    map: Map<string, { windowStart: number; count: number }>,
    clientId: string,
    maxPerWindow: number,
  ): boolean {
    const now = Date.now();
    const rate = map.get(clientId);
    if (!rate || now - rate.windowStart >= EPHEMERAL_WINDOW_MS) {
      map.set(clientId, { windowStart: now, count: 1 });
      return true;
    }
    if (rate.count >= maxPerWindow) return false;
    rate.count++;
    return true;
  }

  private async checkParticipants(meta: RoomMeta, joining?: PendingTicket, allowCache = false) {
    const peers = this.getSockets();
    const identities = peers.map(peer => peer.att);
    const access = new Map<string, 'read' | 'write'>();
    if (!joining && !peers.length) return access;
    const cacheKey = !joining ? this.participantCacheKey(meta, peers) : null;
    if (allowCache && cacheKey && this.participantAccessCache) {
      const now = Date.now();
      if (this.participantAccessCache.key === cacheKey && this.participantAccessCache.expiresAt > now) {
        return this.participantAccessCache.access;
      }
    }
    const roles = await liveRoomAccesses(this.env.DB, meta.code, meta.generation, joining ? [...identities, joining] : identities);
    if (!roles) {
      this.participantAccessCache = null;
      return null;
    }
    const removed: typeof peers = [];
    for (const [i, { ws }] of peers.entries()) {
      const att = ws.deserializeAttachment() as ClientAttachment | null;
      if (!att || att.replaced) continue;
      const role = roles[i];
      if (role !== 'revoked') {
        access.set(att.clientId, role);
        continue;
      }
      att.replaced = true;
      ws.serializeAttachment(att);
      this.send(ws, { type: 'room-closed', reason: 'session-revoked' });
      ws.close(1008, 'session-revoked');
      removed.push({ ws, att });
    }
    for (const { ws, att } of removed) {
      if (att.isHost) await this.revokeEditTokensForClient(att.clientId);
      await this.participantLeft(ws, att, meta);
    }
    const joinRole = roles[peers.length];
    if (joining && joinRole !== 'revoked') access.set(joining.clientId, joinRole);
    if (!joining && removed.length === 0 && cacheKey) {
      this.participantAccessCache = {
        key: cacheKey,
        expiresAt: Date.now() + PARTICIPANT_ACCESS_CACHE_MS,
        access: new Map(access),
      };
    } else {
      this.participantAccessCache = null;
    }
    return access;
  }

  private async loadTokens(): Promise<Map<string, string>> {
    if (this.tokensCache) return this.tokensCache;
    const rec = (await this.state.storage.get<Record<string, string>>(KEY_TOKENS)) ?? {};
    this.tokensCache = new Map(Object.entries(rec));
    return this.tokensCache;
  }

  private async saveTokens(tokens: Map<string, string>): Promise<void> {
    this.tokensCache = tokens;
    await this.state.storage.put(KEY_TOKENS, Object.fromEntries(tokens));
  }

  private async loadChat(): Promise<LiveChatMessage[]> {
    if (this.chatCache) return this.chatCache;
    const stored = (await this.state.storage.get<LiveChatMessage[]>(KEY_CHAT)) ?? [];
    this.chatCache = Array.isArray(stored) ? stored.slice(-LIVE_MAX_CHAT_HISTORY) : [];
    return this.chatCache;
  }

  private async saveChat(history: LiveChatMessage[]): Promise<void> {
    const capped = history.length > LIVE_MAX_CHAT_HISTORY ? history.slice(-LIVE_MAX_CHAT_HISTORY) : history;
    this.chatCache = capped;
    await this.state.storage.put(KEY_CHAT, capped);
  }

  private getSockets(): Array<{ ws: WebSocket; att: ClientAttachment }> {
    const out: Array<{ ws: WebSocket; att: ClientAttachment }> = [];
    for (const ws of this.state.getWebSockets()) {
      const att = ws.deserializeAttachment() as ClientAttachment | null;
      if (att && typeof att.clientId === 'string' && !att.replaced) out.push({ ws, att });
    }
    return out;
  }

  private roomSettings(meta: RoomMeta): LiveRoomSettings {
    return {
      hostClientId: meta.hostClientId,
      hostUsername: meta.hostUsername,
      hostConnected: meta.hostDisconnectedAt === null && meta.hostClientId !== null,
      hostGraceUntil: meta.hostDisconnectedAt !== null ? meta.hostDisconnectedAt + LIVE_HOST_GRACE_MS : null,
      allowAllEdit: meta.allowAllEdit,
      allowViewerDraw: meta.allowViewerDraw,
      allowViewerChat: meta.allowViewerChat !== false,
    };
  }

  private send(ws: WebSocket, msg: LiveServerToClientMessage): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // 忽略已断开 socket 的写入错误，由 webSocketClose 清理。
    }
  }

  private sendRaw(ws: WebSocket, raw: string): void {
    try {
      ws.send(raw);
    } catch {
      // A disconnected peer must not interrupt delivery to the rest of the room.
    }
  }

  private broadcast(msg: LiveServerToClientMessage, excludeClientId?: string | ReadonlySet<string>): void {
    const raw = JSON.stringify(msg);
    for (const { ws, att } of this.getSockets()) {
      if (typeof excludeClientId === 'string' ? att.clientId === excludeClientId : excludeClientId?.has(att.clientId)) continue;
      this.sendRaw(ws, raw);
    }
  }

  private async closeRoom(reason: string): Promise<boolean> {
    const meta = await this.loadMeta();
    if (!meta) return true;
    // The closed tombstone and retry alarm survive eviction and a D1 outage.
    await this.state.storage.setAlarm(Date.now() + 30_000);
    await this.saveMeta({ ...meta, closed: true });
    this.broadcast({ type: 'room-closed', reason });
    for (const { ws } of this.getSockets()) {
      try {
        ws.close(1000, reason);
      } catch {
        // ignore
      }
    }
    try {
      await this.env.DB.prepare(`UPDATE live_rooms SET status='closed', expires_at=MIN(expires_at,?)
        WHERE code=? AND status IN ('active','closing','creating') AND (? IS NULL OR created_at=?)`)
        .bind(Date.now()+LIVE_CLOSED_RETAIN_MS,meta.code,meta.generation??null,meta.generation??null).run();
    } catch {
      return false;
    }
    await this.state.storage.deleteAll();
    await this.state.storage.deleteAlarm?.();
    this.metaCache = null;
    this.mapCache = null;
    this.mapBytesEstimate = 0;
    this.opLogCache = [];
    this.editorsCache = new Set();
    this.colorsCache = new Map();
    this.tokensCache = new Map();
    this.chatCache = [];
    this.clearAllClientRateStates();
    this.lastChatByClient.clear();
    this.ephemeralRateByClient.clear();
    this.pingRateByClient.clear();
    this.rtcSignalRateByClient.clear();
    this.participantAccessCache = null;
    return true;
  }

  private async issueEditTokenForClient(clientId: string): Promise<string> {
    const tokens = await this.loadTokens();
    for (const [tok, cid] of tokens.entries()) {
      if (cid === clientId) return tok;
    }
    const token = randomToken(24);
    tokens.set(token, clientId);
    await this.saveTokens(tokens);
    return token;
  }

  private async revokeEditTokensForClient(clientId: string): Promise<void> {
    const tokens = await this.loadTokens();
    let changed = false;
    for (const [tok, cid] of [...tokens.entries()]) {
      if (cid === clientId) {
        tokens.delete(tok);
        changed = true;
      }
    }
    if (changed) await this.saveTokens(tokens);
  }

  private async pruneTickets(): Promise<Record<string, PendingTicket>> {
    const tickets = (await this.state.storage.get<Record<string, PendingTicket>>(KEY_TICKETS)) ?? {};
    const now = Date.now();
    let changed = false;
    for (const [key, t] of Object.entries(tickets)) {
      if (!t || t.expiresAt <= now) {
        delete tickets[key];
        changed = true;
      }
    }
    if (changed) await this.state.storage.put(KEY_TICKETS, tickets);
    const connected = new Set(this.getSockets().filter(s=>!s.att.replaced).map(s=>s.att.clientId));
    const reserved = new Set(Object.values(tickets).filter(t=>t.editToken).map(t=>t.editToken));
    const tokens = await this.loadTokens();
    let removed = false;
    for(const [token,client] of tokens) {
      if (!connected.has(client) && !reserved.has(token)) { tokens.delete(token); removed=true; }
    }
    if(removed) await this.saveTokens(tokens);
    return tickets;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.pathname !== '/ws') return this.handleRequest(request, url);
    const admission = this.wsConnectTail.then(() => this.handleRequest(request, url));
    this.wsConnectTail = admission.then(() => {}, () => {});
    return admission;
  }

  private async handleRequest(request: Request, url: URL): Promise<Response> {
    const path = url.pathname;

    if (request.method === 'POST' && path === '/internal/sync-lease') {
      const meta=await this.loadMeta();
      return meta && !meta.closed && await this.syncLease(meta) ? doJson({ok:true}) : doJson({error:'直播间已结束'},404);
    }

    if (request.method === 'POST' && path === '/internal/init') {
      const body = (await request.json()) as {
        code: string;
        sessionHash: string;
        generation: number;
        hostUserId: number;
        hostOsuId: number;
        hostUsername: string;
        hostAvatar?: string | null;
        title?: string;
      };
      const now = Date.now();
      const clientId = `c_${randomToken(8)}`;
      const identityKey = `u:${body.hostUserId}`;
      const hostAvatar = sanitizeAvatarUrl(body.hostAvatar) ?? (body.hostOsuId > 0 ? `https://a.ppy.sh/${body.hostOsuId}` : null);
      const ticket = randomToken(24);
      const editToken = randomToken(24);
      const meta: RoomMeta = {
        protocolVersion: LIVE_PROTOCOL_VERSION,
        code: body.code,
        hostUserId: body.hostUserId,
        hostOsuId: body.hostOsuId,
        hostUsername: sanitizeLiveUsername(body.hostUsername, '主播'),
        hostAvatar,
        title: typeof body.title === 'string' ? body.title.slice(0, 140) : '',
        createdAt: now,
        generation: body.generation,
        expiresAt: now + LIVE_ROOM_TTL_MS,
        allowAllEdit: false,
        allowViewerDraw: true,
        allowViewerChat: true,
        hostClientId: clientId,
        hostDisconnectedAt: now,
        closed: false,
        nextColorIndex: 1,
      };
      for (const {ws,att} of this.getSockets()) {
        att.replaced = true;
        ws.serializeAttachment(att);
        ws.close(1000, 'replaced');
      }
      await this.state.storage.deleteAll();
      this.metaCache = undefined;
      this.mapCache = null;
      this.mapBytesEstimate = 0;
      this.opLogCache = [];
      this.editorsCache = new Set();
      this.colorsCache = new Map([[identityKey, pickLiveColor(0)]]);
      this.tokensCache = new Map([[editToken, clientId]]);
      this.chatCache = [];
      this.lastChatByClient.clear();
      this.ephemeralRateByClient.clear();
      this.pingRateByClient.clear();
      this.rtcSignalRateByClient.clear();
      this.participantAccessCache = null;
      await this.saveMeta(meta);
      await this.saveColors(this.colorsCache);
      await this.saveTokens(this.tokensCache);
      const pending: PendingTicket = {
        clientId,
        identityKey,
        userId: meta.hostUserId,
        sessionHash: body.sessionHash,
        osuId: meta.hostOsuId,
        username: meta.hostUsername,
        avatar: hostAvatar,
        color: pickLiveColor(0),
        isHost: true,
        isGuest: false,
        ipHash: null,
        editToken,
        expiresAt: now + TICKET_TTL_MS,
      };
      await this.state.storage.put(KEY_TICKETS, { [ticket]: pending });
      await this.state.storage.setAlarm(now + LIVE_HOST_GRACE_MS);
      const participant: LiveParticipant = {
        clientId,
        username: pending.username,
        color: pending.color,
        isHost: true,
        isGuest: false,
        osuId: meta.hostOsuId,
        ...(hostAvatar ? { avatar: hostAvatar } : {}),
        canEdit: true,
        timeMs: 0,
        isPlaying: false,
        rate: 1,
        followClientId: null,
      };
      return doJson({ ticket, editToken, participant, expiresAt: meta.expiresAt });
    }

    if (request.method === 'POST' && path === '/internal/ticket') {
      const meta = await this.loadMeta();
      if (!meta || meta.closed || (meta.expiresAt <= Date.now() && !(await this.syncLease(meta)))) {
        return doJson({ error: '直播间不存在或已结束' }, 404);
      }
      const body = (await request.json()) as {
        sessionHash?: string | null;
        userId: number | null;
        osuId: number | null;
        username?: string;
        avatar?: string | null;
        guestName?: string;
        guestId?: string | null;
        guestIpHash?: string | null;
        readOnly?: boolean;
      };
      const isHost = body.userId !== null && body.userId === meta.hostUserId;
      const isGuest = body.userId === null;
      const clientId = `c_${randomToken(8)}`;
      const guestId = isGuest ? sanitizeLiveGuestId(body.guestId) : null;
      const identityKey = !isGuest ? `u:${body.userId}` : guestId ? `g:${guestId}` : `g_tmp:${clientId}`;
      const ipHash =
        isGuest && typeof body.guestIpHash === 'string' && /^[0-9a-f]{16,64}$/i.test(body.guestIpHash)
          ? body.guestIpHash.toLowerCase()
          : null;

      const activeSockets = this.getSockets();
      const otherSockets = activeSockets.filter((entry) => resolveIdentityKey(entry.att) !== identityKey);
      if (!isHost && otherSockets.length >= LIVE_MAX_PARTICIPANTS) {
        return doJson({ error: `直播间人数已达上限（${LIVE_MAX_PARTICIPANTS} 人）` }, 409);
      }
      if (isGuest && ipHash) {
        const sameIpGuests = new Set<string>();
        for (const entry of otherSockets) {
          if (entry.att.isGuest && entry.att.ipHash === ipHash) {
            sameIpGuests.add(resolveIdentityKey(entry.att));
          }
        }
        if (sameIpGuests.size >= LIVE_MAX_GUESTS_PER_IP) {
          return doJson({ error: '当前网络下游客数已达上限，请登录后加入或关闭其他设备页面' }, 429);
        }
      }

      const now = Date.now();
      const tickets = await this.pruneTickets();
      if (Object.keys(tickets).length >= MAX_PENDING_TICKETS) {
        const oldest = Object.entries(tickets).sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0];
        if (oldest) { if (oldest[1].editToken) await this.revokeEditTokensForClient(oldest[1].clientId); delete tickets[oldest[0]]; }
      }
      const colors = await this.loadColors();
      let color: string;
      if (isHost) {
        color = pickLiveColor(0);
      } else {
        const savedColor = colors.get(identityKey);
        if (savedColor) {
          color = savedColor;
        } else {
          color = pickLiveColor(meta.nextColorIndex++);
          if (colors.size < MAX_STORED_COLORS) {
            colors.set(identityKey, color);
            await this.saveColors(colors);
          }
        }
      }
      const avatar = isGuest
        ? null
        : sanitizeAvatarUrl(body.avatar) ?? (body.osuId && body.osuId > 0 ? `https://a.ppy.sh/${body.osuId}` : null);
      const fallbackGuest = `访客-${Math.floor(1000 + (crypto.getRandomValues(new Uint16Array(1))[0] % 9000))}`;
      const username = isGuest
        ? sanitizeLiveUsername(body.guestName, fallbackGuest)
        : sanitizeLiveUsername(body.username, meta.hostUsername);
      const editors = await this.loadEditors();
      const canEdit = !body.readOnly && (isHost || meta.allowAllEdit || editors.has(identityKey));
      const editToken = null; // 仅在一次性票据兑换、参与者实际连接后登记令牌。
      const ticket = randomToken(24);
      tickets[ticket] = {
        clientId,
        identityKey,
        userId: body.userId,
        sessionHash: body.sessionHash,
        osuId: body.osuId,
        username,
        avatar,
        color,
        isHost,
        isGuest,
        ipHash,
        editToken,
        expiresAt: now + TICKET_TTL_MS,
      };
      await this.state.storage.put(KEY_TICKETS, tickets);
      await this.saveMeta(meta);
      const participant: LiveParticipant = {
        clientId,
        username,
        color,
        isHost,
        isGuest,
        osuId: body.osuId,
        ...(avatar ? { avatar } : {}),
        canEdit,
        timeMs: 0,
        isPlaying: false,
        rate: 1,
        followClientId: isHost ? null : meta.hostClientId,
      };
      return doJson({
        ticket,
        editToken,
        participant,
        roomTitle: meta.title,
        hostUsername: meta.hostUsername,
      });
    }

    if (request.method === 'POST' && path === '/internal/verify-edit-token') {
      const meta = await this.loadMeta();
      if (!meta || meta.closed || (meta.expiresAt <= Date.now() && !(await this.syncLease(meta)))) {
        return doJson({ ok: false }, 404);
      }
      const body = (await request.json()) as { token?: string };
      if (!body.token || typeof body.token !== 'string') return doJson({ ok: false }, 403);
      const pendingTickets = await this.pruneTickets();
      const tokens = await this.loadTokens();
      const clientId = tokens.get(body.token);
      if (!clientId) return doJson({ ok: false }, 403);
      // The initial host token may be used for uploads before the socket opens.
      const principal = this.getSockets().find(entry => !entry.att.replaced && entry.att.clientId === clientId)?.att
        ?? Object.values(pendingTickets).find(t => t.isHost && t.clientId === clientId && t.editToken === body.token);
      if (!principal || await this.accountAccess(meta, principal) !== 'write') return doJson({ ok: false }, 403);
      const editors = await this.loadEditors();
      if ((principal.isHost && clientId === meta.hostClientId) || meta.allowAllEdit || this.isIdentityEditor(editors, principal)) {
        const writer: LiveWriter = principal.isGuest ? null : { userId: principal.userId!, sessionHash: principal.sessionHash! };
        return doJson({ ok: true, clientId, writer });
      }
      return doJson({ ok: false }, 403);
    }

    if (request.method === 'POST' && path === '/internal/close') {
      const meta = await this.loadMeta();
      const expected = url.searchParams.get('generation');
      if (expected && meta?.generation !== undefined && meta.generation !== Number(expected)) return doJson({ ok: true });
      const closed = await this.closeRoom('host-closed');
      return doJson({ ok: closed }, closed ? 200 : 503);
    }

    if (request.method === 'GET' && path === '/internal/status') {
      const meta = await this.loadMeta();
      if (!meta) return doJson({ error: '直播间不存在' }, 404);
      const sockets = this.getSockets();
      const now = Date.now();
      const closed = meta.closed || (meta.expiresAt <= now && !(await this.syncLease(meta)));
      const hostConnected =
        !closed &&
        (meta.hostDisconnectedAt === null
          ? meta.hostClientId !== null
          : now - meta.createdAt < 5000 && meta.hostDisconnectedAt === meta.createdAt);
      const participants = closed
        ? []
        : sockets.map((entry) => ({
            clientId: entry.att.clientId,
            username: entry.att.username,
            osuId: entry.att.osuId,
            avatar: entry.att.avatar ?? null,
            isHost: entry.att.isHost,
            isGuest: entry.att.isGuest,
            canEdit: entry.att.canEdit,
          }));
      let beatmap: { artist: string; title: string; version: string; creator: string } | null = null;
      if (meta.mapSummary !== undefined) {
        beatmap = meta.mapSummary;
      } else {
        const map = await this.loadMap();
        const beatmapMeta = map?.beatmap?.metadata;
        beatmap = beatmapMeta
          ? {
              artist: String(beatmapMeta.artist || ''),
              title: String(beatmapMeta.title || ''),
              version: String(beatmapMeta.version || ''),
              creator: String(beatmapMeta.creator || ''),
            }
          : null;
      }
      const hostAvatar =
        meta.hostAvatar ?? (meta.hostOsuId > 0 ? `https://a.ppy.sh/${meta.hostOsuId}` : null);
      return doJson({
        code: meta.code,
        closed,
        hostConnected,
        hostDisconnectedAt: meta.hostDisconnectedAt,
        host: {
          osuId: meta.hostOsuId,
          username: meta.hostUsername,
          avatar: hostAvatar,
        },
        title: meta.title,
        beatmap,
        participantCount: participants.length,
        maxParticipants: LIVE_MAX_PARTICIPANTS,
        participants,
        roomSettings: {
          allowAllEdit: meta.allowAllEdit,
          allowViewerDraw: meta.allowViewerDraw,
          allowViewerChat: meta.allowViewerChat !== false,
        },
        createdAt: meta.createdAt,
        expiresAt: meta.expiresAt,
      });
    }

    if (request.method === 'GET' && path === '/ws') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return doJson({ error: '需要 WebSocket 升级请求' }, 426);
      }
      let meta = await this.loadMeta();
      if (!meta || meta.closed || (meta.expiresAt <= Date.now() && !(await this.syncLease(meta)))) {
        return doJson({ error: '直播间不存在或已结束' }, 404);
      }
      const ticket = url.searchParams.get('ticket') ?? '';
      const tickets = await this.pruneTickets();
      const pending = Object.hasOwn(tickets, ticket) ? tickets[ticket] : undefined;
      if (!pending || typeof pending !== 'object') return doJson({ error: '进房凭证无效或已过期，请刷新重试' }, 401);
      delete tickets[ticket];
      await this.state.storage.put(KEY_TICKETS, tickets);

      const participantsAccess = await this.checkParticipants(meta, pending);
      const access = participantsAccess ? participantsAccess.get(pending.clientId) ?? 'revoked' : 'closed';
      if (access === 'closed') return doJson({ error: '直播间已结束' }, 404);
      if (access === 'revoked' || (access === 'read' && pending.isHost)) {
        await this.revokeEditTokensForClient(pending.clientId);
        return doJson({ error: '进房凭证已撤销，请重新登录' }, 403);
      }
      const pendingIdentityKey = pending.identityKey || resolveIdentityKey(pending);
      // Recover before displacing an existing host or accepting a new socket.
      await this.loadMap();
      const editors = await this.loadEditors();
      const fullTiming = url.searchParams.get('fullTiming') === '1';
      const libraryPipe = url.searchParams.get('libraryPipe') === '1';
      const patchOps = url.searchParams.get('proto') === String(LIVE_PROTOCOL_VERSION) &&
        url.searchParams.get('patchOps') === '1';
      if (pending.isHost) {
        // syncLease publishes the candidate via saveMeta only after D1 accepts renewal.
        const candidate = {
          ...meta, hostClientId: pending.clientId, hostDisconnectedAt: null,
          hostFullTiming: fullTiming, hostLibraryPipe: libraryPipe, hostPatchOps: patchOps,
        };
        if (!(await this.syncLease(candidate, true))) {
          if (this.metaCache === meta) this.metaCache = undefined;
          return doJson({ error: '直播间已结束' }, 404);
        }
        meta = candidate;
      }

      const canEdit = access === 'write' && (pending.isHost || meta.allowAllEdit || editors.has(pendingIdentityKey) || editors.has(pending.clientId));
      const editToken = canEdit ? (await this.issueEditTokenForClient(pending.clientId)) : null;

      // Keep the final capacity check, replacement and accept together without yielding.
      const activeSockets = this.getSockets();
      const otherSockets = activeSockets.filter((entry) => resolveIdentityKey(entry.att) !== pendingIdentityKey);
      if (!pending.isHost && otherSockets.length >= LIVE_MAX_PARTICIPANTS) {
        if (editToken) await this.revokeEditTokensForClient(pending.clientId);
        return doJson({ error: `直播间人数已达上限（${LIVE_MAX_PARTICIPANTS} 人）` }, 409);
      }
      if (pending.isGuest && pending.ipHash) {
        const sameIpGuests = new Set<string>();
        for (const entry of otherSockets) {
          if (entry.att.isGuest && entry.att.ipHash === pending.ipHash) {
            sameIpGuests.add(resolveIdentityKey(entry.att));
          }
        }
        if (sameIpGuests.size >= LIVE_MAX_GUESTS_PER_IP) {
          if (editToken) await this.revokeEditTokensForClient(pending.clientId);
          return doJson({ error: '当前网络下游客数已达上限，请登录后加入或关闭其他设备页面' }, 429);
        }
      }

      // 同一身份（登录 userId / 同浏览器 guestId / 主播）单端互斥：新连接顶掉旧连接。
      const replacedSockets = activeSockets.filter(
        (entry) => resolveIdentityKey(entry.att) === pendingIdentityKey || (pending.isHost && entry.att.isHost),
      );
      for (const old of replacedSockets) {
        old.att.replaced = true;
        try {
          old.ws.serializeAttachment(old.att);
        } catch {
          // ignore
        }
        this.clearClientRateState(old.att.clientId);
        this.send(old.ws, { type: 'room-closed', reason: 'replaced' });
        try {
          old.ws.close(LIVE_WS_CLOSE_REPLACED, 'replaced');
        } catch {
          // ignore
        }
        this.broadcast({ type: 'participant-left', clientId: old.att.clientId }, old.att.clientId);
      }

      const pair = new WebSocketPair();
      const [clientWs, serverWs] = Object.values(pair);
      const attachment: ClientAttachment = {
        fullTiming,
        libraryPipe,
        patchOps,
        clientId: pending.clientId,
        generation: meta.generation,
        identityKey: pendingIdentityKey,
        userId: pending.userId,
        sessionHash: pending.sessionHash,
        osuId: pending.osuId,
        username: pending.username,
        avatar: pending.avatar,
        color: pending.color,
        isHost: pending.isHost,
        isGuest: pending.isGuest,
        ipHash: pending.ipHash,
        canEdit,
        timeMs: 0,
        isPlaying: false,
        rate: 1,
        followClientId: pending.isHost ? null : meta.hostClientId,
        joinedAt: Date.now(),
      };
      this.state.acceptWebSocket(serverWs);
      serverWs.serializeAttachment(attachment);
      for (const old of replacedSockets) await this.revokeEditTokensForClient(old.att.clientId);

      const participants = this.getSockets().map((entry) => toParticipant(entry.att));
      const map = await this.loadMap();
      const chatHistory = await this.loadChat();
      const settings = this.roomSettings(meta);

      this.send(serverWs, {
        type: 'welcome',
        snapshotAck: true,
        code: meta.code,
        self: toParticipant(attachment),
        room: settings,
        participants,
        map,
        editToken,
        chatHistory,
      });

      this.broadcast({ type: 'participant-joined', participant: toParticipant(attachment) }, attachment.clientId);
      if (pending.isHost) {
        this.broadcast({ type: 'room-settings', room: settings }, attachment.clientId);
      }

      return new Response(null, { status: 101, webSocket: clientWs });
    }

    return doJson({ error: 'not found' }, 404);
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = ws.deserializeAttachment() as ClientAttachment | null;
    if (!att || att.replaced) return;
    const rawBytes =
      typeof message === 'string'
        ? new TextEncoder().encode(message).byteLength
        : message.byteLength;
    if (rawBytes > LIVE_MAX_SNAPSHOT_BYTES + 32_768) {
      this.send(ws, { type: 'error', message: '消息体积超出限制' });
      return;
    }
    const raw = typeof message === 'string' ? message : new TextDecoder().decode(message);

    let msg: LiveClientToServerMessage;
    try {
      msg = JSON.parse(raw) as LiveClientToServerMessage;
    } catch {
      this.send(ws, { type: 'error', message: '消息格式错误' });
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

    // Reject excess traffic and enforce cooldowns before queuing into mutationTail or querying D1.
    if (msg.type === 'ephemeral' && !this.checkRateLimit(this.ephemeralRateByClient, att.clientId, EPHEMERAL_MAX_PER_WINDOW)) {
      return;
    }
    if (msg.type === 'ping' && !this.checkRateLimit(this.pingRateByClient, att.clientId, PING_MAX_PER_WINDOW)) {
      return;
    }
    if (msg.type === 'rtc-signal' && !this.checkRateLimit(
      this.rtcSignalRateByClient,
      att.clientId,
      att.isHost ? RTC_SIGNAL_HOST_MAX_PER_WINDOW : RTC_SIGNAL_VIEWER_MAX_PER_WINDOW,
    )) {
      return;
    }
    if (msg.type === 'chat') {
      const clientMsgId =
        typeof msg.clientMsgId === 'string' && msg.clientMsgId.trim().length > 0
          ? msg.clientMsgId.trim().slice(0, 128)
          : undefined;
      const now = Date.now();
      const prevSentAt = this.lastChatByClient.get(att.clientId) ?? 0;
      if (now - prevSentAt < LIVE_CHAT_COOLDOWN_MS) {
        this.send(ws, {
          type: 'error',
          message: '发言太快了，请稍等片刻',
          ...(clientMsgId ? { clientMsgId } : {}),
        });
        return;
      }
      this.lastChatByClient.set(att.clientId, now);
    } else if (msg.type === 'rename') {
      if (!att.isGuest) return;
      const now = Date.now();
      const prevRenamedAt = this.lastRenameByClient.get(att.clientId) ?? 0;
      if (now - prevRenamedAt < LIVE_RENAME_COOLDOWN_MS) {
        this.send(ws, { type: 'error', message: '改名太频繁，请稍后再试' });
        return;
      }
      this.lastRenameByClient.set(att.clientId, now);
    } else if (msg.type === 'op') {
      if (!this.checkRateLimit(this.opRateByClient, att.clientId, OP_MAX_PER_WINDOW)) {
        const opId = typeof msg.opId === 'string' ? msg.opId.slice(0, 80) : undefined;
        this.send(ws, {
          type: 'error',
          message: '协同操作过于频繁，请稍后再试',
          ...(opId ? { opId } : {}),
          rateLimited: true,
        });
        return;
      }
    } else if (
      msg.type === 'map-snapshot' ||
      msg.type === 'assets-updated' ||
      msg.type === 'set-permissions' ||
      msg.type === 'close-room'
    ) {
      const max =
        msg.type === 'map-snapshot'
          ? 4
          : msg.type === 'assets-updated'
            ? 20
            : msg.type === 'set-permissions'
              ? CONTROL_MAX_PER_WINDOW
              : 2;
      if (!this.checkRateLimit(this.controlRateByClient, `${att.clientId}:${msg.type}`, max)) {
        this.send(ws, {
          type: 'error',
          message: '操作过于频繁，请稍后再试',
          ...(msg.type === 'map-snapshot' ? { snapshotMapId: snapshotId(msg.snapshot) } : {}),
        });
        return;
      }
    } else if (msg.type !== 'ephemeral' && msg.type !== 'rtc-signal' && msg.type !== 'ping') {
      return;
    }
    const dispatch = () => this.handleMessage(ws, msg, rawBytes);
    if (msg.type === 'ephemeral' || msg.type === 'rtc-signal' || msg.type === 'ping') return dispatch();
    const pending = this.mutationTail.then(dispatch);
    this.mutationTail = pending.catch(() => {});
    return pending;
  }

  private async handleMessage(ws: WebSocket, msg: LiveClientToServerMessage, rawBytes: number): Promise<void> {
    const att = ws.deserializeAttachment() as ClientAttachment | null;
    if (!att || att.replaced) return;
    const meta = await this.loadMeta();
    if (!meta || meta.closed) {
      this.send(ws, { type: 'room-closed', reason: 'closed' });
      return;
    }
    if (meta.generation !== undefined && att.generation !== meta.generation) {
      ws.close(1008, 'room-replaced');
      return;
    }
    // A connected host may edit or simply keep the session open without uploading a new map.
    const now=Date.now();
    const renew=att.isHost && meta.hostClientId===att.clientId && now+LIVE_ROOM_TTL_MS-meta.expiresAt >= 5*60_000;
    // Keep ping live against D1 so revocation takes effect immediately (ping is already rate-limited to 2/s).
    const allowCachedRoles = msg.type === 'ephemeral' || msg.type === 'rtc-signal';
    const roles = await this.checkParticipants(meta, undefined, allowCachedRoles);
    if (!roles) { await this.closeRoom('closed'); return; }
    const access = roles.get(att.clientId);
    if (!access || (ws.deserializeAttachment() as ClientAttachment | null)?.replaced) return;
    if (access === 'read' && msg.type !== 'ping' && msg.type !== 'rtc-signal' && !(msg.type === 'ephemeral' && msg.payload?.kind === 'presence')) {
      this.send(ws, { type: 'error', message: '账号当前仅可观看',
        ...(msg.type === 'map-snapshot' ? { snapshotMapId: snapshotId(msg.snapshot) } : {}),
        ...(msg.type === 'op' ? { opId: msg.opId } : {}),
      });
      return;
    }
    if ((renew || now>=meta.expiresAt) && !(await this.syncLease(meta,renew))) {
      await this.closeRoom('expired');
      return;
    }
    if (msg.type === 'ping') {
      this.send(ws, { type: 'pong', t: typeof msg.t === 'number' ? msg.t : now });
      return;
    }

    switch (msg.type) {
      case 'map-snapshot': {
        const snapshotMapId = snapshotId(msg.snapshot);
        if (!att.isHost) {
          this.send(ws, { type: 'error', snapshotMapId, message: '仅主播可切换直播谱面' });
          return;
        }
        if (rawBytes > LIVE_MAX_SNAPSHOT_BYTES) {
          this.send(ws, { type: 'error', snapshotMapId, message: '谱面快照超过 1.75 MB 限制' });
          return;
        }
        const snap = msg.snapshot;
        if (
          !snap ||
          typeof snap.mapId !== 'string' ||
          snap.mapId.length === 0 ||
          !isValidSnapshotBeatmap(snap.beatmap)
        ) {
          this.send(ws, { type: 'error', snapshotMapId, message: '谱面快照格式不合法' });
          return;
        }
        const difficultySet = sanitizeLiveDifficultySet(snap.difficultySet);
        const setId = typeof snap.setId === 'string' && snap.setId.length > 0 ? snap.setId.slice(0, 80) : null;
        const assets = sanitizeAssetManifest(snap.assets);
        if (!assets) {
          this.send(ws, { type: 'error', snapshotMapId, message: '内嵌音效数量超过房间上限' });
          return;
        }
        normalizeLiveTimingPointsInPlace(snap.beatmap.timingPoints);
        assignTimingPointIds(snap.beatmap.timingPoints);
        snap.beatmap.difficulty = normalizeDifficultyPatch(
          { ...DEFAULT_DIFFICULTY_FIELDS },
          snap.beatmap.difficulty,
        );
        const normalized: LiveMapSnapshot = {
          mapId: snap.mapId.slice(0, 80),
          ...(setId ? { setId } : {}),
          rev: 1,
          beatmap: snap.beatmap,
          formatVersion: Number.isFinite(snap.formatVersion) ? snap.formatVersion : 14,
          sampleMap: sanitizeSampleMapRecord(snap.sampleMap),
          ...(difficultySet ? { difficultySet } : {}),
          assets,
        };
        const bytes = snapshotBytes(normalized);
        if (bytes > LIVE_MAX_SNAPSHOT_BYTES) {
          this.send(ws, { type: 'error', snapshotMapId, message: '谱面快照超过 1.75 MB 限制' });
          return;
        }
        const snapshotMeta = buildRoomMetaFromBeatmap(
          { ...meta, protocolVersion: LIVE_PROTOCOL_VERSION },
          normalized.beatmap.metadata,
        );
        if (!(await this.syncLease(meta,true))) { await this.closeRoom('expired'); return; }
        // An already-connected host may be the first event after hibernation.
        await this.loadMap();
        await this.saveMap(normalized, bytes, snapshotMeta);
        this.broadcast({ type: 'map-snapshot', snapshot: normalized }, att.clientId);
        this.send(ws, { type: 'map-snapshot-ack', mapId: normalized.mapId, rev: normalized.rev });
        return;
      }

      case 'assets-updated': {
        const editors = await this.loadEditors();
        const allowed = att.isHost || meta.allowAllEdit || this.isIdentityEditor(editors, att);
        if (!allowed) return;
        const current = await this.loadMap();
        if (!current || current.mapId !== msg.mapId) return;
        const incoming = sanitizeAssetManifest(msg.assets);
        if (!incoming) {
          this.send(ws, { type: 'error', snapshotMapId: current.mapId, message: '内嵌音效数量超过房间上限' });
          return;
        }
        const map = { ...current, assets: structuredClone(current.assets) };
        if (att.isHost && incoming.mirrorHashes) {
          // Mirror announcements can arrive before the corresponding sample uploads.
          if (msg.fillMissingSamples === true) {
            for (const key of Object.keys(map.assets.embeddedSamples)) delete incoming.mirrorHashes['sample:' + key];
          }
          map.assets.mirrorHashes = incoming.mirrorHashes;
        }
        if (incoming.mirrorSetId !== undefined) map.assets.mirrorSetId = incoming.mirrorSetId;
        if (incoming.audio) map.assets.audio = incoming.audio;
        if (incoming.background) map.assets.background = incoming.background;
        for (const [k, v] of Object.entries(incoming.embeddedSamples)) {
          if (!isSafeRecordKey(k)) continue;
          if (msg.fillMissingSamples === true && Object.hasOwn(map.assets.embeddedSamples, k)) continue;
          map.assets.embeddedSamples[k] = v;
        }
        if (Object.keys(map.assets.embeddedSamples).length > LIVE_MAX_EMBEDDED_SAMPLE_KEYS) {
          this.send(ws, { type: 'error', snapshotMapId: current.mapId, message: '内嵌音效数量超过房间上限' });
          return;
        }
        if (incoming.difficulties) {
          const target = (map.assets.difficulties ??= {});
          for (const [k, v] of Object.entries(incoming.difficulties)) {
            if (!isSafeRecordKey(k)) continue;
            if (Object.keys(target).length >= LIVE_MAX_DIFFICULTIES && !Object.hasOwn(target, k)) break;
            target[k] = v;
          }
        }
        if (incoming.backgroundFiles) {
          const target = (map.assets.backgroundFiles ??= {});
          for (const [k, v] of Object.entries(incoming.backgroundFiles)) {
            if (!isSafeRecordKey(k)) continue;
            if (Object.keys(target).length >= LIVE_MAX_BACKGROUND_FILES && !Object.hasOwn(target, k)) break;
            target[k] = v;
          }
        }
        const bytes = snapshotBytes(map);
        if (bytes > LIVE_MAX_SNAPSHOT_BYTES) {
          this.send(ws, { type: 'error', snapshotMapId: current.mapId, message: '谱面快照超过 1.75 MB 限制' });
          return;
        }
        await this.saveMap(map, bytes);
        this.broadcast({ type: 'assets-updated', mapId: map.mapId, assets: map.assets });
        return;
      }

      case 'op': {
        const editors = await this.loadEditors();
        const allowed = att.isHost || meta.allowAllEdit || this.isIdentityEditor(editors, att);
        if (!allowed) {
          this.send(ws, { type: 'error', message: '当前没有编辑权限', opId: msg.opId });
          return;
        }
        const map = await this.loadMap();
        const reject = (message: string) => this.send(ws, {
          type: 'error', message, opId: msg.opId, authoritativeMap: map ?? undefined,
        });
        if (!map || map.mapId !== msg.mapId) return reject('谱面已切换，操作已忽略');
        if (!isValidLiveOp(msg.op)) return reject(att.patchOps ? '无效的协同操作' : '当前客户端不支持此协同协议，请升级后重试');
        if (!fitsLiveOpBytes(msg.op, rawBytes)) return reject('单次操作体积过大');
        if (!fitsHitObjectLimit(map.beatmap.hitObjects, msg.op)) return reject('房间谱面物件数已达上限');

        const rev = map.rev + 1;
        const needsFullTiming = liveTimingPatchSize(msg.op) > 5000;
        const usesPipeLibrary = liveOpUsesPipeLibraryKey(msg.op);
        const usesPatch = needsPatchOps(msg.op);
        if (usesPatch && !att.patchOps) return reject('当前客户端未协商补丁协议，请更新后重新加入');
        // A legacy host cannot hydrate a viewer snapshot without losing its local project binding.
        if (!att.isHost && (needsFullTiming || usesPipeLibrary || usesPatch)) {
          const hosts = this.getSockets().filter(peer => peer.att.isHost);
          // During reconnect grace only the last accepted host lease survives hibernation.
          const libraryPipe = hosts.length ? hosts.every(peer => peer.att.libraryPipe) : meta.hostLibraryPipe;
          const fullTiming = hosts.length ? hosts.every(peer => peer.att.fullTiming) : meta.hostFullTiming;
          const patchOps = hosts.length ? hosts.every(peer => peer.att.patchOps) : meta.hostPatchOps;
          if (usesPatch && !patchOps) return reject('主播客户端版本较旧，请主播升级后再同步此操作');
          if (usesPipeLibrary && !libraryPipe) return reject('主播客户端版本较旧，暂不支持同步该音效库绑定');
          if (needsFullTiming && !fullTiming) return reject('主播客户端版本较旧，暂不能同步超过 5000 条控制点');
        }
        const opLog = this.opLogCache ?? [];
        const useLog = rawBytes <= MAX_OP_LOG_ITEM_BYTES && opLog.length + 1 < MAX_OP_LOG_ENTRIES;
        if (projectedEmbeddedSampleKeyCount(map, msg.op) > LIVE_MAX_EMBEDDED_SAMPLE_KEYS) {
          return reject('内嵌音效数量超过房间上限');
        }
        // Allow for compact numeric exponents expanding in JSON, repeated filenames,
        // lowercasing and revision growth. Legacy duplicate IDs can multiply a patch.
        let bytes = this.mapBytesEstimate + rawBytes * 8 + 64;
        const exact = bytes >= LIVE_MAX_SNAPSHOT_BYTES || this.mapHasDuplicateIds || expandsSliderNodes(msg.op);
        const projected = exact ? structuredClone(map) : draftForOp(map, msg.op);
        applyLiveOpToData(projected.beatmap, projected.assets, msg.op);
        if (projected.beatmap.timingPoints.length > LIVE_MAX_TIMING_POINTS) return reject('房间谱面控制点数已达上限');
        projected.rev = rev;
        if (exact) {
          bytes = snapshotBytes(projected);
          if (bytes > LIVE_MAX_SNAPSHOT_BYTES) return reject('谱面快照超过 1.75 MB 限制');
        }
        const nextMeta = opContainsMetadataChange(msg.op)
          ? buildRoomMetaFromBeatmap(meta, projected.beatmap.metadata)
          : undefined;
        try {
          if (useLog) {
            const next = [...opLog, { mapId: map.mapId, rev, op: msg.op }];
            await this.persistMapState(() =>
              nextMeta
                ? this.state.storage.put({ [KEY_OP_LOG]: next, [KEY_META]: nextMeta })
                : this.state.storage.put(KEY_OP_LOG, next),
            );
            if (nextMeta) this.metaCache = nextMeta;
            this.mapCache = projected;
            this.mapBytesEstimate = bytes;
            this.opLogCache = next;
          } else {
            await this.saveMap(projected, bytes, nextMeta);
          }
        } catch (error) {
          // A failed acknowledgement may follow a durable commit. Re-read before
          // the next queued mutation, or let the client resync through welcome.
          const confirmed = await this.loadMap().catch(() => null);
          this.send(ws, { type: 'error', message: '协同操作写入异常，请核对已同步的谱面',
            opId: msg.opId, authoritativeMap: confirmed ?? undefined });
          throw error;
        }
        const echo: LiveServerToClientMessage = {
          type: 'op',
          rev,
          mapId: map.mapId,
          actorId: att.clientId,
          opId: typeof msg.opId === 'string' ? msg.opId.slice(0, 80) : '',
          op: msg.op,
        };
        if (needsFullTiming || usesPipeLibrary || usesPatch) {
          // Legacy viewers validate individual ops but load the server snapshot directly.
          const fallback: LiveServerToClientMessage = { type: 'map-snapshot', snapshot: projected };
          let echoRaw: string | undefined;
          let fallbackRaw: string | undefined;
          for (const peer of this.getSockets()) {
            // A legacy editor can send a pipe key even though it will ignore its own echo.
            const needsSnapshot = (usesPatch && !peer.att.patchOps) || (usesPipeLibrary && !peer.att.libraryPipe) ||
              (needsFullTiming && !peer.att.fullTiming && peer.att.clientId !== att.clientId);
            const raw = !peer.att.isHost && needsSnapshot
              ? (fallbackRaw ??= JSON.stringify(fallback))
              : (echoRaw ??= JSON.stringify(echo));
            this.sendRaw(peer.ws, raw);
          }
        } else {
          this.broadcast(echo);
        }
        return;
      }

      case 'set-permissions': {
        if (!att.isHost) {
          this.send(ws, { type: 'error', message: '仅主播可修改房间权限' });
          return;
        }
        const editors = await this.loadEditors();
        let settingsChanged = false;
        if (typeof msg.allowAllEdit === 'boolean' && msg.allowAllEdit !== meta.allowAllEdit) {
          meta.allowAllEdit = msg.allowAllEdit;
          settingsChanged = true;
        }
        if (typeof msg.allowViewerDraw === 'boolean' && msg.allowViewerDraw !== meta.allowViewerDraw) {
          meta.allowViewerDraw = msg.allowViewerDraw;
          settingsChanged = true;
        }
        if (typeof msg.allowViewerChat === 'boolean' && msg.allowViewerChat !== (meta.allowViewerChat !== false)) {
          meta.allowViewerChat = msg.allowViewerChat;
          settingsChanged = true;
        }
        if (typeof msg.targetClientId === 'string' && typeof msg.canEdit === 'boolean') {
          const targetEntry = this.getSockets().find((entry) => entry.att.clientId === msg.targetClientId);
          if (msg.canEdit) {
            if (targetEntry) {
              editors.add(resolveIdentityKey(targetEntry.att));
              await this.saveEditors(editors);
            }
          } else {
            const editorKey = targetEntry ? resolveIdentityKey(targetEntry.att) : msg.targetClientId;
            editors.delete(editorKey);
            editors.delete(msg.targetClientId);
            await this.saveEditors(editors);
          }
        }
        if (settingsChanged) await this.saveMeta(meta);

        // 同步每位受影响成员的 canEdit 状态与 R2 上传凭证。
        for (const entry of this.getSockets()) {
          if (entry.att.isHost) continue;
          const granted = meta.allowAllEdit || this.isIdentityEditor(editors, entry.att);
          const current = entry.ws.deserializeAttachment() as ClientAttachment | null;
          if (!current || current.replaced || !roles.has(current.clientId)) continue;
          entry.att = current;
          const nextCanEdit = granted && roles.get(entry.att.clientId) === 'write';
          if (nextCanEdit !== entry.att.canEdit) {
            entry.att.canEdit = nextCanEdit;
            entry.ws.serializeAttachment(entry.att);
            this.broadcast({ type: 'participant-updated', participant: toParticipant(entry.att) });
            if (nextCanEdit) {
              const token = await this.issueEditTokenForClient(entry.att.clientId);
              this.send(entry.ws, { type: 'edit-token', editToken: token });
            } else {
              await this.revokeEditTokensForClient(entry.att.clientId);
              this.send(entry.ws, { type: 'edit-token', editToken: null });
            }
          }
        }
        if (settingsChanged) {
          this.broadcast({ type: 'room-settings', room: this.roomSettings(meta) });
        }
        return;
      }

      case 'chat': {
        const clientMsgId =
          typeof msg.clientMsgId === 'string' && msg.clientMsgId.trim().length > 0
            ? msg.clientMsgId.trim().slice(0, 128)
            : undefined;
        if (!att.isHost && meta.allowViewerChat === false) {
          this.send(ws, {
            type: 'error',
            message: '主播已暂停观众发言',
            ...(clientMsgId ? { clientMsgId } : {}),
          });
          return;
        }
        const text = sanitizeLiveChatText(msg.text);
        if (!text) {
          if (clientMsgId) {
            this.send(ws, { type: 'error', message: '发言内容不能为空', clientMsgId });
          }
          return;
        }
        const now = Date.now();

        const chatMessage: LiveChatMessage = {
          id: `msg_${now.toString(36)}_${randomToken(4)}`,
          ...(clientMsgId ? { clientMsgId } : {}),
          from: att.clientId,
          username: att.username,
          color: att.color,
          isHost: att.isHost,
          text,
          sentAt: now,
        };
        const history = await this.loadChat();
        history.push(chatMessage);
        await this.saveChat(history);
        this.broadcast({ type: 'chat', message: chatMessage });
        return;
      }

      case 'rename': {
        if (!att.isGuest) return;
        const nextName = sanitizeLiveUsername(msg.username, att.username);
        if (nextName === att.username) return;
        att.username = nextName;
        ws.serializeAttachment(att);
        this.broadcast({ type: 'participant-updated', participant: toParticipant(att) });
        return;
      }

      case 'close-room': {
        if (!att.isHost) return;
        await this.closeRoom('host-closed');
        return;
      }

      case 'rtc-signal': {
        if (typeof msg.to !== 'string' || !isValidRtcSignal(msg.signal)) return;
        // 仅允许主机星型拓扑：主播 ↔ 观众之间转发信令，防止观众间滥用。
        const target = this.getSockets().find((entry) => entry.att.clientId === msg.to);
        if (!target) return;
        if (!att.isHost && !target.att.isHost) return;
        this.send(target.ws, { type: 'rtc-signal', from: att.clientId, signal: msg.signal });
        return;
      }

      case 'ephemeral': {
        const editors = msg.payload?.kind === 'preview' ? await this.loadEditors() : null;
        const sender = ws.deserializeAttachment() as ClientAttachment | null;
        if (!sender || sender.replaced) return;
        const from = msg.payload?.from;
        const relay = sender.isHost && typeof from === 'string' && from !== sender.clientId;
        const author = relay
          ? this.getSockets().find(e => !e.att.isHost && !e.att.replaced && e.att.clientId === from)
          : { ws, att: sender };
        if (!author) return;
        const sanitized = sanitizeEphemeralPayload(msg.payload, rawBytes, author.att);
        if (!sanitized) return;
        if (!author.att.isHost && sanitized.kind !== 'presence') {
          if (roles.get(author.att.clientId) !== 'write') return;
          if (sanitized.kind === 'brush' && !meta.allowViewerDraw) return;
          if (sanitized.kind === 'preview' && !meta.allowAllEdit &&
              (!editors || !this.isIdentityEditor(editors, author.att))) return;
        }
        if (sanitized.kind === 'presence') {
          const current = author.att;
          current.timeMs = sanitized.timeMs;
          current.isPlaying = sanitized.isPlaying;
          current.rate = sanitized.rate;
          current.followClientId = sanitized.followClientId;
          if (sanitized.difficultyId !== undefined) current.difficultyId = sanitized.difficultyId;
          author.ws.serializeAttachment(current);
        }
        this.broadcast({ type: 'ephemeral', payload: sanitized },
          relay ? new Set([sender.clientId, author.att.clientId]) : sender.clientId);
        return;
      }
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handleDisconnect(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleDisconnect(ws);
  }

  private async handleDisconnect(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as ClientAttachment | null;
    if (!att || att.replaced) return;
    this.clearClientRateState(att.clientId);
    const meta = await this.loadMeta();
    if (!meta || meta.closed) return;

    att.replaced = true;
    ws.serializeAttachment(att);
    if (!(await this.checkParticipants(meta))) return;
    await this.participantLeft(ws, att, meta);
  }

  private async participantLeft(ws: WebSocket, att: ClientAttachment, meta: RoomMeta): Promise<void> {
    this.clearClientRateState(att.clientId);
    this.participantAccessCache = null;
    if (!att.isHost) {
      await this.revokeEditTokensForClient(att.clientId);
    }
    this.broadcast({ type: 'participant-left', clientId: att.clientId }, att.clientId);

    // 若断开的是当前活跃主播（且无新主播连接顶替），进入 2 分钟重连宽限期。
    if (att.isHost && meta.hostClientId === att.clientId) {
      const anotherHost = this.getSockets().some((entry) => entry.ws !== ws && entry.att.isHost);
      if (!anotherHost) {
        const now = Date.now();
        meta.hostDisconnectedAt = now;
        await this.saveMeta(meta);
        await this.state.storage.setAlarm(Math.min(meta.expiresAt, now + LIVE_HOST_GRACE_MS));
        this.broadcast({ type: 'room-settings', room: this.roomSettings(meta) });
      }
    }
  }

  async alarm(): Promise<void> {
    const meta = await this.loadMeta();
    if (!meta) return;
    const now = Date.now();
    if (meta.closed || !(await this.syncLease(meta))) {
      await this.closeRoom('expired');
      return;
    }
    if (meta.hostDisconnectedAt !== null && now >= meta.hostDisconnectedAt + LIVE_HOST_GRACE_MS) {
      const hostOnline = this.getSockets().some((entry) => entry.att.isHost);
      if (!hostOnline) {
        await this.closeRoom('host-timeout');
        return;
      }
      meta.hostDisconnectedAt = null;
      await this.saveMeta(meta);
      // syncLease already scheduled the earlier deadline unless the host just returned.
      await this.state.storage.setAlarm(meta.expiresAt);
    }
  }
}
