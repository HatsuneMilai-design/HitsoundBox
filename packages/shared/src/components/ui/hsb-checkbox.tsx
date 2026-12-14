import * as React from 'react';
import { cn } from '../../lib/utils';
import './hsb-controls.css';

export interface HsbCheckboxProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'size'> {
  label?: React.ReactNode;
  onCheckedChange?: (checked: boolean) => void;
  size?: 'default' | 'sm';
  wrapperClassName?: string;
  'data-testid'?: string;
}

export const HsbCheckbox = React.forwardRef<HTMLInputElement, HsbCheckboxProps>(function HsbCheckbox(
  {
    label,
    checked,
    defaultChecked,
    onCheckedChange,
    onChange,
    disabled = false,
    size = 'default',
    className,
    wrapperClassName,
    children,
    ...props
  },
  ref,
) {
  const content = children ?? label;
  const input = (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      defaultChecked={defaultChecked}
      disabled={disabled}
      className={cn('hsb-checkbox', className)}
      onChange={(event) => {
        onChange?.(event);
        onCheckedChange?.(event.target.checked);
      }}
      {...props}
    />
  );

  // Existing settings rows already provide the label.
  if (content == null && !wrapperClassName && size === 'default') return input;
  return (
    <label className={cn('hsb-checkbox-wrap', size === 'sm' && 'is-sm', disabled && 'is-disabled', wrapperClassName)}>
      {input}
      {content !== undefined && content !== null && <span>{content}</span>}
    </label>
  );
});
