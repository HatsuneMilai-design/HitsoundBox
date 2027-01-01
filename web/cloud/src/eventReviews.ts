import { detailPage, DETAIL_PAGE_SIZE, readDetailCursor } from './pageCursor';
import { fetchBeatmapInfo, parseBeatmapUrl } from './beatmapInfo';
import { readBoundedBody } from './bodyLimit';
import { queryAll, queryOne } from './db';
import { getOsuOAuthConfig, type Env } from './env';
import { errorResponse, isAdmin, json, requireRole, requireWriter, sessionUser } from './guards';
import { MOD_QUEUE_GLOBAL_ACTIVE_OSZ_MAX_BYTES, MOD_QUEUE_GLOBAL_ACTIVE_OSZ_MAX_COUNT,
  MOD_QUEUE_SUBMITTER_ACTIVE_OSZ_MAX_BYTES, MOD_QUEUE_SUBMITTER_ACTIVE_OSZ_MAX_COUNT, MOD_QUEUE_OSZ_MAX_BYTES, MOD_QUEUE_OSZ_UNREAD_TTL_MS, sanitizeFilename } from './modQueues';
import { ensureEventPostsSchema } from './eventPostSchema';
import { withEventMediaReferences } from './eventMediaLifecycle';
import { ensureSchemaOnce } from './schemaOnce';
import { hit, rateLimitsEnabled } from './rateLimit';
import { officialCover, oszBackground, readOszMetadata, serveOszCover, type CoverRow } from './oszCover';
import {
  EVENT_FORM_MAX_JSON_BYTES,
  deriveFormSubmissionTitle,
  getBeatmapBlock,
  validateAndNormalizeFormAnswers,
  validateAndNormalizeFormSchema,
  type EventFormAnswers,
  type EventFormSchema,
} from '@shared/lib/eventFormSchema';

const QQ_RE = /^[1-9]\d{4,14}$/;
type Status = 'pending' | 'approved' | 'rejected';
const privateJson = (body: unknown, status = 200) => json(body, status, { 'Cache-Control': 'private, no-store' });
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const bytes = await readBoundedBody(request, 128 * 1024);
  try {
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* malformed JSON */ }
  throw fail(400, '需要 JSON 对象');
}

function parseFormSchemaJson(raw: unknown): EventFormSchema | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    return validateAndNormalizeFormSchema(JSON.parse(raw));
  } catch {
    return null;
  }
}

function parseFormAnswersJson(raw: unknown): EventFormAnswers | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as EventFormAnswers)
      : null;
  } catch {
    return null;
  }
}

async function config(db: D1Database, postId: string) {
  const row = await queryOne(db, `SELECT title, description, qq_group AS qqGroup, qq_group_note AS qqGroupNote,
    is_open AS isOpen, COALESCE(require_qq, 1) AS requireQq, deadline_at AS deadlineAt, max_per_user AS maxPerUser,
    form_schema_json AS formSchemaJson, updated_at AS updatedAt
    FROM event_review_configs WHERE post_id=?`, [postId]);
  const { formSchemaJson, ...rest } = row;
  return {
    ...rest,
    isOpen: Boolean(row.isOpen),
    requireQq: Boolean(row.requireQq ?? 1),
    formSchema: parseFormSchemaJson(formSchemaJson),
  };
}

export type EventReviewReviewerRole = 'reviewer' | 'lead';

async function reviewers(db: D1Database, postId: string) {
  const rows = await queryAll(db, `SELECT r.osu_id AS osuId, COALESCE(u.username,CAST(r.osu_id AS TEXT)) AS username,
    COALESCE(u.avatar,'') AS avatar, COALESCE(r.role, 'reviewer') AS role, r.created_at AS createdAt
    FROM event_review_reviewers r LEFT JOIN users u ON r.osu_id=u.osu_id WHERE r.post_id=?
    ORDER BY (r.role = 'lead') DESC, r.created_at, r.osu_id`, [postId]);
  return rows.map((r) => ({
    ...r,
    role: (r.role === 'lead' ? 'lead' : 'reviewer') as EventReviewReviewerRole,
  }));
}

// Cold permission checks must not initialize schema_meta or upgrade the event tables.
export function missingEventTable(error: unknown): null {
  if (/no such table: (?:main\.)?(?:event_review_reviewers|event_review_submissions|event_post_comments)\b/i.test(String(error))) return null;
  throw error;
}

async function roles(env: Env, postId: string, user: { osu_id: number } | null) {
  const admin = isAdmin(env, user);
  // A v2 membership is still a reviewer, but cannot grant lead privileges.
  const row = user
    ? await queryOne<{ role?: string | null }>(env.DB, 'SELECT * FROM event_review_reviewers WHERE post_id=? AND osu_id=?', [postId, user.osu_id])
      .catch(missingEventTable)
    : null;
  const isLead = row?.role === 'lead';
  const isReviewer = !!row;
  return {
    isAdmin: admin,
    isLead,
    isReviewer,
    canReview: admin || isReviewer,
    canFinalize: admin || isLead,
    canManageReviewers: admin || isLead,
  };
}

const submissionSelect = `SELECT s.*, u.osu_id, u.username, u.avatar,
  r.osu_id AS reviewer_osu_id, r.username AS reviewer_username, r.avatar AS reviewer_avatar
  FROM event_review_submissions s JOIN users u ON u.id=s.submitter_id LEFT JOIN users r ON r.id=s.reviewed_by`;

export type NewcomerEventReviewVote = 'comment' | 'approve' | 'reject';

export interface NewcomerEventReviewNote {
  reviewer: { osuId: number; username: string; avatar: string };
  vote: NewcomerEventReviewVote;
  note: string;
  updatedAt: number;
}

function buildNotesMap(rows: Record<string, unknown>[]): Map<string, NewcomerEventReviewNote[]> {
  const map = new Map<string, NewcomerEventReviewNote[]>();
  for (const r of rows) {
    const subId = String(r.submissionId);
    const list = map.get(subId) ?? [];
    list.push({
      reviewer: { osuId: Number(r.osuId), username: String(r.username ?? ''), avatar: String(r.avatar ?? '') },
      vote: (r.vote ?? 'comment') as NewcomerEventReviewVote,
      note: String(r.note ?? ''),
      updatedAt: Number(r.updatedAt ?? 0),
    });
    map.set(subId, list);
  }
  return map;
}

