import { detailPage, DETAIL_PAGE_SIZE, readDetailCursor } from './pageCursor';
import { readBoundedBody } from './bodyLimit';
import { queryAll, queryOne } from './db';
import { parseIdList, type Env } from './env';
import { ensureEventPostsSchema } from './eventPostSchema';
import { ensureEventMediaGc, withEventMediaReferences } from './eventMediaLifecycle';
import { ensureModQueueSchema } from './modQueues';
import * as review from './eventReviews';
import { errorResponse, isAdmin, json, requireRole, requireWriter, sessionUser } from './guards';
import { ensureNewcomerEventSchema } from './newcomerEvent';
import { ensureNotificationPrefsSchema } from './notificationPrefs';
import { extractEventExcerpt, sanitizeEventImageUrl } from '@shared/lib/eventMarkdown';
import {
  EVENT_FORM_MAX_JSON_BYTES,
  hasBeatmapBlock,
  stripDuplicateLegacyNotice,
  validateAndNormalizeFormSchema,
  type EventFormSchema,
} from '@shared/lib/eventFormSchema';

export { ensureEventPostsSchema };
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const privateJson = (data: unknown, status = 200) => json(data, status, { 'Cache-Control': 'private, no-store' });
const missing = () => fail(404, '文章不存在');
const categories = ['announcement', 'event', 'guide', 'news'];
type Input = Record<string, unknown>;
type Fields = Record<string, string | number | null>;
type Viewer = { id: number; osu_id: number; username: string; avatar: string };
function object(value: unknown): value is Input {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
async function readInput(request: Request, limit: number): Promise<Input> {
  const bytes = await readBoundedBody(request, limit);
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (object(value)) return value;
  } catch { /* invalid JSON */ }
  throw fail(400, '需要 JSON 对象');
}

const selectPost = `SELECT p.*, u.osu_id, u.username, u.avatar,
  c.is_open, c.deadline_at, c.qq_group, c.form_schema_json,
  (SELECT COUNT(*) FROM event_post_comments WHERE post_id=p.id) AS comment_count,
  (SELECT COUNT(*) FROM event_review_submissions WHERE post_id=p.id AND withdrawing=0) AS submission_count
  FROM event_posts p JOIN users u ON u.id=p.author_id LEFT JOIN event_review_configs c ON c.post_id=p.id`;
