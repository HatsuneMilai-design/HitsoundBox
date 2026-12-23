import { useEffect, useState } from 'react';
import { ArrowUpCircle, CheckCircle2, Download, Loader2, RefreshCw, Sparkles, X } from 'lucide-react';
import { DEFAULT_PUBLIC_RELEASE_NOTES, separateDesktopReleaseNotes } from '@/lib/releaseNotes';
import { useStore } from '@/store';
import { useDesktopStore } from './desktopStore';
import {
  checkForAppUpdate,
  downloadAndInstallUpdate,
  formatUpdaterBytes,
  syncAdminReleaseNotes,
  useUpdaterStore,
} from './updater';
import './UpdateModal.css';

export type InstallFlushMode = 'auto' | 'save' | 'discard';

interface UpdateModalProps {
  onFlushBeforeInstall: (mode: InstallFlushMode) => Promise<boolean>;
}

function formatPubDate(raw: string | null): string | null {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export function UpdateModal({ onFlushBeforeInstall }: UpdateModalProps) {
  const user = useStore((s) => s.user);
  const isAdmin = user?.role === 'admin' || user?.role === 'superadmin';
  const bootstrap = useDesktopStore((s) => s.bootstrap);
  const editorDirty = useDesktopStore((s) => s.editorDirty);
  const status = useUpdaterStore((s) => s.status);
  const availableVersion = useUpdaterStore((s) => s.availableVersion);
  const releaseNotes = useUpdaterStore((s) => s.releaseNotes);
  const adminReleaseNotes = useUpdaterStore((s) => s.adminReleaseNotes);
  const hasPublicReleaseNotes = useUpdaterStore((s) => s.hasPublicReleaseNotes);
  const pubDate = useUpdaterStore((s) => s.pubDate);
  const downloadedBytes = useUpdaterStore((s) => s.downloadedBytes);
  const totalBytes = useUpdaterStore((s) => s.totalBytes);
  const error = useUpdaterStore((s) => s.error);
  const modalOpen = useUpdaterStore((s) => s.modalOpen);
  const setModalOpen = useUpdaterStore((s) => s.setModalOpen);
  const skipAvailableVersion = useUpdaterStore((s) => s.skipAvailableVersion);

  const [dirtyPromptOpen, setDirtyPromptOpen] = useState(false);
  const [flushAction, setFlushAction] = useState<InstallFlushMode | null>(null);
  const flushing = flushAction !== null;

  useEffect(() => {
    if (!modalOpen || !availableVersion) return;
    void syncAdminReleaseNotes();
  }, [modalOpen, availableVersion, user?.id, user?.role]);

  useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('[data-testid="save-target-dialog"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (status === 'installing' || flushing) return;
      if (dirtyPromptOpen) {
        setDirtyPromptOpen(false);
        return;
      }
      setModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [modalOpen, status, flushing, dirtyPromptOpen, setModalOpen]);

  if (!modalOpen) return null;

  const currentVersion = bootstrap?.version ?? '1.0.0';
  const busy = status === 'downloading' || status === 'installing' || status === 'checking' || flushing;
  const progressPct =
    totalBytes && totalBytes > 0
      ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
      : null;

  const handleClose = () => {
    if (status === 'installing' || flushing) return;
    setDirtyPromptOpen(false);
    setModalOpen(false);
  };

  const startInstallFlow = async (mode: InstallFlushMode = 'auto') => {
    await downloadAndInstallUpdate(async () => {
      if (mode === 'auto' && useDesktopStore.getState().editorDirty) {
        setDirtyPromptOpen(true);
        return false;
      }
      setFlushAction(mode);
      try {
        const proceed = await onFlushBeforeInstall(mode);
        if (mode === 'auto' && useDesktopStore.getState().editorDirty) {
          setDirtyPromptOpen(true);
          return false;
        }
        return proceed;
      } finally {
        setFlushAction(null);
        if (mode !== 'auto') setDirtyPromptOpen(false);
      }
    });
  };

  const formattedDate = formatPubDate(pubDate);
  const separatedNotes = separateDesktopReleaseNotes(releaseNotes, isAdmin ? adminReleaseNotes : '');
  const showAdminNotes = isAdmin && separatedNotes.adminLines.length > 0;
  const showPublicWithAdmin = showAdminNotes && hasPublicReleaseNotes && separatedNotes.hasPublicNotes;

  return (
    <div
      className="hsb-update-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="客户端更新"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="hsb-update-modal">
        <div className="hsb-update-header">
          <div className="hsb-update-title-wrap">
            <span className="hsb-update-badge-icon" aria-hidden="true">
              {status === 'up-to-date' ? <CheckCircle2 size={20} /> : <Sparkles size={20} />}
            </span>
            <div>
              <h2>
                {availableVersion
                  ? `发现新版本 v${availableVersion}`
                  : status === 'up-to-date'
                    ? '当前已是最新版本'
                    : '检查客户端更新'}
              </h2>
              <p className="hsb-update-sub">
                当前版本：v{currentVersion}
                {formattedDate ? ` · 发布于 ${formattedDate}` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="hsb-update-close"
            onClick={handleClose}
            disabled={status === 'installing' || flushing}
            aria-label="关闭更新弹窗"
          >
            <X size={16} />
          </button>
        </div>

        <div className="hsb-update-body">
          {status === 'checking' && (
            <div className="hsb-update-status-box">
              <Loader2 size={16} className="animate-spin" />
              <span>正在连接官方更新服务检查新版本…</span>
            </div>
          )}

          {status === 'up-to-date' && !availableVersion && (
            <div className="hsb-update-status-box is-ok">
              <CheckCircle2 size={16} />
              <span>HitsoundBox v{currentVersion} 已是最新版本。</span>
            </div>
          )}

          {availableVersion && (
            <div className="hsb-update-notes">
              <div className="hsb-update-notes-title">更新内容</div>
              {showAdminNotes ? (
                <>
                  {showPublicWithAdmin && (
                    <ul>
                      {separatedNotes.publicLines.map((line, idx) => (
                        <li key={idx}>{line.replace(/^[-•]\s*/, '')}</li>
                      ))}
                    </ul>
                  )}
                  <div className={showPublicWithAdmin ? 'hsb-update-admin-notes' : undefined}>
                    <span className="hsb-update-admin-badge">仅管理员可见</span>
                    <ul>
                      {separatedNotes.adminLines.map((line, idx) => (
                        <li key={`admin-${idx}`}>{line.replace(/^[-•]\s*/, '')}</li>
                      ))}
                    </ul>
                    {!showPublicWithAdmin && (
                      <p className="hsb-update-public-hint">
                        非管理员显示：{DEFAULT_PUBLIC_RELEASE_NOTES}
                      </p>
                    )}
                  </div>
                </>
              ) : (
                <ul>
                  {separatedNotes.publicLines.map((line, idx) => (
                    <li key={idx}>{line.replace(/^[-•]\s*/, '')}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {(status === 'downloading' || status === 'ready-to-install' || status === 'installing') && (
            <div className="hsb-update-progress-wrap">
              <div className="hsb-update-progress-meta">
                <span>
                  {status === 'installing'
                    ? '正在安装并准备重启客户端…'
                    : status === 'ready-to-install'
                      ? '安装包校验通过，等待完成安装'
                      : '正在下载更新包…'}
                </span>
                <span>
                  {formatUpdaterBytes(downloadedBytes)}
                  {totalBytes ? ` / ${formatUpdaterBytes(totalBytes)}` : ''}
                  {progressPct !== null ? ` (${progressPct}%)` : ''}
                </span>
              </div>
              <div className="hsb-update-progress-track">
                <div
                  className="hsb-update-progress-bar"
                  style={{ width: `${progressPct ?? (status === 'downloading' ? 35 : 100)}%` }}
                />
              </div>
            </div>
          )}

          {dirtyPromptOpen && editorDirty && (
            <div className="hsb-update-dirty-alert" role="alert">
              <strong>编辑器还有未保存的修改</strong>
              <p>安装更新会重启客户端。是否先保存当前谱面进度再重启升级？</p>
              <div className="hsb-update-dirty-actions">
                <button
                  type="button"
                  className="hsb-update-btn is-ghost"
                  disabled={flushing}
                  onClick={() => setDirtyPromptOpen(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="hsb-update-btn is-danger"
                  disabled={flushing}
                  onClick={() => void startInstallFlow('discard')}
                >
                  {flushAction === 'discard' ? '准备中…' : '不保存直接更新'}
                </button>
                <button
                  type="button"
                  className="hsb-update-btn is-primary"
                  disabled={flushing}
                  onClick={() => void startInstallFlow('save')}
                >
                  {flushAction === 'save' ? '保存中…' : '保存并安装更新'}
                </button>
              </div>
            </div>
          )}

          {error && (
            <div className="hsb-update-error" role="alert">
              {error}
            </div>
          )}
        </div>

        <div className="hsb-update-footer">
          {availableVersion ? (
            <>
              <button
                type="button"
                className="hsb-update-btn is-ghost"
                disabled={busy}
                onClick={skipAvailableVersion}
              >
                跳过此版本
              </button>
              <div className="hsb-update-footer-right">
                <button
                  type="button"
                  className="hsb-update-btn is-secondary"
                  disabled={status === 'installing' || flushing}
                  onClick={handleClose}
                >
                  稍后提醒
                </button>
                <button
                  type="button"
                  className="hsb-update-btn is-primary"
                  disabled={busy}
                  onClick={() => void startInstallFlow()}
                >
                  {status === 'downloading' || status === 'installing' ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Download size={14} />
                  )}
                  {status === 'installing'
                    ? '安装中…'
                    : status === 'downloading'
                      ? '下载中…'
                      : status === 'ready-to-install'
                        ? '立即安装并重启'
                        : '立即下载并更新'}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="hsb-update-footer-right" style={{ marginLeft: 'auto' }}>
                <button
                  type="button"
                  className="hsb-update-btn is-secondary"
                  disabled={busy}
                  onClick={() => void checkForAppUpdate({ silent: false })}
                >
                  <RefreshCw size={14} className={status === 'checking' ? 'animate-spin' : ''} />
                  重新检查
                </button>
                <button
                  type="button"
                  className="hsb-update-btn is-primary"
                  onClick={handleClose}
                >
                  <ArrowUpCircle size={14} />
                  知道了
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
