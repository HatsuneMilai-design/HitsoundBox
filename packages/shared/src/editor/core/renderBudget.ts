export type CanvasBudgetRole = 'playfield' | 'timeline' | 'overview' | 'volume-lane' | 'midi';

export function isPerformanceModeActive(doc?: Document | null): boolean {
  return (doc ?? globalThis.document)?.documentElement?.dataset?.performanceMode === 'true';
}

export function effectiveCanvasDpr(role: CanvasBudgetRole, rawDpr?: number, doc?: Document | null): number {
  const dpr = rawDpr !== undefined && Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr
    : typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
      ? window.devicePixelRatio : 1;
  const cap = !isPerformanceModeActive(doc) ? 2 : role === 'overview' || role === 'volume-lane' ? 1.25 : 1.5;
  return Math.min(Math.max(1, dpr), cap);
}

export function minCanvasFrameIntervalMs(role: CanvasBudgetRole, doc?: Document | null): number {
  const secondary = role === 'overview' || role === 'volume-lane';
  if (isPerformanceModeActive(doc)) return secondary ? 32 : 16;
  return secondary ? 15 : role === 'playfield' ? 0 : 8;
}

export function observeCanvasBudget(redraw: () => void): () => void {
  const observer = typeof MutationObserver !== 'undefined' ? new MutationObserver(redraw) : null;
  observer?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-performance-mode'] });
  window.addEventListener('resize', redraw);
  return () => {
    observer?.disconnect();
    window.removeEventListener('resize', redraw);
  };
}
