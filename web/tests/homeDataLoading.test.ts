import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '@/store';
import { fetchCommunityLibraries, fetchJson, fetchRecommendationsApi, invalidateLibraryLists, resetApiSession } from '@/lib/api';
import type { BeatmapRecommendation, CommunityLibrary, User } from '@/types';

type Kind = 'libraries' | 'recommendations';
const kinds = ['libraries', 'recommendations'] as const;
const account = (id: number) => ({ id, osu_id: id + 100, role: 'user', status: 'active' } as User);
const body = (kind: Kind, ids: number[]) => ({ [kind]: ids.map(id => ({ id })) });
const load = (kind: Kind, force = false) => kind === 'libraries'
  ? useStore.getState().fetchLibraries('', { force })
  : useStore.getState().fetchRecommendations();
const state = (kind: Kind) => {
  const current = useStore.getState();
  return kind === 'libraries'
    ? { status: current.communityLibrariesStatus, error: current.communityLibrariesError, ids: current.communityLibraries.map(row => row.id) }
    : { status: current.recommendationsStatus, error: current.recommendationsError, ids: current.recommendations.map(row => row.id) };
};
function pendingFetch() {
  const calls: {
    url: string; signal: AbortSignal | null | undefined;
    resolve: (body: unknown, status?: number) => void;
    reject: (error: Error) => void;
  }[] = [];
  const fetcher = vi.fn((url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    calls.push({ url, signal: init?.signal, reject, resolve: (value, status = 200) => resolve(Response.json(value, { status })) });
  }));
  vi.stubGlobal('fetch', fetcher);
  return { calls, fetcher };
}

