// 底栏（2026-10-08 可拆卡片 · 视图 → 底栏自动收起）：
// - 关闭自动收起：完整底栏照常占一行；
// - 开启：底栏收成 12px 细条（当前时间 + 整曲进度线），鼠标靠近编辑器底部时完整底栏从下往上滑出、
//   电脑沿用浮出（编辑区大小不变）；手机／平板展开占空间，可点细条展开或按钮收起。
// 完整底栏始终挂载（整曲全览画布挂在里面），两种模式只换外层定位类，不重建子树。展开判定见
// panelLayout.footerReveal；只在展开 / 收起切换时重渲染本组件。

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { formatTime } from '../core/formatTime';
import type { ValueStore } from '../core/valueStore';
import { footerReveal } from './panelLayout';
import { useDeviceAdaptation } from '../../lib/useDeviceAdaptation';

export interface FooterDockProps {
  autoHide: boolean;
  /** 书签讨论打开时保持其全览条锚点可见。 */
  keepOpen?: boolean;
  /** 播放头时间（收起时细条显示）。 */
  time: ValueStore<number>;
  trackDuration: number;
  /** 与全览画布、水滴头像一致的有效总长（综合音轨、末物件与书签），未传时回退 trackDuration。 */
  overviewLength?: number;
  /** 完整底栏内容。 */
  children: ReactNode;
}

const LIVE_PIN_SELECTOR = '.live-overview-pin-anchor, .live-overview-pin-popover';

/** 收起时的细条：当前时间 + 与实际全览条精确对齐的整曲进度线（自己订阅时间 store，播放中只有它重渲染）。 */
function CollapsedProgress(props: {
  time: ValueStore<number>;
  duration: number;
  overviewSpan: { left: number; width: number } | null;
}) {
  const t = useSyncExternalStore(props.time.subscribe, props.time.get);
  const frac = props.duration > 0 ? Math.min(1, Math.max(0, t / props.duration)) : 0;
  if (props.overviewSpan) {
    const { left, width } = props.overviewSpan;
    return (
      <div className="pointer-events-none absolute inset-0" data-testid="footer-collapsed">
        {left >= 44 && (
          <span
            className="absolute top-1/2 -translate-y-1/2 font-mono text-[9px] leading-none text-zinc-500"
            style={{ right: `calc(100% - ${Math.max(0, left - 8)}px)` }}
          >
            {formatTime(t)}
          </span>
        )}
        <div
          className="absolute top-1/2 h-0.5 -translate-y-1/2 rounded-full bg-[#28243c]"
          style={{ left: `${left}px`, width: `${width}px` }}
          data-testid="footer-collapsed-track"
        >
          <div className="absolute inset-y-0 left-0 rounded-full bg-[#ff66ab]" style={{ width: `${frac * 100}%` }} />
        </div>
      </div>
    );
  }
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center gap-2 px-3" data-testid="footer-collapsed">
      <span className="shrink-0 font-mono text-[9px] leading-none text-zinc-500">{formatTime(t)}</span>
      <div className="relative h-0.5 min-w-0 flex-1 rounded-full bg-[#28243c]" data-testid="footer-collapsed-track">
        <div className="absolute inset-y-0 left-0 rounded-full bg-[#ff66ab]" style={{ width: `${frac * 100}%` }} />
      </div>
    </div>
  );
}

