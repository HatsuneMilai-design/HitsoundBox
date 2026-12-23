/**
 * editorSaves.ts — 编辑器云端保存（2026-10-08，「文件 → 保存」登录后上传；「文件 → 历史记录」读回）。
 *
 * 存储模型：
 * - 文件（音频 / 背景 / 内嵌音效 / 版本清单 JSON）按 SHA-256 内容寻址、按账号隔离：R2 `editor/<用户 id>/<哈希>`，
 *   D1 editor_blobs 一行一个。同一首歌的音频多次保存只存一份；上传时服务端重算哈希，与地址不符直接拒绝。
 * - 版本（editor_saves）：每次保存一行，记清单哈希 + 引用的全部文件哈希；同一文件（file_key）最多保留
 *   EDITOR_VERSIONS_PER_FILE 版，更早的自动删除；与上一版清单相同则不新增（unchanged）。
 * - 回收：删版本 / 淘汰旧版后，不再被该账号任何版本引用的文件连同 R2 对象一并删除；删版本或容量将满时，
 *   顺手回收超过一天、从未被任何版本引用的文件（中途失败的上传）。
 * - 用量：editor_usage 由 editor_blobs 上的触发器实时维护（配额检查读 1 行，不扫全表——D1 读取量教训见 fileCounts.ts）。
 *
 * 安全：全部端点要求登录，写操作再过 statusGuard（封禁 / 暂停不能写）；所有查询都带 user_id，别人的版本 / 文件一律 404
 * （不区分「不存在」与「无权」）；单文件 50MB、每人默认 100MB（后台「系统」页 maxEditorStorageMBPerUser 可调；管理员不限）、每人最多 100 个文件 × 20 版；
 * 下载一律 application/octet-stream + attachment + `CSP: sandbox` + no-store，上传的内容不会被当网页执行或被共享缓存。
 * 写操作的跨站 Origin 拒绝 / 限流在 worker.ts（文件上传单独一个限流桶，见 rateLimit.ts）。
 *
 * 表由 Worker 首次访问编辑器接口时自建（本机令牌没有远端迁移权限，同 rate_limits / fileCounts）；migrations/0005 留档。
 */
import type { Env } from './env';
import type { CloudSaveMeta } from '../../src/editor/cloud/cloudApi';
import { extractCloudSaveMeta, validateCloudManifest } from '../../src/editor/cloud/cloudManifestPolicy';
import { isAdmin, json, requireAuth, requireWriter, errorResponse } from './guards';
import { SQL_EDITOR_BLOB_EXISTS, SQL_EDITOR_SAVE_FILES, SQL_EDITOR_SAVE_HISTORY, SQL_EDITOR_SAVE_LATEST,
  SQL_EDITOR_SAVE_META, SQL_EDITOR_SAVES_LIST, SQL_EDITOR_SAVES_PAGE } from './hotQueries';
import { ensureSchemaOnce } from './schemaOnce';
import { maxEditorStorageBytesPerUser } from './settings';
import { readBoundedBody } from './bodyLimit';
import { ensureEditorReservations, reserveEditorBlob, putReservedEditorBlob, withEditorAccountLock,
  finishEditorBlobDeletions, type EditorBlobDeletion,
  editorBlobObjectKey, editorBlobDeletionStatement, deleteRegisteredEditorBlobs, cleanupExpiredEditorBlobs, EDITOR_ORPHAN_TTL_MS } from './editorBlobReservations';
import { readStoredEditorManifest, registeredEditorBlobSizes as existingBlobs, validateStoredEditorManifest } from './editorManifestValidation';

