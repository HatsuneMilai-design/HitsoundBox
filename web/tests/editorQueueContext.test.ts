import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { AccountQueuePanel, EditorQueuePanel, type EditorQueuePanelProps } from '../src/editor/EditorQueuePanel';
import * as ctx from '../src/lib/editorQueueContext';
import { getEditorIntentForAccount, queueBeatmapEditorIntent, queueBeatmapOszEditorIntent, takeBeatmapEditorIntent } from '../src/lib/beatmapLinkIntent';

const { effects, portal, fetchDetail, refresh, store } = vi.hoisted(() => ({
  store: { user: null as { osu_id: number } | null }, effects: [] as Array<() => unknown>, portal: vi.fn(), fetchDetail: vi.fn(), refresh: vi.fn(),
}));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(), useEffect: vi.fn((effect: () => unknown) => { effects.push(effect); }),
}));
vi.mock('react-dom', async original => ({
  ...await original<typeof import('react-dom')>(), createPortal: (node: ReactNode, host: unknown) => {
    portal(host, renderToStaticMarkup(node));
    return null;
  },
}));
vi.mock('@/store', () => ({ useStore: (select: (state: typeof store) => unknown) => select(store) }));
vi.mock('@/lib/siteEvents', () => ({ useActivePageRefresh: refresh }));
vi.mock('@/lib/eventPostsApi', () => ({ fetchEventPostDetailApi: fetchDetail }));
vi.mock('@/components/events/EventMarkdownBody', () => ({ default: () => null }));
vi.mock('@/components/events/EventMarkdownEditor', () => ({
  default: ({ value }: { value: string }) => createElement('textarea', { value, readOnly: true }),
}));

const target = { kind: 'event_review', postId: 'post' } as const;
const saved = { target, submissionId: 'sub', beatmap: { beatmapId: 3 } };
beforeEach(() => {
  store.user = null;
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v), removeItem: (k: string) => data.delete(k) });
  effects.length = 0;
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

it('round trips, clears and rejects damaged records', () => {
  ctx.writeEditorQueueContext(saved);
  expect(ctx.readEditorQueueContext()).toEqual({ ...saved, version: 1, updatedAt: expect.any(Number) });
  ctx.clearEditorQueueContext();
  expect(ctx.readEditorQueueContext()).toBeNull();
  for (const raw of ['{', '{}', JSON.stringify({ ...saved, version: 2 })]) {
    localStorage.setItem(ctx.EDITOR_QUEUE_CONTEXT_KEY + ':guest', raw);
    expect(ctx.readEditorQueueContext()).toBeNull();
  }
  vi.stubGlobal('localStorage', undefined);
  ctx.writeEditorQueueContext(saved);
  ctx.clearEditorQueueContext();
  expect(ctx.readEditorQueueContext()).toBeNull();
});

it('uses source, positive difficulty, set and title in order', () => {
  const match = ctx.matchesBeatmapIdentity;
  for (const id of [0, -1, Infinity, NaN, 1.2]) expect(ctx.normalizePositiveId(id)).toBeNull();
  expect(match(null, {})).toBe(false);
  expect(match({ sourceKey: 'x', beatmapId: 1 }, { sourceKey: 'x', beatmapId: 2 })).toBe(true);
  expect(match({ beatmapId: 3 }, { beatmapId: 3 })).toBe(true);
  expect(match({ beatmapId: 1, title: 'x' }, { beatmapId: 2, title: 'x' })).toBe(false);
  expect(match({ beatmapSetId: 4 }, { beatmapSetId: 4, beatmapId: 2 })).toBe(true);
  expect(match({ beatmapSetId: 1, title: 'x' }, { beatmapSetId: 2, title: 'x' })).toBe(false);
  expect(match({ beatmapId: 0, title: ' X ' }, { beatmapId: -1, title: 'x' })).toBe(true);
  expect(match({ beatmapId: -1 }, { beatmapId: -1 })).toBe(false);
});

it('ranks matches across the whole list and excludes conflicting title candidates', () => {
  const title = { title: ' X ' }, set = { beatmapsetId: 2 }, exact = { beatmapId: 3 };
  const current = { title: 'x', beatmapSetId: 2, beatmapId: 3 };
  expect(ctx.findMatchingSubmission([title, set, exact], current)).toBe(exact);
  expect(ctx.findMatchingSubmission([title, set], current)).toBe(set);
  expect(ctx.findMatchingSubmission([{ ...title, beatmapId: 9 }, title], current)).toBe(title);
  expect(ctx.findMatchingSubmission([{ ...title, beatmapsetId: 9 }], current)).toBeNull();
});

