import { normalizePages, getPaginationRange } from './control-values';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '../../lib/utils';
import './hsb-controls.css';

export interface PaginationProps {
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  disabled?: boolean;
  showPageNumbers?: boolean;
  summary?: string;
  prevLabel?: string;
  nextLabel?: string;
  className?: string;
  ariaLabel?: string;
  'data-testid'?: string;
}

interface LoadMoreProps {
  onLoadMore: () => void;
  nextLabel: string;
  disabled?: boolean;
  className?: string;
}

export function Pagination(props: PaginationProps | LoadMoreProps) {
  if ('onLoadMore' in props) {
    return (
      <button type="button" className={cn('hsb-pagination-btn', props.className)}
        disabled={props.disabled} onClick={props.onLoadMore}>
        {props.nextLabel}
      </button>
    );
  }
  const {
    page,
    totalPages,
    onPageChange,
    disabled = false,
    showPageNumbers = true,
    summary,
    prevLabel = '上一页',
    nextLabel = '下一页',
    className,
    ariaLabel = '分页导航',
    'data-testid': dataTestId,
  } = props;
  const { safeTotal, safePage } = normalizePages(page, totalPages);
  if (safeTotal <= 1) return null;

  const tokens = showPageNumbers ? getPaginationRange(safePage, safeTotal) : [];

  return (
    <nav className={cn('hsb-pagination', className)} aria-label={ariaLabel} data-testid={dataTestId}>
      <button
        type="button"
        className="hsb-pagination-btn"
        disabled={disabled || safePage <= 1}
        aria-label={prevLabel}
        onClick={() => {
          if (safePage > 1) onPageChange(safePage - 1);
        }}
      >
        <ChevronLeft size={14} aria-hidden="true" />
        <span>{prevLabel}</span>
      </button>

      {tokens.map((token, idx) =>
        token === 'ellipsis' ? (
          <span key={`e-${idx}`} className="hsb-pagination-ellipsis" aria-hidden="true">
            …
          </span>
        ) : (
          <button
            key={token}
            type="button"
            className="hsb-pagination-btn"
            disabled={disabled}
            aria-current={token === safePage ? 'page' : undefined}
            aria-label={`第 ${token} 页`}
            onClick={() => {
              if (token !== safePage) onPageChange(token);
            }}
          >
            {token}
          </button>
        ),
      )}

      {!showPageNumbers && (
        <span className="hsb-pagination-summary" aria-live="polite">
          {summary ?? `${safePage} / ${safeTotal}`}
        </span>
      )}

      <button
        type="button"
        className="hsb-pagination-btn"
        disabled={disabled || safePage >= safeTotal}
        aria-label={nextLabel}
        onClick={() => {
          if (safePage < safeTotal) onPageChange(safePage + 1);
        }}
      >
        <span>{nextLabel}</span>
        <ChevronRight size={14} aria-hidden="true" />
      </button>

      {showPageNumbers && summary && (
        <span className="hsb-pagination-summary" aria-live="polite">
          {summary}
        </span>
      )}
    </nav>
  );
}
