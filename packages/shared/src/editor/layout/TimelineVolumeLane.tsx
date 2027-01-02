import { effectiveCanvasDpr, minCanvasFrameIntervalMs, observeCanvasBudget } from '../core/renderBudget';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { TIMELINE_VOLUME_LANE_HEIGHT } from './panelLayout';
import { resolveAlignedTimeRange, timeToX, xToTime } from '../midi/pianoRollGeometry';
import {
  effectiveObjectVolume,
  normalizeVolumeStepPct,
  pickVolumeLaneTargetIds,
  stepVolumeStepPct,
  VOLUME_MIN_PCT,
  VOLUME_STEP_PCT,
  visibleVolumeLaneNodes,
  volumePercentFromLaneY,
} from '../timeline/volumeLaneModel';

const STEP_STORAGE_KEY = 'hsb.editor.volumeLaneStepPct';

function readVolumeStep(): number {
  try {
    return normalizeVolumeStepPct(Number(window.localStorage.getItem(STEP_STORAGE_KEY) ?? VOLUME_STEP_PCT));
  } catch {
    return VOLUME_STEP_PCT;
  }
}

export interface VolumeLaneObject {
  id: string;
  objectId?: string;
  time: number;
  /** 物件自身的 hitSample.volume（0 表示继承生效红/绿线音量）。 */
  volume: number;
  /** 该时刻是否已存在绿线。 */
  hasGreenLine?: boolean;
  selected: boolean;
}

export interface TimelineVolumeLaneProps {
  visible: boolean;
  /** 是否使用紧凑右栏宽度（88px vs 58px），与 TimelineRow 保持 1:1 对齐。 */
  compact: boolean;
  onClose: () => void;
  getVisibleRange: () => { start: number; end: number };
  getCenterTime: () => number;
  getTimelineRect: () => { left: number; width: number } | null;
  getCurrentTime: () => number;
  subscribeViewport: (fn: () => void) => () => void;
  subscribeClock: (fn: () => void) => () => void;
  subscribeData?: (fn: () => void) => () => void;
  /** Nodes sorted by ascending time. */
  getObjects: () => readonly VolumeLaneObject[];
  getInheritedVolume: (time: number) => number;
  onDragBegin: (pointerId?: number) => boolean;
  onSetVolumes: (targets: readonly VolumeLaneObject[], volumePct: number) => void;
  onDragEnd: () => void;
  onDragCancel: () => void;
  cancelSeq?: number;
  onWheelSeek?: (e: WheelEvent) => void;
  /** 外部数据或缩放版本号，用于触发重绘。 */
  viewRev: number;
}

interface LaneReadout {
  x: number;
  y: number;
  pct: number;
  count: number;
}

function syncCanvasSize(canvas: HTMLCanvasElement, rect: DOMRect): { w: number; h: number; dpr: number } | null {
  if (rect.width <= 1 || rect.height <= 1) return null;
  const dpr = effectiveCanvasDpr('volume-lane');
  const pw = Math.max(1, Math.round(rect.width * dpr));
  const ph = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  return { w: rect.width, h: rect.height, dpr };
}