const notesSelectSql = `SELECT n.submission_id AS submissionId, n.vote, n.note, n.updated_at AS updatedAt,
  u.osu_id AS osuId, COALESCE(u.username, '') AS username, COALESCE(u.avatar, '') AS avatar
  FROM event_review_submission_notes n
  JOIN users u ON u.id = n.reviewer_id`;

async function fetchNotesMap(db: D1Database, whereSql: string, ...params: string[]): Promise<Map<string, NewcomerEventReviewNote[]>> {
  const rows = await queryAll(
    db,
    `${notesSelectSql}
     WHERE ${whereSql} AND (TRIM(n.note) <> '' OR n.vote <> 'comment')
     ORDER BY n.updated_at DESC, u.osu_id ASC`,
    params,
  );
  return buildNotesMap(rows as Record<string, unknown>[]);
}

function submissionCoverUrl(postId: string, id: string) {
  return `/api/events/posts/${encodeURIComponent(postId)}/review/submissions/${encodeURIComponent(id)}/cover`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function serialize(s: Record<string, any>, viewerId: number | null, role: Awaited<ReturnType<typeof roles>>, reviewNotes: NewcomerEventReviewNote[] = []) {
  const isMine = viewerId === s.submitter_id;
  const privileged = isMine || role.canReview;
  const oszExpired = !!s.osz_expired || (s.osz_expires_at !== null && s.osz_expires_at <= Date.now());
  const canAccessOsz = !!s.osz_r2_key && !oszExpired;
  const background = s.source_type === 'osz'
    ? oszBackground(s.background, submissionCoverUrl(s.post_id, s.id), canAccessOsz, s.beatmapset_id)
    : s.background;
  const voteCounts = { approve: 0, reject: 0 };
  for (const { vote } of reviewNotes) {
    if (vote !== 'comment') voteCounts[vote]++;
  }
  const isFormSubmission = s.submission_kind === 'form';
  return {
    id: s.id, sourceType: isFormSubmission ? 'form' : s.source_type, osuUrl: s.osu_url, beatmapsetId: s.beatmapset_id, beatmapId: s.beatmap_id,
    title: s.title, artist: s.artist, mapper: s.mapper, difficulty: s.difficulty, difficultyCount: s.difficulty_count,
    stars: s.stars, bpm: s.bpm, background, previewUrl: s.preview_url, oszFilename: s.osz_filename,
    oszSize: s.osz_size, oszExpiresAt: s.osz_expires_at, oszExpired, canAccessOsz,
    note: s.note, formAnswers: privileged ? parseFormAnswersJson(s.form_answers_json) : null,
    reviewNote: s.review_note, reviewNotes, status: s.status as Status, reviewedAt: s.reviewed_at, createdAt: s.created_at,
    voteCounts, canFinalize: role.canFinalize, updatedAt: s.updated_at, qqNumber: privileged ? (s.qq_number || null) : null,
    submitter: { osuId: s.osu_id, username: s.username ?? '', avatar: s.avatar ?? '' },
    reviewer: s.reviewer_osu_id == null ? null : { osuId: s.reviewer_osu_id, username: s.reviewer_username ?? '', avatar: s.reviewer_avatar ?? '' },
    isMine, canWithdraw: role.canReview || (isMine && s.status === 'pending'), canReview: role.canReview,
  };
}

async function ensureReviewPost(env: Env, postId: string) {
  await ensureEventPostsSchema(env.DB);
  const post = await queryOne(env.DB, 'SELECT feature_type FROM event_posts WHERE id=? AND deleting=0', [postId]);
  if (!post) throw fail(404, '文章不存在');
  if (post.feature_type !== 'beatmap_review') throw fail(409, '文章未启用谱面审核');
}

function endpoint<T extends unknown[]>(fn: (request: Request, env: Env, postId: string, ...params: T) => Promise<Response>) {
  return async (request: Request, env: Env, postId: string, ...params: T) => {
    try {
      return await fn(request, env, postId, ...params);
    } catch (error) { return errorResponse(error, 'eventReview'); }
  };
}

export async function eventReviewDetailData(request: Request, env: Env, postId: string) {
  const cursor = readDetailCursor(request, 'reviewCursor');
  const user = await sessionUser(request, env);
  const [settings, list, role, rows] = await Promise.all([
    config(env.DB, postId),
    reviewers(env.DB, postId),
    roles(env, postId, user),
    queryAll(env.DB, submissionSelect + ' WHERE s.withdrawing=0 AND s.post_id=?' +
      (cursor ? ' AND (s.created_at,s.id)<(?,?)' : '') + ' ORDER BY s.created_at DESC,s.id DESC LIMIT ?',
      [postId, ...(cursor ?? []), DETAIL_PAGE_SIZE+1]),
  ]);
  const page = detailPage(rows, s => [s.created_at,s.id]);
  const totalsStmt = env.DB.prepare(`SELECT COUNT(*) AS total,
      COUNT(CASE WHEN s.status='pending' THEN 1 END) AS pending,
      COUNT(CASE WHEN s.status='approved' THEN 1 END) AS approved,
      COUNT(CASE WHEN s.status='rejected' THEN 1 END) AS rejected,
      COUNT(CASE WHEN s.submitter_id=? AND s.status<>'rejected' THEN 1 END) AS mine,
      COUNT(CASE WHEN n.vote='approve' THEN 1 END) AS myApprove,
      COUNT(CASE WHEN n.vote='reject' THEN 1 END) AS myReject
      FROM event_review_submissions s
      LEFT JOIN event_review_submission_notes n
        ON n.submission_id = s.id AND n.reviewer_id = ?
      WHERE s.post_id=? AND s.withdrawing=0`).bind(user?.id ?? null, user?.id ?? null, postId);
  const batchStmts = [totalsStmt];
  if (page.items.length) {
    batchStmts.push(
      env.DB.prepare(
        `${notesSelectSql}
         WHERE n.submission_id IN (${page.items.map(() => '?').join(',')})
           AND (TRIM(n.note) <> '' OR n.vote <> 'comment')
         ORDER BY n.updated_at DESC, u.osu_id ASC`,
      ).bind(...page.items.map(s => s.id)),
    );
  }
  const batchResults = await env.DB.batch(batchStmts);
  const totals = (batchResults[0]?.results?.[0] ?? {}) as Record<string, number>;
  const noteRows = page.items.length ? ((batchResults[1]?.results ?? []) as Record<string, unknown>[]) : [];
  const notes = page.items.length ? buildNotesMap(noteRows) : new Map<string, NewcomerEventReviewNote[]>();
  const submissions = page.items.map(s => serialize(s, user?.id ?? null, role, notes.get(s.id) ?? []));
  const total = Number(totals.total ?? 0);
  const myApproved = Number(totals.myApprove ?? 0);
  const myRejected = Number(totals.myReject ?? 0);
  const myPending = Math.max(0, total - myApproved - myRejected);
  const counts = {
    all: total,
    pending: Number(totals.pending ?? 0),
    approved: Number(totals.approved ?? 0),
    rejected: Number(totals.rejected ?? 0),
    ...(role.canReview ? { myPending, myApproved, myRejected } : {}),
  };
  return { config: settings, reviewers: list, submissions, nextCursor: page.nextCursor, counts, viewer: { ...role, myActiveCount: Number(totals.mine ?? 0) } };
}

export const apiEventReviewGet = endpoint(async (request, env, postId) => {
  await ensureReviewPost(env, postId);
  return privateJson(await eventReviewDetailData(request, env, postId));
});

export async function apiManageableEventReviewsGet(request: Request, env: Env): Promise<Response> {
  try {
    const user = await sessionUser(request, env);
    if (!user) return privateJson({ events: [] });
    await ensureEventPostsSchema(env.DB);
    const admin = isAdmin(env, user);
    const whereClause = admin
      ? `p.deleting=0 AND p.feature_type='beatmap_review'`
      : `p.deleting=0 AND p.feature_type='beatmap_review' AND EXISTS (SELECT 1 FROM event_review_reviewers r WHERE r.post_id=p.id AND r.osu_id=?)`;
    const sql = `SELECT p.id AS postId, COALESCE(NULLIF(c.title, ''), p.title) AS title,
      COALESCE(c.is_open, 1) AS isOpen, c.deadline_at AS deadlineAt,
      COALESCE(c.updated_at, p.updated_at) AS updatedAt,
      (SELECT COUNT(*) FROM event_review_submissions s WHERE s.post_id=p.id AND s.withdrawing=0 AND s.status='pending') AS pendingCount,
      (SELECT COUNT(*) FROM event_review_submissions s WHERE s.post_id=p.id AND s.withdrawing=0 AND s.status='approved') AS approvedCount,
      (SELECT COUNT(*) FROM event_review_submissions s WHERE s.post_id=p.id AND s.withdrawing=0 AND s.status='rejected') AS rejectedCount,
      (SELECT COUNT(*) FROM event_review_submissions s WHERE s.post_id=p.id AND s.withdrawing=0) AS totalCount
      FROM event_posts p
      LEFT JOIN event_review_configs c ON c.post_id=p.id
      WHERE ${whereClause}
      ORDER BY p.pinned DESC, p.pin_order DESC, p.published_at DESC, p.id DESC`;
    const rows = await queryAll(env.DB, sql, admin ? [] : [user.osu_id]);
    const events = rows.map((row) => ({
      postId: String(row.postId),
      title: String(row.title ?? ''),
      isOpen: Boolean(row.isOpen) && (row.deadlineAt == null || row.deadlineAt > Date.now()),
      deadlineAt: typeof row.deadlineAt === 'number' ? row.deadlineAt : null,
      updatedAt: Number(row.updatedAt ?? 0),
      pendingCount: Number(row.pendingCount ?? 0),
      approvedCount: Number(row.approvedCount ?? 0),
      rejectedCount: Number(row.rejectedCount ?? 0),
      totalCount: Number(row.totalCount ?? 0),
      canReview: true,
    }));
    return privateJson({ events });
  } catch (error) {
    return errorResponse(error, 'manageableEventReviews');
  }
}

export const apiEventReviewConfigPut = endpoint(async (request, env, postId) => {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  if (!(await roles(env, postId, a.user)).canReview) throw fail(403, '需要审核权限');
  await ensureReviewPost(env, postId);
  const body = await readJson(request);
  const { title, description, isOpen, requireQq, deadlineAt, maxPerUser } = body;
  const hasFormSchemaField = 'formSchema' in body;
  const qqGroup = hasFormSchemaField && body.qqGroup === undefined ? '' : body.qqGroup;
  const qqGroupNote = hasFormSchemaField && body.qqGroupNote === undefined ? '' : body.qqGroupNote;
  if (typeof title !== 'string' || typeof description !== 'string' || typeof qqGroup !== 'string' ||
      typeof qqGroupNote !== 'string' || typeof isOpen !== 'boolean' ||
      (requireQq !== undefined && typeof requireQq !== 'boolean') || (deadlineAt !== null && !Number.isSafeInteger(deadlineAt)) ||
      typeof maxPerUser !== 'number' || !Number.isSafeInteger(maxPerUser)) throw fail(422, '配置字段无效');
  if (title.length > 120 || description.length > 4000 || qqGroup.length > 32 || qqGroupNote.length > 200) throw fail(422, '配置字段过长');
  let formSchemaJsonParam: string | null = null;
  if (hasFormSchemaField && body.formSchema !== null) {
    let normalized: EventFormSchema;
    try {
      normalized = validateAndNormalizeFormSchema(body.formSchema);
    } catch (err) {
      throw fail(422, err instanceof Error ? err.message : '表单配置无效');
    }
    const encoded = JSON.stringify(normalized);
    if (encoded.length > EVENT_FORM_MAX_JSON_BYTES) throw fail(422, '表单配置体积过大');
    formSchemaJsonParam = encoded;
  }
  const updateFormSchema = hasFormSchemaField ? 1 : 0;
  const updated = await env.DB.prepare(`UPDATE event_review_configs SET title=?, description=?, qq_group=?, qq_group_note=?,
    is_open=?, require_qq=COALESCE(?, require_qq), deadline_at=?, max_per_user=?,
    form_schema_json=CASE WHEN ?=1 THEN ? ELSE form_schema_json END, updated_at=?, updated_by=?
    WHERE post_id=? AND (?=1 OR EXISTS (SELECT 1 FROM event_review_reviewers WHERE post_id=event_review_configs.post_id AND osu_id=?))`)
    .bind(title, description, qqGroup, qqGroupNote, Number(isOpen), requireQq === undefined ? null : Number(requireQq),
      deadlineAt, Math.min(10, Math.max(1, maxPerUser)), updateFormSchema, formSchemaJsonParam, Date.now(), a.user.id,
      postId, Number(isAdmin(env, a.user)), a.user.osu_id).run();
  if (!updated.meta.changes && !(await roles(env, postId, a.user)).canReview) throw fail(403, '需要审核权限');
  return privateJson({ config: await config(env.DB, postId) });
});

export const apiEventReviewReviewerAdd = endpoint(async (request, env, postId) => {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  const actor = await roles(env, postId, a.user);
  if (!actor.canManageReviewers) throw fail(403, '需要主审或管理员权限');
  const { osuId, role: rawRole } = await readJson(request);
  if (typeof osuId !== 'number' || !Number.isSafeInteger(osuId) || osuId <= 0) throw fail(422, 'osuId 无效');
  const role: EventReviewReviewerRole = rawRole === undefined ? 'reviewer' : rawRole === 'lead' || rawRole === 'reviewer' ? rawRole : (() => { throw fail(422, '审核层级无效'); })();
  if (role === 'lead' && !actor.isAdmin) throw fail(403, '仅管理员可指定主审');
  await ensureReviewPost(env, postId);
  if (actor.isAdmin) {
    await env.DB.prepare('INSERT OR IGNORE INTO event_review_reviewers(post_id,osu_id,role,added_by,created_at) VALUES(?,?,?,?,?)')
      .bind(postId, osuId, role, a.user.id, Date.now()).run();
  } else {
    const res = await env.DB.prepare(`INSERT OR IGNORE INTO event_review_reviewers(post_id,osu_id,role,added_by,created_at)
      SELECT ?,?,'reviewer',?,? WHERE EXISTS (SELECT 1 FROM event_review_reviewers WHERE post_id=? AND osu_id=? AND role='lead')`)
      .bind(postId, osuId, a.user.id, Date.now(), postId, a.user.osu_id).run();
    if (!res.meta.changes && !(await roles(env, postId, a.user)).canManageReviewers) throw fail(403, '需要主审或管理员权限');
  }
  return privateJson({ reviewers: await reviewers(env.DB, postId) });
});

export const apiEventReviewReviewerPatch = endpoint(async (request, env, postId, osuId: string) => {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  await ensureReviewPost(env, postId);
  if (!/^[1-9]\d*$/.test(osuId) || !Number.isSafeInteger(Number(osuId))) throw fail(422, 'osuId 无效');
  const { role } = await readJson(request);
  if (role !== 'reviewer' && role !== 'lead') throw fail(422, '审核层级无效');
  const res = await env.DB.prepare('UPDATE event_review_reviewers SET role=? WHERE post_id=? AND osu_id=?')
    .bind(role, postId, Number(osuId)).run();
  if (!res.meta.changes) throw fail(404, '审核员不存在');
  return privateJson({ reviewers: await reviewers(env.DB, postId) });
});

export const apiEventReviewReviewerDelete = endpoint(async (request, env, postId, osuId: string) => {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  const actor = await roles(env, postId, a.user);
  if (!actor.canManageReviewers) throw fail(403, '需要主审或管理员权限');
  if (!/^[1-9]\d*$/.test(osuId) || !Number.isSafeInteger(Number(osuId))) throw fail(422, 'osuId 无效');
  const targetOsuId = Number(osuId);
  if (!actor.isAdmin && (await roles(env, postId, { osu_id: targetOsuId })).isLead) {
    throw fail(403, '主审仅可移除普通审核员');
  }
  await ensureReviewPost(env, postId);
  if (actor.isAdmin) {
    await env.DB.prepare('DELETE FROM event_review_reviewers WHERE post_id=? AND osu_id=?').bind(postId, targetOsuId).run();
  } else {
    const res = await env.DB.prepare(`DELETE FROM event_review_reviewers
      WHERE post_id=? AND osu_id=? AND role='reviewer'
        AND EXISTS (SELECT 1 FROM event_review_reviewers WHERE post_id=? AND osu_id=? AND role='lead')`)
      .bind(postId, targetOsuId, postId, a.user.osu_id).run();
    if (!res.meta.changes) {
      const target = await queryOne<{ role?: string | null }>(env.DB, 'SELECT role FROM event_review_reviewers WHERE post_id=? AND osu_id=?', [postId, targetOsuId]);
      if (target?.role === 'lead') throw fail(403, '主审仅可移除普通审核员');
      if (!(await roles(env, postId, a.user)).canManageReviewers) throw fail(403, '需要主审或管理员权限');
    }
  }
  return privateJson({ reviewers: await reviewers(env.DB, postId) });
});

async function readForm(request: Request) {
  const max = MOD_QUEUE_OSZ_MAX_BYTES + 1024 * 1024;
  if (Number(request.headers.get('Content-Length')) > max) throw fail(413, '文件超过 50 MB');
  let size = 0;
  const body = request.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > max) throw fail(413, '文件超过 50 MB');
      controller.enqueue(chunk);
    },
  }));
  try { return await new Response(body, { headers: request.headers }).formData(); }
  catch { throw size > max ? fail(413, '文件超过 50 MB') : fail(400, '上传表单无效'); }
}

