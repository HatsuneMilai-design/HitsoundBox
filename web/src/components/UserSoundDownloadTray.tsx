import { CheckCircle2, Download, FolderOpen, Loader2, RotateCcw, X, XCircle } from 'lucide-react';
import {
  cancelUserSoundDownload,
  dismissUserSoundDownload,
  openDownloadedUserSoundFolder,
  retryFailedUserSoundDownload,
  useUserSoundDownload,
} from '@/lib/userSoundDownload';
import { formatBytes } from '@/lib/format';
import './UserSoundDownloadTray.css';

export default function UserSoundDownloadTray() {
  const state = useUserSoundDownload();
  if (state.phase === 'idle') return null;

  const isBusy =
    state.phase === 'preparing' ||
    state.phase === 'downloading' ||
    state.phase === 'packaging';
  const pct =
    state.total > 0 ? Math.min(100, Math.round((state.completed / state.total) * 100)) : 0;

  const statusText = (() => {
    if (state.phase === 'preparing') {
      return `正在读取音效库清单（${state.librariesLoaded}/${state.librariesTotal}）…`;
    }
    if (state.phase === 'packaging') {
      return `正在打包 ZIP（${state.downloaded} 个文件）…`;
    }
    if (state.phase === 'downloading') {
      const parts = [`${state.completed} / ${state.total}`];
      if (state.skipped > 0) parts.push(`跳过 ${state.skipped}`);
      if (state.failed > 0) parts.push(`失败 ${state.failed}`);
      if (state.bytesDownloaded > 0) parts.push(formatBytes(state.bytesDownloaded));
      return parts.join(' · ');
    }
    if (state.phase === 'done') {
      const parts = [`完成 ${state.downloaded + state.skipped} / ${state.total}`];
      if (state.skipped > 0) parts.push(`跳过已存在 ${state.skipped}`);
      if (state.failed > 0) parts.push(`失败 ${state.failed}`);
      return parts.join(' · ');
    }
    if (state.phase === 'cancelled') {
      return `已取消（已完成 ${state.downloaded}，跳过 ${state.skipped}）`;
    }
    return state.error || '下载失败';
  })();

  return (
    <aside
      className="hsb-usd-tray"
      aria-live="polite"
      aria-label={`下载 ${state.username} 的音效进度`}
    >
      <div className="hsb-usd-header">
        <div className="hsb-usd-title-wrap">
          {isBusy ? (
            <Loader2 size={15} className="hsb-usd-icon is-accent animate-spin" />
          ) : state.phase === 'done' ? (
            <CheckCircle2 size={15} className="hsb-usd-icon is-ok" />
          ) : (
            <XCircle size={15} className="hsb-usd-icon is-warn" />
          )}
          <span className="hsb-usd-title" title={state.username}>
            {state.username}
          </span>
          <span className="hsb-usd-mode">
            {state.mode === 'desktop' ? 'Hitsound 文件夹' : 'ZIP 打包'}
          </span>
        </div>
        {!isBusy && (
          <button
            type="button"
            className="hsb-usd-close"
            onClick={dismissUserSoundDownload}
            title="关闭"
            aria-label="关闭下载进度提示"
          >
            <X size={14} />
          </button>
        )}
      </div>

      <div className="hsb-usd-bar-track" aria-hidden="true">
        <div
          className={`hsb-usd-bar-fill${
            state.phase === 'preparing' || state.phase === 'packaging' ? ' is-indeterminate' : ''
          }`}
          style={
            state.phase === 'preparing' || state.phase === 'packaging'
              ? undefined
              : { width: `${pct}%` }
          }
        />
      </div>

      <div className="hsb-usd-meta">
        <span>{statusText}</span>
        {state.phase === 'downloading' && (
          <span className="hsb-usd-pct">{pct}%</span>
        )}
      </div>

      {(state.currentPath || state.folderPath) && (
        <div
          className="hsb-usd-path"
          title={state.phase === 'done' && state.folderPath ? state.folderPath : state.currentPath}
        >
          {state.phase === 'done' && state.folderPath
            ? state.folderPath
            : state.currentPath}
        </div>
      )}

      <div className="hsb-usd-actions">
        {isBusy ? (
          <button type="button" className="hsb-usd-btn" onClick={cancelUserSoundDownload}>
            取消
          </button>
        ) : (
          <>
            {state.folderPath && (
              <button
                type="button"
                className="hsb-usd-btn is-primary"
                onClick={() => void openDownloadedUserSoundFolder()}
              >
                <FolderOpen size={13} />
                打开文件夹
              </button>
            )}
            {state.failedItems.length > 0 && state.phase !== 'cancelled' && (
              <button
                type="button"
                className="hsb-usd-btn"
                onClick={() => void retryFailedUserSoundDownload()}
              >
                <RotateCcw size={13} />
                重试失败 ({state.failedItems.length})
              </button>
            )}
            <button type="button" className="hsb-usd-btn" onClick={dismissUserSoundDownload}>
              <Download size={13} className="hidden" />
              关闭
            </button>
          </>
        )}
      </div>
    </aside>
  );
}
