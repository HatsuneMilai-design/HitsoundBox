import { HsbSlider } from '@/components/ui';
// The transform toolbar follows the four selection corners, outside the clipped canvas.
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw, X } from 'lucide-react';
import { playfieldTransform } from './playfield/PlayfieldCanvas';
import type { TransformDraft } from './playfield/transformPopoverLogic';
import type { ValueStore } from './core/valueStore';
import { SELECTION_CORNER_PADDING_CSS, type SelectionBounds } from './playfield/selectionBounds';
import { placeTransformToolbar, transformNumberCommit, type TransformPositionBounds, type TransformToolbarPosition } from './transformPopoverPlacement';
import './TransformPopover.css';

export interface TransformPopoverProps {
  host: HTMLElement;
  /** Fallback top-edge midpoint in osu! coordinates, without an extra gap. */
  anchor: { x: number; y: number };
  boundsStore?: ValueStore<SelectionBounds | null>;
  /** The editor root is used in native fullscreen. */
  portalTarget?: HTMLElement;
  /** Available layout region in viewport coordinates. No space is reserved for the capsule. */
  positionBounds?: TransformPositionBounds;
  draft: TransformDraft;
  onRotateChange: (v: number) => void;
  onScaleChange: (v: number) => void;
  onRotateCommit: (finalValue?: number) => void;
  onScaleCommit: (finalValue?: number) => void;
  onInteractionChange?: (active: boolean) => void;
  onReset?: () => void;
  getAvoidAnchors?: () => readonly { x: number; y: number }[];
  onClose: () => void;
}

const noSubscription = () => () => {};
const noBounds = () => null;
const displayNumber = (value: number) => String(Math.round(value * 1000) / 1000);

function NumberBox(props: {
  label: string; unit: '°' | '%'; value: number; min: number; max: number;
  resetRevision: number; onCommit: (v: number) => void; onInteractionChange: (active: boolean) => void;
}) {
  const [text, setText] = useState(displayNumber(props.value));
  const [lastValue, setLastValue] = useState(props.value);
  const [lastReset, setLastReset] = useState(props.resetRevision);
  const submitted = useRef(false);
  if (props.value !== lastValue || props.resetRevision !== lastReset) {
    setLastValue(props.value);
    setLastReset(props.resetRevision);
    setText(displayNumber(props.value));
  }
  const commit = () => {
    if (submitted.current) return;
    submitted.current = true;
    const value = transformNumberCommit(text, props.value, props.min, props.max);
    setText(displayNumber(value ?? props.value));
    if (value !== null) props.onCommit(value);
  };
  return (
    <span className="editor-transform-toolbar__number">
      <input type="number" aria-label={`输入${props.label}${props.unit === '°' ? '角度' : '比例'}`}
        value={text} min={props.min} max={props.max} step="any" data-wheel-scroll
        onFocus={() => { submitted.current = false; props.onInteractionChange(true); }}
        onChange={(e) => { submitted.current = false; props.onInteractionChange(true); setText(e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            commit();
            e.currentTarget.blur();
          }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); submitted.current = true; setText(displayNumber(props.value)); e.currentTarget.blur(); }
        }}
        onBlur={() => { commit(); props.onInteractionChange(false); }} />
      <span aria-hidden="true">{props.unit}</span>
    </span>
  );
}

const RANGE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

