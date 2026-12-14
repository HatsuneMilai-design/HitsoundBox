// Square position grid: ppy RectangularPositionSnapGrid / OsuGridToolboxGroup.
// Centre origin (256,192), nearest intersection, CSS-pixel line width.
export const GRID_SPACINGS = [4, 8, 16, 32] as const;
export type GridSpacing = typeof GRID_SPACINGS[number];
export interface PositionGridPrefs { enabled: boolean; spacing: GridSpacing }
export const POSITION_GRID_KEY = 'osl-editor-position-grid';
export const DEFAULT_POSITION_GRID: PositionGridPrefs = { enabled: false, spacing: 16 };

export function loadPositionGrid(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): PositionGridPrefs {
  try {
    const raw = JSON.parse(storage?.getItem(POSITION_GRID_KEY) ?? 'null');
    return {
      enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : false,
      spacing: GRID_SPACINGS.includes(raw?.spacing) ? raw.spacing : 16,
    };
  } catch { return { ...DEFAULT_POSITION_GRID }; }
}

export function savePositionGrid(prefs: PositionGridPrefs, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try { storage?.setItem(POSITION_GRID_KEY, JSON.stringify(prefs)); } catch { /* session still works */ }
}

// MathF.Round uses midpoint-to-even, unlike JavaScript's Math.round.
function roundEven(value: number): number {
  const lower = Math.floor(value);
  return value - lower === 0.5 ? (lower % 2 === 0 ? lower : lower + 1) : Math.round(value);
}

export function snapToPositionGrid(p: { x: number; y: number }, prefs: PositionGridPrefs): { x: number; y: number } {
  if (!prefs.enabled) return p;
  return {
    x: Math.max(0, Math.min(512, 256 + roundEven((p.x - 256) / prefs.spacing) * prefs.spacing)),
    y: Math.max(0, Math.min(384, 192 + roundEven((p.y - 192) / prefs.spacing) * prefs.spacing)),
  };
}

export function drawPositionGrid(ctx: CanvasRenderingContext2D, scale: number, prefs: PositionGridPrefs): void {
  if (!prefs.enabled) return;
  ctx.save();
  ctx.lineWidth = 1 / scale;
  ctx.strokeStyle = 'rgba(255,255,255,0.1)';
  ctx.beginPath();
  for (let x: number = prefs.spacing; x < 512; x += prefs.spacing) {
    if (x === 256) continue;
    ctx.moveTo(x, 0); ctx.lineTo(x, 384);
  }
  for (let y: number = prefs.spacing; y < 384; y += prefs.spacing) {
    if (y === 192) continue;
    ctx.moveTo(0, y); ctx.lineTo(512, y);
  }
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.2)';
  ctx.beginPath();
  ctx.moveTo(256, 0); ctx.lineTo(256, 384);
  ctx.moveTo(0, 192); ctx.lineTo(512, 192);
  ctx.stroke();
  ctx.restore();
}
