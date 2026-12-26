// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, createElement as el, type ChangeEvent, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Profile from '@/pages/UserProfilePage';
import Queue from '@/pages/ModQueuePage';
import Editor from '@/components/events/EventPostEditorModal';
import Review from '@/components/events/EventBeatmapReviewModule';
import Comments from '@/components/events/EventCommentsSection';
import { ConfirmDialogHost } from '@shared/components/ui/confirm-dialog-host';
import { confirmDialog } from '@shared/components/ui/confirm-queue';

const h = vi.hoisted(() => ({
  session: 0, user: null as { id: number; osu_id: number } | null,
  profile: vi.fn(), refresh: async () => {}, invalidate: () => {},
  confirm: vi.fn(), queue: vi.fn(), remove: vi.fn(), withdraw: vi.fn(),
  removeReviewer: vi.fn(), deleteComment: vi.fn(), upload: vi.fn(),
}));
vi.mock('@/store', () => ({
  useStore: Object.assign((select: (store: typeof h) => unknown) => select(h), { getState: () => h }),
}));
vi.mock('@/lib/api', () => ({ apiSessionVersion: () => h.session, fetchPublicUserApi: h.profile }));
vi.mock('@/lib/siteEvents', () => ({
  useActivePageRefresh: ({ onRefresh }: { onRefresh: typeof h.refresh }) => { h.refresh = onRefresh; },
  subscribeSiteEvents: vi.fn(), matchesSiteEventScopes: () => true,
  subscribeSiteEventsReconnect: (fn: () => void) => { h.invalidate = fn; },
}));
vi.mock('@/lib/pageTransition', () => ({ usePageReady: vi.fn() }));
vi.mock('@/lib/useDeviceAdaptation', () => ({ useDeviceAdaptation: () => false }));
vi.mock('@/lib/userSoundDownload', () => ({
  useUserSoundDownload: () => ({}), isNativeUserSoundDownloadAvailable: () => false,
}));
vi.mock('@/components/TopBar', () => ({ default: () => null }));
vi.mock('@/components/ProfileBeatmaps', () => ({ ProfileBeatmaps: () => null }));
vi.mock('@/components/ModQueueProfileCard', () => ({ ModQueueProfileCard: () => null }));
vi.mock('@/components/BeatmapCard', () => ({ BeatmapCard: () => null }));
vi.mock('@/components/LibraryCard', () => ({ LibraryCard: ({ lib }: { lib: { name: string } }) => lib.name }));
vi.mock('@/components/social/widgets', () => ({
  FollowButton: ({ initialFollowing, onChange }: { initialFollowing: boolean; onChange: (v: boolean, n: number) => void }) =>
    el('button', { onClick: () => onChange(true, 2) }, initialFollowing ? 'followed' : 'follow'),
}));
vi.mock('@/lib/beatmapPreview', () => ({
  subscribeBeatmapPreview: () => () => {}, stopBeatmapPreview: vi.fn(), beatmapPreviewId: () => null,
}));
vi.mock('@/lib/modQueueApi', async original => ({
  ...await original<typeof import('@/lib/modQueueApi')>(), fetchMyModQueueApi: async () => null,
  fetchModQueueByUserApi: h.queue, deleteModQueueSubmissionApi: h.remove,
}));
vi.mock('@/lib/eventPostsApi', async original => ({
  ...await original<typeof import('@/lib/eventPostsApi')>(), deleteEventSubmissionApi: h.withdraw,
  removeEventReviewReviewerApi: h.removeReviewer, deleteEventCommentApi: h.deleteComment,
  submitEventReviewOszApi: h.upload,
}));
vi.mock('@shared/components/ui/confirm-dialog', () => ({ confirmDialog: h.confirm }));
vi.mock('@/components/events/EventFeedSection', () => ({ default: () => null }));
vi.mock('@/components/events/EventMarkdownEditor', () => ({
  default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) =>
    el('textarea', { value, onChange: (e: ChangeEvent<HTMLTextAreaElement>) => onChange(e.currentTarget.value) }),
}));

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  h.session++;
  h.user = { id: 1, osu_id: 9 };
  h.confirm.mockResolvedValue(false);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});
