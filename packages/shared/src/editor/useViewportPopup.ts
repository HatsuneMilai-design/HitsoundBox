import { useEffect, useLayoutEffect, type RefObject } from 'react';
import { fitEditorPopup, type PopupContainingBlock } from './popupViewport';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function createsFixedContainingBlock(style: CSSStyleDeclaration): boolean {
  if (style.transform && style.transform !== 'none') return true;
  if (style.translate && style.translate !== 'none') return true;
  if (style.scale && style.scale !== 'none') return true;
  if (style.rotate && style.rotate !== 'none') return true;
  if (style.perspective && style.perspective !== 'none') return true;
  if (style.filter && style.filter !== 'none') return true;
  const backdrop = style.backdropFilter || style.getPropertyValue('-webkit-backdrop-filter');
  if (backdrop && backdrop !== 'none') return true;
  if (style.contain && /\b(?:paint|layout|strict|content)\b/.test(style.contain)) return true;
  if (style.willChange && /\b(?:transform|perspective|filter|backdrop-filter)\b/.test(style.willChange)) return true;
  return false;
}

function findFixedContainingBlock(popup: HTMLElement): PopupContainingBlock | undefined {
  let el = popup.parentElement;
  while (el && el !== document.documentElement) {
    const style = window.getComputedStyle(el);
    if (createsFixedContainingBlock(style)) {
      const rect = el.getBoundingClientRect();
      return {
        left: rect.left + (parseFloat(style.borderLeftWidth) || 0),
        top: rect.top + (parseFloat(style.borderTopWidth) || 0),
        bottom: rect.bottom - (parseFloat(style.borderBottomWidth) || 0),
      };
    }
    el = el.parentElement;
  }
  return undefined;
}

/** Writes positioning without rerendering the editor when the keyboard or viewport moves. */
export function useViewportPopup(
  anchorRef: RefObject<HTMLElement | null>,
  popupRef: RefObject<HTMLElement | null>,
  visible: boolean | string | null,
  preferredWidth?: number,
  enabled = true,
) {
  useIsomorphicLayoutEffect(() => {
    const anchor = anchorRef.current;
    const popup = popupRef.current;
    if (!enabled || !visible || !anchor || !popup) return;
    const update = () => {
      const viewport = window.visualViewport;
      const rect = anchor.getBoundingClientRect();
      const position = fitEditorPopup(rect, {
        left: viewport?.offsetLeft ?? 0,
        top: viewport?.offsetTop ?? 0,
        width: viewport?.width ?? window.innerWidth,
        height: viewport?.height ?? window.innerHeight,
        layoutHeight: window.innerHeight,
      }, preferredWidth ?? rect.width, findFixedContainingBlock(popup));
      popup.style.left = `${position.left}px`;
      popup.style.width = `${position.width}px`;
      popup.style.maxHeight = `${position.maxHeight}px`;
      popup.style.top = position.top === undefined ? 'auto' : `${position.top}px`;
      popup.style.bottom = position.bottom === undefined ? 'auto' : `${position.bottom}px`;
      popup.dataset.side = position.side;
    };
    update();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(anchor);
    if (anchor.parentElement) observer?.observe(anchor.parentElement);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    window.addEventListener('animationend', update, true);
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('animationend', update, true);
      window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', update);
      // A device-mode change must restore the original desktop CSS positioning.
      for (const property of ['left', 'width', 'max-height', 'top', 'bottom']) popup.style.removeProperty(property);
      delete popup.dataset.side;
    };
  }, [anchorRef, popupRef, visible, preferredWidth, enabled]);
}