async function linkMetadata(url: string, env: Env, fetchImpl: typeof fetch) {
  const ids = parseBeatmapUrl(url);
  let info;
  try { info = await fetchBeatmapInfo(ids, fetchImpl, getOsuOAuthConfig(env)); }
  catch (error) { if (!ids.beatmapsetId || (error as {status?: number}).status === 422) throw error; }
  const setId = info?.beatmapsetId ?? ids.beatmapsetId;
  return {
    osu_url: setId ? 'https://osu.ppy.sh/beatmapsets/' + setId : url, beatmapset_id: setId,
    beatmap_id: info?.beatmapId ?? ids.beatmapId, title: info?.title ?? 'Beatmapset #' + setId, artist: info?.artist ?? null,
    mapper: info?.mapper ?? null, difficulty: info?.difficulty ?? null, stars: info?.stars ?? null, bpm: info?.bpm ?? null,
    background: info?.background ?? null, preview_url: info?.preview_url ?? null,
  };
}

const uploadLeaseMs = 24 * 60 * 60 * 1000;
function ensureReviewUploadLedger(db: D1Database) {
  return ensureSchemaOnce(db, 'event_review_osz_uploads', 1, [
    'CREATE TABLE IF NOT EXISTS event_review_osz_uploads(r2_key TEXT PRIMARY KEY,submitter_id INTEGER NOT NULL,size INTEGER NOT NULL,created_at INTEGER NOT NULL,reclaiming INTEGER NOT NULL DEFAULT 0)',
    'CREATE INDEX IF NOT EXISTS idx_review_osz_pending ON event_review_osz_uploads(reclaiming,created_at)',
  ]);
}
async function reserveReviewArchive(env: Env, key: string, userId: number, size: number) {
  await ensureReviewUploadLedger(env.DB);
  const active = `FROM (SELECT submitter_id,osz_size AS size FROM event_review_submissions
    WHERE osz_r2_key IS NOT NULL AND osz_expired=0 AND (osz_expires_at IS NULL OR osz_expires_at>?)
    UNION ALL SELECT submitter_id,size FROM event_review_osz_uploads)`;
  const personal = `(SELECT count(*)<? AND coalesce(sum(size),0)+?<=? ${active} WHERE submitter_id=?)`;
  const global = `(SELECT count(*)<? AND coalesce(sum(size),0)+?<=? ${active})`;
  const now = Date.now();
  const mine = [MOD_QUEUE_SUBMITTER_ACTIVE_OSZ_MAX_COUNT,size,MOD_QUEUE_SUBMITTER_ACTIVE_OSZ_MAX_BYTES,now,userId];
  const all = [MOD_QUEUE_GLOBAL_ACTIVE_OSZ_MAX_COUNT,size,MOD_QUEUE_GLOBAL_ACTIVE_OSZ_MAX_BYTES,now];
  const result = await env.DB.prepare(`INSERT INTO event_review_osz_uploads(r2_key,submitter_id,size,created_at)
    SELECT ?,?,?,? WHERE ${personal} AND ${global}`).bind(key,userId,size,now,...mine,...all).run();
  if (!result.meta.changes) {
    const room = await queryOne(env.DB, 'SELECT ' + personal + ' AS ok', mine);
    throw room?.ok ? fail(507,'站点 .osz 存储已满') : fail(429,'个人 .osz 存储已达上限');
  }
}
async function reclaimReviewArchive(env: Env, key: string, cutoff?: number) {
  const claim = await env.DB.prepare(`UPDATE event_review_osz_uploads SET reclaiming=1 WHERE r2_key=?
    AND (? IS NULL OR reclaiming=1 OR created_at<=?)
    AND NOT EXISTS (SELECT 1 FROM event_review_submissions WHERE osz_r2_key=?)`)
    .bind(key,cutoff ?? null,cutoff ?? null,key).run();
  if (!claim.meta.changes) return 0;
  await env.SOUNDS.delete(key);
  return (await env.DB.prepare('DELETE FROM event_review_osz_uploads WHERE r2_key=? AND reclaiming=1').bind(key).run()).meta.changes;
}

