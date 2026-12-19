import { canAutoReload, markAutoReload, sessionStore } from './lib/chunkRecovery'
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

// Share the boundary's cooldown even when both handlers see the same failed import.
window.addEventListener('vite:preloadError', (event) => {
  const storage = sessionStore();
  const now = Date.now();
  if (!canAutoReload(storage, now) || !markAutoReload(storage, now)) return;
  event.preventDefault();
  window.location.reload();
});

// 生产环境注册 PWA 壳缓存；开发环境不注册，避免 Service Worker 干扰 HMR。
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {
      /* 浏览器禁用或非安全上下文：保持普通网页行为 */
    });
  });
}
