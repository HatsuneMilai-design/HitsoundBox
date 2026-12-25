// 可停靠 / 浮出的面板工作区（2026-10-08 用户需求，布局模型见 panelLayout.ts）：
// - 左右侧栏：同侧面板上下堆叠，分隔线调比例，侧栏外缘拖宽；侧栏没面板时整个消失，中央区占满；
// - 拖卡片标题条：停靠 → 浮窗；浮窗随意拖动、拖边 / 角改大小；拖近左右边缘出现吸附提示（高亮条 +
//   插入位置线，无文字），松手停靠；
// - 每块卡片可单独关闭，从「视图」菜单重新打开。
// 面板内容常驻挂载在各自的宿主节点里（portal），停靠 / 浮出 / 关闭只是把宿主节点挪到不同槽位——
// 搜索词、展开的目录等内部状态不丢。拖动过程中的位置 / 尺寸只在本组件里更新，松手才派发给 EditorView。

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { PanelHeader as CardHeader } from '../ui/PanelHeader';
import { workspacePresentation } from './responsiveWorkspace';
import { TUTORIAL_FOCUS_EVENT, tutorialPanelsOf, type TutorialFocusDetail } from '../../lib/tutorial';
import { useDeviceAdaptation } from '../../lib/useDeviceAdaptation';
import {
  DEFAULT_LAYOUT,
  PANEL_IDS,
  PANEL_TITLES,
  SIDE_WIDTH,
  clampRect,
  dividerWeights,
  dockFlexWeights,
  resizeRect,
  snapTarget,
  type DockSide,
  type EditorLayout,
  type LayoutAction,
  type PanelId,
  type Rect,
  type ResizeEdges,
  type Size,
  type StackItem,
} from './panelLayout';
import { trackPointer as track } from './pointerDrag';

export interface DockWorkspaceProps {
  layout: EditorLayout;
  dispatch: (a: LayoutAction) => void;
  /** 面板内容（常驻挂载）。 */
  panels: Record<PanelId, ReactNode>;
  /** 卡片主体额外的 data-* 属性（如音效库的 data-sound-library）。 */
  bodyAttrs?: Partial<Record<PanelId, Record<string, string>>>;
  /** Explicit commands such as locating a missing sample must reveal the corresponding compact tab. */
  focusPanel?: { id: PanelId; serial: number } | null;
  startPanelDragRef?: { current: ((id: PanelId, clientX: number, clientY: number) => void) | null };
  /** 中央区（工具竖排 + 编辑区）。 */
  children: ReactNode;
}

/** 吸附目标 + 该侧当前堆叠（插入位置线用；拖动时采样，渲染期不读 DOM）。 */
type Snap = { side: DockSide; index: number; items: StackItem[] } | null;
type Session =
  | { kind: 'pending'; id: PanelId; x0: number; y0: number; card: Rect }
  | { kind: 'move'; id: PanelId; offX: number; offY: number; rect: Rect; snap: Snap }
  | { kind: 'resize'; id: PanelId; start: Rect; edges: ResizeEdges; x0: number; y0: number; rect: Rect }
  | { kind: 'divider'; ids: [PanelId, PanelId]; y0: number; heights: [number, number]; weights: [number, number]; live: [number, number] }
  | { kind: 'width'; side: DockSide; x0: number; w0: number; live: number };

/** 停靠卡片拖出多远才算「拖出来」。 */
const UNDOCK_PX = 6;
/** 拖出时浮窗最高（侧栏里很高的面板拖出来不至于铺满）。 */
const UNDOCK_MAX_H = 560;