async function archiveMetadata(env: Env, key: string, file: File, postId: string, id: string) {
  const filename = sanitizeFilename(file.name);
  await env.SOUNDS.put(key, file, { httpMetadata: { contentType: 'application/x-osu-beatmap-archive' } });
  const { metadata, difficultyCount, cover } = await readOszMetadata(env.SOUNDS, key);
  if (!difficultyCount) throw fail(422, '归档内缺少 .osu 文件');
  return {
    background: cover ? submissionCoverUrl(postId, id) : officialCover(metadata?.beatmapsetId),
    osz_r2_key: key, osz_filename: filename, osz_size: file.size, osz_expires_at: Date.now() + MOD_QUEUE_OSZ_UNREAD_TTL_MS,
    title: metadata?.title ?? filename.slice(0, -4), artist: metadata?.artist ?? null, mapper: metadata?.mapper ?? null,
    difficulty: metadata?.difficulty ?? null, difficulty_count: difficultyCount, beatmap_id: metadata?.beatmapId ?? null,
    beatmapset_id: metadata?.beatmapsetId ?? null, bpm: metadata?.bpm ?? null,
  };
}

const admission = `FROM event_review_configs c JOIN event_posts p ON p.id=c.post_id WHERE c.post_id=? AND p.feature_type='beatmap_review' AND p.deleting=0 AND c.is_open=1 AND (deadline_at IS NULL OR deadline_at > ?)
  AND EXISTS (SELECT 1 FROM users WHERE id=? AND COALESCE(status,'normal') NOT IN ('suspended','banned'))
  AND (SELECT COUNT(*) FROM event_review_submissions WHERE post_id=c.post_id AND withdrawing=0 AND submitter_id=? AND status IN ('pending','approved')) < max_per_user`;

