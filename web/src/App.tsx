import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useStore } from './store'
import { startSiteEvents, stopSiteEvents } from './lib/siteEvents'
import { captureHistoryEntry, editorReturnHistoryState, consumeEditorReturn, restoreEditorReturnScroll } from './lib/editorReturn'
import { profileView, pathForRoute, routeFromPath, titleForRoute } from './lib/route'
import { usePageTransition } from './lib/pageTransition'
import LibraryPage from './pages/LibraryPage'
import { Toaster } from '@/components/ui/sonner'
import { cancelAll, ConfirmDialogHost } from '@/components/ui/confirm-dialog'
import BrowserCompatibilityWarning from '@/components/BrowserCompatibilityWarning'
import { detectUnsupportedAudioBrowser, isBrowserAudioWarningDismissed } from '@/lib/browserCompatibility'
import TutorialGate from '@/components/tutorial/TutorialGate'
import GlobalVolumeHud from '@/components/GlobalVolumeHud'
import UserSoundDownloadTray from '@/components/UserSoundDownloadTray'
import MascotWidget from '@/components/mascot/MascotWidget'
import { useMascotSettings } from '@/components/mascot/mascotSettings'
import AppErrorBoundary from '@/components/AppErrorBoundary'
import { WebCustomCursor } from '@/components/WebCustomCursor'
import { FpsOverlay } from '@/components/FpsOverlay'
import { NotificationPushBridge } from '@/components/social/NotificationPushBridge'
import MobileBottomNav from '@/components/MobileBottomNav'
import { useWebSettings } from './lib/webSettings'
import { useDeviceAdaptation } from './lib/useDeviceAdaptation'
import { installPointerFocusGuard } from './lib/pointerFocusGuard'
import './App.css'
import { createEditorTransferApi } from './editor/cloud/transferApi'
import { clearTransferRequest, requestOpenTransfer } from './editor/cloud/transferInbox'
import { requestLeave } from './lib/leaveGuard'
import { clearWorkshopEdit } from './workshop/libraryRequest'
import { resolveLoginErrorMessage } from './lib/loginError'

// 路由级与弹窗级拆包：非首屏页面与按需弹窗延迟加载，减小初始 bundle
const ProfilePage = lazy(() => import('./pages/ProfilePage'))
const UserProfilePage = lazy(() => import('./pages/UserProfilePage'))
const AdminPage = lazy(() => import('./pages/AdminPage'))
const EditorView = lazy(() => import('./editor/EditorView'))
const ChangelogPage = lazy(() => import('./pages/ChangelogPage'))
const WorkshopPage = lazy(() => import('./pages/WorkshopPage'))
const ModQueuePage = lazy(() => import('./pages/ModQueuePage'))
const DesktopDownloadPage = lazy(() => import('./pages/DesktopDownloadPage'))
const LicensesPage = lazy(() => import('./pages/LicensesPage'))
const DesktopLoginPage = lazy(() => import('./pages/DesktopLoginPage'))
const LibraryDetailDialog = lazy(() => import('./components/LibraryDetailDialog'))
const EditorTransferGate = lazy(() =>
  import('./components/editor-transfers/EditorTransferGate').then((m) => ({ default: m.EditorTransferGate })),
)

// 页面代码下载中：上面盖着跳转加载动画（index.html #page-loader，lib/pageTransition.ts），这里只留底色
const pageFallback = <div className="h-dvh w-screen bg-[#0b0b11]" />

/** 跳转动画按「页面」认：公开用户页与队列页按目标 ID 区分。 */
const routeKeyOf = (view: string, viewUserId: number | null, modQueueOsuId: number | null) =>
  view === 'user'
    ? `user:${viewUserId ?? ''}`
    : view === 'modqueue'
      ? `modqueue:${modQueueOsuId ?? ''}`
      : view

