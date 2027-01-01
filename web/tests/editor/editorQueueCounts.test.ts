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
}));

vi.mock('@/store', () => ({
  useStore: (select: (s: typeof mocks.store) => unknown) => select(mocks.store),
}));
vi.mock('@/lib/siteEvents', () => ({ useActivePageRefresh: vi.fn() }));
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
  counts: { all: number; pending: number; approved: number; rejected: number },
  submissions: EventReviewSubmission[],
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
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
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
});