export const apiEventReviewSubmit = endpoint(async (request, env, postId, fetchImpl: typeof fetch = fetch) => {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  await ensureReviewPost(env, postId);
  const denied = () => fail(409, '活动已关闭、已截止或提交名额已满');
  const admitted = await queryOne(env.DB, 'SELECT COALESCE(c.require_qq, 1) AS require_qq, c.form_schema_json ' + admission,
    [postId, Date.now(), a.user.id, a.user.id]);
  if (!admitted) throw denied();
  const requireQq = Boolean(admitted.require_qq);
  const formSchema = parseFormSchemaJson(admitted.form_schema_json);
  const multipart = /^multipart\/form-data\b/i.test(request.headers.get('content-type') ?? '');
  const form = multipart ? await readForm(request) : null;
  const data = form
    ? { qqNumber: form.get('qqNumber'), note: form.get('note') ?? '', file: form.get('file'), formAnswers: form.get('formAnswers') }
    : await readJson(request);
  if (data.note !== undefined && (typeof data.note !== 'string' || data.note.length > 500)) throw fail(422, '备注无效');

  let normalizedAnswers: EventFormAnswers | null = null;
  let qq = '';
  let submissionKind: 'beatmap' | 'form' = 'beatmap';

  if (formSchema) {
    let rawAnswers: unknown = data.formAnswers;
    if (form && typeof rawAnswers === 'string') {
      try {
        rawAnswers = JSON.parse(rawAnswers);
      } catch {
        throw fail(422, '表单答案格式无效');
      }
    }
    try {
      normalizedAnswers = validateAndNormalizeFormAnswers(formSchema, rawAnswers);
    } catch (err) {
      throw fail(422, err instanceof Error ? err.message : '表单校验未通过');
    }
    const beatmapBlock = getBeatmapBlock(formSchema);
    if (!beatmapBlock) {
      submissionKind = 'form';
    } else if (!beatmapBlock.required && !multipart && data.sourceType === 'form') {
      submissionKind = 'form';
    } else {
      submissionKind = 'beatmap';
      if (multipart && !beatmapBlock.allowOsz) throw fail(422, '当前活动未开启 .osz 文件上传');
      if (!multipart && data.sourceType === 'link' && !beatmapBlock.allowLink) throw fail(422, '当前活动未开启 osu! 链接投稿');
    }
  } else {
    const rawQq = data.qqNumber ?? '';
    if (typeof rawQq !== 'string') throw fail(422, 'QQ 号码无效');
    qq = rawQq.trim();
    if ((requireQq || qq !== '') && !QQ_RE.test(qq)) throw fail(422, 'QQ 号码无效');
  }

  const id = crypto.randomUUID();
  let key: string | null = null;
  try {
    let metadata: Record<string, unknown>;
    if (submissionKind === 'form') {
      if (multipart) throw fail(422, '纯表单提交请使用 JSON 请求');
      metadata = {
        osu_url: null,
        title: deriveFormSubmissionTitle(formSchema!, normalizedAnswers ?? {}, a.user.username || '表单提交'),
      };
    } else if (form) {
      const file = form.get('file');
      if (!(file instanceof File) || !/\.osz$/i.test(file.name) || !file.size) throw fail(422, '需要 .osz 文件');
      if (file.size > MOD_QUEUE_OSZ_MAX_BYTES) throw fail(413, '文件超过 50 MB');
      key = 'event-posts/osz/' + postId + '/' + id + '.osz';
      await reserveReviewArchive(env, key, a.user.id, file.size);
      metadata = await archiveMetadata(env, key, file, postId, id);
    } else {
      if (data.sourceType !== 'link' || typeof data.osuUrl !== 'string') throw fail(422, '需要 osu! 谱面链接');
      metadata = await linkMetadata(data.osuUrl, env, fetchImpl);
    }
    const now = Date.now();
    const values = {
      id,
      post_id: postId,
      submitter_id: a.user.id,
      source_type: submissionKind === 'form' ? 'link' : multipart ? 'osz' : 'link',
      submission_kind: submissionKind,
      qq_number: qq,
      note: data.note ?? '',
      form_answers_json: normalizedAnswers ? JSON.stringify(normalizedAnswers) : null,
      created_at: now,
      updated_at: now,
      ...metadata,
    };
    // All column names come from the server-side metadata builders.
    const columns = Object.keys(values);
    const lease = key ? ' AND EXISTS (SELECT 1 FROM event_review_osz_uploads WHERE r2_key=? AND reclaiming=0)' : '';
      const insert = env.DB.prepare(`INSERT INTO event_review_submissions (${columns.join(',')})
      SELECT ${columns.map(() => '?').join(',')} ${admission}${lease}
      AND c.form_schema_json IS ?
      AND (c.form_schema_json IS NOT NULL OR COALESCE(c.require_qq, 1) = 0 OR ? <> '')`)
      .bind(...Object.values(values), postId, now, a.user.id, a.user.id, ...(key ? [key] : []), admitted.form_schema_json ?? null, qq);
    const inserted = key ? (await env.DB.batch([insert, env.DB.prepare(`DELETE FROM event_review_osz_uploads
      WHERE r2_key=? AND EXISTS (SELECT 1 FROM event_review_submissions WHERE id=? AND osz_r2_key=?)`).bind(key,id,key)]))[0] : await insert.run();
    if (!inserted.meta.changes) {
      const writer = await queryOne(env.DB,'SELECT status FROM users WHERE id=?',[a.user.id]);
      if (!writer || ['banned','suspended'].includes(String(writer.status))) throw fail(403,'账号已无投稿权限');
      const current = await queryOne(env.DB, 'SELECT COALESCE(require_qq, 1) AS require_qq, form_schema_json FROM event_review_configs WHERE post_id=?', [postId]);
      if (current && (current.form_schema_json ?? null) !== (admitted.form_schema_json ?? null)) {
        throw fail(409, '表单配置已更新，请刷新后重试');
      }
      if (!formSchema && qq === '' && current?.require_qq) {
        throw fail(422, 'QQ 号码无效');
      }
      throw denied();
    }
  } catch (error) {
    if (key) await reclaimReviewArchive(env, key).catch(() => {}); // A committed submission is never compensated.
    throw error;
  }
  return submissionResponse(env, postId, id, a.user, 201);
});

