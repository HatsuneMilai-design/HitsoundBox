/**
 * newcomerEventApi.ts — osu! 新人地图审核投稿活动前端 API 封装（双端共用）。
 */

import type { EventFormAnswers, EventFormSchema } from './eventFormSchema';

export interface NewcomerEventUser {
  osuId: number;
  username: string;
  avatar: string;
}

export interface NewcomerEventConfig {
  title: string;
  description: string;
  qqGroup: string;
  qqGroupNote: string;
  isOpen: boolean;
  requireQq?: boolean;
  deadlineAt: number | null;
  maxPerUser: number;
  formSchema?: EventFormSchema | null;
  updatedAt: number;
}

export type NewcomerEventReviewerRole = 'reviewer' | 'lead';

export interface NewcomerEventReviewer {
  osuId: number;
  username: string;
  avatar: string;
  role?: NewcomerEventReviewerRole;
  createdAt: number;
}

export type NewcomerEventSubmissionStatus = 'pending' | 'approved' | 'rejected';

export type NewcomerEventReviewVote = 'comment' | 'approve' | 'reject';

export interface NewcomerEventReviewNote {
  reviewer: NewcomerEventUser;
  vote?: NewcomerEventReviewVote;
  note: string;
  updatedAt: number;
}

export interface NewcomerEventSubmission {
  id: string;
  sourceType: 'link' | 'osz' | 'form';
  osuUrl: string | null;
  beatmapsetId: number | null;
  beatmapId: number | null;
  title: string | null;
  artist: string | null;
  mapper: string | null;
  difficulty: string | null;
  difficultyCount: number;
  stars: number | null;
  bpm: number | null;
  background: string | null;
  previewUrl: string | null;
  oszFilename: string | null;
  oszSize: number | null;
  oszExpiresAt: number | null;
  oszExpired: boolean;
  canAccessOsz: boolean;
  note: string;
  formAnswers?: EventFormAnswers | null;
  reviewNote: string;
  reviewNotes?: NewcomerEventReviewNote[];
  voteCounts?: { approve: number; reject: number };
  status: NewcomerEventSubmissionStatus;
  reviewedAt: number | null;
  createdAt: number;
  updatedAt: number;
  qqNumber: string | null;
  submitter: NewcomerEventUser;
  reviewer: NewcomerEventUser | null;
  isMine: boolean;
  canWithdraw: boolean;
  canReview: boolean;
  canFinalize?: boolean;
}

export interface NewcomerEventDetailResponse {
  nextCursor?: string | null;
  config: NewcomerEventConfig;
  reviewers: NewcomerEventReviewer[];
  submissions: NewcomerEventSubmission[];
  counts: {
    all: number;
    pending: number;
    approved: number;
    rejected: number;
    myPending?: number;
    myApproved?: number;
    myRejected?: number;
  };
  viewer: {
    isAdmin: boolean;
    isLead?: boolean;
    isReviewer: boolean;
    canReview: boolean;
    canFinalize?: boolean;
    canManageReviewers?: boolean;
    myActiveCount: number;
  };
}

export interface SaveNewcomerEventConfigInput {
  title: string;
  description: string;
  qqGroup: string;
  qqGroupNote: string;
  isOpen: boolean;
  requireQq?: boolean;
  deadlineAt: number | null;
  maxPerUser: number;
  formSchema?: EventFormSchema | null;
}

export const NEWCOMER_EVENT_OSZ_MAX_BYTES = 50 * 1024 * 1024;

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

export async function fetchNewcomerEventApi(): Promise<NewcomerEventDetailResponse | null> {
  const res = await fetch('/api/events/newcomer', { credentials: 'include' });
  if (res.status === 404) return null;
  return parseJsonOrThrow<NewcomerEventDetailResponse>(res);
}

export async function saveNewcomerEventConfigApi(
  input: SaveNewcomerEventConfigInput,
): Promise<NewcomerEventConfig> {
  const res = await fetch('/api/events/newcomer/config', {
    method: 'PUT',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await parseJsonOrThrow<{ config: NewcomerEventConfig }>(res);
  return data.config;
}

export async function addNewcomerEventReviewerApi(
  osuId: number,
  role?: NewcomerEventReviewerRole,
): Promise<NewcomerEventReviewer[]> {
  const res = await fetch('/api/events/newcomer/reviewers', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ osuId, ...(role ? { role } : {}) }),
  });
  const data = await parseJsonOrThrow<{ reviewers: NewcomerEventReviewer[] }>(res);
  return data.reviewers;
}

export async function updateNewcomerEventReviewerRoleApi(
  osuId: number,
  role: NewcomerEventReviewerRole,
): Promise<NewcomerEventReviewer[]> {
  const res = await fetch(`/api/events/newcomer/reviewers/${encodeURIComponent(String(osuId))}`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role }),
  });
  const data = await parseJsonOrThrow<{ reviewers: NewcomerEventReviewer[] }>(res);
  return data.reviewers;
}

export async function removeNewcomerEventReviewerApi(osuId: number): Promise<NewcomerEventReviewer[]> {
  const res = await fetch(`/api/events/newcomer/reviewers/${encodeURIComponent(String(osuId))}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  const data = await parseJsonOrThrow<{ reviewers: NewcomerEventReviewer[] }>(res);
  return data.reviewers;
}

export async function submitNewcomerEventLinkApi(input: {
  osuUrl: string;
  qqNumber?: string;
  note?: string;
}): Promise<NewcomerEventSubmission> {
  const res = await fetch('/api/events/newcomer/submissions', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceType: 'link', ...input, qqNumber: input.qqNumber ?? '' }),
  });
  const data = await parseJsonOrThrow<{ submission: NewcomerEventSubmission }>(res);
  return data.submission;
}

export async function submitNewcomerEventOszApi(input: {
  file: File;
  qqNumber?: string;
  note?: string;
}): Promise<NewcomerEventSubmission> {
  const form = new FormData();
  form.append('file', input.file);
  form.append('qqNumber', input.qqNumber ?? '');
  if (input.note) form.append('note', input.note);
  const res = await fetch('/api/events/newcomer/submissions', {
    method: 'POST',
    credentials: 'include',
    body: form,
  });
  const data = await parseJsonOrThrow<{ submission: NewcomerEventSubmission }>(res);
  return data.submission;
}

export async function reviewNewcomerEventSubmissionApi(
  id: string,
  input: { vote?: NewcomerEventReviewVote; status?: NewcomerEventSubmissionStatus; reviewNote?: string },
): Promise<NewcomerEventSubmission> {
  const res = await fetch(`/api/events/newcomer/submissions/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await parseJsonOrThrow<{ submission: NewcomerEventSubmission }>(res);
  return data.submission;
}

export async function deleteNewcomerEventSubmissionApi(id: string): Promise<void> {
  const res = await fetch(`/api/events/newcomer/submissions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  await parseJsonOrThrow<{ ok: boolean }>(res);
}

export function newcomerEventSubmissionOszUrl(id: string): string {
  return `/api/events/newcomer/submissions/${encodeURIComponent(id)}/osz`;
}
