import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  AudioLines,
  Bell,
  CheckCheck,
  CircleHelp,
  Keyboard,
  Library,
  ListMusic,
  LogIn,
  LogOut,
  MessageSquare,
  MessageSquareReply,
  Music2,
  NotebookText,
  PackagePlus,
  Radio,
  RefreshCw,
  Rocket,
  ShieldCheck,
  SlidersHorizontal,
  User as UserIcon,
  Waypoints,
  Wrench,
} from 'lucide-react';
import guestAvatarUrl from '@/assets/guest-avatar.webp';
import { toast } from 'sonner';
import { useStore, type View } from '@/store';
import { emitDesktopHostMessage, setDesktopBridgeIdentity, syncDesktopSignedInCookie } from '@/lib/desktopBridge';
import { fetchNotificationsApi, markNotificationsReadApi, resetApiSession } from '@/lib/api';
import { parseUtcDate } from '@/lib/format';
import { openTransferInbox } from '@/editor/cloud/transferInbox';
import { TUTORIAL_DEMO_EVENT, type TutorialDemoDetail } from '@/lib/tutorial';
import { eventNotification } from '@/lib/eventNotification';
import type { NotificationItem } from '@/types';
import { useDesktopStore } from './desktopStore';
import { attachSidebarDragListeners, createSidebarHoverGuard } from './sidebarHoverGuard';
import { authLogout, authRefreshUser, openExternalUrl } from './tauriApi';
import { checkForAppUpdate, useUpdaterStore } from './updater';
import { applyFrontendOtaAndReload, useFrontendOtaStore } from './frontendOta';
import { openLiveStatusModal } from '@/lib/liveStatusModal';
import { useSiteEvents } from '@/lib/siteEvents';
import './Sidebar.css';

interface ModuleNavItem {
  id: View;
  label: string;
  icon: typeof Library;
}

interface UtilityNavItem {
  id: 'changelog' | 'settings';
  label: string;
  icon: typeof NotebookText;
}

const MODULE_NAV: ModuleNavItem[] = [
  { id: 'library', label: '音效库', icon: Library },
  { id: 'editor', label: '编辑器', icon: Waypoints },
  { id: 'workshop', label: '工坊', icon: SlidersHorizontal },
  { id: 'beatmaps', label: '本地谱面库', icon: Music2 },
  { id: 'modqueue', label: '活动', icon: ListMusic },
];

const UTILITY_NAV: UtilityNavItem[] = [
  { id: 'changelog', label: '更新日志', icon: NotebookText },
  { id: 'settings', label: '设置', icon: Wrench },
];

const NOTIF_ICONS: Record<string, typeof Bell> = {
  library_published: Rocket,
  library_version: PackagePlus,
  comment: MessageSquare,
  comment_reply: MessageSquareReply,
  changelog: NotebookText,
  mod_queue_submission: ListMusic,
  mod_queue_read: ListMusic,
  mod_queue_note: ListMusic,
  newcomer_event_review: ListMusic,
  live_started: Radio,
};

function describeNotification(n: NotificationItem): string {
  if (n.type === 'changelog') {
    const title = n.payload.title?.trim();
    return title ? `更新日志：「${title}」` : '网站发布了新的更新日志';
  }
  if (n.type === 'live_started') {
    const who = n.payload.from?.username ?? '关注的作者';
    return `${who} 正在进行直播协作`;
  }
  const who = n.payload.from?.username ?? '有人';
  const lib = n.payload.libraryName ?? '音效库';
  const event = eventNotification(n);
  if (event) return event.text;
  switch (n.type) {
    case 'library_published':
      return `${who} 发布了音效库「${lib}」`;
    case 'library_version':
      return `${who} 发布了「${lib}」的新版本 v${n.payload.version ?? '?'}`;
    case 'comment':
      return `${who} 评论了你的音效库「${lib}」`;
    case 'comment_reply':
      return `${who} 回复了你的评论`;
    case 'mod_queue_submission':
      return `${who} 向你的投稿队列投稿了「${n.payload.title ?? '新谱面'}」`;
    case 'mod_queue_read':
      return `${who} 已阅览你投稿的「${n.payload.title ?? '谱面'}」${n.payload.ownerNote ? `：${n.payload.ownerNote}` : ''}`;
    case 'mod_queue_note':
      return `${who} 对你投稿的「${n.payload.title ?? '谱面'}」留下了备注`;
    default:
      if (n.type.includes('map') || n.type.includes('transfer')) {
        return `${who} 发来了一张谱面`;
      }
      return `${who} 有新动态`;
  }
}

