import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorQueueCard } from '@/editor/EditorQueueCard';
import { EditorQueuePanel, type EditorQueuePanelProps } from '@/editor/EditorQueuePanel';
import type { EventPostDetailResponse, EventReviewSubmission } from '@/lib/eventPostsApi';

const mocks = vi.hoisted(() => ({
  store: {
    user: { osu_id: 100, username: 'LeadReviewer', avatar: '' } as { osu_id: number; username: string; avatar: string } | null,
  },
  fetchEventPostDetailApi: vi.fn(),
  fetchEventReviewsPage: vi.fn(),
  reviewEventSubmissionApi: vi.fn(),
  fetchMyModQueueApi: vi.fn(),
  fetchManageableEventReviewsApi: vi.fn(),
  useActivePageRefresh: vi.fn(),
}));

vi.mock('@/store', () => ({
  useStore: (select: (s: typeof mocks.store) => unknown) => select(mocks.store),
}));
vi.mock('@/lib/siteEvents', () => ({ useActivePageRefresh: mocks.useActivePageRefresh }));
vi.mock('@/lib/eventPostsApi', () => ({
  fetchEventPostDetailApi: mocks.fetchEventPostDetailApi,
  fetchEventReviewsPage: mocks.fetchEventReviewsPage,
  fetchManageableEventReviewsApi: mocks.fetchManageableEventReviewsApi,
  reviewEventSubmissionApi: mocks.reviewEventSubmissionApi,
}));
vi.mock('@/lib/modQueueApi', () => ({
  appendUniqueItems: <T extends { id: string }>(prev: T[], next: T[]) => {
    const seen = new Set(prev.map((i) => i.id));
    return [...prev, ...next.filter((i) => !seen.has(i.id))];
  },
  fetchModQueueByUserApi: vi.fn(),
  fetchMyModQueueApi: mocks.fetchMyModQueueApi,
  patchModQueueSubmissionApi: vi.fn(),
  updateModQueueConfigApi: vi.fn(),
}));
vi.mock('@/components/events/EventMarkdownBody', () => ({ default: () => null }));
vi.mock('@/components/events/EventMarkdownEditor', () => ({ default: () => null }));

function flatten(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(flatten);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  if (node.type === EditorQueueCard) {
    return flatten(EditorQueueCard(node.props as unknown as Parameters<typeof EditorQueueCard>[0]));
  }
  return [node, ...flatten(node.props.children as ReactNode)];
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement<Record<string, unknown>>(node)) {
    if (node.type === EditorQueueCard) {
      return textOf(EditorQueueCard(node.props as unknown as Parameters<typeof EditorQueueCard>[0]));
    }
    return textOf(node.props.children as ReactNode);
  }
  return '';
}

function makeSubmission(id: string, status: EventReviewSubmission['status']): EventReviewSubmission {
  return {
    id,
    sourceType: 'link',
    osuUrl: 'https://osu.ppy.sh/b/123',
    beatmapsetId: 10,
    beatmapId: 123,
    title: `Chart ${id}`,
    artist: 'Artist',
    mapper: 'Mapper',
    difficulty: 'Insane',
    difficultyCount: 1,
    stars: 5.2,
    bpm: 180,
    background: null,
    previewUrl: null,
    oszFilename: null,
    oszSize: null,
    oszExpiresAt: null,
    oszExpired: false,
    canAccessOsz: false,
    note: '',
    reviewNote: '',
    reviewNotes: [],
    status,
    reviewedAt: null,
    createdAt: 1,
    updatedAt: 1,
    qqNumber: null,
    submitter: { osuId: 200, username: 'Mapper', avatar: '' },
    reviewer: null,
    isMine: false,
    canWithdraw: false,
    canReview: true,
    canFinalize: true,
  };
}

