import { describe, expect, it } from 'vitest';
import {
  LIVE_MAX_CHAT_HISTORY,
  LIVE_MAX_CHAT_LENGTH,
  isValidLiveChatMessage,
  sanitizeLiveChatText,
  type LiveChatMessage,
} from '@/editor/live/protocol';
import {
  appendOptimisticChatMessage,
  mergeChatHistory,
  parseLiveChatTokens,
  reconcileIncomingChatMessage,
  removePendingChatMessage,
} from '@/editor/live/liveChatFormat';
import { ShortcutManager, formatBindings } from '@/editor/input/shortcutManager';

function makeMsg(overrides: Partial<LiveChatMessage> = {}): LiveChatMessage {
  return {
    id: 'srv_1',
    from: 'client_host',
    username: 'HostPlayer',
    color: '#ff66ab',
    isHost: true,
    text: 'hello',
    sentAt: 1_700_000_000_000,
    ...overrides,
  };
}

describe('live chat protocol sanitization & validation', () => {
  it('normalizes whitespace, strips control characters and caps Unicode code points', () => {
    expect(sanitizeLiveChatText('  hello\r\n\tworld\u0007  ')).toBe('hello world');
    expect(sanitizeLiveChatText('   \n\t  ')).toBe('');
    expect(sanitizeLiveChatText(123)).toBe('');

    const emoji205 = '🎵'.repeat(LIVE_MAX_CHAT_LENGTH + 5);
    const cleaned = sanitizeLiveChatText(emoji205);
    expect(Array.from(cleaned)).toHaveLength(LIVE_MAX_CHAT_LENGTH);
  });

  it('validates live chat message payloads strictly', () => {
    expect(isValidLiveChatMessage(makeMsg())).toBe(true);
    expect(isValidLiveChatMessage(makeMsg({ clientMsgId: 'chat_abc' }))).toBe(true);
    expect(isValidLiveChatMessage(makeMsg({ text: '   ' }))).toBe(false);
    expect(isValidLiveChatMessage(makeMsg({ sentAt: Number.NaN }))).toBe(false);
    expect(isValidLiveChatMessage(makeMsg({ id: '' }))).toBe(false);
    expect(isValidLiveChatMessage(null)).toBe(false);
  });
});

describe('osu! timestamp parsing in live chat messages', () => {
  it('parses stable (mm:ss:mmm) and editor (mm:ss.mmm) timestamps inside text', () => {
    expect(parseLiveChatTokens('看看 01:23:456 (1,2) - 这里加个 clap')).toEqual([
      { kind: 'text', value: '看看 ' },
      { kind: 'timestamp', raw: '01:23:456', timeMs: 83_456 },
      { kind: 'text', value: ' (1,2) - 这里加个 clap' },
    ]);

    expect(parseLiveChatTokens('0:05.120 到 100:59.999 都听一下')).toEqual([
      { kind: 'timestamp', raw: '0:05.120', timeMs: 5_120 },
      { kind: 'text', value: ' 到 ' },
      { kind: 'timestamp', raw: '100:59.999', timeMs: 6_059_999 },
      { kind: 'text', value: ' 都听一下' },
    ]);
  });

  it('ignores plain clock times, invalid seconds and oversized digit runs', () => {
    expect(parseLiveChatTokens('12:30 吃饭 01:60:000 01:23:4567 1:02:03:456')).toEqual([
      { kind: 'text', value: '12:30 吃饭 01:60:000 01:23:4567 1:02:03:456' },
    ]);
    expect(parseLiveChatTokens('')).toEqual([]);
  });
});

describe('live chat message reconciliation & history cap', () => {
  it('reconciles optimistic local messages in-place when server echo arrives', () => {
    const optimistic = makeMsg({ id: 'chat_local_1', clientMsgId: 'chat_local_1', text: '测试', sentAt: 1000 });
    const afterSend = appendOptimisticChatMessage([], optimistic);
    expect(afterSend).toHaveLength(1);
    expect(afterSend[0].pending).toBe(true);

    const serverEcho = makeMsg({ id: 'srv_99', clientMsgId: 'chat_local_1', text: '测试', sentAt: 1042 });
    const afterEcho = reconcileIncomingChatMessage(afterSend, serverEcho);
    expect(afterEcho).toHaveLength(1);
    expect(afterEcho[0].id).toBe('srv_99');
    expect(afterEcho[0].pending).toBeUndefined();

    // Duplicate server frame with same id does not duplicate entry.
    const afterDup = reconcileIncomingChatMessage(afterEcho, serverEcho);
    expect(afterDup).toHaveLength(1);
  });

  it('rolls back only the failed pending optimistic message on error', () => {
    const list = appendOptimisticChatMessage(
      [makeMsg({ id: 'srv_1', clientMsgId: 'chat_confirmed', text: 'ok' })],
      makeMsg({ id: 'chat_fail', clientMsgId: 'chat_fail', text: 'rejected' }),
    );
    const afterErr = removePendingChatMessage(list, 'chat_fail');
    expect(afterErr).toHaveLength(1);
    expect(afterErr[0].id).toBe('srv_1');

    // Confirmed messages are not removed by stale error frames.
    expect(removePendingChatMessage(afterErr, 'chat_confirmed')).toHaveLength(1);
  });

  it('merges reconnect welcome history without duplicates and caps at LIVE_MAX_CHAT_HISTORY', () => {
    const localPending = appendOptimisticChatMessage(
      [makeMsg({ id: 'srv_1', text: 'one', sentAt: 100 })],
      makeMsg({ id: 'chat_2', clientMsgId: 'chat_2', text: 'two', sentAt: 200 }),
    );
    const merged = mergeChatHistory(
      localPending,
      [
        makeMsg({ id: 'srv_1', text: 'one', sentAt: 100 }),
        makeMsg({ id: 'srv_2', clientMsgId: 'chat_2', text: 'two', sentAt: 205 }),
        makeMsg({ id: 'srv_3', text: 'three', sentAt: 300 }),
        { invalid: true },
      ],
      true,
    );
    expect(merged.map((m) => m.id)).toEqual(['srv_1', 'srv_2', 'srv_3']);
    expect(merged[1].pending).toBeUndefined();

    const overflow = Array.from({ length: LIVE_MAX_CHAT_HISTORY + 15 }, (_, i) =>
      makeMsg({ id: `srv_${i}`, text: `msg ${i}`, sentAt: i }),
    );
    const capped = mergeChatHistory([], overflow, false);
    expect(capped).toHaveLength(LIVE_MAX_CHAT_HISTORY);
    expect(capped[0].id).toBe('srv_15');
    expect(capped[capped.length - 1].id).toBe(`srv_${LIVE_MAX_CHAT_HISTORY + 14}`);
  });
});

describe('live-chat shortcut binding', () => {
  it('registers Enter as default live-chat shortcut without conflicting with other actions', () => {
    const manager = new ShortcutManager();
    expect(formatBindings(manager.getBindings('live-chat'))).toBe('Enter');
    expect(
      manager.matchEvent({ key: 'Enter', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }),
    ).toBe('live-chat');
    expect(manager.findConflict({ key: 'Enter' }, 'live-chat')).toBeNull();
  });
});
