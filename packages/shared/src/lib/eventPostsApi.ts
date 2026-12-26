/**
 * eventPostsApi.ts — 活动动态（新闻 / 论坛文章、图片上传、评论区、按文章挂载的谱面审核模块）前端 API 封装。
 * 双端（web / desktop）保持一致。
 */

import type { EventFormAnswers } from './eventFormSchema';
import type {
  NewcomerEventConfig,
  NewcomerEventDetailResponse,
  NewcomerEventReviewer,
  NewcomerEventReviewerRole,
  NewcomerEventReviewNote,
  NewcomerEventReviewVote,
  NewcomerEventSubmission,
  NewcomerEventSubmissionStatus,
  SaveNewcomerEventConfigInput,
} from './newcomerEventApi';

export type EventPostCategory = 'announcement' | 'event' | 'guide' | 'news';
export type EventPostFeatureType = 'none' | 'beatmap_review';

export const EVENT_POST_CATEGORIES: readonly { id: EventPostCategory; label: string }[] = [
  { id: 'announcement', label: '公告' },
  { id: 'event', label: '活动' },
  { id: 'guide', label: '教程' },
  { id: 'news', label: '新闻' },
];

export const EVENT_POST_CATEGORY_LABELS: Record<EventPostCategory, string> = {
  announcement: '公告',
  event: '活动',
  guide: '教程',
  news: '新闻',
};

export const EVENT_POST_FEATURE_LABELS: Record<EventPostFeatureType, string> = {
  none: '普通文章（无附加功能）',
  beatmap_review: '谱面审核投稿活动',
};

export const EVENT_MEDIA_MAX_BYTES = 10 * 1024 * 1024;
export const EVENT_POST_OSZ_MAX_BYTES = 50 * 1024 * 1024;

export interface EventPostAuthor {
  osuId: number;
  username: string;
  avatar: string;
}

export interface EventPostReviewSummary {
  isOpen: boolean;
  deadlineAt: number | null;
  qqGroup: string;
  submissionCount: number;
  hasBeatmap?: boolean;
  enableReview?: boolean;
}

export interface EventPostSummary {
  id: string;
  title: string;
  excerpt: string;
  category: EventPostCategory;
  featureType: EventPostFeatureType;
  pinned: boolean;
  pinOrder: number;
  coverImage: string | null;
  author: EventPostAuthor;
  publishedAt: number;
  createdAt: number;
  updatedAt: number;
  commentCount: number;
  reviewSummary: EventPostReviewSummary | null;
}

export interface EventPostDetail extends EventPostSummary {
  editToken?: string | null;
  body: string;
  canEdit: boolean;
  canDelete: boolean;
}

export interface EventPostComment {
  id: string;
  postId: string;
  parentId: string | null;
  body: string;
  createdAt: number;
  author: EventPostAuthor;
  canDelete: boolean;
}

export type EventReviewConfig = NewcomerEventConfig;
export type EventReviewReviewer = NewcomerEventReviewer;
export type EventReviewReviewerRole = NewcomerEventReviewerRole;
export type EventReviewSubmissionNote = NewcomerEventReviewNote;
export type EventReviewSubmission = NewcomerEventSubmission;
export type EventReviewSubmissionStatus = NewcomerEventSubmissionStatus;
export type EventReviewVote = NewcomerEventReviewVote;
export type EventReviewDetailResponse = NewcomerEventDetailResponse;
export type SaveEventReviewConfigInput = SaveNewcomerEventConfigInput;

export interface EventPostsListResponse {
  posts: EventPostSummary[];
  total: number;
  viewer: {
    isAdmin: boolean;
  };
}

export interface EventPostDetailResponse {
  commentsNextCursor?: string | null;
  post: EventPostDetail;
  review: EventReviewDetailResponse | null;
  comments: EventPostComment[];
}

export interface CreateEventPostInput {
  title: string;
  body: string;
  category: EventPostCategory;
  featureType: EventPostFeatureType;
  pinned: boolean;
  pinOrder?: number;
  coverImage?: string | null;
  publishedAt?: number | null;
  notifyUsers?: boolean;
  reviewConfig?: Partial<SaveEventReviewConfigInput>;
}

export interface UpdateEventPostInput {
  editToken?: string | null;
  title?: string;
  body?: string;
  category?: EventPostCategory;
  featureType?: EventPostFeatureType;
  pinned?: boolean;
  pinOrder?: number;
  coverImage?: string | null;
  publishedAt?: number | null;
  reviewConfig?: Partial<SaveEventReviewConfigInput>;
}

