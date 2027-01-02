export type LiveLatencyLevel = 'good' | 'warn' | 'bad';

export const LIVE_LATENCY_GOOD_MAX_MS = 80;
export const LIVE_LATENCY_WARN_MAX_MS = 180;
export const LIVE_LATENCY_DISPLAY_CAP_MS = 9999;

export function normalizeLiveLatencyMs(rawMs: number): number | null {
  if (!Number.isFinite(rawMs)) return null;
  return Math.max(0, Math.round(rawMs));
}

export function getLiveLatencyLevel(latencyMs: number): LiveLatencyLevel {
  const safe = Math.max(0, Math.round(latencyMs));
  if (safe < LIVE_LATENCY_GOOD_MAX_MS) return 'good';
  if (safe <= LIVE_LATENCY_WARN_MAX_MS) return 'warn';
  return 'bad';
}

export function formatLiveLatency(latencyMs: number): string {
  const safe = Math.max(0, Math.round(latencyMs));
  if (safe > LIVE_LATENCY_DISPLAY_CAP_MS) {
    return `>${LIVE_LATENCY_DISPLAY_CAP_MS}ms`;
  }
  return `${safe}ms`;
}
