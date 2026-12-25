import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorQueuePanel, type EditorQueuePanelProps } from '@/editor/EditorQueuePanel';
import type { EventPostDetailResponse, EventReviewSubmission } from '@/lib/eventPostsApi';

const mocks = vi.hoisted(() => ({
  store: {
    user: { osu_id: 100, username: 'LeadReviewer', avatar: '' } as { osu_id: number; username: string; avatar: string } | null,
  },
  fetchEventPostDetailApi: vi.fn(),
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
  fetchEventReviewsPage: vi.fn(),
  fetchManageableEventReviewsApi: mocks.fetchManageableEventReviewsApi,
  reviewEventSubmissionApi: mocks.reviewEventSubmissionApi,
}));
vi.mock('@/lib/modQueueApi', () => ({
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
  return [node, ...flatten(node.props.children as ReactNode)];
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement<Record<string, unknown>>(node)) return textOf(node.props.children as ReactNode);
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
    mocks.reviewEventSubmissionApi.mockReset();
    mocks.fetchMyModQueueApi.mockResolvedValue(null);
    mocks.fetchManageableEventReviewsApi.mockResolvedValue([]);
    const container = {
      nodeType: 1,
      tagName: 'DIV',
      addEventListener: vi.fn(),
      ownerDocument: { addEventListener: vi.fn() },
    } as unknown as HTMLDivElement;
    root = createRoot(container);
  });

  afterEach(async () => {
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
});