type PostRow = {
  id: string; edit_token: string | null; author_id: number; title: string; body: string; category: string; feature_type: string;
  cover_image: string | null; pinned: number; pin_order: number; published_at: number; created_at: number;
  updated_at: number; osu_id: number; username: string; avatar: string | null;
  is_open: number; deadline_at: number | null; qq_group: string; form_schema_json: string | null;
  comment_count: number; submission_count: number;
};
function author(row: Pick<PostRow, 'osu_id' | 'username' | 'avatar'>) {
  return { osuId: row.osu_id, username: row.username ?? '', avatar: row.avatar ?? '' };
}
function firstImage(markdown: string) {
  for (const match of markdown.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const url = sanitizeEventImageUrl(match[1]);
    if (url) return url;
  }
  return null;
}
function parseStoredFormSchema(raw: string | null | undefined): EventFormSchema | null {
  if (!raw) return null;
  try {
    return validateAndNormalizeFormSchema(JSON.parse(raw));
  } catch {
    return null;
  }
}
function summary(row: PostRow) {
  const parsedSchema = row.feature_type === 'beatmap_review' ? parseStoredFormSchema(row.form_schema_json) : null;
  return {
    id: row.id, title: row.title, excerpt: extractEventExcerpt(row.body),
    category: row.category, featureType: row.feature_type, pinned: !!row.pinned, pinOrder: row.pin_order,
    coverImage: row.cover_image ?? firstImage(row.body), author: author(row),
    createdAt: row.created_at, publishedAt: row.published_at, updatedAt: row.updated_at, commentCount: row.comment_count,
    reviewSummary: row.feature_type === 'beatmap_review' ? {
      isOpen: !!row.is_open,
      deadlineAt: row.deadline_at,
      qqGroup: row.qq_group,
      submissionCount: row.submission_count,
      hasBeatmap: parsedSchema ? hasBeatmapBlock(parsedSchema) : true,
      enableReview: parsedSchema ? parsedSchema.enableReview : true,
    } : null,
  };
}
function detail(row: PostRow, admin: boolean) {
  return { ...summary(row), body: row.body, coverImage: row.cover_image, editToken: admin ? row.edit_token : undefined, canEdit: admin, canDelete: admin };
}
async function post(db: D1Database, id: string) {
  const row = await db.prepare(selectPost + ' WHERE p.id=? AND p.deleting=0').bind(id).first<PostRow>();
  if (!row) throw missing();
  return row;
}
async function list(request: Request, env: Env) {
  const params = new URL(request.url).searchParams;
  const category = params.get('category');
  const q = params.get('q')?.trim() ?? '';
  const where = ['p.deleting=0'];
  const args: string[] = [];
  if (category) {
    if (!categories.includes(category)) throw fail(422, '分类无效');
    where.push('p.category=?');
    args.push(category);
  }
  if (q) {
    where.push('(instr(lower(p.title),lower(?))>0 OR instr(lower(p.body),lower(?))>0)');
    args.push(q,q);
  }
  const pageNumber = (key: string, fallback: number) => {
    const raw = params.get(key);
    return raw && Number.isSafeInteger(Number(raw)) ? Number(raw) : fallback;
  };
  const limit = Math.min(50, Math.max(1, pageNumber('limit', 20)));
  const offset = Math.max(0, pageNumber('offset', 0));
  const filter = ' WHERE ' + where.join(' AND ');
  const [rows, count, user] = await Promise.all([
    env.DB.prepare(selectPost + filter + ' ORDER BY p.pinned DESC,p.pin_order DESC,p.published_at DESC,p.id DESC LIMIT ? OFFSET ?')
      .bind(...args, limit, offset).all<PostRow>(),
    queryOne(env.DB, 'SELECT COUNT(*) AS total FROM event_posts p' + filter, args), sessionUser(request, env),
  ]);
  return privateJson({ posts: rows.results.map(summary), total: count.total, viewer: { isAdmin: isAdmin(env, user) } });
}