function formatRelTime(iso: string): string {
  const t = parseUtcDate(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return `${Math.floor(s / 86400)} 天前`;
}

export function Sidebar({ defaultMenuOpen = false }: { defaultMenuOpen?: boolean }) {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const navigateLibrary = useStore((s) => s.navigateLibrary);
  const navigateChangelog = useStore((s) => s.navigateChangelog);
  const openEventPost = useStore((s) => s.openEventPost);
  const openModQueue = useStore((s) => s.openModQueue);
  const communityLibraries = useStore((s) => s.communityLibraries);
  const storeUser = useStore((s) => s.user);
  const desktopAuth = useDesktopStore((s) => s.auth);
  const unreadCount = useDesktopStore((s) => s.unreadCount);
  const setUnreadCount = useDesktopStore((s) => s.setUnreadCount);
  const expanded = useDesktopStore((s) => s.sidebarExpanded);
  const setExpanded = useDesktopStore((s) => s.setSidebarExpanded);
  const setLoginModalOpen = useDesktopStore((s) => s.setLoginModalOpen);
  const setShortcutsModalOpen = useDesktopStore((s) => s.setShortcutsModalOpen);
  const animations = useDesktopStore((s) => s.settings.sidebarAnimations);
  const updaterStatus = useUpdaterStore((s) => s.status);
  const availableVersion = useUpdaterStore((s) => s.availableVersion);
  const discoverySource = useUpdaterStore((s) => s.discoverySource);
  const setUpdaterModalOpen = useUpdaterStore((s) => s.setModalOpen);
  const otaPendingVersion = useFrontendOtaStore((s) => s.otaStatus?.pendingBundleVersion ?? null);
  const otaChecking = useFrontendOtaStore((s) => s.checking);
  const effectiveUpdateNotifications = useDesktopStore((s) => s.settings.updateNotifications);

  const [hovered, setHovered] = useState(false);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const [tutorialExpanded, setTutorialExpanded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(defaultMenuOpen);
  const [notifOpenRaw, setNotifOpen] = useState(false);
  const [notifState, setNotifState] = useState<{
    userId: number;
    items: NotificationItem[];
    error: string | null;
  } | null>(null);
  const [notifBusy, setNotifBusy] = useState(false);

  const sidebarRef = useRef<HTMLElement | null>(null);
  const hoverGuardRef = useRef(createSidebarHoverGuard());
  useEffect(() => attachSidebarDragListeners(window, document, hoverGuardRef.current), []);
  const collapseTimerRef = useRef<number | null>(null);
  const activeUserIdRef = useRef<number | null>(null);
  const notifReqSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const user = storeUser ?? desktopAuth.user;
  const nativeUpdateVisible = Boolean(availableVersion) && (discoverySource === 'manual' || effectiveUpdateNotifications);
  const nativeInstallActive = updaterStatus === 'downloading' || updaterStatus === 'ready-to-install' || updaterStatus === 'installing';
  const hasNativeUpdate = nativeUpdateVisible || nativeInstallActive;
  const hasOtaUpdate = Boolean(otaPendingVersion);
  const hasUpdate = hasNativeUpdate || hasOtaUpdate;
  const isUpdateChecking = updaterStatus === 'checking' || otaChecking;
  const updateLabel = hasNativeUpdate && availableVersion
    ? `发现更新 v${availableVersion}`
    : hasOtaUpdate
      ? '刷新应用更新'
      : isUpdateChecking
        ? '检查更新中…'
        : '检查更新';
  const userId = user?.id ?? null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    activeUserIdRef.current = userId;
  }, [userId]);
  const notifOpen = Boolean(userId && notifOpenRaw);
  const notifications = notifState?.userId === userId ? notifState.items : [];
  const notifError = notifState?.userId === userId ? notifState.error : null;
  const isAdmin = user?.role === 'admin' || user?.role === 'superadmin';
  const avatarUrl =
    user?.avatar ||
    (user?.osu_id ? `https://a.ppy.sh/${user.osu_id}` : null);

  // Listen to tutorial demo events so sidebar-targeting steps expand labels cleanly
  useEffect(() => {
    const onDemo = (e: Event) => {
      const detail = (e as CustomEvent<TutorialDemoDetail>).detail;
      const expand = detail?.demo === 'sidebar-expand';
      setTutorialExpanded(expand);
      if (expand) {
        setMenuOpen(false);
        setNotifOpen(false);
      }
    };
    window.addEventListener(TUTORIAL_DEMO_EVENT, onDemo);
    return () => window.removeEventListener(TUTORIAL_DEMO_EVENT, onDemo);
  }, []);

  // Sync expanded state with hover, keyboard focus, tutorial demo, or any open sidebar popover (mirrors SiteHeader::updateExpanded)
  useEffect(() => {
    const shouldExpand = hovered || keyboardFocus || menuOpen || notifOpen || tutorialExpanded;
    if (shouldExpand) {
      if (collapseTimerRef.current !== null) {
        window.clearTimeout(collapseTimerRef.current);
        collapseTimerRef.current = null;
      }
      setExpanded(true);
    } else {
      if (collapseTimerRef.current !== null) window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = window.setTimeout(() => {
        setExpanded(false);
        collapseTimerRef.current = null;
      }, 60);
    }
    return () => {
      if (collapseTimerRef.current !== null) {
        window.clearTimeout(collapseTimerRef.current);
        collapseTimerRef.current = null;
      }
    };
  }, [hovered, keyboardFocus, menuOpen, notifOpen, tutorialExpanded, setExpanded]);

  const refreshNotifications = useCallback(async () => {
    if (!userId) return;
    const reqSeq = ++notifReqSeqRef.current;
    const reqUserId = userId;
    try {
      const res = await fetchNotificationsApi();
      if (!mountedRef.current || reqSeq !== notifReqSeqRef.current || activeUserIdRef.current !== reqUserId) {
        return;
      }
      setNotifState({ userId: reqUserId, items: res.notifications, error: null });
      setUnreadCount(res.unreadCount);
    } catch {
      if (!mountedRef.current || reqSeq !== notifReqSeqRef.current || activeUserIdRef.current !== reqUserId) {
        return;
      }
      setNotifState((prev) => ({
        userId: reqUserId,
        items: prev?.userId === reqUserId ? prev.items : [],
        error: '通知加载失败，已保留旧记录',
      }));
    }
  }, [userId, setUnreadCount]);

  // Poll unread notifications every 60s when signed in (mirrors NotificationBell.cpp)
  useEffect(() => {
    if (!userId) {
      setUnreadCount(0);
      return;
    }
    const initTimer = window.setTimeout(() => void refreshNotifications(), 0);
    const id = window.setInterval(() => void refreshNotifications(), 60_000);
    return () => {
      window.clearTimeout(initTimer);
      window.clearInterval(id);
    };
  }, [userId, refreshNotifications, setUnreadCount]);

  useSiteEvents(['notifications'], () => {
    if (userId) void refreshNotifications();
  }, { enabled: Boolean(userId) });

  // Close popovers on outside mousedown or Escape
  useEffect(() => {
    if (!menuOpen && !notifOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (sidebarRef.current && !sidebarRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setNotifOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuOpen(false);
        setNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen, notifOpen]);

  const handleUtilityClick = (id: 'help' | 'changelog' | 'shortcuts' | 'update' | 'settings') => {
    setMenuOpen(false);
    setNotifOpen(false);
    if (id === 'help') {
      emitDesktopHostMessage({ type: 'openHelp' });
      return;
    }
    if (id === 'shortcuts') {
      setShortcutsModalOpen(true);
      return;
    }
    if (id === 'update') {
      if (nativeUpdateVisible || nativeInstallActive) {
        setUpdaterModalOpen(true);
      } else if (otaPendingVersion) {
        void applyFrontendOtaAndReload();
      } else {
        void checkForAppUpdate({ silent: false });
      }
      return;
    }
    setView(id);
  };

  const handleToggleNotif = () => {
    if (!user) return;
    setMenuOpen(false);
    setNotifOpen((open) => {
      const next = !open;
      if (next) void refreshNotifications();
      return next;
    });
  };

  const handleOpenNotification = (n: NotificationItem) => {
    setNotifOpen(false);
    if (!n.read_at) {
      const targetUserId = userId;
      setNotifState((cur) =>
        cur && cur.userId === targetUserId
          ? { ...cur, items: cur.items.map((x) => (x.id === n.id ? { ...x, read_at: 'now' } : x)) }
          : cur,
      );
      setUnreadCount(Math.max(0, useDesktopStore.getState().unreadCount - 1));
      void markNotificationsReadApi({ ids: [n.id] })
        .then((res) => {
          if (mountedRef.current && activeUserIdRef.current === targetUserId) {
            setUnreadCount(res.unreadCount);
          }
        })
        .catch(() => {
          /* non-fatal */
        });
    }
    if (n.type === 'live_started' && n.payload.roomCode) {
      openLiveStatusModal(n.payload.roomCode);
      return;
    }
    if (n.type === 'changelog') {
      navigateChangelog(n.payload.changelogId ?? null);
      return;
    }
    const event = eventNotification(n);
    if (event) {
      openEventPost(event.postId);
      return;
    }
    if (n.type === 'mod_queue_submission' || n.type === 'mod_queue_read' || n.type === 'mod_queue_note') {
      openModQueue(n.payload.queueOsuId ?? null, 'queues');
      return;
    }
    const libId = n.payload.libraryId;
    if (libId != null) {
      const official = communityLibraries.find((l) => l.is_system && l.id === libId);
      navigateLibrary(official ? 'official' : { kind: 'community', id: libId });
    } else if (n.type.includes('map') || n.type.includes('transfer')) {
      openTransferInbox(user?.osu_id ?? undefined);
    }
  };

  const handleMarkAllRead = async () => {
    if (!user || unreadCount === 0 || notifBusy) return;
    setNotifBusy(true);
    try {
      const res = await markNotificationsReadApi({ all: true });
      setUnreadCount(res.unreadCount);
      setNotifState((cur) =>
        cur && cur.userId === userId
          ? { ...cur, items: cur.items.map((x) => ({ ...x, read_at: x.read_at ?? 'now' })) }
          : cur,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '标记已读失败');
    } finally {
      setNotifBusy(false);
    }
  };

  const handleRefreshAuth = async () => {
    setMenuOpen(false);
    try {
      const prevUser = useStore.getState().user;
      const snap = await authRefreshUser();
      const identityChanged =
        !snap ||
        !snap.signedIn ||
        !prevUser ||
        !snap.user ||
        prevUser.id !== snap.user.id ||
        prevUser.role !== snap.user.role ||
        prevUser.status !== snap.user.status;
      if (snap) {
        useDesktopStore.getState().setAuth(snap);
        setDesktopBridgeIdentity(snap.signedIn, snap.user);
        syncDesktopSignedInCookie(snap.signedIn);
      }
      if (identityChanged) {
        resetApiSession();
      }
      await useStore.getState().fetchMe();
      toast.success('账号状态已刷新');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '刷新账号状态失败');
    }
  };

  const handleLogout = async () => {
    setMenuOpen(false);
    setNotifOpen(false);
    try {
      const snap = await authLogout();
      if (snap) useDesktopStore.getState().setAuth(snap);
      setDesktopBridgeIdentity(false, null);
      syncDesktopSignedInCookie(false);
      resetApiSession();
      useStore.setState({ user: null, myLibraries: [], meChecked: true });
      setUnreadCount(0);
      toast.success('已退出登录');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : typeof err === 'string' ? err : '退出登录失败');
    }
  };

  const unreadText = unreadCount > 99 ? '99+' : String(unreadCount);

  return (
    <aside
      ref={sidebarRef}
      className={`hsb-sidebar ${expanded ? 'is-expanded' : ''} ${animations ? 'has-anim' : ''}`}
      onMouseEnter={(e) => {
        if (hoverGuardRef.current.canExpandOnMouseEnter(e.buttons)) setHovered(true);
      }}
      onMouseLeave={() => setHovered(false)}
      onFocus={(e) => {
        if (e.target.matches(':focus-visible')) setKeyboardFocus(true);
      }}
      onBlur={(e) => {
        if (!sidebarRef.current?.contains(e.relatedTarget as Node | null)) {
          setKeyboardFocus(false);
        }
      }}
      aria-label="主导航"
      data-testid="desktop-sidebar"
      data-tour="desktop-sidebar"
    >
      <div className="hsb-sidebar-scroll">
        {/* Brand row + collapsed amber unread glow badge + expanded header bell */}
        <div className="hsb-sidebar-brand-row">
          <div className="hsb-sidebar-brand" title="HitsoundBox">
            <div className="hsb-sidebar-logo-slot">
              <AudioLines size={20} strokeWidth={2} className="hsb-sidebar-logo-svg" aria-hidden="true" />
              {unreadCount > 0 && (
                <span className="hsb-amber-badge is-collapsed" aria-label={`${unreadCount} 条未读通知`}>
                  {unreadText}
                </span>
              )}
            </div>
            <span className="hsb-sidebar-brand-name">HitsoundBox</span>
          </div>

          <button
            type="button"
            className={`hsb-sidebar-bell ${unreadCount > 0 ? 'has-unread' : ''} ${notifOpen ? 'is-open' : ''}`}
            disabled={!user}
            title={!user ? '登录后查看通知' : unreadCount > 0 ? `通知 · ${unreadCount} 条未读` : '通知'}
            aria-label={unreadCount > 0 ? `通知 · ${unreadCount} 未读` : '通知'}
            aria-expanded={notifOpen}
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleToggleNotif}
            data-testid="sidebar-notification-bell"
            data-tour="sidebar-bell"
          >
            <Bell size={18} strokeWidth={1.8} />
            {unreadCount > 0 && <span className="hsb-amber-badge is-bell">{unreadText}</span>}
          </button>
        </div>

        {/* Top Module Navigation (4 items, 44px height) */}
        <nav className="hsb-sidebar-group" aria-label="核心模块" data-tour="sidebar-modules">
          {MODULE_NAV.map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`hsb-nav-item is-module ${active ? 'is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                title={expanded ? undefined : item.label}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setMenuOpen(false);
                  setNotifOpen(false);
                  setView(item.id);
                }}
                data-testid={`nav-${item.id}`}
              >
                <span className="hsb-nav-icon">
                  <Icon size={20} strokeWidth={1.8} />
                </span>
                <span className="hsb-nav-label">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="hsb-sidebar-spacer" aria-hidden="true" />

        {/* Bottom Utility Navigation (GitHub link + utility items, 36px height, no divider) */}
        <div className="hsb-sidebar-group" role="group" aria-label="实用工具" data-tour="sidebar-utilities">
          <button
            type="button"
            className="hsb-nav-item is-utility"
            title={expanded ? undefined : 'GitHub 开源仓库'}
            aria-label="GitHub 开源仓库"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setMenuOpen(false);
              setNotifOpen(false);
              void openExternalUrl('https://github.com/HatsuneMilai-design/HitsoundBox').catch(() => {});
            }}
            data-testid="nav-github"
          >
            <span className="hsb-nav-icon">
              <svg viewBox="0 0 24 24" width="19" height="19" fill="currentColor" aria-hidden="true">
                <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
              </svg>
            </span>
            <span className="hsb-nav-label">GitHub</span>
          </button>
          {UTILITY_NAV.map((item) => {
            const Icon = item.icon;
            const active =
              (item.id === 'changelog' && view === 'changelog') ||
              (item.id === 'settings' && view === 'settings');
            return (
              <button
                key={item.id}
                type="button"
                className={`hsb-nav-item is-utility ${active ? 'is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                title={expanded ? undefined : item.label}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleUtilityClick(item.id)}
                data-testid={`nav-${item.id}`}
              >
                <span className="hsb-nav-icon">
                  <Icon size={20} strokeWidth={1.8} />
                </span>
                <span className="hsb-nav-label">{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Bottom Account Card (52px height, #232136 surface, single-line name) */}
        <button
          type="button"
          className={`hsb-account-btn ${menuOpen ? 'is-open' : ''}`}
          title={user ? `打开 ${user.username} 的账号菜单` : '打开菜单（登录、帮助与更新）'}
          aria-expanded={menuOpen}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setNotifOpen(false);
            setMenuOpen((o) => !o);
          }}
          data-testid="nav-account"
          data-tour="sidebar-account"
        >
          <span className="hsb-avatar-slot">
            <img
              src={avatarUrl || guestAvatarUrl}
              alt={user?.username ?? '游客头像'}
              className="hsb-avatar-img"
              draggable={false}
            />
            {hasUpdate && <span className="hsb-update-dot is-avatar" aria-label="有可用更新" />}
          </span>
          <span className="hsb-account-label">{user ? user.username : '登录账号'}</span>
        </button>
      </div>

      {/* Notification Dropdown Popover (outside scroll container so it is never clipped) */}
      {notifOpen && user && (
        <div className="hsb-notif-popover" role="dialog" aria-label="通知">
          <div className="hsb-notif-header">
            <span>通知</span>
            <button
              type="button"
              className="hsb-notif-readall"
              disabled={unreadCount === 0 || notifBusy}
              onClick={() => void handleMarkAllRead()}
            >
              <CheckCheck size={12} />
              全部已读
            </button>
          </div>
          <div className="hsb-notif-list osu-scroll">
            {notifError && <div className="hsb-notif-empty">{notifError}</div>}
            {notifications.length === 0 ? (
              !notifError && <div className="hsb-notif-empty">暂无通知</div>
            ) : (
              notifications.map((n) => {
                const Icon = NOTIF_ICONS[n.type] ?? Bell;
                const unread = !n.read_at;
                const label = describeNotification(n);
                return (
                  <button
                    key={n.id}
                    type="button"
                    title={label}
                    className={`hsb-notif-row ${unread ? '' : 'is-read'}`}
                    onClick={() => void handleOpenNotification(n)}
                  >
                    <Icon size={13} className={`hsb-notif-row-icon ${unread ? 'is-unread' : ''}`} />
                    <span className="hsb-notif-row-body">
                      <span className="hsb-notif-row-text">{label}</span>
                      <span className="hsb-notif-row-time">{formatRelTime(n.created_at)}</span>
                    </span>
                    {unread && <span className="hsb-notif-unread-dot" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Account Menu Popover (outside scroll container so it is never clipped) */}
      {menuOpen && (
        <div className="hsb-account-menu" role="menu">
          {user ? (
            <>
              <button
                type="button"
                className="hsb-account-menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setView('profile');
                }}
              >
                <UserIcon size={14} />
                我的主页
              </button>
              {isAdmin && (
                <button
                  type="button"
                  className="hsb-account-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    setView('admin');
                  }}
                >
                  <ShieldCheck size={14} />
                  管理后台
                </button>
              )}
              <button
                type="button"
                className="hsb-account-menu-item"
                role="menuitem"
                onClick={() => void handleRefreshAuth()}
              >
                <RefreshCw size={14} />
                刷新账号状态
              </button>
            </>
          ) : (
            <button
              type="button"
              className="hsb-account-menu-item"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                setLoginModalOpen(true);
              }}
              data-testid="nav-login"
            >
              <LogIn size={14} />
              登录账号
            </button>
          )}
          <div className="hsb-account-menu-sep" />
          <button
            type="button"
            className="hsb-account-menu-item"
            role="menuitem"
            onClick={() => handleUtilityClick('help')}
            data-testid="nav-help"
          >
            <CircleHelp size={14} />
            帮助
          </button>
          <button
            type="button"
            className="hsb-account-menu-item"
            role="menuitem"
            onClick={() => handleUtilityClick('shortcuts')}
            data-testid="nav-shortcuts"
          >
            <Keyboard size={14} />
            快捷键
          </button>
          <button
            type="button"
            className={`hsb-account-menu-item ${hasUpdate ? 'has-update' : ''}`}
            role="menuitem"
            onClick={() => handleUtilityClick('update')}
            data-testid="nav-update"
          >
            <ArrowUpCircle size={14} className={isUpdateChecking ? 'animate-spin' : undefined} />
            {updateLabel}
            {hasUpdate && <span className="hsb-account-menu-dot" aria-label="有可用更新" />}
          </button>
          {user && (
            <>
              <div className="hsb-account-menu-sep" />
              <button
                type="button"
                className="hsb-account-menu-item is-danger"
                role="menuitem"
                onClick={() => void handleLogout()}
              >
                <LogOut size={14} />
                退出登录
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
}
