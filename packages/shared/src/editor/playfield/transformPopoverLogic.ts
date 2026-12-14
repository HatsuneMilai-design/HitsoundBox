// 旋转/缩放悬浮胶囊（TransformPopover）的纯逻辑：增量提交 + 数值钳制。
// 胶囊每次「松手/回车」提交一次 TransformObjectsCommand，committed 基线随之推进，
// 因此下一次拖动的 delta 是相对上次提交、而不是相对打开时的绝对值。
export interface TransformDraft {
  rotate: number;
  scale: number;
}

export interface TransformDelta {
  rotateDelta: number;
  scalePercent: number;
}

const EPS = 1e-9;

export function commitDelta(committed: TransformDraft, draft: TransformDraft): TransformDelta | null {
  const rotateDelta = draft.rotate - committed.rotate;
  const scalePercent = committed.scale > 0 ? (draft.scale / committed.scale) * 100 : 100;
  if (Math.abs(rotateDelta) < EPS && Math.abs(scalePercent - 100) < EPS) return null;
  return { rotateDelta, scalePercent };
}

export function clampNumber(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}
