import crypto from 'node:crypto';
import type { WebSocket } from 'ws';
import { assignTimingPointIds } from '@shared/editor/beatmap/controlPoints';
import { DEFAULT_DIFFICULTY_FIELDS, normalizeDifficultyPatch } from '@shared/editor/core/difficulty';
import type { EditorBeatmapData } from '@shared/editor/beatmap/types';
import {
  applyLiveOpToData,
  fitsLiveOpBytes,
  isBoundedLiveCoord,
  isSafeLiveAssetPath,
  isSafeLiveRecordKey,
  isValidLiveHitObject,
  isValidLiveOp,
  isValidSnapshotBeatmap,
  LIVE_CHAT_COOLDOWN_MS,
  LIVE_HOST_GRACE_MS,
  LIVE_MAX_BACKGROUND_FILES,
  LIVE_MAX_CHAT_HISTORY,
  LIVE_MAX_DIFFICULTIES,
  LIVE_MAX_EMBEDDED_SAMPLE_KEYS,
  LIVE_MAX_GUESTS_PER_IP,
  LIVE_MAX_HIT_OBJECTS,
  LIVE_MAX_PARTICIPANTS,
  LIVE_MAX_ROOM_BLOBS,
  LIVE_MAX_SNAPSHOT_BYTES,
  LIVE_MAX_TIMING_POINTS,
  LIVE_PROTOCOL_VERSION,
  LIVE_ROOM_TTL_MS,
  LIVE_SHA256_RE,
  LIVE_WS_CLOSE_REPLACED,
  liveOpUsesPipeLibraryKey,
  liveTimingPatchSize,
  normalizeLiveTimingPointsInPlace,
  pickLiveColor,
  sanitizeLiveChatText,
  sanitizeLiveDifficultySet,
  sanitizeLiveGuestId,
  sanitizeLiveUsername,
  sanitizeMirrorHashes,
  type LiveAssetManifest,
  type LiveAtomicOp,
  type LiveChatMessage,
  type LiveClientToServerMessage,
  type LiveEphemeralMessage,
  type LiveMapSnapshot,
  type LiveParticipant,
  type LiveRoomSettings,
  type LiveServerToClientMessage,
} from '@shared/editor/live/protocol';

const TICKET_TTL_MS = 90_000;
const MAX_PENDING_TICKETS = 64;
const MAX_STORED_COLORS = 128;
const MAX_EPHEMERAL_PRESENCE_BYTES = 4_096;
const MAX_EPHEMERAL_BRUSH_BYTES = 8_192;
const MAX_EPHEMERAL_PREVIEW_BYTES = 65_536;
const RATE_WINDOW_MS = 1_000;
const EPHEMERAL_MAX_PER_WINDOW = 150;
const PING_MAX_PER_WINDOW = 4;
const OP_MAX_PER_WINDOW = 40;
const CONTROL_MAX_PER_WINDOW = 10;
const LIVE_RENAME_COOLDOWN_MS = 3_000;
const LEASE_RENEW_THRESHOLD_MS = 5 * 60_000;
const MAX_EPHEMERAL_BUFFERED_BYTES = 256 * 1024;
const MAX_SOCKET_BUFFERED_BYTES = 4 * 1024 * 1024;

function safeMetaString(raw: unknown): string {
  return typeof raw === 'string' ? raw : '';
}

export interface InitRoomInput {
  code: string;
  sessionHash: string;
  generation: number;
  hostUserId: number;
  hostOsuId: number;
  hostUsername: string;
  hostAvatar?: string | null;
  title?: string;
}

export interface IssueTicketInput {
  sessionHash?: string | null;
  userId: number | null;
  osuId: number | null;
  username?: string;
  avatar?: string | null;
  guestName?: string;
  guestId?: string | null;
  guestIpHash?: string | null;
  readOnly?: boolean;
}

export interface PeerCapabilities {
  fullTiming: boolean;
  libraryPipe: boolean;
  patchOps: boolean;
}

interface PendingTicket {
  clientId: string;
  identityKey: string;
  sessionHash: string | null;
  userId: number | null;
  osuId: number | null;
  username: string;
  avatar: string | null;
  color: string;
  isHost: boolean;
  isGuest: boolean;
  ipHash: string | null;
  readOnly: boolean;
  editToken: string | null;
  expiresAt: number;
}

interface ClientState {
  ws: WebSocket;
  fullTiming: boolean;
  libraryPipe: boolean;
  patchOps: boolean;
  generation: number;
  clientId: string;
  identityKey: string;
  sessionHash: string | null;
  userId: number | null;
  osuId: number | null;
  username: string;
  avatar: string | null;
  color: string;
  isHost: boolean;
  isGuest: boolean;
  ipHash: string | null;
  readOnly: boolean;
  canEdit: boolean;
  timeMs: number;
  isPlaying: boolean;
  rate: number;
  followClientId: string | null;
  difficultyId?: string | null;
  joinedAt: number;
  replaced: boolean;
}

interface RoomMeta {
  protocolVersion: number;
  code: string;
  hostUserId: number;
  hostOsuId: number;
  hostUsername: string;
  hostAvatar: string | null;
  title: string;
  mapSummary: { artist: string; title: string; version: string; creator: string } | null;
  createdAt: number;
  generation: number;
  expiresAt: number;
  allowAllEdit: boolean;
  allowViewerDraw: boolean;
  allowViewerChat: boolean;
  hostClientId: string | null;
  hostDisconnectedAt: number | null;
  hostFullTiming: boolean;
  hostLibraryPipe: boolean;
  hostPatchOps: boolean;
  closed: boolean;
  nextColorIndex: number;
}

function randomToken(bytes = 24): string {
  return crypto.randomBytes(bytes).toString('hex');
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function sanitizeAvatarUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) return trimmed;
  return null;
}

function snapshotId(snapshot: LiveMapSnapshot | undefined): string | undefined {
  return typeof snapshot?.mapId === 'string' ? snapshot.mapId.slice(0, 80) : undefined;
}

function snapshotBytes(map: LiveMapSnapshot): number {
  return Buffer.byteLength(JSON.stringify(map), 'utf8');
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

function sanitizeSampleMapRecord(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlainRecord(raw)) return out;
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 4096) break;
    if (typeof v !== 'string' || k.length === 0 || k.length > 260 || v.length > 260 || !isSafeLiveRecordKey(k)) {
      continue;
    }
    out[k] = v;
    count++;
  }
  return out;
}

