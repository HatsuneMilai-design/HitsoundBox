export interface PopupAnchor {
  left: number;
  top: number;
  bottom: number;
  width: number;
}

export interface PopupViewport {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Fixed elements use the layout viewport; the keyboard can shorten the visual viewport. */
  layoutHeight: number;
}

/** Optional padding-box rect when an ancestor creates a containing block for `position: fixed`. */
export interface PopupContainingBlock {
  left: number;
  top: number;
  bottom: number;
}

/** Keep editor menus inside the visible screen, including landscape and the on-screen keyboard. */
export function fitEditorPopup(
  anchor: PopupAnchor,
  viewport: PopupViewport,
  preferredWidth: number,
  containingBlock?: PopupContainingBlock,
) {
  const margin = 8;
  const gap = 4;
  const minX = viewport.left + margin;
  const minY = viewport.top + margin;
  const maxY = viewport.top + viewport.height - margin;
  const width = Math.max(1, Math.min(preferredWidth, viewport.width - margin * 2));
  const viewportLeft = Math.max(minX, Math.min(anchor.left, viewport.left + viewport.width - margin - width));
  const belowTop = Math.max(minY, Math.min(anchor.bottom + gap, maxY));
  const aboveBottom = Math.max(minY, Math.min(anchor.top - gap, maxY));
  const below = Math.max(1, maxY - belowTop);
  const above = Math.max(1, aboveBottom - minY);
  const upwards = below < 160 && above > below;
  const offsetLeft = containingBlock?.left ?? 0;
  const offsetTop = containingBlock?.top ?? 0;
  const offsetBottom = containingBlock?.bottom ?? viewport.layoutHeight;
  return {
    left: viewportLeft - offsetLeft,
    width,
    maxHeight: upwards ? above : below,
    top: upwards ? undefined : belowTop - offsetTop,
    bottom: upwards ? offsetBottom - aboveBottom : undefined,
    side: upwards ? 'above' as const : 'below' as const,
  };
}