async function submissionResponse(env: Env, postId: string, id: string, user: { id: number; osu_id: number }, status = 200) {
  const [row, notesMap] = await Promise.all([
    queryOne(env.DB, submissionSelect + ' WHERE s.withdrawing=0 AND s.post_id=? AND s.id=?', [postId, id]),
    fetchNotesMap(env.DB, 'n.submission_id = ?', id),
  ]);
  if (!row) throw fail(404, '投稿不存在');
  return privateJson({ submission: serialize(row, user.id, await roles(env, postId, user), notesMap.get(id) ?? []) }, status);
}

// SQLite trim() defaults to ASCII space. Use the same whitespace set as String.trim().
const noteWhitespace = '\u0009\u000a\u000b\u000c\u000d \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';

async function patchSubmission(request: Request, env: Env, postId: string, id: string) {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  const { status, vote, reviewNote } = await readJson(request);
  if (status !== undefined && status !== 'pending' && status !== 'approved' && status !== 'rejected') throw fail(422, '审核状态无效');
  if (vote !== undefined && vote !== 'comment' && vote !== 'approve' && vote !== 'reject') throw fail(422, '表决无效');
  const role = await roles(env, postId, a.user);
  if (status !== undefined && !role.canFinalize) throw fail(403, '仅主审或管理员可修改最终审核状态');
  if (!role.canReview) throw fail(403, '需要审核权限');
  if (reviewNote !== undefined && (typeof reviewNote !== 'string' || reviewNote.length > 5000)) throw fail(422, '审核备注无效');
  await ensureReviewPost(env, postId);
  const cfgRow = await queryOne<{ form_schema_json?: string | null }>(env.DB, 'SELECT form_schema_json FROM event_review_configs WHERE post_id=?', [postId]);
  const parsedSchema = parseFormSchemaJson(cfgRow?.form_schema_json);
  if (parsedSchema && !parsedSchema.enableReview) {
    throw fail(409, '当前表单未开启审核功能');
  }

  // Resolve omitted fields from the committed ballot inside the D1 batch. All writes
  // share the same post, submission and membership checks, including the note delete.
  const membershipSql = status !== undefined
    ? "(?=1 OR EXISTS (SELECT 1 FROM event_review_reviewers WHERE post_id=p.id AND osu_id=? AND role='lead'))"
    : '(?=1 OR EXISTS (SELECT 1 FROM event_review_reviewers WHERE post_id=p.id AND osu_id=?))';
  const patchSql = `WITH ballot AS (
    SELECT s.id, s.post_id, s.title, s.submitter_id, s.status, COALESCE(?, s.status) AS nextStatus,
      COALESCE(n.note, '') AS note, COALESCE(?, n.note, '') AS nextNote,
      COALESCE(n.vote, 'comment') AS vote, COALESCE(?, n.vote, 'comment') AS nextVote,
      n.reviewer_id IS NOT NULL AS hasBallot
    FROM event_review_submissions s JOIN event_posts p ON p.id=s.post_id
    LEFT JOIN event_review_submission_notes n ON n.submission_id=s.id AND n.reviewer_id=?
    WHERE s.id=? AND s.post_id=? AND s.withdrawing=0 AND p.deleting=0 AND p.feature_type='beatmap_review'
      AND ${membershipSql}
  ), patch AS (
    SELECT *, nextVote='comment' AND trim(nextNote, ?)='' AS clearBallot FROM ballot
  ) `;
  const statement = (sql: string, ...args: (string | number | null)[]) =>
    env.DB.prepare(patchSql + sql).bind(status ?? null, reviewNote ?? null, vote ?? null,
      a.user.id, id, postId, Number(role.isAdmin), a.user.osu_id, noteWhitespace, ...args);
  const personalChanged = '((nextVote <> vote OR nextNote <> note) AND (hasBallot OR NOT clearBallot))';
  const now = Date.now();
  const from = JSON.stringify({ osu_id: a.user.osu_id, osuId: a.user.osu_id, username: a.user.username, avatar: a.user.avatar ?? '' });
  const statements = [statement(`INSERT INTO notifications(user_id,type,payload)
    SELECT submitter_id,'newcomer_event_review',json_object('postId',post_id,'submissionId',id,'title',title,
      'status',nextStatus,'vote',nextVote,'reviewNote',nextNote,'from',json(?))
    FROM patch WHERE submitter_id<>? AND (nextStatus<>status OR ${personalChanged})`, from, a.user.id)];
  if (status !== undefined) {
    statements.push(statement(`UPDATE event_review_submissions SET status=?, reviewed_by=?, reviewed_at=?, updated_at=?
      WHERE id IN (SELECT id FROM patch WHERE nextStatus<>status)`, status, a.user.id, now, now));
  }
  if (vote !== undefined || reviewNote !== undefined) {
    statements.push(
      statement(`UPDATE event_review_submissions SET updated_at=?
        WHERE id IN (SELECT id FROM patch WHERE ${personalChanged})`, now),
      statement(`INSERT INTO event_review_submission_notes(submission_id, reviewer_id, vote, note, updated_at)
        SELECT id, ?, nextVote, nextNote, ? FROM patch WHERE NOT clearBallot AND ${personalChanged}
        ON CONFLICT(submission_id, reviewer_id) DO UPDATE SET vote=excluded.vote, note=excluded.note, updated_at=excluded.updated_at`, a.user.id, now),
      statement(`DELETE FROM event_review_submission_notes WHERE reviewer_id=?
        AND submission_id IN (SELECT id FROM patch WHERE clearBallot)`, a.user.id),
    );
    // Read the winning ballot after both personal writes, within their transaction.
    statements.push(statement(` , summary AS (
      SELECT CASE WHEN trim(note, ?)='' THEN '' ELSE note END AS summary_note,reviewer_id,updated_at
      FROM event_review_submission_notes WHERE submission_id IN (SELECT id FROM patch)
      ORDER BY (trim(note, ?) <> '') DESC, updated_at DESC, reviewer_id DESC LIMIT 1
    ), desired AS (
      SELECT COALESCE((SELECT summary_note FROM summary),'') AS note,
        COALESCE((SELECT reviewer_id FROM summary), CASE WHEN status<>'pending' THEN reviewed_by END) AS reviewer,
        COALESCE((SELECT updated_at FROM summary), CASE WHEN status<>'pending' THEN reviewed_at END) AS reviewed
      FROM event_review_submissions WHERE id IN (SELECT id FROM patch)
    ) UPDATE event_review_submissions SET review_note=d.note, reviewed_by=d.reviewer, reviewed_at=d.reviewed FROM desired d
      WHERE id IN (SELECT id FROM patch) AND (review_note IS NOT d.note OR reviewed_by IS NOT d.reviewer OR reviewed_at IS NOT d.reviewed)`, noteWhitespace, noteWhitespace));
  }
  const results = await withEventMediaReferences(env.DB, statements, reviewNote);
  if (!results.some(r => r.meta.changes)) {
    const latestRole = await roles(env, postId, a.user);
    if (status !== undefined && !latestRole.canFinalize) throw fail(403, '仅主审或管理员可修改最终审核状态');
    if (!latestRole.canReview) throw fail(403, '需要审核权限');
  }
  return submissionResponse(env, postId, id, a.user);
}

