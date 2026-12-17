/**
 * Phase H2-3: TopBar notification bell — unread badge, dropdown panel,
 * click-through navigation + mark read. Polling: on mount + on open
 * (no websockets).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck, ListMusic, MessageSquare, MessageSquareReply, NotebookText, PackagePlus, Radio, Rocket } from 'lucide-react';
import { toast } from 'sonner';
import { useStore } from '@/store';
import { fetchNotificationsApi, markNotificationsReadApi } from '@/lib/api';
import { parseUtcDate } from '@/lib/format';
import { createLatestRequest } from '@/lib/latestRequest';
import { openLiveStatusModal } from '@/lib/liveStatusModal';
import { useSiteEvents } from '@/lib/siteEvents';
import { eventNotification } from '@/lib/eventNotification';
import type { NotificationItem } from '@/types';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

const TYPE_ICON: Record<string, typeof Rocket> = {
  library_published: Rocket,
  library_version: PackagePlus,
  comment: MessageSquare,
  comment_reply: MessageSquareReply,
  changelog: NotebookText,
  live_started: Radio,
  mod_queue_submission: ListMusic,
  mod_queue_read: ListMusic,
  mod_queue_note: ListMusic,
  newcomer_event_review: ListMusic,
};

function describe(n: NotificationItem): string {
  if (n.type === 'changelog') {
    const title = n.payload.title?.trim();
    return title ? `更新日志：「${title}」` : '网站发布了新的更新日志';
  }
  const who = n.payload.from?.username ?? '有人';
  if (n.type === 'live_started') {
    const title = n.payload.title?.trim();
    return title ? `${who} 开启了协同直播：「${title}」` : `${who} 开启了协同直播`;
  }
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
      return `${who} 有新动态`;
  }
}

function relTime(iso: string): string {
  const t = parseUtcDate(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return `${Math.floor(s / 86400)} 天前`;
}

export function NotificationBell() {
  const userId = useStore(s => s.user?.id);
  return userId === undefined ? null : <NotificationSession key={userId} />;
}

export function NotificationSession() {
  const user = useStore((s) => s.user);
  const navigateLibrary = useStore((s) => s.navigateLibrary);
  const navigateChangelog = useStore((s) => s.navigateChangelog);
  const openEventPost = useStore((s) => s.openEventPost);
  const openModQueue = useStore((s) => s.openModQueue);
  const communityLibraries = useStore((s) => s.communityLibraries);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const refreshes = useRef(createLatestRequest());

  const refresh = useCallback(() => {
    const userId = useStore.getState().user?.id;
    if (userId === undefined) return;
    return refreshes.current.run(async () => {
      const r = await fetchNotificationsApi();
      return { userId, r };
    }).then(result => {
      if (!result.current) return;
      if (useStore.getState().user?.id !== result.value.userId) return;
      setItems(result.value.r.notifications);
      setUnread(result.value.r.unreadCount);
    }).catch(() => { /* keep stale */ });
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useSiteEvents(['notifications'], () => {
    void refresh();
  }, { enabled: Boolean(user) });

  if (!user) return null;

  const openNotification = async (n: NotificationItem) => {
    setOpen(false);
    if (!n.read_at) {
      try {
        const r = await markNotificationsReadApi({ ids: [n.id] });
        // 单条已读成功后作废旧刷新，避免旧列表把 read_at/unreadCount 写回。
        refreshes.current.cancel();
        setUnread(r.unreadCount);
        setItems((cur) => cur.map((x) => (x.id === n.id ? { ...x, read_at: 'now' } : x)));
      } catch {
        /* non-fatal */
      }
    }
    if (n.type === 'changelog') {
      navigateChangelog(n.payload.changelogId ?? null);
      return;
    }
    if (n.type === 'live_started' && n.payload.roomCode) {
      openLiveStatusModal(n.payload.roomCode, {
        hostUsername: n.payload.from?.username,
        hostOsuId: n.payload.from?.osu_id,
        hostAvatar: n.payload.from?.avatar,
        title: n.payload.title,
      });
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
    }
  };

  const markAll = async () => {
    try {
      const r = await markNotificationsReadApi({ all: true });
      // 全部已读成功后，作废更早发起、尚未落地的刷新，避免旧未读数回写。
      refreshes.current.cancel();
      setUnread(r.unreadCount);
      setItems((cur) => cur.map((x) => ({ ...x, read_at: x.read_at ?? 'now' })));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败');
    }
  };

  return (
    <DropdownMenu open={open} onOpenChange={(o) => { setOpen(o); if (o) void refresh(); }}>
      <DropdownMenuTrigger asChild>
        <button
          className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-zinc-400 transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-[#28243c] hover:text-white active:scale-95 data-[state=open]:bg-[#28243c] data-[state=open]:text-white"
          title="通知"
        >
          <Bell size={16} />
          {unread > 0 && (
            <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#FF66AB] px-1 text-[9px] font-bold text-[var(--hsb-on-accent,#2a0f1f)]">
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 border-[#28243c] bg-[#181628] p-0 text-zinc-200">
        <div className="flex items-center justify-between border-b border-[#28243c] px-3 py-2">
          <span className="text-xs font-semibold">通知</span>
          <button
            onClick={() => void markAll()}
            disabled={unread === 0}
            className="flex items-center gap-1 rounded px-1 py-0.5 text-[10px] text-zinc-500 transition-colors hover:text-[#FF66AB] active:opacity-80 disabled:opacity-40"
          >
            <CheckCheck size={11} />
            全部已读
          </button>
        </div>
        <div className="max-h-80 overflow-y-auto osu-scroll">
          {items.length === 0 ? (
            <p className="px-3 py-6 text-center text-[11px] text-zinc-600">暂无通知</p>
          ) : (
            items.map((n) => {
              const Icon = TYPE_ICON[n.type] ?? Bell;
              const label = describe(n);
              return (
                <button
                  key={n.id}
                  onClick={() => void openNotification(n)}
                  title={label}
                  className={`flex w-full items-start gap-2 px-3 py-2 text-left transition-colors hover:bg-[#28243c] active:bg-[#312d4c] ${
                    n.read_at ? 'opacity-60' : ''
                  }`}
                >
                  <Icon size={13} className={`mt-0.5 shrink-0 ${n.read_at ? 'text-zinc-500' : 'text-[#FF66AB]'}`} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11px]">{label}</span>
                    <span className="block text-[9px] text-zinc-600">{relTime(n.created_at)}</span>
                  </span>
                  {!n.read_at && <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[#FF66AB]" />}
                </button>
              );
            })
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
