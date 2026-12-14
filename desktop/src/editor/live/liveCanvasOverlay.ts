// 协同直播画布渲染层（游玩区 / 详细时间轴 / 整曲全览条）：
// - 远程光标（带彩色 ID 胶囊，指数平滑插值）
// - 游玩区自动消失画笔（松手停留 2.5s + 平滑淡出 1.5s，按 osu! 512×384 对齐）
// - 远程成员选区高亮环 & 实时拖拽预览（看到「正在编辑什么」）
// - 时间轴 & 全览条成员当前时间标线（看到「正在看哪一个时间点」）

import type { HitObject } from '../beatmap/types';
import type { EditorDerivedState } from '../playfield/derivedState';
import { visualCircleRadius } from '../playfield/objectSkin';
import { sliderVelocityAt } from '../objects/hitObject';
import { computeSliderPath } from '../objects/sliderPath';
import { LIVE_BRUSH_FADE_MS, LIVE_BRUSH_HOLD_MS, LIVE_TIME_PROXIMITY_MS } from './protocol';

/** 与 EditorDerivedState.visibleAt 一致的物件击打后淡出时长（ms）。 */
export const LIVE_OBJECT_FADE_OUT_MS = 700;

export interface LiveRemoteCursor {
  clientId: string;
  username: string;
  color: string;
  area: 'playfield' | 'timeline' | null;
  x: number;
  y: number;
  renderX: number;
  renderY: number;
  timeMs: number;
  isPlaying: boolean;
  rate: number;
  followClientId: string | null;
  difficultyId?: string | null;
  updatedAt: number;
}

export interface LiveRemoteSelection {
  clientId: string;
  username: string;
  color: string;
  ids: ReadonlySet<string>;
}

export interface LiveRemotePreview {
  clientId: string;
  username: string;
  color: string;
  mapId: string;
  objects: readonly HitObject[];
  updatedAt: number;
}

export interface LiveBrushStroke {
  strokeId: string;
  from: string;
  color: string;
  timeMs: number;
  points: [number, number][];
  /** null 表示仍在落笔拖拽中；松手后写入 performance.now() 开始计停留与淡出。 */
  finishedAt: number | null;
  updatedAt: number;
}

export interface LiveCanvasOverlaySource {
  active: boolean;
  selfClientId: string | null;
  selfFollowClientId: string | null;
  currentMapId: string | null;
  hostDifficultyId?: string | null;
  viewingDifficultyId?: string | null;
  cursors: ReadonlyMap<string, LiveRemoteCursor>;
  selections: ReadonlyMap<string, LiveRemoteSelection>;
  previews: ReadonlyMap<string, LiveRemotePreview>;
  strokes: ReadonlyMap<string, LiveBrushStroke>;
  version: number;
  /** 清理已完全淡出的笔迹与过期预览；返回是否还有动画帧需要继续重绘。 */
  tick(now: number): boolean;
}

/** 推算远程成员此刻的实际时间戳（播放中线性外推）。 */
export function estimateRemoteTime(cursor: LiveRemoteCursor, now: number): number {
  if (!cursor.isPlaying) return cursor.timeMs;
  const dt = Math.max(0, Math.min(2000, now - cursor.updatedAt));
  return cursor.timeMs + dt * (cursor.rate || 1);
}

/** 判断远程成员在游玩区上是否与当前查看时间邻近（±3s 内或同一跟随目标）。 */
export function isWithinPlayfieldProximity(
  remoteTimeMs: number,
  localTimeMs: number,
  remoteClientId: string,
  remoteFollowId: string | null,
  selfClientId: string | null,
  selfFollowId: string | null,
): boolean {
  if (selfFollowId && (selfFollowId === remoteClientId || (remoteFollowId && remoteFollowId === selfFollowId))) {
    return true;
  }
  if (selfClientId && remoteFollowId === selfClientId) return true;
  return Math.abs(remoteTimeMs - localTimeMs) <= LIVE_TIME_PROXIMITY_MS;
}

