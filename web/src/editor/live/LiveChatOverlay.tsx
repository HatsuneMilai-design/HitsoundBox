// 协同直播右下角胶囊聊天层：
// - 直播开启/加入后在 Playfield 右下角缓动出现，聊天区背景完全透明；
// - 每条消息以右对齐胶囊呈现，胶囊内上方右对齐展示带成员专属色的发言人 ID（主播附带极简徽标）；
// - 未选中输入框时收起到 4-5 条消息并顶部渐变淡出，消息区鼠标穿透不挡谱面操作；
// - 点击输入框或按快捷键展开至红框高度，启用无滚动条滚轮滚动，展开态支持点击 osu! 时间戳跳转播放头。

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { toast } from 'sonner';
import { usePresence } from '../../lib/usePresence';
import { editorInputBlocked } from '../editorModal';
import { playfieldTransform } from '../playfield/PlayfieldCanvas';
import { parseLiveChatTokens, type LiveChatUiMessage } from './liveChatFormat';
import type { LiveSession, LiveUiSnapshot } from './liveSession';
import { LIVE_MAX_CHAT_LENGTH } from './protocol';
import './LiveChatOverlay.css';

const INPUT_AND_GAP_PX = 46;
const COLLAPSED_MAX_HEIGHT_PX = 246;
const SCROLLED_UP_THRESHOLD_PX = 36;
const EXIT_ANIMATION_MS = 200;

export interface LiveChatOverlayProps {
  session: LiveSession;
  snapshot: LiveUiSnapshot;
  /** 本机显隐开关（顶栏聊天图标控制）。 */
  visible: boolean;
  /** 递增序号：按下直播聊天快捷键时触发聚焦展开。 */
  focusRequest: number;
  /** 展开态点击聊天中的 osu! 时间戳（如 01:23:456 / 01:23.456）时跳转播放头。 */
  onSeekTimestamp: (timeMs: number) => void;
}

interface ChatMessageCapsuleProps {
  message: LiveChatUiMessage;
  expanded: boolean;
  onSeekTimestamp: (timeMs: number) => void;
}

function ChatMessageCapsule({ message, expanded, onSeekTimestamp }: ChatMessageCapsuleProps) {
  const tokens = useMemo(() => parseLiveChatTokens(message.text), [message.text]);

  return (
    <article
      className={`live-chat-capsule ${message.pending ? 'is-pending' : ''}`}
      style={{ '--sender-color': message.color } as CSSProperties}
      data-testid="live-chat-message"
      data-sender-id={message.from}
    >
      <div className="live-chat-sender">
        {message.isHost && <span className="live-chat-host-badge">主播</span>}
        <span className="live-chat-sender-name" style={{ color: message.color }} title={message.username}>
          {message.username}
        </span>
      </div>
      <div className="live-chat-body">
        {tokens.map((token, idx) => {
          if (token.kind === 'text') {
            return <span key={idx}>{token.value}</span>;
          }
          if (!expanded) {
            return (
              <span key={idx} className="live-chat-ts-text">
                {token.raw}
              </span>
            );
          }
          return (
            <button
              key={idx}
              type="button"
              className="live-chat-ts-btn"
              title={`跳转到 ${token.raw}`}
              data-testid="live-chat-timestamp"
              data-time-ms={token.timeMs}
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onClick={(e) => {
                e.stopPropagation();
                onSeekTimestamp(token.timeMs);
              }}
            >
              {token.raw}
            </button>
          );
        })}
      </div>
    </article>
  );
}