function button(label: string) {
  const b = [...document.querySelectorAll('button')].find(n => n.textContent.trim() === label);
  if (!b) throw new Error('Missing button ' + label);
  return b;
}
const click = (label: string) => act(async () => button(label).click());
const input = (selector: string, value: string) => act(async () => {
  const node = document.querySelector(selector)!;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value')!.set!.call(node, value);
  node.dispatchEvent(new Event('input', { bubbles: true }));
});
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
const profile = (name: string) => ({
  user: { username: 'user', osu_id: 9, rank: null, pp: null, is_following: false, follower_count: 1 },
  libraries: [{ id: 1, name }], recommendations: [],
});
const showProfile = (userId = 9) => act(async () => root.render(el<{ userId: number }>(Profile, { userId })));

it('isolates loaded and cached private libraries on logout, viewer and session changes', async () => {
  h.profile.mockResolvedValueOnce(profile('private')).mockReturnValue(new Promise(() => {}));
  await showProfile();
  expect(document.body.textContent).toContain('private');
  h.user = null;
  await showProfile();
  expect(document.body.textContent).not.toContain('private');
  h.user = { id: 1, osu_id: 9 };
  h.session++;
  await showProfile();
  expect(document.body.textContent).not.toContain('private');
  expect(h.profile).toHaveBeenCalledTimes(3);
});

it.each(['session', 'revision'])('rejects responses from an older %s even after remount', async change => {
  const target = change === 'session' ? 10 : 11;
  const late = deferred<ReturnType<typeof profile>>();
  h.profile.mockReturnValueOnce(late.promise).mockReturnValue(new Promise(() => {}));
  await showProfile(target);
  if (change === 'session') h.session++;
  else h.invalidate();
  await act(async () => late.resolve(profile('stale')));
  expect(document.body.textContent).not.toContain('stale');
  await act(async () => root.render(null));
  await showProfile(target);
  expect(document.body.textContent).not.toContain('stale');
});

it('updates the cached follow state and rejects a stale background refresh', async () => {
  h.profile.mockResolvedValueOnce(profile('visible'));
  await showProfile(12);
  await click('follow');
  await act(async () => root.render(null));
  await showProfile(12);
  expect(document.body.textContent).toContain('followed');
  const late = deferred<ReturnType<typeof profile>>();
  h.profile.mockReturnValueOnce(late.promise);
  const refresh = h.refresh();
  h.invalidate();
  await act(async () => { late.resolve(profile('stale')); await refresh; });
  expect(document.body.textContent).not.toContain('stale');
});

it('rejects a refresh started before a follow even without a site event', async () => {
  const late = deferred<ReturnType<typeof profile>>();
  h.profile.mockResolvedValueOnce(profile('visible')).mockReturnValueOnce(late.promise);
  await showProfile(13);
  const refresh = h.refresh();
  await click('follow');
  await act(async () => { late.resolve(profile('stale')); await refresh; });
  expect(document.body.textContent).toContain('followed');
  await act(async () => root.render(null));
  await showProfile(13);
  expect(document.body.textContent).toContain('followed');
  expect(h.profile).toHaveBeenCalledTimes(2);
});

it('shows an error when the first request is invalidated and the replacement fails', async () => {
  const late = deferred<ReturnType<typeof profile>>();
  h.profile.mockReturnValueOnce(late.promise).mockRejectedValueOnce(new Error('profile offline'));
  await showProfile(14);
  h.invalidate();
  await act(h.refresh);
  await act(async () => late.resolve(profile('stale')));
  expect(document.body.textContent).toContain('profile offline');
  expect(document.querySelector('[aria-label="加载个人资料"]')).toBeNull();
  h.profile.mockResolvedValueOnce(profile('recovered')).mockRejectedValueOnce(new Error('offline again'));
  await act(h.refresh);
  await act(h.refresh);
  expect(document.body.textContent).toContain('recovered');
});