function sanitizeAssetManifest(raw: unknown): LiveAssetManifest | null {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const audio = isValidAssetRef(src.audio) ? (src.audio as LiveAssetManifest['audio']) : null;
  const background = isValidAssetRef(src.background) ? (src.background as LiveAssetManifest['background']) : null;
  const embeddedSamples: LiveAssetManifest['embeddedSamples'] = {};
  if (src.embeddedSamples && typeof src.embeddedSamples === 'object') {
    let count = 0;
    for (const [k, v] of Object.entries(src.embeddedSamples as Record<string, unknown>)) {
      if (k.length > 0 && k.length <= 260 && isSafeLiveRecordKey(k) && isValidAssetRef(v)) {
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
      if (k.length > 0 && k.length <= 80 && isSafeLiveRecordKey(k) && isValidAssetRef(v)) {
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
      if (k.length > 0 && k.length <= 260 && isSafeLiveRecordKey(k) && isValidAssetRef(v)) {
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
        artist: safeMetaString(bmMeta.artist),
        title: safeMetaString(bmMeta.title),
        version: safeMetaString(bmMeta.version),
        creator: safeMetaString(bmMeta.creator),
      }
    : null;
  const artist = safeMetaString(bmMeta?.artist).trim();
  const songTitle = safeMetaString(bmMeta?.title).trim();
  const nextTitle = [artist, songTitle].filter(Boolean).join(' - ');
  return { ...meta, title: nextTitle ? nextTitle.slice(0, 140) : meta.title, mapSummary };
}

function fitsHitObjectLimit(objects: EditorBeatmapData['hitObjects'], op: LiveAtomicOp): boolean {
  function addedUpperBound(change: LiveAtomicOp): number {
    if (change.kind === 'add-objects') return change.objects.length;
    if (change.kind === 'batch') return change.ops.reduce((n, child) => n + addedUpperBound(child), 0);
    return 0;
  }
  if (objects.length + addedUpperBound(op) <= LIVE_MAX_HIT_OBJECTS) return true;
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
      const key = change.asset.filename.toLowerCase();
      if (isSafeLiveRecordKey(key) && !Object.hasOwn(existing, key)) added.add(key);
    }
  }
  visit(op);
  return Object.keys(existing).length + added.size;
}

function needsPatchOps(op: LiveAtomicOp): boolean {
  if (op.kind === 'batch') return op.ops.some(needsPatchOps);
  return (
    op.kind === 'patch-objects' ||
    op.kind === 'patch-timing-points' ||
    op.kind === 'patch-bookmarks' ||
    (op.kind === 'set-sample-file' && op.unmounted !== undefined)
  );
}

function expandsSliderNodes(op: LiveAtomicOp): boolean {
  return op.kind === 'batch'
    ? op.ops.some(expandsSliderNodes)
    : op.kind === 'patch-objects' && op.patches.some((p) => p.spanCount !== undefined);
}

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
      case 'patch-timing-points':
        break;
      case 'patch-bookmarks':
        beatmap.editor = { ...beatmap.editor };
        break;
      case 'set-background':
        beatmap.events = { ...beatmap.events };
        break;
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
  client: ClientState,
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
      from: client.clientId,
      timeMs: typeof raw.timeMs === 'number' && Number.isFinite(raw.timeMs) ? raw.timeMs : client.timeMs,
      isPlaying: typeof raw.isPlaying === 'boolean' ? raw.isPlaying : client.isPlaying,
      rate:
        typeof raw.rate === 'number' && Number.isFinite(raw.rate) && raw.rate > 0 && raw.rate <= 4
          ? raw.rate
          : client.rate,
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
      from: client.clientId,
      strokeId: raw.strokeId,
      phase: raw.phase,
      timeMs: raw.timeMs,
      color: client.color,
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
      from: client.clientId,
      mapId: raw.mapId,
      objects,
    };
  }
  return null;
}

function toParticipant(c: ClientState): LiveParticipant {
  return {
    clientId: c.clientId,
    username: c.username,
    color: c.color,
    isHost: c.isHost,
    isGuest: c.isGuest,
    osuId: c.osuId,
    ...(c.avatar ? { avatar: c.avatar } : {}),
    canEdit: c.canEdit,
    timeMs: c.timeMs,
    isPlaying: c.isPlaying,
    rate: c.rate,
    followClientId: c.followClientId,
    ...(c.difficultyId !== undefined ? { difficultyId: c.difficultyId } : {}),
  };
}

export class LiveRoom {
  private meta: RoomMeta;
  private map: LiveMapSnapshot | null = null;
  private mapBytesEstimate = 0;
  private mapHasDuplicateIds = false;
  private readonly clients = new Set<ClientState>();
  private readonly tickets = new Map<string, PendingTicket>();
  private readonly editors = new Set<string>();
  private readonly colors = new Map<string, string>();
  private readonly tokens = new Map<string, string>();
  private readonly chatHistory: LiveChatMessage[] = [];
  private readonly lastChatByClient = new Map<string, number>();
  private readonly lastRenameByClient = new Map<string, number>();
  private readonly ephemeralRateByClient = new Map<string, { windowStart: number; count: number }>();
  private readonly pingRateByClient = new Map<string, { windowStart: number; count: number }>();
  private readonly opRateByClient = new Map<string, { windowStart: number; count: number }>();
  private readonly controlRateByClient = new Map<string, { windowStart: number; count: number }>();
  private readonly onClosed: (code: string) => void;

  constructor(input: InitRoomInput, onClosed: (code: string) => void) {
    this.onClosed = onClosed;
    const now = Date.now();
    const hostAvatar =
      sanitizeAvatarUrl(input.hostAvatar) ??
      (input.hostOsuId > 0 ? `https://a.ppy.sh/${input.hostOsuId}` : null);
    this.meta = {
      protocolVersion: LIVE_PROTOCOL_VERSION,
      code: input.code,
      hostUserId: input.hostUserId,
      hostOsuId: input.hostOsuId,
      hostUsername: sanitizeLiveUsername(input.hostUsername, '主播'),
      hostAvatar,
      title: typeof input.title === 'string' ? input.title.slice(0, 140) : '',
      mapSummary: null,
      createdAt: now,
      generation: input.generation,
      expiresAt: now + LIVE_ROOM_TTL_MS,
      allowAllEdit: false,
      allowViewerDraw: true,
      allowViewerChat: true,
      hostClientId: null,
      hostDisconnectedAt: now,
      hostFullTiming: true,
      hostLibraryPipe: true,
      hostPatchOps: true,
      closed: false,
      nextColorIndex: 1,
    };
    this.colors.set(`u:${input.hostUserId}`, pickLiveColor(0));
  }

  get code(): string {
    return this.meta.code;
  }

  get generation(): number {
    return this.meta.generation;
  }

  get isClosed(): boolean {
    return this.meta.closed;
  }