it.each([3, 9])('renders the unmounted portal and checks persisted source on mount for difficulty %i', async beatmapId => {
  ctx.writeEditorQueueContext(saved);
  const host = {} as HTMLDivElement;
  renderToStaticMarkup(createElement(EditorQueuePanel, { visible: false, mountRequest: null,
    onLoadLink: vi.fn(), onLoadOsz: vi.fn(), reviewPanelOpen: true, reviewPanelHost: host,
    currentBeatmap: { beatmapId } }));
  expect(portal).toHaveBeenCalledWith(host, expect.stringContaining('当前谱面不在活动审图队列中'));
  for (const effect of effects) effect();
  await Promise.resolve();
  if (beatmapId === 3) expect(fetchDetail).toHaveBeenCalledWith('post');
  else {
    expect(fetchDetail).not.toHaveBeenCalled();
    expect(ctx.readEditorQueueContext()).toBeNull();
  }
});

it('ranks exact difficulty, set-level submission, other difficulty in the set, then title', () => {
  const current = { beatmapSetId: 4, beatmapId: 2, title: 'Song' };
  const other = { beatmapsetId: 4, beatmapId: 1 };
  const set = { beatmapsetId: 4, beatmapId: null };
  const exact = { beatmapId: 2 };
  const title = { title: 'Song' };
  expect(ctx.matchesBeatmapIdentity({ beatmapSetId: 4, beatmapId: 1 }, current)).toBe(true);
  expect(ctx.findMatchingSubmission([other, set, exact], current)).toBe(exact);
  expect(ctx.findMatchingSubmission([other, set], current)).toBe(set);
  expect(ctx.findMatchingSubmission([title, other], current)).toBe(other);
  expect(ctx.findMatchingSubmission([{ ...title, beatmapsetId: 5 }], current)).toBeNull();
});

it.each([null, { sourceKey: 'old', beatmapId: 1 }, { sourceKey: 'imported', beatmapId: 2, title: 'Local file' }])(
  'keeps the mounted submission when an async import replaces %j', async previous => {
    const react = await vi.importActual<typeof import('react')>('react');
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', { HTMLIFrameElement: class {} });
    // Exercise the panel's effects without mounting its visual tree.
    const container = { nodeType: 1, tagName: 'DIV', addEventListener: vi.fn(),
      ownerDocument: { addEventListener: vi.fn() } } as unknown as HTMLDivElement;
    const root = createRoot(container);
    const loaded = { sourceKey: 'imported', beatmapId: 2, title: 'Local file' };
    const mountRequest = { source: { ...target, submissionId: 'sub', accountId: null }, serial: 1, beatmap: loaded };
    const props = { mountRequest, visible: false, onLoadLink: vi.fn(), onLoadOsz: vi.fn() };
    function PanelEffects({ currentBeatmap }: { currentBeatmap: ctx.EditorBeatmapIdentity | null }) {
      EditorQueuePanel({ ...props, currentBeatmap });
      return null;
    }
    fetchDetail.mockResolvedValueOnce({ review: { config: { title: 'Review' }, counts: {}, viewer: {},
      submissions: [{ id: 'sub', title: 'Uploaded archive', submitter: { username: 'Mapper' } }] } });
    vi.mocked(useEffect).mockImplementation(react.useEffect);
    try {
      await act(async () => root.render(createElement(PanelEffects, { currentBeatmap: previous })));
      expect(ctx.readEditorQueueContext()?.submissionId).toBe('sub');
      await act(async () => root.render(createElement(PanelEffects, { currentBeatmap: loaded })));
      expect(ctx.readEditorQueueContext()).toMatchObject({ target, submissionId: 'sub', beatmap: loaded });
      await act(async () => root.render(createElement(PanelEffects, { currentBeatmap: { sourceKey: 'unrelated', title: 'Another song' } })));
      expect(ctx.readEditorQueueContext()).toBeNull();
    } finally {
      await act(async () => root.unmount());
      vi.mocked(useEffect).mockReset();
    }
});

it('refreshes a detached review panel and forgets a persisted submission when its review module disappears', async () => {
  ctx.writeEditorQueueContext(saved);
  fetchDetail.mockResolvedValueOnce({review:null});
  renderToStaticMarkup(createElement(EditorQueuePanel, { visible: false, mountRequest: null,
    onLoadLink: vi.fn(), onLoadOsz: vi.fn(), reviewPanelOpen: true, currentBeatmap:{beatmapId:3} }));
  expect(refresh).toHaveBeenCalledWith(expect.objectContaining({active:true}));
  for (const effect of effects) effect();
  await vi.waitFor(() => expect(ctx.readEditorQueueContext()).toBeNull());
});

