/**
 * modQueueApi.ts — Mod Queue 前端 API 封装（双端共用）。
 */

export interface ModQueueOwner {
  osuId: number;
  username: string;
  avatar: string;
}

export interface ModQueueSummary {
  userId: number;
  owner: ModQueueOwner;
  name: string;
  description: string;
  isOpen: boolean;
  isListed: boolean;
  submissionsPublic: boolean;
  maxPending: number;
  pendingCount: number;
  readCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ModQueueSubmission {
  id: string;
  queueUserId: number;
  sourceType: 'link' | 'osz';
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
  ownerNote: string;
  status: 'unread' | 'read';
  createdAt: number;
  readAt: number | null;
  updatedAt: number;
  submitter: ModQueueOwner;
  isMine: boolean;
  canWithdraw: boolean;
  canManage: boolean;
}

export interface ModQueueListResponse {
  queues: ModQueueSummary[];
  total: number;
  limit: number;
  offset: number;
}

export interface ModQueueDetailResponse {
  nextCursor?: string | null;
  queue: ModQueueSummary;
  submissions: ModQueueSubmission[];
  viewerRole: 'owner' | 'user' | 'guest';
  listHidden: boolean;
  myPendingCount: number;
  perSubmitterCap: number;
}

export interface SaveModQueueInput {
  name: string;
  description: string;
  isOpen: boolean;
  isListed: boolean;
  submissionsPublic: boolean;
  maxPending: number;
}

export const MOD_QUEUE_OSZ_MAX_BYTES = 50 * 1024 * 1024;

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw Object.assign(new Error(data.error || `请求失败 (${res.status})`), { status: res.status });
  }
  return data;
}

export async function fetchModQueuesApi(params?: {
  q?: string;
  status?: 'all' | 'open';
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}): Promise<ModQueueListResponse> {
  const qs = new URLSearchParams();
  if (params?.q?.trim()) qs.set('q', params.q.trim());
  if (params?.status) qs.set('status', params.status);
  if (params?.limit != null) qs.set('limit', String(params.limit));
  if (params?.offset != null) qs.set('offset', String(params.offset));
  const url = '/api/mod-queues' + (qs.toString() ? `?${qs.toString()}` : '');
  const res = await fetch(url, { credentials: 'include', signal: params?.signal });
  return parseJsonOrThrow<ModQueueListResponse>(res);
}

export async function fetchMyModQueueApi(signal?: AbortSignal): Promise<ModQueueSummary | null> {
  const res = await fetch('/api/mod-queues/me', { credentials: 'include', signal });
  const data = await parseJsonOrThrow<{ queue: ModQueueSummary | null }>(res);
  return data.queue;
}

export async function saveMyModQueueApi(input: SaveModQueueInput): Promise<ModQueueSummary> {
  const res = await fetch('/api/mod-queues/me', {
    method: 'PUT',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await parseJsonOrThrow<{ queue: ModQueueSummary }>(res);
  return data.queue;
}

export async function fetchModQueueByUserApi(osuId: number, cursor?: string, signal?: AbortSignal): Promise<ModQueueDetailResponse> {
  const res = await fetch(`/api/mod-queues/by-user/${osuId}${cursor ? "?" + new URLSearchParams({ cursor }) : ""}`, { credentials: 'include', signal });
  return parseJsonOrThrow<ModQueueDetailResponse>(res);
}

export async function submitModQueueLinkApi(
  osuId: number,
  url: string,
  note = '',
): Promise<ModQueueSubmission> {
  const res = await fetch(`/api/mod-queues/by-user/${osuId}/submissions`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, note }),
  });
  const data = await parseJsonOrThrow<{ submission: ModQueueSubmission }>(res);
  return data.submission;
}

export async function submitModQueueOszApi(
  osuId: number,
  file: File,
  note = '',
): Promise<ModQueueSubmission> {
  const form = new FormData();
  form.append('file', file);
  if (note.trim()) form.append('note', note.trim());
  const res = await fetch(`/api/mod-queues/by-user/${osuId}/submissions`, {
    method: 'POST',
    credentials: 'include',
    body: form,
  });
  const data = await parseJsonOrThrow<{ submission: ModQueueSubmission }>(res);
  return data.submission;
}

export async function patchModQueueSubmissionApi(
  id: string,
  patch: { status?: 'unread' | 'read'; ownerNote?: string; viaEditor?: boolean },
): Promise<ModQueueSubmission> {
  const res = await fetch(`/api/mod-queues/submissions/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const data = await parseJsonOrThrow<{ submission: ModQueueSubmission }>(res);
  return data.submission;
}

export async function deleteModQueueSubmissionApi(id: string): Promise<void> {
  const res = await fetch(`/api/mod-queues/submissions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  await parseJsonOrThrow<{ deleted: boolean }>(res);
}

export function modQueueSubmissionOszUrl(id: string): string {
  return `/api/mod-queues/submissions/${encodeURIComponent(id)}/osz`;
}

/** Merge cursor pages when a submission changes status between two reads. */
export function appendUniqueItems<T extends { id: string }>(previous: T[], page: T[]): T[] {
  return Array.from(new Map([...previous, ...page].map(item => [item.id, item])).values());
}