  get connectionCount(): number {
    let count = 0;
    for (const c of this.clients) if (!c.replaced) count++;
    return count;
  }

  issueHostInitTicket(sessionHash: string): {
    ticket: string;
    editToken: string;
    participant: LiveParticipant;
    expiresAt: number;
  } {
    const now = Date.now();
    const clientId = `c_${randomToken(8)}`;
    const identityKey = `u:${this.meta.hostUserId}`;
    const ticket = randomToken(24);
    const editToken = randomToken(24);
    this.meta.hostClientId = clientId;
    this.tokens.set(editToken, clientId);
    const pending: PendingTicket = {
      clientId,
      identityKey,
      userId: this.meta.hostUserId,
      sessionHash,
      osuId: this.meta.hostOsuId,
      username: this.meta.hostUsername,
      avatar: this.meta.hostAvatar,
      color: pickLiveColor(0),
      isHost: true,
      isGuest: false,
      ipHash: null,
      readOnly: false,
      editToken,
      expiresAt: now + TICKET_TTL_MS,
    };
    this.tickets.set(ticket, pending);
    return {
      ticket,
      editToken,
      expiresAt: this.meta.expiresAt,
      participant: {
        clientId,
        username: pending.username,
        color: pending.color,
        isHost: true,
        isGuest: false,
        osuId: this.meta.hostOsuId,
        ...(pending.avatar ? { avatar: pending.avatar } : {}),
        canEdit: true,
        timeMs: 0,
        isPlaying: false,
        rate: 1,
        followClientId: null,
      },
    };
  }

  issueTicket(input: IssueTicketInput): { ok: true; data: { ticket: string; editToken: null; participant: LiveParticipant; roomTitle: string; hostUsername: string } } | { ok: false; status: number; error: string } {
    const now = Date.now();
    if (this.meta.closed || this.meta.expiresAt <= now) {
      return { ok: false, status: 404, error: '直播间不存在或已结束' };
    }
    const isHost = input.userId !== null && input.userId === this.meta.hostUserId;
    const isGuest = input.userId === null;
    const clientId = `c_${randomToken(8)}`;
    const guestId = isGuest ? sanitizeLiveGuestId(input.guestId) : null;
    const identityKey = !isGuest ? `u:${input.userId}` : guestId ? `g:${guestId}` : `g_tmp:${clientId}`;
    const ipHash =
      isGuest && typeof input.guestIpHash === 'string' && /^[0-9a-f]{16,64}$/i.test(input.guestIpHash)
        ? input.guestIpHash.toLowerCase()
        : null;

    const active = this.activeClients();
    const others = active.filter((c) => c.identityKey !== identityKey);
    if (!isHost && others.length >= LIVE_MAX_PARTICIPANTS) {
      return { ok: false, status: 409, error: `直播间人数已达上限（${LIVE_MAX_PARTICIPANTS} 人）` };
    }
    if (isGuest && ipHash) {
      const sameIpGuests = new Set<string>();
      for (const c of others) {
        if (c.isGuest && c.ipHash === ipHash) sameIpGuests.add(c.identityKey);
      }
      if (sameIpGuests.size >= LIVE_MAX_GUESTS_PER_IP) {
        return { ok: false, status: 429, error: '当前网络下游客数已达上限，请登录后加入或关闭其他设备页面' };
      }
    }

    this.pruneTickets();
    if (this.tickets.size >= MAX_PENDING_TICKETS) {
      let oldestKey: string | null = null;
      let oldestExp = Infinity;
      for (const [k, v] of this.tickets) {
        if (v.expiresAt < oldestExp) {
          oldestExp = v.expiresAt;
          oldestKey = k;
        }
      }
      if (oldestKey) {
        const evicted = this.tickets.get(oldestKey);
        if (evicted?.editToken) this.revokeEditTokensForClient(evicted.clientId);
        this.tickets.delete(oldestKey);
      }
    }

    let color: string;
    if (isHost) {
      color = pickLiveColor(0);
    } else {
      const saved = this.colors.get(identityKey);
      if (saved) {
        color = saved;
      } else {
        color = pickLiveColor(this.meta.nextColorIndex++);
        if (this.colors.size < MAX_STORED_COLORS) {
          this.colors.set(identityKey, color);
        }
      }
    }
    const avatar = isGuest
      ? null
      : sanitizeAvatarUrl(input.avatar) ??
        (input.osuId && input.osuId > 0 ? `https://a.ppy.sh/${input.osuId}` : null);
    const fallbackGuest = `访客-${1000 + (crypto.randomBytes(2).readUInt16BE(0) % 9000)}`;
    const username = isGuest
      ? sanitizeLiveUsername(input.guestName, fallbackGuest)
      : sanitizeLiveUsername(input.username, this.meta.hostUsername);
    const readOnly = Boolean(input.readOnly);
    const canEdit = !readOnly && (isHost || this.meta.allowAllEdit || this.editors.has(identityKey));
    const ticket = randomToken(24);
    this.tickets.set(ticket, {
      clientId,
      identityKey,
      sessionHash: input.sessionHash ?? null,
      userId: input.userId,
      osuId: input.osuId,
      username,
      avatar,
      color,
      isHost,
      isGuest,
      ipHash,
      readOnly,
      editToken: null,
      expiresAt: now + TICKET_TTL_MS,
    });
    return {
      ok: true,
      data: {
        ticket,
        editToken: null,
        participant: {
          clientId,
          username,
          color,
          isHost,
          isGuest,
          osuId: input.osuId,
          ...(avatar ? { avatar } : {}),
          canEdit,
          timeMs: 0,
          isPlaying: false,
          rate: 1,
          followClientId: isHost ? null : this.meta.hostClientId,
        },
        roomTitle: this.meta.title,
        hostUsername: this.meta.hostUsername,
      },
    };
  }

  verifyEditToken(token: string | undefined): { ok: true; clientId: string } | { ok: false; status: number } {
    if (this.meta.closed || this.meta.expiresAt <= Date.now()) {
      return { ok: false, status: 404 };
    }
    if (!token || typeof token !== 'string') return { ok: false, status: 403 };
    this.pruneTickets();
    const clientId = this.tokens.get(token);
    if (!clientId) return { ok: false, status: 403 };
    const connected = this.activeClients().find((c) => c.clientId === clientId);
    if (connected) {
      if (connected.readOnly) return { ok: false, status: 403 };
      if ((connected.isHost && clientId === this.meta.hostClientId) || this.meta.allowAllEdit || this.isIdentityEditor(connected)) {
        return { ok: true, clientId };
      }
      return { ok: false, status: 403 };
    }
    for (const t of this.tickets.values()) {
      if (t.isHost && t.clientId === this.meta.hostClientId && t.clientId === clientId && t.editToken === token && !t.readOnly) {
        return { ok: true, clientId };
      }
    }
    return { ok: false, status: 403 };
  }

