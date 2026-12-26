import { act, type ComponentProps, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UploadLibraryButton } from '@/components/UploadLibraryButton';
import Review from '@/components/events/EventBeatmapReviewModule';
import Editor from '@/components/events/EventPostEditorModal';

// Both clients use the web workspace's jsdom. Install it before React DOM detects input support.
const dom = await vi.hoisted(async () => {
  const { createRequire } = await import('node:module');
  const { JSDOM } = createRequire(new URL('../../web/package.json', import.meta.url))('jsdom');
  const { window } = new JSDOM('', { pretendToBeVisual: true, url: 'https://local.test' });
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    vi.stubGlobal(key, window[key]);
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  return window;
});
const api = vi.hoisted(() => ({
  success: vi.fn(), error: vi.fn(), create: vi.fn(), link: vi.fn(), osz: vi.fn(), save: vi.fn(), edit: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: api }));
vi.mock('@/store', () => ({
  useStore: (select: (state: object) => unknown) => select({ user: { id: 1 }, fetchLibraries: vi.fn(), fetchMine: vi.fn() }),
}));
vi.mock('@/lib/useDeviceAdaptation', () => ({ useDeviceAdaptation: () => false }));
vi.mock('@/lib/api', () => ({ fetchJson: api.create }));
vi.mock('@/lib/uploadArchive', () => ({}));
vi.mock('@/lib/useScanLease', () => ({
  useScanLease: () => ({
    scan: { tree: { files: 1, children: [] }, formats: {}, skipped: [], totalSize: 10, totalFiles: 1 },
    consume: (create: (upload: object) => unknown) => create({ uploadId: 'upload' }),
  }),
}));
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? children : null,
  DialogContent: 'div', DialogTitle: 'h2', DialogDescription: 'p', DialogHeader: 'header', DialogFooter: 'footer',
}));
vi.mock('@/components/ui/select', () => ({
  Select: () => null, SelectContent: 'div', SelectItem: 'div', SelectTrigger: 'button', SelectValue: 'span',
}));
vi.mock('@/lib/beatmapPreview', () => ({ subscribeBeatmapPreview: () => vi.fn(), stopBeatmapPreview: vi.fn() }));
vi.mock('@/components/events/EventMarkdownEditor', () => ({ default: () => null }));
vi.mock('@shared/lib/eventPostsApi', async original => ({
  ...await original<typeof import('@shared/lib/eventPostsApi')>(), updateEventPostApi: api.edit,
}));
vi.mock('@/lib/eventPostsApi', () => ({
  submitEventReviewLinkApi: api.link, submitEventReviewOszApi: api.osz, saveEventReviewConfigApi: api.save,
  EVENT_POST_OSZ_MAX_BYTES: 50 * 1024 * 1024,
}));

let root: Root;
beforeEach(() => { root = createRoot(document.body.appendChild(document.createElement('div'))); });
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
});
afterAll(() => { dom.close(); vi.unstubAllGlobals(); });

const click = (label: string) => act(async () => {
  const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === label);
  if (!button) throw new Error('Missing button ' + label);
  button.click();
});
const input = (selector: string, value: string) => act(async () => {
  const field = document.querySelector(selector)!;
  Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});

it.each([
  ['original', '音效库已提交，等待审核'],
  ['reupload', '转载库已提交，等待审核'],
])('uses the pending %s library title and visibility notice', async (source_type, title) => {
  api.create.mockResolvedValue({ library: { verification_status: 'pending', source_type, library_name: 'Hits' } });
  await act(async () => root.render(<UploadLibraryButton />));
  await input('#lib-name', 'Hits');
  await click('创建音效库');
  expect(api.success).toHaveBeenCalledWith(title, { description: '「Hits」通过审核前仅自己可见' });
});

const config = { title: 'Event', description: '', qqGroup: '123', qqGroupNote: '', isOpen: true,
  maxPerUser: 1, deadlineAt: null, updatedAt: 1 };
const renderReview = (requireQq?: boolean) => act(async () => {
  const data = {
    config: { ...config, requireQq }, viewer: { canReview: true, myActiveCount: 0 },
    submissions: [], reviewers: [], counts: {},
  } as unknown as ComponentProps<typeof Review>['data'];
  root.render(<Review postId="event" data={data} onRefresh={vi.fn()} />);
});
const qq = 'input[inputmode="numeric"]';
const url = 'https://osu.ppy.sh/beatmapsets/123';
const enterLink = () => input('input[placeholder^="https://osu.ppy.sh"]', url);

it.each([true, undefined])('keeps group confirmation and QQ mandatory for requireQq=%s', async required => {
  await renderReview(required);
  await click('投稿谱面');
  expect(document.body.textContent).toContain('仅限已加入活动 QQ 群的成员投稿');
  expect(document.body.textContent).toContain('群内 QQ 号（必填，仅管理员、审核员与你本人可见）');
  await enterLink();
  await click('确认投稿');
  expect(api.error).toHaveBeenCalledWith(expect.stringContaining('请先勾选确认已加群'));
  await act(async () => document.querySelector<HTMLInputElement>('.ef-submit-group-check input')!.click());
  await click('确认投稿');
  expect(api.error).toHaveBeenCalledWith('请填写有效的 5~15 位 QQ 号');
  expect(api.link).not.toHaveBeenCalled();
  await input(qq, '12345');
  await click('确认投稿');
  expect(api.link).toHaveBeenCalledWith('event', expect.objectContaining({ qqNumber: '12345' }));
});

