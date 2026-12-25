import type {
  MascotClarificationRequest,
  MascotEditPreview,
  MascotEditProposal,
  MascotEditRollbackToken,
} from '../../editor/beatmap/mascotEditTypes';
import type {
  MascotHistoryMessage,
  MascotMood,
  MascotPlayableSound,
  MascotViewName,
} from './mascotTypes';
import type { MascotLineResult } from './mascotLines';

export interface MascotBubbleJumpTarget {
  timeMs: number;
  objectId?: string;
  label: string;
}

export interface MascotLocalBeatmapCardLike {
  path: string;
  title: string;
  artist: string;
  creator: string;
  version: string;
  stars: number | null;
  bpm: number;
}

export interface MascotLocalSkinCardLike {
  folder: string;
  key: string;
  name: string;
  author: string;
  soundCount: number;
}

export interface MascotDesktopQuickActionLike {
  id: string;
  label: string;
  kind:
    | 'open-songs'
    | 'open-skins'
    | 'open-hitsound'
    | 'open-saved'
    | 'check-update'
    | 'open-settings'
    | 'open-beatmaps';
}

export interface MascotChatEntry {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  createdAt: number;
  mood?: MascotMood;
  sweat?: boolean;
  jumpTargets?: MascotBubbleJumpTarget[];
  sounds?: MascotPlayableSound[];
  localBeatmaps?: MascotLocalBeatmapCardLike[];
  localSkins?: MascotLocalSkinCardLike[];
  quickActions?: MascotDesktopQuickActionLike[];
  clarification?: MascotClarificationRequest;
  editProposal?: MascotEditProposal;
  editPreview?: MascotEditPreview | null;
  editStatus?: 'pending' | 'applying' | 'applied' | 'rolled_back';
  rollbackToken?: MascotEditRollbackToken;
  editApplySummary?: string;
  editSaved?: boolean;
  appliedProjectKey?: string;
}

export const MAX_MASCOT_HISTORY_ITEMS = 12;
export const MAX_MASCOT_TRANSCRIPT_ITEMS = 24;
const HISTORY_KEY_PREFIX = 'hsb.mascot.history.v2:';

export function mascotHistoryStorageKey(userId: number | null | undefined): string {
  return `${HISTORY_KEY_PREFIX}${typeof userId === 'number' && userId > 0 ? `u:${userId}` : 'guest'}`;
}

export function loadScopedMascotHistory(userId: number | null | undefined): MascotHistoryMessage[] {
  try {
    if (typeof window === 'undefined') return [];
    const raw = window.sessionStorage.getItem(mascotHistoryStorageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is MascotHistoryMessage =>
          Boolean(item) &&
          (item.role === 'user' || item.role === 'assistant') &&
          typeof item.content === 'string',
      )
      .slice(-MAX_MASCOT_HISTORY_ITEMS);
  } catch {
    return [];
  }
}

export function saveScopedMascotHistory(
  userId: number | null | undefined,
  history: MascotHistoryMessage[],
): void {
  try {
    if (typeof window === 'undefined') return;
    window.sessionStorage.setItem(
      mascotHistoryStorageKey(userId),
      JSON.stringify(history.slice(-MAX_MASCOT_HISTORY_ITEMS)),
    );
  } catch {
    /* ignore */
  }
}

export function clearScopedMascotHistory(userId: number | null | undefined): void {
  try {
    if (typeof window === 'undefined') return;
    window.sessionStorage.removeItem(mascotHistoryStorageKey(userId));
  } catch {
    /* ignore */
  }
}

export function appendTranscriptEntry(
  list: readonly MascotChatEntry[],
  entry: MascotChatEntry,
): MascotChatEntry[] {
  return [...list, entry].slice(-MAX_MASCOT_TRANSCRIPT_ITEMS);
}

export type PokeReactionTier = 'normal' | 'shy' | 'annoyed' | 'dodge';

const POKE_SHY_LINES: readonly MascotLineResult[] = [
  { text: '……你今天怎么老戳我。', mood: 'shy' },
  { text: '别、别连续戳了……', mood: 'shy' },
];

