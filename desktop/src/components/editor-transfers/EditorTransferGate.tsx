import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { FileAudio, Inbox, Loader2, RefreshCw, UserRound } from 'lucide-react';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { EDITOR_MODAL_ATTR, useModalEscape } from '@/editor/editorModal';
import type { EditorTransfer, TransferApi } from '@/editor/cloud/transferApi';
import {
  clearTransferInboxRequest, clearTransferRequest, getTransferInboxRequest, getTransferRequest,
  subscribeTransferInbox, subscribeTransferRequest, subscribeTransferUpdates,
} from '@/editor/cloud/transferInbox';
import { usePresence } from '@/lib/usePresence';
import { useSiteEvents } from '@/lib/siteEvents';
import { TransferInboxSession } from './transferInboxSession';
import { getTransferOverlayBlocked, subscribeTransferOverlay } from './transferOverlayBarrier';

export interface EditorTransferGateProps {
  /** osu! 数字 ID，不是站内数据库 ID。 */
  userId: number | null;
  api: TransferApi;
  onAccept: (transfer: EditorTransfer) => void;
}

const ghost = 'h-9 cursor-pointer rounded-md px-3 text-[13px] text-zinc-300 transition-colors hover:bg-[#28243c] focus-visible:outline-2 focus-visible:outline-[#ff66ab] disabled:cursor-not-allowed disabled:opacity-40';
const primary = 'h-9 cursor-pointer rounded-md bg-[#ff66ab] px-4 text-[13px] font-medium text-black transition-colors hover:bg-[#ff7fb8] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ff66ab] disabled:cursor-not-allowed disabled:opacity-40';
const dateText = (time: number) => new Date(time).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const sizeText = (size: number) => size >= 1024 * 1024 ? `${(size / (1024 * 1024)).toFixed(1)} MiB` : `${Math.max(1, Math.ceil(size / 1024))} KiB`;
const serverNotBlocked = () => false;
const noopSubscribe = () => () => {};
const serverNoRequest = () => null;
type DialogModel = { kind: 'inbox' } | { kind: 'incoming'; transfer: EditorTransfer };
const INBOX_MODEL: DialogModel = { kind: 'inbox' };

function TransferInfo({ transfer, compact = false }: { transfer: EditorTransfer; compact?: boolean }) {
  return (
    <div className={`flex min-w-0 items-start gap-3 ${compact ? '' : 'rounded-lg border border-[#2f2c49] bg-[#1c1a2f] p-4'}`}>
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#ff66ab]/10 text-[#ff66ab]">
        <FileAudio size={20} aria-hidden="true" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="break-words text-[13px] font-medium text-zinc-100">{transfer.name}</p>
        <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[12px] text-zinc-400">
          {transfer.sender.avatar
            ? <img src={transfer.sender.avatar} alt="" className="h-4 w-4 shrink-0 rounded-full" />
            : <UserRound size={13} aria-hidden="true" className="shrink-0" />}
          <span className="truncate" title={`${transfer.sender.username} · ${transfer.sender.osuId}`}>{transfer.sender.username}</span>
          <span className="shrink-0 text-[10px] text-zinc-600">#{transfer.sender.osuId}</span>
        </div>
        <p className="mt-2 text-[11px] leading-5 text-zinc-500">
          {sizeText(transfer.size)} · {dateText(transfer.createdAt)} 发送<br />
          请在 {dateText(transfer.expiresAt)} 前接收
        </p>
      </div>
    </div>
  );
}

