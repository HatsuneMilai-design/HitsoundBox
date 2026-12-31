import type { ControlPoints } from '../beatmap/controlPoints';
import type { GhostState } from '../input/tools';
import { sliderVelocityAt } from '../objects/hitObject';
import { computeSliderPath } from '../objects/sliderPath';
import { drawRowCircle } from './objectRowRender';
import { drawTimelineSliderBody, type TimelineSliderBodyStyle } from './timelineSliderBody';

/** 草稿只提供显示区间，不加入模型、命中、音频或历史。 */
export interface SliderPlacementPreview {
  startTime: number;
  endTime: number;
  valid: boolean;
}

export interface SliderPlacementPreviewStyle extends TimelineSliderBodyStyle {
  colour?: [number, number, number];
}

export function sliderPlacementPreview(
  ghost: GhostState,
  sliderMultiplier: number,
  controlPoints: ControlPoints,
  formatVersion: number,
): SliderPlacementPreview | null {
  if (ghost?.kind !== 'slider' || ghost.anchors.length === 0) return null;
  const path = computeSliderPath(ghost.curvePoints, { expectedDistance: ghost.pixelLength, formatVersion });
  const duration = path.distance / sliderVelocityAt(ghost.time, sliderMultiplier, controlPoints);
  return {
    startTime: ghost.time,
    endTime: ghost.time + (Number.isFinite(duration) ? Math.max(0, duration) : 0),
    valid: ghost.valid,
  };
}

/** 与游玩区草稿同色；无编号，实心圆圈 + 滑条身子样式。 */
export function drawSliderPlacementPreview(
  ctx: CanvasRenderingContext2D,
  preview: SliderPlacementPreview,
  toX: (time: number) => number,
  laneCy: number,
  radius: number,
  style: SliderPlacementPreviewStyle = {},
): void {
  const startX = toX(preview.startTime);
  const endX = toX(preview.endTime);
  const colour: [number, number, number] = preview.valid ? (style.colour ?? [255, 102, 171]) : [255, 85, 85];
  ctx.save();
  if (!preview.valid) ctx.globalAlpha *= 0.75;
  if (endX > startX) {
    drawTimelineSliderBody(ctx, '__placement-preview__', startX, endX, laneCy, radius, colour, style);
  }
  drawRowCircle(ctx, startX, laneCy, radius, colour, undefined, undefined, style.skin, 'sliderstartcircle');
  if (endX > startX) {
    drawRowCircle(ctx, endX, laneCy, radius, colour, undefined, undefined, style.skin, 'hitcircle');
  }
  ctx.restore();
}