const RESIZE_HANDLES: { edges: ResizeEdges; cls: string; cursor: string }[] = [
  { edges: { l: true }, cls: 'inset-y-2 -left-1 w-2', cursor: 'ew-resize' },
  { edges: { r: true }, cls: 'inset-y-2 -right-1 w-2', cursor: 'ew-resize' },
  { edges: { t: true }, cls: 'inset-x-2 -top-1 h-2', cursor: 'ns-resize' },
  { edges: { b: true }, cls: 'inset-x-2 -bottom-1 h-2', cursor: 'ns-resize' },
  { edges: { l: true, t: true }, cls: '-left-1 -top-1 h-3 w-3', cursor: 'nwse-resize' },
  { edges: { r: true, b: true }, cls: '-bottom-1 -right-1 h-3 w-3', cursor: 'nwse-resize' },
  { edges: { r: true, t: true }, cls: '-right-1 -top-1 h-3 w-3', cursor: 'nesw-resize' },
  { edges: { l: true, b: true }, cls: '-bottom-1 -left-1 h-3 w-3', cursor: 'nesw-resize' },
];

/** 面板内容的常驻宿主节点（组件挂载时建一次）。 */
function createHost(id: PanelId): HTMLElement {
  const el = document.createElement('div');
  el.className = 'flex min-h-0 flex-1 flex-col';
  el.dataset.panelHost = id;
  return el;
}

/** 把常驻宿主节点挂进当前槽位（卸载时摘下，留给下一个槽位）。 */
function PanelSlot({ host }: { host: HTMLElement }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.appendChild(host);
    return () => {
      if (host.parentNode === el) el.removeChild(host);
    };
  }, [host]);
  return <div ref={ref} className="absolute inset-0 flex flex-col" />;
}

interface DockColumnProps {
  side: DockSide;
  ids: readonly PanelId[];
  width: number;
  weightOf: (id: PanelId) => number;
  hosts: Record<PanelId, HTMLElement>;
  bodyAttrs?: Partial<Record<PanelId, Record<string, string>>>;
  onHeaderDown: (id: PanelId, floating: boolean, e: ReactPointerEvent) => void;
  onDividerDown: (a: PanelId, b: PanelId, e: ReactPointerEvent) => void;
  onWidthDown: (side: DockSide, e: ReactPointerEvent) => void;
  dispatch: (a: LayoutAction) => void;
}