export const EDITOR_BLOB_MAX_BYTES = 50 * 1024 * 1024;
export const EDITOR_VERSIONS_PER_FILE = 20;
export const EDITOR_MAX_FILES = 100;
export const EDITOR_SAVE_MAX_BLOBS = 1000;
const EDITOR_LIST_LIMIT = 200;
const SHA_RE = /^[0-9a-f]{64}$/;
const FILE_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SAVE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const EDITOR_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS editor_blobs (
     user_id INTEGER NOT NULL,
     sha256 TEXT NOT NULL,
     size INTEGER NOT NULL,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (user_id, sha256)
   )`,
  `CREATE TABLE IF NOT EXISTS editor_usage (
     user_id INTEGER PRIMARY KEY,
     bytes INTEGER NOT NULL DEFAULT 0
   )`,
  `CREATE TRIGGER IF NOT EXISTS trg_editor_blobs_usage_ins AFTER INSERT ON editor_blobs BEGIN
     INSERT OR IGNORE INTO editor_usage (user_id, bytes) VALUES (NEW.user_id, 0);
     UPDATE editor_usage SET bytes = bytes + NEW.size WHERE user_id = NEW.user_id;
   END`,
  `CREATE TRIGGER IF NOT EXISTS trg_editor_blobs_usage_del AFTER DELETE ON editor_blobs BEGIN
     UPDATE editor_usage SET bytes = MAX(0, bytes - OLD.size) WHERE user_id = OLD.user_id;
   END`,
  `CREATE TABLE IF NOT EXISTS editor_saves (
     id TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL,
     file_key TEXT NOT NULL,
     name TEXT NOT NULL,
     manifest TEXT NOT NULL,
     blobs TEXT NOT NULL,
     size INTEGER NOT NULL,
     created_at INTEGER NOT NULL
   )`,
  'CREATE INDEX IF NOT EXISTS idx_editor_saves_user_time ON editor_saves(user_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_editor_saves_user_file ON editor_saves(user_id, file_key, created_at)',
  `CREATE TABLE IF NOT EXISTS editor_save_meta (
     save_id TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL,
     meta_json TEXT NOT NULL
   )`,
  'CREATE INDEX IF NOT EXISTS idx_editor_save_meta_user ON editor_save_meta(user_id)',
  `CREATE TABLE IF NOT EXISTS editor_transfers (
     id TEXT PRIMARY KEY, sender_id INTEGER NOT NULL, recipient_id INTEGER NOT NULL, recipient_osu_id INTEGER NOT NULL,
     sender_osu_id INTEGER NOT NULL, sender_username TEXT NOT NULL, sender_avatar TEXT NOT NULL,
     source_save_id TEXT NOT NULL, file_key TEXT NOT NULL, name TEXT NOT NULL,
     manifest TEXT NOT NULL, blobs TEXT NOT NULL, size INTEGER NOT NULL,
     created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
     status TEXT NOT NULL CHECK(status IN ('pending','accepted','completed','rejected','expired')),
     settled_at INTEGER
   )`,
  'CREATE INDEX IF NOT EXISTS idx_editor_transfers_inbox ON editor_transfers(recipient_id,status,expires_at,created_at)',
  'CREATE INDEX IF NOT EXISTS idx_editor_transfers_sender ON editor_transfers(sender_id,status)',
  'CREATE INDEX IF NOT EXISTS idx_editor_transfers_expiry ON editor_transfers(status,expires_at)',
  'CREATE INDEX IF NOT EXISTS idx_editor_transfers_settled ON editor_transfers(status,settled_at)',
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_editor_transfers_active_snapshot ON editor_transfers(sender_id,recipient_id,manifest)
     WHERE status IN ('pending','accepted')`,
  `CREATE TABLE IF NOT EXISTS editor_transfer_blobs (
     transfer_id TEXT NOT NULL, user_id INTEGER NOT NULL, sha256 TEXT NOT NULL,
     PRIMARY KEY(transfer_id,sha256)
   )`,
  'CREATE INDEX IF NOT EXISTS idx_editor_transfer_blob_owner ON editor_transfer_blobs(user_id,sha256)',
  `CREATE TABLE IF NOT EXISTS workshop_projects (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, name TEXT NOT NULL, manifest TEXT NOT NULL,
    blobs TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_workshop_projects_owner ON workshop_projects(user_id,created_at,id)',
  `CREATE TABLE IF NOT EXISTS workshop_project_blobs (
    project_id TEXT NOT NULL, user_id INTEGER NOT NULL, sha256 TEXT NOT NULL,
    PRIMARY KEY(project_id,sha256)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_workshop_project_blob_owner ON workshop_project_blobs(user_id,sha256)',
  `CREATE TABLE IF NOT EXISTS editor_skins (
    id TEXT NOT NULL, user_id INTEGER NOT NULL, name TEXT NOT NULL, author TEXT NOT NULL,
    file_count INTEGER NOT NULL, manifest TEXT NOT NULL, blobs TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY(user_id,id)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_editor_skins_owner ON editor_skins(user_id,created_at,id)',
  `CREATE TABLE IF NOT EXISTS editor_skin_blobs (
    skin_id TEXT NOT NULL, user_id INTEGER NOT NULL, sha256 TEXT NOT NULL,
    PRIMARY KEY(user_id,skin_id,sha256)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_editor_skin_blob_owner ON editor_skin_blobs(user_id,sha256)',
];

/** 确保表 / 触发器 / 索引就绪（schemaOnce：版本号已记录就只读 1 行；失败下次再试）。 */
export function ensureEditorSchema(db: D1Database): Promise<unknown> {
  return ensureSchemaOnce(db, 'editor', 5, EDITOR_SCHEMA);
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function usedBytes(db: D1Database, userId: number): Promise<number> {
  const row = await db.prepare('SELECT bytes FROM editor_usage WHERE user_id = ?').bind(userId).first<{ bytes: number }>();
  return row?.bytes ?? 0;
}

/** 存档引用按账号展开一次，避免每个候选对象都遍历该账号的全部清单。 */
async function oldEditorOrphans(env:Env,userId:number) {
  const old = await env.DB.prepare(`SELECT b.sha256 FROM editor_blobs b WHERE b.user_id = ? AND b.created_at < ?
      AND b.sha256 NOT IN (SELECT j.value FROM editor_saves s, json_each(s.blobs) j WHERE s.user_id=? AND j.value IS NOT NULL)
      AND NOT EXISTS(SELECT 1 FROM editor_transfer_blobs t WHERE t.user_id=b.user_id AND t.sha256=b.sha256)
      AND NOT EXISTS(SELECT 1 FROM workshop_project_blobs p WHERE p.user_id=b.user_id AND p.sha256=b.sha256)
      AND NOT EXISTS(SELECT 1 FROM editor_skin_blobs s WHERE s.user_id=b.user_id AND s.sha256=b.sha256)
      LIMIT 2000`)
      .bind(userId, Date.now() - EDITOR_ORPHAN_TTL_MS, userId)
      .all<{ sha256: string }>();
  return old.results.map(r=>r.sha256);
}

export async function collectEditorGarbage(env: Env, userId: number, candidates: string[], sweepOrphans: boolean, checkLease: () => Promise<void>, token: string): Promise<void> {
  const doomed = sweepOrphans ? candidates.concat(await oldEditorOrphans(env,userId)) : candidates;
  if (doomed.length) await deleteRegisteredEditorBlobs(env, userId, doomed, checkLease, token);
}

/** 版本变更和删除待办已同时提交。回收失败不撤销用户操作，用量由后台确认删除后再释放。 */
type CommittedSave = {body:Record<string,unknown>;status:number;marked:EditorBlobDeletion[];token:string};
type SaveContext = Pick<ExecutionContext,'waitUntil'>;
async function finishSaveCleanup(env:Env,userId:number,result:CommittedSave|Response,ctx?:SaveContext) {
  if (result instanceof Response) return result;
  const {body,status,marked,token} = result;
  if (!marked.length) return json(body,status);
  const cleanup = finishEditorBlobDeletions(env,userId,marked,token).then(()=>true,error=>{
    console.error('[editor] save cleanup deferred',error);
    return false;
  });
  // Fast deletes keep the original response. Slow R2 work continues without holding
  // the account lock, and the cron can pick up any unfinished pages after eviction.
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    if (ctx) ctx.waitUntil(cleanup);
    const complete = ctx ? await Promise.race([cleanup,new Promise<boolean>(resolve=>{
      timer=setTimeout(()=>resolve(false),75);
    })]) : await cleanup;
    return json(complete ? body : {...body,cleanupPending:true},status);
  } finally {
    if (timer!==undefined) clearTimeout(timer);
  }
}

const tooBig = () => json({ error: `单个文件不能超过 ${EDITOR_BLOB_MAX_BYTES / 1024 / 1024}MB` }, 413);
const notFound = () => json({ error: '记录不存在' }, 404);

interface SaveRow {
  id: string;
  file_key: string;
  name: string;
  size: number;
  created_at: number;
  manifest?: string;
  blobs?: string;
  sequence?: number;
  version_count?: number;
  meta_json?: string | null;
}

function parseSaveMeta(text: string | null): CloudSaveMeta | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' ||
      !['title', 'artist', 'creator', 'version'].every(key => typeof value[key] === 'string') ||
      !['titleUnicode', 'artistUnicode'].every(key => value[key] === undefined || typeof value[key] === 'string') ||
      !['difficultyCount', 'fileCount'].every(key => Number.isSafeInteger(value[key]) && value[key] > 0) ||
      !['thumbSha', 'backgroundSha'].every(key => value[key] == null || (typeof value[key] === 'string' && SHA_RE.test(value[key])))) return null;
    return value as CloudSaveMeta;
  } catch { return null; }
}