function invalid(field: string): never { throw fail(422, field + ' 无效'); }
function postFields(input: Input, existing: PostRow | null, now: number) {
  const fields: Fields = { updated_at: now };
  for (const key of ['title','body','category','featureType','pinned'] as const) {
    if (!existing && !(key in input)) invalid(key);
  }
  if ('title' in input) {
    if (typeof input.title !== 'string' || !input.title.trim() || input.title.trim().length > 120) invalid('title');
    fields.title = input.title.trim();
  }
  if ('body' in input) {
    if (typeof input.body !== 'string' || input.body.length > 40000) invalid('body');
    fields.body = input.body;
  }
  if ('category' in input) {
    if (typeof input.category !== 'string' || !categories.includes(input.category)) invalid('category');
    fields.category = input.category;
  }
  if ('featureType' in input) {
    if (input.featureType !== 'none' && input.featureType !== 'beatmap_review') invalid('featureType');
    fields.feature_type = input.featureType;
  }
  if ((fields.feature_type ?? existing?.feature_type) === 'none' && !String(fields.body ?? existing?.body ?? '').trim()) invalid('body');
  if ('pinned' in input) {
    if (typeof input.pinned !== 'boolean') invalid('pinned');
    fields.pinned = Number(input.pinned);
  }
  if ('pinOrder' in input) {
    if (!Number.isSafeInteger(input.pinOrder)) invalid('pinOrder');
    fields.pin_order = Number(input.pinOrder);
  }
  if ('publishedAt' in input || !existing) {
    if (input.publishedAt != null && !Number.isSafeInteger(input.publishedAt)) invalid('publishedAt');
    const ts = Number(input.publishedAt ?? existing?.published_at ?? now);
    if (ts < 0 || ts > now + 60_000 || Number.isNaN(new Date(ts).getTime())) invalid('publishedAt');
    fields.published_at = ts;
  }
  if ('coverImage' in input) {
    const url = input.coverImage;
    if (url !== null && (typeof url !== 'string' || !sanitizeEventImageUrl(url))) throw fail(422, '封面仅支持已上传的图片或 osu! 官方图片链接');
    fields.cover_image = typeof url === 'string' ? sanitizeEventImageUrl(url) : null;
  }
  if ('notifyUsers' in input && typeof input.notifyUsers !== 'boolean') invalid('notifyUsers');
  return fields;
}
function configFields(input: unknown): Fields {
  if (!object(input)) invalid('reviewConfig');
  const limits: Record<string, number> = { title: 120, description: 4000, qqGroup: 32, qqGroupNote: 200 };
  const fields: Fields = {};
  for (const [key, col] of Object.entries({ title: 'title', description: 'description', qqGroup: 'qq_group', qqGroupNote: 'qq_group_note' })) {
    const value = input[key];
    if (key in input) {
      if (typeof value !== 'string') invalid(key);
      if (value.length > limits[key]) invalid(key);
      fields[col] = value;
    }
  }
  if ('deadlineAt' in input) {
    if (input.deadlineAt !== null && !Number.isSafeInteger(input.deadlineAt)) invalid('deadlineAt');
    fields.deadline_at = input.deadlineAt === null ? null : Number(input.deadlineAt);
  }
  if ('isOpen' in input) {
    if (typeof input.isOpen !== 'boolean') invalid('isOpen');
    fields.is_open = Number(input.isOpen);
  }
  if ('requireQq' in input) {
    if (typeof input.requireQq !== 'boolean') invalid('requireQq');
    fields.require_qq = Number(input.requireQq);
  }
  if ('maxPerUser' in input) {
    if (!Number.isSafeInteger(input.maxPerUser)) invalid('maxPerUser');
    fields.max_per_user = Math.max(1, Math.min(10, Number(input.maxPerUser)));
  }
  if ('formSchema' in input) {
    if (input.formSchema === null) {
      fields.form_schema_json = null;
    } else {
      let normalized: EventFormSchema;
      try {
        normalized = validateAndNormalizeFormSchema(input.formSchema);
      } catch (err) {
        throw fail(422, err instanceof Error ? err.message : '表单配置无效');
      }
      const encoded = JSON.stringify(normalized);
      if (encoded.length > EVENT_FORM_MAX_JSON_BYTES) throw fail(422, '表单配置体积过大');
      fields.form_schema_json = encoded;
    }
  }
  return fields;
}
function insert(db: D1Database, table: string, fields: Fields) {
  const cols = Object.keys(fields);
  return db.prepare('INSERT INTO ' + table + ' (' + cols.join(',') + ') VALUES (' + cols.map(() => '?').join(',') + ')').bind(...Object.values(fields));
}
const assignments = (fields: Fields) => Object.keys(fields).map(key => key + '=?').join(',');
function sender(user: Viewer) { return { osu_id: user.osu_id, username: user.username, avatar: user.avatar ?? '' }; }

