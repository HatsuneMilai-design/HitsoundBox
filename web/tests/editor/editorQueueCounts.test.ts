// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorQueuePanel } from '@/editor/EditorQueuePanel';
import { matchesQueueSubmissionSearch } from '@/lib/editorQueueContext';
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
vi.mock('@/components/events/EventMarkdownEditor', () => ({
  default: () => null,
}));
vi.mock('@/components/ui/app-select', () => ({
  AppSelect: ({ children, value, onChange, ...rest }: Record<string, unknown>) =>
    createElement('select', { value, onChange, ...rest }, children as never),
}));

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

describe('EditorQueuePanel paginated event counts and postId guard', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    localStorage.clear();
    mocks.fetchEventPostDetailApi.mockReset();
    mocks.fetchEventReviewsPage.mockReset();
    mocks.reviewEventSubmissionApi.mockReset();
    mocks.fetchMyModQueueApi.mockResolvedValue(null);
    mocks.fetchManageableEventReviewsApi.mockResolvedValue([]);
    mocks.useActivePageRefresh.mockReset();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    mocks.store.user = { osu_id: 100, username: 'LeadReviewer', avatar: '' };
    await act(async () => root.unmount());
    container.remove();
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
        createElement(EditorQueuePanel, {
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

    const approveBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.className.includes('is-approved'),
    );
    expect(approveBtn).toBeTruthy();

    await act(async () => {
      approveBtn!.click();
    });

    const filterText = container.querySelector('.hsb-eqp-toolbar')?.textContent ?? '';
    expect(filterText).toContain('全部 (45)');
    expect(filterText).toContain('待审核 (19)');
    expect(filterText).toContain('已通过 (16)');
    expect(filterText).toContain('未通过 (10)');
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
          createElement(EditorQueuePanel, {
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
    const approveBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.className.includes('is-approved'),
    );
    await act(async () => {
      approveBtn!.click();
    });

    // Switch to post-b while post-a status update is still in flight
    await renderWith('post-b', 2);

    // Now post-a's response finishes late
    await act(async () => {
      resolveStatus({ ...subA, status: 'approved' });
    });

    const filterText = container.querySelector('.hsb-eqp-toolbar')?.textContent ?? '';
    expect(filterText).toContain('全部 (12)');
    expect(filterText).toContain('待审核 (7)');
    expect(filterText).toContain('已通过 (3)');
    expect(filterText).toContain('未通过 (2)');
  });

  it('matches submissions by song, artist, difficulty, mapper, filename, username, and IDs with AND tokens', () => {
    const sub = {
      id: 'sub-xyz-99',
      title: 'Paranoid Lost',
      artist: 'Halozy',
      mapper: 'Asteroian',
      difficulty: 'Reminiscence of Fall',
      oszFilename: 'paranoid_pack.osz',
      beatmapId: 456789,
      beatmapsetId: 123456,
      submitter: { osuId: 987654, username: 'CoolUser' },
    };
    expect(matchesQueueSubmissionSearch(sub, '')).toBe(true);
    expect(matchesQueueSubmissionSearch(sub, 'paranoid')).toBe(true);
    expect(matchesQueueSubmissionSearch(sub, 'halozy fall')).toBe(true);
    expect(matchesQueueSubmissionSearch(sub, 'cooluser')).toBe(true);
    expect(matchesQueueSubmissionSearch(sub, 'asteroian')).toBe(true);
    expect(matchesQueueSubmissionSearch(sub, 'paranoid_pack')).toBe(true);
    expect(matchesQueueSubmissionSearch(sub, '987654')).toBe(true);
    expect(matchesQueueSubmissionSearch(sub, '456789')).toBe(true);
    expect(matchesQueueSubmissionSearch(sub, '123456')).toBe(true);
    expect(matchesQueueSubmissionSearch(sub, 'sub-xyz-99')).toBe(true);
    expect(matchesQueueSubmissionSearch(sub, 'paranoid 987654')).toBe(true);
    expect(matchesQueueSubmissionSearch(sub, 'paranoid 111111')).toBe(false);
  });

  it('filters cards, auto-loads next page during search, clears via button/Escape, and renders compact status dot', async () => {
    vi.useFakeTimers();
    try {
      const sub1: EventReviewSubmission = {
        ...makeSubmission('sub-1', 'pending'),
        title: 'Alpha Song',
        submitter: { osuId: 201, username: 'Alice', avatar: '' },
      };
      const sub2: EventReviewSubmission = {
        ...makeSubmission('sub-2', 'approved'),
        title: 'Beta Target',
        submitter: { osuId: 202, username: 'Bob', avatar: '' },
      };
      mocks.fetchEventPostDetailApi.mockResolvedValueOnce(
        makeDetail('post-search', { all: 2, pending: 1, approved: 1, rejected: 0 }, [sub1]),
      );
      mocks.fetchEventReviewsPage.mockResolvedValueOnce({
        ...makeDetail('post-search', { all: 2, pending: 1, approved: 1, rejected: 0 }, [sub2]).review,
        nextCursor: null,
      });

      await act(async () => {
        root.render(
          createElement(EditorQueuePanel, {
            visible: true,
            mountRequest: {
              source: { kind: 'event_review', postId: 'post-search', submissionId: 'sub-1', accountId: 100 },
              serial: 1,
              beatmap: null,
            },
            onLoadLink: vi.fn(),
            onLoadOsz: vi.fn(),
          }),
        );
      });

      const dot = container.querySelector('.hsb-eqp-status-dot');
      expect(dot).toBeTruthy();
      expect(dot?.className).toContain('is-pending');
      expect(dot?.getAttribute('aria-label')).toBe('最终审核状态：待审核');

      const input = container.querySelector<HTMLInputElement>('.hsb-eqp-search-input')!;
      expect(input).toBeTruthy();

      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => {
        nativeSetter.call(input, 'bob');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });

      expect(container.textContent).not.toContain('Alpha Song');

      await act(async () => {
        vi.advanceTimersByTime(220);
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(mocks.fetchEventReviewsPage).toHaveBeenCalledWith('post-search', 'cursor-page-2');
      expect(container.textContent).toContain('Beta Target');

      const clearBtn = container.querySelector<HTMLButtonElement>('.hsb-eqp-search-clear')!;
      expect(clearBtn).toBeTruthy();
      await act(async () => {
        clearBtn.click();
      });
      expect(container.textContent).toContain('Alpha Song');
      expect(container.textContent).toContain('Beta Target');

      await act(async () => {
        nativeSetter.call(input, 'alpha');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(container.textContent).not.toContain('Beta Target');

      await act(async () => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(input.value).toBe('');
      expect(container.textContent).toContain('Beta Target');
    } finally {
      vi.useRealTimers();
    }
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
        createElement(EditorQueuePanel, {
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

    const select = container.querySelector<HTMLSelectElement>('select.hsb-eqp-select')!;
    expect(select.getAttribute('aria-label')).toBe('筛选个人审核状态');
    const optionTexts = Array.from(select.querySelectorAll('option')).map((o) => o.textContent);
    expect(optionTexts).toEqual([
      '全部 (40)',
      '未审核 (28)',
      '我已通过 (7)',
      '我未通过 (5)',
      '我的投稿',
    ]);

    const setFilter = async (value: string) => {
      await act(async () => {
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
    };

    await setFilter('pending');
    expect(container.textContent).toContain('Unvoted Chart');
    expect(container.textContent).toContain('CommentOnly Chart');
    expect(container.textContent).not.toContain('MyApproved Chart');
    expect(container.textContent).not.toContain('MyRejected Chart');

    await setFilter('approved');
    expect(container.textContent).toContain('MyApproved Chart');
    expect(container.textContent).not.toContain('Unvoted Chart');
    expect(container.textContent).not.toContain('CommentOnly Chart');
    expect(container.textContent).not.toContain('MyRejected Chart');

    await setFilter('rejected');
    expect(container.textContent).toContain('MyRejected Chart');
    expect(container.textContent).not.toContain('Unvoted Chart');
    expect(container.textContent).not.toContain('CommentOnly Chart');
    expect(container.textContent).not.toContain('MyApproved Chart');

    await setFilter('mine');
    expect(container.textContent).toContain('CommentOnly Chart');
    expect(container.textContent).not.toContain('Unvoted Chart');
    expect(container.textContent).not.toContain('MyApproved Chart');
    expect(container.textContent).not.toContain('MyRejected Chart');

    await setFilter('pending');
    const commentCard = Array.from(container.querySelectorAll('.hsb-eqp-card')).find((card) =>
      card.textContent?.includes('CommentOnly Chart'),
    )!;
    const approveVoteBtn = commentCard.querySelector<HTMLButtonElement>('button.is-vote-approve')!;
    expect(approveVoteBtn).toBeTruthy();
    await act(async () => {
      approveVoteBtn.click();
    });

    expect(mocks.reviewEventSubmissionApi).toHaveBeenCalledWith('post-reviewer', 'sub-comment', {
      vote: 'approve',
    });
    const updatedOptions = Array.from(select.querySelectorAll('option')).map((o) => o.textContent);
    expect(updatedOptions).toEqual([
      '全部 (40)',
      '未审核 (27)',
      '我已通过 (8)',
      '我未通过 (5)',
      '我的投稿',
    ]);
    expect(container.textContent).toContain('Unvoted Chart');
    expect(container.textContent).not.toContain('CommentOnly Chart');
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
          createElement(EditorQueuePanel, {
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

      const loadMoreBtn = container.querySelector<HTMLButtonElement>('.hsb-eqp-load-more-btn')!;
      await act(async () => { loadMoreBtn.click(); });
      const approveBtn = container.querySelector<HTMLButtonElement>('button.is-vote-approve')!;
      await act(async () => { approveBtn.click(); });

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

      const opts = Array.from(container.querySelectorAll('select.hsb-eqp-select option')).map((o) => o.textContent);
      expect(opts).toEqual(['全部 (2)', '未审核 (1)', '我已通过 (1)', '我未通过 (0)', '我的投稿']);
      expect(container.textContent).toContain('Second Chart');
      const firstCard = Array.from(container.querySelectorAll('.hsb-eqp-card')).find((c) => c.textContent?.includes('First Chart'))!;
      expect(firstCard.querySelector('button.hsb-eqp-vote-pill-btn.is-vote-approve')?.getAttribute('aria-pressed')).toBe('true');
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
        createElement(EditorQueuePanel, {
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

    const cards = Array.from(container.querySelectorAll('.hsb-eqp-card'));
    const cardA = cards.find((c) => c.textContent?.includes('Card A'))!;
    const cardB = cards.find((c) => c.textContent?.includes('Card B'))!;
    await act(async () => {
      cardA.querySelector<HTMLButtonElement>('button.is-vote-approve')!.click();
    });

    expect(cardB.querySelector<HTMLButtonElement>('button.is-vote-approve')!.disabled).toBe(true);
    await act(async () => {
      resolveVote({
        ...subA,
        reviewNotes: [{ reviewer: { osuId: 300, username: 'HelperReviewer', avatar: '' }, vote: 'approve', note: '', updatedAt: 2 }],
      });
    });
    await act(async () => { resolveRefresh(initial); });

    let opts = Array.from(container.querySelectorAll('select.hsb-eqp-select option')).map((o) => o.textContent);
    expect(opts).toEqual(['全部 (2)', '未审核 (1)', '我已通过 (1)', '我未通过 (0)', '我的投稿']);

    await act(async () => {
      cardB.querySelector<HTMLButtonElement>('.hsb-eqp-footer-note-btn')!.click();
    });
    await act(async () => {
      cardB.querySelector<HTMLButtonElement>('.hsb-eqp-save-btn')!.click();
    });
    opts = Array.from(container.querySelectorAll('select.hsb-eqp-select option')).map((o) => o.textContent);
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
        createElement(EditorQueuePanel, {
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
    const select = container.querySelector<HTMLSelectElement>('select.hsb-eqp-select')!;
    expect(select.getAttribute('aria-label')).toBe('筛选审核状态');
    expect(Array.from(select.querySelectorAll('option')).map((o) => o.textContent)).toEqual([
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
          createElement(EditorQueuePanel, {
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
    const approveVoteBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.className.includes('is-vote-approve'),
    );
    await act(async () => {
      approveVoteBtn!.click();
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

    const select = container.querySelector<HTMLSelectElement>('select.hsb-eqp-select')!;
    const optionTexts = Array.from(select.querySelectorAll('option')).map((o) => o.textContent);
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
        createElement(EditorQueuePanel, {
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

    const select = container.querySelector<HTMLSelectElement>('select.hsb-eqp-select')!;
    expect(select.getAttribute('aria-label')).toBe('筛选审核状态');
    const optionTexts = Array.from(select.querySelectorAll('option')).map((o) => o.textContent);
    expect(optionTexts).toEqual([
      '全部 (5)',
      '待审核 (2)',
      '已通过 (2)',
      '未通过 (1)',
      '我的投稿',
    ]);

    await act(async () => {
      select.value = 'approved';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(container.textContent).toContain('LeadApproved Chart');
  });
});