const publicSave = (r: SaveRow) => ({ id: r.id, fileKey: r.file_key, name: r.name, size: r.size, createdAt: r.created_at,
  ...(r.version_count === undefined ? {} : { versionCount: r.version_count }),
  ...(r.meta_json === undefined ? {} : { meta: parseSaveMeta(r.meta_json) }) });

/** 显示名：去控制字符、首尾空白，1–200 字。不合法 → null。 */
function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return s.length >= 1 && s.length <= 200 ? s : null;
}

function validShaList(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > EDITOR_SAVE_MAX_BLOBS) return null;
  if (!raw.every((s) => typeof s === 'string' && SHA_RE.test(s))) return null;
  return [...new Set(raw as string[])];
}

// ── 文件 ─────────────────────────────────────────────────────────────────────

/** POST /api/editor/blobs/check {shas} → {missing}：只报本账号还没有的（不泄露别人有没有）。 */
export async function apiEditorBlobsCheck(request: Request, env: Env): Promise<Response> {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  let body: { shas?: unknown } | null = null;
  try { body = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 1024 * 1024))) as { shas?: unknown } | null; }
  catch (error) {
    if ((error as { status?: number }).status === 413) return errorResponse(error, 'editor.blobs.check');
  }
  const shas = validShaList(body?.shas);
  if (!shas) return json({ error: '参数不合法' }, 400);
  await ensureEditorSchema(env.DB);
  await ensureEditorReservations(env);
  const have = await existingBlobs(env.DB, a.user.id, shas);
  return json({ missing: shas.filter((s) => !have.has(s)) });
}