/** 判断远程成员是否与本端处于同一难度（单难度或缺省时视为一致）。 */
export function isSameLiveDifficulty(
  source: Pick<LiveCanvasOverlaySource, 'hostDifficultyId' | 'viewingDifficultyId'>,
  remoteDifficultyId?: string | null,
): boolean {
  const localDiff = source.viewingDifficultyId ?? source.hostDifficultyId ?? null;
  if (!localDiff) return true;
  const remoteDiff = remoteDifficultyId ?? source.hostDifficultyId ?? null;
  if (!remoteDiff) return true;
  return localDiff === remoteDiff;
}

/** 判断单个物件在当前时刻是否落入游玩区实际可见窗 [startTime - preempt, endTime + 700ms]。 */
export function isObjectVisibleOnPlayfield(
  startTime: number,
  endTime: number,
  currentTime: number,
  preempt: number,
): boolean {
  return currentTime >= startTime - preempt && currentTime <= endTime + LIVE_OBJECT_FADE_OUT_MS;
}

/** 估算任意 HitObject（含远程预览物件）的结束时间戳，用于游玩区可见窗判定。 */
export function estimateHitObjectEndTime(
  obj: HitObject,
  derived: Pick<EditorDerivedState, 'beatmap'>,
): number {
  if (obj.kind === 'spinner') {
    return Number.isFinite(obj.endTime) ? Math.max(obj.time, obj.endTime) : obj.time;
  }
  if (obj.kind === 'slider') {
    const velocity = sliderVelocityAt(
      obj.time,
      derived.beatmap.data.difficulty.sliderMultiplier,
      derived.beatmap.controlPoints,
    );
    const pixelLength = obj.pixelLength;
    if (velocity > 0 && typeof pixelLength === 'number' && Number.isFinite(pixelLength) && pixelLength > 0) {
      const spans = Math.max(1, Number.isFinite(obj.spanCount) ? obj.spanCount : 1);
      return obj.time + (pixelLength * spans) / velocity;
    }
    return obj.time;
  }
  return obj.time;
}

/** 游玩区成员门禁：对方必须同难度，且播放头在 ±3s 内或与本端存在跟随关系。 */
function isRemoteMemberNearPlayfield(
  source: LiveCanvasOverlaySource,
  clientId: string,
  currentTime: number,
  now: number,
): boolean {
  const remote = source.cursors.get(clientId);
  if (!remote) return false;
  if (!isSameLiveDifficulty(source, remote.difficultyId)) return false;
  const remoteTime = estimateRemoteTime(remote, now);
  return isWithinPlayfieldProximity(
    remoteTime,
    currentTime,
    clientId,
    remote.followClientId,
    source.selfClientId,
    source.selfFollowClientId,
  );
}

/** 计算单条画笔笔迹当前的不透明度（0 表示已完全消失）。 */
export function brushStrokeAlpha(stroke: LiveBrushStroke, now: number): number {
  if (stroke.finishedAt === null) {
    // 防止对方断线未发 end 导致永不消失：10 秒无新点按结束处理。
    const staleAge = now - stroke.updatedAt;
    if (staleAge <= 10_000) return 1;
    const elapsed = staleAge - 10_000;
    return Math.max(0, 1 - elapsed / LIVE_BRUSH_FADE_MS);
  }
  const age = now - stroke.finishedAt;
  if (age <= LIVE_BRUSH_HOLD_MS) return 1;
  const fadeProgress = (age - LIVE_BRUSH_HOLD_MS) / LIVE_BRUSH_FADE_MS;
  if (fadeProgress >= 1) return 0;
  // 平滑缓出淡隐。
  const rem = 1 - fadeProgress;
  return rem * rem;
}

type PillKind = 'cursor' | 'selection' | 'timeline';

interface CachedPill {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
}

const MAX_PILL_CACHE = 64;
const pillCache = new Map<string, CachedPill>();
const previewSliderPathCache = new WeakMap<HitObject, ReturnType<typeof computeSliderPath>>();

