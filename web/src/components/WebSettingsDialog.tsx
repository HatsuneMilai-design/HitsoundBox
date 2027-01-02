import { HsbCheckbox } from '@/components/ui';
import { useSyncExternalStore } from 'react';
import { RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { AppSelect } from '@/components/ui/app-select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  readWebBeatmapSourcePref,
  subscribeWebBeatmapSourcePref,
  writeWebBeatmapSourcePref,
  type WebBeatmapDownloadSourcePref,
} from '@/lib/beatmapDownload';
import { resetWebSettings, useWebSettings, writeWebSettings } from '@/lib/webSettings';
import { setMascotEnabled, useMascotSettings } from '@/components/mascot/mascotSettings';
import { resetEditorQueuePrefs, useEditorQueuePrefs, writeEditorQueuePrefs } from '@/lib/editorQueuePrefs';
import { updateNotificationPrefs, useNotificationPrefsStore } from '@/lib/notificationPrefs';
import { useStore } from '@/store';
import './WebSettingsDialog.css';

export interface WebSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function WebSettingsDialog({ open, onOpenChange }: WebSettingsDialogProps) {
  const settings = useWebSettings();
  const mascotSettings = useMascotSettings();
  const queuePrefs = useEditorQueuePrefs();
  const user = useStore((s) => s.user);
  const notifPrefs = useNotificationPrefsStore();
  const sourcePref = useSyncExternalStore(
    subscribeWebBeatmapSourcePref,
    readWebBeatmapSourcePref,
    readWebBeatmapSourcePref,
  );