/** PUT /api/editor/blobs/:sha（原始字节）：校验哈希 / 大小 / 容量后入库；已有 → 200 existed。 */
export async function apiEditorBlobPut(request: Request, env: Env, sha: string): Promise<Response> {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  if (!SHA_RE.test(sha)) return json({ error: '文件标识不合法' }, 400);
  const declared = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > EDITOR_BLOB_MAX_BYTES) return tooBig();
  await ensureEditorSchema(env.DB);
  await ensureEditorReservations(env);
  const userId: number = a.user.id;
  await cleanupExpiredEditorBlobs(env, Date.now(), userId);
  if (await env.DB.prepare(SQL_EDITOR_BLOB_EXISTS).bind(userId, sha).first()) {
    if (await env.DB.prepare('SELECT 1 FROM editor_blob_deletions WHERE user_id=? AND sha256=?').bind(userId,sha).first()) return json({error:'这个文件正在回收，请稍后重试'},409);
    await request.body?.cancel().catch(() => {});
    return json({ ok: true, existed: true });
  }
  let buf: Uint8Array<ArrayBuffer>;
  try { buf = await readBoundedBody(request, EDITOR_BLOB_MAX_BYTES, '单个文件不能超过50MB'); }
  catch (error) { return errorResponse(error, 'editor.blob.read'); }
  if (hex(await crypto.subtle.digest('SHA-256', buf)) !== sha) return json({ error: '文件内容与标识不符' }, 400);
  try {
    let reservation: Awaited<ReturnType<typeof reserveEditorBlob>>;
    const cap = isAdmin(env, a.user) ? null : await maxEditorStorageBytesPerUser(env.DB);
    try { reservation = await reserveEditorBlob(env, userId, sha, buf.byteLength, cap); }
    catch (err) {
      if ((err as { status?: number }).status !== 413) throw err;
      await withEditorAccountLock(env, userId, (check,token) => collectEditorGarbage(env, userId, [], true,check,token));
      reservation = await reserveEditorBlob(env, userId, sha, buf.byteLength, cap);
    }
    if ('existed' in reservation) return json({ ok: true, existed: true });
    await putReservedEditorBlob(env, reservation, buf);
    return json({ ok: true }, 201);
  } catch (err) { return errorResponse(err, 'editor.blob.put'); }
}