function TransferSessionGate({ userId, api, onAccept }: EditorTransferGateProps & { userId: number }) {
  const session = useMemo(() => new TransferInboxSession(api), [api]);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const inboxRequest = useSyncExternalStore(subscribeTransferInbox, getTransferInboxRequest, serverNoRequest);
  const loadRequest = useSyncExternalStore(subscribeTransferRequest, getTransferRequest, serverNoRequest);
  const previousLoadRequest = useRef(loadRequest);
  const inboxOpen = inboxRequest !== null && (inboxRequest.userId === null || inboxRequest.userId === userId);
  const waitingForLoad = loadRequest?.userId === userId;
  const incoming = session.nextPopup();
  const needsOverlayCheck = inboxOpen || incoming !== null;
  const overlayBlocked = useSyncExternalStore(
    needsOverlayCheck ? subscribeTransferOverlay : noopSubscribe,
    needsOverlayCheck ? getTransferOverlayBlocked : serverNotBlocked,
    serverNotBlocked,
  );
  const model = useMemo<DialogModel | null>(() => overlayBlocked || waitingForLoad ? null
    : inboxOpen ? INBOX_MODEL : incoming ? { kind: 'incoming', transfer: incoming } : null,
  [overlayBlocked, waitingForLoad, inboxOpen, incoming]);
  const presence = usePresence(model);
  const busy = snapshot.busyId !== null;

  useEffect(() => {
    session.start();
    const refreshVisible = () => {
      if (document.visibilityState !== 'hidden') void session.refresh();
    };
    refreshVisible();
    const interval = window.setInterval(refreshVisible, 60_000);
    window.addEventListener('focus', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);
    const unsubscribeUpdates = subscribeTransferUpdates(refreshVisible);
    return () => {
      session.stop();
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
      unsubscribeUpdates();
    };
  }, [session]);

  useEffect(() => {
    if (inboxOpen) void session.refresh();
  }, [inboxOpen, inboxRequest?.requestId, session]);

  useSiteEvents(['transfers'], () => {
    if (document.visibilityState !== 'hidden') void session.refresh();
  });

  useEffect(() => {
    const previous = previousLoadRequest.current;
    previousLoadRequest.current = loadRequest;
    if (previous?.userId === userId && loadRequest === null && document.visibilityState !== 'hidden') void session.refresh();
  }, [loadRequest, session, userId]);

  useEffect(() => {
    if (snapshot.items.length === 0) return;
    const earliestExpiry = Math.min(...snapshot.items.map((item) => item.expiresAt));
    const timer = window.setTimeout(() => session.expire(), Math.max(1, earliestExpiry - Date.now() + 1));
    return () => window.clearTimeout(timer);
  }, [session, snapshot.items]);

  const close = () => {
    if (busy) return;
    if (inboxOpen) {
      session.markAllShown();
      clearTransferInboxRequest(inboxRequest?.requestId);
    } else if (incoming) session.markShown(incoming.id);
  };
  useModalEscape(model !== null, close, busy);

  const accept = (transfer: EditorTransfer) => {
    if (busy || transfer.expiresAt <= Date.now()) return;
    session.markShown(transfer.id);
    clearTransferInboxRequest(inboxRequest?.requestId);
    onAccept(transfer);
  };

  const view = presence.value;
  return (
    <Dialog open={model !== null} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent
        className="border-[#2f2c49] bg-[#151322] text-zinc-200 sm:max-w-[520px]"
        showCloseButton={!busy}
        data-transfer-dialog
        data-wheel-scroll
        data-testid="editor-transfer-dialog"
        {...{ [EDITOR_MODAL_ATTR]: model === null ? undefined : 'true' }}
        onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}
        onInteractOutside={(event) => { if (busy) event.preventDefault(); }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <Inbox size={17} className="text-[#ff66ab]" aria-hidden="true" />
            {view?.kind === 'incoming' ? '收到一张新地图' : '收到的地图'}
          </DialogTitle>
          {view?.kind !== 'incoming' && (
            <DialogDescription className="text-[12px] leading-5 text-zinc-400">
              收到的文件保留 7 天。
            </DialogDescription>
          )}
        </DialogHeader>

        {view?.kind === 'incoming' ? (
          <>
            <TransferInfo transfer={view.transfer} />
            {snapshot.error && <p role="alert" className="text-[12px] text-[#ff8866]">{snapshot.error}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button className={ghost} disabled={busy} onClick={close}>稍后</button>
              <button className={`${ghost} text-[#ff8866]`} disabled={busy} onClick={() => void session.reject(view.transfer.id)}>
                {busy ? '正在拒收…' : '拒收'}
              </button>
              <button className={primary} disabled={busy} onClick={() => accept(view.transfer)} data-testid="editor-transfer-accept">接收并打开</button>
            </div>
          </>
        ) : (
          <>
            <div className="flex items-center justify-end text-[11px] text-zinc-500">
              <button className="flex items-center gap-1.5 rounded px-2 py-1 text-zinc-400 hover:text-[#ff66ab] disabled:opacity-40" disabled={snapshot.loading || busy} onClick={() => void session.refresh()}>
                {snapshot.loading ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={12} aria-hidden="true" />}刷新
              </button>
            </div>
            {snapshot.error && <p role="alert" className="text-[12px] text-[#ff8866]">{snapshot.error}</p>}
            <div className="max-h-[min(420px,55dvh)] space-y-3 overflow-y-auto overscroll-contain pr-1 osu-scroll">
              {snapshot.items.length === 0 ? (
                <p className="py-8 text-center text-[13px] text-zinc-500">{snapshot.loading ? '正在检查收到的地图…' : '暂时没有收到的地图'}</p>
              ) : snapshot.items.map((transfer) => (
                <div key={transfer.id} className="rounded-lg border border-[#2f2c49] bg-[#1c1a2f] p-3" data-testid="editor-transfer-item">
                  <TransferInfo transfer={transfer} compact />
                  <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                    {transfer.status === 'accepted' && <span className="mr-auto text-[11px] text-zinc-500">已接收，可继续加载</span>}
                    <button className={`${ghost} text-[#ff8866]`} disabled={busy} onClick={() => void session.reject(transfer.id)}>{snapshot.busyId === transfer.id ? '正在拒收…' : '拒收'}</button>
                    <button className={primary} disabled={busy} onClick={() => accept(transfer)}>{transfer.status === 'accepted' ? '继续打开' : '接收并打开'}</button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 常驻 App：换身份同步卸载旧会话，旧网络响应不能进入新账号的收件箱。 */
export function EditorTransferGate(props: EditorTransferGateProps) {
  useEffect(() => {
    const request = getTransferRequest();
    if (request && request.userId !== props.userId) clearTransferRequest(request.id, request.requestId);
    const inbox = getTransferInboxRequest();
    if (inbox && (props.userId === null || (inbox.userId !== null && inbox.userId !== props.userId))) clearTransferInboxRequest(inbox.requestId);
  }, [props.userId]);
  return props.userId === null ? null : <TransferSessionGate key={props.userId} {...props} userId={props.userId} />;
}

export default EditorTransferGate;
