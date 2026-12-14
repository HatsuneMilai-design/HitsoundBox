import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearTransferInboxRequest, clearTransferRequest, getTransferInboxRequest, getTransferRequest,
  openInbox, openTransferInbox, requestOpenTransfer, subscribeTransferInbox, subscribeTransferRequest,
} from '@/editor/cloud/transferInbox';
import type { EditorTransfer } from '@/editor/cloud/transferApi';
import { availableTransfers, nextUnseenTransfer, TransferInboxSession } from '@/components/editor-transfers/transferInboxSession';
import { transferOverlayBlocked } from '@/components/editor-transfers/transferOverlayBarrier';

const transfer = (id: string, patch: Partial<EditorTransfer> = {}): EditorTransfer => ({
  id, name: `地图 ${id}`, size: 1024, createdAt: 100, expiresAt: 10_000, status: 'pending',
  sender: { osuId: 123, username: 'sender', avatar: null }, ...patch,
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

afterEach(() => {
  clearTransferRequest();
  clearTransferInboxRequest();
});

describe('收件打开意图', () => {
  it('保留 osu! 身份和意图序号，同一张地图再次选择也会通知', () => {
    const notify = vi.fn();
    const unsubscribe = subscribeTransferRequest(notify);
    requestOpenTransfer('first', 100001);
    const first = getTransferRequest();
    requestOpenTransfer('first', 100001);
    expect(getTransferRequest()).toMatchObject({ id: 'first', userId: 100001 });
    expect(getTransferRequest()!.requestId).toBeGreaterThan(first!.requestId);
    expect(notify).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('旧下载结束不能清掉随后重新选择的同一张地图', () => {
    requestOpenTransfer('first', 100001);
    const old = getTransferRequest()!;
    requestOpenTransfer('first', 100001);
    clearTransferRequest(old.id, old.requestId);
    expect(getTransferRequest()).not.toBeNull();
    clearTransferRequest('another');
    expect(getTransferRequest()).not.toBeNull();
    clearTransferRequest('first', getTransferRequest()!.requestId);
    expect(getTransferRequest()).toBeNull();
  });

  it('拒绝空ID和无效身份', () => {
    requestOpenTransfer('', 10);
    requestOpenTransfer('file', 0);
    requestOpenTransfer('file', 1.5);
    expect(getTransferRequest()).toBeNull();
  });

  it('收件箱支持限定账号或当前账号，旧关闭回调不吞新打开', () => {
    const notify = vi.fn();
    const unsubscribe = subscribeTransferInbox(notify);
    openTransferInbox(100001);
    const old = getTransferInboxRequest()!;
    openInbox();
    clearTransferInboxRequest(old.requestId);
    expect(getTransferInboxRequest()?.userId).toBeNull();
    expect(notify).toHaveBeenCalledTimes(2);
    unsubscribe();
    clearTransferInboxRequest();
    expect(notify).toHaveBeenCalledTimes(2);
  });
});

describe('收件可用性和提示顺序', () => {
  it('过期边界不可接收，已接收但未加载完成仍可在收件箱重试', () => {
    const expired = transfer('expired', { expiresAt: 1000 });
    const accepted = transfer('accepted', { status: 'accepted' });
    const pending = transfer('pending');
    expect(availableTransfers([expired, accepted, pending], 1000)).toEqual([accepted, pending]);
    expect(nextUnseenTransfer([expired, accepted, pending], new Set(), 1000)).toBe(pending);
  });

  it('新消息逐个显示；稍后不阻碍更晚收到的消息', () => {
    const older = transfer('old', { createdAt: 1 });
    const newer = transfer('new', { createdAt: 2 });
    expect(nextUnseenTransfer([newer, older], new Set(), 1000)).toBe(older);
    expect(nextUnseenTransfer([newer, older], new Set(['old']), 1000)).toBe(newer);
  });
});

describe('收件会话轮询与操作', () => {
  it('StrictMode stop/start 不并行请求；旧响应不会进入新会话周期', async () => {
    const old = deferred<EditorTransfer[]>();
    const list = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce([transfer('new')]);
    const session = new TransferInboxSession({ list, reject: vi.fn() }, () => 1000);
    session.start();
    const first = session.refresh();
    const firstSignal = list.mock.calls[0][0] as AbortSignal;
    session.stop();
    session.start();
    void session.refresh();
    expect(firstSignal.aborted).toBe(true);
    expect(list).toHaveBeenCalledTimes(1);
    old.resolve([transfer('old')]);
    await first;
    await vi.waitFor(() => expect(session.getSnapshot().loading).toBe(false));
    expect(list).toHaveBeenCalledTimes(2);
    expect(session.getSnapshot().items.map((item) => item.id)).toEqual(['new']);
    session.stop();
  });

  it('卸载后忽略请求响应，登录的不同账号使用独立提示记录', async () => {
    const pending = deferred<EditorTransfer[]>();
    const session = new TransferInboxSession({ list: () => pending.promise, reject: vi.fn() }, () => 1000);
    session.start();
    const refresh = session.refresh();
    session.stop();
    pending.resolve([transfer('private')]);
    await refresh;
    expect(session.getSnapshot().items).toEqual([]);
    const fresh = new TransferInboxSession({ list: async () => [transfer('new')], reject: vi.fn() }, () => 1000);
    fresh.start();
    await fresh.refresh();
    expect(fresh.nextPopup()?.id).toBe('new');
    fresh.stop();
  });

  it('稍后和接收选择只隐藏自动提示，收件箱内容仍可手工打开', async () => {
    const item = transfer('later');
    const api = { list: vi.fn(async () => [item]), reject: vi.fn() };
    const session = new TransferInboxSession(api, () => 1000);
    session.start();
    await session.refresh();
    session.markShown(item.id);
    await session.refresh();
    expect(session.nextPopup()).toBeNull();
    expect(session.getSnapshot().items).toEqual([item]);
    expect(api.reject).not.toHaveBeenCalled();
    session.stop();
  });

  it('背景请求失败保留内容，重试成功清错误', async () => {
    const item = transfer('keep');
    const list = vi.fn().mockResolvedValueOnce([item]).mockRejectedValueOnce(new Error('网络不可用')).mockResolvedValueOnce([item]);
    const session = new TransferInboxSession({ list, reject: vi.fn() }, () => 1000);
    session.start();
    await session.refresh();
    await session.refresh();
    expect(session.getSnapshot()).toMatchObject({ items: [item], error: '网络不可用', loading: false });
    await session.refresh();
    expect(session.getSnapshot().error).toBeNull();
    session.stop();
  });

  it('拒收失败保留消息和提示，成功才移除', async () => {
    const item = transfer('reject');
    const reject = vi.fn().mockRejectedValueOnce(new Error('请求失败')).mockResolvedValueOnce(undefined);
    const session = new TransferInboxSession({ list: async () => [item], reject }, () => 1000);
    session.start();
    await session.refresh();
    expect(await session.reject(item.id)).toBe(false);
    expect(session.getSnapshot()).toMatchObject({ items: [item], busyId: null, error: '请求失败' });
    expect(session.nextPopup()).toBe(item);
    expect(await session.reject(item.id)).toBe(true);
    expect(session.getSnapshot().items).toEqual([]);
    session.stop();
  });

  it('拒收期间禁止重复提交；较早轮询返回不能复活已拒收消息', async () => {
    const item = transfer('reject');
    const request = deferred<EditorTransfer[]>();
    const rejecting = deferred<void>();
    const list = vi.fn().mockResolvedValueOnce([item]).mockReturnValueOnce(request.promise);
    const reject = vi.fn(() => rejecting.promise);
    const session = new TransferInboxSession({ list, reject }, () => 1000);
    session.start();
    await session.refresh();
    const refresh = session.refresh();
    const firstReject = session.reject(item.id);
    expect(await session.reject(item.id)).toBe(false);
    expect(reject).toHaveBeenCalledTimes(1);
    rejecting.resolve();
    await firstReject;
    request.resolve([item]);
    await refresh;
    expect(session.getSnapshot().items).toEqual([]);
    session.stop();
  });

  it('拒收响应在卸载后不更新会话', async () => {
    const item = transfer('private');
    const pending = deferred<void>();
    const session = new TransferInboxSession({ list: async () => [item], reject: () => pending.promise }, () => 1000);
    session.start();
    await session.refresh();
    const rejecting = session.reject(item.id);
    session.stop();
    pending.resolve();
    expect(await rejecting).toBe(false);
    expect(session.getSnapshot().items).toEqual([item]);
  });

  it('关闭手工收件箱标记本次所见，稍后的新消息仍自动提示', async () => {
    const list = vi.fn().mockResolvedValueOnce([transfer('one'), transfer('two')]).mockResolvedValueOnce([transfer('one'), transfer('two'), transfer('three')]);
    const session = new TransferInboxSession({ list, reject: vi.fn() }, () => 1000);
    session.start();
    await session.refresh();
    session.markAllShown();
    expect(session.nextPopup()).toBeNull();
    await session.refresh();
    expect(session.nextPopup()?.id).toBe('three');
    session.stop();
  });

  it('过期时主动移除当前弹窗，已经过期的消息不自动提示', async () => {
    let now = 1000;
    const session = new TransferInboxSession({ list: async () => [transfer('expires', { expiresAt: 1100 })], reject: vi.fn() }, () => now);
    session.start();
    await session.refresh();
    expect(session.nextPopup()?.id).toBe('expires');
    now = 1100;
    session.expire();
    expect(session.getSnapshot().items).toEqual([]);
    expect(session.nextPopup()).toBeNull();
    session.stop();
  });
});

describe('全站接收浮层避让', () => {
  const root = (...owns: boolean[]) => ({
    querySelectorAll: () => owns.map((own) => ({ closest: () => own ? {} : null })) as unknown as NodeListOf<Element>,
  });
  it('帮助、引导或其他modal会阻止新弹窗，自己的弹窗被排除', () => {
    expect(transferOverlayBlocked(root())).toBe(false);
    expect(transferOverlayBlocked(root(true))).toBe(false);
    expect(transferOverlayBlocked(root(true, false))).toBe(true);
  });
});
