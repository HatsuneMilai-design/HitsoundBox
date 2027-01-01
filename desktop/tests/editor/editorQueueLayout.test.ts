import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorQueueCard } from '@/editor/EditorQueueCard';
import { EditorQueuePanel, type EditorQueuePanelProps } from '@/editor/EditorQueuePanel';
import type { EventPostDetailResponse, EventReviewSubmission } from '@/lib/eventPostsApi';

const mocks = vi.hoisted(() => ({
  store: {
    user: { osu_id: 100, username: 'Reviewer', avatar: '' } as { osu_id: number; username: string; avatar: string } | null,
  },
  fetchEventPostDetailApi: vi.fn(),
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
  reviewEventSubmissionApi: vi.fn(),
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
  if (node.type === EditorQueueCard) {
    return [node, ...flatten((node.type as (props: unknown) => ReactNode)(node.props))];
  }
  return [node, ...flatten(node.props.children as ReactNode)];
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement<Record<string, unknown>>(node)) return textOf(node.props.children as ReactNode);
  return '';
}

function hasClass(el: ReactElement<Record<string, unknown>>, cls: string): boolean {
  const raw = typeof el.props.className === 'string' ? el.props.className : '';
  return raw.split(/\s+/).includes(cls);
}

function makeSubmission(id: string, canFinalize: boolean): EventReviewSubmission {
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
    status: 'pending',
    reviewedAt: null,
    createdAt: 1,
    updatedAt: 1,
    qqNumber: null,
    submitter: { osuId: 200, username: 'LongSubmitterName', avatar: '' },
    reviewer: null,
    isMine: false,
    canWithdraw: false,
    canReview: true,
    canFinalize,
    voteCounts: { approve: 0, reject: 0 },
  };
}

function makeDetail(postId: string, canFinalize: boolean, submissions: EventReviewSubmission[]): EventPostDetailResponse {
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
      counts: { all: 20, pending: 10, approved: 5, rejected: 5 },
      viewer: {
        isAdmin: canFinalize,
        isReviewer: true,
        canReview: true,
        canFinalize,
        myActiveCount: 0,
      },
    },
  };
}

function extractBlock(css: string, header: string): string {
  const idx = css.indexOf(header);
  if (idx === -1) return '';
  const openIdx = header.endsWith('{') ? idx + header.length - 1 : css.indexOf('{', idx + header.length);
  if (openIdx === -1) return '';
  let depth = 0;
  for (let i = openIdx; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openIdx + 1, i);
    }
  }
  return '';
}

