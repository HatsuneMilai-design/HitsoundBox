import { HsbSlider } from '@/components/ui';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { useModalEscape } from './editorModal';
import {
  DEFAULT_DISTANCE_SPACING,
  DISTANCE_SPACING_STEP,
  MAX_DISTANCE_SPACING,
  MIN_DISTANCE_SPACING,
  formatDistanceSpacing,
  formatDistanceSpacingValue,
  normalizeDistanceSpacing,
} from './playfield/distanceSnap';
import './DistanceSnapPopover.css';

const PRESETS = [0.5, 0.8, 1.0, 1.2, 1.5, 2.0] as const;

export interface DistanceSnapPopoverProps {
  anchorEl: HTMLElement | null;
  spacing: number;
  onChange: (next: number) => void;
  onClose: () => void;
}

export function DistanceSnapPopover({ anchorEl, spacing, onChange, onClose }: DistanceSnapPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ left: number; top: number }>({ left: 88, top: 200 });
  const [draft, setDraft] = useState(() => formatDistanceSpacingValue(spacing));
  const [editingText, setEditingText] = useState(false);

  useModalEscape(true, onClose);

  const normalized = normalizeDistanceSpacing(spacing);
  const displayDraft = editingText ? draft : formatDistanceSpacingValue(normalized);

  useLayoutEffect(() => {
    const updatePosition = () => {
      const box = popoverRef.current;
      if (!anchorEl || !box) return;
      const anchorRect = anchorEl.getBoundingClientRect();
      const boxRect = box.getBoundingClientRect();
      const left = Math.min(
        Math.max(12, window.innerWidth - boxRect.width - 12),
        anchorRect.right + 10,
      );
      const top = Math.min(
        Math.max(12, window.innerHeight - boxRect.height - 12),
        Math.max(12, anchorRect.top + anchorRect.height / 2 - boxRect.height / 2),
      );
      setCoords({ left, top });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    return () => window.removeEventListener('resize', updatePosition);
  }, [anchorEl]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorEl?.contains(target)) return;
      onClose();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [anchorEl, onClose]);

  const commitDraft = () => {
    const parsed = Number(draft.trim());
    setEditingText(false);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setDraft(formatDistanceSpacingValue(normalized));
      return;
    }
    const next = normalizeDistanceSpacing(parsed);
    setDraft(formatDistanceSpacingValue(next));
    onChange(next);
  };

  return (
    <div
      ref={popoverRef}
      className="editor-ds-popover"
      style={{ left: coords.left, top: coords.top }}
      role="dialog"
      aria-label="调整固定间距倍率"
      data-editor-modal="true"
      data-wheel-scroll=""
      data-testid="distance-snap-popover"
    >
      <div className="editor-ds-popover__head">
        <span className="editor-ds-popover__title">固定间距倍率 (DS)</span>
        <span className="editor-ds-popover__value">{formatDistanceSpacing(normalized)}</span>
      </div>

      <div className="editor-ds-popover__row">
        <HsbSlider
          size="compact"
          min={MIN_DISTANCE_SPACING}
          max={MAX_DISTANCE_SPACING}
          step={DISTANCE_SPACING_STEP}
          value={normalized}
          aria-label="固定间距滑块"
          className="editor-ds-popover__range"
          onChange={(e) => {
            const next = normalizeDistanceSpacing(Number(e.currentTarget.value));
            setEditingText(false);
            setDraft(formatDistanceSpacingValue(next));
            onChange(next);
          }}
        />
        <label className="editor-ds-popover__input-wrap">
          <input
            type="number"
            min={MIN_DISTANCE_SPACING}
            max={MAX_DISTANCE_SPACING}
            step={0.05}
            aria-label="固定间距倍率输入"
            data-testid="distance-snap-input"
            value={displayDraft}
            onFocus={(e) => {
              setEditingText(true);
              setDraft(formatDistanceSpacingValue(normalized));
              e.currentTarget.select();
            }}
            onChange={(e) => {
              setEditingText(true);
              setDraft(e.currentTarget.value);
            }}
            onBlur={commitDraft}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                e.preventDefault();
                e.stopPropagation();
                commitDraft();
              }
            }}
          />
          <span>x</span>
        </label>
      </div>

      <div className="editor-ds-popover__presets">
        {PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            className={`editor-ds-popover__preset${Math.abs(normalized - preset) < 0.005 ? ' is-active' : ''}`}
            onClick={() => {
              setEditingText(false);
              setDraft(formatDistanceSpacingValue(preset));
              onChange(preset);
            }}
          >
            {formatDistanceSpacing(preset)}
          </button>
        ))}
      </div>

      <div className="editor-ds-popover__foot">
        <button
          type="button"
          className="editor-ds-popover__reset"
          disabled={Math.abs(normalized - DEFAULT_DISTANCE_SPACING) < 0.005}
          onClick={() => {
            setEditingText(false);
            setDraft(formatDistanceSpacingValue(DEFAULT_DISTANCE_SPACING));
            onChange(DEFAULT_DISTANCE_SPACING);
          }}
        >
          <RotateCcw size={11} />
          复位
        </button>
      </div>
    </div>
  );
}