  touchLease(): void {
    if (this.meta.closed) return;
    const now = Date.now();
    if (this.meta.expiresAt <= now) return;
    if (now + LIVE_ROOM_TTL_MS - this.meta.expiresAt >= LEASE_RENEW_THRESHOLD_MS) {
      this.meta.expiresAt = now + LIVE_ROOM_TTL_MS;
    }
  }

  getStatus() {
    const now = Date.now();
    const closed = this.meta.closed || this.meta.expiresAt <= now;
    const hostConnected =
      !closed &&
      (this.meta.hostDisconnectedAt === null
        ? this.meta.hostClientId !== null
        : now - this.meta.createdAt < 5000 && this.meta.hostDisconnectedAt === this.meta.createdAt);
    const participants = closed
      ? []
      : this.activeClients().map((c) => ({
          clientId: c.clientId,
          username: c.username,
          osuId: c.osuId,
          avatar: c.avatar,
          isHost: c.isHost,
          isGuest: c.isGuest,
          canEdit: c.canEdit,
        }));
    const beatmap =
      this.meta.mapSummary ??
      (this.map?.beatmap?.metadata
        ? {
            artist: safeMetaString(this.map.beatmap.metadata.artist),
            title: safeMetaString(this.map.beatmap.metadata.title),
            version: safeMetaString(this.map.beatmap.metadata.version),
            creator: safeMetaString(this.map.beatmap.metadata.creator),
          }
        : null);
    return {
      code: this.meta.code,
      closed,
      hostConnected,
      hostDisconnectedAt: this.meta.hostDisconnectedAt,
      host: {
        osuId: this.meta.hostOsuId,
        username: this.meta.hostUsername,
        avatar: this.meta.hostAvatar,
      },
      title: this.meta.title,
      beatmap,
      participantCount: participants.length,
      maxParticipants: LIVE_MAX_PARTICIPANTS,
      participants,
      roomSettings: {
        allowAllEdit: this.meta.allowAllEdit,
        allowViewerDraw: this.meta.allowViewerDraw,
        allowViewerChat: this.meta.allowViewerChat,
      },
      createdAt: this.meta.createdAt,
      expiresAt: this.meta.expiresAt,
    };
  }

  canAcceptTicket(ticket: string): { ok: true; pending: PendingTicket } | { ok: false; status: number; error: string } {
    if (this.meta.closed || this.meta.expiresAt <= Date.now()) {
      return { ok: false, status: 404, error: '直播间不存在或已结束' };
    }
    this.pruneTickets();
    const pending = this.tickets.get(ticket);
    if (!pending) {
      return { ok: false, status: 401, error: '进房凭证无效或已过期，请刷新重试' };
    }
    this.tickets.delete(ticket);
    if (pending.readOnly && pending.isHost) {
      this.revokeEditTokensForClient(pending.clientId);
      return { ok: false, status: 403, error: '进房凭证已撤销，请重新登录' };
    }
    const active = this.activeClients();
    const others = active.filter((c) => c.identityKey !== pending.identityKey);
    if (!pending.isHost && others.length >= LIVE_MAX_PARTICIPANTS) {
      return { ok: false, status: 409, error: `直播间人数已达上限（${LIVE_MAX_PARTICIPANTS} 人）` };
    }
    if (pending.isGuest && pending.ipHash) {
      const sameIpGuests = new Set<string>();
      for (const c of others) {
        if (c.isGuest && c.ipHash === pending.ipHash) sameIpGuests.add(c.identityKey);
      }
      if (sameIpGuests.size >= LIVE_MAX_GUESTS_PER_IP) {
        return { ok: false, status: 429, error: '当前网络下游客数已达上限，请登录后加入或关闭其他设备页面' };
      }
    }
    return { ok: true, pending };
  }

  attachSocket(ws: WebSocket, pending: PendingTicket, caps: PeerCapabilities): void {
    if (pending.isHost) {
      for (const [ticketKey, t] of [...this.tickets.entries()]) {
        if (t.isHost) {
          if (t.editToken) this.revokeEditTokensForClient(t.clientId);
          this.tickets.delete(ticketKey);
        }
      }
      this.meta.hostClientId = pending.clientId;
      this.meta.hostDisconnectedAt = null;
      this.meta.hostFullTiming = caps.fullTiming;
      this.meta.hostLibraryPipe = caps.libraryPipe;
      this.meta.hostPatchOps = caps.patchOps;
      this.meta.expiresAt = Math.max(this.meta.expiresAt, Date.now() + LIVE_ROOM_TTL_MS);
    }

    const canEdit =
      !pending.readOnly &&
      (pending.isHost || this.meta.allowAllEdit || this.editors.has(pending.identityKey) || this.editors.has(pending.clientId));
    const editToken = canEdit ? this.issueEditTokenForClient(pending.clientId) : null;

    const replaced = this.activeClients().filter(
      (c) => c.identityKey === pending.identityKey || (pending.isHost && c.isHost),
    );
    for (const old of replaced) {
      old.replaced = true;
      this.clearClientRateState(old.clientId);
      this.send(old.ws, { type: 'room-closed', reason: 'replaced' });
      try {
        old.ws.close(LIVE_WS_CLOSE_REPLACED, 'replaced');
      } catch {}
      this.broadcast({ type: 'participant-left', clientId: old.clientId }, old.clientId);
      this.clients.delete(old);
      this.revokeEditTokensForClient(old.clientId);
    }

    const client: ClientState = {
      ws,
      fullTiming: caps.fullTiming,
      libraryPipe: caps.libraryPipe,
      patchOps: caps.patchOps,
      generation: this.meta.generation,
      clientId: pending.clientId,
      identityKey: pending.identityKey,
      sessionHash: pending.sessionHash,
      userId: pending.userId,
      osuId: pending.osuId,
      username: pending.username,
      avatar: pending.avatar,
      color: pending.color,
      isHost: pending.isHost,
      isGuest: pending.isGuest,
      ipHash: pending.ipHash,
      readOnly: pending.readOnly,
      canEdit,
      timeMs: 0,
      isPlaying: false,
      rate: 1,
      followClientId: pending.isHost ? null : this.meta.hostClientId,
      joinedAt: Date.now(),
      replaced: false,
    };
    this.clients.add(client);

    ws.on('message', (data, isBinary) => {
      if (client.replaced) return;
      const buf = Buffer.isBuffer(data)
        ? data
        : Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.from(data);
      try {
        this.handleRawMessage(client, buf, isBinary);
      } catch (err) {
        console.error('[live-server] ws message error', err);
        this.send(client.ws, { type: 'error', message: '消息处理异常' });
      }
    });
    ws.on('close', () => this.handleDisconnect(client));
    ws.on('error', () => this.handleDisconnect(client));

    const settings = this.roomSettings();
    const participants = this.activeClients().map(toParticipant);
    this.send(ws, {
      type: 'welcome',
      snapshotAck: true,
      code: this.meta.code,
      self: toParticipant(client),
      room: settings,
      participants,
      map: this.map,
      editToken,
      chatHistory: this.chatHistory.slice(-LIVE_MAX_CHAT_HISTORY),
    });
    this.broadcast({ type: 'participant-joined', participant: toParticipant(client) }, client.clientId);
    if (pending.isHost) {
      this.broadcast({ type: 'room-settings', room: settings }, client.clientId);
    }
  }