async function save(request: Request, env: Env, postId?: string) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  await ensureEventPostsSchema(env.DB);
  const input = await readInput(request, 128 * 1024);
  const existing = postId ? await post(env.DB, postId) : null;
  const id = postId ?? crypto.randomUUID();
  const now = Date.now();
  const token = crypto.randomUUID();
  const fields: Fields = { ...postFields(input, existing, now), edit_token: token };
  const editToken = 'editToken' in input ? input.editToken : existing?.edit_token;
  if (existing && editToken !== null && typeof editToken !== 'string') invalid('editToken');
  const batch = [existing
    ? env.DB.prepare('UPDATE event_posts SET ' + assignments(fields) + ' WHERE id=? AND deleting=0 AND edit_token IS ?')
      .bind(...Object.values(fields), id, editToken)
    : insert(env.DB, 'event_posts', { id, author_id: a.user.id, created_at: now, ...fields })];
  if ((fields.feature_type ?? existing?.feature_type) === 'beatmap_review') {
    batch.push(env.DB.prepare(`INSERT OR IGNORE INTO event_review_configs(post_id,title,updated_by,updated_at)
      SELECT id,title,?,? FROM event_posts WHERE id=? AND feature_type='beatmap_review' AND deleting=0 AND edit_token=?`).bind(a.user.id, now, id, token));
    if ('reviewConfig' in input) {
      const config: Fields = { ...configFields(input.reviewConfig), updated_by: a.user.id, updated_at: now };
      let configUpdate: D1PreparedStatement | undefined;
      if (existing && 'description' in config && !('form_schema_json' in config)) {
        const currentReview = await queryOne(env.DB,
          'SELECT description, form_schema_json AS formSchemaJson FROM event_review_configs WHERE post_id=?', [id]);
        if (typeof currentReview?.formSchemaJson === 'string' && currentReview.formSchemaJson) {
          const parsed = parseStoredFormSchema(currentReview.formSchemaJson);
          if (parsed) {
            const prevDescription = typeof currentReview.description === 'string' ? currentReview.description : '';
            const cleaned = stripDuplicateLegacyNotice(parsed, prevDescription);
            if (cleaned !== parsed) {
              configUpdate = env.DB.prepare(
                'UPDATE event_review_configs SET ' + assignments(config) +
                ', form_schema_json=CASE WHEN form_schema_json=? AND description=? THEN ? ELSE form_schema_json END WHERE post_id IN (SELECT id FROM event_posts WHERE id=? AND edit_token=? AND deleting=0)',
              ).bind(...Object.values(config), currentReview.formSchemaJson, prevDescription, JSON.stringify(cleaned), id, token);
            }
          }
        }
      }
      batch.push(configUpdate ?? env.DB.prepare('UPDATE event_review_configs SET ' + assignments(config) + ' WHERE post_id IN (SELECT id FROM event_posts WHERE id=? AND edit_token=? AND deleting=0)')
        .bind(...Object.values(config), id, token));
    }
  } else if (input.reviewConfig != null) invalid('reviewConfig');
  if (!existing && input.notifyUsers === true) {
    await ensureNotificationPrefsSchema(env.DB);
    batch.push(env.DB.prepare(`INSERT INTO notifications(user_id,type,payload)
      SELECT u.id,'event_post_published',? FROM users u JOIN user_notification_prefs n ON n.user_id=u.id
      WHERE n.notify_updates=1 AND u.id<>? AND COALESCE(u.status,'normal')<>'banned' AND COALESCE(u.is_system_user,0)=0`)
      .bind(JSON.stringify({ postId: id, title: fields.title, category: fields.category, from: sender(a.user) }), a.user.id));
  }
  const [saved] = await withEventMediaReferences(env.DB, batch, fields.body, fields.cover_image);
  if (!saved.meta.changes) throw fail(409, '文章已被他人修改，请刷新后重试');
  return privateJson({ post: detail(await post(env.DB, id), true) }, existing ? 200 : 201);
}

async function deletePost(request: Request, env: Env, id: string) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  await ensureEventPostsSchema(env.DB);
  // Close admission before enumerating objects. A retry can resume after an R2 failure.
  const marked = await env.DB.prepare('UPDATE event_posts SET deleting=1 WHERE id=?').bind(id).run();
  if (!marked.meta.changes) throw missing();
  await finishDeletingPost(env, id);
  return privateJson({ ok: true });
}

async function finishDeletingPost(env: Env, id: string) {
  for (;;) {
    const files = await queryAll(env.DB, 'SELECT id,osz_r2_key FROM event_review_submissions WHERE post_id=? AND osz_r2_key IS NOT NULL LIMIT 100', [id]);
    if (!files.length) break;
    await env.SOUNDS.delete(files.map(file => file.osz_r2_key));
    await env.DB.batch(files.map(file => env.DB.prepare('UPDATE event_review_submissions SET osz_r2_key=NULL WHERE id=? AND osz_r2_key=?').bind(file.id, file.osz_r2_key)));
  }
  const tables = ['event_post_comments','event_review_submissions','event_review_reviewers','event_review_configs'];
  await env.DB.batch([env.DB.prepare('DELETE FROM event_review_submission_notes WHERE submission_id IN (SELECT id FROM event_review_submissions WHERE post_id=?)').bind(id), ...tables.map(table => env.DB.prepare('DELETE FROM ' + table + ' WHERE post_id=?').bind(id)),
    env.DB.prepare('DELETE FROM event_posts WHERE id=?').bind(id)]);
}

export async function cleanupDeletingEventPosts(env: Env) {
  await ensureEventPostsSchema(env.DB);
  const rows = await queryAll(env.DB, 'SELECT id FROM event_posts WHERE deleting=1 ORDER BY id LIMIT 10');
  for (const row of rows) await finishDeletingPost(env, row.id);
}
const commentSelect = `SELECT c.id,c.rowid AS orderRow,c.post_id AS postId,c.parent_id AS parentId,c.author_id,c.body,c.created_at AS createdAt,
  u.osu_id,u.username,u.avatar FROM event_post_comments c JOIN users u ON c.author_id=u.id`;
