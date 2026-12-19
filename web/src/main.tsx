import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import AppErrorBoundary from './components/AppErrorBoundary.tsx'
import { installCustomCursorVars } from './lib/customCursors'

installCustomCursorVars()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
)

// 发版窗口期旧标签页懒加载失效分包时，15 秒内最多自动刷新一次以载入最新入口资源。
const PRELOAD_RELOAD_KEY = 'hsb:preload-reload-at';
const PRELOAD_RELOAD_COOLDOWN_MS = 15_000;
window.addEventListener('vite:preloadError', (event) => {
  try {
    const now = Date.now();
    const last = Number(window.sessionStorage.getItem(PRELOAD_RELOAD_KEY) || '0');
    if (Number.isFinite(last) && now - last < PRELOAD_RELOAD_COOLDOWN_MS) return;
    window.sessionStorage.setItem(PRELOAD_RELOAD_KEY, String(now));
    event.preventDefault();
    window.location.reload();
  } catch {
    /* sessionStorage 受限时交由 AppErrorBoundary 兜底展示刷新入口 */
  }
});

// 生产环境注册 PWA 壳缓存；开发环境不注册，避免 Service Worker 干扰 HMR。
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {
      /* 浏览器禁用或非安全上下文：保持普通网页行为 */
    });
  });
}
