/** osu! 标准游玩区尺寸（osu!px）。 */
export const PLAYFIELD_WIDTH = 512;
export const PLAYFIELD_HEIGHT = 384;

export const DEFAULT_VOLUME_HUD_WIDTH = 278;
export const VOLUME_HUD_EDGE_MARGIN = 16;
export const VOLUME_HUD_BOTTOM_MARGIN = 20;

export interface PlayfieldRectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 512×384 等比居中（留 8% 边距给 approach circle / 堆叠偏移）。 */
export function playfieldTransform(w: number, h: number): { scale: number; ox: number; oy: number } {
  const scale = Math.min(w / PLAYFIELD_WIDTH, h / PLAYFIELD_HEIGHT) * 0.92;
  return { scale, ox: (w - PLAYFIELD_WIDTH * scale) / 2, oy: (h - PLAYFIELD_HEIGHT * scale) / 2 };
}

/** 计算中央编辑区容器内 512×384 边框在视口中的矩形。 */
export function playfieldInnerRect(wrapRect: PlayfieldRectLike): {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  ox: number;
  oy: number;
  scale: number;
} {
  const { scale, ox, oy } = playfieldTransform(wrapRect.width, wrapRect.height);
  const width = PLAYFIELD_WIDTH * scale;
  const height = PLAYFIELD_HEIGHT * scale;
  const left = wrapRect.left + ox;
  const top = wrapRect.top + oy;
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    ox,
    oy,
    scale,
  };
}

/** 判断视口坐标是否严格落在 512×384 游玩边框内部（不含四周背景留白）。 */
export function isClientPointInPlayfieldInnerRect(
  wrap: Pick<Element, 'getBoundingClientRect'> | null | undefined,
  clientX: number,
  clientY: number,
): boolean {
  if (!wrap || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return false;
  const rect = wrap.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0)) return false;
  const inner = playfieldInnerRect(rect);
  return (
    clientX >= inner.left &&
    clientX <= inner.right &&
    clientY >= inner.top &&
    clientY <= inner.bottom
  );
}

/**
 * 计算编辑器下全局音量胶囊位置（基于其水平中心与底部边距）：
 * - 宽裕时：水平居中于「左侧工具条右缘 ↔ 512×384 边框左缘」留白区内；
 * - 留白偏窄时：左缘保持 ≥16px 边距（允许右端轻微探入 512×384 边框，不压盖左侧工具条）；
 * - 垂直：位于 512×384 底边之上 20px，同时保证短窗口不越过顶边。
 */
export function computeEditorVolumeHudPosition(
  wrapRect: PlayfieldRectLike,
  viewport: { width: number; height: number },
  hudWidth = DEFAULT_VOLUME_HUD_WIDTH,
): { left: number; bottom: number } | null {
  if (!(wrapRect.width > 0 && wrapRect.height > 0)) return null;
  if (!(viewport.width > 0 && viewport.height > 0)) return null;
  const inner = playfieldInnerRect(wrapRect);
  const width = Number.isFinite(hudWidth) && hudWidth > 0 ? hudWidth : DEFAULT_VOLUME_HUD_WIDTH;
  const halfW = width / 2;
  const gutterCenterX = wrapRect.left + inner.ox / 2;
  const minCenterX = wrapRect.left + VOLUME_HUD_EDGE_MARGIN + halfW;
  const maxCenterX = Math.max(minCenterX, viewport.width - VOLUME_HUD_EDGE_MARGIN - halfW);
  const left = Math.round(Math.min(maxCenterX, Math.max(minCenterX, gutterCenterX)));
  const rawBottom = Math.round(viewport.height - inner.bottom + VOLUME_HUD_BOTTOM_MARGIN);
  const maxBottom = Math.max(VOLUME_HUD_EDGE_MARGIN, Math.round(viewport.height - inner.top - 100));
  const bottom = Math.min(maxBottom, Math.max(VOLUME_HUD_EDGE_MARGIN, rawBottom));
  return { left, bottom };
}
