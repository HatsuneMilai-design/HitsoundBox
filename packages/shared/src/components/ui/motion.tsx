import * as React from 'react';
import { cn } from '../../lib/utils';

export interface SurfaceCardProps extends React.HTMLAttributes<HTMLElement> {
  as?: 'div' | 'section' | 'article';
  active?: boolean;
  disableMotion?: boolean;
}

export function SurfaceCard({
  as = 'div',
  active = false,
  disableMotion = false,
  className,
  children,
  ...props
}: SurfaceCardProps) {
  const Component = as;
  return (
    <Component
      data-hsb-card={disableMotion ? undefined : ''}
      data-motion={disableMotion ? 'none' : undefined}
      className={cn(
        !disableMotion && 'hsb-motion-card',
        active && 'is-active',
        className,
      )}
      {...props}
    >
      {children}
    </Component>
  );
}

export interface RevealGroupProps extends React.HTMLAttributes<HTMLDivElement> {
  disableMotion?: boolean;
}

export function RevealGroup({
  disableMotion = false,
  className,
  children,
  ...props
}: RevealGroupProps) {
  return (
    <div
      data-motion={disableMotion ? 'none' : undefined}
      className={cn(!disableMotion && 'hsb-reveal-group', className)}
      {...props}
    >
      {children}
    </div>
  );
}

export interface CollapsePanelProps extends React.HTMLAttributes<HTMLDivElement> {
  open: boolean;
  disableMotion?: boolean;
}

export function CollapsePanel({
  open,
  disableMotion = false,
  className,
  children,
  ...props
}: CollapsePanelProps) {
  return (
    <div
      data-open={open ? 'true' : 'false'}
      data-motion={disableMotion ? 'none' : undefined}
      aria-hidden={!open}
      inert={!open || undefined}
      className={cn('hsb-motion-collapse', open && 'is-open', className)}
      {...props}
    >
      <div className="hsb-motion-collapse-inner">{children}</div>
    </div>
  );
}
