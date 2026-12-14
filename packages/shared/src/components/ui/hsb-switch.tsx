import * as React from 'react';
import { cn } from '../../lib/utils';
import './hsb-controls.css';

export interface HsbSwitchProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'type' | 'role'> {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  size?: 'default' | 'sm';
  'data-testid'?: string;
}

export const HsbSwitch = React.forwardRef<HTMLButtonElement, HsbSwitchProps>(function HsbSwitch(
  {
    checked,
    onCheckedChange,
    disabled = false,
    size = 'default',
    className,
    onClick,
    ...props
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      className={cn('hsb-switch', size === 'sm' && 'is-sm', className)}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented && !disabled) {
          onCheckedChange(!checked);
        }
      }}
      {...props}
    >
      <span className="hsb-switch-thumb" aria-hidden="true" />
    </button>
  );
});