function makeDetail(
  postId: string,
  counts: {
    all: number;
    pending: number;
    approved: number;
    rejected: number;
    myPending?: number;
    myApproved?: number;
    myRejected?: number;
  },
  submissions: EventReviewSubmission[],
  viewerOverrides?: Partial<NonNullable<EventPostDetailResponse['review']>['viewer']>,
): EventPostDetailResponse {
  return {
    post: {
      id: postId,
      title: `Event ${postId}`,
      excerpt: '',
      category: 'event',
      featureType: 'beatmap_review',
      pinned: false,
      pinOrder: 0,
      coverImage: null,
      author: { osuId: 1, username: 'Admin', avatar: '' },
      publishedAt: 1,
      createdAt: 1,
      updatedAt: 1,
      commentCount: 0,
      reviewSummary: null,
      body: '',
      canEdit: false,
      canDelete: false,
    },
    comments: [],
    review: {
      nextCursor: 'cursor-page-2',
      config: {
        title: `Event ${postId}`,
        description: '',
        qqGroup: '',
        qqGroupNote: '',
        isOpen: true,
        deadlineAt: null,
        maxPerUser: 5,
        updatedAt: 1,
      },
      reviewers: [],
      submissions,
      counts,
      viewer: {
        isAdmin: true,
        isReviewer: true,
        canReview: true,
        canFinalize: true,
        myActiveCount: 0,
        ...viewerOverrides,
      },
    },
  };
}

