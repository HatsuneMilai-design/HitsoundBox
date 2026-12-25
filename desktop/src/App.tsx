import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useStore } from './store';
import { startSiteEvents, stopSiteEvents } from './lib/siteEvents';
import { captureHistoryEntry, editorReturnHistoryState, consumeEditorReturn, restoreEditorReturnScroll } from './lib/editorReturn';
import { pathForRoute, routeFromPath, titleForRoute } from './lib/route';
import { Toaster } from '@/components/ui/sonner';
import { cancelAll, ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import TutorialGate from '@/components/tutorial/TutorialGate';
import GlobalVolumeHud from '@/components/GlobalVolumeHud';
import UserSoundDownloadTray from '@/components/UserSoundDownloadTray';
import HelpButton from '@/components/HelpButton';
import MascotWidget from '@/components/mascot/MascotWidget';
import { useMascotSettings } from '@/components/mascot/mascotSettings';
import AppErrorBoundary from '@/components/AppErrorBoundary';
import { useDeviceAdaptation } from './lib/useDeviceAdaptation';
import { installPointerFocusGuard } from './lib/pointerFocusGuard';
import { installDesktopContextMenuGuard } from './lib/contextMenuGuard';
import { installDesktopShortcutGuard } from './lib/desktopShortcutGuard';
import './App.css';
import { createEditorTransferApi } from './editor/cloud/transferApi';
import { clearTransferRequest, requestOpenTransfer } from './editor/cloud/transferInbox';
import { requestLeave } from './lib/leaveGuard';
import { clearWorkshopEdit } from './workshop/libraryRequest';
import { resolveLoginErrorMessage } from './lib/loginError';
import { DesktopShell } from './desktop/DesktopShell';
import { useDesktopStore } from './desktop/desktopStore';
import { NotificationPushBridge } from './components/social/NotificationPushBridge';
import { FpsOverlay } from './components/FpsOverlay';

const DesktopLoginPage = lazy(() => import('./pages/DesktopLoginPage'));
const LibraryDetailDialog = lazy(() => import('./components/LibraryDetailDialog'));
const EditorTransferGate = lazy(() =>
  import('./components/editor-transfers/EditorTransferGate').then((m) => ({
    default: m.EditorTransferGate,
  })),
);

const pageFallback = <div className="h-dvh w-screen bg-[#0f0e19]" />;

export default function App() {
  return /^\/desktop-login\/?$/.test(window.location.pathname) ? (
    <Suspense fallback={pageFallback}>
      <DesktopLoginPage />
    </Suspense>
  ) : (
    <MainApp />
  );
}

function MainApp() {
  const adaptDevice = useDeviceAdaptation();
  const view = useStore((s) => s.view);
  const viewUserId = useStore((s) => s.viewUserId);
  const adminTab = useStore((s) => s.adminTab);
  const liveRoomCode = useStore((s) => s.liveRoomCode);
  const modQueueOsuId = useStore((s) => s.modQueueOsuId);
  const eventPostId = useStore((s) => s.eventPostId)
  const modQueueTab = useStore((s) => s.modQueueTab);
  const user = useStore((s) => s.user);
  useLayoutEffect(() => cancelAll, [view, user?.id]);
  const meChecked = useStore((s) => s.meChecked);
  const [transferApi] = useState(() => createEditorTransferApi());
  const transferUserId = user?.osu_id ?? null;
  const fetchMe = useStore((s) => s.fetchMe);
  const setRoute = useStore((s) => s.setRoute);
  const libraryDetail = useStore((s) => s.libraryDetail);
  const closeLibraryDetail = useStore((s) => s.closeLibraryDetail);
  const isFullscreen = useDesktopStore((s) => s.isFullscreen);
  const showFps = useDesktopStore((s) => s.settings.showFps);
  const performanceMode = useDesktopStore((s) => s.settings.performanceMode);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (performanceMode) document.documentElement.dataset.performanceMode = 'true';
    else delete document.documentElement.dataset.performanceMode;
  }, [performanceMode]);

  useEffect(() => restoreEditorReturnScroll(), [view, viewUserId]);
  useEffect(() => installPointerFocusGuard(), []);
  useEffect(() => installDesktopContextMenuGuard(), []);
  useEffect(() => installDesktopShortcutGuard(), []);

  useEffect(() => {
    void fetchMe();
  }, [fetchMe]);
  useEffect(() => {
    if (!meChecked) return;
    startSiteEvents({ authKey: user ? `${user.id}:${user.role ?? ''}` : 'guest' });
  }, [meChecked, user]);
  useEffect(() => () => stopSiteEvents(), []);
  useEffect(() => {
    clearTransferRequest();
  }, [transferUserId]);
  useEffect(() => {
    if (view !== 'workshop') clearWorkshopEdit();
  }, [view]);
  useEffect(() => {
    closeLibraryDetail();
  }, [view, closeLibraryDetail]);

  useEffect(() => {
    const u = new URL(window.location.href);
    const hasLoginError = u.searchParams.has('login_error');
    const hasRetryAfter = u.searchParams.has('retry_after');
    if (!hasLoginError && !hasRetryAfter) return;
    const msg = resolveLoginErrorMessage(u.searchParams.get('login_error'), u.searchParams.get('retry_after'));
    if (msg) toast.error(msg, { duration: 8000 });
    u.searchParams.delete('login_error');
    u.searchParams.delete('retry_after');
    const qs = u.searchParams.toString();
    window.history.replaceState(window.history.state, '', u.pathname + (qs ? `?${qs}` : '') + u.hash);
  }, []);

  const restoreEntry = useRef<() => void>(() => {});
  const firstRouteSync = useRef(true);
  useEffect(() => {
    const route = { view, viewUserId, adminTab, liveRoomCode, modQueueOsuId, eventPostId, modQueueTab };
    const path = pathForRoute(route);
    document.title = titleForRoute(route);
    if (window.location.pathname !== path) {
      if (firstRouteSync.current) {
        window.history.replaceState(window.history.state, '', path + window.location.search + window.location.hash);
      } else {
        window.history.pushState(view === 'editor' ? editorReturnHistoryState() : null, '', path);
      }
    }
    restoreEntry.current = captureHistoryEntry();
    firstRouteSync.current = false;
  }, [view, viewUserId, adminTab, liveRoomCode, modQueueOsuId, eventPostId, modQueueTab]);

  useEffect(() => {
    const onPop = () => {
      if (consumeEditorReturn()) {
        const route = routeFromPath(window.location.pathname);
        useStore.setState({
          ...route,
          adminTab: route.adminTab ?? 'dashboard',
          liveRoomCode: route.liveRoomCode ?? null,
          modQueueOsuId: route.modQueueOsuId ?? null,
          eventPostId: route.eventPostId ?? null,
          modQueueTab: route.modQueueTab ?? 'events',
        });
        if (route.view === 'changelog') useStore.getState().syncChangelogTargetFromLocation();
        return;
      }
      const nextRoute = routeFromPath(window.location.pathname);
      if (setRoute(nextRoute)) {
        restoreEntry.current = captureHistoryEntry();
        if (nextRoute.view === 'changelog') useStore.getState().syncChangelogTargetFromLocation();
        return;
      }
      restoreEntry.current();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [setRoute]);

  const mascotSettings = useMascotSettings();
  const shownView = view;
  const shownUserId = view === 'user' ? viewUserId : null;
  const tutorialView =
    shownView === 'user' && user && shownUserId === user.osu_id ? 'profile' : shownView;

  return (
    <>
      {user?.status === 'warning' && (
        <div
          className={`fixed left-16 right-0 z-60 flex items-center justify-center gap-2 bg-amber-500/90 px-4 py-1 text-[11px] font-medium text-black ${
            isFullscreen ? 'top-0' : 'top-11'
          }`}
        >
          ⚠️ 账号处于警告状态{user.status_reason ? `：${user.status_reason}` : ''}（功能不受限制，请遵守社区规范）
        </div>
      )}
      <AppErrorBoundary resetKey={`${shownView}:${shownUserId ?? ''}:${modQueueOsuId ?? ''}`}>
        <DesktopShell shownView={shownView} shownUserId={shownUserId} />
      </AppErrorBoundary>
      {libraryDetail && (
        <Suspense fallback={null}>
          <LibraryDetailDialog />
        </Suspense>
      )}
      <ConfirmDialogHost />
      <Toaster
        theme="dark"
        visibleToasts={adaptDevice && shownView === 'editor' ? 1 : undefined}
        position={shownView === 'editor' ? 'top-left' : 'bottom-right'}
        toastOptions={
          shownView === 'editor'
            ? {
                style: {
                  maxHeight: adaptDevice
                    ? 'var(--editor-toast-height, max(48px, calc(100dvh - var(--editor-toast-top, 88px) - 12px)))'
                    : 'max(48px, calc(100dvh - var(--editor-toast-top, 88px) - 12px))',
                  overflowY: 'auto',
                },
              }
            : undefined
        }
        style={
          shownView === 'editor'
            ? {
                left: 'var(--editor-toast-left, 76px)',
                top: 'var(--editor-toast-top, 84px)',
                right: 'auto',
                bottom: 'auto',
                width: 'var(--editor-toast-width, min(360px, calc(100vw - 92px)))',
                zIndex: 105,
              }
            : { zIndex: 105 }
        }
      />
      <TutorialGate activeView={tutorialView} />
      {transferUserId !== null && (
        <Suspense fallback={null}>
          <EditorTransferGate
            key={transferUserId}
            userId={transferUserId}
            api={transferApi}
            onAccept={(transfer) => {
              const openTransfer = () => {
                useStore.getState().setView('editor');
                requestOpenTransfer(transfer.id, transferUserId);
              };
              if (useStore.getState().view === 'editor') openTransfer();
              else requestLeave(openTransfer);
            }}
          />
        </Suspense>
      )}
      {shownView !== 'editor' && <HelpButton />}
      <GlobalVolumeHud isEditor={shownView === 'editor'} allowBackgroundTransport />
      <UserSoundDownloadTray />
      <NotificationPushBridge />
      {showFps && <FpsOverlay />}
      {mascotSettings.enabled && <MascotWidget />}
    </>
  );
}
