import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import Queue from '@/pages/ModQueuePage';
import Profile from '@/pages/ProfilePage';
import { ModQueueProfileCard } from '@/components/ModQueueProfileCard';
import Detail from '@/components/LibraryDetailDialog';
import Files from '@/components/LibraryFilesDialog';
import Attribution from '@/components/SoundSourceAttribution';
import Revision from '@/components/RevisionPreview';
import Feed from '@/components/events/EventFeedSection';
import Tree from '@/components/CategoryTree';
import { claimAudition } from '@/lib/audio/auditionGate';

const h = vi.hoisted(() => ({
  state: [] as unknown[], cursor: 0, effects: [] as Array<() => void | (() => void)>,
  trackedDeps: null as null | (readonly unknown[])[],
  site: () => {}, refresh: async () => {}, comments: vi.fn(), list: vi.fn(), detail: vi.fn(),
  nextComments: vi.fn(), nextReview: vi.fn(), confirm: vi.fn(), navigate: vi.fn(),
  play: vi.fn(), duck: vi.fn(), release: vi.fn(), files: vi.fn(),
  queue: vi.fn(), save: vi.fn(), mine: vi.fn(), route: vi.fn(), patch: vi.fn(), directory: vi.fn(),
  ready: vi.fn(), fetchMine: vi.fn(), intent: vi.fn(),
  user: { id: 5, osu_id: 12, username: 'me', rank: null, pp: null },
  lib: { id: 1, library_name: 'lib', avg_rating: 0, rating_count: 0, owner_username: 'me' },
}));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => {
    // The directory regression needs React's dependency check on rerender.
    const index = h.effects.length;
    const old = h.trackedDeps?.[index];
    if (h.trackedDeps && deps) h.trackedDeps[index] = deps;
    const unchanged = deps && old && deps.length === old.length && deps.every((v, i) => Object.is(v, old[i]));
    h.effects.push(unchanged ? () => {} : fn);
  },
  useCallback: (fn: unknown, deps: readonly unknown[]) =>
    h.trackedDeps && !deps.length ? (h.state[h.cursor++] ??= fn) : fn,
  useMemo: (fn: () => unknown) => fn(),
  useRef: (current: unknown) => h.state[h.cursor++] ??= { current },
  useState: (initial: unknown) => {
    const i = h.cursor++;
    if (!(i in h.state)) h.state[i] = typeof initial === 'function' ? initial() : initial;
    return [h.state[i], (v: unknown) => { h.state[i] = typeof v === 'function' ? v(h.state[i]) : v; }];
  },
}));
vi.mock('@/store', () => {
  const getState = () => ({ libraryDetail: h.lib, user: h.user, modQueueTab: 'queues', view: 'modqueue',
    meChecked: true, myLibraries: [h.lib], recommendations: [], fetchMine: h.fetchMine,
    fetchRecommendations: vi.fn(), volume: 1, refreshCommunityFiles: h.files,
    closeLibraryDetail: vi.fn(), navigateLibrary: h.navigate, setRoute: h.route });
  return { useStore: Object.assign((fn: (state: ReturnType<typeof getState>) => unknown) => fn(getState()), { getState }) };
});
vi.mock('@/lib/modQueueApi', async original => ({
  ...await original<object>(), fetchModQueueByUserApi: h.queue, fetchMyModQueueApi: h.mine,
  saveMyModQueueApi: h.save, patchModQueueSubmissionApi: h.patch, fetchModQueuesApi: h.directory,
}));
vi.mock('@/lib/beatmapLinkIntent', () => ({ queueBeatmapEditorIntent: h.intent }));
vi.mock('@/lib/beatmapPreview', () => ({
  subscribeBeatmapPreview: () => () => {}, stopBeatmapPreview: vi.fn(), beatmapPreviewId: () => null,
}));
vi.mock('@/lib/pageTransition', () => ({ usePageReady: h.ready }));
vi.mock('@/lib/useDeviceAdaptation', () => ({ useDeviceAdaptation: () => false }));
vi.mock('@/lib/useMyFavorites', () => ({ useMyFavorites: () => ({}) }));
vi.mock('@/lib/userSoundDownload', () => ({
  useUserSoundDownload: () => ({}), isNativeUserSoundDownloadAvailable: () => false,
}));
vi.mock('@/components/TopBar', () => ({ default: () => null }));
vi.mock('@/components/ui', async original => ({ ...await original<object>(), confirmDialog: h.confirm }));
vi.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: h.confirm }));
vi.mock('@/lib/usePublicSettings', () => ({ usePublicSettings: () => ({}) }));
vi.mock('@/lib/siteEvents', () => ({
  useSiteEvents: (_: unknown, cb: typeof h.site) => { h.site = cb; },
  useActivePageRefresh: ({ onRefresh }: { onRefresh: typeof h.refresh }) => { h.refresh = onRefresh; },
}));
vi.mock('@/lib/api', async original => ({
  ...await original<object>(), fetchCommentsApi: h.comments, fetchLibraryDetail: async () => ({ library: h.lib }),
  invalidateLibraryMutation: vi.fn(), fetchJson: h.detail, libraryZipUrl: () => '', revisionFileUrl: () => 'test.wav',
  searchApi: async () => ({ files: [{ libraryId: 2, path: 'test.wav' }], users: [], libraries: [] }),
}));
vi.mock('@/lib/audio/musicDucking', () => ({ musicDucking: { requestDuck: h.duck, releaseDuck: h.release } }));
vi.mock('@/lib/audio/audition', () => ({ auditionLibrarySound: h.play, stopLibraryAudition: vi.fn() }));
vi.mock('@/lib/eventPostsApi', async original => ({
  ...await original<object>(), fetchEventTimeline: async () => [], fetchEventPostsApi: h.list,
  fetchEventCommentsPage: h.nextComments, fetchEventReviewsPage: h.nextReview,
}));
vi.mock('@/components/useOfficialBeatmapSearch', () => ({ useOfficialBeatmapSearch: () => ({ beatmaps: [], nextCursor: null }) }));
vi.mock('@/components/events/EventBeatmapReviewModule', () => ({ default: () => null }));