it.each(['', '12345'])('allows optional QQ "%s" without group membership', async number => {
  await renderReview(false);
  await click('投稿谱面');
  expect(document.querySelector('.ef-submit-group-notice, .ef-submit-group-check')).toBeNull();
  expect(document.body.textContent).toContain('联系 QQ 号（选填，仅管理员、审核员与你本人可见）');
  expect(document.querySelector<HTMLInputElement>(qq)!.placeholder).toContain('选填');
  await enterLink();
  await input(qq, number);
  await click('确认投稿');
  expect(api.link).toHaveBeenCalledWith('event', { osuUrl: url, qqNumber: number, note: '' });
});

it.each(['1234', 'abc', '1234567890123456'])('rejects invalid optional QQ "%s"', async number => {
  await renderReview(false);
  await click('投稿谱面');
  await enterLink();
  await input(qq, number);
  await click('确认投稿');
  expect(api.error).toHaveBeenCalledWith('请填写有效的 5~15 位 QQ 号');
  expect(api.link).not.toHaveBeenCalled();
});

it('submits an archive without optional QQ', async () => {
  await renderReview(false);
  await click('投稿谱面');
  await click('上传 .osz 压缩包');
  const file = new File(['data'], 'map.osz');
  await act(async () => {
    const field = document.querySelector('input[accept=".osz"]')!;
    Object.defineProperty(field, 'files', { value: [file] });
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click('确认投稿');
  expect(api.osz).toHaveBeenCalledWith('event', { file, qqNumber: '', note: '' });
});

function requirement() {
  const label = [...document.querySelectorAll('label')].find(l => l.textContent.includes('投稿时要求填写 QQ 号'));
  expect(label).toBeDefined();
  return label!.querySelector('input')!;
}

it('saves the updated requirement from review settings', async () => {
  await renderReview(false);
  await click('审核配置');
  expect(requirement().checked).toBe(false);
  await act(async () => requirement().click());
  await click('保存配置');
  expect(api.save).toHaveBeenCalledWith('event', expect.objectContaining({ requireQq: true }));
});

it('clears group confirmation when requirement or group changes while open', async () => {
  await renderReview(true);
  await click('投稿谱面');
  await enterLink();
  await input(qq, '12345');
  await act(async () => document.querySelector<HTMLInputElement>('.ef-submit-group-check input')!.click());
  expect(document.querySelector<HTMLInputElement>('.ef-submit-group-check input')!.checked).toBe(true);
  await renderReview(false);
  expect(document.querySelector('.ef-submit-group-check')).toBeNull();
  await renderReview(true);
  expect(document.querySelector<HTMLInputElement>('.ef-submit-group-check input')!.checked).toBe(false);
  await click('确认投稿');
  expect(api.error).toHaveBeenCalledWith(expect.stringContaining('请先勾选确认已加群'));
  expect(api.link).not.toHaveBeenCalled();
});

it('clears group confirmation when the group number changes under required mode', async () => {
  await renderReview(true);
  await click('投稿谱面');
  await act(async () => document.querySelector<HTMLInputElement>('.ef-submit-group-check input')!.click());
  expect(document.querySelector<HTMLInputElement>('.ef-submit-group-check input')!.checked).toBe(true);
  const data = {
    config: { ...config, qqGroup: '999', requireQq: true }, viewer: { canReview: true, myActiveCount: 0 },
    submissions: [], reviewers: [], counts: {},
  } as unknown as ComponentProps<typeof Review>['data'];
  await act(async () => root.render(<Review postId="event" data={data} onRefresh={vi.fn()} />));
  expect(document.querySelector<HTMLInputElement>('.ef-submit-group-check input')!.checked).toBe(false);
});

it('omits unchanged reviewConfig fields when editing only post metadata or normalization-equivalent values', async () => {
  const post = { id: 'event', title: 'Event', featureType: 'beatmap_review' } as ComponentProps<typeof Editor>['editingPost'];
  await act(async () => root.render(<Editor open editingPost={post} editingReviewConfig={{ ...config, requireQq: false }}
    onSaved={vi.fn()} onClose={vi.fn()} />));
  await input('input[maxlength="120"]', 'Updated Event');
  await input('input[maxlength="40"]', '123 ');
  await input('input[type="number"]', '0');
  await click('保存更改');
  expect(api.edit).toHaveBeenCalledTimes(1);
  expect(api.edit.mock.calls[0][1].reviewConfig).toBeUndefined();
});

it('defaults the post editor to required for legacy events and saves an opt-out', async () => {
  const post = { id: 'event', title: 'Event', featureType: 'beatmap_review' } as ComponentProps<typeof Editor>['editingPost'];
  await act(async () => root.render(<Editor open editingPost={post} editingReviewConfig={config}
    onSaved={vi.fn()} onClose={vi.fn()} />));
  expect(requirement().checked).toBe(true);
  await act(async () => requirement().click());
  await click('保存更改');
  expect(api.edit).toHaveBeenCalledWith('event', expect.objectContaining({
    reviewConfig: { requireQq: false },
  }));
});

it('sends empty QQ for omitted link and archive fields on both shared APIs', async () => {
  const posts = await import('@shared/lib/eventPostsApi');
  const newcomer = await import('@shared/lib/newcomerEventApi');
  const sent: unknown[] = [];
  const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    const body = init!.body;
    sent.push(body instanceof FormData ? body.get('qqNumber') : JSON.parse(String(body)).qqNumber);
    return Response.json({ submission: {} });
  });
  try {
    const file = new File(['data'], 'map.osz');
    await posts.submitEventReviewLinkApi('event', { osuUrl: url });
    await posts.submitEventReviewOszApi('event', { file });
    await newcomer.submitNewcomerEventLinkApi({ osuUrl: url });
    await newcomer.submitNewcomerEventOszApi({ file });
    expect(sent).toEqual(['', '', '', '']);
  } finally {
    request.mockRestore();
  }
});