function Control(props: {
  label: string; unit: '°' | '%'; value: number; min: number; max: number;
  resetRevision: number; onChange: (v: number) => void;
  onCommit: (finalValue?: number) => void; onInteractionChange: (active: boolean) => void;
}) {
  const id = useId();
  const pointer = useRef<{ id: number; before: number } | null>(null);
  const keyboard = useRef<number | null>(null);
  const handlers = useRef(props);
  useLayoutEffect(() => { handlers.current = props; });
  const cancelPointer = () => {
    const current = pointer.current;
    if (!current) return;
    pointer.current = null;
    handlers.current.onChange(current.before);
    handlers.current.onInteractionChange(false);
  };
  useEffect(() => {
    const cancel = () => {
      const current = pointer.current;
      const before = current?.before ?? keyboard.current;
      if (before === null) return;
      pointer.current = null;
      keyboard.current = null;
      handlers.current.onChange(before);
      handlers.current.onInteractionChange(false);
    };
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, []);
  const finishKeyboard = (value: number) => {
    if (keyboard.current === null) return;
    const before = keyboard.current;
    keyboard.current = null;
    if (Math.abs(value - before) > 1e-9) props.onCommit(value);
    props.onInteractionChange(false);
  };
  return (
    <div className="editor-transform-toolbar__control">
      <label htmlFor={id}>{props.label}</label>
      <HsbSlider id={id} aria-label={`${props.label}${props.unit === '°' ? '角度' : '比例'}`}
        size="compact" min={props.min} max={props.max} step={1} value={props.value} data-wheel-scroll
        className="editor-transform-toolbar__range"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          pointer.current = { id: e.pointerId, before: props.value };
          props.onInteractionChange(true);
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onChange={(e) => props.onChange(Number(e.target.value))}
        onPointerUp={(e) => {
          const current = pointer.current;
          if (!current || current.id !== e.pointerId) return;
          const value = Number(e.currentTarget.value);
          pointer.current = null;
          if (Math.abs(value - current.before) > 1e-9) props.onCommit(value);
          props.onInteractionChange(false);
        }}
        onPointerCancel={cancelPointer} onLostPointerCapture={cancelPointer}
        onKeyDown={(e) => {
          if (RANGE_KEYS.has(e.key) && keyboard.current === null) {
            keyboard.current = props.value; props.onInteractionChange(true);
          }
        }}
        onKeyUp={(e) => { if (RANGE_KEYS.has(e.key)) finishKeyboard(Number(e.currentTarget.value)); }}
        onBlur={(e) => finishKeyboard(Number(e.currentTarget.value))} />
      <NumberBox label={props.label} unit={props.unit} value={props.value} min={props.min} max={props.max}
        resetRevision={props.resetRevision} onCommit={props.onCommit} onInteractionChange={props.onInteractionChange} />
    </div>
  );
}

export function TransformPopover(props: TransformPopoverProps) {
  const { getAvoidAnchors } = props;
  const selectionBounds = useSyncExternalStore(props.boundsStore?.subscribe ?? noSubscription, props.boundsStore?.get ?? noBounds);
  const interaction = useRef(false);
  const onInteractionChange = useRef(props.onInteractionChange);
  useLayoutEffect(() => { onInteractionChange.current = props.onInteractionChange; }, [props.onInteractionChange]);
  const [resetRevision, setResetRevision] = useState(0);
  const [position, setPosition] = useState<TransformToolbarPosition | null>(null);
  const [interactionRevision, setInteractionRevision] = useState(0);
  const changeInteraction = (active: boolean) => {
    if (interaction.current === active) return;
    interaction.current = active;
    onInteractionChange.current?.(active);
    if (!active) setInteractionRevision((revision) => revision + 1);
  };
  useEffect(() => () => {
    if (interaction.current) onInteractionChange.current?.(false);
  }, []);
  useLayoutEffect(() => {
    const layoutRoot = props.portalTarget ?? document.body;
    const measure = () => {
      // Only the capsule's own rotate/scale controls freeze its position. Canvas geometry
      // previews keep publishing bounds so object drags follow and re-evaluate the available side.
      if (interaction.current) return;
      const rect = props.host.getBoundingClientRect();
      const parent = (props.host.parentElement ?? props.host).getBoundingClientRect();
      const region = props.positionBounds ?? { left: parent.left + 8, right: parent.right - 8, top: parent.top + 8, bottom: parent.bottom - 8 };
      const viewport = window.visualViewport;
      const bounds = {
        left: Math.max(region.left, (viewport?.offsetLeft ?? 0) + 8),
        right: Math.min(region.right, (viewport?.offsetLeft ?? 0) + (viewport?.width ?? window.innerWidth) - 8),
        top: Math.max(region.top, (viewport?.offsetTop ?? 0) + 8),
        bottom: Math.min(region.bottom, (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight) - 8),
      };
      const { scale, ox, oy } = playfieldTransform(rect.width, rect.height);
      const padding = selectionBounds ? SELECTION_CORNER_PADDING_CSS : 0;
      const selection = {
        left: rect.left + ox + (selectionBounds?.minX ?? props.anchor.x) * scale - padding,
        right: rect.left + ox + (selectionBounds?.maxX ?? props.anchor.x) * scale + padding,
        top: rect.top + oy + (selectionBounds?.minY ?? props.anchor.y) * scale - padding,
        bottom: rect.top + oy + (selectionBounds?.maxY ?? props.anchor.y) * scale + padding,
      };
      const handles = (getAvoidAnchors?.() ?? []).map((point) => ({ x: rect.left + ox + point.x * scale,
        y: rect.top + oy + point.y * scale })).filter((point) => point.y >= rect.top - 8 && point.y <= rect.bottom + 8);
      const obstacles = [...layoutRoot.querySelectorAll('[data-floating], [data-autohide][data-revealed] > :last-child')]
        .map((element) => {
          const r = element.getBoundingClientRect();
          if (!element.parentElement?.matches('[data-autohide]')) return r;
          // The footer is still translated offscreen at the start of its reveal animation. Avoid its
          // final rectangle immediately, using the same strip-bottom / panel-height model as FooterDock.
          const bottom = element.parentElement.getBoundingClientRect().bottom;
          return { left: r.left, right: r.right, top: bottom - r.height, bottom, width: r.width, height: r.height };
        }).filter((r) => r.width > 0 && r.height > 0);
      const next = placeTransformToolbar(selection, bounds, obstacles, handles);
      setPosition((previous) => previous?.left === next.left && previous.top === next.top && previous.width === next.width && previous.side === next.side ? previous : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(props.host);
    if (props.host.parentElement) observer.observe(props.host.parentElement);
    // Floating cards move without resizing the canvas. Observe their existing layout attributes,
    // not every animation frame or React root state; ignore unrelated library/content mutations.
    const mutations = new MutationObserver((records) => {
      if (records.some((record) => (record.target instanceof Element && record.target.closest('[data-floating], [data-autohide]')) ||
        [...record.addedNodes, ...record.removedNodes].some((node) => node instanceof Element &&
          (node.matches('[data-floating]') || node.querySelector('[data-floating]'))))) measure();
    });
    mutations.observe(layoutRoot, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['style', 'class', 'data-floating', 'data-autohide', 'data-revealed'] });
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    window.visualViewport?.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('scroll', measure);
    return () => {
      observer.disconnect(); mutations.disconnect();
      window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true);
      window.visualViewport?.removeEventListener('resize', measure); window.visualViewport?.removeEventListener('scroll', measure);
    };
  }, [props.host, props.anchor, props.positionBounds, props.portalTarget, getAvoidAnchors, selectionBounds, interactionRevision]);
  return createPortal(
    <div role="group" aria-label="选区旋转与缩放" data-testid="transform-popover"
      data-anchor-x={selectionBounds ? (selectionBounds.minX + selectionBounds.maxX) / 2 : props.anchor.x}
      data-anchor-y={selectionBounds?.minY ?? props.anchor.y} data-placement={position?.side} data-wheel-scroll className="editor-transform-toolbar"
      style={{ left: position?.left ?? -9999, top: position?.top ?? -9999, '--toolbar-width': `${position?.width ?? 432}px`, visibility: position ? 'visible' : 'hidden' } as CSSProperties}
      onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <Control label="旋转" unit="°" value={props.draft.rotate} min={-180} max={180}
        resetRevision={resetRevision} onChange={props.onRotateChange} onCommit={props.onRotateCommit} onInteractionChange={changeInteraction} />
      <Control label="缩放" unit="%" value={props.draft.scale} min={10} max={400}
        resetRevision={resetRevision} onChange={props.onScaleChange} onCommit={props.onScaleCommit} onInteractionChange={changeInteraction} />
      <button type="button" className="editor-transform-toolbar__button" aria-label="重置本次变换" title="重置本次变换"
        disabled={!props.onReset} onPointerDown={(e) => e.preventDefault()}
        onClick={() => { setResetRevision((revision) => revision + 1); props.onReset?.(); changeInteraction(false); }}>
        <RotateCcw aria-hidden="true" size={15} />
      </button>
      <button type="button" className="editor-transform-toolbar__button editor-transform-toolbar__close" aria-label="关闭" title="关闭"
        onPointerDown={(e) => e.preventDefault()} onClick={props.onClose}><X aria-hidden="true" size={15} /></button>
    </div>,
    props.portalTarget ?? document.body,
  );
}
