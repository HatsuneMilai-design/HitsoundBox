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
    wheelStep,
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
  const safeValue = Number.isFinite(value) ? value : safeMin;
  const { startPct, endPct } = computeSliderFill(safeValue, safeMin, max, bipolar);
  const fillStyle = {
    '--hsb-fill-start': `${startPct}%`,
    '--hsb-fill-end': `${endPct}%`,
    ...style,
  } as React.CSSProperties;

  return (
    <input
      ref={ref}
      type="range"
      min={safeMin}
      max={max}
      step={step}
      value={safeValue}
      disabled={disabled}
      className={cn('hsb-slider', size === 'compact' && 'is-compact', className)}
      style={fillStyle}
      onChange={(event) => {
        if (disabled || props.readOnly) return;
        onChange?.(event);
        onValueChange?.(Number(event.target.value));
      }}
      onWheel={(event) => {
        onWheel?.(event);
        if (event.defaultPrevented || disabled || props.readOnly || !event.deltaY ||
            !wheelStep || !Number.isFinite(wheelStep) || wheelStep <= 0 || !Number.isFinite(step) || step <= 0) return;
        event.preventDefault();
        const dir = event.deltaY < 0 ? 1 : -1;
        const raw = safeValue + dir * wheelStep;
        const snapped = safeMin + Math.round((raw - safeMin) / step) * step;
        const clamped = Number(Math.min(max, Math.max(safeMin, snapped)).toFixed(6));
        if (clamped !== safeValue) onValueChange?.(clamped);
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
