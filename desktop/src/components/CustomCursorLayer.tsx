import { useEffect, useRef } from 'react';
import { installCustomCursorVars } from '../lib/customCursors';

const RIPPLE_DURATION_MS = 340;
const RIPPLE_CLEAR_HALF = 36;

interface Ripple {
  x: number;
  y: number;
  start: number;
  color: string;
}

export interface CustomCursorLayerProps {
  themeCursor: boolean;
  dragCursors: boolean;
  performanceMode?: boolean;
}

export function CustomCursorLayer({ themeCursor, dragCursors, performanceMode = false }: CustomCursorLayerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (themeCursor || dragCursors) {
      installCustomCursorVars(root);
    }
    if (dragCursors) {
      root.dataset.customDragCursor = 'true';
    } else {
      delete root.dataset.customDragCursor;
    }
    return () => {
      delete root.dataset.customDragCursor;
    };
  }, [themeCursor, dragCursors]);

  useEffect(() => {
    if (typeof document === 'undefined' || !themeCursor) return;

    const root = document.documentElement;
    installCustomCursorVars(root);
    root.dataset.customCursor = 'true';

    let pressed = false;
    let rafId = 0;
    let idleShrinkTimer = 0;
    let canvasSized = false;
    let ctx: CanvasRenderingContext2D | null = null;
    const ripples: Ripple[] = [];
    const dirtyPoints: Array<{ x: number; y: number }> = [];

    const shrinkCanvas = () => {
      idleShrinkTimer = 0;
      const canvas = canvasRef.current;
      if (!canvas || !canvasSized) return;
      canvas.width = 0;
      canvas.height = 0;
      ctx = null;
      canvasSized = false;
      dirtyPoints.length = 0;
    };

    const ensureCanvasSize = () => {
      if (idleShrinkTimer) {
        clearTimeout(idleShrinkTimer);
        idleShrinkTimer = 0;
      }
      const canvas = canvasRef.current;
      if (!canvas) return;
      if (canvasSized && ctx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      ctx = canvas.getContext('2d');
      if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      canvasSized = true;
      dirtyPoints.length = 0;
    };

    const resizeCanvas = () => {
      if (!canvasSized || ripples.length === 0) {
        shrinkCanvas();
        return;
      }
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      ctx = canvas.getContext('2d');
      if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      dirtyPoints.length = 0;
    };

    if (performanceMode) {
      shrinkCanvas();
    } else if (canvasRef.current) {
      canvasRef.current.width = 0;
      canvasRef.current.height = 0;
    }

    const onPressedPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.buttons === 0) {
        setPressed(false);
      }
    };

    const setPressed = (next: boolean) => {
      if (pressed === next) return;
      pressed = next;
      if (pressed) {
        root.dataset.customCursorPressed = 'true';
        // Only listen to pointermove while pressed so a native drag (e.g. TitleBar startDragging)
        // that swallows pointerup still clears the pressed cursor on the next mouse move.
        window.addEventListener('pointermove', onPressedPointerMove, { capture: true, passive: true });
      } else {
        delete root.dataset.customCursorPressed;
        window.removeEventListener('pointermove', onPressedPointerMove, true);
      }
    };

    const tickRipples = (now: number) => {
      rafId = 0;
      if (ctx) {
        for (let i = 0; i < dirtyPoints.length; i++) {
          const pt = dirtyPoints[i];
          ctx.clearRect(
            pt.x - RIPPLE_CLEAR_HALF,
            pt.y - RIPPLE_CLEAR_HALF,
            RIPPLE_CLEAR_HALF * 2,
            RIPPLE_CLEAR_HALF * 2,
          );
        }
        dirtyPoints.length = 0;

        for (let i = ripples.length - 1; i >= 0; i--) {
          const r = ripples[i];
          const progress = (now - r.start) / RIPPLE_DURATION_MS;
          if (progress >= 1) {
            ripples.splice(i, 1);
            continue;
          }
          const eased = 1 - (1 - progress) * (1 - progress) * (1 - progress);
          const radius = 5 + eased * 24;
          const alpha = (1 - progress) * 0.62;
          ctx.beginPath();
          ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
          ctx.strokeStyle = r.color;
          ctx.globalAlpha = alpha;
          ctx.lineWidth = Math.max(1, 2.2 * (1 - progress * 0.5));
          ctx.stroke();
          dirtyPoints.push({ x: r.x, y: r.y });
        }
        ctx.globalAlpha = 1;
      }

      if (ripples.length > 0) {
        rafId = requestAnimationFrame(tickRipples);
      } else if (!performanceMode && canvasSized) {
        if (idleShrinkTimer) clearTimeout(idleShrinkTimer);
        idleShrinkTimer = window.setTimeout(shrinkCanvas, 1500);
      }
    };

    const scheduleRipples = () => {
      if (!rafId) {
        rafId = requestAnimationFrame(tickRipples);
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      if (performanceMode) return;
      const isCanvasTarget = typeof HTMLCanvasElement !== 'undefined' && e.target instanceof HTMLCanvasElement;
      if (!isCanvasTarget) setPressed(true);
      ensureCanvasSize();
      ripples.push({
        x: e.clientX,
        y: e.clientY,
        start: performance.now(),
        color: e.button === 2 ? '#66ccff' : '#ff66ab',
      });
      if (ripples.length > 10) ripples.shift();
      scheduleRipples();
    };

    const onPointerUp = (e: PointerEvent) => {
      setPressed(e.type === 'pointerup' && e.buttons > 0);
    };

    const onBlur = () => {
      setPressed(false);
    };

    // Listen in capture phase so elements that stopPropagation (e.g. live brush canvas,
    // floating sliders, drag handles) never leave pressed state stuck or miss click ripples.
    window.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
    window.addEventListener('pointerup', onPointerUp, { capture: true, passive: true });
    window.addEventListener('pointercancel', onPointerUp, { capture: true, passive: true });
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', resizeCanvas);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (idleShrinkTimer) clearTimeout(idleShrinkTimer);
      setPressed(false);
      delete root.dataset.customCursor;
      delete root.dataset.customCursorPressed;
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('pointercancel', onPointerUp, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', resizeCanvas);
    };
  }, [themeCursor, performanceMode]);

  if (!themeCursor || performanceMode) return null;

  return (
    <div className="hsb-custom-cursor-layer" aria-hidden="true">
      <canvas ref={canvasRef} className="hsb-cursor-ripples" />
    </div>
  );
}