function getCachedPill(kind: PillKind, color: string, label: string, rawDpr: number): CachedPill | null {
  if (typeof document === 'undefined') return null;
  const dpr = Math.max(1, Math.min(3, Math.round((Number.isFinite(rawDpr) ? rawDpr : 1) * 4) / 4));
  const key = `${kind}|${color}|${label}|${dpr}`;
  const existing = pillCache.get(key);
  if (existing) return existing;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  let font: string;
  let padX: number;
  let pillH: number;
  let radius: number;
  let strokePad: number;
  if (kind === 'cursor') {
    font = '600 11px "Segoe UI", "Trebuchet MS", sans-serif';
    padX = 6;
    pillH = 18;
    radius = 6;
    strokePad = 2;
  } else if (kind === 'selection') {
    font = '600 10px "Segoe UI", sans-serif';
    padX = 4;
    pillH = 15;
    radius = 4;
    strokePad = 1;
  } else {
    font = '600 9px "Segoe UI", sans-serif';
    padX = 4;
    pillH = 14;
    radius = 4;
    strokePad = 1;
  }

  ctx.font = font;
  const textW = Math.ceil(ctx.measureText(label).width);
  const pillW = textW + padX * 2;
  const logicalW = pillW + strokePad * 2;
  const logicalH = pillH + strokePad * 2;

  canvas.width = Math.max(1, Math.ceil(logicalW * dpr));
  canvas.height = Math.max(1, Math.ceil(logicalH * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.font = font;

  ctx.beginPath();
  ctx.roundRect(strokePad, strokePad, pillW, pillH, radius);
  if (kind === 'cursor') {
    ctx.fillStyle = 'rgba(15, 13, 24, 0.88)';
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = '#f4f4f8';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, strokePad + padX, strokePad + pillH / 2 + 0.5);
  } else {
    ctx.fillStyle = color;
    ctx.fill();
    ctx.fillStyle = '#0b0b11';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, strokePad + pillW / 2, strokePad + pillH / 2 + (kind === 'timeline' ? 0.5 : 0));
  }

  const entry: CachedPill = { canvas, width: logicalW, height: logicalH };
  if (pillCache.size >= MAX_PILL_CACHE) {
    const oldest = pillCache.keys().next().value;
    if (oldest !== undefined) pillCache.delete(oldest);
  }
  pillCache.set(key, entry);
  return entry;
}

/** 绘制矢量光标箭头 + 圆角彩色 ID 胶囊（输入为画布逻辑像素坐标）。 */
function drawCursorWithLabel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  color: string,
  label: string,
  alpha = 1,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  // 简洁指针箭头（尖端对齐 (x, y)）。
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + 2, y + 15);
  ctx.lineTo(x + 6.5, y + 11.5);
  ctx.lineTo(x + 12.5, y + 11);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = '#0b0b11';
  ctx.lineWidth = 1.6;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // 紧凑 ID 胶囊标签（优先使用离屏位图缓存，避免每帧 measureText/fillText）。
  const px = x + 11;
  const py = y + 13;
  const dpr = ctx.getTransform().a;
  const cached = getCachedPill('cursor', color, label, dpr);
  if (cached) {
    ctx.drawImage(cached.canvas, px - 2, py - 2, cached.width, cached.height);
  } else {
    ctx.font = '600 11px "Segoe UI", "Trebuchet MS", sans-serif';
    const textW = Math.ceil(ctx.measureText(label).width);
    const padX = 6;
    const pillW = textW + padX * 2;
    const pillH = 18;
    ctx.beginPath();
    ctx.roundRect(px, py, pillW, pillH, 6);
    ctx.fillStyle = 'rgba(15, 13, 24, 0.88)';
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = '#f4f4f8';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, px + padX, py + pillH / 2 + 0.5);
  }
  ctx.restore();
}

