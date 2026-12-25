import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { toast } from 'sonner';
import { useStore, type View } from '@/store';
import {
  emitDesktopHostMessage,
  createEditorFlushRequests,
  createWorkshopDraftFlushRequests,
  registerDesktopOutboundHandler,
  setDesktopBridgeIdentity,
  setDesktopPublicOrigin,
  syncDesktopSignedInCookie,
} from '@/lib/desktopBridge';
import { requestLeave } from '@/lib/leaveGuard';
import { resetApiSession } from '@/lib/api';
import { stopAllAuditions } from '@/lib/audio/auditionGate';
import { stopBeatmapPreview } from '@/lib/beatmapPreview';
import { requestOpenTransfer } from '@/editor/cloud/transferInbox';
import { requestWorkshopEdit } from '@/workshop/libraryRequest';
import { ShortcutsPanel } from '@/editor/ShortcutsPanel';
import {
  getSharedShortcutManager,
  notifyShortcutChanges,
  subscribeShortcutChanges,
  type SetBindingResult,
  type ShortcutBinding,
} from '@/editor/input/shortcutManager';
import { usePresence } from '@/lib/usePresence';
import type { SoundEntry } from '@/types';
import {
  isBeatmapDownloadSource,
  parseBeatmapDownloadLink,
  registerNativeBeatmapDownloader,
  registerNativeBeatmapSourcePrefController,
  type NativeBeatmapDownloadSourcePref,
} from '@/lib/beatmapDownload';
import { registerNativeUserSoundDownloader } from '@/lib/userSoundDownload';
import {
  getLocalSoundCacheSnapshot,
  hydrateAllowedCatalogs,
  initLocalSoundCache,
  reconcileUserFolderIfPresent,
  registerLocalSoundCacheBridge,
} from '@/lib/localSoundCache';
import { groupUserLibraries } from '@/lib/sounds/userLibraryTree';
import { preloadBuiltinDrumsLibrary } from '@/lib/builtinDrums';
import { TitleBar } from './TitleBar';
import { Sidebar } from './Sidebar';
import { CustomCursor } from './CustomCursor';
import { DesktopLoginModal } from './DesktopLoginModal';
import { UpdateModal, type InstallFlushMode } from './UpdateModal';
import { DesktopExitOverlay, type DesktopExitPromptMode } from './DesktopExitOverlay';
import { getBlurrableTypingTarget, hasBlockingOverlayForDesktopEscape } from './desktopExitGuard';
import { clearSilentAvailableUpdate, checkForAppUpdate, useUpdaterStore } from './updater';
import { confirmFrontendBootOnMount, registerFrontendOtaReloadFlush, scheduleFrontendOtaChecks } from './frontendOta';
import { useDesktopStore } from './desktopStore';
import {
  authRefreshUser,
  cancelBeatmapDownloadNativeCmd,
  cancelUserSoundsDownloadNativeCmd,
  destroyWindow,
  downloadBeatmapArchiveNativeCmd,
  downloadUserSoundsNativeCmd,
  getBootstrapInfo,
  getLocalSoundCacheStateCmd,
  importLocalFilePath,
  isTauriRuntime,
  listenTauriEvent,
  openExternalUrl,
  openLocalFolder,
  pickDirectoryDialog,
  reconcileLocalUserSoundsCmd,
  saveSettings,
  launchQueue,
  toggleWindowFullscreen,
  type AuthStateSnapshot,
  type BeatmapDownloadSourceMode,
  type LaunchAction,
  type NativeBeatmapDownloadProgressEvent,
  type NativeUserSoundDownloadProgressEvent,
} from './tauriApi';
import './DesktopShell.css';

const NATIVE_PREF_TO_SETTINGS_MODE: Record<
  NativeBeatmapDownloadSourcePref,
  BeatmapDownloadSourceMode
> = {
  auto: 'auto',
  osu_direct_first: 'osuDirectFirst',
};

const SETTINGS_MODE_TO_NATIVE_PREF: Record<
  BeatmapDownloadSourceMode,
  NativeBeatmapDownloadSourcePref
> = {
  auto: 'auto',
  osuDirectFirst: 'osu_direct_first',
};

const loadEditorView = () => import('@/editor/EditorView');
const loadWorkshopPage = () => import('@/pages/WorkshopPage');
const loadLibraryPage = () => import('@/pages/LibraryPage');
const loadProfilePage = () => import('@/pages/ProfilePage');
const loadUserProfilePage = () => import('@/pages/UserProfilePage');
const loadAdminPage = () => import('@/pages/AdminPage');
const loadChangelogPage = () => import('@/pages/ChangelogPage');
const loadModQueuePage = () => import('@/pages/ModQueuePage');

const LocalBeatmapLibraryPage = lazy(() => import('./LocalBeatmapLibraryPage').then(m => ({ default: m.LocalBeatmapLibraryPage })));
const ClientSettingsPage = lazy(() => import('./ClientSettingsPage').then(m => ({ default: m.ClientSettingsPage })));
const EditorView = lazy(loadEditorView);
const WorkshopPage = lazy(loadWorkshopPage);
const LibraryPage = lazy(loadLibraryPage);
const ProfilePage = lazy(loadProfilePage);
const UserProfilePage = lazy(loadUserProfilePage);
const AdminPage = lazy(loadAdminPage);
const ChangelogPage = lazy(loadChangelogPage);
const ModQueuePage = lazy(loadModQueuePage);

const slotFallback = <div className="h-full w-full bg-[#0f0e19]" />;
const PAGE_EXIT_MS = 190;
const PAGE_ENTER_MS = 320;

function mapPageNameToView(page: string): View | null {
  switch (page.trim().toLowerCase()) {
    case 'editor':
      return 'editor';
    case 'workshop':
      return 'workshop';
    case 'library':
    case 'home':
      return 'library';
    case 'community':
    case 'profile':
    case 'me':
      return 'profile';
    case 'admin':
      return 'admin';
    case 'changelog':
      return 'changelog';
    case 'beatmaps':
    case 'local':
      return 'beatmaps';
    case 'settings':
      return 'settings';
    case 'modqueue':
    case 'mod-queue':
      return 'modqueue';
    default:
      return null;
  }
}