const POKE_ANNOYED_LINES: readonly MascotLineResult[] = [
  { text: '再戳我就要躲了哦。', mood: 'speechless', sweat: true },
  { text: '……闲得慌就去打两把图。', mood: 'speechless', sweat: true },
];

const POKE_DODGE_LINES: readonly MascotLineResult[] = [
  { text: '喂！真躲给你看了。', mood: 'speechless', sweat: true },
  { text: '够了够了，手下留情。', mood: 'shy' },
];

export function nextPokeReaction(
  timestamps: readonly number[],
  nowMs: number = Date.now(),
  rand: () => number = Math.random,
): { timestamps: number[]; count: number; tier: PokeReactionTier; line?: MascotLineResult } {
  const windowMs = 4500;
  const recent = timestamps.filter((t) => nowMs - t <= windowMs);
  recent.push(nowMs);
  const count = recent.length;
  const pick = (pool: readonly MascotLineResult[]) =>
    pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))];

  if (count >= 9) {
    return { timestamps: recent, count, tier: 'dodge', line: pick(POKE_DODGE_LINES) };
  }
  if (count >= 6) {
    return { timestamps: recent, count, tier: 'annoyed', line: pick(POKE_ANNOYED_LINES) };
  }
  if (count >= 3) {
    return { timestamps: recent, count, tier: 'shy', line: pick(POKE_SHY_LINES) };
  }
  return { timestamps: recent, count, tier: 'normal' };
}

const DRAG_DROP_LINES: readonly MascotLineResult[] = [
  { text: '……放轻点。', mood: 'shy' },
  { text: '挪来挪去不累吗……', mood: 'speechless', sweat: true },
  { text: '这位置还凑合。', mood: 'normal' },
  { text: '行吧 就待这了。', mood: 'normal' },
];

export function pickDragDropLine(rand: () => number = Math.random): MascotLineResult | null {
  if (rand() >= 0.35) return null;
  const idx = Math.min(DRAG_DROP_LINES.length - 1, Math.floor(rand() * DRAG_DROP_LINES.length));
  return DRAG_DROP_LINES[idx];
}

const MAX_CLARIFY_REPLY_CHARS = 480;

export function formatClarificationReply(
  clarification: MascotClarificationRequest,
  selectedIds: readonly string[],
): string {
  const chosen = clarification.options.filter((opt) => selectedIds.includes(opt.id));
  if (chosen.length === 0) return '';

  const qShort = clarification.question.trim().slice(0, 48);
  const prefix = qShort ? `针对「${qShort}」：` : '';

  const withDetails = chosen
    .map((o) => (o.detail ? `${o.label}（${o.detail}）` : o.label))
    .join('；');
  if (prefix.length + withDetails.length <= MAX_CLARIFY_REPLY_CHARS) {
    return `${prefix}${withDetails}`;
  }

  const labelsOnly = chosen.map((o) => o.label).join('；');
  const combined = `${prefix}${labelsOnly}`;
  if (combined.length <= MAX_CLARIFY_REPLY_CHARS) {
    return combined;
  }
  return combined.slice(0, MAX_CLARIFY_REPLY_CHARS - 1) + '…';
}

export interface MascotQuickChip {
  id: string;
  label: string;
  kind: 'send' | 'snap-check' | 'desktop-action' | 'open-help' | 'open-mapset-tools';
  prompt?: string;
  desktopAction?: MascotDesktopQuickActionLike['kind'];
}