export default function App() {
  return (
    <>
      <WebCustomCursor />
      {/^\/desktop-login\/?$/.test(window.location.pathname) ? <Suspense fallback={pageFallback}><DesktopLoginPage /></Suspense> : <MainApp />}
    </>
  )
}
function MainApp() {
  // Tutorial captures focus in a layout effect, so block it from the first render.
  const [warningBrowser] = useState(() => isBrowserAudioWarningDismissed() ? null : detectUnsupportedAudioBrowser())
  const [compatWarningOpen, setCompatWarningOpen] = useState(warningBrowser !== null)
  const adaptDevice = useDeviceAdaptation()
  const mascotSettings = useMascotSettings()
  const webSettings = useWebSettings()
  const view = useStore((s) => s.view)
  const viewUserId = useStore((s) => s.viewUserId)
  const adminTab = useStore((s) => s.adminTab)
  const liveRoomCode = useStore((s) => s.liveRoomCode)
  const modQueueOsuId = useStore((s) => s.modQueueOsuId)
  const eventPostId = useStore((s) => s.eventPostId)
  const modQueueTab = useStore((s) => s.modQueueTab)
  const user = useStore((s) => s.user)
  useLayoutEffect(() => cancelAll, [view, user?.id])
  const meChecked = useStore((s) => s.meChecked)
  const [transferApi] = useState(() => createEditorTransferApi())
  const transferUserId = user?.osu_id ?? null
  const fetchMe = useStore((s) => s.fetchMe)
  const setRoute = useStore((s) => s.setRoute)
  const libraryDetail = useStore((s) => s.libraryDetail)
  const closeLibraryDetail = useStore((s) => s.closeLibraryDetail)
  // 跳转加载动画（2026-10-09）：地址一变先淡入盖住旧页，盖严后才渲染新页（shown），新页内容好了再淡出
  const shown = usePageTransition(routeKeyOf(view, viewUserId, modQueueOsuId))
  const [shownView, shownTarget] = shown.key.split(':')
  useEffect(() => restoreEditorReturnScroll(), [shown.key, shown.epoch])
  useEffect(() => installPointerFocusGuard(), [])
  useEffect(() => {
    if (typeof document === 'undefined') return
    if (webSettings.performanceMode) document.documentElement.dataset.performanceMode = 'true'
    else delete document.documentElement.dataset.performanceMode
  }, [webSettings.performanceMode])
  const shownUserId = shownView === 'user' && shownTarget ? Number(shownTarget) : null
  const shownModQueueOsuId = shownView === 'modqueue' && shownTarget ? Number(shownTarget) : null

  useEffect(() => {
    void fetchMe()
  }, [fetchMe])
  useEffect(() => {
    if (!meChecked) return
    startSiteEvents({ authKey: user ? `${user.id}:${user.role ?? ''}` : 'guest' })
  }, [meChecked, user])
  useEffect(() => () => stopSiteEvents(), [])
  useEffect(() => { clearTransferRequest() }, [transferUserId])
  useEffect(() => { if (view !== 'workshop') clearWorkshopEdit() }, [view])
  // 详情弹窗只属于当前页面；前进/后退或切换页面时一起收起。
  useEffect(() => { closeLibraryDetail() }, [view, closeLibraryDetail])

  // OAuth 回调失败会 302 回 /?login_error=...（避免在回调地址上反复触发 code 交换）；
  // 这里 toast 出来并从地址栏抹掉，刷新不再重复提示。
  useEffect(() => {
    const u = new URL(window.location.href)
    const hasLoginError = u.searchParams.has('login_error')
    const hasRetryAfter = u.searchParams.has('retry_after')
    if (!hasLoginError && !hasRetryAfter) return
    const msg = resolveLoginErrorMessage(u.searchParams.get('login_error'), u.searchParams.get('retry_after'))
    if (msg) toast.error(msg, { duration: 8000 })
    u.searchParams.delete('login_error')
    u.searchParams.delete('retry_after')
    const qs = u.searchParams.toString()
    window.history.replaceState(window.history.state, '', u.pathname + (qs ? `?${qs}` : '') + u.hash)
  }, [])

  // 页面地址（2026-10-08，lib/route.ts）：切页面 → 地址栏加一条历史（首次只规范化地址，用 replace 不多留一条）；
  // 浏览器前进 / 后退 → 按地址切回页面。标签页标题跟着页面走。后台分页同样进地址（/admin/<分页>）。
  const restoreEntry = useRef<() => void>(() => {})
  const firstRouteSync = useRef(true)
  useEffect(() => {
    const route = { view, viewUserId, adminTab, liveRoomCode, modQueueOsuId, eventPostId, modQueueTab }
    const path = pathForRoute(route)
    document.title = titleForRoute(route)
    if (window.location.pathname !== path) {
      if (firstRouteSync.current) window.history.replaceState(window.history.state, '', path + window.location.search + window.location.hash)
      else window.history.pushState(view === 'editor' ? editorReturnHistoryState() : null, '', path)
    }
    restoreEntry.current = captureHistoryEntry()
    firstRouteSync.current = false
  }, [view, viewUserId, adminTab, liveRoomCode, modQueueOsuId, eventPostId, modQueueTab])
  useEffect(() => {
    const onPop = () => {
      if (consumeEditorReturn()) {
        const route = routeFromPath(window.location.pathname)
        useStore.setState({ ...route, adminTab: route.adminTab ?? 'dashboard', liveRoomCode: route.liveRoomCode ?? null, modQueueOsuId: route.modQueueOsuId ?? null, eventPostId: route.eventPostId ?? null, modQueueTab: route.modQueueTab ?? 'events' })
        if (route.view === 'changelog') useStore.getState().syncChangelogTargetFromLocation()
        return
      }
      // 被离开守卫拦下（编辑器有未保存修改，弹窗询问中；2026-10-08）：浏览器已经改了地址，先退回当前页面的地址。
      const nextRoute = routeFromPath(window.location.pathname)
      if (setRoute(nextRoute)) {
        restoreEntry.current = captureHistoryEntry()
        if (nextRoute.view === 'changelog') useStore.getState().syncChangelogTargetFromLocation()
        return
      }
      restoreEntry.current()
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [setRoute])

  return (
    <>
      {/* account warning banner (status='warning' keeps full access) */}
      {user?.status === 'warning' && (
        <div className="fixed inset-x-0 top-0 z-60 flex items-center justify-center gap-2 bg-amber-500/90 px-4 py-1 text-[11px] font-medium text-black">
          ⚠️ 账号处于警告状态{user.status_reason ? `：${user.status_reason}` : ''}（功能不受限制，请遵守社区规范）
        </div>
      )}
      <AppErrorBoundary resetKey={shown.key}>
        <Suspense fallback={pageFallback}>
          {shownView === 'editor' ? (
            <EditorView />
          ) : shownView === 'profile' ? (
            <ProfilePage />
          ) : shownView === 'user' ? (
            user && shownUserId === user.osu_id ? <ProfilePage /> : <UserProfilePage />
          ) : shownView === 'workshop' ? (
            <WorkshopPage />
          ) : shownView === 'modqueue' ? (
            <ModQueuePage osuId={shownModQueueOsuId} />
          ) : shownView === 'changelog' ? (
            <ChangelogPage />
          ) : shownView === 'download' ? (
            <DesktopDownloadPage />
          ) : shownView === 'licenses' ? (
            <LicensesPage />
          ) : shownView === 'admin' ? (
            <AdminPage />
          ) : (
            <LibraryPage />
          )}
        </Suspense>
      </AppErrorBoundary>
      {libraryDetail && (
        <Suspense fallback={null}>
          <LibraryDetailDialog />
        </Suspense>
      )}
      <ConfirmDialogHost />
      <BrowserCompatibilityWarning
        initialBrowser={warningBrowser}
        onOpenChange={setCompatWarningOpen}
        onOpenDownload={() => useStore.getState().setView('download')}
      />
      <Toaster theme="dark" visibleToasts={adaptDevice && shownView === 'editor' ? 1 : undefined} position={shownView === 'editor' ? 'top-left' : 'bottom-right'} toastOptions={shownView === 'editor' ? {
        style: { maxHeight: adaptDevice ? 'var(--editor-toast-height, max(48px, calc(100dvh - var(--editor-toast-top, 56px) - 12px)))' : 'max(48px, calc(100dvh - var(--editor-toast-top, 56px) - 12px))', overflowY: 'auto' },
      } : undefined} style={shownView === 'editor' ? {
        left: 'var(--editor-toast-left, 8px)',
        top: 'var(--editor-toast-top, 56px)',
        right: 'auto',
        bottom: 'auto',
        width: 'var(--editor-toast-width, min(360px, calc(100vw - 16px)))',
        zIndex: 105,
      } : { zIndex: 105 }} />
      <TutorialGate blocked={compatWarningOpen} activeView={profileView(shownView, shownUserId, user?.osu_id ?? null)} />
      {transferUserId !== null && (
        <Suspense fallback={null}>
          <EditorTransferGate key={transferUserId} userId={transferUserId} api={transferApi} onAccept={(transfer) => {
            const openTransfer = () => {
              useStore.getState().setView('editor')
              requestOpenTransfer(transfer.id, transferUserId)
            }
            if (useStore.getState().view === 'editor') openTransfer()
            else requestLeave(openTransfer)
          }} />
        </Suspense>
      )}
      {mascotSettings.enabled && <MascotWidget />}
      <NotificationPushBridge />
      {webSettings.showFps && <FpsOverlay />}
      <GlobalVolumeHud isEditor={shownView === 'editor'} />
      <UserSoundDownloadTray />
      {shownView !== 'editor' && <MobileBottomNav />}
    </>
  )
}