// Inspect only the props passed across the component boundaries exercised below.
interface Props {
  children: ReactNode;
  title: string;
  type: string;
  role: string;
  disabled: boolean;
  controls: boolean;
  source: Parameters<typeof Attribution>[0]['source'];
  hit?: { path: string };
  comments: { id: string }[];
  data: { submissions: { id: string }[] };
  nextLabel: string;
  className: string;
  'aria-keyshortcuts': string;
  onClick?: (event?: object) => void;
  onKeyDown(event: object): void;
  onChange(event: object): void;
  onPlay(event: object): void;
  onLoadMore(): void;
}
function nodes(node: ReactNode): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!isValidElement<Props>(node)) return [];
  return [node, ...nodes(node.props.children)];
}
function render(fn: () => ReactNode) {
  h.cursor = 0;
  h.effects = [];
  return nodes(fn()).map(n => n.props);
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
afterEach(() => { h.trackedDeps = null; h.state = []; vi.clearAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('unlocks Refresh when a site event supersedes the initial comment request', async () => {
  const outer = Detail()!;
  const view = () => render(() => outer.type(outer.props)).find(p => p.children === '刷新')!;
  const first = deferred<unknown>();
  const latest = deferred<unknown>();
  h.comments.mockReturnValueOnce(first.promise).mockReturnValueOnce(latest.promise);
  view();
  h.effects.forEach(run => run());
  h.site();
  first.resolve({ comments: [] });
  await flush();
  expect(view().disabled).toBe(true);
  latest.reject(new Error('offline'));
  await flush();
  expect(view().disabled).toBe(false);
});

it('waits for discard approval before following either source link', async () => {
  const close = vi.fn();
  const source = { libraryId: 7, libraryName: 'src', ownerOsuId: 9, path: 'a.wav' };
  h.files.mockResolvedValue(['a.wav', 'b.wav'].map(path => ({ path, name: path, format: 'wav', size: 1, source })));
  const view = () => render(() => Files({ lib: h.lib as Parameters<typeof Files>[0]['lib'], open: true, onOpenChange: close, onChanged: vi.fn() }));
  view();
  h.effects.forEach(run => run());
  await flush();
  view().find(p => p.title === '删除文件')!.onClick!();
  const links = nodes(Attribution(view().find(p => p.source === source)!)).filter(n => n.type === 'a');
  h.navigate.mockReturnValue(true);
  h.route.mockReturnValue(true);
  for (const [i, link] of links.entries()) {
    const answer = deferred<boolean>();
    h.confirm.mockReturnValueOnce(answer.promise);
    link.props.onClick!({ stopPropagation() {}, preventDefault() {}, button: 0 });
    expect(h.route).not.toHaveBeenCalled();
    expect(h.navigate).not.toHaveBeenCalled();
    answer.resolve(i === 1);
    await flush();
  }
  expect(h.navigate).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledExactlyOnceWith(false);
});

it('claims revision audio and releases ducking when another audition takes over', () => {
  h.state = [{ key: '1:initial', data: { files: [], version: '1' } }, null, { key: '1:initial', path: 'a.wav' }];
  const audio = render(() => Revision({ libraryId: 1, libraryName: 'test', open: true, onOpenChange: vi.fn() }))
    .find(p => p.controls)!;
  const media = { pause: vi.fn() };
  const previous = vi.fn();
  claimAudition('library-audition', previous);
  audio.onPlay?.({ currentTarget: media });
  expect(previous).toHaveBeenCalledOnce();
  expect(h.duck).toHaveBeenCalledOnce();
  claimAudition('sound-card', vi.fn());
  expect(media.pause).toHaveBeenCalledOnce();
  expect(h.release).toHaveBeenCalledWith(h.duck.mock.calls[0][0]);
});

const post = { id: 'a', title: 'old', body: '', category: 'event', featureType: 'beatmap_review',
  author: { avatar: '', username: 'mapper' }, publishedAt: 1 };
it('shows category fetch errors over stale results', async () => {
  const view = () => render(() => Feed({ postId: null, onSelectPost: vi.fn() }));
  h.list.mockResolvedValueOnce({ posts: [post], total: 1, viewer: {} }).mockRejectedValueOnce(new Error('offline'));
  view();
  await h.refresh();
  view().filter(p => p.role === 'tab')[1].onClick!();
  view();
  await h.refresh();
  expect(view().some(p => p.children === 'offline')).toBe(true);
});

it('retains paged comments and submissions on refresh but drops revoked review data', async () => {
  const view = () => render(() => Feed({ postId: post.id, onSelectPost: vi.fn() }));
  const review = { viewer: { canReview: true }, submissions: [{ id: 's1' }], nextCursor: 's2' };
  const data = { post, review, comments: [{ id: 'c1' }], commentsNextCursor: 'c2' };
  h.detail.mockResolvedValue(data);
  h.nextComments.mockResolvedValue({ comments: [{ id: 'c2' }], commentsNextCursor: 'c3' });
  h.nextReview.mockResolvedValue({ ...review, submissions: [{ id: 's2' }], nextCursor: null });
  view();
  await h.refresh();
  for (const label of ['加载更多评论', '加载更多投稿']) {
    view().find(p => p.nextLabel === label)!.onLoadMore();
    await flush();
  }
  h.detail.mockResolvedValue({ ...data, comments: [{ id: 'new' }, { id: 'c1' }] });
  await h.refresh();
  expect(view().find(p => p.comments)!.comments.map((c: { id: string }) => c.id)).toEqual(['new', 'c1', 'c2']);
  expect(view().find(p => p.data?.submissions)!.data.submissions).toHaveLength(2);
  view().find(p => p.nextLabel === '加载更多评论')!.onLoadMore();
  expect(h.nextComments.mock.calls.at(-1)?.[1]).toBe('c3');
  await flush();
  h.detail.mockResolvedValue({ ...data, review: { viewer: { canReview: false }, submissions: [] } });
  await h.refresh();
  expect(view().find(p => p.data?.submissions)!.data.submissions).toEqual([]);
});

it('isolates search keystrokes and ignores repeated pending audition clicks', async () => {
  vi.useFakeTimers();
  const tree = () => render(() => Tree({ initialQuery: 'test', loadLibraries: false }));
  const input = tree().find(p => p['aria-keyshortcuts'])!;
  const stopPropagation = vi.fn();
  input.onKeyDown?.({ key: ' ', stopPropagation });
  expect.soft(stopPropagation).toHaveBeenCalledOnce();
  h.effects.forEach(run => run());
  await vi.advanceTimersByTimeAsync(251);
  h.cursor = 0;
  const row = nodes(Tree({ initialQuery: 'test', loadLibraries: false })).find(n => n.props.hit?.path);
  h.state = [];
  const button = render(() => (row!.type as (p: Props) => ReactNode)(row!.props)).find(p => p.title === '试听')!;
  h.effects.forEach(run => run());
  h.play.mockReturnValue(new Promise(() => {}));
  for (let i = 0; i < 2; i++) button.onClick!({ stopPropagation() {} });
  expect(h.play).toHaveBeenCalledOnce();
});

const owner = { osuId: 12, username: 'me', avatar: '' };
const queue = { userId: 5, owner, name: 'Queue', description: '', isOpen: true, isListed: true,
  maxPending: 10, pendingCount: 1, readCount: 0 };
const sub = { id: 's', status: 'unread', sourceType: 'link', osuUrl: 'https://osu.ppy.sh/beatmapsets/2',
  createdAt: 1, submitter: owner, canManage: true };
function showQueue(osuId: number | null = 12) {
  const outer = Queue({ osuId });
  return render(() => outer.type(outer.props));
}
async function openQueue(summary = queue, submission = sub) {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  h.directory.mockResolvedValue({ queues: [summary] });
  h.mine.mockResolvedValue(summary);
  h.queue.mockResolvedValue({ queue: summary, viewerRole: 'owner', submissions: [submission] });
  showQueue(null);
  h.effects.forEach(run => run());
  await vi.advanceTimersByTimeAsync(1);
  showQueue();
  h.effects.forEach(run => run());
  await flush();
  return showQueue();
}
const openButton = (rows: Props[]) => rows.find(p => p.onClick && Array.isArray(p.children)
  && p.children.includes('在编辑器打开（自动标已阅）'));

it('blocks editor navigation and intent after a failed read PATCH', async () => {
  h.patch.mockRejectedValueOnce(new Error('denied'));
  h.route.mockReturnValue(true);
  openButton(await openQueue())!.onClick!();
  await flush();
  expect(h.patch).toHaveBeenCalledOnce();
  expect(h.route).not.toHaveBeenCalled();
  expect(h.intent).not.toHaveBeenCalled();
});

it('updates the hall and owner counts after marking a submission read', async () => {
  h.patch.mockResolvedValueOnce({ ...sub, status: 'read' });
  openButton(await openQueue())!.onClick!();
  await flush();
  const rows = showQueue(null);
  const counts = rows.find(p => p.className === 'hsb-mq-qcard-progress-meta')!;
  expect(nodes(counts.children)[0].props.children).toContain(0);
  expect(rows.find(p => Array.isArray(p.children) && p.children.includes('我的队列（'))!.children).toContain(0);
});

it('serializes quick toggles and updates the cached hall row', async () => {
  const pending = deferred<unknown>();
  h.save.mockReturnValue(pending.promise);
  const toggle = (await openQueue()).find(p => p.children === '暂停队列')!;
  toggle.onClick!();
  toggle.onClick!();
  expect.soft(h.save).toHaveBeenCalledOnce();
  pending.resolve({ ...queue, isOpen: false });
  await flush();
  expect(showQueue(null).some(p => p.children === '已关闭')).toBe(true);
});

it('keeps the latest profile card across overlapping site events and unmount', async () => {
  const first = deferred<unknown>();
  const late = deferred<unknown>();
  h.queue.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ queue }).mockReturnValueOnce(late.promise);
  const view = () => render(() => ModQueueProfileCard({ osuId: 12 })).find(p => p.title)?.title;
  view();
  const cleanup = h.effects.map(run => run());
  h.site();
  await flush();
  first.resolve({ queue: { ...queue, name: 'old' } });
  await flush();
  expect.soft(view()).toBe('Queue');
  h.site();
  for (const fn of cleanup) fn?.();
  late.resolve({ queue: { ...queue, name: 'late' } });
  await flush();
  expect(view()).toBe('Queue');
});

it('settles profile readiness on failure and waits for the next account', async () => {
  h.fetchMine.mockRejectedValueOnce(new Error('offline'));
  render(Profile);
  h.effects.forEach(run => run());
  await flush();
  render(Profile);
  expect(h.ready).toHaveBeenLastCalledWith(true);
  h.user.id = 6;
  render(Profile);
  h.user.id = 5;
  expect(h.ready).toHaveBeenLastCalledWith(false);
});

it('locks cover uploads through failure and permits retry', async () => {
  const pending = deferred<Response>();
  const upload = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(new Response('', { status: 500 }));
  vi.stubGlobal('fetch', upload);
  render(Profile).find(p => p.title === '更换封面')!.onClick!({ stopPropagation() {} });
  const input = render(Profile).find(p => p.type === 'file')!;
  const change = () => input.onChange({ target: { files: [new File(['cover'], 'cover.jpg')] } });
  change();
  change();
  expect.soft(upload).toHaveBeenCalledOnce();
  pending.reject(new Error('offline'));
  await flush();
  change();
  expect(upload).toHaveBeenCalledTimes(2);
});

it('keeps same-category posts on a transient background refresh failure', async () => {
  const view = () => render(() => Feed({ postId: null, onSelectPost: vi.fn() }));
  h.list.mockResolvedValueOnce({ posts: [post], total: 1, viewer: {} }).mockRejectedValueOnce(new Error('offline'));
  view();
  await h.refresh();
  await h.refresh();
  expect(view().some(p => p.children === 'old')).toBe(true);
});

it('removes an unlisted queue from the mounted hall after settings save', async () => {
  const rows = await openQueue();
  h.save.mockResolvedValueOnce({ ...queue, isListed: false });
  rows.find(p => p.onClick && Array.isArray(p.children) && p.children.includes('队列设置'))!.onClick!();
  showQueue().find(p => p.onClick && Array.isArray(p.children) && p.children.includes('保存设置'))!.onClick!();
  await flush();
  expect(h.save).toHaveBeenCalledOnce();
  expect(showQueue(null).some(p => p.className === 'hsb-mq-qcard')).toBe(false);
});

it('keeps a concurrent queue close when a read PATCH finishes later', async () => {
  const patch = deferred<unknown>();
  h.patch.mockReturnValueOnce(patch.promise);
  h.save.mockResolvedValueOnce({ ...queue, isOpen: false });
  const rows = await openQueue();
  openButton(rows)!.onClick!();
  rows.find(p => p.children === '暂停队列')!.onClick!();
  await flush();
  patch.resolve({ ...sub, status: 'read' });
  await flush();
  expect(showQueue(null).some(p => p.children === '已关闭')).toBe(true);
});

it('removes deleted second-page comments and submissions on silent refresh', async () => {
  const view = () => render(() => Feed({ postId: post.id, onSelectPost: vi.fn() }));
  const items = (...ids: string[]) => ids.map(id => ({ id }));
  const review = { viewer: { canReview: true }, submissions: items('A', 'B'), nextCursor: 'reviews-2' };
  h.detail.mockResolvedValue({ post, review, comments: items('A', 'B'), commentsNextCursor: 'comments-2' });
  h.nextComments.mockResolvedValueOnce({ comments: items('C', 'D'), commentsNextCursor: null })
    .mockResolvedValue({ comments: items('D'), commentsNextCursor: null });
  h.nextReview.mockResolvedValueOnce({ ...review, submissions: items('C', 'D'), nextCursor: null })
    .mockResolvedValue({ ...review, submissions: items('D'), nextCursor: null });
  const check = (expected: string[]) => {
    const rows = view();
    expect.soft(rows.find(p => p.comments)!.comments.map(row => row.id)).toEqual(expected);
    expect.soft(rows.find(p => p.data?.submissions)!.data.submissions.map(row => row.id)).toEqual(expected);
  };
  view();
  await h.refresh();
  for (const label of ['加载更多评论', '加载更多投稿']) {
    view().find(p => p.nextLabel === label)!.onLoadMore();
    await flush();
  }
  check(['A', 'B', 'C', 'D']);
  await h.refresh();
  check(['A', 'B', 'D']);
});

it('restarts a cancelled initial directory load and ignores the stale completion', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  h.trackedDeps = [];
  const old = deferred<unknown>(), replacement = deferred<unknown>();
  h.directory.mockReturnValueOnce(old.promise).mockReturnValueOnce(replacement.promise);
  h.mine.mockResolvedValue(queue);
  h.save.mockResolvedValueOnce(queue);
  const hall = () => {
    const rows = showQueue(null);
    h.effects.forEach(run => run());
    return rows;
  };
  const refresh = () => hall().find(p => p.onClick && Array.isArray(p.children) && p.children.includes('刷新'))!;
  hall();
  await vi.advanceTimersByTimeAsync(1);
  expect(refresh().disabled).toBe(true);
  hall().find(p => p.onClick && Array.isArray(p.children) && p.children.includes('队列设置'))!.onClick!();
  hall().find(p => p.onClick && Array.isArray(p.children) && p.children.includes('保存设置'))!.onClick!();
  await flush();
  expect(h.directory.mock.calls[0][0].signal.aborted).toBe(true);
  hall();
  await vi.advanceTimersByTimeAsync(1);
  old.resolve({ queues: [] });
  await flush();
  expect.soft(h.directory).toHaveBeenCalledTimes(2);
  expect(refresh().disabled).toBe(true);
  replacement.resolve({ queues: [queue] });
  await flush();
  expect.soft(refresh().disabled).toBe(false);
  expect(hall().some(p => p.className === 'hsb-mq-qcard')).toBe(true);
  expect(h.ready).toHaveBeenLastCalledWith(true);
});