const author = { osuId: 12, username: 'mapper', avatar: '' };
const sub = (id: string, ownerNote: string) => ({
  id, title: id, ownerNote, status: 'unread', sourceType: 'link', createdAt: 1, submitter: author, canWithdraw: true,
});
function queue(submissions: ReturnType<typeof sub>[], owner = true) {
  return {
    queue: { name: 'Queue', owner: author, description: '', isOpen: true, maxPending: 10, pendingCount: 1, readCount: 0 },
    viewerRole: owner ? 'owner' : 'user', submissions: submissions.map(s => ({ ...s, canManage: owner })),
  };
}
const showQueue = () => act(async () => root.render(el<{ osuId: number }>(Queue, { osuId: 12 })));

it.each(['insert', 'update'])('preserves the selected draft on realtime %s', async change => {
  h.queue.mockResolvedValueOnce(queue([sub('A', 'old')])).mockResolvedValueOnce(queue([sub('A', 'synced')]))
    .mockResolvedValueOnce(queue(change === 'insert' ? [sub('B', 'new'), sub('A', 'synced')] : [sub('A', 'other')]));
  await showQueue();
  await act(h.refresh);
  expect(document.querySelector('textarea')?.value).toBe('synced');
  await input('textarea', 'draft');
  await act(h.refresh);
  expect(document.querySelector('textarea')?.value).toBe('draft');
  if (change === 'insert') {
    await act(async () => document.querySelector<HTMLElement>('.hsb-mq-card')!.click());
    expect(document.querySelector('textarea')?.value).toBe('new');
  }
});

it.each(['filter', 'delete'])('locks the fallback selection after %s before another insertion', async cause => {
  const b = sub('match B', 'B note');
  h.queue.mockResolvedValueOnce(queue([sub('A', 'A note'), b]))
    .mockResolvedValueOnce(queue([sub('match C', 'C note'), b]));
  await showQueue();
  if (cause === 'filter') await input('[aria-label="筛选队列投稿"]', 'match');
  else {
    h.confirm.mockResolvedValueOnce(true);
    await click('移除');
  }
  expect(document.querySelector('textarea')?.value).toBe('B note');
  await input('textarea', 'draft B');
  await act(h.refresh);
  expect(document.querySelector('textarea')?.value).toBe('draft B');
});

it.each([true, false])('confirms queue deletion before sending it (owner=%s)', async owner => {
  h.queue.mockResolvedValue(queue([sub('A', '')], owner));
  await showQueue();
  const label = owner ? '移除' : '撤回我的投稿';
  await click(label);
  expect(h.remove).not.toHaveBeenCalled();
  expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({
    title: owner ? '确认移除投稿？' : '确认撤回投稿？', tone: 'danger', description: expect.stringMatching(/谱面附件.*无法撤销/),
  }));
  h.confirm.mockResolvedValueOnce(true);
  await click(label);
  expect(h.remove).toHaveBeenCalledWith('A');
});

it.each(['desktop', 'web'])('documents public access to unexpired archives in %s', client => {
  const read = (path: string) => readFileSync('../' + client + '/src/' + path, 'utf8');
  const page = read('pages/ModQueuePage.tsx');
  expect(page).toContain('该 .osz 文件不可用');
  expect(page).toContain('未过期的 .osz 文件可凭链接公开下载');
  expect(page).toContain('所有人均可下载和在编辑器打开');
  expect(read(client === 'desktop' ? 'lib/pageHelp.ts' : 'components/HelpButton.tsx')).toContain('未过期的 .osz 文件可凭链接公开下载');
});

const showReview = (ids = ['A']) => act(async () => root.render(el(Review, {
  postId: 'post', onRefresh: vi.fn(),
  data: {
    config: { isOpen: true, maxPerUser: 3 }, viewer: { isAdmin: true, myActiveCount: 1 },
    counts: {}, reviewers: [{ ...author, role: 'reviewer' }],
    submissions: ids.map(id => ({ ...sub(id, ''), status: 'pending', canWithdraw: true })),
  } as unknown as ComponentProps<typeof Review>['data'],
})));

it('raises both the shared confirmation and its overlay above other modals', async () => {
  await act(async () => root.render(el(ConfirmDialogHost)));
  let result!: Promise<boolean>;
  await act(async () => { result = confirmDialog('test'); });
  for (const selector of ['[data-testid="hsb-confirm-dialog"]', '[data-slot="dialog-overlay"]']) {
    const classes = document.querySelector(selector)!.classList;
    expect.soft(classes.contains('z-[210]')).toBe(true);
    expect.soft(classes.contains('z-50')).toBe(false);
  }
  await act(async () => { escape(); });
  expect(await result).toBe(false);
});

