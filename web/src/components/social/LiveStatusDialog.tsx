import { useCallback, useEffect, useRef, useState } from 'react';
import { Radio, RefreshCw, Users } from 'lucide-react';
import { toast } from 'sonner';
import guestAvatarUrl from '@/assets/guest-avatar.webp';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { fetchLiveRoomStatusApi } from '@/lib/api';
import { createLatestRequest } from '@/lib/latestRequest';
import { useLiveStatusModalStore } from '@/lib/liveStatusModal';
import { safeHttpUrl } from '@/lib/safeUrl';
import { useStore } from '@/store';
import type { LiveRoomStatusResponse } from '@/types';
import './LiveStatusDialog.css';

function formatStartedAgo(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return '刚刚开播';
  if (sec < 3600) return `已开播 ${Math.floor(sec / 60)} 分钟`;
  return `已开播 ${Math.floor(sec / 3600)} 小时`;
}

export function LiveStatusDialog() {
  const open = useLiveStatusModalStore((s) => s.open);
  const roomCode = useLiveStatusModalStore((s) => s.roomCode);
  const fallback = useLiveStatusModalStore((s) => s.fallback);
  const closeModal = useLiveStatusModalStore((s) => s.closeLiveStatusModal);

  const setRoute = useStore((s) => s.setRoute);
  const setViewUser = useStore((s) => s.setViewUser);

  const [statusData, setStatusData] = useState<LiveRoomStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqRef = useRef(createLatestRequest());

  const loadStatus = useCallback(async (code: string) => {
    setLoading(true);
    setError(null);
    const res = await reqRef.current
      .run(() => fetchLiveRoomStatusApi(code))
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : '获取直播状态失败');
        return null;
      });
    if (!res) {
      setLoading(false);
      return;
    }
    if (res.current) {
      setStatusData(res.value);
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const req = reqRef.current;
    if (!open || !roomCode) {
      req.cancel();
      return;
    }
    const timer = window.setTimeout(() => {
      setStatusData(null);
      void loadStatus(roomCode);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      req.cancel();
    };
  }, [open, roomCode, loadStatus]);

  const handleJoin = () => {
    if (!roomCode) return;
    const state = useStore.getState();
    if (state.view === 'editor' && state.liveRoomCode === roomCode) {
      closeModal();
      toast.info('已在当前直播间中');
      return;
    }
    closeModal();
    setRoute({ view: 'editor', viewUserId: null, liveRoomCode: roomCode });
  };

  const hostUsername = statusData?.host.username ?? fallback?.hostUsername ?? '主播';
  const hostOsuId = statusData?.host.osuId ?? fallback?.hostOsuId ?? 0;
  const hostAvatarRaw =
    statusData?.host.avatar ??
    fallback?.hostAvatar ??
    (hostOsuId > 0 ? `https://a.ppy.sh/${hostOsuId}` : null);
  const hostAvatar = safeHttpUrl(hostAvatarRaw, { httpsOnly: true }) ?? guestAvatarUrl;

  const liveStatus = statusData?.status;
  const statusLabel =
    liveStatus === 'live'
      ? '直播中'
      : liveStatus === 'host_reconnecting'
        ? '主播重连中'
        : liveStatus === 'ended'
          ? '已结束'
          : loading
            ? '读取状态中…'
            : '状态未知';
  const statusClass =
    liveStatus === 'live'
      ? 'is-live'
      : liveStatus === 'host_reconnecting'
        ? 'is-reconnecting'
        : 'is-ended';

  const beatmapText = statusData?.beatmap
    ? `${statusData.beatmap.artist || '未知曲师'} - ${statusData.beatmap.title || '未知曲目'}`
    : statusData?.title || fallback?.title || '暂未同步谱面信息';
  const versionText = statusData?.beatmap?.version ? `[${statusData.beatmap.version}]` : '';
  const canJoin = Boolean(roomCode) && !loading && !error && liveStatus !== 'ended';

  return (
    <Dialog open={open} onOpenChange={(next) => !next && closeModal()}>
      <DialogContent
        className="hsb-live-status-dialog"
        data-testid="live-status-dialog"
        data-editor-modal="true"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Radio size={16} className="text-[#FF66AB]" />
            协同直播状态
          </DialogTitle>
        </DialogHeader>

        <div className="hsb-live-status-head">
          <span className={`hsb-live-status-pill ${statusClass}`}>
            <span className="hsb-live-status-dot" />
            {statusLabel}
          </span>
          {roomCode && <span className="hsb-live-status-code">房间号 #{roomCode}</span>}
        </div>

        {error ? (
          <div className="hsb-live-status-error">{error}</div>
        ) : (
          <div className="hsb-live-status-card">
            <div className="hsb-live-status-host">
              <div className="hsb-live-status-host-left">
                <img src={hostAvatar} alt={hostUsername} className="hsb-live-status-avatar" />
                <div className="hsb-live-status-host-meta">
                  <strong>{hostUsername}</strong>
                  <span>
                    {statusData?.createdAt ? formatStartedAgo(statusData.createdAt) : '协同直播房主'}
                  </span>
                </div>
              </div>
              {hostOsuId > 0 && (
                <button
                  type="button"
                  className="hsb-live-status-link-btn"
                  onClick={() => {
                    closeModal();
                    setViewUser(hostOsuId);
                  }}
                >
                  查看主页
                </button>
              )}
            </div>

            <div className="hsb-live-status-map">
              <span className="hsb-live-status-map-label">当前谱面</span>
              <span className="hsb-live-status-map-title">{beatmapText}</span>
              {versionText && <span className="hsb-live-status-map-sub">{versionText}</span>}
            </div>

            {statusData?.roomSettings && (
              <div className="hsb-live-status-perms">
                <span className="hsb-live-status-perm-pill">
                  {statusData.roomSettings.allowAllEdit ? '全员可编辑' : '仅授权可编辑'}
                </span>
                <span className="hsb-live-status-perm-pill">
                  {statusData.roomSettings.allowViewerDraw ? '观众画笔开启' : '观众画笔关闭'}
                </span>
                <span className="hsb-live-status-perm-pill">
                  {statusData.roomSettings.allowViewerChat ? '房间聊天开启' : '房间聊天关闭'}
                </span>
              </div>
            )}

            <div className="hsb-live-status-members">
              <div className="hsb-live-status-members-head">
                <span className="inline-flex items-center gap-1.5">
                  <Users size={13} />
                  当前在线成员
                </span>
                <span>
                  {statusData ? `${statusData.participantCount} / ${statusData.maxParticipants}` : '—'}
                </span>
              </div>
              {statusData && statusData.participants.length > 0 ? (
                <div className="hsb-live-status-member-list osu-scroll">
                  {statusData.participants.map((p) => (
                    <span key={p.clientId} className="hsb-live-status-member-chip">
                      <span>{p.username}</span>
                      {p.isHost ? (
                        <span className="hsb-live-status-member-badge">主播</span>
                      ) : p.canEdit ? (
                        <span className="hsb-live-status-member-badge">可编辑</span>
                      ) : p.isGuest ? (
                        <span className="hsb-live-status-member-badge">游客</span>
                      ) : null}
                    </span>
                  ))}
                </div>
              ) : (
                <span className="text-[11.5px] text-zinc-400">
                  {loading
                    ? '正在查询房间成员…'
                    : liveStatus === 'ended'
                      ? '本次直播已结束'
                      : '暂无在线成员'}
                </span>
              )}
            </div>
          </div>
        )}

        <div className="hsb-live-status-footer">
          <button
            type="button"
            className="hsb-live-status-btn"
            disabled={!roomCode || loading}
            onClick={() => roomCode && void loadStatus(roomCode)}
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            刷新状态
          </button>

          <div className="hsb-live-status-footer-right">
            <button type="button" className="hsb-live-status-btn" onClick={closeModal}>
              暂不加入
            </button>
            <button
              type="button"
              className="hsb-live-status-btn is-primary"
              disabled={!canJoin}
              data-testid="live-status-join-btn"
              onClick={handleJoin}
            >
              加入直播
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
