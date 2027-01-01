export const EDITOR_QUEUE_CONTEXT_KEY = 'hsb-editor-queue-context-v2';
const storageKey = (accountId: number | null) => EDITOR_QUEUE_CONTEXT_KEY + ':' + (accountId ?? 'guest');

export type PersistedQueueTarget =
  | { kind: 'mod_queue'; ownerOsuId: number }
  | { kind: 'event_review'; postId: string };
export type EditorBeatmapIdentity = {
  beatmapId?: number | null;
  beatmapSetId?: number | null;
  title?: string | null;
  sourceKey?: string | null;
};
export type PersistedEditorQueueContext = {
  version: 1;
  target: PersistedQueueTarget;
  submissionId: string;
  beatmap: EditorBeatmapIdentity | null;
  updatedAt: number;
};

export function normalizePositiveId(id: number | null | undefined): number | null {
  return id != null && Number.isInteger(id) && id > 0 ? id : null;
}

const OSU_OFFICIAL_HOSTS = new Set(['osu.ppy.sh', 'www.osu.ppy.sh', 'old.ppy.sh']);

export function resolveQueueSubmissionOfficialUrl(sub: {
  osuUrl?: string | null;
  beatmapsetId?: number | null;
  beatmapId?: number | null;
}): string | null {
  const bid = normalizePositiveId(sub.beatmapId);
  const sid = normalizePositiveId(sub.beatmapsetId);
  const raw = sub.osuUrl?.trim();
  if (raw && raw.length <= 2_048) {
    try {
      const parsed = new URL(raw);
      if (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        OSU_OFFICIAL_HOSTS.has(parsed.hostname.toLowerCase()) &&
        !parsed.username &&
        !parsed.password &&
        !parsed.port
      ) {
        const path = parsed.pathname.replace(/\/+$/, '');
        const setMatch = /^\/(?:beatmapsets|s)\/(\d+)$/.exec(path);
        if (setMatch) {
          const urlSetId = normalizePositiveId(Number(setMatch[1]));
          const diffFrag = /^#(osu|taiko|fruits|mania)\/(\d+)$/i.exec(parsed.hash);
          const fragBeatmapId = diffFrag ? normalizePositiveId(Number(diffFrag[2])) : null;
          if (urlSetId !== null && fragBeatmapId !== null) {
            return `https://osu.ppy.sh/beatmapsets/${urlSetId}#${diffFrag![1].toLowerCase()}/${fragBeatmapId}`;
          }
          if (bid !== null) {
            return `https://osu.ppy.sh/b/${bid}`;
          }
          if (urlSetId !== null) {
            return `https://osu.ppy.sh/beatmapsets/${urlSetId}`;
          }
        }
        const diffMatch = /^\/(?:beatmaps|b)\/(\d+)$/.exec(path);
        if (diffMatch) {
          const urlBeatmapId = normalizePositiveId(Number(diffMatch[1]));
          if (urlBeatmapId !== null) {
            return `https://osu.ppy.sh/b/${urlBeatmapId}`;
          }
        }
      }
    } catch {
      // Ignore malformed URLs and fall back to beatmap IDs.
    }
  }
  if (bid !== null) return `https://osu.ppy.sh/b/${bid}`;
  if (sid !== null) return `https://osu.ppy.sh/beatmapsets/${sid}`;
  return null;
}

export function readEditorQueueContext(accountId: number | null = null): PersistedEditorQueueContext | null {
  try {
    const ctx = JSON.parse(localStorage.getItem(storageKey(accountId)) ?? 'null');
    if (ctx?.version !== 1 || !Number.isFinite(ctx.updatedAt) ||
        typeof ctx.submissionId !== 'string' || !ctx.submissionId.trim()) return null;
    const target = ctx.target;
    if (target?.kind === 'mod_queue' ? !normalizePositiveId(target.ownerOsuId) :
        target?.kind !== 'event_review' || typeof target.postId !== 'string' || !target.postId.trim()) return null;
    const map = ctx.beatmap;
    if (map !== null && (!map || typeof map !== 'object' || Array.isArray(map) ||
        [map.title, map.sourceKey].some(v => v != null && typeof v !== 'string') ||
        [map.beatmapId, map.beatmapSetId].some(v => v != null && !Number.isFinite(v)))) return null;
    return ctx;
  } catch { return null; }
}