it('keeps reviewer management open while Esc targets the confirmation', async () => {
  await showReview();
  await click('审核员权限 (1)');
  const dialog = document.body.appendChild(document.createElement('div'));
  dialog.dataset.testid = 'hsb-confirm-dialog';
  await act(async () => { escape(); });
  expect(document.querySelector('.ne-reviewer-list')).not.toBeNull();
  dialog.remove();
  await act(async () => { escape(); });
  expect(document.querySelector('.ne-reviewer-list')).toBeNull();
});

it.each(['撤回投稿', '删除'])('keeps concurrent %s operations independently locked', async label => {
  const ids = ['A', 'B'];
  if (label === '撤回投稿') await showReview(ids);
  else {
    const comments = ids.map(id => ({ id, author, body: id, canDelete: true, createdAt: 1 })) as ComponentProps<typeof Comments>['comments'];
    await act(async () => root.render(el(Comments, { postId: 'post', comments, onChanged: vi.fn() })));
  }
  const api = label === '撤回投稿' ? h.withdraw : h.deleteComment;
  const a = deferred<void>(), b = deferred<void>();
  h.confirm.mockResolvedValue(true);
  api.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const buttons = [...document.querySelectorAll('button')].filter(n => n.textContent.trim() === label);
  await act(async () => buttons[0].click());
  await act(async () => buttons[1].click());
  expect.soft(buttons.map(btn => btn.disabled)).toEqual([true, true]);
  await act(async () => b.resolve());
  expect.soft(buttons.map(btn => btn.disabled)).toEqual([true, false]);
  await act(async () => a.resolve());
  expect(buttons.map(btn => btn.disabled)).toEqual([false, false]);
});

it.each(['撤回投稿', '移除审核员', '删除评论'])('confirms and locks %s until completion', async action => {
  const api = action === '撤回投稿' ? h.withdraw : action === '删除评论' ? h.deleteComment : h.removeReviewer;
  const label = action === '撤回投稿' ? action : action.slice(0, 2);
  if (action === '删除评论') {
    const comments = [{ id: 'c', author, body: 'text', canDelete: true, createdAt: 1 }] as ComponentProps<typeof Comments>['comments'];
    await act(async () => root.render(el(Comments, { postId: 'post', comments, onChanged: vi.fn() })));
  } else {
    await showReview();
    if (action === '移除审核员') await click('审核员权限 (1)');
  }
  await click(label);
  expect(api).not.toHaveBeenCalled();
  expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({
    title: '确认' + action + '？', confirmLabel: '确认' + action.slice(0, 2), tone: 'danger',
  }));
  h.confirm.mockResolvedValueOnce(true);
  const pending = deferred<void>();
  api.mockReturnValueOnce(pending.promise);
  await click(label);
  expect(button(label).disabled).toBe(true);
  if (action === '移除审核员') expect(button('关闭').disabled).toBe(true);
  await click(label);
  expect(api).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve());
  expect(button(label).disabled).toBe(false);
});

