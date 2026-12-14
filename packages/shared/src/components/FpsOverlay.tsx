import { useEffect, useRef } from 'react';
import './FpsOverlay.css';

const EMA_ALPHA = 0.15;
const FLUSH_INTERVAL_MS = 250;

function fpsToneClass(fps: number): 'is-good' | 'is-warn' | 'is-low' {
  if (fps >= 55) return 'is-good';
  if (fps >= 30) return 'is-warn';
  return 'is-low';
}

export function FpsOverlay() {
  const rootRef = useRef<HTMLDivElement>(null);
  const fpsRef = useRef<HTMLSpanElement>(null);
  const msRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') return;

    let rafId = 0;
    let lastTs = 0;
    let lastFlushTs = 0;
    let avgDeltaMs = 16.67;
    let paused = typeof document !== 'undefined' && document.visibilityState === 'hidden';

    const updateDom = (deltaMs: number) => {
      const clampedDelta = Math.max(0.5, deltaMs);
      const fps = Math.max(1, Math.round(1000 / clampedDelta));
      if (fpsRef.current) fpsRef.current.textContent = `${fps} fps`;
      if (msRef.current) msRef.current.textContent = `${clampedDelta.toFixed(1)} ms`;
      if (rootRef.current) {
        rootRef.current.className = `hsb-fps-overlay ${fpsToneClass(fps)}`;
      }
    };

    const tick = (now: number) => {
      if (paused) return;
      if (lastTs > 0) {
        const dt = now - lastTs;
        if (dt > 0 && dt < 1000) {
          avgDeltaMs = avgDeltaMs * (1 - EMA_ALPHA) + dt * EMA_ALPHA;
        }
      } else {
        lastFlushTs = now;
      }
      lastTs = now;

      if (now - lastFlushTs >= FLUSH_INTERVAL_MS) {
        lastFlushTs = now;
        updateDom(avgDeltaMs);
      }
      rafId = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (paused || rafId !== 0) return;
      lastTs = 0;
      rafId = requestAnimationFrame(tick);
    };

    const stopLoop = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      lastTs = 0;
    };

    const onVisibility = () => {
      paused = document.visibilityState === 'hidden';
      if (paused) stopLoop();
      else startLoop();
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    if (!paused) startLoop();

    return () => {
      stopLoop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, []);

  return (
    <div
      ref={rootRef}
      className="hsb-fps-overlay is-good"
      aria-hidden="true"
      data-testid="fps-overlay"
    >
      <span className="hsb-fps-dot" />
      <span ref={fpsRef} className="hsb-fps-val">
        -- fps
      </span>
      <span ref={msRef} className="hsb-fps-ms">
        -- ms
      </span>
    </div>
  );
}
