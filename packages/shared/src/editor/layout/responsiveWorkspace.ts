import { PANEL_IDS, type EditorLayout, type PanelId, type Rect, type Size } from './panelLayout';

const intersects = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Find a contiguous canvas region, rather than allowing floating cards to hide objects. */
export function unobstructedRegion(bounds: Rect, cards: Rect[]): Rect {
  const obstacles = cards.filter((r) => intersects(bounds, r)).map((r) => ({
    x: Math.max(bounds.x, r.x - 4), y: Math.max(bounds.y, r.y - 4),
    w: Math.min(bounds.x + bounds.w, r.x + r.w + 4) - Math.max(bounds.x, r.x - 4),
    h: Math.min(bounds.y + bounds.h, r.y + r.h + 4) - Math.max(bounds.y, r.y - 4),
  }));
  const xs = [...new Set([bounds.x, bounds.x + bounds.w, ...obstacles.flatMap((r) => [r.x, r.x + r.w])])].sort((a, b) => a - b);
  const ys = [...new Set([bounds.y, bounds.y + bounds.h, ...obstacles.flatMap((r) => [r.y, r.y + r.h])])].sort((a, b) => a - b);
  let best: Rect = { ...bounds, w: 0, h: 0 };
  let score = -1;
  for (let l = 0; l < xs.length - 1; l++) for (let r = l + 1; r < xs.length; r++) {
    for (let t = 0; t < ys.length - 1; t++) for (let b = t + 1; b < ys.length; b++) {
      const candidate = { x: xs[l], y: ys[t], w: xs[r] - xs[l], h: ys[b] - ys[t] };
      if (obstacles.some((o) => intersects(candidate, o))) continue;
      // The vertical tool rail occupies 76px; score the actual 4:3 object field.
      const fit = Math.min(Math.max(0, candidate.w - 76) / 512, candidate.h / 384);
      const next = fit * 1e6 + candidate.w * candidate.h / 1e6;
      if (next > score) { best = candidate; score = next; }
    }
  }
  return best;
}

export interface WorkspacePresentation {
  mode: 'desktop' | 'split' | 'stack';
  open: PanelId[];
  /** Relative to the desktop centre column. */
  safe: Rect;
  panelWidth: number;
  stageHeight: number;
}

/** Presentation only: rotating a device must never overwrite the user's saved dock/floating layout. */
export function workspacePresentation(layout: EditorLayout, box: Size, sides: Record<'left' | 'right', number>, floats: Rect[], adaptDevice = false): WorkspacePresentation {
  const open = PANEL_IDS.filter((id) => layout.docks.left.includes(id) || layout.docks.right.includes(id) || layout.floating.includes(id));
  const left = layout.docks.left.length ? sides.left + 6 : 0;
  const right = layout.docks.right.length ? sides.right + 6 : 0;
  const center = { x: left, y: 0, w: Math.max(0, box.width - left - right), h: box.height };
  const available = adaptDevice ? unobstructedRegion(center, floats) : center;
  const desktop = !adaptDevice || (box.width >= 1100 && box.height >= 340 && available.w >= 436 && available.h >= 240);
  return {
    mode: desktop ? 'desktop' : box.width >= 640 || (box.width >= 540 && box.width > box.height * 1.5) ? 'split' : 'stack',
    open,
    safe: { ...available, x: available.x - left },
    panelWidth: Math.min(300, Math.max(220, Math.round(box.width * .31))),
    stageHeight: Math.min(Math.max(150, Math.round(box.height * .55)), Math.max(0, box.height - 96)),
  };
}

/** Leave space for the field on short screens, even when a saved timeline is 300px tall. */
export function responsiveTimelineHeight(requested: number, viewportHeight: number, adaptDevice = false): number {
  return adaptDevice ? Math.min(requested, viewportHeight <= 500 ? 68 : viewportHeight <= 740 ? 92 : requested) : requested;
}