type CommentRow = Pick<PostRow,'author_id'|'id'|'body'|'username'|'avatar'|'osu_id'> & { postId: string; parentId: string | null; createdAt: number; orderRow: number };
function comment(row: CommentRow, viewer: Viewer | null, admin: boolean) {
  return { id: row.id, postId: row.postId, parentId: row.parentId, createdAt: row.createdAt, body: row.body,
    author: author(row), canDelete: admin || row.author_id === viewer?.id };
}
async function commentsData(request: Request, env: Env, id: string, viewer: Viewer | null) {
  const cursor = readDetailCursor(request, 'commentsCursor', true);
  const rows = await env.DB.prepare(commentSelect + ' WHERE c.post_id=?' + (cursor ? ' AND (c.created_at,c.rowid)>(?,?)' : '') +
    ' ORDER BY c.created_at,c.rowid LIMIT ?').bind(id,...(cursor ?? []), DETAIL_PAGE_SIZE+1).all<CommentRow>();
  const page = detailPage(rows.results, c => [c.createdAt,c.orderRow]);
  return { comments: page.items.map(r => comment(r, viewer, isAdmin(env, viewer))), commentsNextCursor: page.nextCursor };
}
async function getDetail(request: Request, env: Env, id: string) {
  const [row, viewer] = await Promise.all([post(env.DB, id),sessionUser(request, env)]);
  const article = detail(row, isAdmin(env, viewer));
  if (new URL(request.url).searchParams.get('view') === 'summary') return privateJson({ post: article });
  const [comments, reviewData] = await Promise.all([commentsData(request, env, id, viewer),
    row.feature_type === 'beatmap_review' ? review.eventReviewDetailData(request, env, id) : null]);
  return privateJson({ post: article, ...comments, review: reviewData });
}
async function addComment(request: Request, env: Env, postId: string) {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  await ensureEventPostsSchema(env.DB);
  const input = await readInput(request, 16 * 1024);
  if (typeof input.body !== 'string' || !input.body.trim() || input.body.trim().length > 1000) invalid('body');
  const parent = input.parentId ?? null;
  if (parent !== null && typeof parent !== 'string') invalid('parentId');
  const id = crypto.randomUUID();
  const now = Date.now();
  // Resolve both the thread root and the notification recipient inside the same D1 transaction.
  const result = await withEventMediaReferences(env.DB, [
    env.DB.prepare(`INSERT INTO event_post_comments(id,post_id,parent_id,author_id,body,created_at)
      SELECT ?,p.id,COALESCE(c.parent_id,c.id),?,?,? FROM event_posts p
      LEFT JOIN event_post_comments c ON c.post_id=p.id AND c.id=?
      WHERE p.id=? AND p.deleting=0 AND (? IS NULL OR c.id IS NOT NULL)`)
      .bind(id, a.user.id, input.body.trim(), now, parent, postId, parent),
    env.DB.prepare(`INSERT INTO notifications(user_id,type,payload)
      SELECT COALESCE(c.author_id,p.author_id),?,json_object('postId',p.id,'title',p.title,'commentId',?,'from',json(?))
      FROM event_posts p JOIN event_post_comments created ON created.post_id=p.id AND created.id=?
      LEFT JOIN event_post_comments c ON c.post_id=p.id AND c.id=? WHERE COALESCE(c.author_id,p.author_id)<>?`)
      .bind(parent === null ? 'event_post_comment' : 'event_post_reply', id, JSON.stringify(sender(a.user)), id, parent, a.user.id),
  ], input.body);
  if (!result[0].meta.changes) throw fail(404, '文章或评论不存在');
  const row = await env.DB.prepare(commentSelect + ' WHERE c.id=?').bind(id).first<CommentRow>();
  if (!row) throw fail(404, '评论不存在');
  return privateJson({ comment: comment(row, a.user, isAdmin(env, a.user)) }, 201);
}
async function deleteComment(request: Request, env: Env, postId: string, id: string) {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  const row = await queryOne(env.DB, 'SELECT author_id FROM event_post_comments WHERE id=? AND post_id=?', [id, postId])
    .catch(review.missingEventTable);
  if (!row) throw fail(404, '评论不存在');
  if (row.author_id !== a.user.id && !isAdmin(env, a.user)) throw fail(403, '无权删除');
  await ensureEventPostsSchema(env.DB);
  await env.DB.batch([
    env.DB.prepare('UPDATE event_post_comments SET parent_id=NULL WHERE post_id=? AND parent_id=?').bind(postId,id),
    env.DB.prepare('DELETE FROM event_post_comments WHERE post_id=? AND id=?').bind(postId,id),
  ]);
  return privateJson({ ok: true });
}