/** GET /api/editor/blobs/:sha：只给本人；一律当附件下载、沙箱、不缓存。 */
export async function apiEditorBlobGet(request: Request, env: Env, sha: string): Promise<Response> {
  const a = await requireAuth(request, env);
  if ('res' in a) return a.res;
  if (!SHA_RE.test(sha)) return notFound();
  await ensureEditorSchema(env.DB);
  await ensureEditorReservations(env);
  const userId: number = a.user.id;
  if (!(await env.DB.prepare(SQL_EDITOR_BLOB_EXISTS).bind(userId, sha).first())) {
    return notFound();
  }
  const obj = await env.SOUNDS.get(await editorBlobObjectKey(env.DB,userId,sha));
  if (!obj) return notFound();
  return new Response(obj.body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(obj.size),
      'Content-Disposition': 'attachment',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "sandbox; default-src 'none'",
    },
  });
}

// ── 版本 ─────────────────────────────────────────────────────────────────────

/** POST /api/editor/saves {fileKey, name, manifest, blobs}：引用的文件必须都已上传；同清单不新增；超 20 版淘汰。 */
export async function apiEditorSaveCreate(request: Request, env: Env,ctx?:SaveContext): Promise<Response> {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  let body: Record<string, unknown> | null = null;
  try { body = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 512 * 1024))) as Record<string, unknown> | null; }
  catch (error) {
    if ((error as { status?: number }).status === 413) return errorResponse(error, 'editor.save.read');
  }
  const fileKey = body?.fileKey;
  const name = cleanName(body?.name);
  const manifest = body?.manifest;
  const blobs = validShaList(body?.blobs);
  if (typeof fileKey !== 'string' || !FILE_KEY_RE.test(fileKey) || !name || !blobs) {
    return json({ error: '参数不合法' }, 400);
  }
  if (typeof manifest !== 'string' || !SHA_RE.test(manifest) || !blobs.includes(manifest)) {
    return json({ error: '参数不合法' }, 400);
  }
  await ensureEditorSchema(env.DB);
  const userId: number = a.user.id;
  const result = await withEditorAccountLock(env,userId,async(checkLease,token)=>{
  const have = await existingBlobs(env.DB, userId, blobs);
  if (have.size !== blobs.length) return json({ error: '有文件还没上传完成，请重新保存' }, 400);
  const latest = await env.DB.prepare(SQL_EDITOR_SAVE_LATEST).bind(userId, fileKey).first<SaveRow>();
  let meta: CloudSaveMeta;
  try { meta = await validateStoredEditorManifest(env, userId, manifest, have, latest?.manifest === manifest ? 'existing' : 'save'); }
  catch (error) { return errorResponse(error, 'editor.save.manifest'); }
  await checkLease();

  if (latest && latest.manifest === manifest) {
    return json({ save: { ...publicSave(latest), meta }, unchanged: true });
  }
  if (!latest) {
    const files = await env.DB.prepare('SELECT COUNT(DISTINCT file_key) AS n FROM editor_saves WHERE user_id = ?')
      .bind(userId)
      .first<{ n: number }>();
    if ((files?.n ?? 0) >= EDITOR_MAX_FILES) {
      return json({ error: `云端文件数已达上限（${EDITOR_MAX_FILES} 个），请先删除不需要的文件` }, 400);
    }
  }

  const row: SaveRow = {
    id: crypto.randomUUID(),
    file_key: fileKey,
    name,
    size: [...have.values()].reduce((s, n) => s + n, 0),
    created_at: Math.max(Date.now(),latest?.created_at ?? 0),
  };
  const oldVersions = `SELECT id FROM editor_saves WHERE user_id = ? AND file_key = ?
    ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?`;
  const insertedSave = 'EXISTS (SELECT 1 FROM editor_saves WHERE id = ? AND user_id = ?)';
  const pruneArgs = [userId, userId, fileKey, EDITOR_VERSIONS_PER_FILE, row.id, userId];
  // 账号锁固定候选集，新版本排第一（同时间按 rowid），实际登记时再检查所有剩余引用。
  const retiring = latest ? await env.DB.prepare(`SELECT blobs FROM editor_saves WHERE user_id=? AND file_key=?
    ORDER BY created_at DESC,rowid DESC LIMIT -1 OFFSET ?`)
    .bind(userId,fileKey,EDITOR_VERSIONS_PER_FILE-1).all<{blobs:string}>() : null;
  const candidates = retiring?.results.flatMap(r=>JSON.parse(r.blobs) as string[]) ?? [];
  const [inserted, , , , marked] = await env.DB.batch<EditorBlobDeletion>([
    env.DB.prepare(`INSERT INTO editor_saves (id, user_id, file_key, name, manifest, blobs, size, created_at)
    SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM editor_account_locks WHERE user_id=? AND token=? AND lease_until>?)
      AND NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN editor_blobs b ON b.user_id=? AND b.sha256=j.value
        LEFT JOIN editor_blob_deletions d ON d.user_id=b.user_id AND d.sha256=b.sha256 WHERE b.sha256 IS NULL OR d.sha256 IS NOT NULL)`)
      .bind(row.id,userId,fileKey,name,manifest,JSON.stringify(blobs),row.size,row.created_at,
        userId,token,Date.now(),JSON.stringify(blobs),userId),
    env.DB.prepare(`INSERT INTO editor_save_meta (save_id, user_id, meta_json)
      SELECT id, user_id, ? FROM editor_saves WHERE id = ? AND user_id = ?`)
      .bind(JSON.stringify(meta), row.id, userId),
    env.DB.prepare(`DELETE FROM editor_save_meta WHERE user_id = ? AND save_id IN (${oldVersions}) AND ${insertedSave}`)
      .bind(...pruneArgs),
    env.DB.prepare(`DELETE FROM editor_saves WHERE user_id = ? AND id IN (${oldVersions}) AND ${insertedSave}`)
      .bind(...pruneArgs),
    ...(candidates.length ? [editorBlobDeletionStatement(env,userId,candidates,token)] : []),
  ]);
  if (!inserted.meta.changes) throw Object.assign(new Error('云端文件正在更新，请重试'), { status: 409 });

  return {body:{save:{...publicSave(row),meta}},status:201,marked:marked?.results ?? [],token};
  });
  return finishSaveCleanup(env,userId,result,ctx);
}