export async function apiEventReviewSubmissionPatch(request: Request, env: Env, postId: string, id: string) {
  try { return await patchSubmission(request, env, postId, id); }
  catch (error) { return errorResponse(error, 'eventReview'); }
}

async function finishWithdrawal(db: D1Database, postId: string, id: string) {
  const statements = [];
  if (postId === 'newcomer-event' && await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='newcomer_event_submissions'").first()) {
    statements.push(db.prepare('DELETE FROM newcomer_event_submissions WHERE id=?').bind(id));
  }
  statements.push(db.prepare('DELETE FROM event_review_submission_notes WHERE submission_id=?').bind(id),
    db.prepare('DELETE FROM event_review_submissions WHERE post_id=? AND id=? AND withdrawing=1').bind(postId,id));
  const results = await db.batch(statements);
  return results[results.length - 1].meta.changes;
}

export const apiEventReviewSubmissionDelete = endpoint(async (request, env, postId, id: string) => {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  if (!isAdmin(env, a.user)) {
    const current = await queryOne(env.DB, 'SELECT submitter_id, status FROM event_review_submissions WHERE post_id=? AND id=?', [postId, id])
      .catch(missingEventTable);
    if (current && !(current.submitter_id === a.user.id && current.status === 'pending') &&
        !(await roles(env, postId, a.user)).canReview) throw fail(403, '无权撤回');
  }
  await ensureReviewPost(env, postId);
  const row = await env.DB.prepare(`UPDATE event_review_submissions SET withdrawing=1,updated_at=CASE WHEN withdrawing=0 THEN ? ELSE updated_at END WHERE post_id=? AND id=?
    AND (?=1 OR EXISTS (SELECT 1 FROM event_review_reviewers WHERE post_id=event_review_submissions.post_id AND osu_id=?) OR (submitter_id=? AND status='pending')) RETURNING osz_r2_key`)
    .bind(Date.now(), postId, id, Number(isAdmin(env, a.user)), a.user.osu_id, a.user.id).first<{ osz_r2_key: string | null }>();
  if (!row) {
    if (await queryOne(env.DB, 'SELECT 1 FROM event_review_submissions WHERE post_id=? AND id=?', [postId, id])) throw fail(403, '无权撤回');
    throw fail(404, '投稿不存在');
  }
  if (row.osz_r2_key) await env.SOUNDS.delete(row.osz_r2_key);
  await finishWithdrawal(env.DB, postId, id);
  return privateJson({ ok: true });
});

