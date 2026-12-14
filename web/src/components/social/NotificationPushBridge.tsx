import { useEffect, useRef } from 'react';
import { Radio } from 'lucide-react';
import { toast } from 'sonner';
import { fetchNotificationsApi, markNotificationsReadApi } from '@/lib/api';
import { openLiveStatusModal } from '@/lib/liveStatusModal';
import { syncNotificationPrefs, useNotificationPrefsStore } from '@/lib/notificationPrefs';
import { useSiteEvents } from '@/lib/siteEvents';
import { useStore } from '@/store';
import { eventNotification } from '@/lib/eventNotification';
import type { NotificationItem } from '@/types';
import { LiveStatusDialog } from './LiveStatusDialog';

function markReadQuietly(id: number): void {
  void markNotificationsReadApi({ ids: [id] }).catch(() => {});
}

function showLivePushToast(n: NotificationItem): void {
  const roomCode = n.payload.roomCode?.trim().toLowerCase();
  if (!roomCode) return;
  const hostUsername = n.payload.from?.username ?? '关注的主播';
  const hostOsuId = n.payload.from?.osu_id;
  const hostAvatar = n.payload.from?.avatar;
  const title = n.payload.title?.trim() ?? '';

  const openStatus = (toastId: string | number) => {
    toast.dismiss(toastId);
    if (!n.read_at) markReadQuietly(n.id);
    openLiveStatusModal(roomCode, {
      hostUsername,
      hostOsuId,
      hostAvatar,
      title,
    });
  };

  const joinRoom = (toastId: string | number) => {
    toast.dismiss(toastId);
    if (!n.read_at) markReadQuietly(n.id);
    const state = useStore.getState();
    if (state.view === 'editor' && state.liveRoomCode === roomCode) {
      toast.info('已在当前直播间中');
      return;
    }
    state.setRoute({ view: 'editor', viewUserId: null, liveRoomCode: roomCode });
  };

  toast.custom(
    (toastId) => (
      <div className="hsb-live-push-toast" role="status">
        <button
          type="button"
          className="hsb-live-push-toast-body"
          onClick={() => openStatus(toastId)}
        >
          <Radio size={17} className="hsb-live-push-toast-icon" />
          <span className="hsb-live-push-toast-text">
            <strong>{hostUsername} 开启了协同直播</strong>
            <span>{title ? `当前谱面：${title}` : `点击查看房间 #${roomCode} 实时状态`}</span>
          </span>
        </button>
        <div className="hsb-live-push-toast-actions">
          <button
            type="button"
            className="hsb-live-push-toast-btn"
            onClick={() => openStatus(toastId)}
          >
            查看状态
          </button>
          <button
            type="button"
            className="hsb-live-push-toast-btn is-primary"
            onClick={() => joinRoom(toastId)}
          >
            直接加入
          </button>
        </div>
      </div>
    ),
    { duration: 10_000 },
  );
}

export function NotificationPushBridge() {
  const userId = useStore((s) => s.user?.id ?? null);
  const seenIdsRef = useRef<Set<number>>(new Set());
  const primedUserIdRef = useRef<number | null>(null);

  useEffect(() => {
    void syncNotificationPrefs(userId);
    seenIdsRef.current = new Set();
    primedUserIdRef.current = null;
    if (!userId) return;

    let alive = true;
    void fetchNotificationsApi()
      .then((res) => {
        if (!alive || useStore.getState().user?.id !== userId) return;
        const nextSeen = new Set<number>();
        for (const item of res.notifications) nextSeen.add(item.id);
        seenIdsRef.current = nextSeen;
        primedUserIdRef.current = userId;
      })
      .catch(() => {});

    return () => {
      alive = false;
    };
  }, [userId]);

  useSiteEvents(
    ['notifications'],
    () => {
      if (!userId) return;
      void Promise.all([syncNotificationPrefs(userId), fetchNotificationsApi()])
        .then(([, res]) => {
          if (useStore.getState().user?.id !== userId) return;
          if (primedUserIdRef.current !== userId) {
            const initSeen = new Set<number>();
            for (const item of res.notifications) initSeen.add(item.id);
            seenIdsRef.current = initSeen;
            primedUserIdRef.current = userId;
            return;
          }
          const prefs = useNotificationPrefsStore.getState();
          const fresh = res.notifications.filter((n) => !seenIdsRef.current.has(n.id));
          for (const item of res.notifications) seenIdsRef.current.add(item.id);
          for (const item of fresh) {
            if (item.read_at) continue;
            const event = eventNotification(item);
            if (event && (item.type !== 'event_post_published' || prefs.notifyUpdates)) {
              toast.info(event.text, { action: { label: '查看动态', onClick: () => {
                markReadQuietly(item.id);
                useStore.getState().openEventPost(event.postId);
              } } });
            } else if (item.type === 'live_started' && prefs.notifyFollowedLive && item.payload.roomCode) {
              showLivePushToast(item);
            } else if (item.type === 'changelog' && prefs.notifyUpdates) {
              const title = item.payload.title?.trim();
              toast.info(title ? `网站更新：「${title}」` : '网站发布了新的更新日志', {
                duration: 8000,
                action: {
                  label: '查看更新',
                  onClick: () => {
                    markReadQuietly(item.id);
                    useStore.getState().navigateChangelog(item.payload.changelogId ?? null);
                  },
                },
              });
            }
          }
        })
        .catch(() => {});
    },
    { enabled: Boolean(userId), debounceMs: 250 },
  );

  return <LiveStatusDialog />;
}