describe('EditorQueuePanel paginated event counts and postId guard (desktop)', () => {
  let root: Root;
  let lastTree: ReactNode = null;

  function PanelCapture(props: EditorQueuePanelProps) {
    lastTree = EditorQueuePanel(props);
    return null;
  }

  beforeEach(() => {
    lastTree = null;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', { HTMLIFrameElement: class {}, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
      removeItem: (k: string) => storage.delete(k),
    });
    mocks.fetchEventPostDetailApi.mockReset();
    mocks.fetchEventReviewsPage.mockReset();
    mocks.reviewEventSubmissionApi.mockReset();
    mocks.fetchMyModQueueApi.mockResolvedValue(null);
    mocks.fetchManageableEventReviewsApi.mockResolvedValue([]);
    mocks.useActivePageRefresh.mockReset();
    const container = {
      nodeType: 1,
      tagName: 'DIV',
      addEventListener: vi.fn(),
      ownerDocument: { addEventListener: vi.fn() },
    } as unknown as HTMLDivElement;
    root = createRoot(container);
  });

  afterEach(async () => {
    mocks.store.user = { osu_id: 100, username: 'LeadReviewer', avatar: '' };
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  it('updates full paginated counts by status delta instead of overwriting with current page length', async () => {
    const sub1 = makeSubmission('sub-1', 'pending');
    mocks.fetchEventPostDetailApi.mockResolvedValueOnce(
      makeDetail('post-a', { all: 45, pending: 20, approved: 15, rejected: 10 }, [sub1]),
    );
    mocks.reviewEventSubmissionApi.mockResolvedValueOnce({ ...sub1, status: 'approved' });

    await act(async () => {
      root.render(
        createElement(PanelCapture, {
          visible: true,
          mountRequest: {
            source: { kind: 'event_review', postId: 'post-a', submissionId: 'sub-1', accountId: 100 },
            serial: 1,
            beatmap: null,
          },
          onLoadLink: vi.fn(),
          onLoadOsz: vi.fn(),
        }),
      );
    });

    const approveBtn = flatten(lastTree).find(
      (n) => n.type === 'button' && String(n.props.className ?? '').includes('is-approved'),
    );
    expect(approveBtn).toBeTruthy();

    await act(async () => {
      (approveBtn!.props.onClick as () => void)();
    });

    const optionTexts = flatten(lastTree)
      .filter((n) => n.type === 'option')
      .map((n) => textOf(n));
    expect(optionTexts).toContain('全部 (45)');
    expect(optionTexts).toContain('待审核 (19)');
    expect(optionTexts).toContain('已通过 (16)');
    expect(optionTexts).toContain('未通过 (10)');
  });

  it('ignores stale status mutation response after switching to a different event postId', async () => {
    const subA = makeSubmission('sub-shared', 'pending');
    const subB = makeSubmission('sub-shared', 'pending');
    mocks.fetchEventPostDetailApi
      .mockResolvedValueOnce(makeDetail('post-a', { all: 45, pending: 20, approved: 15, rejected: 10 }, [subA]))
      .mockResolvedValueOnce(makeDetail('post-b', { all: 12, pending: 7, approved: 3, rejected: 2 }, [subB]));

    let resolveStatus!: (value: EventReviewSubmission) => void;
    mocks.reviewEventSubmissionApi.mockReturnValueOnce(
      new Promise<EventReviewSubmission>((resolve) => {
        resolveStatus = resolve;
      }),
    );

    const renderWith = (postId: string, serial: number) =>
      act(async () => {
        root.render(
          createElement(PanelCapture, {
            visible: true,
            mountRequest: {
              source: { kind: 'event_review', postId, submissionId: 'sub-shared', accountId: 100 },
              serial,
              beatmap: null,
            },
            onLoadLink: vi.fn(),
            onLoadOsz: vi.fn(),
          }),
        );
      });

    await renderWith('post-a', 1);
    const approveBtn = flatten(lastTree).find(
      (n) => n.type === 'button' && String(n.props.className ?? '').includes('is-approved'),
    );
    await act(async () => {
      (approveBtn!.props.onClick as () => void)();
    });

    await renderWith('post-b', 2);

    await act(async () => {
      resolveStatus({ ...subA, status: 'approved' });
    });

    const optionTexts = flatten(lastTree)
      .filter((n) => n.type === 'option')
      .map((n) => textOf(n));
    expect(optionTexts).toContain('全部 (12)');
    expect(optionTexts).toContain('待审核 (7)');
    expect(optionTexts).toContain('已通过 (3)');
    expect(optionTexts).toContain('未通过 (2)');
  });

  it('uses personal vote filter and delta counts for regular reviewers', async () => {
    mocks.store.user = { osu_id: 300, username: 'HelperReviewer', avatar: '' };
    const unvotedSub: EventReviewSubmission = {
      ...makeSubmission('sub-unvoted', 'approved'),
      title: 'Unvoted Chart',
      canFinalize: false,
      reviewNotes: [
        { reviewer: { osuId: 999, username: 'OtherReviewer', avatar: '' }, vote: 'reject', note: 'other', updatedAt: 1 },
      ],
    };
    const commentOnlySub: EventReviewSubmission = {
      ...makeSubmission('sub-comment', 'pending'),
      title: 'CommentOnly Chart',
      isMine: true,
      canFinalize: false,
      reviewNotes: [
        { reviewer: { osuId: 300, username: 'HelperReviewer', avatar: '' }, vote: 'comment', note: 'looks good', updatedAt: 1 },
      ],
    };
    const approvedByMeSub: EventReviewSubmission = {
      ...makeSubmission('sub-my-approve', 'rejected'),
      title: 'MyApproved Chart',
      canFinalize: false,
      reviewNotes: [
        { reviewer: { osuId: 300, username: 'HelperReviewer', avatar: '' }, vote: 'approve', note: '', updatedAt: 2 },
      ],
    };
    const rejectedByMeSub: EventReviewSubmission = {
      ...makeSubmission('sub-my-reject', 'pending'),
      title: 'MyRejected Chart',
      canFinalize: false,
      reviewNotes: [
        { reviewer: { osuId: 300, username: 'HelperReviewer', avatar: '' }, vote: 'reject', note: 'timing', updatedAt: 3 },
      ],
    };
    mocks.fetchEventPostDetailApi.mockResolvedValueOnce(
      makeDetail(
        'post-reviewer',
        { all: 40, pending: 25, approved: 10, rejected: 5, myPending: 28, myApproved: 7, myRejected: 5 },
        [unvotedSub, commentOnlySub, approvedByMeSub, rejectedByMeSub],
        { isAdmin: false, isLead: false, isReviewer: true, canReview: true, canFinalize: false },
      ),
    );
    mocks.reviewEventSubmissionApi.mockResolvedValueOnce({
      ...commentOnlySub,
      reviewNotes: [
        { reviewer: { osuId: 300, username: 'HelperReviewer', avatar: '' }, vote: 'approve', note: 'looks good', updatedAt: 4 },
      ],
    });

    await act(async () => {
      root.render(
        createElement(PanelCapture, {
          visible: true,
          mountRequest: {
            source: { kind: 'event_review', postId: 'post-reviewer', submissionId: 'sub-unvoted', accountId: 300 },
            serial: 1,
            beatmap: null,
          },
          onLoadLink: vi.fn(),
          onLoadOsz: vi.fn(),
        }),
      );
    });

    const getSelect = () =>
      flatten(lastTree).find((n) => String(n.props.className ?? '') === 'hsb-eqp-select')!;
    const getOptions = () =>
      flatten(lastTree)
        .filter((n) => n.type === 'option')
        .map((n) => textOf(n));
    expect(getSelect().props['aria-label']).toBe('筛选个人审核状态');
    expect(getOptions()).toEqual([
      '全部 (40)',
      '未审核 (28)',
      '我已通过 (7)',
      '我未通过 (5)',
      '我的投稿',
    ]);

    const setFilter = async (value: string) => {
      await act(async () => {
        (getSelect().props.onChange as (e: { target: { value: string } }) => void)({
          target: { value },
        });
      });
    };

    await setFilter('pending');
    let bodyText = textOf(lastTree);
    expect(bodyText).toContain('Unvoted Chart');
    expect(bodyText).toContain('CommentOnly Chart');
    expect(bodyText).not.toContain('MyApproved Chart');
    expect(bodyText).not.toContain('MyRejected Chart');

    await setFilter('approved');
    bodyText = textOf(lastTree);
    expect(bodyText).toContain('MyApproved Chart');
    expect(bodyText).not.toContain('Unvoted Chart');
    expect(bodyText).not.toContain('CommentOnly Chart');
    expect(bodyText).not.toContain('MyRejected Chart');

    await setFilter('rejected');
    bodyText = textOf(lastTree);
    expect(bodyText).toContain('MyRejected Chart');
    expect(bodyText).not.toContain('Unvoted Chart');
    expect(bodyText).not.toContain('CommentOnly Chart');
    expect(bodyText).not.toContain('MyApproved Chart');

    await setFilter('mine');
    bodyText = textOf(lastTree);
    expect(bodyText).toContain('CommentOnly Chart');
    expect(bodyText).not.toContain('Unvoted Chart');
    expect(bodyText).not.toContain('MyApproved Chart');
    expect(bodyText).not.toContain('MyRejected Chart');

    await setFilter('pending');
    const commentCard = flatten(lastTree).find(
      (n) =>
        n.type === 'div' &&
        String(n.props.className ?? '').includes('hsb-eqp-card') &&
        textOf(n).includes('CommentOnly Chart'),
    )!;
    const approveVoteBtn = flatten(commentCard).find(
      (n) => n.type === 'button' && String(n.props.className ?? '').includes('is-vote-approve'),
    )!;
    expect(approveVoteBtn).toBeTruthy();
    await act(async () => {
      (approveVoteBtn.props.onClick as () => void)();
    });

    expect(mocks.reviewEventSubmissionApi).toHaveBeenCalledWith('post-reviewer', 'sub-comment', {
      vote: 'approve',
    });
    expect(getOptions()).toEqual([
      '全部 (40)',
      '未审核 (27)',
      '我已通过 (8)',
      '我未通过 (5)',
      '我的投稿',
    ]);
    bodyText = textOf(lastTree);
    expect(bodyText).toContain('Unvoted Chart');
    expect(bodyText).not.toContain('CommentOnly Chart');
  });

  it('prevents double counting and lost pages when pagination races with personal vote', async () => {
    mocks.store.user = { osu_id: 300, username: 'HelperReviewer', avatar: '' };
    const role = { isAdmin: false, isLead: false, isReviewer: true, canReview: true, canFinalize: false };
    const subA: EventReviewSubmission = { ...makeSubmission('sub-a', 'pending'), title: 'First Chart', canFinalize: false };
    const subB: EventReviewSubmission = { ...makeSubmission('sub-b', 'pending'), title: 'Second Chart', canFinalize: false };
    const votedA: EventReviewSubmission = {
      ...subA,
      reviewNotes: [{ reviewer: { osuId: 300, username: 'HelperReviewer', avatar: '' }, vote: 'approve', note: '', updatedAt: 2 }],
    };

    for (const order of ['page-first', 'vote-first'] as const) {
      mocks.fetchEventPostDetailApi.mockReset();
      mocks.fetchEventReviewsPage.mockReset();
      mocks.reviewEventSubmissionApi.mockReset();

      let resolveVote!: (v: EventReviewSubmission) => void;
      let resolvePage!: (v: NonNullable<EventPostDetailResponse['review']>) => void;
      mocks.fetchEventPostDetailApi.mockResolvedValueOnce(
        makeDetail('post-race', { all: 2, pending: 2, approved: 0, rejected: 0, myPending: 2, myApproved: 0, myRejected: 0 }, [subA], role),
      );
      mocks.reviewEventSubmissionApi.mockReturnValueOnce(new Promise((r) => { resolveVote = r; }));
      mocks.fetchEventReviewsPage.mockReturnValueOnce(new Promise((r) => { resolvePage = r; }));

      await act(async () => {
        root.render(
          createElement(PanelCapture, {
            visible: true,
            mountRequest: {
              source: { kind: 'event_review', postId: 'post-race', submissionId: 'sub-a', accountId: 300 },
              serial: order === 'page-first' ? 1 : 2,
              beatmap: null,
            },
            onLoadLink: vi.fn(),
            onLoadOsz: vi.fn(),
          }),
        );
      });

      const loadMoreBtn = flatten(lastTree).find(
        (n) => n.type === 'button' && String(n.props.className ?? '') === 'hsb-eqp-load-more-btn',
      )!;
      await act(async () => { (loadMoreBtn.props.onClick as () => void)(); });
      const approveBtn = flatten(lastTree).find(
        (n) => n.type === 'button' && String(n.props.className ?? '').includes('is-vote-approve'),
      )!;
      await act(async () => { (approveBtn.props.onClick as () => void)(); });

      const pagePayload = {
        ...makeDetail('post-race', { all: 2, pending: 2, approved: 0, rejected: 0, myPending: 1, myApproved: 1, myRejected: 0 }, [subB], role).review!,
        nextCursor: null,
      };
      if (order === 'page-first') {
        await act(async () => { resolvePage(pagePayload); });
        await act(async () => { resolveVote(votedA); });
      } else {
        await act(async () => { resolveVote(votedA); });
        await act(async () => { resolvePage(pagePayload); });
      }

      const opts = flatten(lastTree).filter((n) => n.type === 'option').map((n) => textOf(n));
      expect(opts).toEqual(['全部 (2)', '未审核 (1)', '我已通过 (1)', '我未通过 (0)', '我的投稿']);
      expect(textOf(lastTree)).toContain('Second Chart');
      const firstCard = flatten(lastTree).find(
        (n) => n.type === 'div' && String(n.props.className ?? '').includes('hsb-eqp-card') && textOf(n).includes('First Chart'),
      )!;
      const firstApprove = flatten(firstCard).find(
        (n) =>
          n.type === 'button' &&
          String(n.props.className ?? '').includes('hsb-eqp-vote-pill-btn') &&
          String(n.props.className ?? '').includes('is-vote-approve'),
      )!;
      expect(firstApprove.props['aria-pressed']).toBe(true);
    }
  });

  it('ignores stale silent refresh after vote, syncs note-returned vote, and disables other cards while busy', async () => {
    mocks.store.user = { osu_id: 300, username: 'HelperReviewer', avatar: '' };
    const role = { isAdmin: false, isLead: false, isReviewer: true, canReview: true, canFinalize: false };
    const subA: EventReviewSubmission = { ...makeSubmission('sub-a', 'pending'), title: 'Card A', canFinalize: false };
    const subB: EventReviewSubmission = { ...makeSubmission('sub-b', 'pending'), title: 'Card B', canFinalize: false };
    const initial = makeDetail(
      'post-sync',
      { all: 2, pending: 2, approved: 0, rejected: 0, myPending: 2, myApproved: 0, myRejected: 0 },
      [subA, subB],
      role,
    );
    let resolveRefresh!: (v: EventPostDetailResponse) => void;
    let resolveVote!: (v: EventReviewSubmission) => void;
    mocks.fetchEventPostDetailApi
      .mockResolvedValueOnce(initial)
      .mockReturnValueOnce(new Promise((r) => { resolveRefresh = r; }));
    mocks.reviewEventSubmissionApi
      .mockReturnValueOnce(new Promise((r) => { resolveVote = r; }))
      .mockResolvedValueOnce({
        ...subB,
        reviewNotes: [{ reviewer: { osuId: 300, username: 'HelperReviewer', avatar: '' }, vote: 'reject', note: 'saved', updatedAt: 3 }],
      });

    await act(async () => {
      root.render(
        createElement(PanelCapture, {
          visible: true,
          mountRequest: {
            source: { kind: 'event_review', postId: 'post-sync', submissionId: 'sub-a', accountId: 300 },
            serial: 1,
            beatmap: null,
          },
          onLoadLink: vi.fn(),
          onLoadOsz: vi.fn(),
        }),
      );
    });

    const refreshCfg = mocks.useActivePageRefresh.mock.calls.at(-1)?.[0] as { onRefresh: () => void };
    await act(async () => { refreshCfg.onRefresh(); });

    const findCard = (title: string) =>
      flatten(lastTree).find(
        (n) => n.type === 'div' && String(n.props.className ?? '').includes('hsb-eqp-card') && textOf(n).includes(title),
      )!;
    const btnIn = (card: ReactElement<Record<string, unknown>>, cls: string) =>
      flatten(card).find((n) => n.type === 'button' && String(n.props.className ?? '').includes(cls))!;

    await act(async () => {
      (btnIn(findCard('Card A'), 'is-vote-approve').props.onClick as () => void)();
    });

    expect(btnIn(findCard('Card B'), 'is-vote-approve').props.disabled).toBe(true);
    await act(async () => {
      resolveVote({
        ...subA,
        reviewNotes: [{ reviewer: { osuId: 300, username: 'HelperReviewer', avatar: '' }, vote: 'approve', note: '', updatedAt: 2 }],
      });
    });
    await act(async () => { resolveRefresh(initial); });

    let opts = flatten(lastTree).filter((n) => n.type === 'option').map((n) => textOf(n));
    expect(opts).toEqual(['全部 (2)', '未审核 (1)', '我已通过 (1)', '我未通过 (0)', '我的投稿']);

    await act(async () => {
      (btnIn(findCard('Card B'), 'hsb-eqp-footer-note-btn').props.onClick as () => void)();
    });
    await act(async () => {
      (btnIn(findCard('Card B'), 'hsb-eqp-save-btn').props.onClick as () => void)();
    });
    opts = flatten(lastTree).filter((n) => n.type === 'option').map((n) => textOf(n));
    expect(opts).toEqual(['全部 (2)', '未审核 (0)', '我已通过 (1)', '我未通过 (1)', '我的投稿']);
  });

  it('keeps final status filter for non-reviewers', async () => {
    mocks.store.user = { osu_id: 500, username: 'Viewer', avatar: '' };
    mocks.fetchEventPostDetailApi.mockResolvedValueOnce(
      makeDetail(
        'post-viewer',
        { all: 3, pending: 1, approved: 1, rejected: 1 },
        [{ ...makeSubmission('sub-1', 'approved'), title: 'Public Chart', canReview: false, canFinalize: false }],
        { isAdmin: false, isLead: false, isReviewer: false, canReview: false, canFinalize: false },
      ),
    );
    await act(async () => {
      root.render(
        createElement(PanelCapture, {
          visible: true,
          mountRequest: {
            source: { kind: 'event_review', postId: 'post-viewer', submissionId: 'sub-1', accountId: 500 },
            serial: 1,
            beatmap: null,
          },
          onLoadLink: vi.fn(),
          onLoadOsz: vi.fn(),
        }),
      );
    });
    const select = flatten(lastTree).find((n) => String(n.props.className ?? '') === 'hsb-eqp-select')!;
    expect(select.props['aria-label']).toBe('筛选审核状态');
    expect(flatten(lastTree).filter((n) => n.type === 'option').map((n) => textOf(n))).toEqual([
      '全部 (3)',
      '待审核 (1)',
      '已通过 (1)',
      '未通过 (1)',
      '我的投稿',
    ]);
  });

  it('ignores stale personal vote response after switching postId and falls back when server counts are absent', async () => {
    mocks.store.user = { osu_id: 300, username: 'HelperReviewer', avatar: '' };
    const subA: EventReviewSubmission = {
      ...makeSubmission('sub-shared', 'pending'),
      title: 'PostA Chart',
      canFinalize: false,
      reviewNotes: [],
    };
    const subB: EventReviewSubmission = {
      ...makeSubmission('sub-shared', 'pending'),
      title: 'PostB Chart',
      canFinalize: false,
      reviewNotes: [
        { reviewer: { osuId: 300, username: 'HelperReviewer', avatar: '' }, vote: 'reject', note: 'x', updatedAt: 1 },
      ],
    };
    const subB2: EventReviewSubmission = {
      ...makeSubmission('sub-b2', 'pending'),
      title: 'PostB2 Chart',
      canFinalize: false,
      reviewNotes: [],
    };
    mocks.fetchEventPostDetailApi
      .mockResolvedValueOnce(
        makeDetail(
          'post-a',
          { all: 10, pending: 10, approved: 0, rejected: 0, myPending: 10, myApproved: 0, myRejected: 0 },
          [subA],
          { isAdmin: false, isLead: false, isReviewer: true, canReview: true, canFinalize: false },
        ),
      )
      .mockResolvedValueOnce(
        makeDetail(
          'post-b',
          { all: 2, pending: 2, approved: 0, rejected: 0 },
          [subB, subB2],
          { isAdmin: false, isLead: false, isReviewer: true, canReview: true, canFinalize: false },
        ),
      );

    let resolveVote!: (value: EventReviewSubmission) => void;
    mocks.reviewEventSubmissionApi.mockReturnValueOnce(
      new Promise<EventReviewSubmission>((resolve) => {
        resolveVote = resolve;
      }),
    );

    const renderWith = (postId: string, serial: number) =>
      act(async () => {
        root.render(
          createElement(PanelCapture, {
            visible: true,
            mountRequest: {
              source: { kind: 'event_review', postId, submissionId: 'sub-shared', accountId: 300 },
              serial,
              beatmap: null,
            },
            onLoadLink: vi.fn(),
            onLoadOsz: vi.fn(),
          }),
        );
      });

    await renderWith('post-a', 1);
    const approveVoteBtn = flatten(lastTree).find(
      (n) => n.type === 'button' && String(n.props.className ?? '').includes('is-vote-approve'),
    );
    await act(async () => {
      (approveVoteBtn!.props.onClick as () => void)();
    });

    await renderWith('post-b', 2);
    await act(async () => {
      resolveVote({
        ...subA,
        reviewNotes: [
          { reviewer: { osuId: 300, username: 'HelperReviewer', avatar: '' }, vote: 'approve', note: '', updatedAt: 2 },
        ],
      });
    });

    const optionTexts = flatten(lastTree)
      .filter((n) => n.type === 'option')
      .map((n) => textOf(n));
    expect(optionTexts).toEqual([
      '全部 (2)',
      '未审核 (1)',
      '我已通过 (0)',
      '我未通过 (1)',
      '我的投稿',
    ]);
  });

  it('keeps final status filter for lead/admin reviewers', async () => {
    const sub1: EventReviewSubmission = {
      ...makeSubmission('sub-1', 'approved'),
      title: 'LeadApproved Chart',
      reviewNotes: [
        { reviewer: { osuId: 100, username: 'LeadReviewer', avatar: '' }, vote: 'reject', note: '', updatedAt: 1 },
      ],
    };
    mocks.fetchEventPostDetailApi.mockResolvedValueOnce(
      makeDetail(
        'post-lead',
        { all: 5, pending: 2, approved: 2, rejected: 1, myPending: 4, myApproved: 0, myRejected: 1 },
        [sub1],
        { isAdmin: false, isLead: true, isReviewer: true, canReview: true, canFinalize: true },
      ),
    );

    await act(async () => {
      root.render(
        createElement(PanelCapture, {
          visible: true,
          mountRequest: {
            source: { kind: 'event_review', postId: 'post-lead', submissionId: 'sub-1', accountId: 100 },
            serial: 1,
            beatmap: null,
          },
          onLoadLink: vi.fn(),
          onLoadOsz: vi.fn(),
        }),
      );
    });

    const select = flatten(lastTree).find((n) => String(n.props.className ?? '') === 'hsb-eqp-select')!;
    expect(select.props['aria-label']).toBe('筛选审核状态');
    const optionTexts = flatten(lastTree)
      .filter((n) => n.type === 'option')
      .map((n) => textOf(n));
    expect(optionTexts).toEqual([
      '全部 (5)',
      '待审核 (2)',
      '已通过 (2)',
      '未通过 (1)',
      '我的投稿',
    ]);

    await act(async () => {
      (select.props.onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'approved' },
      });
    });
    expect(textOf(lastTree)).toContain('LeadApproved Chart');
  });
});
