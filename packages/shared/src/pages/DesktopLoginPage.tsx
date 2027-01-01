import { useEffect, useState } from 'react';
import { BrandLogo } from '../components/BrandLogo';
import { usePageTransition, usePageReady } from '../lib/pageTransition';
import { resolveLoginErrorMessage } from '../lib/loginError';

type Authorization = { requestId: string; state: string; userCode: string; expiresAt: number; user: { id: number; username: string } };
export default function DesktopLoginPage() {
  usePageTransition('desktop-login');
  usePageReady(true);
  const params = new URLSearchParams(window.location.search);
  const requestId = params.get('request') ?? '';
  const valid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(requestId);
  const [authorization, setAuthorization] = useState<Authorization | null>(null);
  const [login, setLogin] = useState(false);
  const [error, setError] = useState(
    () => resolveLoginErrorMessage(params.get('login_error'), params.get('retry_after')) ?? '',
  );
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (done || authorization?.state !== 'pending' || authorization.expiresAt <= Date.now()) return;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= authorization.expiresAt) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [authorization, done]);
  useEffect(() => {
    document.title = '桌面客户端登录 - HitsoundBox';
    const url = new URL(window.location.href);
    if (url.searchParams.has('login_error') || url.searchParams.has('retry_after')) {
      url.searchParams.delete('login_error');
      url.searchParams.delete('retry_after');
      window.history.replaceState(window.history.state, '', url);
    }
    if (!valid) return;
    const abort = new AbortController();
    void fetch('/api/auth/desktop/request?request=' + encodeURIComponent(requestId), { signal: abort.signal, cache: 'no-store' })
      .then(async response => {
        if (response.status === 401) { setLogin(true); return; }
        const body = await response.json().catch(() => null) as (Authorization & { error?: string }) | null;
        if (!response.ok || !body) throw new Error(body?.error || '无法读取授权请求');
        setAuthorization(body);
      }).catch((cause: unknown) => { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : '网络连接失败，请刷新重试'); });
    return () => abort.abort();
  }, [requestId, valid]);
  const confirm = async (approve: boolean) => {
    if (!authorization || busy) return;
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/auth/desktop/confirm', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId, approve, userId: authorization.user.id }) });
      if (response.status === 401) { setLogin(true); return; }
      const body = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(body?.error || '确认失败');
      setDone(approve ? '已允许登录，请返回 HitsoundBox 客户端。' : '已拒绝此次登录请求。');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '网络连接失败，请重试'); }
    finally { setBusy(false); }
  };
  const state = authorization?.state;
  return <main className="flex min-h-dvh items-center justify-center bg-[#0b0a14] px-5 py-16 text-[var(--hsb-ink-1,#f5f3fb)]">
    <section className="w-full max-w-lg rounded-[var(--hsb-radius-bento,22px)] border border-[var(--hsb-border-subtle,rgb(215_208_255/9%))] bg-[rgb(24_21_40/84%)] p-8 shadow-[var(--hsb-shadow-apple-glass)] backdrop-blur-2xl backdrop-saturate-[180%]">
      <a className="mb-8 inline-flex items-center gap-2 rounded-[var(--hsb-radius-control,8px)] transition-[opacity,transform] duration-[var(--hsb-dur-hover-in,160ms)] ease-[var(--hsb-spring-smooth)] hover:opacity-90 active:scale-[0.98]" href="/"><BrandLogo /></a>
      <p className="mb-2 font-[var(--hsb-font-text)] text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--hsb-ink-3,#938cbe)]">DESKTOP AUTHORIZATION</p>
      <h1 className="mb-3 font-[var(--hsb-font-display)] text-2xl font-semibold tracking-[-0.02em] text-[var(--hsb-ink-1,#f5f3fb)] [text-wrap:balance]">登录 Windows 客户端</h1>
      <p className="mb-6 text-sm leading-6 text-[var(--hsb-ink-2,#a9a3c4)] [text-wrap:pretty]">请核对客户端与此页显示的验证码。仅在你刚刚从自己的 HitsoundBox 客户端发起登录时继续。</p>
      {!valid ? <p role="alert" className="rounded-[12px] border border-[rgb(240_206_137/28%)] bg-[rgb(240_206_137/10%)] px-4 py-3 text-sm text-[#f0ce89]">授权链接无效。请在客户端重新发起登录。</p> : done ? <p role="status" className="rounded-[12px] border border-[rgb(140_224_196/28%)] bg-[rgb(140_224_196/10%)] px-4 py-3 text-sm text-[#8ce0c4]">{done}</p> : login ?
        <a className="inline-flex h-11 items-center justify-center rounded-[12px] bg-[#ff66ab] px-6 text-sm font-semibold text-[#251522] shadow-[inset_0_1px_0_rgb(255_255_255/28%),0_8px_24px_-10px_rgb(255_102_171/55%)] transition-[background-color,transform] duration-[var(--hsb-dur-hover-in,160ms)] ease-[var(--hsb-spring-smooth)] hover:bg-[#ff7db8] active:scale-[0.98]"
          href={'/api/auth/osu?next=' + encodeURIComponent('/desktop-login?request=' + requestId)}>使用 osu! 登录</a> :
        authorization ? <>
          <p className="text-sm text-[var(--hsb-ink-2,#a9a3c4)]">当前账号：<strong className="font-semibold text-[var(--hsb-ink-1,#f5f3fb)]">{authorization.user.username}</strong></p>
          <p className="my-6 rounded-[12px] border border-[var(--hsb-border-subtle,rgb(215_208_255/9%))] bg-[var(--hsb-fill-1,rgb(255_255_255/5%))] px-5 py-4 text-center font-mono text-3xl font-semibold tracking-[0.2em] text-[var(--hsb-accent-text,#ffb4d5)] tabular-nums shadow-[var(--hsb-rim-top),var(--hsb-rim-bottom)]">{authorization.userCode}</p>
          {state === 'pending' && authorization.expiresAt > now ? <>
            <p className="mb-6 text-sm leading-6 text-[var(--hsb-ink-2,#a9a3c4)] [text-wrap:pretty]">允许后，客户端将使用此账号访问音效库与云端功能。授权请求在创建后 10 分钟过期。</p>
            <div className="flex flex-wrap gap-3">
              <button disabled={busy} className="inline-flex h-11 items-center justify-center rounded-[12px] bg-[#ff66ab] px-6 text-sm font-semibold text-[#251522] shadow-[inset_0_1px_0_rgb(255_255_255/28%),0_8px_24px_-10px_rgb(255_102_171/55%)] transition-[background-color,opacity,transform] duration-[var(--hsb-dur-hover-in,160ms)] ease-[var(--hsb-spring-smooth)] hover:bg-[#ff7db8] active:scale-[0.98] disabled:opacity-50" onClick={() => void confirm(true)}>允许登录</button>
              <button disabled={busy} className="inline-flex h-11 items-center justify-center rounded-[12px] border border-[var(--hsb-border-subtle,rgb(215_208_255/9%))] bg-[var(--hsb-fill-2,rgb(255_255_255/8%))] px-6 text-sm font-semibold text-[var(--hsb-ink-1,#f5f3fb)] shadow-[var(--hsb-rim-top)] transition-[background-color,border-color,opacity,transform] duration-[var(--hsb-dur-hover-in,160ms)] ease-[var(--hsb-spring-smooth)] hover:border-[var(--hsb-border-hover-apple)] hover:bg-[var(--hsb-fill-3,rgb(255_255_255/12%))] active:scale-[0.98] disabled:opacity-50" onClick={() => void confirm(false)}>拒绝</button>
            </div>
          </> : <p className="text-sm text-[var(--hsb-ink-2,#a9a3c4)]">此请求已处理或过期。请返回客户端，必要时重新发起登录。</p>}
        </> : !error && <p role="status" className="text-sm text-[var(--hsb-ink-2,#a9a3c4)]">正在读取授权请求…</p>}
      {error && <p className="mt-5 rounded-[12px] border border-[rgb(240_206_137/28%)] bg-[rgb(240_206_137/10%)] px-4 py-3 text-sm text-[#f0ce89]" role="alert">{error}</p>}
    </section>
  </main>;
}
