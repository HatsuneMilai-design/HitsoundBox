import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '@/store';
import { resetApiSession } from '@/lib/api';
import type { BeatmapRecommendation, User } from '@/types';

const row = (id: number) => ({ id, user_id: id } as BeatmapRecommendation);
const account = (id: number) => ({ id, osu_id: id + 100, role: 'user', status: 'active' } as User);
function pendingFetch() {
  const pending: { url: string; finish: (rows: BeatmapRecommendation[], status?: number) => void }[] = [];
  vi.stubGlobal('fetch', vi.fn((url: string) => new Promise<Response>((resolve) => {
    pending.push({ url, finish: (rows, status = 200) => resolve(new Response(JSON.stringify({ recommendations: rows }), { status, headers: { 'Content-Type': 'application/json' } })) });
  })));
  return pending;
}
function pendingMutation() {
  let finish!: (body: unknown) => void;
  const fetcher = vi.fn(() => new Promise<Response>((resolve) => {
    finish = (body) => resolve(new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } }));
  }));
  vi.stubGlobal('fetch', fetcher);
  return { fetcher, finish: (body: unknown) => finish(body) };
}

beforeEach(() => { useStore.setState({ view: 'library', user: account(7), recommendations: [] }); });
afterEach(() => vi.unstubAllGlobals());

describe('首页和个人推荐的真实store异步响应隔离', () => {
  it.each(['home-first', 'profile-first'])('%s：旧页响应不能覆盖当前页已返回的列表', async (order) => {
    const pending = pendingFetch();
    const profileFirst = order === 'profile-first';
    useStore.setState({ view: profileFirst ? 'profile' : 'library' });
    const old = useStore.getState().fetchRecommendations(profileFirst ? 7 : undefined);
    useStore.setState({ view: profileFirst ? 'library' : 'profile' });
    const current = useStore.getState().fetchRecommendations(profileFirst ? undefined : 7);
    expect(pending.map((p) => p.url)).toEqual(profileFirst ? ['/api/recommendations?user_id=7', '/api/recommendations'] : ['/api/recommendations', '/api/recommendations?user_id=7']);
    pending[1].finish([row(2)]); await current;
    pending[0].finish([row(1)]); await old;
    expect(useStore.getState().recommendations.map((r) => r.id)).toEqual([2]);
  });
  it('同一范围的较旧快照不能覆盖更新请求', async () => {
    const pending = pendingFetch();
    const old = useStore.getState().fetchRecommendations();
    const current = useStore.getState().fetchRecommendations();
    pending[1].finish([row(2)]); await current;
    pending[0].finish([row(1)]); await old;
    expect(useStore.getState().recommendations.map((r) => r.id)).toEqual([2]);
  });
  it('换号清掉旧范围内容，旧会话响应即使没有新请求也被忽略', async () => {
    const pending = pendingFetch();
    useStore.setState({ recommendations: [row(7)] });
    const old = useStore.getState().fetchRecommendations();
    useStore.setState({ user: account(8) });
    expect(useStore.getState().recommendations).toEqual([]);
    pending[0].finish([row(1)]); await old;
    expect(useStore.getState().recommendations).toEqual([]);
  });
  it('请求结束前离开推荐页面，即使尚未发下个查询也不接受旧结果', async () => {
    const pending = pendingFetch();
    const old = useStore.getState().fetchRecommendations();
    useStore.setState({ view: 'editor' });
    pending[0].finish([row(1)]); await old;
    expect(useStore.getState().recommendations).toEqual([]);
  });
  it('独立API会话失效后即使页面与账号未变，也不接受旧会话响应', async () => {
    const pending = pendingFetch();
    const old = useStore.getState().fetchRecommendations();
    resetApiSession(); pending[0].finish([row(1)]); await old;
    expect(useStore.getState().recommendations).toEqual([]);
  });
  it('切换首页/个人范围时不继续展示另一范围；失败也不冒充当前结果', async () => {
    const pending = pendingFetch();
    const home = useStore.getState().fetchRecommendations(); pending[0].finish([row(1)]); await home;
    useStore.setState({ view: 'profile' });
    const profile = useStore.getState().fetchRecommendations(7);
    expect(useStore.getState().recommendations).toEqual([]);
    pending[1].finish([row(7)], 500); await profile;
    expect(useStore.getState().recommendations).toEqual([]);
  });
  it('旧个人页提交完成后的后台重拉不能抢占已经打开的首页范围', async () => {
    const pending = pendingFetch();
    const home = useStore.getState().fetchRecommendations(); pending[0].finish([row(1)]); await home;
    await useStore.getState().fetchRecommendations(7);
    expect(pending).toHaveLength(1);
    expect(useStore.getState().recommendations.map((r) => r.id)).toEqual([1]);
  });
  it('自己公开主页渲染个人页时仍能查询本人推荐', async () => {
    const pending = pendingFetch(); useStore.setState({ view: 'user', viewUserId: 107 });
    const request = useStore.getState().fetchRecommendations(7);
    pending[0].finish([row(7)]); await request;
    expect(useStore.getState().recommendations.map((r) => r.id)).toEqual([7]);
  });
});

