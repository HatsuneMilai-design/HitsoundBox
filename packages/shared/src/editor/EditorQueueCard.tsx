import type { ReactNode } from 'react';
import { FileArchive, FilePenLine, Link2, Music2 } from 'lucide-react';
import type { QueueLoadProgress } from './queueLoadProgress';

export type EditorQueueCardTone = 'pending' | 'approved' | 'rejected' | 'unread' | 'read';

export interface EditorQueueCardStatus {
  tone: EditorQueueCardTone;
  label: string;
}

export interface EditorQueueCardProps {
  active: boolean;
  background?: string | null;
  title: string;
  officialUrl?: string | null;
  meta: string;
  submitter: string;
  sourceType: string;
  status?: EditorQueueCardStatus | null;
  summary?: ReactNode;
  loading: boolean;
  loadingProgress?: QueueLoadProgress | null;
  onOpen: () => void;
  footer?: ReactNode;
  children?: ReactNode;
}

export function EditorQueueCard({
  active,
  background,
  title,
  officialUrl,
  meta,
  submitter,
  sourceType,
  status,
  summary,
  loading,
  loadingProgress = null,
  onOpen,
  footer,
  children,
}: EditorQueueCardProps) {
  const isOsz = sourceType === 'osz';
  const sourceLabel = isOsz ? '.osz' : '链接';
  const SourceIcon = isOsz ? FileArchive : Link2;
  const ringRadius = 7;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const isImporting = loadingProgress?.phase === 'importing';
  const ratio = loadingProgress?.ratio;
  const hasRatio = typeof ratio === 'number' && Number.isFinite(ratio);
  const isIndeterminate = !isImporting && !hasRatio;
  const clampedRatio = isImporting
    ? 0.85
    : hasRatio
      ? Math.min(1, Math.max(0.04, ratio))
      : 0.32;
  const openLabel = loading
    ? isImporting
      ? '解析谱面中…'
      : hasRatio
        ? `读取中 ${Math.round(ratio * 100)}%`
        : '下载谱面中…'
    : '在编辑器打开';
  return (
    <div className={`hsb-eqp-card ${active ? 'is-active' : ''}`} aria-current={active ? 'true' : undefined}>
      <div className="hsb-eqp-card-body">
        <div className="hsb-eqp-card-main">
          <div className="hsb-eqp-cover-wrap">
            {background ? (
              <img src={background} alt="" className="hsb-eqp-cover" />
            ) : (
              <div className="hsb-eqp-cover">
                <Music2 size={16} />
              </div>
            )}
            {status && (
              <span
                className={`hsb-eqp-cover-pip is-${status.tone}`}
                role="img"
                aria-label={status.label}
                title={status.label}
              />
            )}
          </div>
          <div className="hsb-eqp-card-info">
            <div className="hsb-eqp-card-title-row">
              {officialUrl ? (
                <a
                  href={officialUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hsb-eqp-card-title is-link"
                  title={`${title} — 点击打开 osu! 官网谱面`}
                >
                  {title}
                </a>
              ) : (
                <div className="hsb-eqp-card-title" title={title}>
                  {title}
                </div>
              )}
              <button
                type="button"
                className={`hsb-eqp-open-btn ${loading ? 'is-loading' : ''}`}
                title={openLabel}
                aria-label={openLabel}
                aria-busy={loading || undefined}
                disabled={loading}
                onClick={onOpen}
              >
                {loading ? (
                  <svg
                    className={`hsb-eqp-open-progress ${isIndeterminate ? 'is-indeterminate' : ''} ${isImporting ? 'is-importing' : ''}`}
                    width="15"
                    height="15"
                    viewBox="0 0 18 18"
                    aria-hidden="true"
                  >
                    <circle className="hsb-eqp-open-progress-track" cx="9" cy="9" r={ringRadius} />
                    <circle
                      className="hsb-eqp-open-progress-arc"
                      cx="9"
                      cy="9"
                      r={ringRadius}
                      strokeDasharray={
                        isIndeterminate
                          ? `${ringCircumference * 0.32} ${ringCircumference}`
                          : `${ringCircumference}`
                      }
                      strokeDashoffset={isIndeterminate ? 0 : ringCircumference * (1 - clampedRatio)}
                    />
                  </svg>
                ) : (
                  <FilePenLine size={12} />
                )}
              </button>
            </div>
            <div className="hsb-eqp-card-meta">{meta}</div>
            <div className="hsb-eqp-card-sub">
              {status && <span className={`hsb-eqp-badge is-${status.tone}`}>{status.label}</span>}
              {summary}
              <span className="hsb-eqp-card-by" title={`by ${submitter} · ${sourceLabel}`}>
                <SourceIcon size={11} className="hsb-eqp-card-by-icon" aria-hidden="true" />
                <span className="hsb-eqp-card-by-extra">by </span>
                <span className="hsb-eqp-card-by-name">{submitter}</span>
                <span className="hsb-eqp-card-by-extra">{` · ${sourceLabel}`}</span>
              </span>
              {active && <span className="hsb-eqp-badge is-current">当前</span>}
            </div>
          </div>
        </div>
        {footer}
      </div>
      {children}
    </div>
  );
}