export function writeEditorQueueContext(ctx: Omit<PersistedEditorQueueContext, 'version' | 'updatedAt'>, accountId: number | null = null): void {
  try {
    localStorage.setItem(storageKey(accountId), JSON.stringify({ ...ctx, version: 1, updatedAt: Date.now() }));
  } catch { /* Storage may be unavailable. */ }
}

export function clearEditorQueueContext(accountId: number | null = null): void {
  try { localStorage.removeItem(storageKey(accountId)); } catch { /* Storage may be unavailable. */ }
}

type Identity = EditorBeatmapIdentity | null | undefined;

export function matchesBeatmapIdentity(expected: Identity, current: Identity): boolean {
  if (!expected || !current) return false;
  if (expected.sourceKey?.trim() && expected.sourceKey === current.sourceKey) return true;
  const expectedBid = normalizePositiveId(expected.beatmapId);
  const currentBid = normalizePositiveId(current.beatmapId);
  if (expectedBid && currentBid && expectedBid === currentBid) return true;
  const expectedSid = normalizePositiveId(expected.beatmapSetId);
  const currentSid = normalizePositiveId(current.beatmapSetId);
  if (expectedSid && currentSid) return expectedSid === currentSid;
  if (expectedBid && currentBid) return false;
  const title = expected.title?.trim().toLowerCase();
  return !!title && title === current.title?.trim().toLowerCase();
}

export function sameQueueDifficulty(expected: Identity, current: Identity): boolean {
  if (!expected || !current) return false;
  if (expected.sourceKey && current.sourceKey) return expected.sourceKey === current.sourceKey;
  const a = normalizePositiveId(expected.beatmapId), b = normalizePositiveId(current.beatmapId);
  return a !== null && b !== null && a === b;
}

type Submission = { beatmapId?: number | null; beatmapsetId?: number | null; title?: string | null };

export function findMatchingSubmission<T extends Submission>(list: readonly T[], current: Identity): T | null {
  if (!current) return null;
  const bid = normalizePositiveId(current.beatmapId), sid = normalizePositiveId(current.beatmapSetId);
  return (bid !== null ? list.find(item => normalizePositiveId(item.beatmapId) === bid) : undefined) ??
    (sid !== null ? list.find(item => normalizePositiveId(item.beatmapsetId) === sid && (bid === null || normalizePositiveId(item.beatmapId) === null)) : undefined) ??
    (sid !== null ? list.find(item => normalizePositiveId(item.beatmapsetId) === sid) : undefined) ??
    list.find(item => matchesBeatmapIdentity({ ...item, beatmapSetId: item.beatmapsetId }, current)) ?? null;
}

/** Snapshot the model synchronously when a queue import finishes, before React commits its next render. */
export function queueBeatmapIdentity(meta: { beatmapId: number; beatmapSetId: number; title: string; version: string }, hasContent: boolean, projectId: string | null): EditorBeatmapIdentity | null {
  const { beatmapId, beatmapSetId, title, version } = meta;
  if (!hasContent && !title?.trim() && !(beatmapId > 0) && !(beatmapSetId > 0)) return null;
  return { beatmapId: normalizePositiveId(beatmapId), beatmapSetId: normalizePositiveId(beatmapSetId),
    title: title || null, sourceKey: JSON.stringify([projectId, beatmapId, beatmapSetId, title, version]) };
}

export interface SearchableQueueSubmission {
  id: string;
  title?: string | null;
  artist?: string | null;
  mapper?: string | null;
  difficulty?: string | null;
  oszFilename?: string | null;
  beatmapId?: number | null;
  beatmapsetId?: number | null;
  submitter?: { osuId?: number | null; username?: string | null } | null;
}