/** 文件页（25）与单文件历史（10）独立分页；旧客户端的全局版本页（200）保持兼容。 */
export async function apiEditorSavesList(request: Request, env: Env): Promise<Response> {
  const a = await requireAuth(request, env);
  if ('res' in a) return a.res;
  const params = new URL(request.url).searchParams;
  const files = params.get('files') === '1';
  const fileKey = params.get('fileKey');
  const currentFileKey = params.get('currentFileKey');
  const cursor = params.get('cursor');
  const match = cursor === null ? null : /^(\d{1,16}):([1-9]\d{0,15})$/.exec(cursor);
  if ((fileKey !== null && !FILE_KEY_RE.test(fileKey)) || (currentFileKey !== null && !FILE_KEY_RE.test(currentFileKey)) ||
    (files && fileKey !== null) || (cursor !== null && (!match || !Number.isSafeInteger(Number(match[1])) || !Number.isSafeInteger(Number(match[2]))))) {
    return json({ error: '分页参数不合法' }, 400);
  }
  await ensureEditorSchema(env.DB);
  const userId: number = a.user.id;
  const limit = files ? 25 : fileKey !== null ? 10 : EDITOR_LIST_LIMIT;
  const before = match ? Number(match[1]) : null;
  const sequence = match ? Number(match[2]) : null;
  let rows;
  const pageArgs = [before, before, before, sequence, limit + 1];
  if (files) {
    rows = await env.DB.prepare(SQL_EDITOR_SAVE_FILES).bind(userId, ...pageArgs).all<SaveRow>();
  } else if (fileKey !== null) {
    rows = await env.DB.prepare(SQL_EDITOR_SAVE_HISTORY).bind(userId, fileKey, ...pageArgs).all<SaveRow>();
  } else if (match) {
    rows = await env.DB.prepare(SQL_EDITOR_SAVES_PAGE).bind(userId, ...pageArgs).all<SaveRow>();
  } else {
    rows = await env.DB.prepare(SQL_EDITOR_SAVES_LIST).bind(userId,limit+1).all<SaveRow>();
  }
  const page = rows.results.slice(0,limit); const tail = page.at(-1);
  const current = currentFileKey === null ? undefined : await env.DB.prepare(SQL_EDITOR_SAVE_LATEST).bind(userId,currentFileKey).first<SaveRow>();
  return json({
    saves: page.map(publicSave),
    nextCursor: rows.results.length > limit && tail ? `${tail.created_at}:${tail.sequence}` : null,
    ...(currentFileKey === null ? {} : { currentFile: current ? publicSave(current) : null }),
    usedBytes: await usedBytes(env.DB, userId),
    capBytes: await maxEditorStorageBytesPerUser(env.DB),
  }, 200, { 'Cache-Control': 'private, no-store' });
}

