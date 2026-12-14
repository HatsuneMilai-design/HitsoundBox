import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.tsx';
import AppErrorBoundary from './components/AppErrorBoundary.tsx';
import { installCustomCursorVars } from './lib/customCursors';
import { installTauriDesktopBridge } from './lib/desktopBridge';

if (typeof window !== 'undefined' && window.location.search.includes('_hsb_boot=')) {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('_hsb_boot')) {
      url.searchParams.delete('_hsb_boot');
      window.history.replaceState(
        window.history.state,
        '',
        `${url.pathname}${url.search}${url.hash}`,
      );
    }
  } catch {
    // Ignore malformed URL edge cases
  }
}

installTauriDesktopBridge();
installCustomCursorVars();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
