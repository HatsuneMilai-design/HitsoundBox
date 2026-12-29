import type { MascotDesktopQuickActionKind, MascotViewName } from './mascotTypes';
import type { MascotLineResult } from './mascotLines';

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

export interface MascotQuickAction {
  id: string;
  label: string;
  kind: 'navigate' | 'open-mapset-tools' | 'open-help' | 'desktop-action';
  href?: string;
  desktopAction?: MascotDesktopQuickActionKind;
}

export function getMascotQuickActions(
  view: MascotViewName,
  platform: 'web' | 'desktop',
  opts?: { hasSongsFolder?: boolean },
): MascotQuickAction[] {
  const actions: MascotQuickAction[] = [];

  if (view === 'editor') {
    actions.push(
      { id: 'act-mapset-tools', label: '图集工具与自检', kind: 'open-mapset-tools' },
      { id: 'act-help', label: '本页帮助', kind: 'open-help' },
    );
  } else {
    if (view !== 'library') {
      actions.push({ id: 'act-library', label: '音效搜索', kind: 'navigate', href: '/' });
    }
    actions.push(
      { id: 'act-editor', label: '打开编辑器', kind: 'navigate', href: '/editor' },
      { id: 'act-help', label: '本页帮助', kind: 'open-help' },
    );
  }

  if (platform === 'desktop') {
    if (view !== 'settings') {
      actions.push({ id: 'act-desktop-settings', label: '客户端设置', kind: 'desktop-action', desktopAction: 'open-settings' });
    }
    actions.push(
      {
        id: 'act-desk-songs',
        label: opts?.hasSongsFolder ? '打开 Songs 目录' : '设置 Songs 目录',
        kind: 'desktop-action',
        desktopAction: 'open-songs',
      },
      { id: 'act-desk-hs', label: 'Hitsound 目录', kind: 'desktop-action', desktopAction: 'open-hitsound' },
      { id: 'act-desk-upd', label: '检查更新', kind: 'desktop-action', desktopAction: 'check-update' },
    );
  }

  return actions;
}

export function computeDragSwayDeg(dxPx: number, dtMs: number, prevDeg: number): number {
  const safeDt = Math.max(8, Number.isFinite(dtMs) ? dtMs : 16);
  const safeDx = Number.isFinite(dxPx) ? dxPx : 0;
  const safePrev = Number.isFinite(prevDeg) ? prevDeg : 0;
  const vx = safeDx / safeDt;
  const targetDeg = Math.max(-12, Math.min(12, vx * 7.5));
  const blended = safePrev * 0.45 + targetDeg * 0.55;
  return Math.round(Math.max(-12, Math.min(12, blended)) * 100) / 100;
}

const ALLOWED_INTERNAL_PATHS = new Set([
  '/',
  '/editor',
  '/workshop',
  '/mod-queue',
  '/changelog',
  '/beatmaps',
  '/settings',
  '/download',
  '/me',
]);

export function parseSafeMascotInternalUrl(href: string): URL | null {
  if (typeof window === 'undefined' || !href.startsWith('/') || href.startsWith('//')) return null;
  const url = new URL(href, window.location.origin);
  if (url.origin !== window.location.origin) return null;
  if (!ALLOWED_INTERNAL_PATHS.has(url.pathname) && !/^\/user\/\d+$/.test(url.pathname)) {
    return null;
  }
  return url;
}