interface DesktopShellProps {
  shownView: string;
  shownUserId: number | null;
}

// This effect runs only when Suspense commits its primary children.
function InitialViewMounted({ onMounted }: { onMounted: (mounted: boolean) => void }) {
  useEffect(() => { onMounted(true); }, [onMounted]);
  return null;
}

export function DesktopShell({ shownView, shownUserId }: DesktopShellProps) {
  const user = useStore((s) => s.user);
  const view = useStore((s) => s.view);
  const effectiveUpdateNotifications = useDesktopStore((s) => s.settings.updateNotifications);
  const setBootstrap = useDesktopStore((s) => s.setBootstrap);
  const setAuth = useDesktopStore((s) => s.setAuth);
  const setEditorDirty = useDesktopStore((s) => s.setEditorDirty);
  const setLoginModalOpen = useDesktopStore((s) => s.setLoginModalOpen);
  const shortcutsModalOpen = useDesktopStore((s) => s.shortcutsModalOpen);
  const isFullscreen = useDesktopStore((s) => s.isFullscreen);
  const setShortcutsModalOpen = useDesktopStore((s) => s.setShortcutsModalOpen);
  const shortcutsPresence = usePresence(shortcutsModalOpen);
  const [shortcutManager] = useState(() => getSharedShortcutManager());
  const [, setShortcutRev] = useState(0);

  useEffect(() => subscribeShortcutChanges(() => setShortcutRev((v) => v + 1)), []);

  const applyShortcutBinding = useCallback(
    (actionId: string, binding: ShortcutBinding): SetBindingResult => {
      const result = shortcutManager.setBinding(actionId, binding);
      if (result.ok) {
        shortcutManager.save(window.localStorage);
        setShortcutRev((v) => v + 1);
        notifyShortcutChanges();
      }
      return result;
    },
    [shortcutManager],
  );

  const resetShortcutBinding = useCallback(
    (actionId: string) => {
      shortcutManager.resetBinding(actionId);
      shortcutManager.save(window.localStorage);
      setShortcutRev((v) => v + 1);
      notifyShortcutChanges();
    },
    [shortcutManager],
  );

  const resetAllShortcuts = useCallback(() => {
    shortcutManager.resetAll();
    shortcutManager.save(window.localStorage);
    setShortcutRev((v) => v + 1);
    notifyShortcutChanges();
  }, [shortcutManager]);

  const isOwnProfileView =
    shownView === 'profile' || (shownView === 'user' && Boolean(user && shownUserId === user.osu_id));

  // Keep-Alive mounting flags for all primary desktop pages (mount on first visit)
  const [libraryMounted, setLibraryMounted] = useState(shownView === 'library');
  const [editorMounted, setEditorMounted] = useState(shownView === 'editor');
  const [workshopMounted, setWorkshopMounted] = useState(shownView === 'workshop');
  const [beatmapsMounted, setBeatmapsMounted] = useState(shownView === 'beatmaps');
  const [settingsMounted, setSettingsMounted] = useState(shownView === 'settings');
  const [changelogMounted, setChangelogMounted] = useState(shownView === 'changelog');
  const [profileMounted, setProfileMounted] = useState(isOwnProfileView);
  const [modQueueMounted, setModQueueMounted] = useState(shownView === 'modqueue');
  const [adminMounted, setAdminMounted] = useState(shownView === 'admin');
  const [exitPromptMode, setExitPromptMode] = useState<DesktopExitPromptMode | null>(null);
  const exitPromptOpenRef = useRef(false);
  useEffect(() => {
    exitPromptOpenRef.current = exitPromptMode !== null;
  }, [exitPromptMode]);
  const [closingAction, setClosingAction] = useState<'save' | 'discard' | null>(null);
  const closingInProgressRef = useRef(false);
  const [editorFlush] = useState(createEditorFlushRequests);
  const [workshopFlush] = useState(createWorkshopDraftFlushRequests);
  const workshopMountedRef = useRef(workshopMounted);
  useEffect(() => {
    workshopMountedRef.current = workshopMounted;
  }, [workshopMounted]);
  const prevViewRef = useRef<string>(shownView);
  const routeKey = shownView === 'user' ? `user:${shownUserId ?? ''}` : shownView;
  const [initialViewMounted, setInitialViewMounted] = useState(false);
  const bootMarker = !initialViewMounted
    ? <InitialViewMounted onMounted={setInitialViewMounted} /> : null;
  const [transition, setTransition] = useState<{
    activeKey: string;
    exitingKey: string | null;
    enteringKey: string | null;
  }>(() => ({
    activeKey: routeKey,
    exitingKey: null,
    enteringKey: null,
  }));

  if (transition.activeKey !== routeKey) {
    setTransition({
      activeKey: routeKey,
      exitingKey: transition.activeKey,
      enteringKey: routeKey,
    });
  }

  if (shownView === 'library' && !libraryMounted) setLibraryMounted(true);
  if (shownView === 'editor' && !editorMounted) setEditorMounted(true);
  if (shownView === 'workshop' && !workshopMounted) setWorkshopMounted(true);
  if (shownView === 'beatmaps' && !beatmapsMounted) setBeatmapsMounted(true);
  if (shownView === 'settings' && !settingsMounted) setSettingsMounted(true);
  if (shownView === 'changelog' && !changelogMounted) setChangelogMounted(true);
  if (isOwnProfileView && !profileMounted) setProfileMounted(true);
  if (shownView === 'modqueue' && !modQueueMounted) setModQueueMounted(true);
  if (shownView === 'admin' && !adminMounted) setAdminMounted(true);

  const { activeKey, exitingKey, enteringKey } = transition;

  useEffect(() => {
    if (!exitingKey) return;
    const timer = window.setTimeout(() => {
      setTransition((t) => (t.exitingKey === exitingKey ? { ...t, exitingKey: null } : t));
    }, PAGE_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [exitingKey]);

  useEffect(() => {
    if (!enteringKey) return;
    const timer = window.setTimeout(() => {
      setTransition((t) => (t.enteringKey === enteringKey ? { ...t, enteringKey: null } : t));
    }, PAGE_ENTER_MS);
    return () => window.clearTimeout(timer);
  }, [enteringKey]);

  useEffect(() => {
    if (prevViewRef.current !== shownView) {
      if (
        prevViewRef.current === 'library' ||
        prevViewRef.current === 'profile' ||
        prevViewRef.current === 'beatmaps' ||
        prevViewRef.current === 'user'
      ) {
        stopAllAuditions();
      }
      if (prevViewRef.current === 'modqueue') {
        stopBeatmapPreview();
        stopAllAuditions();
      }
      if (prevViewRef.current === 'editor' || prevViewRef.current === 'workshop') {
        emitDesktopHostMessage({ type: 'hostDeactivated' });
      }
      if (shownView === 'editor' && editorMounted) {
        requestAnimationFrame(() => {
          window.dispatchEvent(new Event('resize'));
        });
      }
      prevViewRef.current = shownView;
    }
  }, [shownView, editorMounted]);

  const navigateAfterLeave = useCallback((targetView: View, afterNavigate: () => void) => {
    const commit = () => {
      useStore.setState(
        targetView === 'admin'
          ? { view: targetView, adminTab: 'dashboard', liveRoomCode: null, modQueueOsuId: null, changelogTargetId: null }
          : targetView === 'editor'
            ? { view: targetView, modQueueOsuId: null, changelogTargetId: null }
            : { view: targetView, liveRoomCode: null, modQueueOsuId: null, changelogTargetId: null },
      );
      afterNavigate();
    };
    if (useStore.getState().view === targetView) {
      commit();
    } else {
      requestLeave(commit);
    }
  }, []);

  const handleLaunchAction = useCallback(async (action: LaunchAction) => {
    if (action.kind === 'showPage') {
      if (action.page === 'help') {
        emitDesktopHostMessage({ type: 'openHelp' });
        return;
      }
      if (action.page === 'shortcuts') {
        useDesktopStore.getState().setShortcutsModalOpen(true);
        return;
      }
      const mapped = mapPageNameToView(action.page);
      if (mapped) {
        useStore.getState().setView(mapped);
      }
      return;
    }
    if (action.kind === 'openFile') {
      try {
        const imported = await importLocalFilePath(action.path);
        navigateAfterLeave('editor', () => {
          setEditorMounted(true);
          if (imported.kind === 'skin') {
            emitDesktopHostMessage({
              type: 'importLocalSkin',
              url: imported.url,
              filename: imported.filename,
            });
          } else {
            emitDesktopHostMessage({
              type: 'importLocalFile',
              url: imported.url,
              filename: imported.filename,
              ...(imported.preferredDifficulty ? { preferredDifficulty: imported.preferredDifficulty } : {}),
              ...(imported.localFolderPath ? { localFolderPath: imported.localFolderPath } : {}),
              ...(imported.localSourceFolder ? { localSourceFolder: imported.localSourceFolder, sourceGeneration: imported.sourceGeneration } : {}),
            });
          }
        });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '导入本地文件失败');
      }
    }
  }, [navigateAfterLeave]);

  // Bootstrap Rust settings, DPAPI auth state, launch actions, and live Tauri events
  useEffect(() => {
    let disposed = false;
    let detachLaunch: (() => void) | undefined;
    const unLaunchPromise = listenTauriEvent('hsb://launch-action', launchQueue.wake);
    let lastAuthIdentity: string | null = null;

    const authIdentityOf = (snap: AuthStateSnapshot): string => {
      if (!snap.signedIn) return 'signed-out';
      const u = snap.user;
      return u ? `signed-in:${u.id}:${u.role}:${u.status}` : 'signed-in:unknown';
    };

    const applyAuthSnap = (snap: AuthStateSnapshot, triggerFetch: boolean) => {
      if (snap.generation < useDesktopStore.getState().auth.generation) {
        return;
      }
      const nextIdentity = authIdentityOf(snap);
      const identityChanged = lastAuthIdentity !== null && lastAuthIdentity !== nextIdentity;
      lastAuthIdentity = nextIdentity;

      setAuth(snap);
      setDesktopBridgeIdentity(snap.signedIn, snap.user);
      syncDesktopSignedInCookie(snap.signedIn);
      if (!snap.signedIn) {
        if (identityChanged || useStore.getState().user !== null) {
          resetApiSession();
        }
        useStore.setState({ user: null, myLibraries: [], meChecked: true });
      } else if (triggerFetch) {
        const curUser = useStore.getState().user;
        const storeMatches =
          snap.user !== null &&
          curUser !== null &&
          curUser.id === snap.user.id &&
          curUser.role === snap.user.role &&
          curUser.status === snap.user.status;
        if (identityChanged) {
          resetApiSession();
        }
        if (identityChanged || !storeMatches) {
          void useStore.getState().fetchMe();
        }
      }
    };

    void (async () => {
      try {
        const info = await getBootstrapInfo();
        if (disposed || !info) return;
        setDesktopPublicOrigin(info.apiBase);
        setBootstrap(info);
        if (info.saveRecoveryFailed) {
          toast.error('上次谱面保存未能自动恢复。请确认原磁盘已连接后重启客户端，保留暂存目录和恢复记录。', { duration: Infinity });
        }
        useStore.getState().setVolume(Math.max(0, Math.min(1, info.settings.siteVolume / 100)));
        applyAuthSnap(info.auth, info.auth.signedIn);
      } catch {
        /* ignore outside Tauri */
      }

      try {
        await unLaunchPromise;
        if (!disposed) detachLaunch = launchQueue.attach(handleLaunchAction);
      } catch {
        /* ignore */
      }
    })();

    const unAuthPromise = listenTauriEvent<AuthStateSnapshot>('hsb://auth-changed', (snap) => {
      if (disposed) return;
      applyAuthSnap(snap, true);
    });

    if (isTauriRuntime()) {
      let sourcePrefSaveSeq = 0;
      registerNativeBeatmapSourcePrefController({
        read: () => {
          const mode = useDesktopStore.getState().settings.beatmapDownloadSourceMode;
          return SETTINGS_MODE_TO_NATIVE_PREF[mode] ?? 'auto';
        },
        write: async (pref) => {
          const mode = NATIVE_PREF_TO_SETTINGS_MODE[pref] ?? 'auto';
          const store = useDesktopStore.getState();
          const prevSettings = store.settings;
          if (prevSettings.beatmapDownloadSourceMode === mode) return;
          const seq = ++sourcePrefSaveSeq;
          store.setSettings({ ...prevSettings, beatmapDownloadSourceMode: mode });
          try {
            const saved = await saveSettings({ beatmapDownloadSourceMode: mode });
            if (seq === sourcePrefSaveSeq && !disposed) {
              useDesktopStore.getState().setSettings(saved);
            }
          } catch (err) {
            if (seq === sourcePrefSaveSeq && !disposed) {
              const latest = useDesktopStore.getState().settings;
              useDesktopStore.getState().setSettings({
                ...latest,
                beatmapDownloadSourceMode: prevSettings.beatmapDownloadSourceMode,
              });
              toast.error(err instanceof Error ? err.message : '保存下载源设置失败');
            }
          }
        },
        subscribe: (listener) =>
          useDesktopStore.subscribe((next, prev) => {
            if (next.settings.beatmapDownloadSourceMode !== prev.settings.beatmapDownloadSourceMode) {
              listener();
            }
          }),
      });

      registerNativeBeatmapDownloader(async (target, opts) => {
        if (opts.signal?.aborted) {
          throw new DOMException('已取消调取', 'AbortError');
        }
        const downloadId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `dl-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        const onAbort = () => {
          void cancelBeatmapDownloadNativeCmd(downloadId).catch(() => {});
        };
        let unlisten: (() => void) | null = null;
        opts.signal?.addEventListener('abort', onAbort, { once: true });
        try {
          unlisten = await listenTauriEvent<NativeBeatmapDownloadProgressEvent>(
            'hsb://beatmap-download-progress',
            (ev) => {
              if (ev.downloadId !== downloadId) return;
              const source = isBeatmapDownloadSource(ev.source) ? ev.source : undefined;
              opts.onProgress?.({
                loaded: ev.loaded,
                total: ev.total,
                speedBytesPerSec: ev.speedBytesPerSec,
                source,
              });
            },
          );
          if (opts.signal?.aborted) {
            void cancelBeatmapDownloadNativeCmd(downloadId).catch(() => {});
            throw new DOMException('已取消调取', 'AbortError');
          }
          const result = await downloadBeatmapArchiveNativeCmd({
            downloadId,
            url: target.url,
          });
          if (opts.signal?.aborted) {
            throw new DOMException('已取消调取', 'AbortError');
          }
          const res = await fetch(result.importUrl, {
            method: 'GET',
            cache: 'no-store',
            signal: opts.signal,
          });
          if (!res.ok) {
            throw new Error(`读取本地下载缓存失败 (HTTP ${res.status})`);
          }
          const blob = await res.blob();
          const resolvedTarget = parseBeatmapDownloadLink(result.resolvedUrl);
          const source = isBeatmapDownloadSource(result.source) ? result.source : undefined;
          return {
            blob: new Blob([blob], { type: 'application/x-osu-beatmap-archive' }),
            filename: result.filename,
            url: result.url,
            target: resolvedTarget,
            source,
            fallbackNotice: result.fallbackNotice ?? null,
          };
        } catch (err) {
          if (opts.signal?.aborted) {
            throw new DOMException('已取消调取', 'AbortError');
          }
          if (err instanceof Error) throw err;
          throw new Error(typeof err === 'string' ? err : '谱面调取失败，请重试');
        } finally {
          opts.signal?.removeEventListener('abort', onAbort);
          unlisten?.();
        }
      });

      registerNativeUserSoundDownloader({
        async download({ downloadId, username, items, signal, onProgress }) {
          if (signal.aborted) {
            throw new DOMException('已取消下载', 'AbortError');
          }
          const onAbort = () => {
            void cancelUserSoundsDownloadNativeCmd(downloadId).catch(() => {});
          };
          let unlisten: (() => void) | null = null;
          signal.addEventListener('abort', onAbort, { once: true });
          try {
            unlisten = await listenTauriEvent<NativeUserSoundDownloadProgressEvent>(
              'hsb://user-sounds-download-progress',
              (ev) => {
                if (ev.downloadId !== downloadId) return;
                onProgress({
                  total: ev.total,
                  completed: ev.completed,
                  downloaded: ev.downloaded,
                  skipped: ev.skipped,
                  failed: ev.failed,
                  currentPath: ev.currentPath,
                  bytesDownloaded: ev.bytesDownloaded,
                });
              },
            );
            if (signal.aborted) {
              throw new DOMException('已取消下载', 'AbortError');
            }
            return await downloadUserSoundsNativeCmd({ downloadId, username, items });
          } finally {
            signal.removeEventListener('abort', onAbort);
            unlisten?.();
          }
        },
        openFolder(folderPath) {
          return openLocalFolder(folderPath);
        },
      });

      registerLocalSoundCacheBridge({
        getState: getLocalSoundCacheStateCmd,
        reconcileUserSounds: reconcileLocalUserSoundsCmd,
      });
      void initLocalSoundCache().then(() => { if (!disposed) triggerBackgroundReconcile(); });
      preloadBuiltinDrumsLibrary();
    }

    let reconcileRunId = 0;
    const triggerBackgroundReconcile = () => {
      if (!isTauriRuntime() || disposed || !getLocalSoundCacheSnapshot().initialized) return;
      const { communityLibraries, user } = useStore.getState();
      const runId = ++reconcileRunId;
      hydrateAllowedCatalogs(user?.id ?? null);
      if (communityLibraries.length === 0) return;
      const groups = groupUserLibraries(communityLibraries);
      let cursor = 0;
      const worker = async () => {
        while (cursor < groups.length && !disposed && runId === reconcileRunId) {
          const group = groups[cursor++];
          await reconcileUserFolderIfPresent(group, { fetchMissingMetadata: true }).catch(() => {});
        }
      };
      void Promise.all([worker(), worker()]);
    };

    const unsubStoreForLocalCache = useStore.subscribe((state, prev) => {
      if (state.user?.id !== prev.user?.id) {
        reconcileRunId++;
        void initLocalSoundCache().then(() => { if (!disposed) triggerBackgroundReconcile(); });
      } else if (state.communityLibraries !== prev.communityLibraries) {
        triggerBackgroundReconcile();
      }
    });
    if (useStore.getState().communityLibraries.length > 0 && getLocalSoundCacheSnapshot().initialized) {
      triggerBackgroundReconcile();
    }

    return () => {
      disposed = true;
      reconcileRunId++;
      unsubStoreForLocalCache();
      detachLaunch?.();
      registerNativeBeatmapDownloader(null);
      registerNativeBeatmapSourcePrefController(null);
      registerNativeUserSoundDownloader(null);
      registerLocalSoundCacheBridge(null);
      void unAuthPromise.then((fn) => fn());
      void unLaunchPromise.then((fn) => fn()).catch(() => {});
    };
  }, [setBootstrap, setAuth, handleLaunchAction]);

  // Wire desktopBridge outbound messages from EditorView / WorkshopPage / SkinDialog / AdminPage
  useEffect(() => {
    registerDesktopOutboundHandler((msg) => {
      const type = typeof msg.type === 'string' ? msg.type : '';
      if (type === 'toggleFullscreen') {
        void toggleWindowFullscreen().then((isFullscreen) => {
          useDesktopStore.getState().setWindowState({ isFullscreen });
        });
      } else if (type === 'editorDirtyChanged') {
        setEditorDirty(Boolean(msg.dirty));
      } else if (type === 'flushBeforeCloseDone') {
        editorFlush.acknowledge(msg.requestId, msg.ok);
      } else if (type === 'flushWorkshopDraftDone') {
        workshopFlush.acknowledge(msg.requestId, msg.ok);
      } else if (type === 'chooseLocalSkinsFolder') {
        void (async () => {
          const cur = useDesktopStore.getState().settings;
          const chosen = await pickDirectoryDialog(
            '选择 osu! 皮肤目录（Skins 或单个皮肤文件夹）',
            cur.localSkinsFolder,
          );
          if (!chosen) {
            emitDesktopHostMessage({ type: 'localSkinsFolderCancelled' });
            return;
          }
          try {
            const saved = await saveSettings({ localSkinsFolder: chosen });
            useDesktopStore.getState().setSettings(saved);
            emitDesktopHostMessage({ type: 'localSkinsFolderChanged', folder: saved.localSkinsFolder });
          } catch (err) {
            toast.error(err instanceof Error ? err.message : '保存本地皮肤目录失败');
          }
        })();
      } else if (type === 'refreshIdentity') {
        void authRefreshUser();
      } else if (type === 'login') {
        setLoginModalOpen(true);
      } else if (type === 'openEditor' && typeof msg.url === 'string') {
        const url = msg.url;
        navigateAfterLeave('editor', () => {
          setEditorMounted(true);
          emitDesktopHostMessage({ type: 'openBeatmapLink', url });
        });
      } else if (type === 'openWorkshop') {
        const sound = msg.sound && typeof msg.sound === 'object' ? (msg.sound as SoundEntry) : null;
        const alreadyOnWorkshop = useStore.getState().view === 'workshop';
        navigateAfterLeave('workshop', () => {
          if (sound && !alreadyOnWorkshop) {
            requestWorkshopEdit(sound);
          }
          setWorkshopMounted(true);
          if (sound && alreadyOnWorkshop) {
            emitDesktopHostMessage({ type: 'editSound', sound });
          }
        });
      } else if (
        type === 'openEditorTransfer' &&
        typeof msg.transferId === 'string' &&
        typeof msg.userId === 'number'
      ) {
        const transferId = msg.transferId;
        const userId = msg.userId;
        navigateAfterLeave('editor', () => {
          requestOpenTransfer(transferId, userId);
          setEditorMounted(true);
        });
      }
    });

    return () => registerDesktopOutboundHandler(null);
  }, [setEditorDirty, setLoginModalOpen, navigateAfterLeave, editorFlush, workshopFlush]);

  // Persist volume changes back to Rust settings.json gently
  const volume = useStore((s) => s.volume);
  const ready = useDesktopStore((s) => s.ready);
  useEffect(() => {
    if (!ready) return;
    const pct = Math.round(Math.max(0, Math.min(1, volume)) * 100);
    const cur = useDesktopStore.getState().settings;
    if (cur.siteVolume === pct) return;
    const timer = window.setTimeout(() => {
      const latest = useDesktopStore.getState().settings;
      if (latest.siteVolume === pct) return;
      void saveSettings({ siteVolume: pct })
        .then((saved) => useDesktopStore.getState().setSettings(saved))
        .catch(() => {});
    }, 500);
    return () => window.clearTimeout(timer);
  }, [volume, ready]);

  const flushWorkshopDraftIfMounted = useCallback(async () => {
    if (!workshopMountedRef.current) return true;
    const ok = await workshopFlush.request();
    if (!ok) toast.error('未能确认工坊草稿已保存，已取消操作，请重试');
    return ok;
  }, [workshopFlush]);

  const closeAfterWorkshopFlush = useCallback(async () => {
    closingInProgressRef.current = true;
    try {
      if (await flushWorkshopDraftIfMounted()) {
        if (useDesktopStore.getState().editorDirty) setExitPromptMode('dirty');
        else await destroyWindow();
      } else {
        toast.warning('工坊草稿未保存', {
          description: '可返回工坊导出备份，或明确放弃草稿。',
          action: { label: '放弃草稿并退出', onClick: () => {
            if (useDesktopStore.getState().editorDirty) setExitPromptMode('dirty');
            else void destroyWindow();
          } },
        });
      }
    } finally {
      closingInProgressRef.current = false;
    }
  }, [flushWorkshopDraftIfMounted]);

  // Graceful close handling with dirty-editor save/flush confirmation & workshop draft flush
  const requestGracefulClose = useCallback(() => {
    if (closingInProgressRef.current) return;
    if (useDesktopStore.getState().editorDirty) {
      setExitPromptMode('dirty');
      return;
    }
    void closeAfterWorkshopFlush();
  }, [closeAfterWorkshopFlush]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const win = getCurrentWindow();
    const unlistenPromise = win.onCloseRequested((event) => {
      if (closingInProgressRef.current) {
        event.preventDefault();
        return;
      }
      if (useDesktopStore.getState().editorDirty) {
        event.preventDefault();
        setExitPromptMode('dirty');
        return;
      }
      if (workshopMountedRef.current) {
        event.preventDefault();
        void closeAfterWorkshopFlush();
      }
    });
    return () => {
      void unlistenPromise.then((fn) => fn()).catch(() => {});
    };
  }, [closeAfterWorkshopFlush]);

  const flushAllBeforeExitOrUpdate = useCallback(
    async (
      request: InstallFlushMode | boolean,
      options?: { skipWorkshopFlush?: boolean; offerDiscardWorkshop?: (retryWithoutWorkshop: () => void) => void },
    ): Promise<boolean> => {
      // Window close and frontend OTA still pass an explicit save/discard boolean.
      const mode = typeof request === 'boolean' ? (request ? 'save' : 'discard') : request;
      const before = useDesktopStore.getState();
      if (mode === 'auto' && before.editorDirty) return false;
      let editorOk: boolean;
      try {
        // Discard rolls the local cache back immediately. Confirm the workshop draft first.
        if (!options?.skipWorkshopFlush) {
          const workshopOk = await flushWorkshopDraftIfMounted();
          if (!workshopOk) {
            if (options?.offerDiscardWorkshop) {
              toast.warning('工坊草稿未保存', {
                description: '可返回工坊导出备份，或明确放弃工坊草稿并继续关闭。',
                action: {
                  label: mode === 'save' ? '放弃工坊草稿并保存退出' : '放弃全部草稿并退出',
                  onClick: () => options.offerDiscardWorkshop?.(() => {}),
                },
              });
            }
            return false;
          }
        }
        const after = useDesktopStore.getState();
        if (mode === 'auto') {
          return !after.editorDirty && before.editorRevision === after.editorRevision;
        }
        if (!after.editorDirty) return true;
        editorOk = await editorFlush.request(mode === 'save');
      } catch {
        return false;
      }
      if (!editorOk) {
        if (mode === 'save') toast.error('保存未完成，已取消操作，请重试或选择「不保存」');
        return false;
      }
      setEditorDirty(false);
      return true;
    },
    [editorFlush, flushWorkshopDraftIfMounted, setEditorDirty],
  );

  const executeFlushAndClose = async (saveBeforeClose: boolean, skipWorkshopFlush = false) => {
    if (closingInProgressRef.current) return;
    closingInProgressRef.current = true;
    setClosingAction(saveBeforeClose ? 'save' : 'discard');
    try {
      const ok = await flushAllBeforeExitOrUpdate(saveBeforeClose, {
        skipWorkshopFlush,
        offerDiscardWorkshop: () => {
          void executeFlushAndClose(saveBeforeClose, true);
        },
      });
      if (!ok) {
        return;
      }

      setExitPromptMode(null);
      await destroyWindow();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '关闭窗口失败，请重试');
    } finally {
      closingInProgressRef.current = false;
      setClosingAction(null);
    }
  };

  useEffect(() => {
    if (!isTauriRuntime()) return;
    return registerFrontendOtaReloadFlush(flushAllBeforeExitOrUpdate);
  }, [flushAllBeforeExitOrUpdate]);

  useEffect(() => {
    if (!ready || !initialViewMounted) return;
    // Let the surrounding error boundary cancel confirmation on a failed mount.
    const timer = setTimeout(() => { void confirmFrontendBootOnMount(); }, 0);
    return () => clearTimeout(timer);
  }, [ready, initialViewMounted]);

  useEffect(scheduleFrontendOtaChecks, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (!effectiveUpdateNotifications) {
      clearSilentAvailableUpdate();
      return;
    }
    const initialTimer = window.setTimeout(() => {
      void checkForAppUpdate({ silent: true });
    }, 3000);
    const intervalId = window.setInterval(() => {
      void checkForAppUpdate({ silent: true });
    }, 2 * 60 * 60 * 1000);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
    };
  }, [effectiveUpdateNotifications]);

  // Global F11 fullscreen shortcut & desktop anchor interception (osu! OAuth + external links)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F11') {
        e.preventDefault();
        void toggleWindowFullscreen().then((isFullscreen) => {
          useDesktopStore.getState().setWindowState({ isFullscreen });
        });
        return;
      }
      if (e.key === 'Escape' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const stateSnapshot = useDesktopStore.getState();
        const hadOverlay = hasBlockingOverlayForDesktopEscape({
          exitPromptOpen: exitPromptOpenRef.current,
          closingInProgress: closingInProgressRef.current,
          shortcutsModalOpen: stateSnapshot.shortcutsModalOpen,
          loginModalOpen: stateSnapshot.loginModalOpen,
          updateModalOpen: useUpdaterStore.getState().modalOpen,
        });
        const typingEl = getBlurrableTypingTarget(e.target, document.activeElement);
        queueMicrotask(() => {
          if (e.defaultPrevented || hadOverlay) return;
          if (typingEl) {
            typingEl.blur();
            return;
          }
          const latestState = useDesktopStore.getState();
          if (
            hasBlockingOverlayForDesktopEscape({
              exitPromptOpen: exitPromptOpenRef.current,
              closingInProgress: closingInProgressRef.current,
              shortcutsModalOpen: latestState.shortcutsModalOpen,
              loginModalOpen: latestState.loginModalOpen,
              updateModalOpen: useUpdaterStore.getState().modalOpen,
            })
          ) {
            return;
          }
          setExitPromptMode('confirm');
        });
      }
    };
    const onDocumentClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest('a[href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const rawHref = anchor.getAttribute('href') || '';
      if (rawHref.startsWith('/api/auth/osu')) {
        e.preventDefault();
        setLoginModalOpen(true);
        return;
      }
      if (isTauriRuntime() && anchor.target === '_blank' && !anchor.hasAttribute('download')) {
        try {
          const parsedHref = new URL(anchor.href);
          if (
            (parsedHref.protocol === 'https:' || parsedHref.protocol === 'http:') &&
            parsedHref.origin !== window.location.origin
          ) {
            e.preventDefault();
            if (parsedHref.protocol === 'https:') {
              void openExternalUrl(parsedHref.href).catch(() => {});
            } else if (navigator.clipboard?.writeText) {
              void navigator.clipboard.writeText(parsedHref.href).then(
                () => toast.info('桌面端仅支持直接打开 https:// 外链，已复制链接到剪贴板'),
                () => toast.info('桌面端仅支持直接打开 https:// 外链，请手动复制链接'),
              );
            } else {
              toast.info('桌面端仅支持直接打开 https:// 外链，请手动复制链接');
            }
          }
        } catch {
          // ignore malformed href
        }
      }
    };
    const onRequestLogin = () => setLoginModalOpen(true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('hsb-desktop-request-login', onRequestLogin);
    document.addEventListener('click', onDocumentClick, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('hsb-desktop-request-login', onRequestLogin);
      document.removeEventListener('click', onDocumentClick, true);
    };
  }, [setLoginModalOpen]);

  const isKeepAliveSlotKey = (slotKey: string) =>
    slotKey === 'library' ||
    slotKey === 'editor' ||
    slotKey === 'workshop' ||
    slotKey === 'beatmaps' ||
    slotKey === 'settings' ||
    slotKey === 'changelog' ||
    slotKey === 'profile' ||
    slotKey === 'modqueue' ||
    slotKey === 'admin' ||
    (slotKey.startsWith('user:') && Boolean(user && Number(slotKey.slice(5)) === user.osu_id));

  const isLibraryActive = shownView === 'library';
  const isEditorActive = shownView === 'editor';
  const isWorkshopActive = shownView === 'workshop';
  const isBeatmapsActive = shownView === 'beatmaps';
  const isSettingsActive = shownView === 'settings';
  const isChangelogActive = shownView === 'changelog';
  const isProfileActive = isOwnProfileView;
  const isModQueueActive = shownView === 'modqueue';
  const isAdminActive = shownView === 'admin';

  const isLibraryExiting = !isLibraryActive && exitingKey === 'library';
  const isEditorExiting = !isEditorActive && exitingKey === 'editor';
  const isWorkshopExiting = !isWorkshopActive && exitingKey === 'workshop';
  const isBeatmapsExiting = !isBeatmapsActive && exitingKey === 'beatmaps';
  const isSettingsExiting = !isSettingsActive && exitingKey === 'settings';
  const isChangelogExiting = !isChangelogActive && exitingKey === 'changelog';
  const isProfileExiting =
    !isProfileActive &&
    Boolean(
      exitingKey &&
        (exitingKey === 'profile' ||
          (exitingKey.startsWith('user:') && Boolean(user && Number(exitingKey.slice(5)) === user.osu_id))),
    );
  const isModQueueExiting = !isModQueueActive && exitingKey === 'modqueue';
  const isAdminExiting = !isAdminActive && exitingKey === 'admin';

  const renderNonKeepAliveView = (slotKey: string) => {
    const viewName = slotKey.startsWith('user:') ? 'user' : slotKey;
    const slotUserId = slotKey.startsWith('user:') ? Number(slotKey.slice(5)) || null : null;
    if (viewName === 'user') {
      return <UserProfilePage userId={slotUserId} />;
    }
    return <LibraryPage />;
  };

  const slotClassFor = (active: boolean, exiting: boolean, keyMatch: boolean) =>
    active ? `is-active${keyMatch ? ' is-entering' : ''}` : exiting ? 'is-exiting' : 'is-hidden';

  const librarySlotClass = slotClassFor(isLibraryActive, isLibraryExiting, enteringKey === 'library');
  const editorSlotClass = slotClassFor(isEditorActive, isEditorExiting, enteringKey === 'editor');
  const workshopSlotClass = slotClassFor(isWorkshopActive, isWorkshopExiting, enteringKey === 'workshop');
  const beatmapsSlotClass = slotClassFor(isBeatmapsActive, isBeatmapsExiting, enteringKey === 'beatmaps');
  const settingsSlotClass = slotClassFor(isSettingsActive, isSettingsExiting, enteringKey === 'settings');
  const changelogSlotClass = slotClassFor(isChangelogActive, isChangelogExiting, enteringKey === 'changelog');
  const profileSlotClass = slotClassFor(
    isProfileActive,
    isProfileExiting,
    enteringKey === 'profile' || (enteringKey === activeKey && isProfileActive),
  );
  const modQueueSlotClass = slotClassFor(isModQueueActive, isModQueueExiting, enteringKey === 'modqueue');
  const adminSlotClass = slotClassFor(isAdminActive, isAdminExiting, enteringKey === 'admin');

  const isActiveKeepAlive =
    isLibraryActive ||
    isEditorActive ||
    isWorkshopActive ||
    isBeatmapsActive ||
    isSettingsActive ||
    isChangelogActive ||
    isProfileActive ||
    isModQueueActive ||
    isAdminActive;

  return (
    <div
      className="hsb-desktop-shell"
      data-active-view={view}
      data-titlebar={isFullscreen ? 'hidden' : isEditorActive ? 'merged' : 'standard'}
    >
      {/* Fixed 64px spacer reserves collapsed sidebar rail; overlay Sidebar never squeezes content */}
      <div className="hsb-nav-rail-spacer" aria-hidden="true" />

      <div className="hsb-desktop-content">
        {/* Editor merges its header into the window top bar: titlebar shrinks to floating window controls */}
        <TitleBar
          onCloseRequest={requestGracefulClose}
          merged={isEditorActive}
          dragSurfaceSelector=".hsb-stage-slot--edge.is-active .editor-main-header"
          pageTitle={
            view === 'library' ? '音效库'
              : view === 'workshop' ? '音效工坊'
              : view === 'beatmaps' ? '本地谱面库'
              : view === 'modqueue' ? '活动'
              : view === 'changelog' ? '更新日志'
              : view === 'settings' ? '设置'
              : view === 'profile' ? '个人主页'
              : view === 'user' ? '用户主页'
              : view === 'admin' ? '管理后台'
              : undefined
          }
        />

        <main className="hsb-desktop-stage">
          {/* Keep-Alive Library Slot */}
          {libraryMounted && (
            <div className={`hsb-stage-slot ${librarySlotClass}`} aria-hidden={!isLibraryActive || undefined}>
              <Suspense fallback={slotFallback}>
                <LibraryPage />
                {isLibraryActive && bootMarker}
              </Suspense>
            </div>
          )}

          {/* Keep-Alive Editor Slot */}
          {editorMounted && (
            <div className={`hsb-stage-slot hsb-stage-slot--edge ${editorSlotClass}`} aria-hidden={!isEditorActive || undefined}>
              <Suspense fallback={slotFallback}>
                <EditorView />
                {isEditorActive && bootMarker}
              </Suspense>
            </div>
          )}

          {/* Keep-Alive Workshop Slot */}
          {workshopMounted && (
            <div className={`hsb-stage-slot ${workshopSlotClass}`} aria-hidden={!isWorkshopActive || undefined}>
              <Suspense fallback={slotFallback}>
                <WorkshopPage />
                {isWorkshopActive && bootMarker}
              </Suspense>
            </div>
          )}

          {/* Keep-Alive Local Beatmap Library Slot */}
          {beatmapsMounted && (
            <div className={`hsb-stage-slot ${beatmapsSlotClass}`} aria-hidden={!isBeatmapsActive || undefined}>
              <Suspense fallback={slotFallback}>
                <LocalBeatmapLibraryPage />
                {isBeatmapsActive && bootMarker}
              </Suspense>
            </div>
          )}

          {/* Keep-Alive Settings Slot */}
          {settingsMounted && (
            <div className={`hsb-stage-slot ${settingsSlotClass}`} aria-hidden={!isSettingsActive || undefined}>
              <Suspense fallback={slotFallback}>
                <ClientSettingsPage />
                {isSettingsActive && bootMarker}
              </Suspense>
            </div>
          )}

          {/* Keep-Alive Changelog Slot */}
          {changelogMounted && (
            <div className={`hsb-stage-slot ${changelogSlotClass}`} aria-hidden={!isChangelogActive || undefined}>
              <Suspense fallback={slotFallback}>
                <ChangelogPage />
                {isChangelogActive && bootMarker}
              </Suspense>
            </div>
          )}

          {/* Keep-Alive Own Profile Slot */}
          {profileMounted && (
            <div className={`hsb-stage-slot ${profileSlotClass}`} aria-hidden={!isProfileActive || undefined}>
              <Suspense fallback={slotFallback}>
                <ProfilePage />
                {isProfileActive && bootMarker}
              </Suspense>
            </div>
          )}

          {/* Keep-Alive ModQueue / Activity Hub Slot */}
          {modQueueMounted && (
            <div className={`hsb-stage-slot ${modQueueSlotClass}`} aria-hidden={!isModQueueActive || undefined}>
              <Suspense fallback={slotFallback}>
                <ModQueuePage />
                {isModQueueActive && bootMarker}
              </Suspense>
            </div>
          )}

          {/* Keep-Alive Admin Slot */}
          {adminMounted && (
            <div className={`hsb-stage-slot ${adminSlotClass}`} aria-hidden={!isAdminActive || undefined}>
              <Suspense fallback={slotFallback}>
                <AdminPage />
                {isAdminActive && bootMarker}
              </Suspense>
            </div>
          )}

          {/* Outgoing Non-Keep-Alive View (playing exit animation) */}
          {exitingKey && !isKeepAliveSlotKey(exitingKey) && exitingKey !== activeKey && (
            <div key={exitingKey} className="hsb-stage-slot is-exiting" aria-hidden="true">
              <Suspense fallback={slotFallback}>{renderNonKeepAliveView(exitingKey)}</Suspense>
            </div>
          )}

          {/* Active Non-Keep-Alive View (other users' profiles, admin) */}
          {!isActiveKeepAlive && (
            <div
              key={activeKey}
              className={`hsb-stage-slot is-active${enteringKey === activeKey ? ' is-entering' : ''}`}
            >
              <Suspense fallback={slotFallback}>
                {renderNonKeepAliveView(activeKey)}
                {bootMarker}
              </Suspense>
            </div>
          )}
        </main>
      </div>

      {/* Independent full-height overlay navigation rail (64px -> 192px) */}
      <Sidebar />

      <DesktopLoginModal />
      <UpdateModal onFlushBeforeInstall={flushAllBeforeExitOrUpdate} />
      <CustomCursor />

      {shortcutsPresence.value && (
        <ShortcutsPanel
          presence={shortcutsPresence.state}
          overlayClassName="z-[120]"
          manager={shortcutManager}
          onSetBinding={applyShortcutBinding}
          onResetBinding={resetShortcutBinding}
          onResetAll={resetAllShortcuts}
          onClose={() => setShortcutsModalOpen(false)}
        />
      )}

      <DesktopExitOverlay
        mode={exitPromptMode}
        closingAction={closingAction}
        onConfirmExit={requestGracefulClose}
        onDismiss={() => setExitPromptMode(null)}
        onSaveAndExit={() => void executeFlushAndClose(true)}
        onDiscardAndExit={() => void executeFlushAndClose(false)}
      />
    </div>
  );
}
