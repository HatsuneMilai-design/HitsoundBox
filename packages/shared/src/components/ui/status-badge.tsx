import * as React from 'react';
import { cn } from '../../lib/utils';
import './hsb-controls.css';

export type StatusBadgeTone =
  | 'neutral'
  | 'accent'
  | 'success'
  | 'warning'
  | 'danger'
  | 'info'
  | 'ranked'
  | 'loved'
  | 'qualified'
  | 'pending'
  | 'graveyard';

export interface StatusBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: StatusBadgeTone;
  size?: 'default' | 'sm';
}

export function StatusBadge({
  tone = 'neutral',
  size = 'default',
  className,
  children,
  ...props
}: StatusBadgeProps) {
  return (
    <span
      className={cn('hsb-status-badge', `is-${tone}`, size === 'sm' && 'is-sm', className)}
      {...props}
    >
      {children}
    </span>
  );
}