function DockColumn({
  side,
  ids,
  width,
  weightOf,
  hosts,
  bodyAttrs,
  onHeaderDown,
  onDividerDown,
  onWidthDown,
  dispatch,
}: DockColumnProps) {
  if (ids.length === 0) return null;
  const flexWeights = dockFlexWeights(ids, weightOf);
  const col = (
    <div
      key={`col-${side}`}
      className={`flex shrink-0 flex-col bg-[#101018] ${side === 'left' ? 'border-r' : 'border-l'} border-[#28243c]`}
      style={{ width }}
      data-dock-side={side}
      data-testid={`dock-${side}`}
    >
      {ids.map((id, i) => (
        <div key={id} className="contents">
          {i > 0 && (
            <div
              role="separator"
              aria-orientation="horizontal"
              className="group relative h-1.5 shrink-0 cursor-row-resize touch-none"
              onPointerDown={(e) => onDividerDown(ids[i - 1], id, e)}
              title="拖动调整上下比例"
              data-testid={`dock-divider-${side}-${i}`}
            >
              <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-[#28243c] transition-colors group-hover:bg-[#ff66ab]/70" />
            </div>
          )}
          <section
            className="flex min-h-0 flex-col"
            style={{ flex: `${flexWeights[i]} 1 0px` }}
            data-panel-slot={id}
            data-panel-card={id}
            data-testid={`panel-card-${id}`}
          >
            <CardHeader id={id} onPointerDown={(e) => onHeaderDown(id, false, e)} onClose={() => dispatch({ type: 'close', id })} />
            <div className="relative min-h-0 flex-1" data-wheel-scroll {...bodyAttrs?.[id]}>
              <PanelSlot host={hosts[id]} />
            </div>
          </section>
        </div>
      ))}
    </div>
  );
  const handle = (
    <div
      key={`handle-${side}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="调整侧栏宽度"
      className="group relative w-1.5 shrink-0 cursor-col-resize touch-none"
      onPointerDown={(e) => onWidthDown(side, e)}
      onDoubleClick={() => dispatch({ type: 'sideWidth', side, width: DEFAULT_LAYOUT.sideWidth[side] })}
      title="拖动调整宽度 · 双击恢复默认"
      data-testid={`dock-width-${side}`}
    >
      <div className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-[#28243c] transition-colors group-hover:bg-[#ff66ab]/70" />
    </div>
  );
  return side === 'left' ? (
    <>
      {col}
      {handle}
    </>
  ) : (
    <>
      {handle}
      {col}
    </>
  );
}

export function DockWorkspace(props: DockWorkspaceProps) {
  const adaptDevice = useDeviceAdaptation();
  const { layout, dispatch, focusPanel, startPanelDragRef } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Size>({ width: 0, height: 0 });
  const [session, setSessionState] = useState<Session | null>(null);
  const [activePanel, setActivePanel] = useState<PanelId>('hitsound');
  const [panelsCollapsed, setPanelsCollapsed] = useState(false);
  const [lastFocus, setLastFocus] = useState(focusPanel);
  if (focusPanel !== lastFocus) {
    setLastFocus(focusPanel);
    if (focusPanel) { setActivePanel(focusPanel.id); setPanelsCollapsed(false); }
  }
  const sessionRef = useRef<Session | null>(null);
  const dragCancelRef = useRef<(() => void) | null>(null);
  const setSession = (s: Session | null) => {
    sessionRef.current = s;
    setSessionState(s);
  };
  useEffect(() => () => {
    sessionRef.current = null;
    dragCancelRef.current?.();
    dragCancelRef.current = null;
  }, []);
  const startTrack = (
    onMove: (e: PointerEvent) => void,
    onEnd: (e: PointerEvent | null) => void,
    cursor: string,
  ) => {
    dragCancelRef.current?.();
    const cancel = track(
      onMove,
      (ev) => {
        if (dragCancelRef.current === cancel) dragCancelRef.current = null;
        onEnd(ev);
      },
      cursor,
    );
    dragCancelRef.current = cancel;
  };
  const [hosts] = useState<Record<PanelId, HTMLElement>>(() => ({
    sounds: createHost('sounds'),
    hitsound: createHost('hitsound'),
    samples: createHost('samples'),
    timing: createHost('timing'),
    queue: createHost('queue'),
    review: createHost('review'),
  }));

  useEffect(() => {
    const focus = (event: Event) => {
      const targets = (event as CustomEvent<TutorialFocusDetail>).detail?.targets ?? [];
      const id = tutorialPanelsOf(targets)[0] ?? null;
      if (id) { setActivePanel(id); setPanelsCollapsed(false); }
    };
    window.addEventListener(TUTORIAL_FOCUS_EVENT, focus);
    return () => window.removeEventListener(TUTORIAL_FOCUS_EVENT, focus);
  }, []);

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** 指针相对工作区的坐标。 */
  const local = (e: { clientX: number; clientY: number }) => {
    const el = rootRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const relRect = (el: Element): Rect | null => {
    const root = rootRef.current;
    if (!root) return null;
    const r = root.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    return { x: b.left - r.left, y: b.top - r.top, w: b.width, h: b.height };
  };
  /** 当前停靠堆叠的上下边（吸附插入位置用）。 */
  const stacks = (): Record<DockSide, StackItem[]> => {
    const out: Record<DockSide, StackItem[]> = { left: [], right: [] };
    for (const side of ['left', 'right'] as const) {
      rootRef.current?.querySelectorAll(`[data-dock-side="${side}"] [data-panel-slot]`).forEach((el) => {
        const r = relRect(el);
        if (!r) return;
        out[side].push({ id: (el as HTMLElement).dataset.panelSlot as PanelId, top: r.y, bottom: r.y + r.h });
      });
    }
    return out;
  };
  const sizeNow = (): Size => ({
    width: rootRef.current?.clientWidth ?? 0,
    height: rootRef.current?.clientHeight ?? 0,
  });
  const slotHeight = (id: PanelId): number | null =>
    rootRef.current?.querySelector(`[data-panel-slot="${id}"]`)?.getBoundingClientRect().height ?? null;

  // ---- 标题条：拖出 / 移动 / 吸附停靠 ----
  const onHeaderDown = (id: PanelId, floating: boolean, e: ReactPointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest('button')) return;
    const p = local(e);
    const cardEl = (e.currentTarget as Element).closest('[data-panel-card]');
    const card = cardEl ? relRect(cardEl) : null;
    if (!p || !card) return;
    e.preventDefault();
    if (floating) {
      dispatch({ type: 'raise', id });
      setSession({ kind: 'move', id, offX: p.x - card.x, offY: p.y - card.y, rect: card, snap: null });
    } else {
      setSession({ kind: 'pending', id, x0: p.x, y0: p.y, card });
    }
    startTrack(
      (ev) => {
        const s = sessionRef.current;
        if (!s) return;
        const q = local(ev);
        if (!q) return;
        if (s.kind === 'pending') {
          if (Math.hypot(q.x - s.x0, q.y - s.y0) < UNDOCK_PX) return;
          const w = Math.max(s.card.w, 240);
          const h = Math.min(Math.max(s.card.h, 200), UNDOCK_MAX_H);
          const offX = Math.min(s.x0 - s.card.x, w - 40);
          const offY = s.y0 - s.card.y;
          const rect = { x: q.x - offX, y: q.y - offY, w, h };
          setActivePanel(s.id);
          dispatch({ type: 'float', id: s.id, rect, container: sizeNow() });
          setSession({ kind: 'move', id: s.id, offX, offY, rect, snap: null });
          return;
        }
        if (s.kind !== 'move') return;
        const rect = { ...s.rect, x: q.x - s.offX, y: q.y - s.offY };
        const st = stacks();
        const t = snapTarget(q, sizeNow(), st);
        setSession({ ...s, rect, snap: t ? { ...t, items: st[t.side] } : null });
      },
      () => {
        const s = sessionRef.current;
        if (!s) return;
        setSession(null);
        if (s.kind !== 'move') return;
        if (s.snap) dispatch({ type: 'dock', id: s.id, side: s.snap.side, index: s.snap.index });
        else dispatch({ type: 'float', id: s.id, rect: s.rect, container: sizeNow() });
      },
      'grabbing',
    );
  };

  useLayoutEffect(() => {
    if (!startPanelDragRef) return;
    startPanelDragRef.current = (id: PanelId, clientX: number, clientY: number) => {
      const p = local({ clientX, clientY });
      if (!p) return;
      const base = layout.floatRects[id] ?? DEFAULT_LAYOUT.floatRects[id];
      const w = base.w;
      const h = base.h;
      const offX = Math.round(w / 2);
      const offY = 16;
      const rect = { x: p.x - offX, y: p.y - offY, w, h };
      setActivePanel(id);
      dispatch({ type: 'float', id, rect, container: sizeNow() });
      setSession({ kind: 'move', id, offX, offY, rect, snap: null });
      startTrack(
        (ev) => {
          const s = sessionRef.current;
          if (!s || s.kind !== 'move') return;
          const q = local(ev);
          if (!q) return;
          const nextRect = { ...s.rect, x: q.x - s.offX, y: q.y - s.offY };
          const st = stacks();
          const t = snapTarget(q, sizeNow(), st);
          setSession({ ...s, rect: nextRect, snap: t ? { ...t, items: st[t.side] } : null });
        },
        () => {
          const s = sessionRef.current;
          if (!s) return;
          setSession(null);
          if (s.kind !== 'move') return;
          if (s.snap) dispatch({ type: 'dock', id: s.id, side: s.snap.side, index: s.snap.index });
          else dispatch({ type: 'float', id: s.id, rect: s.rect, container: sizeNow() });
        },
        'grabbing',
      );
    };
    return () => {
      startPanelDragRef.current = null;
    };
  });

  // ---- 浮窗拖边 / 角改大小 ----
  const onResizeDown = (id: PanelId, edges: ResizeEdges, cursor: string, e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    const p = local(e);
    const cardEl = (e.currentTarget as Element).closest('[data-panel-card]');
    const start = cardEl ? relRect(cardEl) : null;
    if (!p || !start) return;
    e.preventDefault();
    e.stopPropagation();
    dispatch({ type: 'raise', id });
    setSession({ kind: 'resize', id, start, edges, x0: p.x, y0: p.y, rect: start });
    startTrack(
      (ev) => {
        const s = sessionRef.current;
        if (s?.kind !== 'resize') return;
        const q = local(ev);
        if (!q) return;
        setSession({ ...s, rect: resizeRect(s.start, s.edges, q.x - s.x0, q.y - s.y0, sizeNow()) });
      },
      () => {
        const s = sessionRef.current;
        if (!s) return;
        setSession(null);
        if (s.kind === 'resize') dispatch({ type: 'float', id: s.id, rect: s.rect, container: sizeNow() });
      },
      cursor,
    );
  };

  // ---- 同侧分隔线 ----
  const onDividerDown = (a: PanelId, b: PanelId, e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    const p = local(e);
    const heightA = slotHeight(a);
    const heightB = slotHeight(b);
    if (!p || heightA === null || heightB === null) return;
    e.preventDefault();
    const weights: [number, number] = [layout.weights[a], layout.weights[b]];
    setSession({
      kind: 'divider',
      ids: [a, b],
      y0: p.y,
      heights: [heightA, heightB],
      weights,
      live: weights,
    });
    startTrack(
      (ev) => {
        const s = sessionRef.current;
        if (s?.kind !== 'divider') return;
        const q = local(ev);
        if (!q) return;
        setSession({ ...s, live: dividerWeights({ weights: s.weights, heights: s.heights, delta: q.y - s.y0 }) });
      },
      () => {
        const s = sessionRef.current;
        if (!s) return;
        setSession(null);
        if (s.kind === 'divider') dispatch({ type: 'setWeights', ids: s.ids, weights: s.live });
      },
      'row-resize',
    );
  };

  // ---- 侧栏宽度 ----
  const onWidthDown = (side: DockSide, e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    const p = local(e);
    if (!p) return;
    e.preventDefault();
    setSession({ kind: 'width', side, x0: p.x, w0: layout.sideWidth[side], live: layout.sideWidth[side] });
    startTrack(
      (ev) => {
        const s = sessionRef.current;
        if (s?.kind !== 'width') return;
        const q = local(ev);
        if (!q) return;
        const dx = q.x - s.x0;
        const w = s.w0 + (s.side === 'left' ? dx : -dx);
        setSession({ ...s, live: Math.min(SIDE_WIDTH.max, Math.max(SIDE_WIDTH.min, w)) });
      },
      () => {
        const s = sessionRef.current;
        if (!s) return;
        setSession(null);
        if (s.kind === 'width') dispatch({ type: 'sideWidth', side: s.side, width: s.live });
      },
      'col-resize',
    );
  };

  const widthOf = (side: DockSide) =>
    session?.kind === 'width' && session.side === side ? session.live : layout.sideWidth[side];
  const weightOf = (id: PanelId) =>
    session?.kind === 'divider' && session.ids.includes(id) ? session.live[session.ids.indexOf(id)] : layout.weights[id];
  const floatRectOf = (id: PanelId): Rect =>
    (session?.kind === 'move' || session?.kind === 'resize') && session.id === id
      ? session.kind === 'move'
        ? clampRect(session.rect, box)
        : session.rect
      : clampRect(layout.floatRects[id], box);
  const snap = session?.kind === 'move' ? session.snap : null;
  const mobileCompact = adaptDevice || (box.width > 0 && box.width < 600);
  const presentation = workspacePresentation(layout, box, { left: widthOf('left'), right: widthOf('right') }, layout.floating.map(floatRectOf), mobileCompact);
  const compact = presentation.mode !== 'desktop';
  const selectedPanel = presentation.open.includes(activePanel) ? activePanel : presentation.open[0];

  const body = (id: PanelId) => (
    <div className="relative min-h-0 flex-1" data-wheel-scroll {...props.bodyAttrs?.[id]}>
      <PanelSlot host={hosts[id]} />
    </div>
  );

  /** 吸附提示：目标侧栏位置的高亮条 + 插入位置线（无文字）。 */
  const snapHint = () => {
    if (!snap) return null;
    const items = snap.items;
    const lineY =
      items.length === 0
        ? null
        : snap.index >= items.length
          ? items[items.length - 1].bottom
          : snap.index === 0
            ? items[0].top
            : items[snap.index].top;
    return (
      <div
        key={`snap-${snap.side}`}
        className={`pointer-events-none absolute inset-y-0 z-20 animate-in fade-in-0 duration-200 ${
          snap.side === 'left' ? 'left-0 slide-in-from-left-6' : 'right-0 slide-in-from-right-6'
        }`}
        style={{ width: layout.docks[snap.side].length > 0 ? widthOf(snap.side) : DEFAULT_LAYOUT.sideWidth[snap.side] }}
        data-testid="dock-snap-hint"
        data-side={snap.side}
        data-index={snap.index}
      >
        <div className="absolute inset-1 rounded-lg border-2 border-[#ff66ab]/70 bg-[#ff66ab]/12 shadow-[0_0_28px_rgba(255,102,171,0.35)]" />
        {lineY !== null && (
          <div
            className="absolute inset-x-3 h-1 -translate-y-1/2 animate-pulse rounded-full bg-[#ff66ab] shadow-[0_0_10px_#ff66ab]"
            style={{ top: Math.min(Math.max(lineY, 6), box.height - 6) }}
          />
        )}
      </div>
    );
  };

  return (
    <div ref={rootRef} className={mobileCompact ? `editor-workspace relative flex min-h-0 min-w-0 flex-1 ${presentation.mode === 'stack' ? 'flex-col' : ''}` : 'relative flex min-h-0 flex-1'} data-testid="dock-workspace" data-layout={presentation.mode}>
      {!compact && (
        <DockColumn
          side="left"
          ids={layout.docks.left}
          width={widthOf('left')}
          weightOf={weightOf}
          hosts={hosts}
          bodyAttrs={props.bodyAttrs}
          onHeaderDown={onHeaderDown}
          onDividerDown={onDividerDown}
          onWidthDown={onWidthDown}
          dispatch={dispatch}
        />
      )}
      <div key="center" className={mobileCompact ? 'relative min-h-0 min-w-0 flex-1' : 'relative flex min-w-0 flex-1'} style={presentation.mode === 'stack' && selectedPanel && !panelsCollapsed ? { flex: `0 0 ${presentation.stageHeight}px` } : undefined} data-testid="editor-stage">
        {mobileCompact ? <div className="absolute flex" style={compact ? { inset: 0 } : { left: presentation.safe.x, top: presentation.safe.y, width: presentation.safe.w, height: presentation.safe.h }}>
          {props.children}
        </div> : props.children}
      </div>
      {!compact && (
        <DockColumn
          side="right"
          ids={layout.docks.right}
          width={widthOf('right')}
          weightOf={weightOf}
          hosts={hosts}
          bodyAttrs={props.bodyAttrs}
          onHeaderDown={onHeaderDown}
          onDividerDown={onDividerDown}
          onWidthDown={onWidthDown}
          dispatch={dispatch}
        />
      )}
      {!compact && snapHint()}
      {compact && selectedPanel && (
        <aside key="compact-panels" className="editor-compact-panels flex min-h-0 min-w-0 shrink-0 flex-col border-[#28243c] bg-[#101018]" style={presentation.mode === 'split' ? { width: panelsCollapsed ? 44 : presentation.panelWidth, borderLeftWidth: 1 } : { flex: panelsCollapsed ? '0 0 44px' : '1 1 0', borderTopWidth: 1 }} data-testid="compact-panels" data-collapsed={panelsCollapsed ? '' : undefined}>
          <div className={`flex shrink-0 ${presentation.mode === 'split' && panelsCollapsed ? 'flex-col' : ''}`} role="tablist" aria-label="编辑面板">
            {!panelsCollapsed && presentation.open.map((id) => (
              <button key={id} type="button" role="tab" id={`compact-tab-${id}`} aria-selected={selectedPanel === id} aria-controls={`compact-panel-${id}`} tabIndex={selectedPanel === id ? 0 : -1} className={`min-h-11 min-w-0 flex-1 truncate border-b-2 px-1 text-[11px] transition-colors ${selectedPanel === id ? 'border-[#ff66ab] bg-[#ff66ab]/8 text-[#ff91c5]' : 'border-transparent text-zinc-400 hover:bg-[#28243c] hover:text-white'}`} onClick={() => setActivePanel(id)} onKeyDown={(event) => {
                const ids = presentation.open;
                const index = ids.indexOf(id);
                const next = event.key === 'Home' ? ids[0] : event.key === 'End' ? ids.at(-1) : event.key === 'ArrowRight' ? ids[(index + 1) % ids.length] : event.key === 'ArrowLeft' ? ids[(index + ids.length - 1) % ids.length] : null;
                if (!next) return;
                event.preventDefault(); event.stopPropagation(); setActivePanel(next);
                document.getElementById(`compact-tab-${next}`)?.focus();
              }} data-testid={`compact-tab-${id}`}>{PANEL_TITLES[id]}</button>
            ))}
            <button type="button" className="flex h-11 w-11 shrink-0 items-center justify-center text-zinc-400 hover:bg-[#28243c] hover:text-white" aria-label={panelsCollapsed ? '展开编辑面板' : '收起编辑面板'} title={panelsCollapsed ? '展开编辑面板' : '收起编辑面板'} aria-expanded={!panelsCollapsed} onClick={() => setPanelsCollapsed((v) => !v)} data-testid="compact-panels-toggle">{panelsCollapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</button>
          </div>
          {!panelsCollapsed && <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" role="tabpanel" id={`compact-panel-${selectedPanel}`} aria-labelledby={`compact-tab-${selectedPanel}`} data-panel-card={selectedPanel} data-testid={`panel-card-${selectedPanel}`}>
            {box.width >= 1100 && box.height >= 340 && <CardHeader id={selectedPanel} onPointerDown={(e) => onHeaderDown(selectedPanel, layout.floating.includes(selectedPanel), e)} onClose={() => dispatch({ type: 'close', id: selectedPanel })} />}
            {body(selectedPanel)}
          </section>}
        </aside>
      )}
      {!compact && layout.floating.map((id, z) => {
        const r = floatRectOf(id);
        const dragging = session?.kind === 'move' && session.id === id;
        return (
          <section
            key={id}
            className={`absolute flex flex-col rounded-lg border bg-[#101018] shadow-2xl shadow-black/70 transition-[opacity,border-color] ${
              dragging && snap ? 'border-[#ff66ab]/60 opacity-70' : 'border-[#2f2c49]'
            }`}
            style={{ left: r.x, top: r.y, width: r.w, height: r.h, zIndex: 30 + z }}
            onPointerDown={() => dispatch({ type: 'raise', id })}
            data-panel-card={id}
            data-floating=""
            data-testid={`panel-card-${id}`}
          >
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg">
              <CardHeader id={id} onPointerDown={(e) => onHeaderDown(id, true, e)} onClose={() => dispatch({ type: 'close', id })} />
              {body(id)}
            </div>
            {RESIZE_HANDLES.map((h) => (
              <div
                key={h.cls}
                className={`absolute touch-none cursor-${h.cursor} ${h.cls}`}
                style={{ cursor: h.cursor }}
                onPointerDown={(e) => onResizeDown(id, h.edges, h.cursor, e)}
              />
            ))}
          </section>
        );
      })}
      {PANEL_IDS.map((id) => createPortal(props.panels[id], hosts[id], `panel-${id}`))}
    </div>
  );
}