it('clears both the oversized input and a previously valid osz before submit', async () => {
  await showReview();
  await click('投稿谱面');
  await click('上传 .osz 压缩包');
  const file = document.querySelector<HTMLInputElement>('input[accept=".osz"]')!;
  const choose = (size: number) => act(async () => {
    Object.defineProperty(file, 'files', { configurable: true, value: [{ size, name: 'song.osz' }] });
    Object.defineProperty(file, 'value', { configurable: true, writable: true, value: 'song.osz' });
    file.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await choose(1);
  await choose(50 * 1024 * 1024 + 1);
  expect.soft(file.value).toBe('');
  await input('input[inputmode="numeric"]', '12345');
  await act(async () => document.querySelector<HTMLElement>('.ef-submit-group-check button, .ef-submit-group-check input')!.click());
  await click('确认投稿');
  expect(h.upload).not.toHaveBeenCalled();
  await choose(1);
  await click('确认投稿');
  expect(h.upload).toHaveBeenCalledTimes(1);
});

it.each(['link', 'cancel', 'close', 'backdrop', 'escape'])('forgets an osz after leaving via %s', async way => {
  await showReview();
  await click('投稿谱面');
  await click('上传 .osz 压缩包');
  const selector = 'input[accept=".osz"]';
  const file = document.querySelector<HTMLInputElement>(selector)!;
  Object.defineProperty(file, 'files', { value: [new File(['data'], 'old.osz')] });
  await act(async () => { file.dispatchEvent(new Event('change', { bubbles: true })); });
  if (way === 'link') {
    await click('osu! 谱面链接');
    await click('上传 .osz 压缩包');
  } else {
    if (way === 'cancel') await click('取消');
    if (way === 'close') await act(async () => document.querySelector<HTMLElement>('button[aria-label="关闭"]')!.click());
    if (way === 'backdrop') await act(async () => document.querySelector<HTMLElement>('.mq-modal-backdrop')!.click());
    if (way === 'escape') await act(async () => { escape(); });
    await click('投稿谱面');
  }
  expect(document.querySelector<HTMLInputElement>(selector)?.files).toHaveLength(0);
  await input('input[inputmode="numeric"]', '12345');
  await act(async () => document.querySelector<HTMLElement>('.ef-submit-group-check button, .ef-submit-group-check input')!.click());
  await click('确认投稿');
  expect(h.upload).not.toHaveBeenCalled();
});

const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
it('lets the lightbox receive Esc without closing the editor', async () => {
  const onClose = vi.fn();
  await act(async () => root.render(el(Editor, { open: true, onClose, onSaved: vi.fn() })));
  await input('.ef-md-textarea', '![cover](https://assets.ppy.sh/a.png)');
  await click('预览');
  await act(async () => document.querySelector<HTMLElement>('.ef-md-body img')!.click());
  expect(document.querySelector('.ef-lightbox')).not.toBeNull();
  await act(async () => { escape(); });
  expect(document.querySelector('.ef-lightbox')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  expect(h.confirm).not.toHaveBeenCalled();
  await click('编辑');
  await input('.ef-md-textarea', '');
  await act(async () => { escape(); });
  expect(onClose).toHaveBeenCalledOnce();
  expect(h.confirm).not.toHaveBeenCalled();
});

it('protects review configuration changes even after switching the feature back', async () => {
  const onClose = vi.fn();
  await act(async () => root.render(el(Editor, { open: true, onClose, onSaved: vi.fn() })));
  const feature = (i: number) => act(async () => document.querySelectorAll<HTMLElement>('.ef-feature-card')[i].click());
  await feature(1);
  await input('.ef-feature-config textarea', 'edited rules');
  await feature(0);
  await act(async () => document.querySelector<HTMLElement>('.ef-cat-pick.is-news')!.click());
  await click('取消');
  expect(h.confirm).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
});

it('guards all discard paths, including repeated Esc, and accepts a clean revert', async () => {
  const onClose = vi.fn();
  await act(async () => root.render(el(Editor, { open: true, onClose, onSaved: vi.fn() })));
  await input('.ef-editor-title-input', 'draft');
  const pending = deferred<boolean>();
  h.confirm.mockReturnValueOnce(pending.promise);
  await act(async () => { escape(); escape(); });
  expect(h.confirm).toHaveBeenCalledOnce();
  expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({
    title: '放弃未保存的编辑？', tone: 'danger', confirmLabel: '放弃修改',
  }));
  await act(async () => pending.resolve(false));
  await click('取消');
  await act(async () => document.querySelector<HTMLElement>('.ef-editor-backdrop')!.click());
  expect(h.confirm).toHaveBeenCalledTimes(3);
  expect(onClose).not.toHaveBeenCalled();
  h.confirm.mockResolvedValueOnce(true);
  await act(async () => document.querySelector<HTMLElement>('button[aria-label="关闭"]')!.click());
  expect(onClose).toHaveBeenCalledOnce();
  await input('.ef-editor-title-input', '');
  await click('取消');
  expect(h.confirm).toHaveBeenCalledTimes(4);
  expect(onClose).toHaveBeenCalledTimes(2);
});
