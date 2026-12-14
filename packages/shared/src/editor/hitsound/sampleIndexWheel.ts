export const MAX_WHEEL_SECTORS = 8;
export const WHEEL_DEADZONE_RADIUS = 38;
export const WHEEL_OUTER_RADIUS = 148;

export interface SampleGroupSummary {
  index: number;
  files: readonly unknown[];
  usage: { timingPoints: number; objects: number };
}

export interface SampleIndexWheelSlot {
  index: number;
  label: string;
  customName: string | null;
  pinned: boolean;
  fileCount: number;
  hasUsage: boolean;
  isDefault: boolean;
}

const VALID_INDEX_KEY_RE = /^(?:0|[1-9]\d*)$/;

/** 过滤并规整序号组自定义名称表：仅保留非负整数键与非空字符串，空表返回 undefined。 */
export function sanitizeSampleGroupNames(raw: unknown): Record<string, string> | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (!VALID_INDEX_KEY_RE.test(k) || typeof v !== 'string') continue;
    const trimmed = v.trim();
    if (!trimmed) continue;
    out[k] = trimmed.slice(0, 32);
    count++;
  }
  return count > 0 ? out : undefined;
}

/** 过滤并规整固定常用序号列表：保留去重后的非负整数，保持原顺序，空列表返回 undefined。 */
export function sanitizePinnedSampleIndices(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<number>();
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item < 0) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out.length > 0 ? out : undefined;
}

export function defaultSampleIndexTitle(index: number): string {
  return index === 0 ? '默认' : `序号 ${index}`;
}

export function formatSampleIndexLabel(
  index: number,
  names?: Readonly<Record<string, string>>,
): string {
  const custom = names?.[String(index)]?.trim();
  if (custom) return `#${index} ${custom}`;
  return index === 0 ? '#0 默认' : `#${index}`;
}

/**
 * 组装 Tab 圆盘的扇区列表（上限 MAX_WHEEL_SECTORS = 8）：
 * 优先级：序号 0（默认） → 用户固定常用序号（按固定顺序） → 当前谱面已有序号组（升序）。
 */
export function buildSampleIndexWheelSlots(
  groups: readonly SampleGroupSummary[],
  names?: Readonly<Record<string, string>>,
  pinned?: readonly number[],
): SampleIndexWheelSlot[] {
  const groupByIndex = new Map<number, SampleGroupSummary>();
  for (const g of groups) groupByIndex.set(g.index, g);

  const pinnedSet = new Set<number>();
  const orderedIndices: number[] = [0];
  const seen = new Set<number>([0]);

  for (const idx of pinned ?? []) {
    if (!Number.isInteger(idx) || idx < 0) continue;
    pinnedSet.add(idx);
    if (!seen.has(idx)) {
      seen.add(idx);
      orderedIndices.push(idx);
    }
  }

  for (const g of [...groups].sort((a, b) => a.index - b.index)) {
    if (!Number.isInteger(g.index) || g.index < 0 || seen.has(g.index)) continue;
    seen.add(g.index);
    orderedIndices.push(g.index);
  }

  return orderedIndices.slice(0, MAX_WHEEL_SECTORS).map((index) => {
    const g = groupByIndex.get(index);
    const customName = names?.[String(index)]?.trim() || null;
    const hasUsage = Boolean(g && (g.usage.timingPoints > 0 || g.usage.objects > 0));
    return {
      index,
      label: customName ?? defaultSampleIndexTitle(index),
      customName,
      pinned: index === 0 ? true : pinnedSet.has(index),
      fileCount: g?.files.length ?? 0,
      hasUsage,
      isDefault: index === 0,
    };
  });
}

/**
 * 圆盘命中判定：光标在中心死区内（或无扇区）返回 null（不选）；
 * 否则从正上方（-π/2）起顺时针等分 sectorCount 个扇区，返回命中下标。
 */
export function hitTestWheelSector(
  dx: number,
  dy: number,
  sectorCount: number,
  deadzoneRadius = WHEEL_DEADZONE_RADIUS,
): number | null {
  if (sectorCount <= 0) return null;
  if (Math.hypot(dx, dy) < deadzoneRadius) return null;
  const rawAngle = Math.atan2(dy, dx);
  const fromTop = (rawAngle + Math.PI / 2 + Math.PI * 2) % (Math.PI * 2);
  const step = (Math.PI * 2) / sectorCount;
  // Center sector 0 around top (-π/2) when sectorCount >= 2 for natural radial alignment.
  const shifted = (fromTop + step / 2) % (Math.PI * 2);
  return Math.min(sectorCount - 1, Math.floor(shifted / step));
}

/** 返回第 i 个扇区的弧度区间（与 hitTestWheelSector 严格对齐，0 rad = +X 轴）。 */
export function sectorAngles(
  i: number,
  count: number,
): { startAngle: number; endAngle: number; midAngle: number } {
  const safeCount = Math.max(1, count);
  const step = (Math.PI * 2) / safeCount;
  const midAngle = -Math.PI / 2 + i * step;
  return {
    startAngle: midAngle - step / 2,
    endAngle: midAngle + step / 2,
    midAngle,
  };
}

/** 夹紧圆盘中心坐标，避免在屏幕边缘呼出时被裁切。 */
export function clampWheelCenter(
  x: number,
  y: number,
  viewportW: number,
  viewportH: number,
  radius = WHEEL_OUTER_RADIUS,
  margin = 16,
): { x: number; y: number } {
  const pad = radius + margin;
  const safeW = Math.max(pad * 2, viewportW);
  const safeH = Math.max(pad * 2, viewportH);
  return {
    x: Math.min(safeW - pad, Math.max(pad, x)),
    y: Math.min(safeH - pad, Math.max(pad, y)),
  };
}