export function getMascotQuickChips(
  view: MascotViewName,
  platform: 'web' | 'desktop',
  opts?: { hasSongsFolder?: boolean },
): MascotQuickChip[] {
  const chips: MascotQuickChip[] = [];

  if (view === 'editor') {
    chips.push(
      { id: 'chip-mapset-tools', label: '图集工具与自检', kind: 'open-mapset-tools' },
      { id: 'chip-snap', label: '检查 Snap 问题', kind: 'snap-check' },
      { id: 'chip-rc', label: '帮我过一遍 RC 审图', kind: 'send', prompt: '帮我按 RC 和 MV 规则检查一下当前图集' },
      { id: 'chip-hs-rec', label: '推荐适配音效', kind: 'send', prompt: '给我推荐几条适合当前谱面的打击音效' },
    );
  } else if (view === 'beatmaps') {
    chips.push(
      { id: 'chip-bm-open', label: '本地谱面库', kind: 'desktop-action', desktopAction: 'open-beatmaps' },
      { id: 'chip-bm-help', label: '本地谱面库怎么用', kind: 'open-help' },
    );
  } else if (view === 'workshop') {
    chips.push(
      { id: 'chip-ws-tips', label: '混音调音小技巧', kind: 'send', prompt: '在音效工坊混音时有哪些避免破音的技巧' },
      { id: 'chip-ws-drum', label: '找点鼓组采样', kind: 'send', prompt: '找几条干净的军鼓和底鼓采样' },
    );
  } else if (view === 'modqueue') {
    chips.push(
      { id: 'chip-mq-rc', label: '查 RC 过审门槛', kind: 'send', prompt: 'osu!standard 的最低难度和 Drain Time 门槛是什么' },
      { id: 'chip-mq-help', label: 'Mod Queue 怎么用', kind: 'open-help' },
    );
  } else {
    chips.push(
      { id: 'chip-lib-piano', label: '搜钢琴音效', kind: 'send', prompt: '帮我找几条立式钢琴音效' },
      { id: 'chip-lib-taiko', label: '搜太鼓音效', kind: 'send', prompt: '找几条太鼓音效' },
      { id: 'chip-lib-rc', label: '查 RC 规则', kind: 'send', prompt: '查一下 osu!standard 背景图和音频的 RC 规定' },
    );
  }

  if (platform === 'desktop') {
    chips.push({
      id: 'chip-desk-songs',
      label: opts?.hasSongsFolder ? '打开 Songs' : '设置 Songs',
      kind: 'desktop-action',
      desktopAction: 'open-songs',
    });
    chips.push({
      id: 'chip-desk-hs',
      label: 'Hitsound 目录',
      kind: 'desktop-action',
      desktopAction: 'open-hitsound',
    });
    chips.push({
      id: 'chip-desk-upd',
      label: '检查更新',
      kind: 'desktop-action',
      desktopAction: 'check-update',
    });
  }

  return chips;
}

export function computeDragSwayDeg(dxPx: number, dtMs: number, prevDeg: number): number {
  const safeDt = Math.max(8, Number.isFinite(dtMs) ? dtMs : 16);
  const safeDx = Number.isFinite(dxPx) ? dxPx : 0;
  const safePrev = Number.isFinite(prevDeg) ? prevDeg : 0;
  const vx = safeDx / safeDt; // px/ms
  const targetDeg = Math.max(-12, Math.min(12, vx * 7.5));
  const blended = safePrev * 0.45 + targetDeg * 0.55;
  return Math.round(Math.max(-12, Math.min(12, blended)) * 100) / 100;
}

const DIRECT_CONFIRM_RE =
  /^(?:确认|确认应用|应用|执行|应用修改|确认修改|确定|好|好的|行|可以|嗯|ok|yes|confirm|apply)$/i;

export function isDirectConfirmEditCommand(text: string): boolean {
  const trimmed = text.trim().replace(/[。！!~～.,，]+$/u, '').trim();
  if (!trimmed) return false;
  return DIRECT_CONFIRM_RE.test(trimmed);
}

/** 仅当位于编辑器视图且对话末尾紧邻带可应用 pending 提案的助手消息时，才允许自然语言直接确认。 */
export function findDirectConfirmableProposalEntry(
  transcript: readonly MascotChatEntry[],
  view: MascotViewName,
): MascotChatEntry | null {
  if (view !== 'editor' || transcript.length === 0) return null;
  const latest = transcript[transcript.length - 1];
  if (
    latest.role === 'assistant' &&
    latest.editProposal &&
    latest.editStatus === 'pending' &&
    latest.editPreview?.canApply
  ) {
    return latest;
  }
  return null;
}