  close(reason: string, expectedGeneration?: number): boolean {
    if (expectedGeneration !== undefined && this.meta.generation !== expectedGeneration) {
      return true;
    }
    if (this.meta.closed) return true;
    this.meta.closed = true;
    this.broadcast({ type: 'room-closed', reason });
    for (const c of this.activeClients()) {
      c.replaced = true;
      try {
        c.ws.close(1000, reason);
      } catch {}
    }
    this.clients.clear();
    this.tickets.clear();
    this.tokens.clear();
    this.editors.clear();
    this.colors.clear();
    this.chatHistory.length = 0;
    this.lastChatByClient.clear();
    this.lastRenameByClient.clear();
    this.ephemeralRateByClient.clear();
    this.pingRateByClient.clear();
    this.opRateByClient.clear();
    this.controlRateByClient.clear();
    this.map = null;
    this.onClosed(this.meta.code);
    return true;
  }

  checkExpiry(now = Date.now()): boolean {
    if (this.meta.closed) return true;
    if (now >= this.meta.expiresAt) {
      this.close('expired');
      return true;
    }
    if (this.meta.hostDisconnectedAt !== null && now >= this.meta.hostDisconnectedAt + LIVE_HOST_GRACE_MS) {
      const hostOnline = this.activeClients().some((c) => c.isHost);
      if (!hostOnline) {
        this.close('host-timeout');
        return true;
      }
      this.meta.hostDisconnectedAt = null;
    }
    return false;
  }

  sweep(now: number): void {
    if (this.checkExpiry(now)) return;
    this.pruneTickets();
  }

  private handleDisconnect(client: ClientState): void {
    if (client.replaced) return;
    client.replaced = true;
    this.clients.delete(client);
    this.clearClientRateState(client.clientId);
    if (this.meta.closed) return;
    if (!client.isHost) {
      this.revokeEditTokensForClient(client.clientId);
    }
    this.broadcast({ type: 'participant-left', clientId: client.clientId }, client.clientId);
    if (client.isHost && this.meta.hostClientId === client.clientId) {
      const anotherHost = this.activeClients().some((c) => c.isHost);
      if (!anotherHost) {
        this.meta.hostDisconnectedAt = Date.now();
        this.broadcast({ type: 'room-settings', room: this.roomSettings() });
      }
    }
  }