it('counts a read transition once when a refresh beats the PATCH response', async () => {
  const patch = deferred<unknown>();
  h.patch.mockReturnValueOnce(patch.promise);
  const a = { ...sub, id: 'a' };
  openButton(await openQueue({ ...queue, pendingCount: 2 }, a))!.onClick!();
  expect(h.patch).toHaveBeenCalledWith('a', { status: 'read', viaEditor: true });
  const read = { ...a, status: 'read' };
  const refreshed = { ...queue, pendingCount: 1, readCount: 1 };
  h.mine.mockResolvedValueOnce(refreshed);
  h.queue.mockResolvedValueOnce({ queue: refreshed, viewerRole: 'owner', submissions: [read] });
  await h.refresh();
  const ownerCount = () => showQueue().find(p => Array.isArray(p.children) && p.children.includes('我的队列（'))!.children;
  expect(ownerCount()).toContain(1);
  patch.resolve(read);
  await flush();
  expect(ownerCount()).toContain(1);
  const counts = showQueue(null).find(p => p.className === 'hsb-mq-qcard-progress-meta')!;
  expect(nodes(counts.children)[0].props.children).toContain(1);
  expect(nodes(counts.children)[1].props.children).toContain(1);
});

it('keeps the fresh first page and revoked access when a later comment page fails', async () => {
  const view = () => render(() => Feed({ postId: post.id, onSelectPost: vi.fn() }));
  const data = { post, comments: [{ id: 'A' }], commentsNextCursor: 'next' };
  const review = { viewer: { canReview: true }, submissions: [{ id: 'private' }] };
  h.detail.mockResolvedValueOnce({ ...data, review })
    .mockResolvedValueOnce({ ...data, review: { viewer: { canReview: false }, submissions: [] } });
  h.nextComments.mockResolvedValueOnce({ comments: [{ id: 'B' }], commentsNextCursor: null })
    .mockRejectedValueOnce(new Error('offline'));
  view();
  await h.refresh();
  view().find(p => p.nextLabel === '加载更多评论')!.onLoadMore();
  await flush();
  expect(view().find(p => p.comments)!.comments).toHaveLength(2);
  await h.refresh();
  const fresh = view();
  expect(fresh.find(p => p.data?.submissions)!.data.submissions).toEqual([]);
  expect(fresh.find(p => p.comments)!.comments).toEqual([{ id: 'A' }]);
  expect(fresh.some(p => p.nextLabel === '加载更多评论')).toBe(true);
});
