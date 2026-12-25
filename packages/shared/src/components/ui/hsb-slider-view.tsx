import { computeSliderFill } from './control-values';
import * as React from 'react';
import { cn } from '../../lib/utils';
import './hsb-controls.css';

export interface HsbSliderProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'defaultValue' | 'onChange' | 'size'> {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onValueChange?: (value: number) => void;
  onChange?: React.ChangeEventHandler<HTMLInputElement>;
  /** 可选滚轮步进（如未设置则不拦截滚轮）。 */
  wheelStep?: number;
  /** 滚轮连续调整开始 / 去抖收口回调（便于调用方将连续滚轮折叠为单步撤销）。 */
  onWheelBegin?: () => void;
  onWheelEnd?: () => void;
  wheelEndDelayMs?: number;
  /** min < 0 && max > 0 时是否从零点向两侧填充，默认 true。 */
  bipolar?: boolean;
  size?: 'default' | 'compact';
  'data-testid'?: string;
}

export const HsbSlider = React.forwardRef<HTMLInputElement, HsbSliderProps>(function HsbSlider(
  {
    value,
    min = 0,
    max = 100,
    step = 1,
    onValueChange,
    onChange,
    onWheel,
    onPointerDown,
    wheelStep,
    onWheelBegin,
    onWheelEnd,
    wheelEndDelayMs = 300,
    bipolar = true,
    size = 'default',
    disabled = false,
    className,
    style,
    ...props
  },
  ref,
) {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? max : Math.max(100, safeMin);
  const safeValue = Number.isFinite(value) ? value : safeMin;
  const { startPct, endPct } = computeSliderFill(safeValue, safeMin, safeMax, bipolar);
  const fillStyle = {
    '--hsb-fill-start': `${startPct}%`,
    '--hsb-fill-end': `${endPct}%`,
    ...style,
  } as React.CSSProperties;

  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const wheelActiveRef = React.useRef(false);
  const wheelTimerRef = React.useRef<number | null>(null);
  const latestRef = React.useRef({
    disabled,
    readOnly: props.readOnly,
    safeMin,
    safeMax,
    safeValue,
    step,
    wheelStep,
    wheelEndDelayMs,
    onWheel,
    onValueChange,
    onChange,
    onWheelBegin,
    onWheelEnd,
  });
  React.useLayoutEffect(() => {
    latestRef.current = {
      disabled,
      readOnly: props.readOnly,
      safeMin,
      safeMax,
      safeValue,
      step,
      wheelStep,
      wheelEndDelayMs,
      onWheel,
      onValueChange,
      onChange,
      onWheelBegin,
      onWheelEnd,
    };
  });

  const flushWheelEnd = React.useCallback(() => {
    if (wheelTimerRef.current !== null) {
      window.clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = null;
    }
    if (wheelActiveRef.current) {
      wheelActiveRef.current = false;
      latestRef.current.onWheelEnd?.();
    }
  }, []);

  const hasWheelHandling = Boolean(onWheel) || (typeof wheelStep === 'number' && Number.isFinite(wheelStep) && wheelStep > 0);

  React.useEffect(() => {
    const el = inputRef.current;
    if (!el || !hasWheelHandling) return;
    const handleNativeWheel = (event: WheelEvent) => {
      const cur = latestRef.current;
      cur.onWheel?.(event as unknown as React.WheelEvent<HTMLInputElement>);
      if (
        event.defaultPrevented ||
        cur.disabled ||
        cur.readOnly ||
        !event.deltaY ||
        !cur.wheelStep ||
        !Number.isFinite(cur.wheelStep) ||
        cur.wheelStep <= 0 ||
        !Number.isFinite(cur.step) ||
        cur.step <= 0
      ) {
        return;
      }
      event.preventDefault();
      const dir = event.deltaY < 0 ? 1 : -1;
      const raw = cur.safeValue + dir * cur.wheelStep;
      const snapped = cur.safeMin + Math.round((raw - cur.safeMin) / cur.step) * cur.step;
      const clamped = Number(Math.min(cur.safeMax, Math.max(cur.safeMin, snapped)).toFixed(6));
      if (clamped !== cur.safeValue) {
        if (!wheelActiveRef.current) {
          wheelActiveRef.current = true;
          cur.onWheelBegin?.();
        }
        if (wheelTimerRef.current !== null) window.clearTimeout(wheelTimerRef.current);
        const delay = Number.isFinite(cur.wheelEndDelayMs) && cur.wheelEndDelayMs >= 0 ? cur.wheelEndDelayMs : 300;
        wheelTimerRef.current = window.setTimeout(() => {
          wheelTimerRef.current = null;
          if (wheelActiveRef.current) {
            wheelActiveRef.current = false;
            latestRef.current.onWheelEnd?.();
          }
        }, delay);
        if (cur.onValueChange) {
          cur.onValueChange(clamped);
        } else if (cur.onChange) {
          const nextValue = String(clamped);
          const synthTarget = {
            value: nextValue,
            valueAsNumber: clamped,
            name: el.name,
            id: el.id,
            type: el.type,
            min: el.min,
            max: el.max,
            step: el.step,
            disabled: el.disabled,
            readOnly: el.readOnly,
            dataset: el.dataset,
          };
          cur.onChange({
            target: synthTarget,
            currentTarget: synthTarget,
            nativeEvent: event,
            type: 'change',
            preventDefault: () => event.preventDefault(),
            stopPropagation: () => event.stopPropagation(),
          } as unknown as React.ChangeEvent<HTMLInputElement>);
        }
      }
    };
    el.addEventListener('wheel', handleNativeWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleNativeWheel);
      flushWheelEnd();
    };
  }, [hasWheelHandling, flushWheelEnd]);

  const setMergedRef = React.useCallback(
    (node: HTMLInputElement | null) => {
      inputRef.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  return (
    <input
      ref={setMergedRef}
      type="range"
      min={safeMin}
      max={safeMax}
      step={step}
      value={safeValue}
      disabled={disabled}
      className={cn('hsb-slider', size === 'compact' && 'is-compact', className)}
      style={fillStyle}
      onPointerDown={(event) => {
        flushWheelEnd();
        onPointerDown?.(event);
      }}
      onChange={(event) => {
        if (disabled || props.readOnly) return;
        onChange?.(event);
        onValueChange?.(Number(event.target.value));
      }}
      {...props}
    />
  );
});

export interface HsbSliderFieldProps extends HsbSliderProps {
  label: React.ReactNode;
  displayValue?: React.ReactNode;
  unit?: string;
  wrapperClassName?: string;
  headerClassName?: string;
}

export function HsbSliderField({
  label,
  displayValue,
  unit = '',
  wrapperClassName,
  headerClassName,
  disabled = false,
  value,
  ...sliderProps
}: HsbSliderFieldProps) {
  if (!Number.isFinite(value)) value = Number.isFinite(sliderProps.min) ? sliderProps.min! : 0;
  const formatted = displayValue ?? Number(value.toFixed(3));
  return (
    <label className={cn('hsb-slider-field', disabled && 'is-disabled', wrapperClassName)}>
      <span className={cn('hsb-slider-field-header', headerClassName)}>
        <span className="hsb-slider-field-label">{label}</span>
        <output className="hsb-slider-field-value">
          {formatted}
          {unit ? ` ${unit}` : ''}
        </output>
      </span>
      <HsbSlider value={value} disabled={disabled} {...sliderProps} />
    </label>
  );
}
