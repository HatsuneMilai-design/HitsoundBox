import { useEffect, useRef } from 'react';
import { installCustomCursorVars } from '../lib/customCursors';

const PRESS_TARGET = 'button, a, [role="button"], label, [data-interactive], [data-hsb-cursor], input, textarea, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]';

export interface CustomCursorLayerProps {
  themeCursor: boolean;
  dragCursors: boolean;
  performanceMode?: boolean;
}

export function CustomCursorLayer({ themeCursor, dragCursors, performanceMode = false }: CustomCursorLayerProps) {
  const layerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (themeCursor || dragCursors) installCustomCursorVars(root);
    if (dragCursors) root.dataset.customDragCursor = 'true';
    if (themeCursor) root.dataset.customCursor = 'true';
    return () => {
      delete root.dataset.customDragCursor;
      delete root.dataset.customCursor;
    };
  }, [themeCursor, dragCursors]);

  useEffect(() => {
    const layer = layerRef.current;
    if (!themeCursor || performanceMode || !layer) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const rings = new Set<() => void>();
    let pressed: Element | null = null;

    const clearPressed = () => {
      pressed?.removeAttribute('data-hsb-cursor-pressed');
      pressed = null;
      window.removeEventListener('pointermove', onMove, true);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.buttons === 0) clearPressed();
    };
    const onPointerUp = (e: PointerEvent) => {
      if (e.type === 'pointercancel' || e.buttons === 0) clearPressed();
    };
    const onPointerDown = (e: PointerEvent) => {
      clearPressed();
      if (e.target instanceof Element && !(e.target instanceof HTMLCanvasElement)) {
        const target = e.target.closest(PRESS_TARGET) ?? e.target;
        if (target !== document.documentElement && target !== document.body) {
          pressed = target;
          pressed.setAttribute('data-hsb-cursor-pressed', 'true');
          window.addEventListener('pointermove', onMove, { capture: true, passive: true });
        }
      }
      if (reduced?.matches) return;
      if (rings.size >= 10) rings.values().next().value?.();
      const ring = document.createElement('span');
      ring.className = 'hsb-cursor-ripple';
      ring.style.left = `${e.clientX}px`;
      ring.style.top = `${e.clientY}px`;
      ring.style.borderColor = e.button === 2 ? '#66ccff' : '#ff66ab';
      const remove = () => {
        clearTimeout(timer);
        ring.removeEventListener('animationend', remove);
        ring.remove();
        rings.delete(remove);
      };
      const timer = setTimeout(remove, 380);
      rings.add(remove);
      ring.addEventListener('animationend', remove);
      layer.appendChild(ring);
    };

    window.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
    window.addEventListener('pointerup', onPointerUp, { capture: true, passive: true });
    window.addEventListener('pointercancel', onPointerUp, { capture: true, passive: true });
    window.addEventListener('blur', clearPressed);
    return () => {
      clearPressed();
      for (const remove of rings) remove();
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('pointercancel', onPointerUp, true);
      window.removeEventListener('blur', clearPressed);
    };
  }, [themeCursor, performanceMode]);

  if (!themeCursor || performanceMode) return null;
  return <div ref={layerRef} className="hsb-custom-cursor-layer" aria-hidden="true" />;
}
