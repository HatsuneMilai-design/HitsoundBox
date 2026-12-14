import type { ReactElement, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationItem } from '@/types';
import { NotificationSession } from '@/components/social/NotificationBell';

const h = vi.hoisted(() => ({
  cursor: 0, refCursor: 0, effectCursor: 0,
  values: [] as unknown[], refs: [] as { current: unknown }[],
  effects: [] as { deps?: readonly unknown[]; cleanup?: () => void }[], jobs: [] as (() => void)[],
  store: {} as Record<string, unknown>,
  fetch: vi.fn(), mark: vi.fn(), error: vi.fn(),
}));

vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useState: (initial: unknown) => {
    const index = h.cursor++;
    if (!(index in h.values)) h.values[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    return [h.values[index], (next: unknown) => {
      h.values[index] = typeof next === 'function' ? (next as (value: unknown) => unknown)(h.values[index]) : next;
    }];
  },
  useRef: (initial: unknown) => h.refs[h.refCursor++] ??= { current: initial },
  useCallback: (fn: unknown) => fn,
  useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
    const index = h.effectCursor++, previous = h.effects[index];
    if (deps && previous?.deps && deps.length === previous.deps.length && deps.every((dep, i) => Object.is(dep, previous.deps![i]))) return;
    h.jobs.push(() => {
      previous?.cleanup?.();
      const cleanup = effect();
      h.effects[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
    });
  },
}));
vi.mock('@/store', () => ({ useStore: Object.assign(
  (select: (state: Record<string, unknown>) => unknown) => select(h.store), { getState: () => h.store },
) }));
vi.mock('@/lib/api', () => ({ fetchNotificationsApi: h.fetch, markNotificationsReadApi: h.mark }));
vi.mock('sonner', () => ({ toast: { error: h.error } }));
vi.mock('lucide-react', () => ({
  Bell: () => null, CheckCheck: () => null, ListMusic: () => null, MessageSquare: () => null,
  MessageSquareReply: () => null, NotebookText: () => null, PackagePlus: () => null, Radio: () => null, Rocket: () => null,
}));
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children?: ReactNode }) => children,
  DropdownMenuContent: ({ children }: { children?: ReactNode }) => children,
  DropdownMenuTrigger: ({ children }: { children?: ReactNode }) => children,
}));

type Element = ReactElement<Record<string, unknown>>;
const text = (node: ReactNode): string => {
  if (Array.isArray(node)) return node.map(text).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object' || !('props' in node)) return '';
  return text((node as Element).props.children as ReactNode);
};
function findButton(node: ReactNode, label: string): Element | null {
  if (Array.isArray(node)) {
    for (const child of node) { const found = findButton(child, label); if (found) return found; }
    return null;
  }
  if (!node || typeof node !== 'object' || !('props' in node)) return null;
  const element = node as Element;
  if (element.type === 'button' && text(element.props.children as ReactNode).includes(label)) return element;
  return findButton(element.props.children as ReactNode, label);
}
function renderSession(): ReactNode {
  h.cursor = h.refCursor = h.effectCursor = 0;
  const node = NotificationSession() as ReactNode;
  h.jobs.splice(0).forEach(job => job());
  return node;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

beforeEach(() => {
  vi.clearAllMocks();
  h.cursor = h.refCursor = h.effectCursor = 0;
  h.values = []; h.refs = []; h.effects = []; h.jobs = [];
  h.store = { user: { id: 1 }, navigateLibrary: vi.fn(), navigateChangelog: vi.fn(), communityLibraries: [] };
});

describe('通知刷新与全部已读竞态', () => {
  it('全部已读成功后，较早发起的刷新响应不能把未读数改回去', async () => {
    const oldRefresh = deferred<{ notifications: NotificationItem[]; unreadCount: number }>();
    const markAll = deferred<{ ok: boolean; unreadCount: number }>();
    h.fetch.mockReturnValue(oldRefresh.promise);
    h.mark.mockReturnValue(markAll.promise);

    const node = renderSession();
    expect(h.fetch).toHaveBeenCalledOnce();
    const button = findButton(node, '全部已读');
    expect(button).not.toBeNull();

    (button!.props.onClick as () => void)();
    markAll.resolve({ ok: true, unreadCount: 0 });
    await settle();
    expect(h.values[1]).toBe(0);

    oldRefresh.resolve({
      notifications: [{ id: 1, type: 'comment', payload: {}, read_at: null, created_at: '2026-01-01T00:00:00' }],
      unreadCount: 1,
    });
    await settle();
    expect(h.values[1]).toBe(0);
    expect(h.values[0]).toEqual([]);
  });

  it('点击更新日志通知后标记已读并自动跳转到对应更新项', async () => {
    const changelogNotif: NotificationItem = {
      id: 42,
      user_id: 1,
      type: 'changelog',
      payload: { changelogId: 'live-capsule-chat', title: '编辑器直播协作胶囊聊天', kind: 'feature', date: '2026-11-23' },
      read_at: null,
      created_at: '2026-11-23T12:50:00',
    };
    h.fetch.mockResolvedValue({ notifications: [changelogNotif], unreadCount: 1 });
    h.mark.mockResolvedValue({ ok: true, unreadCount: 0 });

    renderSession();
    await settle();
    const rendered = renderSession();
    const row = findButton(rendered, '更新日志：「编辑器直播协作胶囊聊天」');
    expect(row).not.toBeNull();

    await (row!.props.onClick as () => Promise<void>)();
    expect(h.mark).toHaveBeenCalledWith({ ids: [42] });
    expect(h.store.navigateChangelog).toHaveBeenCalledWith('live-capsule-chat');
  });
});
