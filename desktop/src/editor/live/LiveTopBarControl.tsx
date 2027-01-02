import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Check, Copy, Eye, LogIn, MessageCircle, Pencil, Radio, Users, Volume2, X } from 'lucide-react';
import { toast } from 'sonner';
import { HsbCheckbox } from '@/components/ui';
import { loginUrlFor } from '../../lib/route';
import { EDITOR_MODAL_ATTR, useModalEscape } from '../editorModal';
import { useViewportPopup } from '../useViewportPopup';
import type { LiveSession, LiveUiSnapshot } from './liveSession';
import { formatLiveLatency, getLiveLatencyLevel } from './liveLatency';
import { parseLiveRoomCodeFromInput } from './protocol';
import './LiveRoom.css';

function formatClock(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const min = Math.floor(safe / 60_000);
  const sec = Math.floor((safe % 60_000) / 1000);
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export interface LiveTopBarControlProps {
  session: LiveSession;
  snapshot: LiveUiSnapshot;
  penHotkey?: string;
  chatHotkey?: string;
  chatVisible: boolean;
  onToggleChatVisible: () => void;
  onReturnToHostDifficulty?: () => void;
  onRejoinRoom?: (code: string) => void;
  onAfterStop?: () => void;
}

export function LiveTopBarControl({
  session,
  snapshot,
  penHotkey,
  chatHotkey,
  chatVisible,
  onToggleChatVisible,
  onReturnToHostDifficulty,
  onRejoinRoom,
  onAfterStop,
}: LiveTopBarControlProps) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [guestInput, setGuestInput] = useState('');
  const [syncedGuestName, setSyncedGuestName] = useState<string | null>(null);
  const [seenWhenHiddenId, setSeenWhenHiddenId] = useState<string | null>(null);
  const [prevChatVisible, setPrevChatVisible] = useState(chatVisible);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const chatMessages = useSyncExternalStore(session.subscribeChat, session.getChatSnapshot);

  useEffect(() => () => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  }, []);

  const currentGuestName = snapshot.self?.isGuest ? snapshot.self.username : null;
  if (currentGuestName !== syncedGuestName) {
    setSyncedGuestName(currentGuestName);
    if (currentGuestName !== null) setGuestInput(currentGuestName);
  }

  const lastChatMsg = chatMessages.length > 0 ? chatMessages[chatMessages.length - 1] : null;
  const lastChatKey = lastChatMsg ? (lastChatMsg.clientMsgId ?? lastChatMsg.id) : null;
  if (chatVisible !== prevChatVisible) {
    setPrevChatVisible(chatVisible);
    setSeenWhenHiddenId(chatVisible ? null : lastChatKey);
  }
  const hasUnreadChat =
    !chatVisible &&
    lastChatMsg !== null &&
    lastChatKey !== seenWhenHiddenId &&
    lastChatMsg.from !== snapshot.self?.clientId;

  useViewportPopup(anchorRef, popupRef, open ? 'live' : null, 332);
  useModalEscape(open, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!anchorRef.current?.contains(target) && !popupRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [open]);

  if (snapshot.phase === 'idle') return null;

  const isHost = Boolean(snapshot.self?.isHost);
  const count = snapshot.participants.length || 1;
  const followTarget = snapshot.followClientId
    ? snapshot.participants.find((p) => p.clientId === snapshot.followClientId) ?? null
    : null;
  const viewingOtherDifficulty =
    !isHost &&
    snapshot.hostDifficultyId !== null &&
    snapshot.viewingDifficultyId !== null &&
    snapshot.viewingDifficultyId !== snapshot.hostDifficultyId;
  const canDraw = Boolean(!viewingOtherDifficulty && (isHost || snapshot.room?.allowViewerDraw));

  const copyShareUrl = async () => {
    if (!snapshot.shareUrl) return;
    try {
      await navigator.clipboard.writeText(snapshot.shareUrl);
      setCopied(true);
      toast.success(`已复制直播短链：${snapshot.shareUrl}`);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopied(false);
      }, 1800);
    } catch {
      toast.info(`直播短链：${snapshot.shareUrl}`);
    }
  };

  const isReplaced = snapshot.phase === 'closed' && snapshot.closedReason === 'replaced';
  const latencyMs =
    snapshot.phase === 'connected' && typeof snapshot.latencyMs === 'number' && Number.isFinite(snapshot.latencyMs)
      ? Math.max(0, Math.round(snapshot.latencyMs))
      : null;
  const latencyLevel = latencyMs !== null ? getLiveLatencyLevel(latencyMs) : null;
  const latencyText = latencyMs !== null ? formatLiveLatency(latencyMs) : null;
  const pillText =
    snapshot.phase === 'starting'
      ? '开启直播…'
      : snapshot.phase === 'joining'
        ? '连接直播…'
        : snapshot.phase === 'reconnecting'
          ? '重连中…'
          : isReplaced
            ? '已在别处连接'
            : snapshot.phase === 'closed'
              ? '直播已结束'
              : isHost
                ? `直播中 · ${count}`
                : viewingOtherDifficulty
                  ? `其他难度 · ${count}`
                  : followTarget
                    ? `跟随 ${followTarget.username} · ${count}`
                    : `自由浏览 · ${count}`;

  const submitRename = (e: FormEvent) => {
    e.preventDefault();
    if (!guestInput.trim()) return;
    session.renameGuest(guestInput);
    toast.success('已更新显示 ID');
  };

  const handleStop = () => {
    setOpen(false);
    void session.stop().then(() => onAfterStop?.());
  };

  return (
    <div className="live-topbar-group" data-testid="live-topbar-group">
      <button
        ref={anchorRef}
        type="button"
        className={`live-pill-btn ${snapshot.phase === 'reconnecting' || isReplaced ? 'is-reconnecting' : ''}`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        data-testid="live-status-pill"
        title="查看直播成员、权限与短链接"
      >
        <span className="live-dot" aria-hidden="true" />
        <span className="max-w-[136px] truncate">{pillText}</span>
        {latencyText !== null && latencyLevel !== null && (
          <span
            className={`live-latency-badge is-${latencyLevel}`}
            data-testid="live-latency-pill"
            title={`直播服务器延迟 ${latencyText}（WS 往返）`}
          >
            {latencyText}
          </span>
        )}
        {snapshot.uploadProgress && (
          <span className="text-[10px] text-zinc-300 tabular-nums">
            {snapshot.uploadProgress.mode === 'mirror-download'
              ? snapshot.uploadProgress.percent !== undefined
                ? `(镜像 ${snapshot.uploadProgress.percent}%)`
                : '(镜像…)'
              : `(${snapshot.uploadProgress.done}/${snapshot.uploadProgress.total})`}
          </span>
        )}
      </button>

      {snapshot.shareUrl && (
        <button
          type="button"
          className="live-icon-btn"
          onClick={() => void copyShareUrl()}
          title={`复制直播短链：${snapshot.shareUrl}`}
          aria-label="复制直播短链"
          data-testid="live-copy-link"
        >
          {copied ? <Check size={15} className="text-emerald-400" /> : <Copy size={15} />}
        </button>
      )}

      {snapshot.phase === 'connected' && (
        <button
          type="button"
          className={`live-icon-btn ${snapshot.penActive ? 'is-active' : ''}`}
          disabled={!canDraw}
          onClick={() => session.togglePen()}
          title={
            canDraw
              ? `画笔（点击常驻${penHotkey ? `，按住 ${penHotkey} 临时画画，常驻时按 ${penHotkey} / Esc 关闭` : ''}；笔迹松手后自动淡出）`
              : viewingOtherDifficulty
                ? '正在查看其他难度，切回主播当前难度后可使用画笔'
                : '主播已暂停观众画笔'
          }
          aria-label="切换画笔"
          aria-pressed={snapshot.penActive}
          data-testid="live-pen-toggle"
        >
          <Pencil size={15} />
        </button>
      )}

      {(snapshot.phase === 'connected' || snapshot.phase === 'reconnecting') && (
        <button
          type="button"
          className={`live-icon-btn ${chatVisible ? 'is-chat-on' : ''}`}
          onClick={onToggleChatVisible}
          title={
            chatVisible
              ? `隐藏直播聊天${chatHotkey ? `（按 ${chatHotkey} 可随时唤出）` : ''}`
              : `显示直播聊天${chatHotkey ? `（快捷键 ${chatHotkey}）` : ''}`
          }
          aria-label={chatVisible ? '隐藏直播聊天' : '显示直播聊天'}
          aria-pressed={chatVisible}
          data-testid="live-chat-toggle"
        >
          <MessageCircle size={15} />
          {hasUnreadChat && <span className="live-chat-unread-dot" aria-hidden="true" />}
        </button>
      )}

      {open && (
        <div
          ref={popupRef}
          className="live-popover editor-viewport-popup anim-menu"
          role="dialog"
          aria-label="协同直播面板"
          data-editor-modal="true"
          data-testid="live-popover"
          data-wheel-scroll
        >
          <div className="flex items-center justify-between gap-2 pb-2">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-zinc-100">
              <Radio size={14} className="text-[#ff66ab]" />
              <span>{isHost ? '我的协同直播' : `${snapshot.room?.hostUsername ?? '主播'} 的直播`}</span>
            </div>
            <button
              type="button"
              className="rounded p-1 text-zinc-400 hover:bg-[#28243c] hover:text-zinc-100"
              onClick={() => setOpen(false)}
              aria-label="关闭直播面板"
            >
              <X size={14} />
            </button>
          </div>

          {snapshot.shareUrl && (
            <div className="live-url-row">
              <span className="live-url-text" title={snapshot.shareUrl} data-testid="live-share-url">
                {snapshot.shareUrl}
              </span>
              <button
                type="button"
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded bg-[#ff66ab] px-2.5 text-[11px] font-semibold text-black hover:bg-[#ff7fb8]"
                onClick={() => void copyShareUrl()}
              >
                {copied ? <Check size={12} /> : <Copy size={12} />}
                {copied ? '已复制' : '复制'}
              </button>
            </div>
          )}

          <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
            <span className="inline-flex items-center gap-1">
              <Users size={12} />
              在线 {count} / 16
            </span>
            <span className="inline-flex items-center gap-1.5">
              {snapshot.phase === 'connected' && (
                <>
                  <span
                    className="inline-flex items-center gap-1"
                    title="与直播服务器的 WebSocket 往返延迟"
                  >
                    <span>服务器</span>
                    {latencyText !== null && latencyLevel !== null ? (
                      <span
                        className={`live-latency-text is-${latencyLevel}`}
                        data-testid="live-latency-popover"
                      >
                        {latencyText}
                      </span>
                    ) : (
                      <span className="text-zinc-500" data-testid="live-latency-popover">
                        测速中…
                      </span>
                    )}
                  </span>
                  <span className="text-zinc-600" aria-hidden="true">·</span>
                </>
              )}
              <span>
                {snapshot.rtcOpenCount > 0
                  ? `直连通道 (${snapshot.rtcOpenCount} P2P)`
                  : count > 1
                    ? '中继通道'
                    : '等待观众加入'}
              </span>
            </span>
          </div>

          {snapshot.uploadProgress && (
            <div className="mt-2 rounded-md border border-[#2f2b47] bg-[#1a182c] px-2.5 py-1.5 text-[11px] text-zinc-300">
              <div className="flex items-center justify-between gap-2">
                <span>
                  {snapshot.uploadProgress.mode === 'mirror-download'
                    ? '正在从镜像加载谱面资源…'
                    : snapshot.uploadProgress.mode === 'download'
                      ? `正在同步音频与自定义音效 (${snapshot.uploadProgress.done}/${snapshot.uploadProgress.total}${snapshot.uploadProgress.viaP2p ? ' · P2P直连' : ''})…`
                      : `正在同步音频与自定义音效 (${snapshot.uploadProgress.done}/${snapshot.uploadProgress.total})…`}
                </span>
                {snapshot.uploadProgress.percent !== undefined && (
                  <span className="shrink-0 tabular-nums text-zinc-400">
                    {snapshot.uploadProgress.percent}%
                  </span>
                )}
              </div>
              <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[#2b2842]">
                <div
                  className={`h-full transition-[width] duration-150 ${
                    snapshot.uploadProgress.mode === 'mirror-download' ? 'bg-emerald-400' : 'bg-[#ff66ab]'
                  }`}
                  style={{
                    width: `${Math.max(
                      4,
                      snapshot.uploadProgress.percent ??
                        Math.round(
                          (snapshot.uploadProgress.done / Math.max(1, snapshot.uploadProgress.total)) * 100,
                        ),
                    )}%`,
                  }}
                />
              </div>
            </div>
          )}

          {!snapshot.uploadProgress && snapshot.mirrorSetId && (
            <div className="mt-2 flex items-center justify-between rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-200">
              <span>官网谱面 #{snapshot.mirrorSetId} · 镜像直连加载</span>
            </div>
          )}

          {isReplaced && (
            <div className="mt-2 rounded-md border border-amber-500/45 bg-amber-500/12 px-2.5 py-2 text-[11px] text-amber-100" data-testid="live-replaced-banner">
              <div>你已在其他标签页或设备连接此直播间，当前页面已自动断开。</div>
              {snapshot.code && (
                <button
                  type="button"
                  className="mt-2 flex h-7 w-full cursor-pointer items-center justify-center rounded bg-[#ff66ab] text-[11px] font-semibold text-black hover:bg-[#ff7fb8]"
                  onClick={() => {
                    const code = snapshot.code;
                    if (!code) return;
                    if (onRejoinRoom) onRejoinRoom(code);
                    else void session.joinRoom(code);
                  }}
                  data-testid="live-reclaim-btn"
                >
                  切回此页重连
                </button>
              )}
            </div>
          )}

          {snapshot.room && !snapshot.room.hostConnected && !isReplaced && (
            <div className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
              主播暂时掉线，正在等待重连（宽限 2 分钟）…
            </div>
          )}

          {snapshot.audioUnlockNeeded && (
            <button
              type="button"
              className="mt-2 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-[#ff66ab]/50 bg-[#ff66ab]/15 px-2.5 py-1.5 text-[12px] font-medium text-[#ffd6e9] hover:bg-[#ff66ab]/25"
              onClick={() => session.clearAudioUnlockNeeded()}
            >
              <Volume2 size={14} />
              点击开启同步音频播放
            </button>
          )}

          <div className="live-member-list" data-testid="live-member-list">
            {snapshot.participants.map((p) => {
              const isSelf = p.clientId === snapshot.self?.clientId;
              const isFollowing = snapshot.followClientId === p.clientId;
              const cursor = session.overlay.cursors.get(p.clientId);
              const displayMs = cursor ? cursor.timeMs : p.timeMs;
              return (
                <div
                  key={p.clientId}
                  className={`live-member-row ${isFollowing ? 'is-following' : ''}`}
                  data-testid={`live-member-${p.clientId}`}
                >
                  <span className="live-member-color" style={{ backgroundColor: p.color }} />
                  <button
                    type="button"
                    className="live-member-main"
                    disabled={isSelf}
                    onClick={() => session.setFollow(isFollowing ? null : p.clientId)}
                    title={isSelf ? '你自己' : isFollowing ? '点击取消跟随' : `点击跟随 ${p.username}`}
                  >
                    <span className="live-member-name">{p.username}</span>
                    {p.isHost && <span className="live-member-badge is-host">主播</span>}
                    {isSelf && <span className="live-member-badge">你</span>}
                    {!isSelf && isFollowing && (
                      <span className="live-member-badge is-host">
                        <Eye size={10} className="mr-0.5 inline" />
                        跟随
                      </span>
                    )}
                    {!isSelf && (
                      <span className="ml-auto shrink-0 text-[10px] tabular-nums text-zinc-500">
                        {formatClock(displayMs)}
                      </span>
                    )}
                  </button>
                  {isHost && !p.isHost && (
                    <button
                      type="button"
                      className={`live-member-edit-toggle ${p.canEdit ? 'is-on' : ''}`}
                      onClick={() => session.setParticipantEdit(p.clientId, !p.canEdit)}
                      title={p.canEdit ? '点击收回编辑权' : '点击授予协同编辑权'}
                      data-testid={`live-edit-toggle-${p.clientId}`}
                    >
                      {p.canEdit ? '可编辑' : '只读'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {!isHost && viewingOtherDifficulty ? (
            <button
              type="button"
              className="mt-2 flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-[#ff66ab]/45 bg-[#ff66ab]/15 text-[12px] font-medium text-[#ffd6e9] hover:bg-[#ff66ab]/25"
              onClick={() => {
                if (snapshot.room?.hostClientId && snapshot.phase === 'connected') {
                  session.setFollow(snapshot.room.hostClientId);
                } else {
                  onReturnToHostDifficulty?.();
                }
              }}
              data-testid="live-refollow-host"
            >
              <Eye size={13} />
              {snapshot.room?.hostClientId && snapshot.phase === 'connected' ? '回到主播当前难度并跟随' : '切回主播当前难度'}
            </button>
          ) : (
            !isHost && snapshot.room?.hostClientId && snapshot.followClientId !== snapshot.room.hostClientId && (
              <button
                type="button"
                className="mt-2 flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-[#ff66ab]/45 bg-[#ff66ab]/15 text-[12px] font-medium text-[#ffd6e9] hover:bg-[#ff66ab]/25"
                onClick={() => session.setFollow(snapshot.room!.hostClientId)}
                data-testid="live-refollow-host"
              >
                <Eye size={13} />
                回到跟随主播
              </button>
            )
          )}

          {isHost && snapshot.room && (
            <div className="mt-2.5 border-t border-[#28243c] pt-2">
              <label className="live-toggle-row">
                <span>允许所有人协同编辑</span>
                <HsbCheckbox
                  checked={snapshot.room.allowAllEdit}
                  onCheckedChange={(checked) => session.setAllowAllEdit(checked)}
                  data-testid="live-allow-all-edit"
                />
              </label>
              <label className="live-toggle-row">
                <span>允许观众使用画笔</span>
                <HsbCheckbox
                  checked={snapshot.room.allowViewerDraw}
                  onCheckedChange={(checked) => session.setAllowViewerDraw(checked)}
                  data-testid="live-allow-viewer-draw"
                />
              </label>
              <label className="live-toggle-row">
                <span>允许观众发言</span>
                <HsbCheckbox
                  checked={snapshot.room.allowViewerChat !== false}
                  onCheckedChange={(checked) => session.setAllowViewerChat(checked)}
                  data-testid="live-allow-viewer-chat"
                />
              </label>
            </div>
          )}

          {snapshot.self?.isGuest && (
            <div className="mt-2.5 border-t border-[#28243c] pt-2.5">
              <form className="flex items-center gap-1.5" onSubmit={submitRename}>
                <input
                  type="text"
                  maxLength={24}
                  value={guestInput}
                  onChange={(e) => setGuestInput(e.target.value)}
                  placeholder="修改光标显示 ID"
                  className="h-8 min-w-0 flex-1 rounded-md border border-[#34304f] bg-[#0e0c17] px-2 text-[12px] text-zinc-100 outline-none focus:border-[#ff66ab]"
                  data-testid="live-guest-name-input"
                />
                <button
                  type="submit"
                  className="h-8 shrink-0 cursor-pointer rounded-md bg-[#28243c] px-2.5 text-[11px] font-medium text-zinc-200 hover:bg-[#34304f]"
                >
                  改名
                </button>
              </form>
              {snapshot.code && (
                <a
                  href={loginUrlFor(`/l/${snapshot.code}`)}
                  className="mt-2 flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-[#34304f] bg-[#1b192e] text-[12px] text-zinc-200 hover:bg-[#28243c]"
                >
                  <LogIn size={13} />
                  登录 osu! 账号显示正式 ID
                </a>
              )}
            </div>
          )}

          <div className="mt-3 flex items-center justify-end border-t border-[#28243c] pt-2.5">
            <button
              type="button"
              className="h-8 cursor-pointer rounded-md border border-red-500/40 bg-red-500/15 px-3 text-[12px] font-medium text-red-300 hover:bg-red-500/25"
              onClick={handleStop}
              data-testid="live-stop-btn"
            >
              {isHost ? '结束直播' : '退出直播间'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export interface JoinLiveDialogProps {
  open: boolean;
  onClose: () => void;
  onJoin: (code: string) => void;
}

export function JoinLiveDialog({ open, onClose, onJoin }: JoinLiveDialogProps) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [prevOpen, setPrevOpen] = useState(open);
  const inputRef = useRef<HTMLInputElement>(null);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setValue('');
      setError(null);
    }
  }

  useModalEscape(open, onClose);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!open) return null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const code = parseLiveRoomCodeFromInput(value, true);
    if (!code) {
      setError('请输入有效的直播短链（如 https://hitsoundbox.com/l/k7m3x9）或 6 位房间码');
      return;
    }
    onClose();
    onJoin(code);
  };

  return (
    <div
      className="anim-overlay fixed inset-0 z-60 flex items-center justify-center bg-black/60 p-4"
      {...{ [EDITOR_MODAL_ATTR]: 'true' }}
      data-wheel-scroll
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="加入直播间"
        className="anim-dialog w-[min(420px,100%)] rounded-xl border border-[#2f2c49] bg-[#151322] p-5 shadow-2xl shadow-black/60"
        onClick={(e) => e.stopPropagation()}
        data-testid="join-live-dialog"
      >
        <h2 className="text-[15px] font-semibold text-zinc-100">加入协同直播间</h2>
        <form className="mt-3.5 flex flex-col gap-3" onSubmit={submit}>
          <input
            ref={inputRef}
            type="text"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setError(null);
            }}
            placeholder="https://hitsoundbox.com/l/k7m3x9 或 k7m3x9"
            className="h-9 w-full rounded-md border border-[#3c375b] bg-[#0d0d14] px-3 text-[13px] text-zinc-100 outline-none focus:border-[#ff66ab]"
            data-testid="join-live-input"
          />
          {error && <p className="text-[12px] text-red-300" role="alert">{error}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="h-9 cursor-pointer rounded-md px-4 text-[13px] text-zinc-300 hover:bg-[#28243c]"
              onClick={onClose}
            >
              取消
            </button>
            <button
              type="submit"
              className="h-9 cursor-pointer rounded-md bg-[#ff66ab] px-5 text-[13px] font-medium text-black hover:bg-[#ff7fb8]"
              data-testid="join-live-submit"
            >
              加入直播间
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
