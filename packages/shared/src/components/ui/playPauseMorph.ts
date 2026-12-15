const PLAY_A = [6, 4, 20, 11.98, 20, 12.02, 6, 20] as const;
const PAUSE_A = [6, 4, 10, 4, 10, 20, 6, 20] as const;
const PLAY_B = [14, 8.5, 20, 11.98, 20, 12.02, 14, 15.5] as const;
const PAUSE_B = [14, 4, 18, 4, 18, 20, 14, 20] as const;
export const MORPH_DURATION_MS = 260;

function formatQuadPath(
  from: readonly number[],
  to: readonly number[],
  t: number,
): string {
  const n = (i: number) => (from[i] + (to[i] - from[i]) * t).toFixed(2);
  return `M ${n(0)} ${n(1)} L ${n(2)} ${n(3)} L ${n(4)} ${n(5)} L ${n(6)} ${n(7)} Z`;
}

/** 根据进度 [0, 1] 计算播放(0)↔暂停(1)双路径几何帧。 */
export function playPauseMorphFrame(progress: number): {
  dA: string;
  dB: string;
  opacityB: number;
} {
  const t = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  return {
    dA: formatQuadPath(PLAY_A, PAUSE_A, t),
    dB: formatQuadPath(PLAY_B, PAUSE_B, t),
    opacityB: Math.min(1, t * 1.45),
  };
}
