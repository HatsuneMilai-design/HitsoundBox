import * as React from 'react';
import { cn } from '../../lib/utils';
import { MORPH_DURATION_MS, playPauseMorphFrame } from './playPauseMorph';

export type SurfaceCardVariant = 'solid' | 'bento' | 'glass';
export type SurfaceCardPadding = 'compact' | 'regular' | 'spacious';

export interface SurfaceCardProps extends React.HTMLAttributes<HTMLElement> {
  as?: 'div' | 'section' | 'article';
  variant?: SurfaceCardVariant;
  padding?: SurfaceCardPadding;
  active?: boolean;
  disableMotion?: boolean;
}

export function SurfaceCard({
  as = 'div',
  variant,
  padding,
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
      data-surface-variant={variant}
      data-motion={disableMotion ? 'none' : undefined}
      className={cn(
        !disableMotion && 'hsb-motion-card',
        variant && `hsb-surface-${variant}`,
        padding && `hsb-surface-pad-${padding}`,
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

export interface PlayPauseMorphIconProps extends React.SVGAttributes<SVGSVGElement> {
  playing: boolean;
  strokeWidth?: number;
}

export function PlayPauseMorphIcon({
  playing,
  className,
  strokeWidth = 2,
  ...props
}: PlayPauseMorphIconProps) {
  const pathARef = React.useRef<SVGPathElement | null>(null);
  const pathBRef = React.useRef<SVGPathElement | null>(null);
  const [initialFrame] = React.useState(() => playPauseMorphFrame(playing ? 1 : 0));
  const progressRef = React.useRef(playing ? 1 : 0);

  React.useEffect(() => {
    const target = playing ? 1 : 0;
    const apply = (p: number) => {
      progressRef.current = p;
      const frame = playPauseMorphFrame(p);
      pathARef.current?.setAttribute('d', frame.dA);
      pathBRef.current?.setAttribute('d', frame.dB);
      pathBRef.current?.setAttribute('opacity', String(frame.opacityB));
    };

    const from = progressRef.current;
    if (Math.abs(target - from) < 0.001) {
      apply(target);
      return;
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const perfMode =
      typeof document !== 'undefined' &&
      document.documentElement.dataset.performanceMode === 'true';

    if (reducedMotion || perfMode || typeof requestAnimationFrame !== 'function') {
      apply(target);
      return;
    }

    const duration = MORPH_DURATION_MS * Math.abs(target - from);
    let startTs = 0;
    let rafId = 0;

    const tick = (ts: number) => {
      if (startTs === 0) startTs = ts;
      const linear = Math.min(1, (ts - startTs) / duration);
      const eased = 1 - Math.pow(1 - linear, 3.5);
      apply(from + (target - from) * eased);
      if (linear < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        apply(target);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing]);

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cn('hsb-play-morph', playing && 'is-playing', className)}
      {...props}
    >
      <path ref={pathARef} className="hsb-play-morph-a" d={initialFrame.dA} />
      <path
        ref={pathBRef}
        className="hsb-play-morph-b"
        d={initialFrame.dB}
        opacity={initialFrame.opacityB}
      />
    </svg>
  );
}
