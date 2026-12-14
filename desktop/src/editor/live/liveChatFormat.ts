// 直播聊天纯逻辑：osu! 时间戳分词、乐观消息合并与历史去重（零 DOM 依赖，便于单测）。

import {
  LIVE_MAX_CHAT_HISTORY,
  isValidLiveChatMessage,
  sanitizeLiveChatText,
  sanitizeLiveUsername,
  type LiveChatMessage,
} from './protocol';

export interface LiveChatUiMessage extends LiveChatMessage {
  /** 本机刚发出、尚在等待服务端回显确认的乐观消息标记。 */
  pending?: boolean;
}

export type LiveChatToken =
  | { kind: 'text'; value: string }
  | { kind: 'timestamp'; raw: string; timeMs: number };

/**
 * 匹配 osu! 谱面时间戳：
 * - stable 剪贴板格式：`01:23:456` / `1:23:456` / `100:05:120`
 * - 编辑器/lazer 格式：`01:23.456` / `0:05.000`
 * 要求秒为 00–59、毫秒为 3 位数字，前后不与其它数字或 `:` / `.` 粘连。
 */
const OSU_TIMESTAMP_RE = /(?<![\d:.])(\d{1,3}):([0-5]\d)[:.](\d{3})(?!\d)/g;

/** 将聊天正文拆分为普通文本与可点击 osu! 时间戳序列。 */
export function parseLiveChatTokens(text: string): LiveChatToken[] {
  if (!text) return [];
  const tokens: LiveChatToken[] = [];
  let cursor = 0;
  OSU_TIMESTAMP_RE.lastIndex = 0;

  for (let match = OSU_TIMESTAMP_RE.exec(text); match !== null; match = OSU_TIMESTAMP_RE.exec(text)) {
    const start = match.index;
    const raw = match[0];
    if (start > cursor) {
      tokens.push({ kind: 'text', value: text.slice(cursor, start) });
    }
    const minutes = Number(match[1]);
    const seconds = Number(match[2]);
    const millis = Number(match[3]);
    const timeMs = minutes * 60_000 + seconds * 1000 + millis;
    tokens.push({ kind: 'timestamp', raw, timeMs });
    cursor = start + raw.length;
  }

  if (cursor < text.length) {
    tokens.push({ kind: 'text', value: text.slice(cursor) });
  }
  return tokens;
}

function normalizeMessage(msg: LiveChatMessage, pending = false): LiveChatUiMessage {
  return {
    id: msg.id,
    ...(msg.clientMsgId ? { clientMsgId: msg.clientMsgId } : {}),
    from: msg.from,
    username: sanitizeLiveUsername(msg.username, '访客'),
    color: msg.color,
    isHost: msg.isHost,
    text: sanitizeLiveChatText(msg.text),
    sentAt: msg.sentAt,
    ...(pending ? { pending: true } : {}),
  };
}

function capHistory(list: readonly LiveChatUiMessage[]): LiveChatUiMessage[] {
  if (list.length <= LIVE_MAX_CHAT_HISTORY) return [...list];
  return list.slice(list.length - LIVE_MAX_CHAT_HISTORY);
}

/** 追加一条本地乐观消息（立即可见，超出上限时丢弃最早一条）。 */
export function appendOptimisticChatMessage(
  current: readonly LiveChatUiMessage[],
  msg: LiveChatMessage,
): LiveChatUiMessage[] {
  const normalized = normalizeMessage(msg, true);
  if (!normalized.text) return [...current];
  return capHistory([...current, normalized]);
}

/**
 * 合并一条服务端广播的权威消息：
 * - 若按 `id` 或 `clientMsgId` 命中已有条目，原位替换为服务端权威字段并清除 `pending`；
 * - 否则追加到末尾并裁剪至 `LIVE_MAX_CHAT_HISTORY`。
 */
export function reconcileIncomingChatMessage(
  current: readonly LiveChatUiMessage[],
  incoming: LiveChatMessage,
): LiveChatUiMessage[] {
  const normalized = normalizeMessage(incoming, false);
  if (!normalized.text) return [...current];

  const idx = current.findIndex(
    (item) =>
      item.id === normalized.id ||
      (normalized.clientMsgId !== undefined && item.clientMsgId === normalized.clientMsgId),
  );
  if (idx >= 0) {
    const next = [...current];
    next[idx] = normalized;
    return next;
  }
  return capHistory([...current, normalized]);
}

/** 合并进房/重连 `welcome.chatHistory`：服务端权威记录在前，未确认的本地待发消息保底不丢且不重复。 */
export function mergeChatHistory(
  current: readonly LiveChatUiMessage[],
  history: readonly unknown[] | undefined,
  preserveExisting: boolean,
): LiveChatUiMessage[] {
  const validHistory: LiveChatUiMessage[] = [];
  if (Array.isArray(history)) {
    for (const raw of history) {
      if (!isValidLiveChatMessage(raw)) continue;
      const normalized = normalizeMessage(raw, false);
      if (normalized.text) validHistory.push(normalized);
    }
  }
  if (!preserveExisting || current.length === 0) {
    return capHistory(validHistory);
  }

  let merged: LiveChatUiMessage[] = [...current];
  for (const item of validHistory) {
    merged = reconcileIncomingChatMessage(merged, item);
  }
  merged.sort((a, b) => a.sentAt - b.sentAt);
  return capHistory(merged);
}

/** 服务端返回带 `clientMsgId` 的错误时，移除对应的待确认乐观消息。 */
export function removePendingChatMessage(
  current: readonly LiveChatUiMessage[],
  clientMsgId: string,
): LiveChatUiMessage[] {
  const next = current.filter((item) => !(item.pending && item.clientMsgId === clientMsgId));
  return next.length === current.length ? [...current] : next;
}
