import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, ExternalLink, Loader2, LogIn, RefreshCw, X } from 'lucide-react';
import { toast } from 'sonner';
import { useDesktopStore } from './desktopStore';
import {
  authCancelLogin,
  authStartLogin,
  listenTauriEvent,
  openExternalUrl,
  type LoginPollEvent,
  type LoginStartResult,
} from './tauriApi';

export function DesktopLoginModal() {
  const open = useDesktopStore((s) => s.loginModalOpen);
  if (!open) return null;
  return <DesktopLoginModalBody />;
}

function DesktopLoginModalBody() {
  const setOpen = useDesktopStore((s) => s.setLoginModalOpen);

  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<LoginStartResult | null>(null);
  const [statusText, setStatusText] = useState<string>('正在向服务器申请授权会话…');
  const [errorText, setErrorText] = useState<string | null>(null);
  const disposedRef = useRef(false);
  const loginAttemptRef = useRef('');

  const beginLogin = useCallback(async () => {
    const attempt = crypto.randomUUID();
    loginAttemptRef.current = attempt;
    setSession(null);
    setLoading(true);
    setErrorText(null);
    setStatusText('正在向服务器申请授权会话…');
    try {
      const res = await authStartLogin(attempt);
      if (disposedRef.current || attempt !== loginAttemptRef.current) {
        void authCancelLogin(attempt);
        return;
      }
      setSession(res);
      setStatusText('已打开浏览器，请在页面中确认登录…');
      await openExternalUrl(res.authorizationUrl);
    } catch (err) {
      if (disposedRef.current || attempt !== loginAttemptRef.current) return;
      setErrorText(err instanceof Error ? err.message : String(err));
      setStatusText('');
    } finally {
      if (!disposedRef.current && attempt === loginAttemptRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    disposedRef.current = false;
    queueMicrotask(() => {
      if (mounted) void beginLogin();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (loginAttemptRef.current) void authCancelLogin(loginAttemptRef.current);
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    const unlistenPromise = listenTauriEvent<LoginPollEvent>('hsb://login-poll', (ev) => {
      if (disposedRef.current || (ev.attemptId !== undefined && ev.attemptId !== loginAttemptRef.current)) return;
      if (ev.message) setStatusText(ev.message);
      if (ev.finished) {
        if (ev.success) {
          toast.success('osu! 账号登录成功');
          setOpen(false);
        } else {
          setErrorText(ev.message || '登录未完成，请重试');
        }
      }
    });

    return () => {
      mounted = false;
      disposedRef.current = true;
      window.removeEventListener('keydown', onKeyDown);
      void unlistenPromise.then((fn) => fn());
      if (loginAttemptRef.current) void authCancelLogin(loginAttemptRef.current);
    };
  }, [beginLogin, setOpen]);

  const handleClose = () => {
    if (loginAttemptRef.current) void authCancelLogin(loginAttemptRef.current);
    setOpen(false);
  };

  const handleCopyUrl = async () => {
    if (!session?.authorizationUrl) return;
    try {
      await navigator.clipboard.writeText(session.authorizationUrl);
      toast.success('授权链接已复制');
    } catch {
      toast.error('无法写入剪贴板');
    }
  };

  return (
    <div
      className="hsb-desktop-login-backdrop fixed inset-0 z-[120] flex items-center justify-center bg-black/55 backdrop-blur-[6px]"
      onClick={handleClose}
      role="dialog"
      aria-modal="true"
      aria-label="桌面端 osu! 登录"
    >
      <div
        className="w-full max-w-[420px] rounded-[22px] border border-[var(--hsb-border-subtle)] bg-[rgb(20_18_34/88%)] p-6 text-[var(--hsb-ink-1)] shadow-[var(--hsb-shadow-apple-glass)] backdrop-blur-2xl backdrop-saturate-[180%]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-[10px] border border-[rgb(255_102_171/24%)] bg-[rgb(255_102_171/14%)] text-[#ff66ab]">
              <LogIn size={16} strokeWidth={1.75} />
            </div>
            <div>
              <h2 className="font-[var(--hsb-font-display)] text-base font-semibold tracking-[-0.015em] text-[var(--hsb-ink-1)]">使用 osu! 账号登录</h2>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[8px] text-[var(--hsb-ink-2)] transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-[var(--hsb-fill-2)] hover:text-white active:scale-90"
            aria-label="关闭"
          >
            <X size={15} />
          </button>
        </div>

        {session?.userCode && (
          <div className="mb-4 rounded-[12px] border border-[var(--hsb-border-subtle)] bg-[var(--hsb-fill-1)] px-4 py-3.5 text-center shadow-[var(--hsb-rim-top)]">
            <div className="text-[11px] text-[var(--hsb-ink-3)]">核对浏览器中的确认码</div>
            <div className="mt-1 font-mono text-2xl font-bold tracking-[0.22em] text-[var(--hsb-accent-text)] tabular-nums">
              {session.userCode}
            </div>
          </div>
        )}

        {errorText ? (
          <div className="mb-4 rounded-[12px] border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
            {errorText}
          </div>
        ) : (
          <div className="mb-4 flex items-center gap-2 rounded-[12px] border border-[var(--hsb-border-subtle)] bg-[var(--hsb-fill-1)] px-3.5 py-2.5 text-xs text-[var(--hsb-ink-2)]">
            <Loader2 size={14} className="shrink-0 animate-spin text-[#ff66ab]" />
            <span>{statusText || '正在连接…'}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          {session?.authorizationUrl && (
            <>
              <button
                type="button"
                onClick={() => void handleCopyUrl()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[10px] border border-[var(--hsb-border-subtle)] bg-[var(--hsb-fill-2)] px-3 py-1.5 text-xs text-[var(--hsb-ink-1)] shadow-[var(--hsb-rim-top)] transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:border-[var(--hsb-border-hover-apple)] hover:bg-[var(--hsb-fill-3)] active:scale-[0.97]"
              >
                <Copy size={13} />
                复制链接
              </button>
              <button
                type="button"
                onClick={() => void openExternalUrl(session.authorizationUrl)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[10px] bg-[#ff66ab] px-3 py-1.5 text-xs font-semibold text-[#160a11] transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-[#ff80ba] active:scale-[0.97] active:brightness-95"
              >
                <ExternalLink size={13} />
                再次打开浏览器
              </button>
            </>
          )}
          {errorText && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void beginLogin()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[10px] bg-[#ff66ab] px-3 py-1.5 text-xs font-semibold text-[#160a11] transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-[#ff80ba] enabled:active:scale-[0.97] enabled:active:brightness-95 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw size={13} />
              重新尝试
            </button>
          )}
          <button
            type="button"
            onClick={handleClose}
            className="cursor-pointer rounded-[10px] border border-[var(--hsb-border-subtle)] bg-transparent px-3 py-1.5 text-xs text-[var(--hsb-ink-2)] transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-[var(--hsb-fill-2)] hover:text-white active:scale-[0.97]"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