  private handleRawMessage(client: ClientState, buf: Buffer, _isBinary: boolean): void {
    const rawBytes = buf.byteLength;
    if (rawBytes > LIVE_MAX_SNAPSHOT_BYTES + 32_768) {
      this.send(client.ws, { type: 'error', message: '消息体积超出限制' });
      return;
    }
    let msg: LiveClientToServerMessage;
    try {
      msg = JSON.parse(buf.toString('utf8')) as LiveClientToServerMessage;
    } catch {
      this.send(client.ws, { type: 'error', message: '消息格式错误' });
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
    if (this.meta.closed) {
      this.send(client.ws, { type: 'room-closed', reason: 'closed' });
      return;
    }
    const now = Date.now();
    if (now >= this.meta.expiresAt) {
      this.close('expired');
      return;
    }
    if (client.isHost && this.meta.hostClientId === client.clientId) {
      this.touchLease();
    }

    if (msg.type === 'ephemeral' && !this.checkRateLimit(this.ephemeralRateByClient, client.clientId, EPHEMERAL_MAX_PER_WINDOW)) {
      return;
    }
    if (msg.type === 'ping' && !this.checkRateLimit(this.pingRateByClient, client.clientId, PING_MAX_PER_WINDOW)) {
      return;
    }
    if (msg.type === 'chat') {
      const clientMsgId =
        typeof msg.clientMsgId === 'string' && msg.clientMsgId.trim().length > 0
          ? msg.clientMsgId.trim().slice(0, 128)
          : undefined;
      if (now - (this.lastChatByClient.get(client.clientId) ?? 0) < LIVE_CHAT_COOLDOWN_MS) {
        this.send(client.ws, {
          type: 'error',
          message: '发言太快了，请稍等片刻',
          ...(clientMsgId ? { clientMsgId } : {}),
        });
        return;
      }
      this.lastChatByClient.set(client.clientId, now);
    } else if (msg.type === 'rename') {
      if (!client.isGuest) return;
      if (now - (this.lastRenameByClient.get(client.clientId) ?? 0) < LIVE_RENAME_COOLDOWN_MS) {
        this.send(client.ws, { type: 'error', message: '改名太频繁，请稍后再试' });
        return;
      }
      this.lastRenameByClient.set(client.clientId, now);
    } else if (msg.type === 'op') {
      if (!this.checkRateLimit(this.opRateByClient, client.clientId, OP_MAX_PER_WINDOW)) {
        const opId = typeof msg.opId === 'string' ? msg.opId.slice(0, 80) : undefined;
        this.send(client.ws, {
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
      if (!this.checkRateLimit(this.controlRateByClient, `${client.clientId}:${msg.type}`, max)) {
        this.send(client.ws, {
          type: 'error',
          message: '操作过于频繁，请稍后再试',
          ...(msg.type === 'map-snapshot' ? { snapshotMapId: snapshotId(msg.snapshot) } : {}),
        });
        return;
      }
    } else if (msg.type === 'rtc-signal') {
      return;
    } else if (msg.type !== 'ephemeral' && msg.type !== 'ping') {
      return;
    }

    if (
      client.readOnly &&
      msg.type !== 'ping' &&
      !(msg.type === 'ephemeral' && msg.payload?.kind === 'presence')
    ) {
      this.send(client.ws, {
        type: 'error',
        message: '账号当前仅可观看',
        ...(msg.type === 'map-snapshot' ? { snapshotMapId: snapshotId(msg.snapshot) } : {}),
        ...(msg.type === 'op' ? { opId: msg.opId } : {}),
      });
      return;
    }

    switch (msg.type) {
      case 'ping':
        this.send(client.ws, { type: 'pong', t: typeof msg.t === 'number' ? msg.t : now });
        return;
      case 'map-snapshot':
        this.handleMapSnapshot(client, msg.snapshot, rawBytes);
        return;
      case 'assets-updated':
        this.handleAssetsUpdated(client, msg.mapId, msg.assets, msg.fillMissingSamples);
        return;
      case 'op':
        this.handleOp(client, msg.mapId, msg.opId, msg.op, rawBytes);
        return;
      case 'set-permissions':
        this.handleSetPermissions(client, msg);
        return;
      case 'chat':
        this.handleChat(client, msg.text, msg.clientMsgId);
        return;
      case 'rename':
        this.handleRename(client, msg.username);
        return;
      case 'close-room':
        if (!client.isHost) return;
        this.close('host-closed');
        return;
      case 'ephemeral':
        this.handleEphemeral(client, msg.payload, rawBytes);
        return;
    }
  }

  private handleMapSnapshot(client: ClientState, snap: LiveMapSnapshot, rawBytes: number): void {
    const smid = snapshotId(snap);
    if (!client.isHost) {
      this.send(client.ws, { type: 'error', snapshotMapId: smid, message: '仅主播可切换直播谱面' });
      return;
    }
    if (rawBytes > LIVE_MAX_SNAPSHOT_BYTES) {
      this.send(client.ws, { type: 'error', snapshotMapId: smid, message: '谱面快照超过 1.75 MB 限制' });
      return;
    }
    if (!snap || typeof snap.mapId !== 'string' || snap.mapId.length === 0 || !isValidSnapshotBeatmap(snap.beatmap)) {
      this.send(client.ws, { type: 'error', snapshotMapId: smid, message: '谱面快照格式不合法' });
      return;
    }
    const difficultySet = sanitizeLiveDifficultySet(snap.difficultySet);
    const setId = typeof snap.setId === 'string' && snap.setId.length > 0 ? snap.setId.slice(0, 80) : null;
    const assets = sanitizeAssetManifest(snap.assets);
    if (!assets) {
      this.send(client.ws, { type: 'error', snapshotMapId: smid, message: '内嵌音效数量超过房间上限' });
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
      this.send(client.ws, { type: 'error', snapshotMapId: smid, message: '谱面快照超过 1.75 MB 限制' });
      return;
    }
    this.meta = buildRoomMetaFromBeatmap(
      { ...this.meta, protocolVersion: LIVE_PROTOCOL_VERSION },
      normalized.beatmap.metadata,
    );
    this.map = normalized;
    this.mapBytesEstimate = bytes;
    this.mapHasDuplicateIds = new Set(normalized.beatmap.hitObjects.map((o) => o.id)).size !== normalized.beatmap.hitObjects.length;
    this.meta.expiresAt = Math.max(this.meta.expiresAt, Date.now() + LIVE_ROOM_TTL_MS);
    this.broadcast({ type: 'map-snapshot', snapshot: normalized }, client.clientId);
    this.send(client.ws, { type: 'map-snapshot-ack', mapId: normalized.mapId, rev: normalized.rev });
  }

  private handleAssetsUpdated(
    client: ClientState,
    mapId: string,
    rawAssets: LiveAssetManifest,
    fillMissingSamples?: boolean,
  ): void {
    const allowed = client.isHost || this.meta.allowAllEdit || this.isIdentityEditor(client);
    if (!allowed || !this.map || this.map.mapId !== mapId) return;
    const incoming = sanitizeAssetManifest(rawAssets);
    if (!incoming) {
      this.send(client.ws, { type: 'error', snapshotMapId: this.map.mapId, message: '内嵌音效数量超过房间上限' });
      return;
    }
    const nextMap: LiveMapSnapshot = { ...this.map, assets: structuredClone(this.map.assets) };
    if (client.isHost && incoming.mirrorHashes) {
      if (fillMissingSamples === true) {
        for (const key of Object.keys(nextMap.assets.embeddedSamples)) {
          delete incoming.mirrorHashes['sample:' + key];
        }
      }
      nextMap.assets.mirrorHashes = incoming.mirrorHashes;
    }
    if (incoming.mirrorSetId !== undefined) nextMap.assets.mirrorSetId = incoming.mirrorSetId;
    if (incoming.audio) nextMap.assets.audio = incoming.audio;
    if (incoming.background) nextMap.assets.background = incoming.background;
    for (const [k, v] of Object.entries(incoming.embeddedSamples)) {
      if (!isSafeLiveRecordKey(k)) continue;
      if (fillMissingSamples === true && Object.hasOwn(nextMap.assets.embeddedSamples, k)) continue;
      nextMap.assets.embeddedSamples[k] = v;
    }
    if (Object.keys(nextMap.assets.embeddedSamples).length > LIVE_MAX_EMBEDDED_SAMPLE_KEYS) {
      this.send(client.ws, { type: 'error', snapshotMapId: this.map.mapId, message: '内嵌音效数量超过房间上限' });
      return;
    }
    if (incoming.difficulties) {
      const target = (nextMap.assets.difficulties ??= {});
      for (const [k, v] of Object.entries(incoming.difficulties)) {
        if (!isSafeLiveRecordKey(k)) continue;
        if (Object.keys(target).length >= LIVE_MAX_DIFFICULTIES && !Object.hasOwn(target, k)) break;
        target[k] = v;
      }
    }
    if (incoming.backgroundFiles) {
      const target = (nextMap.assets.backgroundFiles ??= {});
      for (const [k, v] of Object.entries(incoming.backgroundFiles)) {
        if (!isSafeLiveRecordKey(k)) continue;
        if (Object.keys(target).length >= LIVE_MAX_BACKGROUND_FILES && !Object.hasOwn(target, k)) break;
        target[k] = v;
      }
    }
    const bytes = snapshotBytes(nextMap);
    if (bytes > LIVE_MAX_SNAPSHOT_BYTES) {
      this.send(client.ws, { type: 'error', snapshotMapId: this.map.mapId, message: '谱面快照超过 1.75 MB 限制' });
      return;
    }
    this.map = nextMap;
    this.mapBytesEstimate = bytes;
    this.broadcast({ type: 'assets-updated', mapId: nextMap.mapId, assets: nextMap.assets });
  }

  private handleOp(
    client: ClientState,
    mapId: string,
    rawOpId: string,
    op: LiveAtomicOp,
    rawBytes: number,
  ): void {
    const allowed = client.isHost || this.meta.allowAllEdit || this.isIdentityEditor(client);
    if (!allowed) {
      this.send(client.ws, { type: 'error', message: '当前没有编辑权限', opId: rawOpId });
      return;
    }
    const map = this.map;
    const reject = (message: string) =>
      this.send(client.ws, { type: 'error', message, opId: rawOpId, authoritativeMap: map ?? undefined });
    if (!map || map.mapId !== mapId) return reject('谱面已切换，操作已忽略');
    if (!isValidLiveOp(op)) {
      return reject(client.patchOps ? '无效的协同操作' : '当前客户端不支持此协同协议，请升级后重试');
    }
    if (!fitsLiveOpBytes(op, rawBytes)) return reject('单次操作体积过大');
    if (!fitsHitObjectLimit(map.beatmap.hitObjects, op)) return reject('房间谱面物件数已达上限');

    const needsFullTiming = liveTimingPatchSize(op) > 5000;
    const usesPipeLibrary = liveOpUsesPipeLibraryKey(op);
    const usesPatch = needsPatchOps(op);
    if (usesPatch && !client.patchOps) return reject('当前客户端未协商补丁协议，请更新后重新加入');
    if (!client.isHost && (needsFullTiming || usesPipeLibrary || usesPatch)) {
      const hosts = this.activeClients().filter((p) => p.isHost);
      const libraryPipe = hosts.length ? hosts.every((p) => p.libraryPipe) : this.meta.hostLibraryPipe;
      const fullTiming = hosts.length ? hosts.every((p) => p.fullTiming) : this.meta.hostFullTiming;
      const patchOps = hosts.length ? hosts.every((p) => p.patchOps) : this.meta.hostPatchOps;
      if (usesPatch && !patchOps) return reject('主播客户端版本较旧，请主播升级后再同步此操作');
      if (usesPipeLibrary && !libraryPipe) return reject('主播客户端版本较旧，暂不支持同步该音效库绑定');
      if (needsFullTiming && !fullTiming) return reject('主播客户端版本较旧，暂不能同步超过 5000 条控制点');
    }
    if (projectedEmbeddedSampleKeyCount(map, op) > LIVE_MAX_EMBEDDED_SAMPLE_KEYS) {
      return reject('内嵌音效数量超过房间上限');
    }

    let bytes = this.mapBytesEstimate + rawBytes * 8 + 64;
    const exact = bytes >= LIVE_MAX_SNAPSHOT_BYTES || this.mapHasDuplicateIds || expandsSliderNodes(op);
    const projected = exact ? structuredClone(map) : draftForOp(map, op);
    applyLiveOpToData(projected.beatmap, projected.assets, op);
    if (projected.beatmap.timingPoints.length > LIVE_MAX_TIMING_POINTS) {
      return reject('房间谱面控制点数已达上限');
    }
    const rev = map.rev + 1;
    projected.rev = rev;
    if (exact) {
      bytes = snapshotBytes(projected);
      if (bytes > LIVE_MAX_SNAPSHOT_BYTES) return reject('谱面快照超过 1.75 MB 限制');
    }
    if (opContainsMetadataChange(op)) {
      this.meta = buildRoomMetaFromBeatmap(this.meta, projected.beatmap.metadata);
    }
    this.map = projected;
    this.mapBytesEstimate = bytes;

    const echo: LiveServerToClientMessage = {
      type: 'op',
      rev,
      mapId: map.mapId,
      actorId: client.clientId,
      opId: typeof rawOpId === 'string' ? rawOpId.slice(0, 80) : '',
      op,
    };
    if (needsFullTiming || usesPipeLibrary || usesPatch) {
      const fallback: LiveServerToClientMessage = { type: 'map-snapshot', snapshot: projected };
      let echoRaw: string | undefined;
      let fallbackRaw: string | undefined;
      for (const peer of this.activeClients()) {
        const needsSnapshot =
          (usesPatch && !peer.patchOps) ||
          (usesPipeLibrary && !peer.libraryPipe) ||
          (needsFullTiming && !peer.fullTiming && peer.clientId !== client.clientId);
        const raw =
          !peer.isHost && needsSnapshot
            ? (fallbackRaw ??= JSON.stringify(fallback))
            : (echoRaw ??= JSON.stringify(echo));
        this.sendRaw(peer.ws, raw);
      }
    } else {
      this.broadcast(echo);
    }
  }

  private handleSetPermissions(
    client: ClientState,
    msg: Extract<LiveClientToServerMessage, { type: 'set-permissions' }>,
  ): void {
    if (!client.isHost) {
      this.send(client.ws, { type: 'error', message: '仅主播可修改房间权限' });
      return;
    }
    let settingsChanged = false;
    if (typeof msg.allowAllEdit === 'boolean' && msg.allowAllEdit !== this.meta.allowAllEdit) {
      this.meta.allowAllEdit = msg.allowAllEdit;
      settingsChanged = true;
    }
    if (typeof msg.allowViewerDraw === 'boolean' && msg.allowViewerDraw !== this.meta.allowViewerDraw) {
      this.meta.allowViewerDraw = msg.allowViewerDraw;
      settingsChanged = true;
    }
    if (typeof msg.allowViewerChat === 'boolean' && msg.allowViewerChat !== this.meta.allowViewerChat) {
      this.meta.allowViewerChat = msg.allowViewerChat;
      settingsChanged = true;
    }
    if (typeof msg.targetClientId === 'string' && typeof msg.canEdit === 'boolean') {
      const target = this.activeClients().find((c) => c.clientId === msg.targetClientId);
      if (msg.canEdit) {
        if (target) this.editors.add(target.identityKey);
      } else {
        const key = target ? target.identityKey : msg.targetClientId;
        this.editors.delete(key);
        this.editors.delete(msg.targetClientId);
      }
    }
    for (const entry of this.activeClients()) {
      if (entry.isHost) continue;
      const granted = this.meta.allowAllEdit || this.isIdentityEditor(entry);
      const nextCanEdit = granted && !entry.readOnly;
      if (nextCanEdit !== entry.canEdit) {
        entry.canEdit = nextCanEdit;
        this.broadcast({ type: 'participant-updated', participant: toParticipant(entry) });
        if (nextCanEdit) {
          this.send(entry.ws, { type: 'edit-token', editToken: this.issueEditTokenForClient(entry.clientId) });
        } else {
          this.revokeEditTokensForClient(entry.clientId);
          this.send(entry.ws, { type: 'edit-token', editToken: null });
        }
      }
    }
    if (settingsChanged) {
      this.broadcast({ type: 'room-settings', room: this.roomSettings() });
    }
  }

  private handleChat(client: ClientState, rawText: unknown, rawClientMsgId?: string): void {
    const clientMsgId =
      typeof rawClientMsgId === 'string' && rawClientMsgId.trim().length > 0
        ? rawClientMsgId.trim().slice(0, 128)
        : undefined;
    if (!client.isHost && !this.meta.allowViewerChat) {
      this.send(client.ws, {
        type: 'error',
        message: '主播已暂停观众发言',
        ...(clientMsgId ? { clientMsgId } : {}),
      });
      return;
    }
    const text = sanitizeLiveChatText(rawText);
    if (!text) {
      if (clientMsgId) this.send(client.ws, { type: 'error', message: '发言内容不能为空', clientMsgId });
      return;
    }
    const now = Date.now();
    const chatMessage: LiveChatMessage = {
      id: `msg_${now.toString(36)}_${randomToken(4)}`,
      ...(clientMsgId ? { clientMsgId } : {}),
      from: client.clientId,
      username: client.username,
      color: client.color,
      isHost: client.isHost,
      text,
      sentAt: now,
    };
    this.chatHistory.push(chatMessage);
    if (this.chatHistory.length > LIVE_MAX_CHAT_HISTORY) {
      this.chatHistory.splice(0, this.chatHistory.length - LIVE_MAX_CHAT_HISTORY);
    }
    this.broadcast({ type: 'chat', message: chatMessage });
  }

  private handleRename(client: ClientState, rawUsername: unknown): void {
    if (!client.isGuest) return;
    const nextName = sanitizeLiveUsername(rawUsername, client.username);
    if (nextName === client.username) return;
    client.username = nextName;
    this.broadcast({ type: 'participant-updated', participant: toParticipant(client) });
  }

  private handleEphemeral(client: ClientState, payload: unknown, rawBytes: number): void {
    const sanitized = sanitizeEphemeralPayload(payload, rawBytes, client);
    if (!sanitized) return;
    if (!client.isHost && sanitized.kind !== 'presence') {
      if (client.readOnly) return;
      if (sanitized.kind === 'brush' && !this.meta.allowViewerDraw) return;
      if (sanitized.kind === 'preview' && !this.meta.allowAllEdit && !this.isIdentityEditor(client)) return;
    }
    if (sanitized.kind === 'presence') {
      client.timeMs = sanitized.timeMs;
      client.isPlaying = sanitized.isPlaying;
      client.rate = sanitized.rate;
      client.followClientId = sanitized.followClientId;
      if (sanitized.difficultyId !== undefined) client.difficultyId = sanitized.difficultyId;
    }
    this.broadcastEphemeral({ type: 'ephemeral', payload: sanitized }, client.clientId);
  }

  private activeClients(): ClientState[] {
    const out: ClientState[] = [];
    for (const c of this.clients) {
      if (!c.replaced) out.push(c);
    }
    return out;
  }

  private roomSettings(): LiveRoomSettings {
    return {
      hostClientId: this.meta.hostClientId,
      hostUsername: this.meta.hostUsername,
      hostConnected: this.meta.hostDisconnectedAt === null && this.meta.hostClientId !== null,
      hostGraceUntil: this.meta.hostDisconnectedAt !== null ? this.meta.hostDisconnectedAt + LIVE_HOST_GRACE_MS : null,
      allowAllEdit: this.meta.allowAllEdit,
      allowViewerDraw: this.meta.allowViewerDraw,
      allowViewerChat: this.meta.allowViewerChat,
    };
  }

  private isIdentityEditor(client: ClientState): boolean {
    return this.editors.has(client.identityKey) || this.editors.has(client.clientId);
  }

  private issueEditTokenForClient(clientId: string): string {
    for (const [tok, cid] of this.tokens.entries()) {
      if (cid === clientId) return tok;
    }
    const token = randomToken(24);
    this.tokens.set(token, clientId);
    return token;
  }

  private revokeEditTokensForClient(clientId: string): void {
    for (const [tok, cid] of [...this.tokens.entries()]) {
      if (cid === clientId) this.tokens.delete(tok);
    }
  }

  private pruneTickets(): void {
    const now = Date.now();
    for (const [k, t] of this.tickets) {
      if (t.expiresAt <= now) this.tickets.delete(k);
    }
    const connected = new Set(this.activeClients().map((c) => c.clientId));
    const reserved = new Set<string>();
    for (const t of this.tickets.values()) {
      if (t.editToken) reserved.add(t.editToken);
    }
    for (const [tok, cid] of this.tokens) {
      if (!connected.has(cid) && !reserved.has(tok)) this.tokens.delete(tok);
    }
  }

  private checkRateLimit(
    map: Map<string, { windowStart: number; count: number }>,
    clientId: string,
    maxPerWindow: number,
  ): boolean {
    const now = Date.now();
    const entry = map.get(clientId);
    if (!entry || now - entry.windowStart >= RATE_WINDOW_MS) {
      map.set(clientId, { windowStart: now, count: 1 });
      return true;
    }
    if (entry.count >= maxPerWindow) return false;
    entry.count++;
    return true;
  }

  private clearClientRateState(clientId: string): void {
    this.lastChatByClient.delete(clientId);
    this.lastRenameByClient.delete(clientId);
    this.ephemeralRateByClient.delete(clientId);
    this.pingRateByClient.delete(clientId);
    this.opRateByClient.delete(clientId);
    const prefix = `${clientId}:`;
    for (const key of this.controlRateByClient.keys()) {
      if (key === clientId || key.startsWith(prefix)) this.controlRateByClient.delete(key);
    }
  }

  private send(ws: WebSocket, msg: LiveServerToClientMessage): void {
    this.sendRaw(ws, JSON.stringify(msg));
  }

  private sendRaw(ws: WebSocket, raw: string): void {
    try {
      if (ws.readyState !== ws.OPEN) return;
      if (ws.bufferedAmount > MAX_SOCKET_BUFFERED_BYTES) {
        ws.close(1008, 'slow-consumer');
        return;
      }
      ws.send(raw);
    } catch {}
  }

  private broadcastEphemeral(msg: LiveServerToClientMessage, excludeClientId?: string): void {
    const raw = JSON.stringify(msg);
    for (const c of this.activeClients()) {
      if (excludeClientId && c.clientId === excludeClientId) continue;
      if (c.ws.bufferedAmount > MAX_EPHEMERAL_BUFFERED_BYTES) continue;
      this.sendRaw(c.ws, raw);
    }
  }

  private broadcast(msg: LiveServerToClientMessage, excludeClientId?: string): void {
    const raw = JSON.stringify(msg);
    for (const c of this.activeClients()) {
      if (excludeClientId && c.clientId === excludeClientId) continue;
      this.sendRaw(c.ws, raw);
    }
  }
}

export { LIVE_MAX_ROOM_BLOBS };
