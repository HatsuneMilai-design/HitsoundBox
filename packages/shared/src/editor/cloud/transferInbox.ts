/** 收件入口意图。仅内存保存，按 osu! 身份隔离，不储存收到的地图内容。 */
export interface TransferOpenRequest {
  id: string;
  userId: number;
  requestId: number;
}

export interface TransferInboxRequest {
  userId: number | null;
  requestId: number;
}

let nextRequestId = 0;
let transferRequest: TransferOpenRequest | null = null;
let inboxRequest: TransferInboxRequest | null = null;
const transferListeners = new Set<() => void>();
const inboxListeners = new Set<() => void>();
const updateListeners = new Set<() => void>();

/** 后台确认送达后刷新当前收件会话，不打开弹窗或更改加载意图。 */
export function notifyTransferUpdates(): void { updateListeners.forEach((notify) => notify()); }
export function subscribeTransferUpdates(notify: () => void): () => void {
  updateListeners.add(notify);
  return () => { updateListeners.delete(notify); };
}

export function requestOpenTransfer(id: string, userId: number): void {
  if (!id || !Number.isSafeInteger(userId) || userId <= 0) return;
  transferRequest = { id, userId, requestId: ++nextRequestId };
  transferListeners.forEach((notify) => notify());
}

export const getTransferRequest = (): TransferOpenRequest | null => transferRequest;
export const subscribeTransferRequest = (notify: () => void): (() => void) => {
  transferListeners.add(notify);
  return () => { transferListeners.delete(notify); };
};

/** requestId 可保护同一个收件再次打开的意图，不被旧请求的完成回调清除。 */
export function clearTransferRequest(id?: string, requestId?: number): void {
  if (!transferRequest || (id !== undefined && transferRequest.id !== id)
    || (requestId !== undefined && transferRequest.requestId !== requestId)) return;
  transferRequest = null;
  transferListeners.forEach((notify) => notify());
}

export function openTransferInbox(userId?: number): void {
  if (userId !== undefined && (!Number.isSafeInteger(userId) || userId <= 0)) return;
  inboxRequest = { userId: userId ?? null, requestId: ++nextRequestId };
  inboxListeners.forEach((notify) => notify());
}

export const openInbox = openTransferInbox;
export const getTransferInboxRequest = (): TransferInboxRequest | null => inboxRequest;
export const subscribeTransferInbox = (notify: () => void): (() => void) => {
  inboxListeners.add(notify);
  return () => { inboxListeners.delete(notify); };
};

export function clearTransferInboxRequest(requestId?: number): void {
  if (!inboxRequest || (requestId !== undefined && inboxRequest.requestId !== requestId)) return;
  inboxRequest = null;
  inboxListeners.forEach((notify) => notify());
}