export interface UploadedEventMedia {
  url: string;
  key: string;
  contentType: string;
  size: number;
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

export async function fetchEventPostsApi(params?: {
  category?: EventPostCategory | 'all';
  q?: string;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}): Promise<EventPostsListResponse> {
  const sp = new URLSearchParams();
  if (params?.category && params.category !== 'all') sp.set('category', params.category);
  if (params?.q?.trim()) sp.set('q', params.q.trim());
  if (params?.limit != null) sp.set('limit', String(params.limit));
  if (params?.offset != null) sp.set('offset', String(params.offset));
  const qs = sp.toString();
  const res = await fetch(`/api/events/posts${qs ? `?${qs}` : ''}`, {
    credentials: 'include',
    signal: params?.signal,
  });
  return parseJsonOrThrow<EventPostsListResponse>(res);
}

export function safeIsoDate(ts: number): string | undefined {
  const date = new Date(ts);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

export async function fetchEventTimeline(params: { category?: EventPostCategory | 'all'; q?: string; signal?: AbortSignal }) {
  const posts = new Map<string, EventPostSummary>();
  for (let offset = 0; offset < 500;) {
    const page = await fetchEventPostsApi({ ...params, offset, limit: 50 });
    for (const post of page.posts) posts.set(post.id, post);
    offset += page.posts.length;
    if (!page.posts.length || offset >= page.total) break;
  }
  return [...posts.values()];
}

export async function fetchEventPostDetailApi(
  postId: string,
  signal?: AbortSignal,
  paging?: { commentsCursor?: string; reviewCursor?: string },
): Promise<EventPostDetailResponse | null> {
  const query = paging && new URLSearchParams(paging).toString();
  const res = await fetch(`/api/events/posts/${encodeURIComponent(postId)}${query ? "?" + query : ""}`, {
    credentials: 'include',
    signal,
  });
  if (res.status === 404) return null;
  return parseJsonOrThrow<EventPostDetailResponse>(res);
}

export async function fetchEventCommentsPage(postId: string, cursor: string, signal?: AbortSignal) {
  const res = await fetch(`/api/events/posts/${encodeURIComponent(postId)}/comments?${new URLSearchParams({commentsCursor:cursor})}`, { credentials: 'include', signal });
  return parseJsonOrThrow<Pick<EventPostDetailResponse,'comments'|'commentsNextCursor'>>(res);
}

export async function fetchEventReviewsPage(postId: string, cursor: string, signal?: AbortSignal) {
  const res = await fetch(`/api/events/posts/${encodeURIComponent(postId)}/review?${new URLSearchParams({reviewCursor:cursor})}`, { credentials: 'include', signal });
  return parseJsonOrThrow<EventReviewDetailResponse>(res);
}

export async function createEventPostApi(input: CreateEventPostInput): Promise<EventPostDetail> {
  const res = await fetch('/api/events/posts', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await parseJsonOrThrow<{ post: EventPostDetail }>(res);
  return data.post;
}

export async function updateEventPostApi(
  postId: string,
  input: UpdateEventPostInput,
): Promise<EventPostDetail> {
  const res = await fetch(`/api/events/posts/${encodeURIComponent(postId)}`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await parseJsonOrThrow<{ post: EventPostDetail }>(res);
  return data.post;
}

export async function deleteEventPostApi(postId: string): Promise<void> {
  const res = await fetch(`/api/events/posts/${encodeURIComponent(postId)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  await parseJsonOrThrow<{ ok: boolean }>(res);
}

export async function uploadEventMediaApi(file: File): Promise<UploadedEventMedia> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch('/api/events/media', {
    method: 'POST',
    credentials: 'include',
    body: form,
  });
  return parseJsonOrThrow<UploadedEventMedia>(res);
}

export async function postEventCommentApi(
  postId: string,
  input: { body: string; parentId?: string | null },
): Promise<EventPostComment> {
  const res = await fetch(`/api/events/posts/${encodeURIComponent(postId)}/comments`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await parseJsonOrThrow<{ comment: EventPostComment }>(res);
  return data.comment;
}

export async function deleteEventCommentApi(postId: string, commentId: string): Promise<void> {
  const res = await fetch(
    `/api/events/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`,
    {
      method: 'DELETE',
      credentials: 'include',
    },
  );
  await parseJsonOrThrow<{ ok: boolean }>(res);
}

// ── Per-post Beatmap Review Module endpoints ──

export async function saveEventReviewConfigApi(
  postId: string,
  input: SaveEventReviewConfigInput,
): Promise<EventReviewConfig> {
  const res = await fetch(`/api/events/posts/${encodeURIComponent(postId)}/review/config`, {
    method: 'PUT',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await parseJsonOrThrow<{ config: EventReviewConfig }>(res);
  return data.config;
}

export async function addEventReviewReviewerApi(
  postId: string,
  osuId: number,
  role?: EventReviewReviewerRole,
): Promise<EventReviewReviewer[]> {
  const res = await fetch(`/api/events/posts/${encodeURIComponent(postId)}/review/reviewers`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ osuId, ...(role ? { role } : {}) }),
  });
  const data = await parseJsonOrThrow<{ reviewers: EventReviewReviewer[] }>(res);
  return data.reviewers;
}

export async function updateEventReviewReviewerRoleApi(
  postId: string,
  osuId: number,
  role: EventReviewReviewerRole,
): Promise<EventReviewReviewer[]> {
  const res = await fetch(
    `/api/events/posts/${encodeURIComponent(postId)}/review/reviewers/${encodeURIComponent(String(osuId))}`,
    {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role }),
    },
  );
  const data = await parseJsonOrThrow<{ reviewers: EventReviewReviewer[] }>(res);
  return data.reviewers;
}

export async function removeEventReviewReviewerApi(
  postId: string,
  osuId: number,
): Promise<EventReviewReviewer[]> {
  const res = await fetch(
    `/api/events/posts/${encodeURIComponent(postId)}/review/reviewers/${encodeURIComponent(String(osuId))}`,
    {
      method: 'DELETE',
      credentials: 'include',
    },
  );
  const data = await parseJsonOrThrow<{ reviewers: EventReviewReviewer[] }>(res);
  return data.reviewers;
}

export async function submitEventReviewLinkApi(
  postId: string,
  input: { osuUrl: string; qqNumber?: string; note?: string; formAnswers?: EventFormAnswers },
): Promise<EventReviewSubmission> {
  const res = await fetch(`/api/events/posts/${encodeURIComponent(postId)}/review/submissions`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceType: 'link', ...input, qqNumber: input.qqNumber ?? '' }),
  });
  const data = await parseJsonOrThrow<{ submission: EventReviewSubmission }>(res);
  return data.submission;
}

export async function submitEventReviewOszApi(
  postId: string,
  input: { file: File; qqNumber?: string; note?: string; formAnswers?: EventFormAnswers },
): Promise<EventReviewSubmission> {
  const form = new FormData();
  form.append('file', input.file);
  form.append('qqNumber', input.qqNumber ?? '');
  if (input.note) form.append('note', input.note);
  if (input.formAnswers) form.append('formAnswers', JSON.stringify(input.formAnswers));
  const res = await fetch(`/api/events/posts/${encodeURIComponent(postId)}/review/submissions`, {
    method: 'POST',
    credentials: 'include',
    body: form,
  });
  const data = await parseJsonOrThrow<{ submission: EventReviewSubmission }>(res);
  return data.submission;
}

export async function submitEventFormApi(
  postId: string,
  input: { formAnswers: EventFormAnswers; note?: string },
): Promise<EventReviewSubmission> {
  const res = await fetch(`/api/events/posts/${encodeURIComponent(postId)}/review/submissions`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sourceType: 'form',
      formAnswers: input.formAnswers,
      ...(input.note ? { note: input.note } : {}),
    }),
  });
  const data = await parseJsonOrThrow<{ submission: EventReviewSubmission }>(res);
  return data.submission;
}

export async function reviewEventSubmissionApi(
  postId: string,
  submissionId: string,
  input: { status?: EventReviewSubmissionStatus; vote?: EventReviewVote; reviewNote?: string },
): Promise<EventReviewSubmission> {
  const res = await fetch(
    `/api/events/posts/${encodeURIComponent(postId)}/review/submissions/${encodeURIComponent(submissionId)}`,
    {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  const data = await parseJsonOrThrow<{ submission: EventReviewSubmission }>(res);
  return data.submission;
}

export async function deleteEventSubmissionApi(postId: string, submissionId: string): Promise<void> {
  const res = await fetch(
    `/api/events/posts/${encodeURIComponent(postId)}/review/submissions/${encodeURIComponent(submissionId)}`,
    {
      method: 'DELETE',
      credentials: 'include',
    },
  );
  await parseJsonOrThrow<{ ok: boolean }>(res);
}

export function eventSubmissionOszUrl(postId: string, submissionId: string): string {
  return `/api/events/posts/${encodeURIComponent(postId)}/review/submissions/${encodeURIComponent(submissionId)}/osz`;
}

export interface ManageableEventReviewSummary {
  postId: string;
  title: string;
  isOpen: boolean;
  deadlineAt: number | null;
  updatedAt: number;
  pendingCount: number;
  approvedCount: number;
  rejectedCount: number;
  totalCount: number;
  canReview: boolean;
}

export async function fetchManageableEventReviewsApi(
  signal?: AbortSignal,
): Promise<ManageableEventReviewSummary[]> {
  const res = await fetch('/api/events/manageable-reviews', {
    credentials: 'include',
    signal,
  });
  const data = await parseJsonOrThrow<{ events: ManageableEventReviewSummary[] }>(res);
  return data.events;
}