/** 在游玩区（已处于 osu! 512×384 坐标系变换下）画远程选区、拖拽预览、自动消失画笔，再切回画布像素画光标。 */
export function drawPlayfieldLiveOverlay(
  ctx: CanvasRenderingContext2D,
  source: LiveCanvasOverlaySource,
  derived: EditorDerivedState,
  currentTime: number,
  transform: { scale: number; ox: number; oy: number },
  viewportW: number,
  viewportH: number,
  now: number,
): void {
  if (!source.active) return;
  const { scale, ox, oy } = transform;
  const radius = visualCircleRadius(derived.circleRadius);
  const viewingHostDifficulty =
    !source.hostDifficultyId || !source.viewingDifficultyId || source.viewingDifficultyId === source.hostDifficultyId;

  // 1. 远程成员选区高亮环（在 osu! 坐标系内，双重门禁：成员邻近 + 物件落入游玩区可见窗）。
  const preempt = derived.preempt;
  for (const sel of source.selections.values()) {
    if (sel.clientId === source.selfClientId || sel.ids.size === 0) continue;
    if (!isRemoteMemberNearPlayfield(source, sel.clientId, currentTime, now)) continue;
    ctx.save();
    ctx.strokeStyle = sel.color;
    ctx.lineWidth = 2.2 / scale;
    ctx.setLineDash([5 / scale, 3 / scale]);
    let labelAnchor: { x: number; y: number } | null = null;
    for (const id of sel.ids) {
      const obj = derived.beatmap.getObject(id);
      if (!obj) continue;
      const endTime = estimateHitObjectEndTime(obj, derived);
      if (!isObjectVisibleOnPlayfield(obj.time, endTime, currentTime, preempt)) continue;
      if (obj.kind === 'spinner') {
        ctx.beginPath();
        ctx.arc(256, 192, 92, 0, Math.PI * 2);
        ctx.stroke();
        if (!labelAnchor) labelAnchor = { x: 256, y: 100 };
      } else {
        ctx.beginPath();
        ctx.arc(obj.x, obj.y, radius + 3.5 / scale, 0, Math.PI * 2);
        ctx.stroke();
        if (!labelAnchor) labelAnchor = { x: obj.x, y: obj.y - radius - 4 / scale };
      }
    }
    ctx.setLineDash([]);
    if (labelAnchor) {
      const sx = ox + labelAnchor.x * scale;
      const sy = oy + labelAnchor.y * scale;
      const dpr = ctx.getTransform().a / scale;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const cached = getCachedPill('selection', sel.color, sel.username, dpr);
      if (cached) {
        ctx.drawImage(cached.canvas, sx - cached.width / 2, sy - 19, cached.width, cached.height);
      } else {
        ctx.font = '600 10px "Segoe UI", sans-serif';
        const w = Math.ceil(ctx.measureText(sel.username).width) + 8;
        ctx.fillStyle = sel.color;
        ctx.beginPath();
        ctx.roundRect(sx - w / 2, sy - 18, w, 15, 4);
        ctx.fill();
        ctx.fillStyle = '#0b0b11';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(sel.username, sx, sy - 10);
      }
      ctx.restore();
    }
    ctx.restore();
  }

  // 2. 远程实时拖拽 / 变换预览（半透明彩色轮廓，双重门禁：成员邻近 + 物件落入游玩区可见窗）。
  for (const prev of source.previews.values()) {
    if (prev.clientId === source.selfClientId) continue;
    if (!viewingHostDifficulty) continue;
    if (source.currentMapId && prev.mapId !== source.currentMapId) continue;
    if (now - prev.updatedAt > 4000) continue;
    if (!isRemoteMemberNearPlayfield(source, prev.clientId, currentTime, now)) continue;
    ctx.save();
    ctx.strokeStyle = prev.color;
    ctx.fillStyle = prev.color;
    for (const obj of prev.objects) {
      const endTime = estimateHitObjectEndTime(obj, derived);
      if (!isObjectVisibleOnPlayfield(obj.time, endTime, currentTime, preempt)) continue;
      if (obj.kind === 'slider' && obj.curvePoints.length >= 2) {
        let computed = previewSliderPathCache.get(obj);
        if (!computed) {
          computed = computeSliderPath(obj.curvePoints, { expectedDistance: obj.pixelLength });
          previewSliderPathCache.set(obj, computed);
        }
        if (computed.path.length >= 2) {
          ctx.globalAlpha = 0.28;
          ctx.lineWidth = radius * 1.55;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(computed.path[0].x, computed.path[0].y);
          for (let i = 1; i < computed.path.length; i++) ctx.lineTo(computed.path[i].x, computed.path[i].y);
          ctx.stroke();
        }
      }
      if (obj.kind !== 'spinner') {
        ctx.globalAlpha = 0.22;
        ctx.beginPath();
        ctx.arc(obj.x, obj.y, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.9;
        ctx.lineWidth = 2 / scale;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // 3. 自动消失画笔（osu! 512×384 坐标系，平滑贝塞尔 + 发光 + 邻近时间过滤）。
  for (const stroke of source.strokes.values()) {
    const alpha = brushStrokeAlpha(stroke, now);
    if (alpha <= 0.005 || stroke.points.length === 0) continue;
    if (stroke.from !== source.selfClientId) {
      if (!viewingHostDifficulty) continue;
      const remote = source.cursors.get(stroke.from);
      if (!isSameLiveDifficulty(source, remote?.difficultyId)) continue;
      if (
        !isWithinPlayfieldProximity(
          stroke.timeMs,
          currentTime,
          stroke.from,
          remote?.followClientId ?? null,
          source.selfClientId,
          source.selfFollowClientId,
        )
      ) {
        continue;
      }
    }
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = stroke.color;

    const pts = stroke.points;
    if (pts.length === 1) {
      ctx.globalAlpha = alpha * 0.92;
      ctx.fillStyle = stroke.color;
      ctx.beginPath();
      ctx.arc(pts[0][0], pts[0][1], 3.2 / scale, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i][0] + pts[i + 1][0]) / 2;
        const my = (pts[i][1] + pts[i + 1][1]) / 2;
        ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last[0], last[1]);
      // 外圈柔和光晕（无 shadowBlur 高斯模糊开销）
      ctx.globalAlpha = alpha * 0.35;
      ctx.lineWidth = 8 / scale;
      ctx.stroke();
      // 内芯清晰笔锋
      ctx.globalAlpha = alpha * 0.95;
      ctx.lineWidth = 3.2 / scale;
      ctx.stroke();
    }
    ctx.restore();
  }

  // 4. 远程游玩区光标（转回画布 CSS 像素绘制，保证字号与箭头大小不随窗口缩放变形）。
  const dpr = ctx.getTransform().a / scale;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  for (const cursor of source.cursors.values()) {
    if (cursor.clientId === source.selfClientId || cursor.area !== 'playfield') continue;
    if (!isSameLiveDifficulty(source, cursor.difficultyId)) continue;
    if (now - cursor.updatedAt > 15_000) continue;
    const remoteTime = estimateRemoteTime(cursor, now);
    if (
      !isWithinPlayfieldProximity(
        remoteTime,
        currentTime,
        cursor.clientId,
        cursor.followClientId,
        source.selfClientId,
        source.selfFollowClientId,
      )
    ) {
      continue;
    }
    const sx = ox + cursor.renderX * scale;
    const sy = oy + cursor.renderY * scale;
    if (sx < -40 || sx > viewportW + 40 || sy < -40 || sy > viewportH + 40) continue;
    drawCursorWithLabel(ctx, sx, sy, cursor.color, cursor.username);
  }
  ctx.restore();
}

/** 在详细时间轴上绘制成员当前时间标线、成员选区高亮环与时间轴光标。 */
export function drawTimelineLiveOverlay(
  ctx: CanvasRenderingContext2D,
  source: LiveCanvasOverlaySource,
  derived: EditorDerivedState,
  t0: number,
  t1: number,
  objectRowTop: number,
  height: number,
  toX: (timeMs: number) => number,
  objectRadius: number,
  now: number,
): void {
  if (!source.active) return;
  const laneCy = (objectRowTop + height) / 2;

  // 1. 远程选区在物件轨上的彩色高亮环（双重门禁：成员在时间轴视野或 ±3s/跟随内 + 物件在时间轴可见窗内）。
  const centerTime = (t0 + t1) / 2;
  for (const sel of source.selections.values()) {
    if (sel.clientId === source.selfClientId || sel.ids.size === 0) continue;
    const remote = source.cursors.get(sel.clientId);
    if (!remote || !isSameLiveDifficulty(source, remote.difficultyId)) continue;
    const remoteTime = estimateRemoteTime(remote, now);
    const inTimelineWindow = remoteTime >= t0 && remoteTime <= t1;
    if (
      !inTimelineWindow &&
      !isWithinPlayfieldProximity(
        remoteTime,
        centerTime,
        sel.clientId,
        remote.followClientId,
        source.selfClientId,
        source.selfFollowClientId,
      )
    ) {
      continue;
    }
    ctx.save();
    ctx.strokeStyle = sel.color;
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 2]);
    for (const id of sel.ids) {
      const obj = derived.beatmap.getObject(id);
      if (!obj || obj.time < t0 - 1000 || obj.time > t1 + 1000) continue;
      const x = toX(obj.time);
      ctx.beginPath();
      ctx.arc(x, laneCy, objectRadius + 3.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 2. 成员时间点竖线 + 顶部小 ID 标签（在时间轴可见窗内）。
  for (const cursor of source.cursors.values()) {
    if (cursor.clientId === source.selfClientId) continue;
    const t = estimateRemoteTime(cursor, now);
    if (t < t0 || t > t1) continue;
    const x = toX(t);
    ctx.save();
    ctx.strokeStyle = cursor.color;
    ctx.globalAlpha = 0.8;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();

    ctx.globalAlpha = 0.95;
    const dpr = ctx.getTransform().a;
    const cached = getCachedPill('timeline', cursor.color, cursor.username, dpr);
    if (cached) {
      ctx.drawImage(cached.canvas, x - cached.width / 2, 1, cached.width, cached.height);
    } else {
      ctx.font = '600 9px "Segoe UI", sans-serif';
      const textW = Math.ceil(ctx.measureText(cursor.username).width);
      const pillW = textW + 8;
      const pillH = 14;
      ctx.fillStyle = cursor.color;
      ctx.beginPath();
      ctx.roundRect(x - pillW / 2, 2, pillW, pillH, 4);
      ctx.fill();
      ctx.fillStyle = '#0b0b11';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(cursor.username, x, 9.5);
    }
    ctx.restore();
  }

  // 3. 远程时间轴光标（x=毫秒时间, y=相对纵坐标 0..1）。
  for (const cursor of source.cursors.values()) {
    if (cursor.clientId === source.selfClientId || cursor.area !== 'timeline') continue;
    if (!isSameLiveDifficulty(source, cursor.difficultyId)) continue;
    if (now - cursor.updatedAt > 15_000) continue;
    if (cursor.renderX < t0 - 500 || cursor.renderX > t1 + 500) continue;
    const sx = toX(cursor.renderX);
    const sy = Math.max(4, Math.min(height - 4, cursor.renderY * height));
    drawCursorWithLabel(ctx, sx, sy, cursor.color, cursor.username);
  }
}

/** 在底部整曲全览条上绘制全部远程成员当前查看的时间点彩线与顶部小圆点。 */
export function drawOverviewLiveOverlay(
  ctx: CanvasRenderingContext2D,
  source: LiveCanvasOverlaySource,
  toX: (timeMs: number) => number,
  width: number,
  height: number,
  now: number,
): void {
  if (!source.active) return;
  for (const cursor of source.cursors.values()) {
    if (cursor.clientId === source.selfClientId) continue;
    const t = estimateRemoteTime(cursor, now);
    const x = toX(t);
    if (!Number.isFinite(x) || x < 0 || x > width) continue;
    ctx.save();
    ctx.strokeStyle = cursor.color;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
    ctx.restore();
  }
}