export const apiEventReviewSubmissionCoverGet = endpoint(async (request, env, postId, id: string) => {
  await ensureEventPostsSchema(env.DB);
  const row = await queryOne<CoverRow>(env.DB, `SELECT s.beatmapset_id, s.osz_r2_key, s.osz_expired, s.osz_expires_at
    FROM event_review_submissions s JOIN event_posts p ON p.id=s.post_id
    WHERE s.post_id=? AND s.id=? AND s.withdrawing=0 AND s.source_type='osz'
      AND p.deleting=0 AND p.feature_type='beatmap_review'`, [postId, id]);
  return serveOszCover(request, env.SOUNDS, row);
});

export const apiEventReviewSubmissionOszGet = endpoint(async (request, env, postId, id: string) => {
  const viewer = await sessionUser(request, env);
  await ensureReviewPost(env, postId);
  const s = await queryOne(env.DB, "SELECT * FROM event_review_submissions WHERE post_id=? AND id=? AND withdrawing=0 AND source_type='osz'", [postId, id]);
  if (!s) throw fail(404, '附件不存在');
  if (!s.osz_r2_key || s.osz_expired || (s.osz_expires_at !== null && s.osz_expires_at <= Date.now())) throw fail(410, '附件已过期');
  const who = viewer ? `u:${viewer.id}` : `ip:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`;
  if (rateLimitsEnabled(env) && !(await hit(env, 'download', who))) {
    return json({ error: '下载太频繁，请稍后再试' }, 429, { 'Retry-After': '60', 'Cache-Control': 'private, no-store' });
  }
  const obj = request.method === 'HEAD' ? await env.SOUNDS.head(s.osz_r2_key) : await env.SOUNDS.get(s.osz_r2_key);
  if (!obj) {
    await env.DB.prepare(`UPDATE event_review_submissions SET osz_r2_key=NULL, osz_expired=1, updated_at=?
      WHERE id=? AND osz_r2_key=?`).bind(Date.now(), id, s.osz_r2_key).run();
    throw fail(410, '附件已清理');
  }
  return new Response('body' in obj ? (obj as R2ObjectBody).body : null, { headers: {
    'Content-Type': 'application/x-osu-beatmap-archive', 'Content-Length': String(obj.size),
    'Cache-Control': 'private, no-store', 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(s.osz_filename),
  } });
});

export async function cleanupExpiredEventReviewOsz(env: Env, now = Date.now()) {
  await ensureEventPostsSchema(env.DB);
  await ensureReviewUploadLedger(env.DB);
  const cutoff = now - uploadLeaseMs;
  const pending = await queryAll(env.DB, 'SELECT r2_key FROM event_review_osz_uploads WHERE reclaiming=1 OR created_at<=? ORDER BY created_at LIMIT 100', [cutoff]);
  let cleaned = 0;
  for (const row of pending) {
    try { cleaned += await reclaimReviewArchive(env, row.r2_key, cutoff); }
    catch { /* retain the claim and retry on the next run */ }
  }
  const rows = await queryAll(env.DB, `SELECT id, post_id, osz_r2_key, withdrawing FROM event_review_submissions WHERE
    (withdrawing=1 AND updated_at<=?) OR (withdrawing=0 AND osz_r2_key IS NOT NULL AND osz_expires_at <= ?) ORDER BY osz_expires_at LIMIT 100`, [now-300_000, now]);
  for (const row of rows) {
    if (row.osz_r2_key) await env.SOUNDS.delete(row.osz_r2_key);
    if (row.withdrawing) {
      cleaned += await finishWithdrawal(env.DB, row.post_id, row.id);
      continue;
    }
    const result = await env.DB.prepare(`UPDATE event_review_submissions SET osz_r2_key=NULL, osz_expired=1, updated_at=?
      WHERE id=? AND osz_r2_key=?`).bind(now, row.id, row.osz_r2_key).run();
    cleaned += result.meta.changes;
  }
  return cleaned;
}