/** GET /api/editor/saves/:id/meta：仅对拥有者按需读取旧清单。 */
export async function apiEditorSaveMeta(request: Request, env: Env, id: string): Promise<Response> {
  const a = await requireAuth(request, env);
  if ('res' in a) return a.res;
  if (!SAVE_ID_RE.test(id)) return notFound();
  await ensureEditorSchema(env.DB);
  const userId: number = a.user.id;
  const ownedSave = () => env.DB.prepare(SQL_EDITOR_SAVE_META).bind(id, userId).first<{ manifest: string; meta_json: string | null }>();
  const respond = (meta: CloudSaveMeta | null) => json({ meta }, 200, { 'Cache-Control': 'private, no-store' });
  const row = await ownedSave();
  if (!row) return notFound();
  if (row.meta_json !== null) return respond(parseSaveMeta(row.meta_json));
  if (!SHA_RE.test(row.manifest)) return respond(null);

  await ensureEditorReservations(env);
  const sizes = await existingBlobs(env.DB, userId, [row.manifest]);
  let manifest: unknown;
  try { manifest = await readStoredEditorManifest(env, userId, row.manifest, sizes.get(row.manifest)); }
  catch (error) {
    const status = (error as { status?: number })?.status;
    if (status === 400 || status === 413) return await ownedSave() ? respond(null) : notFound();
    throw error;
  }
  try { validateCloudManifest(manifest); } catch { return respond(null); }
  const meta = extractCloudSaveMeta(manifest);
  // R2 读取期间版本可能被删除。只给同一账号仍存在的同一版本回填。
  const written = await env.DB.prepare(`INSERT OR REPLACE INTO editor_save_meta (save_id, user_id, meta_json)
    SELECT id, user_id, ? FROM editor_saves WHERE id = ? AND user_id = ? AND manifest = ?`)
    .bind(JSON.stringify(meta), id, userId, row.manifest).run();
  return written.meta.changes ? respond(meta) : notFound();
}

/** GET /api/editor/saves/:id → {save: {…, manifest, blobs}}；别人的 / 不存在 → 404。 */
export async function apiEditorSaveGet(request: Request, env: Env, id: string): Promise<Response> {
  const a = await requireAuth(request, env);
  if ('res' in a) return a.res;
  if (!SAVE_ID_RE.test(id)) return notFound();
  await ensureEditorSchema(env.DB);
  const row = await env.DB.prepare(
    'SELECT id, file_key, name, size, created_at, manifest, blobs FROM editor_saves WHERE id = ? AND user_id = ?',
  )
    .bind(id, a.user.id)
    .first<SaveRow>();
  if (!row) return notFound();
  return json({ save: { ...publicSave(row), manifest: row.manifest, blobs: JSON.parse(row.blobs ?? '[]') as string[] } }, 200, { 'Cache-Control': 'private, no-store' });
}

/** DELETE /api/editor/saves/:id：删版本并回收只属于它的文件 + 无主旧文件；别人的 → 404。 */
export async function apiEditorSaveDelete(request: Request, env: Env, id: string,ctx?:SaveContext): Promise<Response> {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  if (!SAVE_ID_RE.test(id)) return notFound();
  await ensureEditorSchema(env.DB);
  const userId: number = a.user.id;
  const result = await withEditorAccountLock(env, userId, async (_checkLease, token) => {
    const row = await env.DB.prepare('SELECT file_key, blobs FROM editor_saves WHERE id = ? AND user_id = ?')
      .bind(id, userId)
      .first<{ file_key: string; blobs: string }>();
    if (!row) return notFound();
    const candidates = (JSON.parse(row.blobs) as string[]).concat(await oldEditorOrphans(env, userId));
    const [deleted, , marked, remaining] = await env.DB.batch<EditorBlobDeletion>([
      env.DB.prepare(`DELETE FROM editor_saves WHERE id = ? AND user_id = ?
        AND EXISTS (SELECT 1 FROM editor_account_locks WHERE user_id = ? AND token = ? AND lease_until > ?)`)
        .bind(id, userId, userId, token, Date.now()),
      env.DB.prepare(`DELETE FROM editor_save_meta WHERE save_id = ? AND user_id = ?
        AND NOT EXISTS (SELECT 1 FROM editor_saves s WHERE s.id = editor_save_meta.save_id AND s.user_id = editor_save_meta.user_id)`)
        .bind(id, userId),
      editorBlobDeletionStatement(env, userId, candidates, token),
      env.DB.prepare('SELECT 1 FROM editor_saves WHERE user_id = ? AND file_key = ? LIMIT 1')
        .bind(userId, row.file_key),
    ]);
    if (!deleted.meta.changes) throw Object.assign(new Error('云端文件正在更新，请重试'), { status: 409 });
    const body = { ok: true, deletedLastVersion: remaining.results.length === 0 };
    return { body, status: 200, marked: marked.results, token };
  });
  return finishSaveCleanup(env,userId,result,ctx);
}

