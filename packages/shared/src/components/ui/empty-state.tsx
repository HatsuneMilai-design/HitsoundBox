import * as React from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { cn } from '../../lib/utils';
import './hsb-controls.css';

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  'data-testid'?: string;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
  'data-testid': dataTestId,
}: EmptyStateProps) {
  return (
    <div className={cn('hsb-empty-state', className)} data-testid={dataTestId}>
      {icon && <div className="hsb-empty-state-icon">{icon}</div>}
      <h3 className="hsb-empty-state-title">{title}</h3>
      {description && <p className="hsb-empty-state-desc">{description}</p>}
      {action}
    </div>
  );
}

export interface ErrorBannerProps {
  message: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  'data-testid'?: string;
}

export function ErrorBanner({
  message,
  action,
  className,
  'data-testid': dataTestId,
}: ErrorBannerProps) {
  return (
    <div role="alert" className={cn('hsb-error-banner', className)} data-testid={dataTestId}>
      <span className="inline-flex min-w-0 items-center gap-2">
        <AlertCircle size={15} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 wrap-break-word">{message}</span>
      </span>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export interface LoadingSpinnerProps {
  label?: React.ReactNode;
  size?: number;
  className?: string;
  'data-testid'?: string;
}

export function LoadingSpinner({
  label,
  size = 16,
  className,
  'data-testid': dataTestId,
}: LoadingSpinnerProps) {
  return (
    <span role="status" className={cn('hsb-loading-spinner', className)} data-testid={dataTestId}>
      <Loader2 size={size} className="hsb-loading-spinner-icon" aria-hidden="true" />
      {label && <span>{label}</span>}
    </span>
  );
}