const imageTypes = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' } as const;
function imageExtension(bytes: Uint8Array): keyof typeof imageTypes | null {
  const starts = (...prefix: number[]) => prefix.every((byte, i) => bytes[i] === byte);
  if (starts(0xff, 0xd8, 0xff)) return 'jpg';
  if (starts(137,80,78,71,13,10,26,10)) return 'png';
  const signature = String.fromCharCode(...bytes.subarray(0,12));
  if (signature.startsWith('GIF87a') || signature.startsWith('GIF89a')) return 'gif';
  if (signature.startsWith('RIFF') && signature.slice(8) === 'WEBP') return 'webp';
  return null;
}
function ignoreMissingTable(err: unknown): null {
  if (/no such table/i.test(String(err))) return null;
  throw err;
}

async function mediaUpload(request: Request, env: Env) {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  if (!isAdmin(env, a.user)) {
    const [isReviewer, isPostAuthor, hasActiveQueue] = await Promise.all([
      queryOne(env.DB, 'SELECT 1 FROM event_review_reviewers WHERE osu_id=? LIMIT 1', [a.user.osu_id])
        .catch(ignoreMissingTable),
      queryOne(env.DB, 'SELECT 1 FROM event_posts WHERE author_id=? AND deleting=0 LIMIT 1', [a.user.id])
        .catch(ignoreMissingTable),
      queryOne(
        env.DB,
        'SELECT 1 FROM mod_queues q JOIN mod_queue_submissions s ON s.queue_user_id=q.user_id WHERE q.user_id=? AND s.submitter_id<>? LIMIT 1',
        [a.user.id, a.user.id],
      ).catch(ignoreMissingTable),
    ]);
    if (!isReviewer && !isPostAuthor && !hasActiveQueue) {
      throw fail(403, '需要管理员、活动作者、审核员或有效审图队列负责人权限');
    }
  }
  await ensureEventPostsSchema(env.DB);
  const max = 10 * 1024 * 1024;
  const bytes = await readBoundedBody(request, max + 256 * 1024);
  const form = await new Response(bytes, { headers: request.headers }).formData().catch(() => { throw fail(400, '上传表单无效'); });
  const file = form.get('file');
  if (!(file instanceof File)) invalid('file');
  if (file.size > max) throw fail(413, '图片超过 10 MiB');
  const ext = imageExtension(new Uint8Array(await file.slice(0,12).arrayBuffer()));
  if (!ext || file.name.split('.').pop()?.toLowerCase().replace(/^jpeg$/, 'jpg') !== ext ||
      (file.type && file.type !== 'application/octet-stream' && file.type !== imageTypes[ext])) invalid('图片格式');
  const id = crypto.randomUUID() + '.' + ext;
  const key = 'event-posts/media/' + id;
  const contentType = imageTypes[ext];
  // Reserve capacity in one SQLite statement before writing the object.
  const userRoom = '(SELECT COUNT(*) < 50 AND COALESCE(SUM(size),0)+? <= 104857600 FROM event_media WHERE uploaded_by=?)';
  const globalRoom = '(SELECT COUNT(*) < 2000 AND COALESCE(SUM(size),0)+? <= 2147483648 FROM event_media)';
  const admin = isAdmin(env, a.user);
  const reserved = await env.DB.prepare(`INSERT INTO event_media(id,r2_key,size,content_type,uploaded_by,created_at)
    SELECT ?,?,?,?,?,? WHERE ? OR (${userRoom} AND ${globalRoom})`)
    .bind(id, key, file.size, contentType, a.user.id, Date.now(), Number(admin), file.size, a.user.id, file.size).run();
  if (!reserved.meta.changes) {
    const room = await env.DB.prepare('SELECT ' + userRoom + ' AS available').bind(file.size, a.user.id).first<{ available: number }>();
    if (!room?.available) throw fail(413, '图片存储空间已达上限，请清理未使用的旧图或联系管理员');
    throw fail(507, '站点图片存储空间已满，请稍后再试');
  }
  try {
    await env.SOUNDS.put(key, file, { httpMetadata: { contentType } });
  } catch (error) {
    await env.SOUNDS.delete(key);
    await env.DB.prepare('DELETE FROM event_media WHERE id=?').bind(id).run();
    throw error;
  }
  return privateJson({ url: '/api/events/media/' + id, key, contentType, size: file.size }, 201);
}
export async function cleanupOrphanEventMedia(env: Env, { graceMs = 86_400_000, limit = 200 } = {}) {
  await ensureEventPostsSchema(env.DB);
  await ensureModQueueSchema(env.DB);
  await ensureEventMediaGc(env.DB);
  const url = "('/api/events/media/' || m.id)";
  const batchSize = Math.max(0, Math.min(200, Math.floor(limit)));
  const adminOsuIds = parseIdList(env.ADMIN_OSU_IDS);
  const adminIdClause = adminOsuIds.length ? ` OR u.osu_id IN (${adminOsuIds.join(',')})` : '';
  const unreferenced = `NOT EXISTS (SELECT 1 FROM event_posts WHERE deleting=0 AND (cover_image=${url} OR instr(body,${url})>0))
    AND NOT EXISTS (
      SELECT 1 FROM event_post_comments c
      JOIN event_posts p ON p.id=c.post_id AND p.deleting=0
      LEFT JOIN users u ON u.id=c.author_id
      WHERE instr(c.body,${url})>0
        AND (c.author_id=p.author_id OR u.role IN ('admin','superadmin')${adminIdClause})
    )
    AND NOT EXISTS (SELECT 1 FROM event_review_submissions WHERE instr(review_note,${url})>0)
    AND NOT EXISTS (SELECT 1 FROM event_review_submission_notes WHERE instr(note,${url})>0)
    AND NOT EXISTS (SELECT 1 FROM mod_queue_submissions WHERE submitter_id<>queue_user_id AND instr(owner_note,${url})>0)`;
  await env.DB.prepare(`INSERT OR IGNORE INTO event_media_gc(id,r2_key)
    SELECT id,r2_key FROM event_media m WHERE created_at <= ?
    AND NOT EXISTS (SELECT 1 FROM event_media_gc g WHERE g.id=m.id)
    AND ${unreferenced}
    ORDER BY created_at,id LIMIT ?`).bind(Date.now() - graceMs, batchSize).run();
  // Move the selected batch to the tail before doing I/O, in one statement. If a worker
  // stops or an entire batch fails, the next run still reaches older unattempted work.
  // Recheck even old queued tasks. An earlier metadata restore could have revived a reference.
  const rows = await env.DB.prepare(`WITH picked AS MATERIALIZED (
      SELECT m.rowid AS old_id FROM event_media_gc m WHERE ${unreferenced}
      AND NOT EXISTS (SELECT 1 FROM event_media e WHERE e.r2_key=m.r2_key AND e.id<>m.id)
      ORDER BY m.rowid LIMIT ?
    ), positions AS MATERIALIZED (
      SELECT old_id,ROW_NUMBER() OVER (ORDER BY old_id) AS n FROM picked
    ), tail AS MATERIALIZED (SELECT MAX(rowid) AS last_id FROM event_media_gc)
    UPDATE event_media_gc SET rowid=(SELECT last_id FROM tail)
      +(SELECT n FROM positions WHERE old_id=event_media_gc.rowid)
    WHERE rowid IN (SELECT old_id FROM picked) RETURNING id,r2_key`).bind(batchSize).all<{id: string; r2_key: string}>();
  let deleted = 0;
  for (const row of rows.results) {
    try { await env.SOUNDS.delete(row.r2_key); } catch { continue; }
    const [result] = await env.DB.batch([
      env.DB.prepare('DELETE FROM event_media WHERE id=? AND r2_key=?').bind(row.id, row.r2_key),
      env.DB.prepare('DELETE FROM event_media_gc WHERE id=? AND r2_key=?').bind(row.id, row.r2_key),
    ]);
    deleted += result.meta.changes;
  }
  return { deleted };
}

