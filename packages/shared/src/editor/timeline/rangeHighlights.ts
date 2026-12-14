export interface RangeHighlight { start: number; end: number }

export function drawRangeHighlights(ctx: CanvasRenderingContext2D, ranges: readonly RangeHighlight[], toX: (t: number) => number, width: number, height: number, top = 0): void {
  if (!ranges.length) return;
  ctx.save();
  for (const range of ranges) {
    const left = Math.max(0, toX(range.start)), right = Math.min(width, toX(range.end));
    if (right <= left) continue;
    ctx.fillStyle = 'rgba(255,196,77,0.16)';
    ctx.fillRect(left, top, right - left, height - top);
    ctx.fillStyle = '#ffc44d';
    ctx.fillRect(left, height - 3, right - left, 3);
  }
  ctx.restore();
}
