export interface MascotPoint {
  x: number;
  y: number;
}

export interface MascotSize {
  width: number;
  height: number;
}

export const MASCOT_SPRITE_SIZE: MascotSize = { width: 198, height: 202 };
export const MASCOT_INPUT_BAR_SIZE: MascotSize = { width: 288, height: 42 };
export const MASCOT_SETTINGS_PANEL_SIZE: MascotSize = { width: 276, height: 296 };
const POSITION_STORAGE_KEY = 'hsb.mascot.pos.v1';

function clamp(n: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function defaultMascotPosition(viewport: MascotSize, size: MascotSize = MASCOT_SPRITE_SIZE): MascotPoint {
  return clampMascotPosition(
    {
      x: viewport.width - size.width - 16,
      y: viewport.height - size.height - 10,
    },
    viewport,
    size,
  );
}

export function clampMascotPosition(
  pos: MascotPoint,
  viewport: MascotSize,
  size: MascotSize = MASCOT_SPRITE_SIZE,
  margin = 8,
): MascotPoint {
  return {
    x: clamp(pos.x, margin, viewport.width - size.width - margin),
    y: clamp(pos.y, margin, viewport.height - size.height - margin),
  };
}

export function computeBubblePlacement(
  pos: MascotPoint,
  size: MascotSize,
  viewport: MascotSize,
  bubbleWidth = 280,
): { left: number; top?: number; bottom?: number; place: 'top' | 'bottom'; width: number; maxHeight: number } {
  const width = Math.min(bubbleWidth, Math.max(220, viewport.width - 24));
  const centerX = pos.x + size.width / 2;
  const left = clamp(centerX - width / 2, 12, viewport.width - width - 12);
  const spaceAbove = Math.max(80, Math.round(pos.y - 20));
  const spaceBelow = Math.max(80, Math.round(viewport.height - (pos.y + size.height) - 20));
  const useBottom = pos.y < 112 || (spaceAbove < 180 && spaceBelow > spaceAbove);
  if (useBottom) {
    return {
      place: 'bottom',
      left,
      top: Math.round(pos.y + size.height + 8),
      width,
      maxHeight: Math.min(440, spaceBelow),
    };
  }
  return {
    place: 'top',
    left,
    bottom: Math.round(viewport.height - pos.y + 8),
    width,
    maxHeight: Math.min(440, spaceAbove),
  };
}

export const MASCOT_DRAWER_SIZE: MascotSize = { width: 348, height: 470 };

export function computeDrawerPlacement(
  pos: MascotPoint,
  size: MascotSize,
  viewport: MascotSize,
  drawerSize: MascotSize = MASCOT_DRAWER_SIZE,
): { left: number; top: number; width: number; height: number; side: 'left' | 'right' } {
  const width = Math.min(drawerSize.width, Math.max(260, viewport.width - 24));
  const height = Math.min(drawerSize.height, Math.max(300, viewport.height - 24));
  const leftCandidate = pos.x - width - 12;
  const side: 'left' | 'right' = leftCandidate >= 12 ? 'left' : 'right';
  const rawLeft = side === 'left' ? leftCandidate : pos.x + size.width + 12;
  const left = clamp(rawLeft, 12, viewport.width - width - 12);
  const top = clamp(pos.y + size.height - height, 12, viewport.height - height - 12);
  return { left, top, width, height, side };
}

export function computeInputBarPlacement(
  pos: MascotPoint,
  size: MascotSize,
  viewport: MascotSize,
  barSize: MascotSize = MASCOT_INPUT_BAR_SIZE,
): { left: number; top: number; side: 'left' | 'right' } {
  const leftCandidate = pos.x - barSize.width - 10;
  const side: 'left' | 'right' = leftCandidate >= 12 ? 'left' : 'right';
  const rawLeft = side === 'left' ? leftCandidate : pos.x + size.width + 10;
  const left = clamp(rawLeft, 12, viewport.width - barSize.width - 12);
  const top = clamp(
    pos.y + size.height - barSize.height - 14,
    12,
    viewport.height - barSize.height - 12,
  );
  return { left, top, side };
}

export function computeSettingsPanelPlacement(
  pos: MascotPoint,
  size: MascotSize,
  viewport: MascotSize,
  panelSize: MascotSize = MASCOT_SETTINGS_PANEL_SIZE,
): { left: number; top: number } {
  const leftCandidate = pos.x - panelSize.width - 12;
  const rawLeft = leftCandidate >= 12 ? leftCandidate : pos.x + size.width + 12;
  const left = clamp(rawLeft, 12, viewport.width - panelSize.width - 12);
  const top = clamp(
    pos.y + size.height - panelSize.height,
    12,
    viewport.height - panelSize.height - 12,
  );
  return { left, top };
}

export function clampMenuPosition(
  cursor: MascotPoint,
  menuSize: MascotSize,
  viewport: MascotSize,
  margin = 10,
): MascotPoint {
  return {
    x: clamp(cursor.x, margin, viewport.width - menuSize.width - margin),
    y: clamp(cursor.y, margin, viewport.height - menuSize.height - margin),
  };
}

export function loadSavedMascotPosition(
  viewport: MascotSize,
  size: MascotSize = MASCOT_SPRITE_SIZE,
): MascotPoint | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(POSITION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<MascotPoint>;
    if (typeof parsed?.x !== 'number' || typeof parsed?.y !== 'number' || !Number.isFinite(parsed.x) || !Number.isFinite(parsed.y)) {
      return null;
    }
    return clampMascotPosition({ x: parsed.x, y: parsed.y }, viewport, size);
  } catch {
    return null;
  }
}

export function saveMascotPosition(pos: MascotPoint): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(POSITION_STORAGE_KEY, JSON.stringify({ x: Math.round(pos.x), y: Math.round(pos.y) }));
  } catch {
    /* ignore */
  }
}

export function clearSavedMascotPosition(): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.removeItem(POSITION_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}