  const handleReset = () => {
    resetWebSettings();
    setMascotEnabled(true);
    resetEditorQueuePrefs();
    writeWebBeatmapSourcePref('auto');
    if (user) {
      void updateNotificationPrefs({ notifyUpdates: false, notifyFollowedLive: false });
    }
    toast.success('已恢复网页端默认设置');
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="hsb-web-settings-dialog"
        data-testid="web-settings-dialog"
        data-editor-modal="true"
      >
        <DialogHeader>
          <DialogTitle>网页端设置</DialogTitle>
          <DialogDescription>
            仅保存在当前浏览器，与桌面客户端的窗口及本地目录设置相互独立。
          </DialogDescription>
        </DialogHeader>

        <div className="hsb-web-settings-body osu-scroll">
          <section className="hsb-web-settings-card">
            <h3 className="hsb-web-settings-card-title">外观、光标与看板娘</h3>

            <label className="hsb-web-settings-row is-clickable">
              <div className="hsb-web-settings-info">
                <strong>自定义拖动光标</strong>
                <span>
                  在时间轴底沿、滑条尾部折返、侧栏与浮窗边角等位置使用粉白风格拖动光标，关闭后恢复浏览器原生光标。
                </span>
              </div>
              <HsbCheckbox
                checked={settings.customDragCursors}
                data-testid="web-setting-drag-cursors"
                onChange={(e) => writeWebSettings({ customDragCursors: e.target.checked })}
              />
            </label>

            <label className="hsb-web-settings-row is-clickable">
              <div className="hsb-web-settings-info">
                <strong>网页主题光标</strong>
                <span>
                  在网页内启用与客户端同款的粉白 osu! 风格主指针与点击波纹，默认关闭以保留系统主指针。
                </span>
              </div>
              <HsbCheckbox
                checked={settings.customThemeCursor}
                data-testid="web-setting-theme-cursor"
                onChange={(e) => writeWebSettings({ customThemeCursor: e.target.checked })}
              />
            </label>

            <label className="hsb-web-settings-row is-clickable">
              <div className="hsb-web-settings-info">
                <strong>看板娘「十云」</strong>
                <span>
                  在右下角显示看板娘「十云」，支持对话检索音效、谱面检查与跳转；关闭后完全隐藏。
                </span>
              </div>
              <HsbCheckbox
                checked={mascotSettings.enabled}
                data-testid="web-setting-mascot-enabled"
                onChange={(e) => setMascotEnabled(e.target.checked)}
              />
            </label>

            <label className="hsb-web-settings-row is-clickable">
              <div className="hsb-web-settings-info">
                <strong>从投稿队列或活动打开谱面时自动弹出投稿队列面板</strong>
                <span>
                  从投稿队列或活动投稿页点击「在编辑器打开」时，若编辑器内的投稿队列面板处于隐藏状态则自动展开。
                </span>
              </div>
              <HsbCheckbox
                checked={queuePrefs.autoOpenQueuePanel}
                data-testid="web-setting-auto-open-queue"
                onChange={(e) => writeEditorQueuePrefs({ autoOpenQueuePanel: e.target.checked })}
              />
            </label>
          </section>

          <section className="hsb-web-settings-card">
            <h3 className="hsb-web-settings-card-title">显示与性能</h3>

            <label className="hsb-web-settings-row is-clickable">
              <div className="hsb-web-settings-info">
                <strong>显示当前帧数（FPS）</strong>
                <span>
                  在页面右下角以紧凑浮窗实时显示当前帧率与帧耗时，默认关闭。
                </span>
              </div>
              <HsbCheckbox
                checked={settings.showFps}
                data-testid="web-setting-show-fps"
                onChange={(e) => writeWebSettings({ showFps: e.target.checked })}
              />
            </label>

            <label className="hsb-web-settings-row is-clickable">
              <div className="hsb-web-settings-info">
                <strong>性能模式（关闭毛玻璃与点击波纹）</strong>
                <span>
                  关闭界面半透明毛玻璃模糊与鼠标点击波纹特效以降低显卡合成负载，感到卡顿时建议开启。
                </span>
              </div>
              <HsbCheckbox
                checked={settings.performanceMode}
                data-testid="web-setting-performance-mode"
                onChange={(e) => writeWebSettings({ performanceMode: e.target.checked })}
              />
            </label>
          </section>

          <section className="hsb-web-settings-card">
            <h3 className="hsb-web-settings-card-title">消息通知</h3>

            <label className={`hsb-web-settings-row ${!user || notifPrefs.saving ? '' : 'is-clickable'}`}>
              <div className="hsb-web-settings-info">
                <strong>接收更新推送通知</strong>
                <span>
                  {user
                    ? '开启后将推送网站更新日志与活动更新提醒，默认关闭。'
                    : '登录后可开启，开启后将随账号云端同步。'}
                </span>
              </div>
              <HsbCheckbox
                checked={notifPrefs.notifyUpdates}
                disabled={!user || notifPrefs.saving}
                data-testid="web-setting-notify-updates"
                onChange={(e) => void updateNotificationPrefs({ notifyUpdates: e.target.checked })}
              />
            </label>

            <label className={`hsb-web-settings-row ${!user || notifPrefs.saving ? '' : 'is-clickable'}`}>
              <div className="hsb-web-settings-info">
                <strong>关注的人直播推送通知</strong>
                <span>
                  {user
                    ? '开启后，你关注的主播发起协同直播时会收到站内通知与实时浮窗，点击可查看状态或加入。'
                    : '登录后可开启，及时获知关注主播的协同直播动态。'}
                </span>
              </div>
              <HsbCheckbox
                checked={notifPrefs.notifyFollowedLive}
                disabled={!user || notifPrefs.saving}
                data-testid="web-setting-notify-followed-live"
                onChange={(e) =>
                  void updateNotificationPrefs({ notifyFollowedLive: e.target.checked })
                }
              />
            </label>
          </section>

          <section className="hsb-web-settings-card">
            <h3 className="hsb-web-settings-card-title">谱面下载</h3>

            <div className="hsb-web-settings-row">
              <div className="hsb-web-settings-info">
                <strong>下载源偏好</strong>
                <span>
                  选择默认优先使用的谱面下载源；过慢或异常时自动切换备用源（Sayo / 云端镜像（东京）/ 直连），与编辑器同步生效。
                </span>
              </div>
              <AppSelect
                value={sourcePref}
                aria-label="下载源偏好"
                className="hsb-web-settings-select"
                data-testid="web-setting-source-pref"
                onChange={(e) =>
                  writeWebBeatmapSourcePref(e.target.value as WebBeatmapDownloadSourcePref)
                }
              >
                <option value="auto">Sayo</option>
                <option value="cloud_relay_first">云端镜像（东京）</option>
                <option value="osu_direct_first">直连（osu.direct）</option>
              </AppSelect>
            </div>
          </section>
        </div>

        <div className="hsb-web-settings-footer">
          <span className="hsb-web-settings-note">即时生效 · 保存在本地浏览器</span>
          <button
            type="button"
            className="hsb-web-settings-reset"
            data-testid="web-settings-reset"
            onClick={handleReset}
          >
            <RotateCcw size={13} />
            恢复默认
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