/** DELETE /api/editor/files/:fileKey or the legacy /api/editor/saves?fileKey=<key>. */
export async function apiEditorFileDelete(request: Request, env: Env, ctx?: SaveContext): Promise<Response> {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  const { pathname, searchParams } = new URL(request.url);
  const pathKey = /^\/api\/editor\/files\/([^/]+)$/.exec(pathname)?.[1];
  const fileKey = pathKey ?? searchParams.get('fileKey');
  const latest = searchParams.get('expectedLatestId');
  const count = searchParams.get('expectedVersionCount');
  if (!fileKey || !FILE_KEY_RE.test(fileKey) || (pathKey && searchParams.has('fileKey')) ||
      ['fileKey', 'expectedLatestId', 'expectedVersionCount'].some(key => searchParams.getAll(key).length > 1) ||
      (latest !== null && (!latest.trim() || latest.length > 128)) ||
      (count !== null && (!/^(0|[1-9]\d*)$/.test(count) || !Number.isSafeInteger(Number(count))))) {
    return json({ error: '参数不合法' }, 400);
  }
  await ensureEditorSchema(env.DB);
  const userId: number = a.user.id;
  const result = await withEditorAccountLock(env, userId, async (_checkLease, token) => {
    // Same tie-break as SQL_EDITOR_SAVE_FILES. Check before collecting any garbage.
    const rows = await env.DB.prepare('SELECT id, blobs FROM editor_saves WHERE file_key = ? AND user_id = ? ORDER BY created_at DESC, rowid DESC')
      .bind(fileKey, userId)
      .all<{ id: string; blobs: string }>();
    if ((latest !== null && latest !== rows.results[0]?.id) ||
        (count !== null && Number(count) !== rows.results.length)) {
      return json({ error: '云端版本已变化，请刷新后再试' }, 409);
    }
    if (!rows.results.length) return notFound();
    const saveIds = rows.results.map((r) => r.id);
    const blobSet = new Set<string>();
    for (const r of rows.results) {
      for (const sha of JSON.parse(r.blobs ?? '[]') as string[]) blobSet.add(sha);
    }
    for (const sha of await oldEditorOrphans(env, userId)) blobSet.add(sha);
    const candidates = [...blobSet];
    const [deleted, , marked] = await env.DB.batch<EditorBlobDeletion>([
      env.DB.prepare(`DELETE FROM editor_saves WHERE file_key = ? AND user_id = ?
        AND EXISTS (SELECT 1 FROM editor_account_locks WHERE user_id = ? AND token = ? AND lease_until > ?)`)
        .bind(fileKey, userId, userId, token, Date.now()),
      env.DB.prepare(`DELETE FROM editor_save_meta WHERE user_id = ? AND save_id IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM editor_saves s WHERE s.id = editor_save_meta.save_id AND s.user_id = editor_save_meta.user_id)`)
        .bind(userId, JSON.stringify(saveIds)),
      editorBlobDeletionStatement(env, userId, candidates, token),
    ]);
    if (!deleted.meta.changes) throw Object.assign(new Error('云端文件正在更新，请重试'), { status: 409 });
    return { body: { ok: true, deletedCount: deleted.meta.changes }, status: 200, marked: marked.results, token };
  });
  return finishSaveCleanup(env, userId, result, ctx);
}
