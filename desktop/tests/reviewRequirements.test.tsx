import { act, type ComponentProps, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UploadLibraryButton } from '@/components/UploadLibraryButton';
import Review from '@/components/events/EventBeatmapReviewModule';
import Editor from '@/components/events/EventPostEditorModal';
import { createBlock, type EventFormSchema } from '@/lib/eventFormSchema';

// Both clients use the web workspace's jsdom. Install it before React DOM detects input support.
const dom = await vi.hoisted(async () => {
  const { createRequire } = await import('node:module');
  const { JSDOM } = createRequire(new URL('../../web/package.json', import.meta.url))('jsdom');
  const { window } = new JSDOM('', { pretendToBeVisual: true, url: 'https://local.test' });
  for (const key of ['window', 'document', 'DocumentFragment', 'HTMLElement', 'HTMLFormElement', 'Element', 'Node', 'Event', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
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
vi.mock('@/lib/beatmapPreview', () => ({ beatmapPreviewId: () => null, subscribeBeatmapPreview: () => vi.fn(), stopBeatmapPreview: vi.fn(), toggleBeatmapPreview: vi.fn() }));
vi.mock('@/components/events/EventMarkdownEditor', () => ({ default: () => null }));
vi.mock('@shared/lib/eventPostsApi', async original => ({
  ...await original<typeof import('@shared/lib/eventPostsApi')>(), updateEventPostApi: api.edit,
}));
vi.mock('@/lib/eventPostsApi', () => ({
  submitEventReviewLinkApi: api.link, submitEventReviewOszApi: api.osz, saveEventReviewConfigApi: api.save,
  eventSubmissionOszUrl: (postId: string, subId: string) => `/api/events/${postId}/submissions/${subId}/osz`,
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
  const prototype = field instanceof dom.HTMLTextAreaElement ? dom.HTMLTextAreaElement.prototype : dom.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value);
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
const renderReview = (requireQq?: boolean, overrides: Partial<ComponentProps<typeof Review>['data']['config']> = {}) => act(async () => {
  const data = {
    config: { ...config, requireQq, ...overrides }, viewer: { canReview: true, myActiveCount: 0 },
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

it('saves the updated form schema from module settings', async () => {
  await renderReview(false);
  await click('审核配置');
  await click('保存配置');
  expect(api.save).toHaveBeenCalledWith(
    'event',
    expect.objectContaining({
      formSchema: expect.objectContaining({ version: 1, enableReview: true }),
    }),
  );
});

const description = '本群定期举办谱面质量控制活动';
const moduleDescription = 'textarea[placeholder^="自由填写参与说明"]';
const noticeBody = 'textarea[placeholder^="输入展示给用户的多行说明"]';
const beatmap = createBlock('beatmap', 'legacy_beatmap');
const withNotice = (id = 'legacy_notice', text = description, title = '活动说明'): EventFormSchema => ({
  version: 1, enableReview: true, hasDeadline: false, hasLimit: true,
  blocks: [{ id, type: 'text_notice', title, description: text }, beatmap],
});

it('keeps a legacy description only in module settings and saves it without a notice', async () => {
  await renderReview(false, { description });
  await click('审核配置');
  expect(document.querySelector<HTMLTextAreaElement>(moduleDescription)?.value).toBe(description);
  expect.soft(document.querySelector(noticeBody)).toBeNull();
  await click('保存配置');
  expect(api.save).toHaveBeenCalledTimes(1);
  const saved = api.save.mock.calls[0][1];
  expect(saved.description).toBe(description);
  expect(saved.formSchema.blocks).not.toContainEqual(expect.objectContaining({ id: 'legacy_notice' }));
});

it('removes a persisted duplicate from the hero, module editor and saved schema', async () => {
  await renderReview(false, { description, formSchema: withNotice() });
  const hero = document.querySelector('.ne-hero')!;
  expect.soft(hero.textContent.split(description)).toHaveLength(2);
  expect.soft(hero.querySelector('.ef-notice-box')).toBeNull();
  await click('审核配置');
  expect(document.querySelector<HTMLTextAreaElement>(moduleDescription)?.value).toBe(description);
  expect.soft(document.querySelector(noticeBody)).toBeNull();
  await click('保存配置');
  expect(api.save.mock.calls[0][1].formSchema.blocks).toEqual([beatmap]);
});

it('omits the persisted duplicate from the submission dialog', async () => {
  await renderReview(false, { description, formSchema: withNotice() });
  await click('投稿谱面');
  expect(document.querySelector('.mq-modal-body')!.textContent).not.toContain(description);
});

it.each([
  ['legacy_notice', '独立投稿说明', '活动说明'],
  ['user_notice', description, '活动说明'],
  ['legacy_notice', description, '截止前请备份谱面'],
])('renders and preserves the distinct notice %s with body %s and title %s', async (id, text, title) => {
  const formSchema = withNotice(id, text, title);
  await renderReview(false, { description, formSchema });
  expect(document.querySelector('.ne-hero .ef-notice-box strong')?.textContent).toBe(title);
  expect(document.querySelector('.ne-hero .ef-notice-box p')?.textContent).toBe(text);
  await click('审核配置');
  expect(document.querySelector<HTMLTextAreaElement>(noticeBody)?.value).toBe(text);
  await click('保存配置');
  expect(api.save.mock.calls[0][1].formSchema.blocks).toEqual(formSchema.blocks);
});

const renderEditorWithDuplicate = () => {
  const post = { id: 'event', title: 'Event', featureType: 'beatmap_review' } as ComponentProps<typeof Editor>['editingPost'];
  const editingReviewConfig = { ...config, description, formSchema: withNotice() };
  return act(async () => root.render(<Editor open editingPost={post} editingReviewConfig={editingReviewConfig}
    onSaved={vi.fn()} onClose={vi.fn()} />));
};

it('leaves a persisted duplicate untouched when only the article title changes', async () => {
  await renderEditorWithDuplicate();
  await input('input[maxlength="120"]', 'Updated Event');
  await click('保存更改');
  expect(api.edit.mock.calls[0][1].title).toBe('Updated Event');
  expect(api.edit.mock.calls[0][1].reviewConfig).toBeUndefined();
});

it.each(['新说明', ''])('sends only the module description when changing it to %j', async next => {
  await renderEditorWithDuplicate();
  expect.soft(document.querySelector(noticeBody)).toBeNull();
  await input(moduleDescription, next);
  await click('保存更改');
  expect(api.edit.mock.calls[0][1].reviewConfig).toStrictEqual({ description: next });
});

it('sends a cleaned schema when editing an actual block', async () => {
  await renderEditorWithDuplicate();
  expect(document.querySelector(noticeBody)).toBeNull();
  await input('.ef-fb-card input[placeholder="谱面投稿"]', '更新后的投稿标题');
  await click('保存更改');
  expect(api.edit.mock.calls[0][1].reviewConfig).toEqual({
    formSchema: { ...withNotice(), blocks: [{ ...beatmap, title: '更新后的投稿标题' }] },
  });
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
  await click('保存更改');
  expect(api.edit).toHaveBeenCalledTimes(1);
  expect(api.edit.mock.calls[0][1].reviewConfig).toBeUndefined();
});

it('converts legacy review configs into editable Google Forms blocks and saves formSchema on edit', async () => {
  const post = { id: 'event', title: 'Event', featureType: 'beatmap_review' } as ComponentProps<typeof Editor>['editingPost'];
  await act(async () => root.render(<Editor open editingPost={post} editingReviewConfig={config}
    onSaved={vi.fn()} onClose={vi.fn()} />));
  const deleteButtons = document.querySelectorAll<HTMLButtonElement>('button[aria-label="删除此项"]');
  expect(deleteButtons.length).toBeGreaterThan(0);
  await act(async () => deleteButtons[0].click());
  await click('保存更改');
  expect(api.edit).toHaveBeenCalledWith('event', expect.objectContaining({
    reviewConfig: expect.objectContaining({
      formSchema: expect.objectContaining({ version: 1 }),
    }),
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

it('renders legacy and new submissions in unified answer grid with copy button and full-width note', async () => {
  const schema: EventFormSchema = {
    version: 1,
    enableReview: true,
    hasDeadline: false,
    hasLimit: true,
    blocks: [
      { id: 'legacy_confirm', type: 'checkbox_confirm', title: '参与确认', description: '', checkLabel: '已确认', required: true },
      { id: 'legacy_qq', type: 'short_text', title: '群内联系账号（QQ）', description: '', placeholder: '', required: true, maxLength: 32 },
      { id: 'legacy_note', type: 'long_text', title: '备注说明', description: '', placeholder: '', required: false, maxLength: 500 },
    ],
  };
  const baseSub = {
    sourceType: 'link',
    osuUrl: url,
    beatmapsetId: 123,
    beatmapId: 456,
    title: 'Map',
    artist: 'Artist',
    mapper: 'Mapper',
    difficulty: 'Normal',
    difficultyCount: 1,
    stars: 4,
    bpm: 180,
    background: null,
    previewUrl: null,
    oszFilename: null,
    oszSize: null,
    oszExpiresAt: null,
    oszExpired: false,
    canAccessOsz: false,
    reviewNote: '',
    reviewNotes: [],
    status: 'pending',
    reviewedAt: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    voteCounts: { approve: 0, reject: 0 },
    canFinalize: false,
    submitter: { osuId: 1, username: 'alice', avatar: '' },
    reviewer: null,
    isMine: false,
    canWithdraw: false,
    canReview: false,
  };
  const data = {
    config: { ...config, qqGroup: '', formSchema: schema },
    viewer: { canReview: true, myActiveCount: 0 },
    submissions: [
      { ...baseSub, id: 'sub-new', qqNumber: null, note: '', formAnswers: { legacy_confirm: true, legacy_qq: '2031258169' } },
      { ...baseSub, id: 'sub-old', qqNumber: '1208604740', note: '还没好', formAnswers: null },
    ],
    reviewers: [],
    counts: { total: 2, pending: 2, approved: 0, rejected: 0, mine: 0 },
  } as unknown as ComponentProps<typeof Review>['data'];
  await act(async () => root.render(<Review postId="event" data={data} onRefresh={vi.fn()} />));
  const grids = document.querySelectorAll('.ef-answers-grid');
  expect(grids).toHaveLength(2);
  expect(document.querySelector('.ne-card .ne-qq-pill')).toBeNull();
  expect(document.querySelector('.ne-note-box')).toBeNull();
  const copyButtons = document.querySelectorAll('.ef-answer-copy-btn');
  expect(copyButtons).toHaveLength(2);
  const fullWidthItems = document.querySelectorAll('.ef-answer-item.is-full-width');
  expect(fullWidthItems).toHaveLength(1);
  expect(fullWidthItems[0].textContent).not.toContain('备注说明');
  expect(fullWidthItems[0].getAttribute('aria-label')).toBe('备注说明');
  expect(fullWidthItems[0].textContent).toContain('还没好');
  expect(grids[0].textContent).not.toContain('参与确认');
  expect(grids[1].textContent).not.toContain('参与确认');
  const labels = Array.from(document.querySelectorAll('.ef-answer-label')).map((el) => el.textContent);
  expect(labels).toContain('群内联系账号（QQ）：');
  expect(labels).not.toContain('备注说明：');
});

it('does not append a duplicate colon when custom field labels already end with a colon', async () => {
  const schema: EventFormSchema = {
    version: 1,
    enableReview: true,
    hasDeadline: false,
    hasLimit: true,
    blocks: [
      { id: 'c_zh', type: 'short_text', title: '备注：', description: '', placeholder: '', required: false, maxLength: 32 },
      { id: 'c_en', type: 'short_text', title: 'Note:', description: '', placeholder: '', required: false, maxLength: 32 },
    ],
  };
  const data = {
    config: { ...config, qqGroup: '', formSchema: schema },
    viewer: { canReview: true, myActiveCount: 0 },
    submissions: [
      {
        id: 'sub-colon',
        sourceType: 'link',
        osuUrl: url,
        beatmapsetId: 123,
        beatmapId: 456,
        title: 'Map',
        artist: 'Artist',
        mapper: 'Mapper',
        difficulty: 'Normal',
        difficultyCount: 1,
        stars: 4,
        bpm: 180,
        background: null,
        previewUrl: null,
        oszFilename: null,
        oszSize: null,
        oszExpiresAt: null,
        oszExpired: false,
        canAccessOsz: false,
        reviewNote: '',
        reviewNotes: [],
        status: 'pending',
        reviewedAt: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        voteCounts: { approve: 0, reject: 0 },
        canFinalize: false,
        submitter: { osuId: 1, username: 'alice', avatar: '' },
        reviewer: null,
        isMine: false,
        canWithdraw: false,
        canReview: false,
        qqNumber: null,
        note: '',
        formAnswers: { c_zh: '测试中文', c_en: 'Test EN' },
      },
    ],
    reviewers: [],
    counts: { total: 1, pending: 1, approved: 0, rejected: 0, mine: 0 },
  } as unknown as ComponentProps<typeof Review>['data'];
  await act(async () => root.render(<Review postId="event" data={data} onRefresh={vi.fn()} />));
  const labels = Array.from(document.querySelectorAll('.ef-answer-label')).map((el) => el.textContent);
  expect(labels).toEqual(['备注：', 'Note:']);
});