describe('EditorQueuePanel responsive layout guards (desktop)', () => {
  const sharedCssPath = path.resolve(process.cwd(), '../packages/shared/src/editor/EditorQueuePanel.css');
  const desktopCssPath = path.resolve(process.cwd(), 'src/editor/EditorQueuePanel.css');
  const webCssPath = path.resolve(process.cwd(), '../web/src/editor/EditorQueuePanel.css');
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

  it('defines container queries, single icon-btn rule, wrap guards, and dual-end CSS parity', () => {
    const desktopCss = readFileSync(sharedCssPath, 'utf8').replace(/\r\n/g, '\n');
    const desktopEntryCss = readFileSync(desktopCssPath, 'utf8').replace(/\r\n/g, '\n');
    const webEntryCss = readFileSync(webCssPath, 'utf8').replace(/\r\n/g, '\n');

    expect(desktopEntryCss).toBe(webEntryCss);
    expect(desktopEntryCss.trim()).toBe("@import '../../../packages/shared/src/editor/EditorQueuePanel.css';");
    expect(desktopCss).toContain('container: hsb-eqp / inline-size;');
    expect(desktopCss).toContain('container: hsb-eqp-card / inline-size;');
    expect(desktopCss).toContain('container: hsb-eqp-review / inline-size;');

    const iconBtnBaseMatches = desktopCss.match(/^\.hsb-eqp-icon-btn\s*\{/gm) ?? [];
    expect(iconBtnBaseMatches).toHaveLength(1);
    const iconBtnBlock = extractBlock(desktopCss, '.hsb-eqp-icon-btn {');
    expect(iconBtnBlock).toMatch(/width:\s*24px;/);
    expect(iconBtnBlock).toMatch(/height:\s*24px;/);

    const loadMoreBlock = extractBlock(desktopCss, '.hsb-eqp-load-more-btn {');
    expect(loadMoreBlock).toMatch(/width:\s*100%;/);

    expect(extractBlock(desktopCss, '.hsb-eqp-card-sub {')).toMatch(/flex-wrap:\s*wrap;/);
    expect(extractBlock(desktopCss, '.hsb-eqp-seg {')).toMatch(/minmax\(0,\s*1fr\)/);

    const panelQueryBlock = extractBlock(desktopCss, '@container hsb-eqp (max-width: 245px)');
    expect(panelQueryBlock).toMatch(/\.hsb-eqp-header\s*\{[^}]*padding:\s*6px\s+8px;/);
    expect(panelQueryBlock).toMatch(/\.hsb-eqp-header\s+\.hsb-eqp-title-wrap\s*\{[^}]*flex:\s*1\s+1\s+44px;/);
    expect(panelQueryBlock).toMatch(/\.hsb-eqp-queue-item\s*\{[^}]*flex-wrap:\s*wrap;/);

    const cardQueryBlock = extractBlock(desktopCss, '@container hsb-eqp-card (max-width: 240px)');
    expect(cardQueryBlock).toMatch(/\.hsb-eqp-card-body\s*\{[^}]*display:\s*grid;/);
    expect(cardQueryBlock).toMatch(/\.hsb-eqp-card-footer,\s*\.hsb-eqp-card-actions\s*\{[^}]*display:\s*contents;/);
    expect(cardQueryBlock).toMatch(/\.hsb-eqp-status-dot\s*\{[^}]*display:\s*inline-flex;/);
    expect(cardQueryBlock).toMatch(/\.hsb-eqp-status-compact\s+\.hsb-eqp-vote-pills[\s\S]*?right:\s*62px;/);
    expect(cardQueryBlock).toMatch(/\.hsb-eqp-status-compact:focus-within\s+\.hsb-eqp-vote-pills/);

    const reviewQueryBlock = extractBlock(desktopCss, '@container hsb-eqp-review (max-width: 255px)');
    expect(reviewQueryBlock).toMatch(/\.hsb-eqp-review-inner\s*\{[^}]*padding:\s*8px;/);
    expect(reviewQueryBlock).toMatch(/\.hsb-eqp-float-ctrl-row\s*\{[^}]*flex-direction:\s*column;/);
    expect(reviewQueryBlock).not.toMatch(/\.hsb-eqp-docked-review\s*[,{]/);
    expect(reviewQueryBlock).not.toMatch(/\.hsb-eqp-floating-body\s*[,{]/);

    const desktopTsx = readFileSync(path.resolve(process.cwd(), 'src/editor/EditorQueuePanel.tsx'), 'utf8').replace(/\r\n/g, '\n');
    const webTsx = readFileSync(path.resolve(process.cwd(), '../web/src/editor/EditorQueuePanel.tsx'), 'utf8').replace(/\r\n/g, '\n');
    expect(desktopTsx).toBe(webTsx);
  });

  it('renders styled load-more button and full Chinese finalize labels with note toggle', async () => {
    mocks.fetchEventPostDetailApi.mockResolvedValueOnce(
      makeDetail('post-lead', true, [makeSubmission('sub-1', true)]),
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

    const nodes = flatten(lastTree);
    const headerNode = nodes.find((el) => el.type === 'div' && hasClass(el, 'hsb-eqp-header'));
    const bodyNode = nodes.find((el) => el.type === 'div' && hasClass(el, 'hsb-eqp-body'));
    const headerLoadMore = headerNode
      ? flatten(headerNode).find((el) => el.type === 'button' && hasClass(el, 'hsb-eqp-load-more-btn'))
      : undefined;
    const bodyLoadMore = bodyNode
      ? flatten(bodyNode).find((el) => el.type === 'button' && hasClass(el, 'hsb-eqp-load-more-btn'))
      : undefined;
    expect(headerLoadMore).toBeUndefined();
    expect(bodyLoadMore && textOf(bodyLoadMore)).toBe('加载更多投稿');

    const pillTexts = nodes
      .filter((el) => el.type === 'button' && hasClass(el, 'hsb-eqp-vote-pill-btn'))
      .map((el) => textOf(el).trim());
    expect(pillTexts).toEqual(['待审核', '已通过', '未通过']);

    const noteBtn = nodes.find((el) => el.type === 'button' && hasClass(el, 'hsb-eqp-footer-note-btn'));
    expect(noteBtn).toBeTruthy();
  });

  it('renders full Chinese reviewer vote labels with note toggle', async () => {
    mocks.fetchEventPostDetailApi.mockResolvedValueOnce(
      makeDetail('post-rev', false, [makeSubmission('sub-2', false)]),
    );

    await act(async () => {
      root.render(
        createElement(PanelCapture, {
          visible: true,
          mountRequest: {
            source: { kind: 'event_review', postId: 'post-rev', submissionId: 'sub-2', accountId: 100 },
            serial: 1,
            beatmap: null,
          },
          onLoadLink: vi.fn(),
          onLoadOsz: vi.fn(),
        }),
      );
    });

    const nodes = flatten(lastTree);
    const pillTexts = nodes
      .filter((el) => el.type === 'button' && hasClass(el, 'hsb-eqp-vote-pill-btn'))
      .map((el) => textOf(el).trim());
    expect(pillTexts).toEqual(['仅评语', '通过', '未通过']);

    const noteBtn = nodes.find((el) => el.type === 'button' && hasClass(el, 'hsb-eqp-footer-note-btn'));
    expect(noteBtn).toBeTruthy();
  });
});