it('does not restore another account’s queue or a legacy unscoped record', () => {
  localStorage.setItem('hsb-editor-queue-context-v1', JSON.stringify({ ...saved, version: 1, updatedAt: 1 }));
  ctx.writeEditorQueueContext(saved, 10);
  expect(ctx.readEditorQueueContext(10)?.submissionId).toBe('sub');
  expect(ctx.readEditorQueueContext(20)).toBeNull();
  expect(ctx.readEditorQueueContext(null)).toBeNull();
  ctx.clearEditorQueueContext(20);
  expect(ctx.readEditorQueueContext(10)?.submissionId).toBe('sub');
});


const privateMap = { beatmapId: 3, sourceKey: 'private-map' };
const privateRequest = { source: { ...target, accountId: 10, submissionId: 'private-sub' }, beatmap: privateMap, serial: 1 };
const privateDetail = { review: { config: { title: 'Private review' }, counts: {}, viewer: {},
  submissions: [{ id: 'private-sub', beatmapId: 3, title: 'Private chart A', status: 'pending', canReview: true,
    submitter: { username: 'Mapper' }, note: 'Private submission message A',
    reviewNotes: [{ reviewer: { osuId: 10, username: 'Owner A' }, note: 'Private reviewer note A' }] }] } };
const sensitive = ['Private chart A', 'Private submission message A', 'Private reviewer note A'];

// Run the account wrapper's actual key and filtered props through React reconciliation.
// Only the visual tree is omitted: createPortal above records the real review pane markup.
async function withAccountPanel(run: (renderAccount: (id: number | null) => Promise<void>) => Promise<void>) {
  const react = await vi.importActual<typeof import('react')>('react');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { HTMLIFrameElement: class {} });
  const container = { nodeType: 1, tagName: 'DIV', addEventListener: vi.fn(),
    ownerDocument: { addEventListener: vi.fn() } } as unknown as HTMLDivElement;
  const root = createRoot(container);
  const props: EditorQueuePanelProps = { visible: false, onLoadLink: vi.fn(), onLoadOsz: vi.fn(),
    currentBeatmap: privateMap, mountRequest: privateRequest, reviewPanelOpen: true, reviewPanelHost: {} as HTMLDivElement };
  function PanelEffects(p: EditorQueuePanelProps) { EditorQueuePanel(p); return null; }
  function Account({ accountId }: { accountId: number | null }) {
    const element = AccountQueuePanel({ ...props, accountId });
    return createElement(PanelEffects, { ...element.props as EditorQueuePanelProps, key: element.key });
  }
  vi.mocked(useEffect).mockImplementation(react.useEffect);
  try {
    await run(async id => {
      store.user = id === null ? null : { osu_id: id };
      await act(async () => root.render(createElement(Account, { accountId: id })));
    });
  } finally {
    await act(async () => root.unmount());
    vi.mocked(useEffect).mockReset();
  }
}

function expectNoPrivatePanel() {
  expect(portal).toHaveBeenCalled();
  for (const [, markup] of portal.mock.calls) for (const value of sensitive) expect(markup).not.toContain(value);
  expect(portal.mock.lastCall?.[1]).toContain('当前谱面不在活动审图队列中');
}

it.each([20, null])('clears an already visible private submission and review note immediately on switch to %s', async next => {
  fetchDetail.mockResolvedValueOnce(privateDetail);
  await withAccountPanel(async renderAccount => {
    await renderAccount(10);
    for (const value of sensitive) expect(portal.mock.lastCall?.[1]).toContain(value);
    expect(ctx.readEditorQueueContext(10)?.submissionId).toBe('private-sub');
    portal.mockClear();
    await renderAccount(next);
    expectNoPrivatePanel();
    expect(fetchDetail).toHaveBeenCalledTimes(1);
    expect(ctx.readEditorQueueContext(next)).toBeNull();
  });
});