export const TimelineVolumeLane: React.FC<TimelineVolumeLaneProps> = (props) => {
  const { visible, compact, onClose, subscribeViewport, subscribeData, viewRev } = props;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const markerRef = useRef<HTMLDivElement | null>(null);
  const lastMarkerLeftRef = useRef<string | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const [stepPct, setStepPct] = useState(readVolumeStep);
  const stepPctRef = useRef(stepPct);
  const dragPointer = useRef<number | null>(null);
  const activeTargetIdsRef = useRef<Set<string>>(new Set());
  const paintedRangeRef = useRef<{ start: number; end: number } | null>(null);
  const lastDrawAtRef = useRef(-Infinity);
  const drawRafRef = useRef(0);
  const [readout, setReadout] = useState<LaneReadout | null>(null);

  const latestRef = useRef(props);
  useLayoutEffect(() => {
    latestRef.current = props;
  });

  const getRange = useCallback((rect: DOMRect, tlRect: ReturnType<TimelineVolumeLaneProps['getTimelineRect']>) => {
    const cur = latestRef.current;
    const { start, end } = cur.getVisibleRange();
    const visibleDuration = Math.max(1, end - start);
    return resolveAlignedTimeRange(cur.getCenterTime(), visibleDuration, rect, tlRect);
  }, []);

  const draw = useCallback(() => {
    const cur = latestRef.current;
    if (!cur.visible) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const size = syncCanvasSize(canvas, rect);
    const ctx = size ? canvas.getContext('2d') : null;
    if (!size || !ctx) return;

    const tlRect = cur.getTimelineRect();
    const range = getRange(rect, tlRect);
    paintedRangeRef.current = range;
    const { start, end } = range;
    const marker = markerRef.current;
    if (marker) {
      let left = '';
      if (
        tlRect &&
        tlRect.width > 1 &&
        Number.isFinite(tlRect.left) &&
        rect.width > 1 &&
        Number.isFinite(rect.left)
      ) {
        const tlCenterX = tlRect.left + tlRect.width / 2;
        if (
          tlCenterX >= rect.left &&
          tlCenterX <= rect.left + rect.width &&
          Math.abs(tlCenterX - (rect.left + rect.width / 2)) >= 0.01
        ) {
          left = `${tlCenterX - rect.left}px`;
        }
      }
      if (lastMarkerLeftRef.current !== left) {
        marker.style.left = left;
        lastMarkerLeftRef.current = left;
      }
    }
    const objects = cur.getObjects();
    const activeIds = activeTargetIdsRef.current;

    ctx.save();
    ctx.scale(size.dpr, size.dpr);
    ctx.clearRect(0, 0, size.w, size.h);

    // 25% / 50% / 75% 横向参考线，与 MIDI 力度条保持同一视觉语言
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    for (const frac of [0.25, 0.5, 0.75]) {
      const gy = Math.round(size.h * frac) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(size.w, gy);
      ctx.stroke();
    }

    const pad = 8;
    const usable = Math.max(8, size.h - pad * 2);
    const baseY = size.h - pad;

    for (const item of visibleVolumeLaneNodes(objects, start - 40, end + 40)) {
      const x = timeToX(item.time, start, end, size.w);
      const inherited = item.volume > 0 ? 100 : cur.getInheritedVolume(item.time);
      const effPct = effectiveObjectVolume(item.volume, inherited);
      const ratio = Math.max(VOLUME_MIN_PCT, Math.min(100, effPct)) / 100;
      const stemTop = baseY - ratio * usable;
      const hasGreen = Boolean(item.hasGreenLine) || item.volume > 0;
      const isActive = activeIds.has(item.id);

      if (isActive) {
        ctx.strokeStyle = '#ffd1e8';
        ctx.fillStyle = '#ffffff';
      } else if (item.selected) {
        ctx.strokeStyle = '#ffb4d8';
        ctx.fillStyle = '#ffffff';
      } else if (hasGreen) {
        ctx.strokeStyle = 'rgba(255, 102, 171, 0.78)';
        ctx.fillStyle = '#ff7ab8';
      } else {
        ctx.strokeStyle = 'rgba(176, 166, 210, 0.42)';
        ctx.fillStyle = '#9f95c2';
      }

      ctx.lineWidth = isActive ? 3 : 2.5;
      ctx.beginPath();
      ctx.moveTo(x, baseY);
      ctx.lineTo(x, stemTop);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(x, stemTop, isActive ? 4 : 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }, [getRange]);

  const scheduleDraw = useCallback(() => {
    if (!latestRef.current.visible) return;
    if (drawRafRef.current) return;
    const tick = (timestamp: number) => {
      const now = timestamp === 0 && lastDrawAtRef.current >= 0 ? performance.now() : timestamp;
      drawRafRef.current = 0;
      if (!latestRef.current.visible) return;
      if (dragPointer.current === null && now - lastDrawAtRef.current < minCanvasFrameIntervalMs('volume-lane')) {
        drawRafRef.current = requestAnimationFrame(tick);
        return;
      }
      lastDrawAtRef.current = now;
      draw();
    };
    drawRafRef.current = requestAnimationFrame(tick);
  }, [draw]);

  useEffect(() => {
    if (!visible) return;
    scheduleDraw();
  }, [visible, compact, viewRev, scheduleDraw]);

  useEffect(() => {
    if (!visible) return;
    const unsubViewport = subscribeViewport(scheduleDraw);
    const unsubData = subscribeData?.(scheduleDraw);
    return () => {
      unsubViewport();
      unsubData?.();
    };
  }, [visible, subscribeViewport, subscribeData, scheduleDraw]);

  useEffect(() => {
    if (!visible) return;
    const canvas = canvasRef.current;
    const ro = canvas && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleDraw) : null;
    if (canvas && ro) ro.observe(canvas);
    const unsubscribe = observeCanvasBudget(scheduleDraw);
    return () => {
      lastMarkerLeftRef.current = null;
      unsubscribe();
      lastDrawAtRef.current = -Infinity;
      paintedRangeRef.current = null;
      ro?.disconnect();
      if (drawRafRef.current) {
        cancelAnimationFrame(drawRafRef.current);
        drawRafRef.current = 0;
      }
    };
  }, [visible, scheduleDraw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!visible || !canvas) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      latestRef.current.onWheelSeek?.(e);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [visible]);

  useEffect(() => {
    const controls = controlsRef.current;
    if (!visible || !controls) return;
    let accumulated = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.deltaY === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const unit = e.deltaMode === 1 ? 34 : e.deltaMode === 2 ? 100 : 1;
      if (accumulated * e.deltaY < 0) accumulated = 0;
      accumulated += e.deltaY * unit;
      if (Math.abs(accumulated) < 100) return;
      const next = stepVolumeStepPct(stepPctRef.current, accumulated < 0 ? 1 : -1);
      accumulated = 0;
      if (next === stepPctRef.current) return;
      stepPctRef.current = next;
      setStepPct(next);
      try {
        window.localStorage.setItem(STEP_STORAGE_KEY, String(next));
      } catch { /* 禁用存储时仍保留本次会话的步进。 */ }
    };
    controls.addEventListener('wheel', onWheel, { passive: false });
    return () => controls.removeEventListener('wheel', onWheel);
  }, [visible]);

  const applyVolumeAtPointer = (clientX: number, clientY: number, press = false) => {
    const cur = latestRef.current;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return;
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const { start, end } = press && paintedRangeRef.current ? paintedRangeRef.current : getRange(rect, cur.getTimelineRect());
    const msPerPx = (end - start) / rect.width;
    const tolMs = Math.max(12, Math.abs(msPerPx) * 10);
    const targetTime = xToTime(x, start, end, rect.width);
    const visibleItems = cur
      .getObjects()
      .filter((obj) => obj.selected || Math.abs(obj.time - targetTime) <= tolMs)
      .map((obj) => ({ ...obj, inheritedVolume: 100 }));
    const targetIds = pickVolumeLaneTargetIds(visibleItems, targetTime, tolMs);
    const pct = volumePercentFromLaneY(y, rect.height, 8, stepPctRef.current);
    if (targetIds.length === 0) {
      activeTargetIdsRef.current = new Set();
      setReadout(null);
      scheduleDraw();
      return;
    }

    const targetIdSet = new Set(targetIds);
    const targetObjects = visibleItems.filter((item) => targetIdSet.has(item.id));
    activeTargetIdsRef.current = targetIdSet;
    cur.onSetVolumes(targetObjects, pct);
    setReadout({
      x: Math.max(28, Math.min(rect.width - 42, x)),
      y: Math.max(12, Math.min(rect.height - 16, y)),
      pct,
      count: targetIds.length,
    });
    scheduleDraw();
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || dragPointer.current !== null) return;
    e.preventDefault();
    if (!latestRef.current.onDragBegin(e.pointerId)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragPointer.current = e.pointerId;
    applyVolumeAtPointer(e.clientX, e.clientY, true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragPointer.current !== e.pointerId) return;
    applyVolumeAtPointer(e.clientX, e.clientY);
  };

  const finishDrag = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragPointer.current !== e.pointerId) return;
    dragPointer.current = null;
    activeTargetIdsRef.current = new Set();
    setReadout(null);
    latestRef.current.onDragEnd();
    scheduleDraw();
  };

  const cancelDrag = useCallback(() => {
    const pointer = dragPointer.current;
    if (pointer === null) return;
    dragPointer.current = null;
    const canvas = canvasRef.current;
    if (canvas && canvas.hasPointerCapture?.(pointer) !== false) canvas.releasePointerCapture?.(pointer);
    activeTargetIdsRef.current = new Set();
    setReadout(null);
    latestRef.current.onDragCancel();
    if (canvasRef.current) scheduleDraw();
  }, [scheduleDraw]);

  const cancelPointerDrag = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragPointer.current === e.pointerId) cancelDrag();
  };

  useLayoutEffect(() => {
    if (visible) return cancelDrag;
  }, [visible, props.cancelSeq, cancelDrag]);

  if (!visible) return null;

  return (
    <div
      className="editor-timeline-volume-row relative flex shrink-0"
      style={{ height: TIMELINE_VOLUME_LANE_HEIGHT }}
      data-testid="timeline-volume-lane"
      data-motion="none"
    >
      <div className="relative min-w-0 flex-1" role="region" aria-label="时间轴绿线音量调节">
        <canvas
          ref={canvasRef}
          className="block h-full w-full cursor-crosshair touch-none"
          data-testid="timeline-volume-canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={cancelPointerDrag}
          onLostPointerCapture={cancelPointerDrag}
        />
        <div
          ref={markerRef}
          aria-hidden="true"
          data-testid="timeline-volume-centre-marker"
          className="pointer-events-none absolute inset-y-0 left-1/2 w-[1.5px] -translate-x-1/2 bg-[#ff66ab]/70"
        />
        {readout && (
          <div
            className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-full border border-[#ff66ab]/60 bg-[#151322]/95 px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-[#ffd6e9] shadow-md"
            style={{ left: readout.x, top: Math.max(22, readout.y) }}
            data-testid="timeline-volume-readout"
          >
            {readout.count > 1 ? `${readout.pct}% · 已选 ${readout.count}` : `${readout.pct}%`}
          </div>
        )}
      </div>
      <div
        className={`flex shrink-0 flex-col items-center justify-between border-l border-[#28243c] bg-[#101018] py-1.5 ${
          compact ? 'w-[88px]' : 'w-[58px]'
        }`}
        ref={controlsRef}
        data-testid="timeline-volume-controls"
      >
        <div className="flex w-full items-center justify-between px-1.5">
          <span className="text-[10.5px] font-semibold text-zinc-400">音量</span>
          <button
            type="button"
            className="inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded text-zinc-500 transition-colors hover:bg-[#1b192e] hover:text-zinc-100"
            onClick={onClose}
            title="隐藏时间轴音量条（可在「视图 → 时间轴音量」重新开启）"
            aria-label="隐藏时间轴音量条"
            data-testid="timeline-volume-close"
          >
            <X size={11} aria-hidden="true" />
          </button>
        </div>
        <span
          className="text-[9.5px] tabular-nums text-zinc-500"
          data-testid="timeline-volume-step"
          title="按住 Alt + 滚轮上下调整步进（5%–50%，每档 ±5%）"
        >{stepPct}% 步进</span>
      </div>
    </div>
  );
};
