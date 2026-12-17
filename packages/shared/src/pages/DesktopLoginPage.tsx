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
  return <main className="min-h-dvh bg-[#0f0e19] px-5 py-16 text-[#f5f3f7]">
    <section className="mx-auto max-w-lg rounded-2xl border border-[#312d4c] bg-[#1a172b] p-7">
      <a className="mb-9 flex items-center gap-2 rounded-lg transition-[opacity,transform] hover:opacity-90 active:scale-[0.98]" href="/"><BrandLogo /></a>
      <h1 className="mb-3 text-2xl font-semibold">登录 Windows 客户端</h1>
      <p className="mb-6 text-sm leading-6 text-[#a5a0c0]">请核对客户端与此页显示的验证码。仅在你刚刚从自己的 HitsoundBox 客户端发起登录时继续。</p>
      {!valid ? <p role="alert">授权链接无效。请在客户端重新发起登录。</p> : done ? <p role="status">{done}</p> : login ?
        <a className="inline-block rounded-lg bg-[#ff66ab] px-5 py-3 font-medium text-[#251522] transition-[background-color,transform] hover:bg-[#ff80ba] active:scale-[0.98]"
          href={'/api/auth/osu?next=' + encodeURIComponent('/desktop-login?request=' + requestId)}>使用 osu! 登录</a> :
        authorization ? <>
          <p className="text-sm">当前账号：<strong>{authorization.user.username}</strong></p>
          <p className="my-6 rounded-lg bg-[#12111f] px-5 py-4 text-center font-mono text-3xl tracking-widest text-[#ffb4d5]">{authorization.userCode}</p>
          {state === 'pending' && authorization.expiresAt > now ? <>
            <p className="mb-5 text-sm leading-6 text-[#a5a0c0]">允许后，客户端将使用此账号访问音效库与云端功能。授权请求在创建后 10 分钟过期。</p>
            <div className="flex flex-wrap gap-3">
              <button disabled={busy} className="rounded-lg bg-[#ff66ab] px-5 py-3 font-medium text-[#251522] transition-[background-color,opacity,transform] hover:bg-[#ff80ba] active:scale-[0.98] disabled:opacity-50" onClick={() => void confirm(true)}>允许登录</button>
              <button disabled={busy} className="rounded-lg border border-[#4c476b] px-5 py-3 transition-[background-color,border-color,opacity,transform] hover:border-[#6a6394] hover:bg-[#2a2742] active:scale-[0.98] disabled:opacity-50" onClick={() => void confirm(false)}>拒绝</button>
            </div>
          </> : <p>此请求已处理或过期。请返回客户端，必要时重新发起登录。</p>}
        </> : !error && <p role="status">正在读取授权请求…</p>}
      {error && <p className="mt-5 text-[#f0ce89]" role="alert">{error}</p>}
    </section>
  </main>;
}