it('ignores private queue details that arrive after switching accounts', async () => {
  let finish!: (detail: typeof privateDetail) => void;
  fetchDetail.mockReturnValueOnce(new Promise<typeof privateDetail>(resolve => { finish = resolve; }));
  await withAccountPanel(async renderAccount => {
    await renderAccount(10);
    expect(fetchDetail).toHaveBeenCalledExactlyOnceWith('post');
    expect(portal.mock.lastCall?.[1]).toContain('正在加载审图意见');
    portal.mockClear();
    await renderAccount(20);
    expectNoPrivatePanel();
    await act(async () => { finish(privateDetail); });
    expectNoPrivatePanel();
    expect(fetchDetail).toHaveBeenCalledTimes(1);
    expect(ctx.readEditorQueueContext(20)).toBeNull();
  });
});

it.each([20, null])('discards both unconsumed queue link and archive navigation on switch to %s', next => {
  const source = privateRequest.source;
  try {
    for (const queue of [
      () => queueBeatmapEditorIntent('https://osu.ppy.sh/beatmapsets/1', source),
      () => queueBeatmapOszEditorIntent('/api/private/archive', 'private.osz', { source }),
    ]) {
      const queued = queue();
      expect(getEditorIntentForAccount(10)).toBe(queued);
      expect(getEditorIntentForAccount(next)).toBeNull();
      expect(getEditorIntentForAccount(10)).toBeNull();
    }
    const publicLink = queueBeatmapEditorIntent('https://osu.ppy.sh/beatmapsets/2');
    expect(getEditorIntentForAccount(next)).toBe(publicLink);
  } finally { takeBeatmapEditorIntent(); }
});

it('resolves official beatmap URLs with safe protocol validation, HTTPS normalization, and difficulty preservation', () => {
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: '  https://osu.ppy.sh/beatmapsets/123#osu/456  ', beatmapId: 999, beatmapsetId: 888 }))
    .toBe('https://osu.ppy.sh/beatmapsets/123#osu/456');
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'https://osu.ppy.sh/beatmapsets/123', beatmapId: 456, beatmapsetId: 123 }))
    .toBe('https://osu.ppy.sh/b/456');
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'https://osu.ppy.sh/beatmapsets/123/', beatmapId: 456 }))
    .toBe('https://osu.ppy.sh/b/456');
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'https://osu.ppy.sh/beatmapsets/123', beatmapId: null, beatmapsetId: 123 }))
    .toBe('https://osu.ppy.sh/beatmapsets/123');
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'http://osu.ppy.sh/b/456' }))
    .toBe('https://osu.ppy.sh/b/456');
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'http://osu.ppy.sh/beatmapsets/123#mania/456' }))
    .toBe('https://osu.ppy.sh/beatmapsets/123#mania/456');
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'http://old.ppy.sh/s/123' }))
    .toBe('https://osu.ppy.sh/beatmapsets/123');
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'http://old.ppy.sh/s/123', beatmapId: 456 }))
    .toBe('https://osu.ppy.sh/b/456');
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'http://osu.ppy.sh/beatmapsets/123', beatmapId: 456 }))
    .toBe('https://osu.ppy.sh/b/456');
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'https://www.osu.ppy.sh/beatmaps/456' }))
    .toBe('https://osu.ppy.sh/b/456');
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'https://example.org/other', beatmapId: 456 }))
    .toBe('https://osu.ppy.sh/b/456');
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'https://example.org/other' }))
    .toBeNull();
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'https://osu.ppy.sh/users/123', beatmapsetId: 123 }))
    .toBe('https://osu.ppy.sh/beatmapsets/123');
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'https://osu.ppy.sh:8080/b/456' }))
    .toBeNull();
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'https://user:pass@osu.ppy.sh/b/456' }))
    .toBeNull();
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'javascript:alert(1)', beatmapId: 456, beatmapsetId: 123 }))
    .toBe('https://osu.ppy.sh/b/456');
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'not-a-url', beatmapsetId: 123 }))
    .toBe('https://osu.ppy.sh/beatmapsets/123');
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: 'javascript:alert(1)' }))
    .toBeNull();
  expect(ctx.resolveQueueSubmissionOfficialUrl({ beatmapId: 456, beatmapsetId: 123 }))
    .toBe('https://osu.ppy.sh/b/456');
  expect(ctx.resolveQueueSubmissionOfficialUrl({ beatmapId: 0, beatmapsetId: 123 }))
    .toBe('https://osu.ppy.sh/beatmapsets/123');
  expect(ctx.resolveQueueSubmissionOfficialUrl({ beatmapId: -1, beatmapsetId: 1.5 }))
    .toBeNull();
  expect(ctx.resolveQueueSubmissionOfficialUrl({ osuUrl: null, beatmapId: null, beatmapsetId: null }))
    .toBeNull();
});
