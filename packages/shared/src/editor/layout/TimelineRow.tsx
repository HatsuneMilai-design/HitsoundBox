// 详细时间轴行（2026-10-08 可拆卡片 · 视图）：高度来自布局——「视图 → 时间轴波形」开关，或拖下沿调高度；
// 往上拖过带波形的最小高度继续缩 = 关波形，只留红绿线标签道 + 物件轨（映射见 panelLayout.timelineDrag）。
// 拖动中的高度只在本组件内更新（EditorView 重渲染代价大），松手才回调提交；双击下沿恢复默认。

import { useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { timelineDrag } from './panelLayout';
import { responsiveTimelineHeight } from './responsiveWorkspace';
import { trackPointer } from './pointerDrag';
import { useDeviceAdaptation } from '../../lib/useDeviceAdaptation';

/** 矮于这个高度时右端缩放键改横排。 */
export const TIMELINE_COMPACT_BELOW = 100;
const viewportHeight = () => Math.min(window.innerHeight, window.visualViewport?.height ?? window.innerHeight);
const subscribeViewport = (notify: () => void) => {
  window.addEventListener('resize', notify);
  window.visualViewport?.addEventListener('resize', notify);
  return () => { window.removeEventListener('resize', notify); window.visualViewport?.removeEventListener('resize', notify); };
};

export interface TimelineRowProps {
  /** 已提交的高度（timelineHeight(layout)）。 */
  height: number;
  /** 松手：波形开关 + 带波形时的高度。 */
  onCommit: (r: { waveform: boolean; height: number }) => void;
  /** 拖动中实时切换画布的波形（画布每帧读取）。 */
  onLiveWaveform?: (visible: boolean) => void;
  /** 双击下沿：恢复默认高度并打开波形。 */
  onReset: () => void;
  /** 行内容（时间轴画布 + 右端控件）；compact = 矮行排版。 */
  children: (compact: boolean) => ReactNode;
}

export function TimelineRow(props: TimelineRowProps) {
  const [live, setLive] = useState<{ waveform: boolean; height: number } | null>(null);
  const adaptDevice = useDeviceAdaptation();
  const screenHeight = useSyncExternalStore(subscribeViewport, viewportHeight);
  const height = responsiveTimelineHeight(live?.height ?? props.height, screenHeight, adaptDevice);

  const onDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const y0 = e.clientY;
    const h0 = height;
    let last = timelineDrag(h0);
    trackPointer(
      (ev) => {
        last = timelineDrag(h0 + (ev.clientY - y0));
        setLive(last);
        props.onLiveWaveform?.(last.waveform);
      },
      () => {
        setLive(null);
        props.onCommit(last);
      },
      'row-resize',
    );
  };

  return (
    <div className="editor-timeline-row relative flex shrink-0 border-b border-[#28243c]" style={{ height }} data-testid="timeline-row">
      {props.children(height < TIMELINE_COMPACT_BELOW)}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="调整时间轴高度"
        className="group absolute inset-x-0 -bottom-1 z-20 h-2 cursor-row-resize touch-none"
        onPointerDown={onDown}
        onDoubleClick={props.onReset}
        title="拖动调整时间轴高度（往上拖到底 = 关波形）· 双击恢复默认"
        data-testid="timeline-resize"
      >
        <div className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 transition-colors group-hover:bg-[#ff66ab]/60" />
      </div>
    </div>
  );
}
