import { SAMPLE_SET_OPTIONS, type SampleSetValue } from './control-values';
import * as React from 'react';
import { cn } from '../../lib/utils';
import './hsb-controls.css';

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: React.ReactNode;
  disabled?: boolean;
  title?: string;
  'data-testid'?: string;
}

export interface SegmentedControlProps<T extends string = string> {
  value: T;
  onValueChange: (value: T) => void;
  options: readonly SegmentedOption<T>[];
  ariaLabel?: string;
  variant?: 'bar' | 'pills';
  size?: 'default' | 'sm';
  fullWidth?: boolean;
  disabled?: boolean;
  className?: string;
  itemClassName?: string;
  'data-testid'?: string;
}

export function SegmentedControl<T extends string = string>({
  value,
  onValueChange,
  options,
  ariaLabel,
  variant = 'bar',
  size = 'default',
  fullWidth = false,
  disabled = false,
  className,
  itemClassName,
  'data-testid': dataTestId,
}: SegmentedControlProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      data-testid={dataTestId}
      className={cn(
        'hsb-segmented',
        variant === 'pills' && 'is-pills',
        size === 'sm' && 'is-sm',
        fullWidth && 'is-full',
        className,
      )}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        const isDisabled = disabled || !!opt.disabled;
        return (
          <button
            key={opt.value}
            type="button"
            disabled={isDisabled}
            aria-pressed={active}
            title={opt.title}
            data-testid={opt['data-testid']}
            className={cn('hsb-segmented-item', active && 'is-active', itemClassName)}
            onClick={() => {
              if (!isDisabled) onValueChange(opt.value);
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export interface SampleSetPickerProps {
  value: SampleSetValue;
  onValueChange: (value: SampleSetValue) => void;
  ariaLabel?: string;
  size?: 'default' | 'sm';
  fullWidth?: boolean;
  disabled?: boolean;
  className?: string;
  testIdPrefix?: string;
}

export function SampleSetPicker({
  value,
  onValueChange,
  ariaLabel = '音效组 (SampleSet)',
  size = 'sm',
  fullWidth = true,
  disabled = false,
  className,
  testIdPrefix,
}: SampleSetPickerProps) {
  const options = React.useMemo(
    () =>
      SAMPLE_SET_OPTIONS.map((opt) => ({
        ...opt,
        'data-testid': testIdPrefix ? `${testIdPrefix}-${opt.value}` : undefined,
      })),
    [testIdPrefix],
  );

  return (
    <SegmentedControl
      value={value}
      onValueChange={onValueChange}
      options={options}
      ariaLabel={ariaLabel}
      variant="pills"
      size={size}
      fullWidth={fullWidth}
      disabled={disabled}
      className={className}
    />
  );
}