export function matchesQueueSubmissionSearch(sub: SearchableQueueSubmission, rawQuery: string): boolean {
  const tokens = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = [
    sub.id,
    sub.title,
    sub.artist,
    sub.mapper,
    sub.difficulty,
    sub.oszFilename,
    sub.beatmapId != null ? String(sub.beatmapId) : '',
    sub.beatmapsetId != null ? String(sub.beatmapsetId) : '',
    sub.submitter?.username,
    sub.submitter?.osuId != null ? String(sub.submitter.osuId) : '',
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export type EventReviewFilterMode = 'all' | 'pending' | 'approved' | 'rejected' | 'mine';
export type EventReviewVoteValue = 'comment' | 'approve' | 'reject';

export interface EventReviewFilterCounts {
  all: number;
  pending: number;
  approved: number;
  rejected: number;
  myPending?: number;
  myApproved?: number;
  myRejected?: number;
}

export interface EventReviewVoteSubmissionLike {
  status: 'pending' | 'approved' | 'rejected';
  isMine: boolean;
  reviewNotes?: ReadonlyArray<{
    reviewer: { osuId: number };
    vote?: EventReviewVoteValue;
  }>;
}

export function getMyEventReviewVote(
  sub: Pick<EventReviewVoteSubmissionLike, 'reviewNotes'>,
  reviewerOsuId: number | null | undefined,
): EventReviewVoteValue {
  if (reviewerOsuId == null || !sub.reviewNotes?.length) return 'comment';
  const mine = sub.reviewNotes.find((n) => n.reviewer.osuId === reviewerOsuId);
  return mine?.vote ?? 'comment';
}

export function matchesEventReviewFilter(
  sub: EventReviewVoteSubmissionLike,
  filter: EventReviewFilterMode,
  options: { usePersonalVote: boolean; reviewerOsuId: number | null | undefined },
): boolean {
  if (filter === 'all') return true;
  if (filter === 'mine') return sub.isMine;
  if (!options.usePersonalVote) return sub.status === filter;
  const vote = getMyEventReviewVote(sub, options.reviewerOsuId);
  if (filter === 'pending') return vote === 'comment';
  if (filter === 'approved') return vote === 'approve';
  return vote === 'reject';
}

export function resolvePersonalVoteCounts(
  counts: EventReviewFilterCounts | null | undefined,
  submissions: ReadonlyArray<Pick<EventReviewVoteSubmissionLike, 'reviewNotes'>>,
  reviewerOsuId: number | null | undefined,
): { pending: number; approved: number; rejected: number } {
  if (
    counts?.myPending !== undefined &&
    counts.myApproved !== undefined &&
    counts.myRejected !== undefined
  ) {
    return {
      pending: counts.myPending,
      approved: counts.myApproved,
      rejected: counts.myRejected,
    };
  }
  let pending = 0;
  let approved = 0;
  let rejected = 0;
  for (const sub of submissions) {
    const vote = getMyEventReviewVote(sub, reviewerOsuId);
    if (vote === 'approve') approved += 1;
    else if (vote === 'reject') rejected += 1;
    else pending += 1;
  }
  return { pending, approved, rejected };
}

export function applyEventVoteCountDelta<T extends EventReviewFilterCounts>(
  counts: T,
  oldVote: EventReviewVoteValue,
  newVote: EventReviewVoteValue,
): T {
  if (
    oldVote === newVote ||
    counts.myPending === undefined ||
    counts.myApproved === undefined ||
    counts.myRejected === undefined
  ) {
    return counts;
  }
  const keyMap: Record<EventReviewVoteValue, 'myPending' | 'myApproved' | 'myRejected'> = {
    comment: 'myPending',
    approve: 'myApproved',
    reject: 'myRejected',
  };
  const next = { ...counts };
  const oldKey = keyMap[oldVote];
  const newKey = keyMap[newVote];
  next[oldKey] = Math.max(0, (next[oldKey] ?? 0) - 1);
  next[newKey] = (next[newKey] ?? 0) + 1;
  return next;
}