async function mediaRead(request: Request, env: Env, id: string) {
  const match = /^[0-9a-f-]{36}\.(jpg|png|webp|gif)$/i.exec(id);
  if (!match) throw fail(404, '图片不存在');
  const key = 'event-posts/media/' + id;
  const obj = request.method === 'HEAD' ? await env.SOUNDS.head(key) : await env.SOUNDS.get(key);
  if (!obj) throw fail(404, '图片不存在');
  return new Response(request.method === 'HEAD' ? null : (obj as R2ObjectBody).body, { headers: {
    'Content-Type': imageTypes[match[1].toLowerCase() as keyof typeof imageTypes], 'Content-Length': String(obj.size),
    'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff',
  } });
}

export async function eventPostsRoute(request: Request, env: Env, path: string): Promise<Response> {
  try {
    const method = request.method;
    const [resource, id, action, target, item, suffix, ...rest] = path.slice('/api/events/'.length).split('/');
    if (resource === 'media' && id && action === undefined && (method === 'GET' || method === 'HEAD')) {
      return await mediaRead(request, env, id);
    }
    // A bookmarked singleton used to initialize its default configuration on the first GET.
    if (method === 'GET' && path === '/api/events/posts/newcomer-event') await ensureNewcomerEventSchema(env.DB);
    // Write handlers initialize the schema only after authentication and permission checks.
    if (method === 'GET' && resource === 'posts' && action !== 'review') await ensureEventPostsSchema(env.DB);
    if (resource === 'media') {
      if (method === 'POST' && id === undefined) return await mediaUpload(request, env);
    } else if (resource === 'manageable-reviews' && id === undefined) {
      if (method === 'GET') return await review.apiManageableEventReviewsGet(request, env);
    } else if (resource === 'posts' && id === undefined) {
      if (method === 'GET') return await list(request, env);
      if (method === 'POST') return await save(request, env);
    } else if (resource === 'posts' && id && /^[a-z0-9_-]{4,64}$/.test(id) && !rest.length) {
      if (action === undefined) {
        if (method === 'GET') return await getDetail(request, env, id);
        if (method === 'PATCH') return await save(request, env, id);
        if (method === 'DELETE') return await deletePost(request, env, id);
      }
      if (action === 'comments' && item === undefined) {
        if (target === undefined && method === 'GET') {
          if (!await env.DB.prepare('SELECT 1 FROM event_posts WHERE id=? AND deleting=0').bind(id).first()) throw missing();
          return privateJson(await commentsData(request, env, id, await sessionUser(request, env)));
        }
        if (target === undefined && method === 'POST') return await addComment(request, env, id);
        if (target && method === 'DELETE') return await deleteComment(request, env, id, target);
      }
      if (action === 'review' && suffix === undefined) {
        if (target === undefined && method === 'GET') return await review.apiEventReviewGet(request, env, id);
        if (target === 'config' && item === undefined && method === 'PUT') return await review.apiEventReviewConfigPut(request, env, id);
        if (target === 'reviewers') {
          if (item === undefined && method === 'POST') return await review.apiEventReviewReviewerAdd(request, env, id);
          if (item && method === 'PATCH') return await review.apiEventReviewReviewerPatch(request, env, id, item);
          if (item && method === 'DELETE') return await review.apiEventReviewReviewerDelete(request, env, id, item);
        }
        if (target === 'submissions') {
          if (item === undefined && method === 'POST') return await review.apiEventReviewSubmit(request, env, id);
          if (item && method === 'PATCH') return await review.apiEventReviewSubmissionPatch(request, env, id, item);
          if (item && method === 'DELETE') return await review.apiEventReviewSubmissionDelete(request, env, id, item);
        }
      }
      if (action === 'review' && target === 'submissions' && item && (method === 'GET' || method === 'HEAD')) {
        if (suffix === 'cover') return await review.apiEventReviewSubmissionCoverGet(request, env, id, item);
        if (suffix === 'osz') return await review.apiEventReviewSubmissionOszGet(request, env, id, item);
      }
    }
    throw fail(404, '接口不存在');
  } catch (error) { return errorResponse(error, 'eventPosts'); }
}
