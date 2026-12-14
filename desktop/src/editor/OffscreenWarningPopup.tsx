import { AlertTriangle, ChevronRight } from 'lucide-react';
import { formatOffscreenTimestamp, type OffscreenObjectItem } from './playfield/offscreenHighlight';

export interface OffscreenWarningPopupProps {
  /** Offscreen hitobjects sorted left-to-right along the timeline. */
  items: readonly OffscreenObjectItem[];
  /** 0-based index of the currently focused offscreen object, or null when idle. */
  activeIndex: number | null;
  /** Jumps sequentially left-to-right to the next offscreen hitobject. */
  onJumpNext: () => void;
}

/**
 * Persistent top-left playfield popup warning about hitobjects outside ppy's 4:3 gameplay bounds.
 * Remains visible without any auto-dismiss or close button until every offscreen object is fixed.
 */
export function OffscreenWarningPopup({ items, activeIndex, onJumpNext }: OffscreenWarningPopupProps) {
  const count = items.length;
  if (count === 0) return null;

  const validIndex = activeIndex !== null && activeIndex >= 0 && activeIndex < count ? activeIndex : null;
  const subtitle =
    validIndex !== null
      ? count === 1
        ? `点击重新定位 · ${formatOffscreenTimestamp(items[validIndex].time)}`
        : `点击跳转下一个 · ${validIndex + 1}/${count} (${formatOffscreenTimestamp(items[validIndex].time)})`
      : count === 1
        ? `点击跳转定位 · ${formatOffscreenTimestamp(items[0].time)}`
        : '点击从时间轴左到右依次跳转';

  return (
    <div
      className="editor-offscreen-popup-wrap"
      role="status"
      aria-live="polite"
      data-floating=""
      data-testid="offscreen-warning-popup"
      data-offscreen-count={count}
    >
      <button
        type="button"
        className="editor-offscreen-popup"
        title={`有 ${count} 个物件超出屏幕（点击从时间轴左到右依次跳转）`}
        aria-label={`有 ${count} 个物件超出屏幕，${subtitle}`}
        data-testid="offscreen-warning-jump"
        onPointerDown={(e) => {
          e.stopPropagation();
          e.preventDefault();
        }}
        onClick={(e) => {
          e.stopPropagation();
          onJumpNext();
        }}
      >
        <span className="editor-offscreen-popup__icon" aria-hidden="true">
          <AlertTriangle size={16} strokeWidth={2.2} />
        </span>
        <span className="editor-offscreen-popup__body">
          <span className="editor-offscreen-popup__title">
            有 <strong className="editor-offscreen-popup__count">{count}</strong> 个物件超出屏幕
          </span>
          <span className="editor-offscreen-popup__hint">{subtitle}</span>
        </span>
        <span className="editor-offscreen-popup__arrow" aria-hidden="true">
          <ChevronRight size={15} strokeWidth={2.2} />
        </span>
      </button>
    </div>
  );
}