describe('推荐新增/删除响应只更新发起时的会话和页面范围', () => {
  const begin = (kind: string) => kind === 'add'
    ? useStore.getState().addRecommendation('https://osu.ppy.sh/beatmapsets/39804')
    : useStore.getState().deleteRecommendation(7);
  const complete = (kind: string, pending: ReturnType<typeof pendingMutation>) => pending.finish(kind === 'add' ? { recommendation: row(7) } : { ok: true });
  it.each(['add', 'delete'])('%s：同一会话与范围正常更新，并保留API完成结果', async (kind) => {
    const pending = pendingMutation(); useStore.setState({ recommendations: [row(9)] });
    const operation = begin(kind); complete(kind, pending);
    const result = await operation;
    expect(result).toEqual(kind === 'add' ? row(7) : undefined);
    expect(useStore.getState().recommendations.map((r) => r.id)).toEqual(kind === 'add' ? [7, 9] : [9]);
    expect(pending.fetcher).toHaveBeenCalledWith(kind === 'add' ? '/api/recommendations' : '/api/recommendations/7', expect.objectContaining({ method: kind === 'add' ? 'POST' : 'DELETE' }));
  });
  it.each(['add', 'delete'])('%s：换号之后旧账号响应不写新会话，但API正常完成', async (kind) => {
    const pending = pendingMutation(); const operation = begin(kind);
    useStore.setState({ user: account(8), recommendations: [row(7), row(8)] });
    // 身份订阅会清掉旧列表；这里模拟新会话已经返回的新首页快照。
    useStore.setState({ recommendations: [row(7), row(8)] });
    complete(kind, pending); const result = await operation;
    expect(result).toEqual(kind === 'add' ? row(7) : undefined);
    expect(useStore.getState().recommendations.map((r) => r.id)).toEqual([7, 8]);
  });
  it.each(['add', 'delete'])('%s：个人页离开后旧响应不更新当前首页范围', async (kind) => {
    const pending = pendingMutation(); useStore.setState({ view: 'profile', recommendations: [row(7)] });
    const operation = begin(kind);
    useStore.setState({ view: 'library' }); useStore.setState({ recommendations: [row(7), row(9)] });
    complete(kind, pending); await operation;
    expect(useStore.getState().recommendations.map((r) => r.id)).toEqual([7, 9]);
  });
  it.each(['add', 'delete'])('%s：独立会话版本失效后不更新相同页面范围', async (kind) => {
    const pending = pendingMutation(); const operation = begin(kind);
    resetApiSession(); useStore.setState({ recommendations: [row(7), row(9)] });
    complete(kind, pending); await operation;
    expect(useStore.getState().recommendations.map((r) => r.id)).toEqual([7, 9]);
  });
});