export function FooterDock(props: FooterDockProps) {
  const adaptDevice = useDeviceAdaptation();
  const stripRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [revealed, setRevealed] = useState(false);
  const [overviewSpan, setOverviewSpan] = useState<{ left: number; width: number } | null>(null);

  useEffect(() => {
    if (!props.autoHide) return;
    const strip = stripRef.current;
    const panel = panelRef.current;
    if (!strip || !panel) return;
    const measure = () => {
      const overview = panel.querySelector<HTMLElement>('[data-testid="overview-host"]');
      if (!overview) {
        setOverviewSpan((prev) => (prev === null ? prev : null));
        return;
      }
      const stripRect = strip.getBoundingClientRect();
      const ovRect = overview.getBoundingClientRect();
      const left = Math.round((ovRect.left - stripRect.left) * 2) / 2;
      const width = Math.round(ovRect.width * 2) / 2;
      if (width <= 0) return;
      setOverviewSpan((prev) => (prev && prev.left === left && prev.width === width ? prev : { left, width }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(strip);
    ro.observe(panel);
    const overview = panel.querySelector<HTMLElement>('[data-testid="overview-host"]');
    if (overview) ro.observe(overview);
    return () => ro.disconnect();
  }, [props.autoHide, adaptDevice]);

  useEffect(() => {
    if (!props.autoHide) return;
    const onMove = (e: PointerEvent) => {
      const strip = stripRef.current?.getBoundingClientRect();
      const panelH = panelRef.current?.offsetHeight;
      if (!strip || panelH === undefined) return;
      // 鼠标停留在直播水滴头像或其气泡上时：收起态不误触呼出底栏，展开态保持展开。
      const onLivePin = e.target instanceof Element && e.target.closest(LIVE_PIN_SELECTOR) !== null;
      setRevealed((r) => {
        if (onLivePin) return r;
        return footerReveal(
          r,
          { x: e.clientX, y: e.clientY },
          // 上沿按「完全展开后」的位置算（offsetHeight 不受滑入动画的位移影响，滑入途中往上移不会提前收起）
          { bottom: strip.bottom, left: strip.left, right: strip.right, panelTop: strip.bottom - panelH },
        );
      });
    };
    window.addEventListener('pointermove', onMove);
    return () => window.removeEventListener('pointermove', onMove);
  }, [props.autoHide]);

  const expanded = revealed || !!props.keepOpen;
  const hidden = props.autoHide && !expanded;
  const collapsedDuration = props.overviewLength !== undefined ? props.overviewLength : props.trackDuration;
  return (
    <div
      ref={stripRef}
      className={adaptDevice ? `editor-footer-dock relative shrink-0 ${props.autoHide ? 'border-t border-[#28243c] bg-[#0d0b15]' : ''} ${hidden ? 'h-3' : ''}` : props.autoHide ? 'relative h-3 shrink-0 border-t border-[#28243c] bg-[#0d0b15]' : 'relative shrink-0'}
      data-testid="footer-dock"
      data-autohide={props.autoHide ? '' : undefined}
      data-revealed={props.autoHide && expanded ? '' : undefined}
    >
      {props.autoHide && <CollapsedProgress time={props.time} duration={collapsedDuration} overviewSpan={overviewSpan} />}
      {adaptDevice && props.autoHide && hidden && <button type="button" className="editor-footer-reveal absolute inset-0 z-10 w-full cursor-pointer" aria-label="展开播放控制" onClick={() => setRevealed(true)} data-testid="footer-reveal-button" />}
      {adaptDevice && props.autoHide && expanded && !props.keepOpen && <button type="button" className="absolute right-1 top-1 z-10 h-11 w-11 rounded text-xs text-zinc-400 hover:bg-[#28243c]" aria-label="收起播放控制" onClick={() => setRevealed(false)} data-testid="footer-collapse-button">收起</button>}
      <div
        ref={panelRef}
        inert={adaptDevice && hidden}
        className={
          adaptDevice ? hidden ? 'pointer-events-none absolute inset-x-0 bottom-0 z-40 translate-y-full' : 'relative'
            : props.autoHide ? `absolute inset-x-0 bottom-0 z-40 transition-[translate,box-shadow] duration-200 ease-out ${hidden ? 'pointer-events-none translate-y-full shadow-none' : 'translate-y-0 shadow-[0_-10px_28px_rgba(0,0,0,0.55)]'}` : undefined
        }
      >
        {props.children}
      </div>
    </div>
  );
}
