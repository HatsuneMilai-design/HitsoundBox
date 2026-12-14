import type { ReactElement, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FavoriteButton } from '@/components/social/widgets';

const h = vi.hoisted(() => ({
  cursor: 0, refCursor: 0, effectCursor: 0,
  values: [] as unknown[], refs: [] as { current: unknown }[],
  effects: [] as { deps?: readonly unknown[]; cleanup?: () => void }[], jobs: [] as (() => void)[],
  store: {} as Record<string, unknown>, session: 1,
  toggle: vi.fn(), targetPending: vi.fn(), apply: vi.fn(), fetchKeys: vi.fn(), error: vi.fn(), info: vi.fn(),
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
vi.mock('@/lib/api', () => ({ apiSessionVersion: () => h.session, favoriteTogglePending: h.targetPending, toggleFavoriteApi: h.toggle, rateLibraryApi: vi.fn(), toggleFollowApi: vi.fn() }));
vi.mock('@/lib/usePublicSettings', () => ({ usePublicSettings: () => null }));
vi.mock('sonner', () => ({ toast: { error: h.error, info: h.info } }));

type Props = Parameters<typeof FavoriteButton>[0];
const confirmed = vi.fn();
const props: Props = { targetType: 'file', targetId: '5:fx/clap.wav', initialCount: 1, initialFavorited: true, onToggleConfirmed: confirmed };
function renderButton(nextProps = props): ReactElement<Record<string, unknown>> {
  h.cursor = h.refCursor = h.effectCursor = 0;
  const button = FavoriteButton(nextProps) as ReactElement<Record<string, unknown>>;
  h.jobs.splice(0).forEach(job => job());
  return button;
}
function click(button = renderButton()) {
  const event = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
  (button.props.onClick as (event: typeof event) => void)(event);
  expect(event.stopPropagation).toHaveBeenCalled(); expect(event.preventDefault).toHaveBeenCalled();
}
function count(node: ReactNode): number | undefined {
  if (Array.isArray(node)) return node.map(count).find(value => value !== undefined);
  if (!node || typeof node !== 'object' || !('props' in node)) return undefined;
  const element = node as ReactElement<Record<string, unknown>>;
  return element.type === 'span' ? element.props.children as number : count(element.props.children as ReactNode);
}
function deferred() {
  let resolve!: (result: { favorited: boolean; count: number }) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<{ favorited: boolean; count: number }>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
async function settle() { for (let i = 0; i < 5; i++) await Promise.resolve(); }

beforeEach(() => {
  vi.clearAllMocks(); h.toggle.mockReset();
  h.targetPending.mockReset().mockReturnValue(false);
  h.cursor = h.refCursor = h.effectCursor = 0;
  h.values = []; h.refs = []; h.effects = []; h.jobs = []; h.session = 1;
  h.apply.mockImplementation((type: string, id: string, favorited: boolean) => {
    const previous = h.store.myFavoriteKeys as Set<string> | null;
    if (!previous) return;
    const next = new Set(previous), key = `${type}:${id}`;
    if (favorited) next.add(key); else next.delete(key);
    h.store.myFavoriteKeys = next;
  });
  h.store = { user: { id: 1 }, myFavoriteKeys: new Set(['file:5:fx/clap.wav']), fetchMyFavoriteKeys: h.fetchKeys, applyFavoriteToggle: h.apply };
});

describe('收藏操作确认与账号隔离', () => {
  it('另一张同谱面卡已在请求中时不再乐观反转，原请求失败可正确回滚', async () => {
    const pending = deferred(); h.toggle.mockReturnValue(pending.promise);
    click();
    // 独立卡片实例读取到了上一张卡乐观更新后的空心状态。
    h.values = []; h.refs = []; h.effects = []; h.jobs = [];
    h.targetPending.mockReturnValue(true);
    click();
    expect(h.toggle).toHaveBeenCalledOnce(); expect(h.apply).toHaveBeenCalledTimes(1);
    pending.reject(new Error('离线')); await settle();
    expect(h.store.myFavoriteKeys).toEqual(new Set(['file:5:fx/clap.wav']));
    expect(confirmed).not.toHaveBeenCalled(); expect(h.error).toHaveBeenCalledTimes(1);
  });
  it('取消收藏先改变爱心，服务器确认后才通知列表移除条目', async () => {
    const pending = deferred(); h.toggle.mockReturnValue(pending.promise);
    click();
    expect(h.store.myFavoriteKeys).toEqual(new Set());
    expect(confirmed).not.toHaveBeenCalled();
    expect(renderButton().props.disabled).toBe(true);
    pending.resolve({ favorited: false, count: 0 }); await settle();
    expect(confirmed).toHaveBeenCalledExactlyOnceWith(false);
    expect(count(renderButton())).toBe(0);
    expect(renderButton().props.disabled).toBe(false);
  });

  it('取消失败回滚爱心和计数，不移除收藏列表中的条目', async () => {
    const pending = deferred(); h.toggle.mockReturnValue(pending.promise);
    click(); pending.reject(new Error('暂时离线')); await settle();
    expect(h.store.myFavoriteKeys).toEqual(new Set(['file:5:fx/clap.wav']));
    expect(confirmed).not.toHaveBeenCalled();
    expect(h.error).toHaveBeenCalledExactlyOnceWith('暂时离线');
    expect(renderButton().props['aria-label']).toBe('取消收藏');
    expect(count(renderButton())).toBe(1);
    expect(renderButton().props.disabled).toBe(false);
  });

  it('同一次渲染的同步双击只发送一次请求', async () => {
    const pending = deferred(); h.toggle.mockReturnValue(pending.promise);
    const button = renderButton(); click(button); click(button);
    expect(h.toggle).toHaveBeenCalledTimes(1);
    expect(h.apply).toHaveBeenCalledTimes(1);
    pending.resolve({ favorited: false, count: 0 }); await settle();
  });

  it.each(['success', 'failure'] as const)('换号后旧请求 %s 不写新账号的爱心缓存或收藏列表', async (outcome) => {
    const pending = deferred(); h.toggle.mockReturnValue(pending.promise);
    click();
    h.session++; h.store.user = { id: 2 }; h.store.myFavoriteKeys = new Set(['file:5:fx/clap.wav', 'library:99']);
    h.apply.mockClear();
    if (outcome === 'success') pending.resolve({ favorited: false, count: 0 }); else pending.reject(new Error('旧账号失败'));
    await settle();
    expect(h.store.myFavoriteKeys).toEqual(new Set(['file:5:fx/clap.wav', 'library:99']));
    expect(h.apply).not.toHaveBeenCalled(); expect(confirmed).not.toHaveBeenCalled(); expect(h.error).not.toHaveBeenCalled();
  });

  it('身份已变但会话代际尚未递增时，旧请求也不能写入', async () => {
    const pending = deferred(); h.toggle.mockReturnValue(pending.promise);
    click(); h.store.user = { id: 2 }; h.store.myFavoriteKeys = new Set(['library:100']); h.apply.mockClear();
    pending.resolve({ favorited: false, count: 0 }); await settle();
    expect(h.apply).not.toHaveBeenCalled(); expect(confirmed).not.toHaveBeenCalled();
    expect(h.store.myFavoriteKeys).toEqual(new Set(['library:100']));
  });

  it('爱心缓存未读取时仍识别已收藏条目，并允许取消', async () => {
    h.store.myFavoriteKeys = null;
    h.toggle.mockResolvedValue({ favorited: false, count: 0 });
    const button = renderButton();
    expect(button.props['aria-label']).toBe('取消收藏');
    expect(h.fetchKeys).toHaveBeenCalledTimes(1);
    click(button); await settle();
    expect(h.toggle).toHaveBeenCalledExactlyOnceWith('file', '5:fx/clap.wav', undefined);
    expect(confirmed).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('新增谱面收藏透传所选推荐 ID，服务器确认后通知刷新收藏谱面', async () => {
    h.store.myFavoriteKeys = new Set(); h.toggle.mockResolvedValue({ favorited: true, count: 7 });
    const beatmap: Props = { targetType: 'beatmap', targetId: '39804', recommendationId: 123, onToggleConfirmed: confirmed };
    click(renderButton(beatmap)); await settle();
    expect(h.toggle).toHaveBeenCalledExactlyOnceWith('beatmap', '39804', 123);
    expect(h.store.myFavoriteKeys).toEqual(new Set(['beatmap:39804']));
    expect(confirmed).toHaveBeenCalledExactlyOnceWith(true);
    expect(count(renderButton(beatmap))).toBe(7);
  });

  it('匿名点击提示登录，不产生请求或列表回调', () => {
    h.store.user = null; h.store.myFavoriteKeys = null; click();
    expect(h.info).toHaveBeenCalledExactlyOnceWith('登录后即可收藏');
    expect(h.toggle).not.toHaveBeenCalled(); expect(h.apply).not.toHaveBeenCalled(); expect(confirmed).not.toHaveBeenCalled();
  });
});
