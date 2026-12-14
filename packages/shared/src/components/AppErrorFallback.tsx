import { AlertTriangle, RefreshCw } from 'lucide-react';
import type { ErrorMode } from '../lib/chunkRecovery';
import { usePageReady } from '../lib/pageTransition';

export default function ErrorFallback({ mode }: { mode: ErrorMode }) {
  usePageReady(mode !== 'reloading');
  if (mode === 'reloading') return <div className="h-dvh w-screen bg-[#0f0e19]" />;
  const chunk = mode === 'chunk';
  return (
    <main role="alert" className="flex min-h-dvh w-full items-center justify-center bg-[#0f0e19] px-6 py-10 text-white">
      <div className="w-full max-w-[420px] rounded-xl border border-[#28243c] bg-[#181628] px-7 py-8 text-center shadow-[0_18px_48px_rgba(0,0,0,0.45)]">
        <AlertTriangle size={28} aria-hidden="true" className="mx-auto text-[#FF66AB]" />
        <h1 className="mt-4 text-lg font-semibold">{chunk ? '页面没能加载' : '页面出错了'}</h1>
        <p className="mt-2 text-balance text-sm leading-6 text-[#a6a2c1]">
          {chunk ? '网站可能刚刚更新，或网络不稳定。刷新页面后一般就能恢复。' : '刷新页面后再试一次。'}
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex h-9 items-center gap-2 rounded-md bg-[#FF66AB] px-4 text-sm font-medium text-[#24141e] transition-colors hover:bg-[#ff85bd] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF66AB]"
          >
            <RefreshCw size={15} aria-hidden="true" />
            刷新页面
          </button>
          {window.location.pathname !== '/' && (
            <button
              type="button"
              onClick={() => window.location.assign('/')}
              className="inline-flex h-9 items-center rounded-md border border-[#353050] px-4 text-sm text-[#e3e1ef] transition-colors hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF66AB]"
            >
              回到首页
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