beforeEach(() => {
  resetApiSession();
  useStore.setState({ user: account(7), view: 'library', viewUserId: null });
  useStore.setState({
    communityLibraries: [], communityLibrariesStatus: 'idle', communityLibrariesError: null,
    recommendations: [], recommendationsStatus: 'idle', recommendationsError: null,
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('首页元数据的加载回执', () => {
  it.each(kinds)('%s：首次读取先显示loading，真正空结果成功后才ready', async kind => {
    const pending = pendingFetch();
    expect(state(kind)).toEqual({ status: 'idle', error: null, ids: [] });
    const request = load(kind);
    expect(state(kind)).toEqual({ status: 'loading', error: null, ids: [] });
    pending.calls[0].resolve(body(kind, [])); await request;
    expect(state(kind)).toEqual({ status: 'ready', error: null, ids: [] });
  });

  it.each(kinds)('%s：刷新保留有效旧列表；失败记录错误；成功重试清错', async kind => {
    const pending = pendingFetch();
    const initial = load(kind); pending.calls[0].resolve(body(kind, [1])); await initial;
    const refresh = load(kind, true);
    expect(state(kind)).toEqual({ status: 'loading', error: null, ids: [1] });
    pending.calls[1].resolve({ error: '本机模拟元数据不可用' }, 503); await refresh;
    expect(state(kind)).toEqual({ status: 'error', error: '本机模拟元数据不可用', ids: [1] });
    const retry = load(kind, true);
    expect(state(kind)).toEqual({ status: 'loading', error: null, ids: [1] });
    pending.calls[2].resolve(body(kind, [2])); await retry;
    expect(state(kind)).toEqual({ status: 'ready', error: null, ids: [2] });
  });

  it.each(kinds)('%s：首次网络失败不冒充已加载的空结果', async kind => {
    const pending = pendingFetch();
    const request = load(kind); pending.calls[0].reject(new Error('offline')); await request;
    expect(state(kind)).toEqual({ status: 'error', error: 'offline', ids: [] });
  });

  it.each(kinds)('%s：迟到旧错误不能覆盖新请求成功状态', async kind => {
    const pending = pendingFetch();
    const old = load(kind); const current = load(kind, true);
    pending.calls[1].resolve(body(kind, [2])); await current;
    pending.calls[0].reject(new Error('old error')); await old;
    expect(state(kind)).toEqual({ status: 'ready', error: null, ids: [2] });
  });

  it.each(kinds)('%s：旧成功不能提前结束新请求的loading，旧错误也不能抢占新错误', async kind => {
    const pending = pendingFetch();
    const old = load(kind); const current = load(kind, true);
    pending.calls[0].resolve(body(kind, [1])); await old;
    expect(state(kind)).toEqual({ status: 'loading', error: null, ids: [] });
    pending.calls[1].reject(new Error('current error')); await current;
    expect(state(kind)).toEqual({ status: 'error', error: 'current error', ids: [] });
  });

  it('库列表不同查询乱序返回也只有最后请求能提交数据和状态', async () => {
    const pending = pendingFetch();
    const old = useStore.getState().fetchLibraries('old');
    const current = useStore.getState().fetchLibraries('current');
    pending.calls[1].resolve({ libraries: [{ id: 2 }] }); await current;
    pending.calls[0].resolve({ libraries: [{ id: 1 }] }); await old;
    expect(state('libraries')).toEqual({ status: 'ready', error: null, ids: [2] });
  });

  it('库写入失效使写入前请求不能提交ready或错误，刷新后恢复', async () => {
    const pending = pendingFetch();
    const old = load('libraries'); invalidateLibraryLists();
    pending.calls[0].reject(new Error('invalidated old error')); await old;
    expect(state('libraries')).toEqual({ status: 'error', error: '音效库信息已更新，请重试加载', ids: [] });
    const current = load('libraries'); pending.calls[1].resolve({ libraries: [{ id: 2 }] }); await current;
    expect(state('libraries')).toEqual({ status: 'ready', error: null, ids: [2] });
  });

  it.each(['success', 'failure'] as const)('写入失败且无后续消费者：旧GET最终%s仍结束loading并保留有效数据', async outcome => {
    const pending = pendingFetch();
    const initial = load('libraries'); pending.calls[0].resolve({ libraries: [{ id: 9 }] }); await initial;
    const old = load('libraries', true);
    const writing = fetchJson('/api/libraries', { method: 'POST', body: '{}' });
    const rejection = expect(writing).rejects.toThrow('write failed');
    pending.calls[2].resolve({ error: 'write failed' }, 503); await rejection;
    if (outcome === 'success') pending.calls[1].resolve({ libraries: [{ id: 1 }] });
    else pending.calls[1].reject(new Error('old GET failed'));
    await old;
    expect(state('libraries')).toEqual({ status: 'error', error: '音效库信息已更新，请重试加载', ids: [9] });
    expect(pending.fetcher).toHaveBeenCalledTimes(3);
  });

  it.each(['loading', 'ready', 'error'] as const)('旧失效GET结束不能干扰更新请求的%s回执', async phase => {
    const pending = pendingFetch();
    const old = load('libraries'); invalidateLibraryLists();
    const fresh = load('libraries');
    if (phase === 'ready') { pending.calls[1].resolve({ libraries: [{ id: 2 }] }); await fresh; }
    if (phase === 'error') { pending.calls[1].reject(new Error('fresh GET failed')); await fresh; }
    const before = state('libraries');
    pending.calls[0].resolve({ libraries: [{ id: 1 }] }); await old;
    expect(state('libraries')).toEqual(before);
    if (phase === 'loading') { pending.calls[1].resolve({ libraries: [{ id: 2 }] }); await fresh; }
  });

  it('旧失效GET失败不能抢占更新请求的loading', async () => {
    const pending = pendingFetch();
    const old = load('libraries'); invalidateLibraryLists();
    const fresh = load('libraries');
    pending.calls[0].reject(new Error('old invalidated GET failed')); await old;
    expect(state('libraries')).toEqual({ status: 'loading', error: null, ids: [] });
    pending.calls[1].resolve({ libraries: [{ id: 2 }] }); await fresh;
    expect(state('libraries')).toEqual({ status: 'ready', error: null, ids: [2] });
  });

  it('显式throwOnError调用仍收到失败；其加载回执同时为error', async () => {
    const pending = pendingFetch();
    const request = useStore.getState().fetchLibraries('', { throwOnError: true });
    const rejection = expect(request).rejects.toThrow('explicit failure');
    pending.calls[0].reject(new Error('explicit failure')); await rejection;
    expect(state('libraries')).toEqual({ status: 'error', error: 'explicit failure', ids: [] });
  });
});

describe('身份与推荐页面范围隔离', () => {
  it.each(kinds)('%s：换号即时清空内容和错误，旧账号失败不回填', async kind => {
    const pending = pendingFetch();
    const initial = load(kind); pending.calls[0].resolve(body(kind, [1])); await initial;
    const old = load(kind, true);
    useStore.setState({ user: account(8) });
    expect(state(kind)).toEqual({ status: 'idle', error: null, ids: [] });
    pending.calls[1].reject(new Error('old private failure')); await old;
    expect(state(kind)).toEqual({ status: 'idle', error: null, ids: [] });
  });

  it('登出和同账号权限变化均重置两类元数据状态，普通资料更新保留', () => {
    const setReady = () => useStore.setState({
      communityLibraries: [{ id: 1 } as CommunityLibrary], communityLibrariesStatus: 'ready', communityLibrariesError: null,
      recommendations: [{ id: 2 } as BeatmapRecommendation], recommendationsStatus: 'error', recommendationsError: 'previous error',
    });
    setReady();
    useStore.setState({ user: { ...account(7), username: 'renamed' } });
    expect(state('libraries')).toEqual({ status: 'ready', error: null, ids: [1] });
    expect(state('recommendations').error).toBe('previous error');
    useStore.setState({ user: { ...account(7), role: 'admin' } });
    for (const kind of kinds) expect(state(kind)).toEqual({ status: 'idle', error: null, ids: [] });
    setReady(); useStore.setState({ user: null });
    for (const kind of kinds) expect(state(kind)).toEqual({ status: 'idle', error: null, ids: [] });
  });

  it.each(kinds)('%s：独立API会话变化后旧成功和失败都不能改当前回执', async kind => {
    const pending = pendingFetch();
    const old = load(kind); resetApiSession();
    const current = load(kind, true);
    pending.calls[1].reject(new Error('new session failure')); await current;
    pending.calls[0].resolve(body(kind, [1])); await old;
    expect(state(kind)).toEqual({ status: 'error', error: 'new session failure', ids: [] });
  });

  it('推荐离开首页后即使旧列表为空也重置错误；旧范围不能重新开启加载', async () => {
    const pending = pendingFetch();
    const old = load('recommendations');
    useStore.setState({ view: 'profile' });
    expect(state('recommendations')).toEqual({ status: 'idle', error: null, ids: [] });
    const current = useStore.getState().fetchRecommendations(7);
    pending.calls[1].reject(new Error('profile failure')); await current;
    pending.calls[0].resolve({ recommendations: [{ id: 1 }] }); await old;
    expect(state('recommendations')).toEqual({ status: 'error', error: 'profile failure', ids: [] });
    await useStore.getState().fetchRecommendations();
    expect(pending.calls).toHaveLength(2);
    expect(state('recommendations').error).toBe('profile failure');
    useStore.setState({ view: 'editor' });
    expect(state('recommendations')).toEqual({ status: 'idle', error: null, ids: [] });
  });
});

describe('只为两类首页元数据GET设置15秒可中止期限', () => {
  it.each(kinds)('%s：超时中止底层GET、记录error、不自动重放，重试可恢复', async kind => {
    vi.useFakeTimers();
    const pending = pendingFetch();
    const request = load(kind);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(state(kind).status).toBe('loading');
    expect(pending.calls[0].signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1); await request;
    expect(pending.calls[0].signal?.aborted).toBe(true);
    expect(state(kind)).toEqual({ status: 'error', error: '加载超时，请重试', ids: [] });
    expect(pending.fetcher).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    const retry = load(kind);
    pending.calls[1].resolve(body(kind, [2])); await retry;
    expect(state(kind)).toEqual({ status: 'ready', error: null, ids: [2] });
    expect(pending.fetcher).toHaveBeenCalledTimes(2);
  });

  it.each(kinds)('%s：HTTP已返回但JSON正文挂起同样受期限保护', async kind => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      signal = init?.signal as AbortSignal;
      return Promise.resolve({ ok: true, json: () => new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal?.reason), { once: true });
      }) } as Response);
    }));
    const request = load(kind);
    await vi.advanceTimersByTimeAsync(15_000); await request;
    expect(signal?.aborted).toBe(true);
    expect(state(kind).status).toBe('error');
    expect(state(kind).error).toBe('加载超时，请重试');
  });

  it.each(kinds)('%s：成功后清理期限，已完成请求不会稍后收到abort', async kind => {
    vi.useFakeTimers();
    const pending = pendingFetch();
    const request = kind === 'libraries' ? fetchCommunityLibraries() : fetchRecommendationsApi();
    pending.calls[0].resolve(body(kind, [])); await request;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(pending.calls[0].signal?.aborted).toBe(false);
  });

  it('编辑器等普通GET与写请求沿用原请求参数，不加超时或自动重放', async () => {
    vi.useFakeTimers();
    const pending = pendingFetch();
    const reading = fetchJson('/api/editor/projects/42');
    const writing = fetchJson('/api/recommendations', { method: 'POST', body: '{}' });
    expect(pending.calls.map(call => call.signal)).toEqual([undefined, undefined]);
    expect(vi.getTimerCount()).toBe(0);
    pending.calls[0].resolve({ ok: true }); pending.calls[1].resolve({ ok: true });
    await Promise.all([reading, writing]);
    expect(pending.fetcher).toHaveBeenCalledTimes(2);
  });
});