export function LiveChatOverlay({
  session,
  snapshot,
  visible,
  focusRequest,
  onSeekTimestamp,
}: LiveChatOverlayProps) {
  const liveReady = snapshot.phase === 'connected' || snapshot.phase === 'reconnecting';
  const shouldShow = liveReady && visible;
  const presence = usePresence(shouldShow ? true : null, EXIT_ANIMATION_MS);

  const messages = useSyncExternalStore(session.subscribeChat, session.getChatSnapshot);

  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState('');
  const [overlayHeight, setOverlayHeight] = useState(0);
  const [insetY, setInsetY] = useState(28);
  const [listHeight, setListHeight] = useState(0);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [hasMoreAbove, setHasMoreAbove] = useState(false);
  const [readMarkerId, setReadMarkerId] = useState<string | null>(null);
  const [handledFocusReq, setHandledFocusReq] = useState(focusRequest);

  // 渲染期同步隐藏态与快捷聚焦请求，避免在 effect 中同步 setState。
  if (!shouldShow && expanded) {
    setExpanded(false);
    setScrolledUp(false);
    setReadMarkerId(null);
  }
  if (focusRequest !== handledFocusReq) {
    setHandledFocusReq(focusRequest);
    if (shouldShow && focusRequest > 0) {
      setExpanded(true);
    }
  }

  const isHost = Boolean(snapshot.self?.isHost);
  const canChat = isHost || snapshot.room?.allowViewerChat !== false;
  const isReconnecting = snapshot.phase === 'reconnecting';
  const selfColor = snapshot.self?.color ?? '#ff66ab';
  const selfClientId = snapshot.self?.clientId ?? null;

  const scrollToBottom = useCallback((smooth = true) => {
    const el = scrollRef.current;
    if (!el) return;
    if (Math.abs(el.scrollTop) > 1) {
      el.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' });
    }
    setScrolledUp(false);
    setReadMarkerId(null);
  }, []);

  const collapseChat = useCallback(() => {
    setExpanded(false);
    setScrolledUp(false);
    setReadMarkerId(null);
    inputRef.current?.blur();
    const el = scrollRef.current;
    if (el && Math.abs(el.scrollTop) > 1) {
      el.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  // 快捷键触发时将原生焦点移入输入框（纯 DOM 副作用）。
  useEffect(() => {
    if (!shouldShow || focusRequest === 0) return;
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [shouldShow, focusRequest]);

  // 监听游玩区尺寸与消息列表高度：垂直上下边对齐 512×384 Playfield 边框水平线，并提供平滑 px 展开高度。
  useLayoutEffect(() => {
    if (!presence.value) return;
    const rootEl = rootRef.current;
    const parentEl = rootEl?.parentElement ?? null;
    const listEl = listRef.current;
    const measure = () => {
      if (parentEl && parentEl.clientWidth > 0 && parentEl.clientHeight > 0) {
        const { oy } = playfieldTransform(parentEl.clientWidth, parentEl.clientHeight);
        const maxInset = Math.max(12, Math.floor((parentEl.clientHeight - 220) / 2));
        const nextInset = Math.max(12, Math.min(Math.round(oy), maxInset));
        setInsetY(nextInset);
        setOverlayHeight(Math.max(0, parentEl.clientHeight - nextInset * 2));
      } else if (rootEl) {
        setOverlayHeight(rootEl.clientHeight);
      }
      if (listEl) setListHeight(listEl.scrollHeight);
      const scrollEl = scrollRef.current;
      if (scrollEl) {
        const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
        const dist = Math.abs(scrollEl.scrollTop);
        setHasMoreAbove(maxScroll - dist > 4);
      }
    };
    const ro = new ResizeObserver(measure);
    measure();
    if (parentEl) ro.observe(parentEl);
    else if (rootEl) ro.observe(rootEl);
    if (listEl) ro.observe(listEl);
    return () => ro.disconnect();
  }, [presence.value, messages.length]);

  // 展开态下点击外部区域或按 Esc 收起聊天区（点击消息区内保持展开以便滚动/复制/点时间戳）。
  useEffect(() => {
    if (!expanded) return;
    const onOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && rootRef.current?.contains(target)) return;
      collapseChat();
    };
    const onCaptureKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (editorInputBlocked()) return;
      e.preventDefault();
      e.stopPropagation();
      collapseChat();
    };
    window.addEventListener('pointerdown', onOutsidePointerDown, true);
    window.addEventListener('keydown', onCaptureKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onOutsidePointerDown, true);
      window.removeEventListener('keydown', onCaptureKeyDown, true);
    };
  }, [expanded, collapseChat]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = Math.abs(el.scrollTop);
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    setHasMoreAbove(maxScroll - distFromBottom > 4);
    const nextScrolledUp = distFromBottom > SCROLLED_UP_THRESHOLD_PX;
    if (nextScrolledUp && !scrolledUp) {
      setScrolledUp(true);
      setReadMarkerId(messages.length > 0 ? messages[messages.length - 1].id : null);
    } else if (!nextScrolledUp && scrolledUp) {
      setScrolledUp(false);
      setReadMarkerId(null);
    }
  }, [messages, scrolledUp]);

  const unreadWhileScrolled = useMemo(() => {
    if (!expanded || !scrolledUp || !readMarkerId || messages.length === 0) return 0;
    const markerIdx = messages.findIndex((m) => m.id === readMarkerId || m.clientMsgId === readMarkerId);
    if (markerIdx < 0) return messages.reduce((n, m) => n + (m.from !== selfClientId ? 1 : 0), 0);
    let count = 0;
    for (let i = markerIdx + 1; i < messages.length; i++) {
      if (messages[i].from !== selfClientId) count++;
    }
    return count;
  }, [expanded, scrolledUp, readMarkerId, messages, selfClientId]);

  const submitDraft = useCallback(() => {
    if (!canChat) {
      toast.info('主播已暂停观众发言');
      return;
    }
    const result = session.sendChatMessage(draft);
    if (!result.ok) {
      if (result.reason) toast.info(result.reason);
      return;
    }
    setDraft('');
    scrollToBottom(true);
    inputRef.current?.focus();
  }, [canChat, draft, scrollToBottom, session]);

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) {
      collapseChat();
      return;
    }
    submitDraft();
  };

  const handleInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      collapseChat();
      return;
    }
    if (e.key === 'Enter') {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      if (!canChat || !draft.trim()) {
        collapseChat();
        return;
      }
      submitDraft();
    }
  };

  const handleRootBlur = (e: ReactFocusEvent<HTMLDivElement>) => {
    if (!expanded) return;
    const nextTarget = e.relatedTarget as Node | null;
    if (nextTarget && !rootRef.current?.contains(nextTarget)) {
      collapseChat();
    }
  };

  if (!presence.value) return null;

  const availableMsgHeight = overlayHeight > 0 ? Math.max(120, overlayHeight - INPUT_AND_GAP_PX) : 520;
  const collapsedMaxHeight = Math.min(COLLAPSED_MAX_HEIGHT_PX, availableMsgHeight);
  const activeMaxHeight = expanded ? availableMsgHeight : collapsedMaxHeight;

  const collapsedFade = !expanded && (messages.length > 4 || listHeight > collapsedMaxHeight + 2);
  const effectiveHasMoreAbove = hasMoreAbove || (!scrolledUp && listHeight > availableMsgHeight + 2);
  const expandedFade = expanded && listHeight > availableMsgHeight + 2 && effectiveHasMoreAbove;

  const readyToSend = canChat && !isReconnecting && draft.trim().length > 0;
  const placeholder = !canChat
    ? '主播已暂停观众发言'
    : isReconnecting
      ? '直播重连中…'
      : expanded
        ? '发条消息…（支持 01:23:456）'
        : '说点什么…';

  return (
    <div
      ref={rootRef}
      className="live-chat-overlay"
      style={{ '--live-chat-inset-y': `${insetY}px` } as CSSProperties}
      data-state={presence.state}
      data-expanded={expanded ? 'true' : 'false'}
      data-testid="live-chat-overlay"
      aria-label="直播聊天"
      onBlur={handleRootBlur}
    >
      {messages.length > 0 && (
        <div
          ref={scrollRef}
          className={`live-chat-scroll ${expanded ? 'is-expanded' : ''} ${
            collapsedFade ? 'is-collapsed-fade' : expandedFade ? 'is-expanded-fade' : ''
          }`}
          style={{ '--live-chat-max-h': `${activeMaxHeight}px` } as CSSProperties}
          data-testid="live-chat-scroll"
          data-wheel-scroll={expanded ? '' : undefined}
          onScroll={handleScroll}
          onTransitionEnd={(e) => {
            if (e.propertyName === 'max-height') handleScroll();
          }}
        >
          <div ref={listRef} className="live-chat-list" role="log" aria-live="polite" aria-relevant="additions">
            {messages.map((msg) => (
              <ChatMessageCapsule
                key={msg.clientMsgId ?? msg.id}
                message={msg}
                expanded={expanded}
                onSeekTimestamp={onSeekTimestamp}
              />
            ))}
          </div>
        </div>
      )}

      {expanded && unreadWhileScrolled > 0 && (
        <button
          type="button"
          className="live-chat-new-pill"
          data-testid="live-chat-new-pill"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={() => scrollToBottom(true)}
        >
          <ArrowDown size={12} />
          {unreadWhileScrolled} 条新消息
        </button>
      )}

      <form
        className={`live-chat-input-form ${expanded ? 'is-expanded' : ''} ${!canChat ? 'is-muted' : ''}`}
        data-wheel-scroll=""
        data-testid="live-chat-form"
        onSubmit={handleFormSubmit}
        onPointerDown={(e) => {
          e.stopPropagation();
          if (!expanded) setExpanded(true);
        }}
        onClick={() => {
          if (!expanded) setExpanded(true);
          inputRef.current?.focus();
        }}
      >
        <span
          className="live-chat-self-dot"
          style={{ backgroundColor: selfColor, color: selfColor }}
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="text"
          className="live-chat-input"
          value={draft}
          maxLength={LIVE_MAX_CHAT_LENGTH}
          readOnly={!canChat || isReconnecting}
          placeholder={placeholder}
          aria-label="直播聊天输入框"
          autoComplete="off"
          spellCheck={false}
          data-testid="live-chat-input"
          onFocus={() => setExpanded(true)}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleInputKeyDown}
        />
        <button
          type="submit"
          className={`live-chat-send-btn ${readyToSend ? 'is-ready' : ''}`}
          disabled={!readyToSend}
          tabIndex={-1}
          title={readyToSend ? '发送（Enter）' : placeholder}
          aria-label="发送聊天消息"
          data-testid="live-chat-send"
          onMouseDown={(e) => e.preventDefault()}
        >
          <ArrowUp size={14} strokeWidth={2.4} />
        </button>
      </form>
    </div>
  );
}
