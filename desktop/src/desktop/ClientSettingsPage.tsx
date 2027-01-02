import { HsbCheckbox } from '@/components/ui';
import { useEffect, useState } from 'react';
import { ArrowUpCircle, ExternalLink, FolderOpen, RefreshCw, RotateCcw, Wand2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { emitDesktopHostMessage } from '@/lib/desktopBridge';
import { setMascotEnabled, useMascotSettings } from '@/components/mascot/mascotSettings';
import { resetEditorQueuePrefs, useEditorQueuePrefs, writeEditorQueuePrefs } from '@/lib/editorQueuePrefs';
import { updateNotificationPrefs, useNotificationPrefsStore } from '@/lib/notificationPrefs';
import { useStore } from '@/store';
import { useDesktopStore } from './desktopStore';
import { checkForAppUpdate, useUpdaterStore } from './updater';
import { applyFrontendOtaAndReload, useFrontendOtaStore } from './frontendOta';
import {
  DEFAULT_CLIENT_SETTINGS,
  detectOsuSkinsFolder,
  detectOsuSongsFolder,
  getSavedSongsFolder,
  openLocalFolder,
  pickDirectoryDialog,
  saveSettings,
  type BeatmapDownloadSourceMode,
  type ClientSettings,
} from './tauriApi';
import './ClientSettingsPage.css';

export function ClientSettingsPage() {
  const user = useStore((s) => s.user);
  const settings = useDesktopStore((s) => s.settings);
  const bootstrap = useDesktopStore((s) => s.bootstrap);
  const setSettings = useDesktopStore((s) => s.setSettings);
  const mascotSettings = useMascotSettings();
  const queuePrefs = useEditorQueuePrefs();
  const notifNotifyUpdates = useNotificationPrefsStore((s) => s.notifyUpdates);
  const notifNotifyFollowedLive = useNotificationPrefsStore((s) => s.notifyFollowedLive);
  const notifLoaded = useNotificationPrefsStore((s) => s.loaded);
  const notifUserId = useNotificationPrefsStore((s) => s.userId);
  const notifSaving = useNotificationPrefsStore((s) => s.saving);
  const updaterStatus = useUpdaterStore((s) => s.status);
  const availableVersion = useUpdaterStore((s) => s.availableVersion);
  const discoverySource = useUpdaterStore((s) => s.discoverySource);
  const updaterError = useUpdaterStore((s) => s.error);
  const setUpdaterModalOpen = useUpdaterStore((s) => s.setModalOpen);
  const otaStatus = useFrontendOtaStore((s) => s.otaStatus);
  const otaChecking = useFrontendOtaStore((s) => s.checking);
  const checking = updaterStatus === 'checking' || otaChecking;
  const otaPendingVersion = otaStatus?.pendingBundleVersion ?? null;
  const [otaApplying, setOtaApplying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resolvedSavedSongsDir, setResolvedSavedSongsDir] = useState('');

  const notifyUpdatesChecked = Boolean(
    user && notifLoaded && notifUserId === user.id && notifNotifyUpdates,
  );
  const autoCheckUpdatesChecked = Boolean(settings.updateNotifications);
  const followedLiveChecked = Boolean(
    user && notifLoaded && notifUserId === user.id && notifNotifyFollowedLive,
  );
  const nativeUpdateInProgress =
    updaterStatus === 'downloading' ||
    updaterStatus === 'ready-to-install' ||
    updaterStatus === 'installing';
  const hasVisibleUpdate =
    Boolean(availableVersion) &&
    (nativeUpdateInProgress || discoverySource === 'manual' || autoCheckUpdatesChecked);
  const canShowOtaApply = Boolean(otaPendingVersion) && !hasVisibleUpdate && !nativeUpdateInProgress;

  useEffect(() => {
    let alive = true;
    void getSavedSongsFolder().then((dir) => {
      if (alive) setResolvedSavedSongsDir(dir);
    }).catch(() => {});
    return () => {
      alive = false;
    };
  }, [settings.localSavedSongsFolder]);

  const commit = async (
    next: Partial<ClientSettings>,
    notifySkins = false,
  ): Promise<ClientSettings | null> => {
    setSaving(true);
    try {
      const saved = await saveSettings(next);
      setSettings(saved);
      if (notifySkins) {
        emitDesktopHostMessage({ type: 'localSkinsFolderChanged', folder: saved.localSkinsFolder });
      }
      return saved;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存设置失败');
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleDownloadSourceMode = (beatmapDownloadSourceMode: BeatmapDownloadSourceMode) => {
    void commit({ beatmapDownloadSourceMode });
  };

  const handlePickSavedSongs = async () => {
    const chosen = await pickDirectoryDialog(
      '选择客户端本地保存（Songs）目录',
      settings.localSavedSongsFolder || resolvedSavedSongsDir,
    );
    if (!chosen) return;
    const saved = await commit({ localSavedSongsFolder: chosen });
    if (!saved) return;
    toast.success('已更新本地保存（Songs）目录');
  };

  const handleResetSavedSongs = async () => {
    const saved = await commit({ localSavedSongsFolder: '' });
    if (saved) toast.success('已恢复默认本地保存目录');
  };

  const handleOpenSavedSongs = async () => {
    try {
      await openLocalFolder();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '打开文件夹失败');
    }
  };

  const handlePickSongs = async () => {
    const chosen = await pickDirectoryDialog('选择 osu! Songs 谱面目录', settings.localSongsFolder);
    if (!chosen) return;
    const saved = await commit({ localSongsFolder: chosen });
    if (!saved) return;
    toast.success('已更新本地 Songs 目录');
  };

  const handleAutoSongs = async () => {
    try {
      const detected = await detectOsuSongsFolder();
      if (!detected) {
        toast.info('未能自动检测到 osu! Songs 目录，请手动选择');
        return;
      }
      const saved = await commit({ localSongsFolder: detected });
      if (!saved) return;
      toast.success(`已检测到 Songs 目录：${saved.localSongsFolder}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '自动检测失败');
    }
  };

  const handlePickSkins = async () => {
    const chosen = await pickDirectoryDialog('选择 osu! Skins 皮肤目录', settings.localSkinsFolder);
    if (!chosen) return;
    const saved = await commit({ localSkinsFolder: chosen }, true);
    if (!saved) return;
    toast.success('已更新本地 Skins 目录');
  };

  const handleAutoSkins = async () => {
    try {
      const detected = await detectOsuSkinsFolder();
      if (!detected) {
        toast.info('未能自动检测到 osu! Skins 目录，请手动选择');
        return;
      }
      const saved = await commit({ localSkinsFolder: detected }, true);
      if (!saved) return;
      toast.success(`已检测到 Skins 目录：${saved.localSkinsFolder}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '自动检测失败');
    }
  };

  const handleUpdateNotificationsToggle = async (checked: boolean) => {
    if (!user) {
      toast.info('请先登录再开启更新推送通知');
      return;
    }
    try {
      await updateNotificationPrefs({ notifyUpdates: checked });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存更新推送设置失败');
    }
  };

  const handleAutoCheckUpdatesToggle = (checked: boolean) => {
    void commit({ updateNotifications: checked });
  };

  const handleFollowedLiveToggle = async (checked: boolean) => {
    if (!user) {
      toast.info('请先登录再开启直播推送通知');
      return;
    }
    try {
      await updateNotificationPrefs({ notifyFollowedLive: checked });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存直播推送设置失败');
    }
  };

  const handleReset = async () => {
    const {
      displayMode: _displayMode,
      width: _width,
      height: _height,
      localSongsFolder: _songs,
      localSkinsFolder: _skins,
      localSavedSongsFolder: _saved,
      ...reset
    } = DEFAULT_CLIENT_SETTINGS;
    const saved = await commit(reset);
    setMascotEnabled(true);
    resetEditorQueuePrefs();
    if (user) {
      void updateNotificationPrefs({ notifyUpdates: false, notifyFollowedLive: false }).catch(() => {});
    }
    if (saved) {
      useStore.getState().setVolume(Math.max(0, Math.min(1, saved.siteVolume / 100)));
      toast.success('已恢复默认设置');
    }
  };

  return (
    <div className="hsb-settings-page osu-scroll" data-testid="client-settings-page">
      <div className="hsb-settings-inner">
        <header className="hsb-settings-header">
          <h1>设置</h1>
          <button
            type="button"
            className="hsb-settings-btn"
            disabled={saving}
            onClick={() => void handleReset()}
          >
            恢复默认
          </button>
        </header>

        {/* 显示与外观 */}
        <section className="hsb-settings-card">
          <h2 className="hsb-settings-section-title">显示与外观</h2>

          <div className="hsb-settings-grid">
            <label className="hsb-settings-row is-clickable">
              <div className="hsb-settings-row-info">
                <strong>显示当前帧数（FPS）</strong>
                <span>在右下角显示轻量级实时帧率与帧耗时胶囊（默认关闭）。</span>
              </div>
              <div className="hsb-settings-control-cell">
                <HsbCheckbox
                  checked={settings.showFps}
                  disabled={saving}
                  onChange={(e) => void commit({ showFps: e.target.checked })}
                />
              </div>
            </label>
            <label className="hsb-settings-row is-clickable">
              <div className="hsb-settings-row-info">
                <strong>程序内主题光标</strong>
                <span>
                  在客户端窗口与内置网页中使用 HitsoundBox 专属风格光标，关闭后恢复系统默认光标。
                </span>
              </div>
              <div className="hsb-settings-control-cell">
                <HsbCheckbox
                  checked={settings.customCursor}
                  disabled={saving}
                  onChange={(e) => void commit({ customCursor: e.target.checked })}
                />
              </div>
            </label>

            <label className="hsb-settings-row is-clickable">
              <div className="hsb-settings-row-info">
                <strong>侧栏展开动效</strong>
                <span>平滑展开或收起左侧导航。</span>
              </div>
              <div className="hsb-settings-control-cell">
                <HsbCheckbox
                  checked={settings.sidebarAnimations}
                  disabled={saving}
                  onChange={(e) => void commit({ sidebarAnimations: e.target.checked })}
                />
              </div>
            </label>

            <label className="hsb-settings-row is-clickable">
              <div className="hsb-settings-row-info">
                <strong>看板娘「十云」</strong>
                <span>在窗口右下角显示看板娘「十云」，支持对话、音效检索与谱面检查；关闭后完全隐藏。</span>
              </div>
              <div className="hsb-settings-control-cell">
                <HsbCheckbox
                  checked={mascotSettings.enabled}
                  disabled={saving}
                  onChange={(e) => setMascotEnabled(e.target.checked)}
                />
              </div>
            </label>

            <label className="hsb-settings-row is-clickable">
              <div className="hsb-settings-row-info">
                <strong>从投稿队列或活动打开谱面时自动弹出投稿队列面板</strong>
                <span>从投稿队列或活动投稿页点击「在编辑器打开」时，若编辑器内的投稿队列面板处于隐藏状态则自动展开。</span>
              </div>
              <div className="hsb-settings-control-cell">
                <HsbCheckbox
                  checked={queuePrefs.autoOpenQueuePanel}
                  disabled={saving}
                  data-testid="desktop-setting-auto-open-queue"
                  onChange={(e) => writeEditorQueuePrefs({ autoOpenQueuePanel: e.target.checked })}
                />
              </div>
            </label>

            <label className="hsb-settings-row is-clickable">
              <div className="hsb-settings-row-info">
                <strong>性能模式（关闭毛玻璃与点击波纹）</strong>
                <span>
                  关闭界面半透明毛玻璃模糊与鼠标点击波纹特效以降低显卡合成负载，低配设备或高刷屏感到卡顿时建议开启。
                </span>
              </div>
              <div className="hsb-settings-control-cell">
                <HsbCheckbox
                  checked={settings.performanceMode}
                  disabled={saving}
                  onChange={(e) => void commit({ performanceMode: e.target.checked })}
                />
              </div>
            </label>
          </div>
        </section>

        {/* 消息通知 */}
        <section className="hsb-settings-card">
          <h2 className="hsb-settings-section-title">消息通知</h2>

          <div className="hsb-settings-grid">
            <label
              className={`hsb-settings-row ${user ? 'is-clickable' : ''}`}
              title={user ? undefined : '登录后可开启更新推送通知'}
            >
              <div className="hsb-settings-row-info">
                <strong>接收更新推送通知</strong>
                <span>
                  {user
                    ? '接收网站更新日志与活动更新推送（默认关闭）。'
                    : '登录后可同步开启，接收网站更新日志与活动更新推送。'}
                </span>
              </div>
              <div className="hsb-settings-control-cell">
                <HsbCheckbox
                  checked={notifyUpdatesChecked}
                  disabled={saving || notifSaving || !user}
                  data-testid="desktop-setting-notify-updates"
                  onChange={(e) => void handleUpdateNotificationsToggle(e.target.checked)}
                />
              </div>
            </label>

            <label
              className={`hsb-settings-row ${user ? 'is-clickable' : ''}`}
              title={user ? undefined : '登录后可开启关注的人直播推送通知'}
            >
              <div className="hsb-settings-row-info">
                <strong>关注的人直播推送通知</strong>
                <span>
                  {user
                    ? '当关注的作者开启协作直播房间时弹出状态提醒，可查看房间信息或直接加入（同一主播 10 分钟内最多推送一次，默认关闭）。'
                    : '登录后可同步开启，关注的作者开播时将收到直播状态推送提醒。'}
                </span>
              </div>
              <div className="hsb-settings-control-cell">
                <HsbCheckbox
                  checked={followedLiveChecked}
                  disabled={saving || notifSaving || !user}
                  onChange={(e) => void handleFollowedLiveToggle(e.target.checked)}
                />
              </div>
            </label>
          </div>
        </section>

        {/* 谱面下载 */}
        <section className="hsb-settings-card">
          <h2 className="hsb-settings-section-title">谱面下载</h2>

          <div className="hsb-settings-grid">
            <div className="hsb-settings-row">
              <div className="hsb-settings-row-info">
                <strong>下载源偏好</strong>
                <span>
                  选择默认优先使用的谱面下载源；当首选源连不上或下载过慢时自动切换备用源（Sayo / 云端镜像（东京）/ 直连）。
                </span>
              </div>
              <div className="hsb-settings-control-cell">
                <Select
                  value={settings.beatmapDownloadSourceMode === 'cloudRelayFirst' || settings.beatmapDownloadSourceMode === 'osuDirectFirst'
                    ? settings.beatmapDownloadSourceMode : 'auto'}
                  disabled={saving}
                  onValueChange={(v) => handleDownloadSourceMode(v as BeatmapDownloadSourceMode)}
                >
                  <SelectTrigger className="hsb-settings-select-trigger" aria-label="下载源偏好">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="hsb-settings-select-content" position="popper">
                    <SelectItem value="auto" className="hsb-settings-select-item">Sayo</SelectItem>
                    <SelectItem value="cloudRelayFirst" className="hsb-settings-select-item">云端镜像（东京）</SelectItem>
                    <SelectItem value="osuDirectFirst" className="hsb-settings-select-item">直连（osu.direct）</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
        </section>

        {/* 本地谱面库 */}
        <section className="hsb-settings-card">
          <h2 className="hsb-settings-section-title">本地谱面库</h2>

          <div className="hsb-settings-grid">
            <label className="hsb-settings-row is-clickable">
              <div className="hsb-settings-row-info">
                <strong>加载谱面封面</strong>
                <span>为可见的谱面卡片和所选谱面加载图片。</span>
              </div>
              <div className="hsb-settings-control-cell">
                <HsbCheckbox
                  checked={settings.libraryCovers}
                  disabled={saving}
                  onChange={(e) => void commit({ libraryCovers: e.target.checked })}
                />
              </div>
            </label>
          </div>
        </section>

        {/* 本地 osu! 目录 */}
        <section className="hsb-settings-card">
          <h2 className="hsb-settings-section-title">本地目录</h2>

          <div className="hsb-settings-grid">
            <div className="hsb-settings-row">
              <div className="hsb-settings-row-info">
                <strong>本地保存目录（Songs）</strong>
                <span className="hsb-mono-path">
                  {settings.localSavedSongsFolder || (resolvedSavedSongsDir ? `默认：${resolvedSavedSongsDir}` : '默认：程序目录/Songs')}
                </span>
              </div>
              <div className="hsb-folder-actions">
                <button
                  type="button"
                  className="hsb-settings-btn"
                  disabled={saving}
                  onClick={() => void handleOpenSavedSongs()}
                >
                  <ExternalLink size={13} />
                  打开文件夹
                </button>
                <button
                  type="button"
                  className="hsb-settings-btn"
                  disabled={saving}
                  onClick={() => void handlePickSavedSongs()}
                >
                  <FolderOpen size={13} />
                  选择文件夹
                </button>
                {settings.localSavedSongsFolder && (
                  <button
                    type="button"
                    className="hsb-settings-btn"
                    disabled={saving}
                    onClick={() => void handleResetSavedSongs()}
                  >
                    <RotateCcw size={13} />
                    默认
                  </button>
                )}
              </div>
            </div>

            <div className="hsb-settings-row">
              <div className="hsb-settings-row-info">
                <strong>osu! Songs 目录</strong>
                <span className="hsb-mono-path">
                  {settings.localSongsFolder || '未手动指定（扫描时自动检测）'}
                </span>
              </div>
              <div className="hsb-folder-actions">
                <button
                  type="button"
                  className="hsb-settings-btn"
                  disabled={saving}
                  onClick={() => void handleAutoSongs()}
                >
                  <Wand2 size={13} />
                  自动检测
                </button>
                <button
                  type="button"
                  className="hsb-settings-btn"
                  disabled={saving}
                  onClick={() => void handlePickSongs()}
                >
                  <FolderOpen size={13} />
                  选择文件夹
                </button>
              </div>
            </div>

            <div className="hsb-settings-row">
              <div className="hsb-settings-row-info">
                <strong>osu! Skins 目录</strong>
                <span className="hsb-mono-path">
                  {settings.localSkinsFolder || '未手动指定（随 osu! 安装目录自动检测）'}
                </span>
              </div>
              <div className="hsb-folder-actions">
                <button
                  type="button"
                  className="hsb-settings-btn"
                  disabled={saving}
                  onClick={() => void handleAutoSkins()}
                >
                  <Wand2 size={13} />
                  自动检测
                </button>
                <button
                  type="button"
                  className="hsb-settings-btn"
                  disabled={saving}
                  onClick={() => void handlePickSkins()}
                >
                  <FolderOpen size={13} />
                  选择文件夹
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* 软件更新 */}
        <section className="hsb-settings-card">
          <h2 className="hsb-settings-section-title">软件更新</h2>
          <div className="hsb-settings-grid">
            <label className="hsb-settings-row is-clickable">
              <div className="hsb-settings-row-info">
                <strong>自动检查客户端更新</strong>
                <span>
                  在客户端启动及后台自动检查版本与界面更新（关闭后仍可手动检查）。
                </span>
              </div>
              <div className="hsb-settings-control-cell">
                <HsbCheckbox
                  checked={autoCheckUpdatesChecked}
                  disabled={saving}
                  data-testid="desktop-setting-auto-check-updates"
                  onChange={(e) => handleAutoCheckUpdatesToggle(e.target.checked)}
                />
              </div>
            </label>

            <div className="hsb-settings-row">
              <div className="hsb-settings-row-info">
                <strong>HitsoundBox v{bootstrap?.version ?? '1.0.0'}</strong>
                <span>
                  {hasVisibleUpdate
                    ? nativeUpdateInProgress
                      ? `正在更新客户端 v${availableVersion}…`
                      : `发现新版本 v${availableVersion}，可立即升级`
                    : nativeUpdateInProgress
                      ? '正在更新客户端…'
                    : checking
                      ? '正在检查更新…'
                    : canShowOtaApply
                      ? `发现界面热更新 (${otaPendingVersion})，刷新即可生效`
                      : updaterStatus === 'up-to-date'
                        ? autoCheckUpdatesChecked
                          ? '当前已是最新版本（已开启自动检查）'
                          : '当前已是最新版本（自动检查已关闭）'
                        : updaterStatus === 'error'
                          ? `上次检查失败：${updaterError ?? '网络异常'}`
                          : autoCheckUpdatesChecked
                            ? '已开启启动及后台自动检查，也可随时手动检查。'
                            : '自动检查已关闭，可随时点击右侧手动检查更新。'}
                </span>
              </div>
              <div className="hsb-folder-actions">
                {hasVisibleUpdate ? (
                  <button
                    type="button"
                    className="hsb-settings-btn"
                    onClick={() => setUpdaterModalOpen(true)}
                  >
                    <ArrowUpCircle size={13} />
                    查看更新 v{availableVersion}
                  </button>
                ) : canShowOtaApply ? (
                  <button
                    type="button"
                    className="hsb-settings-btn"
                    disabled={otaApplying || checking}
                    onClick={() => {
                      setOtaApplying(true);
                      void applyFrontendOtaAndReload().finally(() => setOtaApplying(false));
                    }}
                  >
                    <RefreshCw size={13} className={otaApplying ? 'animate-spin' : ''} />
                    {otaApplying ? '正在刷新…' : '立即刷新'}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="hsb-settings-btn"
                    disabled={checking || nativeUpdateInProgress}
                    onClick={() => void checkForAppUpdate({ silent: false })}
                  >
                    <RefreshCw size={13} className={checking ? 'animate-spin' : ''} />
                    {checking ? '检查中…' : '检查更新'}
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* 运行信息 */}
        <section className="hsb-settings-card hsb-settings-meta">
          <div>
            <span>客户端版本</span>
            <strong className="hsb-num">HitsoundBox v{bootstrap?.version ?? '1.0.0'}</strong>
          </div>
          <div>
            <span>界面版本</span>
            <strong className="hsb-num">
              {otaStatus?.usingOta && otaStatus.activeBundleVersion
                ? `${otaStatus.activeBundleVersion}（热更新）`
                : '内置随壳发布'}
            </strong>
          </div>
          <div>
            <span>本地服务</span>
            <strong className="hsb-mono hsb-num">
              {bootstrap
                ? `${bootstrap.origin}${bootstrap.usedPreferredPort ? '' : '（回退端口）'}`
                : '开发模式'}
            </strong>
          </div>
          <div>
            <span>用户数据目录</span>
            <strong className="hsb-mono">{bootstrap?.dataRoot ?? '%LOCALAPPDATA%/HitsoundBox'}</strong>
          </div>
          <div>
            <span>云端地址</span>
            <strong className="hsb-mono">{bootstrap?.apiBase ?? 'https://hitsoundbox.com'}</strong>
          </div>
        </section>
      </div>
    </div>
  );
}
