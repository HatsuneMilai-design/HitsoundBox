/**
 * adminOps.ts — server/adminOps.mjs 的 Worker 移植（Phase I2 运维后台，spec §73–§84）。
 *
 *   settings   GET /api/admin/settings（admin）· PUT（superadmin，白名单校验）
 *   libraries  GET /api/admin/libraries · POST .../:id/status
 *   files      GET /api/admin/files · DELETE · POST .../replace · .../regen
 *   review     GET /api/admin/review · POST /api/admin/review/:id
 *   reports    POST /api/reports（用户）· GET /api/admin/reports · POST .../:id
 *   comments   GET /api/admin/comments · POST .../:id/status · DELETE .../:id
 *   official   POST /api/admin/official/files · DELETE（superadmin overlay）
 *   storage    GET /api/admin/storage · POST .../clean-tmp · POST /api/admin/reindex
 *   backup     GET/HEAD /api/admin/backup（读取）· POST（生成）· POST .../restore（superadmin）
 *
 * 云上差异：
 *   - 文件操作落到 R2：社区库 community/<id>/、官方 overlay extra/（DB 路径仍带 __extra__/ 前缀）
 *   - 时长探测用 audioProbe（wav/mp3/ogg），替代 music-metadata
 *   - storage 的目录用量来自 R2 list；D1 不暴露文件大小 → dbBytes 恒为 0（DESIGN.md 说明）
 *   - 备份 = D1 白名单元数据 JSON 导出打 zip（meta/<table>.json + manifest.json），副本存 R2 backup/ 留 10 份；
 *     恢复 = meta/*.json 逐表清表重写（旧版 app.db 格式拒收，引导走 migrate-db 脚本）
 *   - reindex = 重扫 R2 sounds/ 前缀 → 重建 data/audio.json + data/tree.json 写回 R2 →
 *     syncOfficialLibrary(db, audioJson, etag)，再回填社区库缺失的 duration
 */
import { invalidateAllUserStorage, withUserStorageInvalidation } from './quota';
import { zipSync } from 'fflate';
import { readBoundedBody } from './bodyLimit';
import { fileCountSql } from './fileCounts';
import {
  queryAll,
  queryOne,
  runSql,
  getLibrary,
  getSystemLibrary,
  insertFileStatement,
  updateFileDuration,
  notifyUsers,
  getComment,
  deleteComment,
  syncOfficialLibrary,
  ensureRecommendationComment,
} from './db';
import { json, privateJson, requireAuth, requireRole, statusGuard, isSuperAdmin, canChangeLibraryStatus, errorResponse } from './guards';
import { logAdminAction } from './libraries';
import { pendingRevision, decideLibraryRevision } from './libraryRevisions';
import { canSeeLibrary } from './guards';
import { followerIdsOf, libraryFavoriterIds, getUserById } from './db';
import { getAllSettings, setSetting, validateSetting } from './settings';
import { AUDIO_RE } from './zipGuard';
import { cleanTmp } from './uploads';
import { audioFileProblem, probeAudioDuration } from './audioProbe';
import { listAllKeys, deleteKeys, duPrefix, r2Range } from './r2';
import { libraryFileKey, libraryLivePrefix, isLibraryInternalPath } from './libraryStorage';
import { repairLibraryClassification } from './libraryClassification';
import { MaintenanceState } from './maintenanceCache';
import { readMemoryZipDirectory, extractMemoryZipEntry } from './zipReader';
import { restoreGuards, restoreGuardError, libraryAudioSnapshot, checkLibraryAudio } from './restoreGuards';
import { guardRestoredEventMedia } from './eventMediaLifecycle';
import { BACKUP_TABLES, EVENT_BACKUP_TABLES } from './backupTables';
import { BACKUP_MAX_ROW_BYTES, readBackupSnapshot, userRestorePayload } from './backupSnapshot';
import { rawSharedSoundBucket } from './sharedSoundStorage';
import { maintainLibraryFile } from './adminFileCow';
import { ensureEventPostsSchema } from './eventPostSchema';
import { ensureFavoriteBeatmaps } from './favoriteBeatmaps';
import { purgeEdge } from './edgeCache';
import type { Env } from './env';

export const EXTRA_PREFIX = '__extra__/';
const REPORT_KINDS = new Set(['spam', 'inappropriate', 'copyright', 'other']);
const PAGE_CAP = 200;

async function bodyJson(request: Request, tooLarge: 'empty' | 'throw' = 'empty'): Promise<any> {
  try {
    return JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 64 * 1024, '请求内容过大')));
  } catch (err) {
    // 后台表单沿用“坏 JSON 按空对象校验”；用户举报需要把真正的超限明确回 413。
    if (tooLarge === 'throw' && (err as { status?: unknown })?.status === 413) throw err;
    return {};
  }
}

/** 官方 overlay 变更后只清本节点对应的 /sounds-extra 缓存；缓存失败不能回滚已完成的数据操作。 */
async function purgeOverlayEdge(request: Request, rels: readonly string[]): Promise<void> {
  if (!rels.length) return;
  try {
    const paths = rels.map((rel) => `/sounds-extra/${rel.split('/').map(encodeURIComponent).join('/')}`);
    await purgeEdge(new URL(request.url).origin, paths);
  } catch (error) {
    console.error('[admin] official overlay edge purge deferred', error);
  }
}

// ── 文件路径解析（对应 resolveFileAbs）：库文件行 → R2 key ──────────────────

const ADMIN_FORM_MAX_BYTES = 32 * 1024 * 1024;

async function readAdminForm(request: Request): Promise<FormData> {
  const bytes = await readBoundedBody(request, ADMIN_FORM_MAX_BYTES + 64 * 1024, '上传请求超过 32MB');
  return new Response(bytes, { headers: { 'Content-Type': request.headers.get('Content-Type') ?? '' } }).formData();
}

/** 相对路径安全校验（对应 resolveInside 的规则子集）。 */
function safeRel(rel: string): string | null {
  if (!rel || rel.includes('\u0000') || rel.includes('\\') || rel.startsWith('/')) return null;
  const segs = rel.split('/').filter((s) => s !== '');
  if (segs.some((s) => s === '..' || s === '.')) return null;
  return segs.length ? segs.join('/') : null;
}

/**
 * library_files 行 → R2 key。
 * 官方库的 __extra__/ 行 → extra/ 前缀；官方库其余文件只读（403）；
 * 普通库按独立存储标记解析，Lasse 的原文件继续放在 sounds/。
 */
function resolveFileKey(lib: any, filePath: string): { key: string } | { error: [number, string] } {
  if (lib.is_system) {
    if (typeof filePath === 'string' && filePath.startsWith(EXTRA_PREFIX)) {
      const rel = safeRel(filePath.slice(EXTRA_PREFIX.length));
      return rel ? { key: libraryFileKey(lib, EXTRA_PREFIX + rel) } : { error: [422, '路径非法'] };
    }
    return { error: [403, '官方目录文件受系统托管（只读）；仅 __extra__/ 覆盖文件可管理'] };
  }
  const rel = safeRel(filePath);
  return rel ? { key: libraryFileKey(lib, rel) } : { error: [422, '路径非法'] };
}

/** 删除一个文件的标注/统计/清单行（对应 deleteFileRows）。 */
async function deleteFileRows(db: D1Database, libraryId: number, filePath: string) {
  await db.batch([
    db.prepare('DELETE FROM file_tags WHERE library_id = ? AND path = ?').bind(libraryId, filePath),
    db.prepare('DELETE FROM file_stats WHERE library_id = ? AND path = ?').bind(libraryId, filePath),
    db.prepare('DELETE FROM library_files WHERE library_id = ? AND path = ?').bind(libraryId, filePath),
  ]);
}

/** 从 R2 对象探时长（head 64KB + ogg 加 tail 64KB）。 */
async function probeR2Object(bucket: R2Bucket, key: string, format: string, size: number) {
  const headLen = Math.min(64 * 1024, size);
  const head = await r2Range(bucket, key, 0, headLen);
  if (!head) return null;
  let tail: Uint8Array | undefined;
  if (format === 'ogg' && size > headLen) {
    tail = (await r2Range(bucket, key, Math.max(0, size - 64 * 1024), Math.min(64 * 1024, size))) ?? undefined;
  }
  return probeAudioDuration(format, head, size, tail);
}

// ── settings ─────────────────────────────────────────────────────────────────

export async function apiAdminSettingsGet(request: Request, env: Env) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  return privateJson({ settings: await getAllSettings(env.DB) });
}

/** 白名单校验的批量 upsert。Body: { key, value } 或 { settings: {k:v,…} }。 */
export async function apiAdminSettingsPut(request: Request, env: Env) {
  const a = await requireRole(request, env, 'superadmin');
  if ('res' in a) return a.res;
  const body = await bodyJson(request);
  const pairs: Record<string, any> = {};
  if (body && typeof body.settings === 'object' && body.settings !== null) {
    Object.assign(pairs, body.settings);
  } else if (typeof body?.key === 'string') {
    pairs[body.key] = body.value;
  }
  const entries = Object.entries(pairs);
  if (entries.length === 0) return json({ error: '没有要修改的设置项' }, 422);
  const errors: Record<string, string> = {};
  for (const [k, v] of entries) {
    const err = validateSetting(k, v);
    if (err) errors[k] = err;
  }
  if (Object.keys(errors).length > 0) {
    return json({ error: '设置校验失败', fields: errors }, 422);
  }
  for (const [k, v] of entries) await setSetting(env.DB, k, v);
  await logAdminAction(
    env,
    a.user,
    'settings.update',
    entries.map(([k]) => k).join(','),
    entries.map(([k, v]) => `${k}=${String(v).slice(0, 80)}`).join('; '),
  );
  return json({ settings: await getAllSettings(env.DB) });
}

// ── libraries: list / hide / feature ─────────────────────────────────────────

export async function apiAdminLibraries(request: Request, env: Env, url: URL) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
  const status = url.searchParams.get('status') ?? '';
  const verification = url.searchParams.get('verification') ?? '';
  const where: string[] = [];
  const args: any[] = [];
  if (q) {
    where.push(`(instr(lower(l.library_name), lower(?)) > 0 OR instr(lower(u.username), lower(?)) > 0)`);
    args.push(q, q);
  }
  if (status === 'visible' || status === 'hidden') {
    where.push(`COALESCE(l.status, 'visible') = ?`);
    args.push(status);
  }
  if (['verified', 'pending', 'approved', 'rejected'].includes(verification)) {
    where.push('l.verification_status = ?');
    args.push(verification);
  }
  const cond = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const total = (
    (await queryOne(
      env.DB,
      `SELECT COUNT(*) AS c FROM libraries l JOIN users u ON u.id = l.owner_id${cond}`,
      args,
    )) as any
  ).c;
  const libraries = await queryAll(
    env.DB,
    `SELECT l.*, u.username AS owner_username, u.osu_id AS owner_osu_id, u.avatar AS owner_avatar,
            ${fileCountSql()} AS file_count,
            COALESCE((SELECT SUM(f2.size) FROM library_files f2 WHERE f2.library_id = l.id), 0) AS total_size
     FROM libraries l JOIN users u ON u.id = l.owner_id${cond}
     ORDER BY l.is_system DESC, l.created_at DESC, l.id DESC
     LIMIT ${PAGE_CAP}`,
    args,
  );
  return privateJson({ libraries, total });
}

/** 隐藏/恢复。动官方库需要 superadmin。 */
export async function apiAdminLibraryStatus(request: Request, env: Env, seg: string) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const id = Number(seg);
  const lib = Number.isInteger(id) ? await getLibrary(env.DB, id) : null;
  if (!lib) return json({ error: '音效库不存在' }, 404);
  const status = String((await bodyJson(request))?.status ?? '');
  if (status !== 'visible' && status !== 'hidden') {
    return json({ error: "status 只能是 visible 或 hidden" }, 422);
  }
  if (!canChangeLibraryStatus(lib, a.user)) {
    return json({ error: '官方库仅超级管理员可修改' }, 403);
  }
  await runSql(env.DB, 'UPDATE libraries SET status = ? WHERE id = ?', [status, id]);
  await logAdminAction(env, a.user, 'library.status', `library:${id}`, `「${(lib as any).library_name}」→ ${status}`);
  return json({ library: await getLibrary(env.DB, id) });
}

// ── files: 全局列表 / 删除 / 替换 / regen ────────────────────────────────────

export async function apiAdminFiles(request: Request, env: Env, url: URL) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
  const libraryId = Number(url.searchParams.get('libraryId'));
  const where: string[] = [];
  const args: any[] = [];
  if (q) {
    where.push(`(instr(lower(f.filename), lower(?)) > 0 OR instr(lower(f.path), lower(?)) > 0)`);
    args.push(q, q);
  }
  if (Number.isInteger(libraryId) && libraryId > 0) {
    where.push('f.library_id = ?');
    args.push(libraryId);
  }
  const cond = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const total = (
    (await queryOne(
      env.DB,
      `SELECT COUNT(*) AS c FROM library_files f JOIN libraries l ON l.id = f.library_id${cond}`,
      args,
    )) as any
  ).c;
  const files = await queryAll(
    env.DB,
    `SELECT f.id, f.library_id, f.filename, f.path, f.category, f.format, f.size, f.duration,
            l.library_name, l.is_system, u.username AS owner_username
     FROM library_files f
     JOIN libraries l ON l.id = f.library_id
     JOIN users u ON u.id = l.owner_id${cond}
     ORDER BY f.id DESC LIMIT ${PAGE_CAP}`,
    args,
  );
  return privateJson({ files, total });
}

/** 删单个文件：普通库复制当前目录，官方 overlay 保留既有管理路径。 */
export async function apiAdminFileDelete(request: Request, env: Env) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const body = await bodyJson(request);
  const libId = Number(body?.libraryId);
  const lib = Number.isSafeInteger(libId) && libId > 0 ? await getLibrary(env.DB, libId) : null;
  if (!lib) return json({ error: '音效库不存在' }, 404);
  if (lib.is_system && !isSuperAdmin(a.user)) return json({ error: '官方文件仅超级管理员可修改' }, 403);
  const filePath = typeof body?.path === 'string' ? body.path : '';
  const row = await queryOne(env.DB, 'SELECT * FROM library_files WHERE library_id = ? AND path = ?', [
    (lib as any).id,
    filePath,
  ]);
  if (!row) return json({ error: '文件不存在' }, 404);
  const r = resolveFileKey(lib, filePath);
  if ('error' in r) return json({ error: r.error[1] }, r.error[0]);
  if (!lib.is_system) {
    try {
      await maintainLibraryFile(env, lib, a.user.id, { kind: 'delete', path: filePath });
      await logAdminAction(env, a.user, 'file.delete', `library:${lib.id}`, `${lib.library_name} / ${filePath}`);
      return json({ ok: true });
    } catch (error) { return errorResponse(error, 'admin file delete'); }
  }
  return withUserStorageInvalidation(env, lib.owner_id, async () => {
    await env.SOUNDS.delete(r.key);
    if (lib.is_system && filePath.startsWith(EXTRA_PREFIX)) {
      const rel = safeRel(filePath.slice(EXTRA_PREFIX.length));
      if (rel) await purgeOverlayEdge(request, [rel]);
    }
    await deleteFileRows(env.DB, (lib as any).id, filePath);
    await logAdminAction(env, a.user, 'file.delete', `library:${(lib as any).id}`, `${(lib as any).library_name} / ${filePath}`);
    return json({ ok: true });
  });
}

/** 替换当前内容（扩展名必须一致），时长重新探测，批准快照保持不可变。 */
export async function apiAdminFileReplace(request: Request, env: Env) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;

  let form: FormData;
  try {
    form = await readAdminForm(request);
  } catch (error) {
    if ((error as { status?: number }).status === 413) return json({ error: '上传请求超过 32MB' }, 413);
    return json({ error: '上传失败' }, 400);
  }
  const file = form.get('file');
  if (file instanceof File && file.size > ADMIN_FORM_MAX_BYTES) {
    return json({ error: '文件超过 32MB' }, 413);
  }
  const libId = Number(form.get('libraryId'));
  const lib = Number.isSafeInteger(libId) && libId > 0 ? await getLibrary(env.DB, libId) : null;
  if (!lib) return json({ error: '音效库不存在' }, 404);
  if (lib.is_system && !isSuperAdmin(a.user)) return json({ error: '官方文件仅超级管理员可修改' }, 403);
  const filePath = typeof form.get('path') === 'string' ? (form.get('path') as string) : '';
  const row = await queryOne(env.DB, 'SELECT * FROM library_files WHERE library_id = ? AND path = ?', [
    (lib as any).id,
    filePath,
  ]);
  if (!row) return json({ error: '文件不存在' }, 404);
  if (!(file instanceof File) || file.size === 0) {
    return json({ error: '未收到文件（字段名 file）' }, 422);
  }
  const oldExt = (filePath.split('.').pop() ?? '').toLowerCase();
  const newExt = (file.name?.split('.').pop() ?? '').toLowerCase();
  if (!AUDIO_RE.test(`x.${newExt}`) || oldExt !== newExt) {
    return json({ error: `替换文件需与原文件格式一致（.${oldExt}）` }, 422);
  }
  const r = resolveFileKey(lib, filePath);
  if ('error' in r) return json({ error: r.error[1] }, r.error[0]);
  const buf = new Uint8Array(await file.arrayBuffer());
  const problem = audioFileProblem(newExt, buf);
  if (problem) return json({ error: problem }, 422);
  const duration = probeAudioDuration(newExt, buf, buf.byteLength);
  if (!lib.is_system) {
    try {
      await maintainLibraryFile(env, lib, a.user.id, { kind: 'replace', path: filePath, bytes: buf, duration });
      await logAdminAction(env, a.user, 'file.replace', `library:${lib.id}`, `${lib.library_name} / ${filePath}（${row.size} → ${buf.byteLength} B）`);
      return json({ ok: true, file: await queryOne(env.DB, 'SELECT * FROM library_files WHERE id = ?', [row.id]) });
    } catch (error) { return errorResponse(error, 'admin file replace'); }
  }
  return withUserStorageInvalidation(env, lib.owner_id, async () => {
    await env.SOUNDS.put(r.key, buf);
    if (lib.is_system && filePath.startsWith(EXTRA_PREFIX)) {
      const rel = safeRel(filePath.slice(EXTRA_PREFIX.length));
      if (rel) await purgeOverlayEdge(request, [rel]);
    }
    await runSql(env.DB, 'UPDATE library_files SET size = ?, duration = ? WHERE id = ?', [
      buf.byteLength,
      duration,
      (row as any).id,
    ]);
    await logAdminAction(
      env,
      a.user,
      'file.replace',
      `library:${(lib as any).id}`,
      `${(lib as any).library_name} / ${filePath}（${(row as any).size} → ${buf.byteLength} B）`,
    );
    return json({ ok: true, file: await queryOne(env.DB, 'SELECT * FROM library_files WHERE id = ?', [(row as any).id]) });
  });
}

/** 重新探测单个文件的时长（手工维护后的元数据回填）。 */
export async function apiAdminFileRegen(request: Request, env: Env) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const body = await bodyJson(request);
  const libId = Number(body?.libraryId);
  const lib = Number.isSafeInteger(libId) && libId > 0 ? await getLibrary(env.DB, libId) : null;
  if (!lib) return json({ error: '音效库不存在' }, 404);
  const filePath = typeof body?.path === 'string' ? body.path : '';
  const row = await queryOne(env.DB, 'SELECT * FROM library_files WHERE library_id = ? AND path = ?', [
    (lib as any).id,
    filePath,
  ]);
  if (!row) return json({ error: '文件不存在' }, 404);
  const r = resolveFileKey(lib, filePath);
  if ('error' in r) return json({ error: r.error[1] }, r.error[0]);
  const headObj = await env.SOUNDS.head(r.key);
  if (!headObj) return json({ error: '物理文件不存在' }, 404);
  const format = (filePath.split('.').pop() ?? '').toLowerCase();
  const duration = await probeR2Object(env.SOUNDS, r.key, format, headObj.size);
  if (duration != null) await updateFileDuration(env.DB, (lib as any).id, filePath, duration);
  await logAdminAction(env, a.user, 'file.regen', `library:${(lib as any).id}`, `${filePath} → ${duration ?? 'null'}s`);
  return json({ ok: true, duration });
}

// ── review queue ─────────────────────────────────────────────────────────────

export async function apiAdminReviewList(request: Request, env: Env) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const libraries = await queryAll(
    env.DB,
    `SELECT l.*, u.username AS owner_username, u.osu_id AS owner_osu_id, u.avatar AS owner_avatar,
            COALESCE(r.file_count,${fileCountSql()}) AS file_count,
            COALESCE(r.total_size,(SELECT SUM(f2.size) FROM library_files f2 WHERE f2.library_id = l.id),0) AS total_size,
            r.id AS pending_revision_id, r.version AS pending_version, COALESCE(r.created_at,l.created_at) AS submitted_at
     FROM libraries l JOIN users u ON u.id = l.owner_id
     LEFT JOIN library_revisions r ON r.library_id=l.id AND r.state='pending'
     WHERE l.initializing=0 AND (l.verification_status = 'pending' OR r.id IS NOT NULL)
     ORDER BY submitted_at ASC, l.id ASC LIMIT ${PAGE_CAP}`,
  );
  return privateJson({ libraries });
}

export async function apiAdminReviewAction(request: Request, env: Env, seg: string) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const id = Number(seg);
  const lib = Number.isInteger(id) ? await getLibrary(env.DB, id) : null;
  if (!lib) return json({ error: '音效库不存在' }, 404);
  const body = await bodyJson(request);
  const action = String(body?.action ?? '');
  if (action !== 'approve' && action !== 'reject') {
    return json({ error: "action 只能是 approve 或 reject" }, 422);
  }
  const candidate = await pendingRevision(env.DB,id);
  if(lib.initializing) return json({error:'音效库仍在创建，请稍后审核'},409);
  if (!candidate && body?.revisionId) {
    // 同一明确提交可安全重试；不能以旧 UUID 对新提交操作。
    try { const r=await decideLibraryRevision(env.DB,id,String(body.revisionId),action); if(!r.changed) return json({library:await getLibrary(env.DB,id)}); }
    catch(err) { return errorResponse(err,'review.retry'); }
    return json({error:'审核队列已变化，请重新加载'},409);
  }
  if (candidate && body?.revisionId !== candidate.id) return json({error:'候审提交已变化，请先预览当前版本再审核'},409);
  if (!candidate && (lib as any).verification_status !== 'pending') {
    return json({ error: `该库当前不在待审状态（${(lib as any).verification_status}）` }, 422);
  }
  const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
  if (action === 'reject' && !reason) return json({ error: '拒绝时必须填写原因' }, 422);
  const next = action === 'approve' ? 'approved' : 'rejected';
  if (candidate) {
    try { const decision=await decideLibraryRevision(env.DB,id,candidate.id,action); if(!decision.changed) return json({library:await getLibrary(env.DB,id)}); }
    catch(err) { return errorResponse(err,'review.version'); }
  } else {
    const initialResult=await env.DB.batch([
      env.DB.prepare(`UPDATE libraries SET verification_status=? WHERE id=? AND verification_status='pending'
        AND version=? AND active_prefix IS ? AND initializing=0`).bind(next,id,lib.version,lib.active_prefix??null),
      env.DB.prepare(`UPDATE library_versions SET review_status=?,revision_id=COALESCE(
        (SELECT id FROM library_revisions WHERE library_id=? AND prefix=? AND state='managed'),revision_id)
        WHERE id=(SELECT id FROM library_versions WHERE library_id=? AND version=? ORDER BY id DESC LIMIT 1)
        AND EXISTS(SELECT 1 FROM libraries WHERE id=? AND verification_status=? AND version=? AND active_prefix IS ?)`)
        .bind(next,id,lib.active_prefix??'',id,lib.version,id,next,lib.version,lib.active_prefix??null),
      env.DB.prepare(`UPDATE library_revisions SET state='approved',version_row_id=(SELECT id FROM library_versions
        WHERE library_id=? AND version=? AND revision_id=library_revisions.id ORDER BY id DESC LIMIT 1)
        WHERE library_id=? AND prefix=? AND state='managed' AND ?='approved'
        AND EXISTS(SELECT 1 FROM libraries WHERE id=? AND verification_status=? AND version=? AND active_prefix IS ?)`)
        .bind(id,lib.version,id,lib.active_prefix??'',next,id,next,lib.version,lib.active_prefix??null),
    ]);
    if(Number(initialResult[0].meta.changes)!==1) return json({error:'审核已处理，请刷新'},409);
  }
  try {
    await notifyUsers(env.DB, [(lib as any).owner_id], action === 'approve' ? 'review_approved' : 'review_rejected', {
      libraryId: (lib as any).id,
      libraryName: (lib as any).library_name,
      reason,
    });
    const published=await getLibrary(env.DB,id);
    if(action==='approve' && canSeeLibrary(env,published,null)) {
      const owner=await getUserById(env.DB,lib.owner_id);
      const recipients=[...new Set([...(await followerIdsOf(env.DB,lib.owner_id)??[]),...(candidate?(await libraryFavoriterIds(env.DB,id)??[]):[])])].filter(uid=>uid!==lib.owner_id);
      await notifyUsers(env.DB,recipients,candidate?'library_version':'library_published',{
        from:{username:owner?.username,osu_id:owner?.osu_id,avatar:owner?.avatar},libraryId:id,libraryName:lib.library_name,version:published?.version,
      });
    }
  } catch (err) {
    console.error('[admin] review notification failed after commit', err);
  }
  await logAdminAction(
    env,
    a.user,
    `review.${action}`,
    `library:${id}`,
    `「${(lib as any).library_name}」${action === 'approve' ? '通过' : `拒绝（${reason}）`}`,
  );
  return json({ library: await getLibrary(env.DB, id) });
}

// ── reports ──────────────────────────────────────────────────────────────────

/** 用户侧举报提交（spec §77）。同一目标的 open 举报去重。 */
export async function apiReportCreate(request: Request, env: Env) {
  const a = await requireAuth(request, env);
  if ('res' in a) return a.res;
  const deny = statusGuard(a.user);
  if (deny) return deny;

  let body: Record<string, unknown> | null;
  try { body = await bodyJson(request, 'throw'); }
  catch (err) { return errorResponse(err, 'report.create'); }
  const targetType = String(body?.targetType ?? '');
  if (targetType !== 'library' && targetType !== 'comment') {
    return json({ error: "targetType 只能是 library 或 comment" }, 422);
  }
  const targetId = String(body?.targetId ?? '');
  if (!/^\d+$/.test(targetId)) return json({ error: 'targetId 非法' }, 422);
  const kind = String(body?.kind ?? '');
  if (!REPORT_KINDS.has(kind)) {
    return json({ error: 'kind 只能是 spam / inappropriate / copyright / other' }, 422);
  }
  const description = typeof body?.description === 'string' ? body.description.trim() : '';
  if (description.length > 500) return json({ error: '描述最多 500 字' }, 422);
  if (targetType === 'library') {
    const target = Number.isSafeInteger(Number(targetId)) ? await getLibrary(env.DB, Number(targetId)) : null;
    if (!target || !canSeeLibrary(env, target, a.user)) return json({ error: '音效库不存在' }, 404);
  }
  if (targetType === 'comment') {
    const comment = Number.isSafeInteger(Number(targetId)) ? await getComment(env.DB, Number(targetId)) : null;
    const commentLib = comment ? await getLibrary(env.DB, comment.library_id) : null;
    if (!comment || comment.status !== 'visible' || !commentLib || !canSeeLibrary(env, commentLib, a.user)) {
      return json({ error: '评论不存在' }, 404);
    }
  }
  const dup = await queryOne(
    env.DB,
    `SELECT id FROM reports
     WHERE reporter_id = ? AND target_type = ? AND target_id = ? AND status = 'open'`,
    [a.user.id, targetType, targetId],
  );
  if (dup) return json({ error: '你已举报过该对象，管理员正在处理' }, 409);
  const r = await runSql(
    env.DB,
    `INSERT INTO reports (target_type, target_id, reporter_id, kind, description)
     VALUES (?, ?, ?, ?, ?)`,
    [targetType, targetId, a.user.id, kind, description],
  );
  return json({
    report: await queryOne(env.DB, 'SELECT * FROM reports WHERE id = ?', [Number(r.meta.last_row_id)]),
  });
}

const D1_IN_CHUNK = 90;

async function queryByIdChunks<T>(
  db: Env['DB'],
  ids: readonly number[],
  buildSql: (placeholders: string) => string,
): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += D1_IN_CHUNK) {
    const chunk = ids.slice(i, i + D1_IN_CHUNK);
    const rows = await queryAll<T>(db, buildSql(chunk.map(() => '?').join(',')), chunk);
    out.push(...rows);
  }
  return out;
}

export async function apiAdminReports(request: Request, env: Env, url: URL) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const status = url.searchParams.get('status') ?? '';
  const hasFilter = ['open', 'resolved', 'dismissed'].includes(status);
  const rows = await queryAll(
    env.DB,
    `SELECT r.*, u.username AS reporter_username, u.osu_id AS reporter_osu_id
     FROM reports r LEFT JOIN users u ON u.id = r.reporter_id${hasFilter ? ' WHERE r.status = ?' : ''}
     ORDER BY r.id DESC LIMIT ${PAGE_CAP}`,
    hasFilter ? [status] : [],
  );
  const libIds = new Set<number>();
  const commentIds = new Set<number>();
  for (const r of rows as any[]) {
    const tid = Number(r.target_id);
    if (!Number.isSafeInteger(tid) || tid <= 0) continue;
    if (r.target_type === 'library') libIds.add(tid);
    else if (r.target_type === 'comment') commentIds.add(tid);
  }
  const [libRows, commentRows] = await Promise.all([
    queryByIdChunks<{ id: number; library_name: string }>(
      env.DB,
      [...libIds],
      (placeholders) => `SELECT id, library_name FROM libraries WHERE id IN (${placeholders})`,
    ),
    queryByIdChunks<{ id: number; content: string }>(
      env.DB,
      [...commentIds],
      (placeholders) => `SELECT id, content FROM comments WHERE id IN (${placeholders})`,
    ),
  ]);
  const libNames = new Map<number, string>(libRows.map((l) => [Number(l.id), String(l.library_name ?? '')]));
  const commentContents = new Map<number, string>(commentRows.map((c) => [Number(c.id), String(c.content ?? '')]));
  const reports = (rows as any[]).map((r) => {
    const tid = Number(r.target_id);
    let target_label: string | null = null;
    if (r.target_type === 'library') {
      target_label = libNames.get(tid) ?? '(已删除)';
    } else if (r.target_type === 'comment') {
      const content = commentContents.get(tid);
      target_label = content !== undefined ? content.slice(0, 50) : '(已删除)';
    }
    return { ...r, target_label };
  });
  return privateJson({ reports });
}

interface ReportRow {
  id: number;
  target_type: string;
  target_id: string | number;
  kind: string;
  status: string;
}

interface ReportLibraryRow {
  id: number;
  library_name: string;
  is_system?: number | boolean | null;
}

interface ReportCommentRow {
  id: number;
}

/** resolve | dismiss | hide（hide 同时下架目标）。 */
export async function apiAdminReportAction(request: Request, env: Env, seg: string) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const id = Number(seg);
  const report = Number.isInteger(id)
    ? await queryOne<ReportRow>(env.DB, 'SELECT * FROM reports WHERE id = ?', [id])
    : null;
  if (!report) return json({ error: '举报不存在' }, 404);
  const action = String((await bodyJson(request))?.action ?? '');
  if (!['resolve', 'dismiss', 'hide'].includes(action)) {
    return json({ error: 'action 只能是 resolve / dismiss / hide' }, 422);
  }
  if (report.status !== 'open') {
    return json({ error: `该举报已处理（${report.status}）` }, 422);
  }
  const stmts: D1PreparedStatement[] = [];
  let detail = '';
  let libGuardId: number | null = null;
  const allowSystemLib = isSuperAdmin(a.user) ? 1 : 0;
  if (action === 'hide') {
    if (report.target_type === 'library') {
      const lib = await getLibrary(env.DB, Number(report.target_id)) as ReportLibraryRow | null;
      if (lib) {
        if (!canChangeLibraryStatus(lib, a.user)) {
          return json({ error: '官方库仅超级管理员可修改' }, 403);
        }
        libGuardId = lib.id;
        stmts.push(
          env.DB.prepare(
            `UPDATE libraries SET status = 'hidden'
             WHERE id = ? AND (? = 1 OR COALESCE(is_system, 0) = 0)
               AND EXISTS (SELECT 1 FROM reports WHERE id = ? AND status = 'open')`,
          ).bind(lib.id, allowSystemLib, id),
        );
        detail = `库「${lib.library_name}」已隐藏`;
      }
    } else if (report.target_type === 'comment') {
      const c = await getComment(env.DB, Number(report.target_id)) as ReportCommentRow | null;
      if (c) {
        stmts.push(
          env.DB.prepare(
            `UPDATE comments SET status = 'hidden'
             WHERE id = ?
               AND EXISTS (SELECT 1 FROM reports WHERE id = ? AND status = 'open')`,
          ).bind(c.id, id),
        );
        detail = `评论 #${c.id} 已隐藏`;
      }
    }
  }
  const libPermClause = libGuardId !== null
    ? ' AND EXISTS (SELECT 1 FROM libraries WHERE id = ? AND (? = 1 OR COALESCE(is_system, 0) = 0))'
    : '';
  const libPermArgs = libGuardId !== null ? [libGuardId, allowSystemLib] : [];
  stmts.push(
    env.DB.prepare(
      `INSERT INTO admin_actions (actor_id, actor_name, action, target, detail)
       SELECT ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM reports WHERE id = ? AND status = 'open')${libPermClause}`,
    ).bind(
      a.user?.id ?? null,
      String(a.user?.username ?? 'system'),
      `report.${action}`,
      `${report.target_type}:${report.target_id}`,
      detail || `举报 #${id}（${report.kind}）`,
      id,
      ...libPermArgs,
    ),
    env.DB.prepare(
      `UPDATE reports SET status = ? WHERE id = ? AND status = 'open'${libPermClause}`,
    ).bind(action === 'dismiss' ? 'dismissed' : 'resolved', id, ...libPermArgs),
  );
  const results = await env.DB.batch(stmts);
  if (Number(results[results.length - 1]?.meta?.changes ?? 0) !== 1) {
    const latest = await queryOne<{ status: string }>(env.DB, 'SELECT status FROM reports WHERE id = ?', [id]);
    if (latest?.status === 'open' && libGuardId !== null) {
      return json({ error: '官方库仅超级管理员可修改' }, 403);
    }
    return json({ error: `该举报已处理（${latest?.status ?? 'closed'}）` }, 409);
  }
  return json({ report: await queryOne<ReportRow>(env.DB, 'SELECT * FROM reports WHERE id = ?', [id]) });
}

// ── comments moderation ──────────────────────────────────────────────────────

export async function apiAdminComments(request: Request, env: Env, url: URL) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
  const args: any[] = [];
  let cond = '';
  if (q) {
    cond = ` WHERE instr(lower(c.content), lower(?)) > 0 OR instr(lower(u.username), lower(?)) > 0`;
    args.push(q, q);
  }
  const comments = await queryAll(
    env.DB,
    `SELECT c.*, u.username, u.avatar, u.osu_id, l.library_name
     FROM comments c
     JOIN users u ON u.id = c.user_id
     JOIN libraries l ON l.id = c.library_id${cond}
     ORDER BY c.id DESC LIMIT ${PAGE_CAP}`,
    args,
  );
  return privateJson({ comments });
}

export async function apiAdminCommentStatus(request: Request, env: Env, seg: string) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const id = Number(seg);
  const comment = Number.isInteger(id) ? await getComment(env.DB, id) : null;
  if (!comment) return json({ error: '评论不存在' }, 404);
  const status = String((await bodyJson(request))?.status ?? '');
  if (status !== 'visible' && status !== 'hidden') {
    return json({ error: "status 只能是 visible 或 hidden" }, 422);
  }
  await runSql(env.DB, 'UPDATE comments SET status = ? WHERE id = ?', [status, id]);
  await logAdminAction(env, a.user, 'comment.status', `comment:${id}`, `→ ${status}`);
  return json({ comment: await getComment(env.DB, id) });
}

export async function apiAdminCommentDelete(request: Request, env: Env, seg: string) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const id = Number(seg);
  const comment = Number.isInteger(id) ? await getComment(env.DB, id) : null;
  if (!comment) return json({ error: '评论不存在' }, 404);
  await deleteComment(env.DB, id);
  await logAdminAction(
    env,
    a.user,
    'comment.delete',
    `comment:${id}`,
    `${(comment as any).content.slice(0, 80)}（library:${(comment as any).library_id}）`,
  );
  return json({ ok: true });
}

// ── 官方库 overlay（superadmin）──────────────────────────────────────────────

/** 安全的 overlay 相对路径：posix、无空段/点段/控制字符/盘符、音频扩展名。 */
function validOverlayRel(rel: any): boolean {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > 500) return false;
  if (rel.includes('\\') || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) return false;
  const segments = rel.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..' || [...s].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))) {
    return false;
  }
  return AUDIO_RE.test(rel);
}

/**
 * 上传音频到 R2 extra/<rel> 并在官方库注册 __extra__/<rel> 行（重探时长）。
 * multipart：files[] + relativePaths（一一对应）。
 */
export async function apiAdminOfficialUpload(request: Request, env: Env) {
  const a = await requireRole(request, env, 'superadmin');
  if ('res' in a) return a.res;

  let form: FormData;
  try {
    form = await readAdminForm(request);
  } catch (error) {
    if ((error as { status?: number }).status === 413) return json({ error: '上传请求超过 32MB' }, 413);
    return json({ error: '上传失败' }, 400);
  }
  const files = form.getAll('files').filter((f): f is File => f instanceof File && f.size > 0);
  if (files.some((f) => f.size > ADMIN_FORM_MAX_BYTES)) {
    return json({ error: '单个文件超过 32MB' }, 413);
  }
  const lib = await getSystemLibrary(env.DB);
  if (!lib) return json({ error: '官方库不存在' }, 500);
  if (files.length === 0) return json({ error: '未收到文件（字段名 files）' }, 422);
  if (files.length > 50) return json({ error: '单次最多 50 个文件' }, 422);
  const rels = form.getAll('relativePaths').map((s) => String(s).trim());
  if (rels.length !== files.length || rels.some((r) => !validOverlayRel(r))) {
    return json({ error: 'relativePaths 数量需与文件一致，且为安全的音频相对路径（wav/ogg/mp3）' }, 422);
  }
  // 先整体做可解码校验（空 WAV 壳 / WAV 装 Ogg 等），有问题则不写入任何文件
  const bufs: Uint8Array[] = [];
  const problems: string[] = [];
  for (let i = 0; i < files.length; i++) {
    const buf = new Uint8Array(await files[i].arrayBuffer());
    bufs.push(buf);
    const p = audioFileProblem((rels[i].split('.').pop() ?? '').toLowerCase(), buf);
    if (p) problems.push(`${rels[i]}（${p}）`);
  }
  if (problems.length > 0) {
    return json({ error: '包含无法解码的音频文件，未写入任何文件', files: problems }, 422);
  }
  const written: string[] = [];
  const changedRels = new Set<string>();
  try {
    for (let i = 0; i < files.length; i++) {
      const rel = rels[i];
      const buf = bufs[i];
      await env.SOUNDS.put(`extra/${rel}`, buf);
      changedRels.add(rel);
      const dbPath = EXTRA_PREFIX + rel;
      const duration = probeAudioDuration((rel.split('.').pop() ?? '').toLowerCase(), buf, buf.byteLength);
      const libraryId = (lib as any).id;
      await env.DB.batch([
        env.DB.prepare('DELETE FROM library_files WHERE library_id = ? AND path = ?').bind(libraryId, dbPath),
        insertFileStatement(env.DB, libraryId, {
          filename: rel.split('/').pop()!,
          path: dbPath,
          category: rel.split('/').slice(0, -1).join('/'),
          format: (rel.split('.').pop() ?? '').toLowerCase(),
          size: buf.byteLength,
          duration,
        }),
      ]);
      written.push(dbPath);
    }
  } finally {
    // 中途失败时也清理已经落盘的 overlay，避免边缘继续返回旧内容。
    await purgeOverlayEdge(request, [...changedRels]);
  }
  await logAdminAction(env, a.user, 'official.upload', `library:${(lib as any).id}`, written.join(', ').slice(0, 400));
  return json({ ok: true, files: written });
}

/** 删除一个 overlay 文件（path 可带或不带 __extra__/ 前缀）。 */
export async function apiAdminOfficialDelete(request: Request, env: Env) {
  const a = await requireRole(request, env, 'superadmin');
  if ('res' in a) return a.res;
  const lib = await getSystemLibrary(env.DB);
  if (!lib) return json({ error: '官方库不存在' }, 500);
  const body = await bodyJson(request);
  const raw = typeof body?.path === 'string' ? body.path : '';
  const rel = raw.startsWith(EXTRA_PREFIX) ? raw.slice(EXTRA_PREFIX.length) : raw;
  if (!validOverlayRel(rel)) return json({ error: '路径非法' }, 422);
  const dbPath = EXTRA_PREFIX + rel;
  const row = await queryOne(env.DB, 'SELECT * FROM library_files WHERE library_id = ? AND path = ?', [
    (lib as any).id,
    dbPath,
  ]);
  if (!row) return json({ error: '覆盖文件不存在' }, 404);
  await env.SOUNDS.delete(`extra/${rel}`);
  await purgeOverlayEdge(request, [rel]);
  await deleteFileRows(env.DB, (lib as any).id, dbPath);
  await logAdminAction(env, a.user, 'official.delete', `library:${(lib as any).id}`, dbPath);
  return json({ ok: true });
}

// ── storage / maintenance ────────────────────────────────────────────────────

const ADMIN_STORAGE_TTL_MS = 30_000;
type StorageSnapshot = Awaited<ReturnType<typeof computeAdminStorage>>;
const adminStorage = new MaintenanceState(() => new Map<number, {
  value?: StorageSnapshot; expiresAt: number;
}>());

async function computeAdminStorage(env: Env) {
  const bucket=rawSharedSoundBucket(env.SOUNDS);
  const tmpDu = async () => {
    const parts = await Promise.all([
      duPrefix(bucket, 'tmp/'),
      duPrefix(bucket, 'tmp-meta/'),
      duPrefix(bucket, 'tmp-zip/'),
      duPrefix(bucket, 'tmp-mp/'),
    ]);
    return { bytes: parts.reduce((s, p) => s + p.bytes, 0), files: parts.reduce((s, p) => s + p.files, 0) };
  };
  const dirs = [
    { name: 'community', path: 'r2:community/', ...(await duPrefix(bucket, 'community/')) },
    { name: 'library-sounds', path: 'r2:sounds/', ...(await duPrefix(bucket, 'sounds/')) },
    { name: 'tmp', path: 'r2:tmp*/', ...(await tmpDu()) },
    { name: 'official-extra', path: 'r2:extra/', ...(await duPrefix(bucket, 'extra/')) },
    { name: 'shared-audio', path: 'r2:shared-sounds/sha256/', ...(await duPrefix(bucket, 'shared-sounds/sha256/')) },
    { name: 'backup', path: 'r2:backup/', ...(await duPrefix(bucket, 'backup/')) },
  ];
  const one = async (sql: string) => ((await queryOne(env.DB, sql)) as any).c;
  return {
    dirs,
    // D1 不暴露数据库文件大小（对应原 dbBytes = app.db+wal+shm）——恒 0，见 DESIGN.md
    dbBytes: 0,
    counts: {
      users: await one('SELECT COUNT(*) AS c FROM users'),
      libraries: await one('SELECT COUNT(*) AS c FROM libraries WHERE is_system = 0'),
      pendingReview: await one(
        `SELECT COUNT(*) AS c FROM libraries WHERE verification_status = 'pending'`,
      ),
      files: await one('SELECT COUNT(*) AS c FROM library_files'),
      comments: await one('SELECT COUNT(*) AS c FROM comments'),
      reportsOpen: await one(`SELECT COUNT(*) AS c FROM reports WHERE status = 'open'`),
    },
  };
}

export async function apiAdminStorage(request: Request, env: Env) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const cache = adminStorage.get(env);
  let entry = cache.get(a.user.id);
  if (!entry) cache.set(a.user.id, entry = { expiresAt: 0 });
  const refresh = new URL(request.url).searchParams.get('refresh') === '1';
  if (!refresh && entry.value && entry.expiresAt > Date.now()) return privateJson(entry.value);
  const value = await computeAdminStorage(env);
  entry.value = value;
  entry.expiresAt = Date.now() + ADMIN_STORAGE_TTL_MS;
  return privateJson(value);
}

export async function apiAdminCleanTmp(request: Request, env: Env) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  const progress = await cleanTmp(env, undefined, { force: true });
  adminStorage.get(env).clear();
  await logAdminAction(env, a.user, 'storage.clean-tmp', 'tmp', JSON.stringify(progress));
  return json({ ok: true, ...progress });
}

/**
 * Reindex 云上语义：重扫旧 Lasse 的 R2 sounds/ → 重建 data/audio.json + data/tree.json
 * 写回 R2 → 同步 Lasse 文件行 → 回填普通库与官方 overlay 的缺失时长。
 */
export async function apiAdminReindex(request: Request, env: Env) {
  const a = await requireRole(request, env, 'admin');
  if ('res' in a) return a.res;
  try {
    // 1) 只扫描 Lasse 当前指针；旧 sounds/ 与候审内容都不能覆盖当前版。
    const legacy = await queryOne<any>(env.DB,"SELECT * FROM libraries WHERE sound_storage='sounds' ORDER BY id LIMIT 1");
    const prefix = legacy ? libraryLivePrefix(legacy) : 'sounds/';
    const sounds: any[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await env.SOUNDS.list({ prefix, cursor });
      for (const o of page.objects) {
        const rel = o.key.slice(prefix.length);
        if (isLibraryInternalPath(rel) || !AUDIO_RE.test(rel)) continue;
        const duration = await probeR2Object(
          env.SOUNDS,
          o.key,
          (rel.split('.').pop() ?? '').toLowerCase(),
          o.size,
        );
        sounds.push({
          name: rel.split('/').pop(),
          path: rel,
          category: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '',
          format: (rel.split('.').pop() ?? '').toLowerCase(),
          size: o.size,
          duration,
        });
      }
      if (!page.truncated) break;
      cursor = page.cursor;
    }
    sounds.sort((x, y) => x.path.localeCompare(y.path));

    // 2) 重建索引 JSON 写回 R2
    const audioJson = {
      generatedAt: new Date().toISOString(),
      soundsDir: `r2:${prefix}`,
      count: sounds.length,
      sounds,
    };
    const { buildTree } = await import('./zipGuard');
    const tree = buildTree(
      sounds.map((s) => s.path),
      new Map(sounds.map((s) => [s.path, s.size])),
    );
    const indexPrefix = legacy?.active_prefix ? `${prefix}_index/` : 'data/';
    const put1 = await env.SOUNDS.put(`${indexPrefix}audio.json`, JSON.stringify(audioJson), {
      httpMetadata: { contentType: 'application/json' },
    });
    await env.SOUNDS.put(`${indexPrefix}tree.json`, JSON.stringify(tree), {
      httpMetadata: { contentType: 'application/json' },
    });

    // 3) 同步旧 sounds/ 存储的普通库文件行，官方 stable 库单独由分类修复维护。
    const official = await syncOfficialLibrary(env.DB, audioJson, put1?.etag ?? '',legacy?.active_prefix??null);

    // 4) 回填缺失时长（社区库 + 官方 overlay）
    const nullCount = async () =>
      ((await queryOne(env.DB, 'SELECT COUNT(*) AS c FROM library_files WHERE duration IS NULL')) as any).c;
    const before = await nullCount();
    const libs = (await queryAll(env.DB, 'SELECT id, is_system, sound_storage, active_prefix FROM libraries')) as any[];
    for (const l of libs) {
      const rows = (await queryAll(
        env.DB,
        l.is_system
          ? `SELECT path FROM library_files WHERE library_id = ? AND duration IS NULL AND path GLOB '${EXTRA_PREFIX}*'`
          : 'SELECT path FROM library_files WHERE library_id = ? AND duration IS NULL',
        [l.id],
      )) as any[];
      for (const { path: p } of rows) {
        const r = resolveFileKey(l, p);
        if ('error' in r) continue;
        const headObj = await env.SOUNDS.head(r.key);
        if (!headObj) continue;
        const d = await probeR2Object(env.SOUNDS, r.key, (p.split('.').pop() ?? '').toLowerCase(), headObj.size);
        if (d != null) await updateFileDuration(env.DB, l.id, p, d);
      }
    }
    const after = await nullCount();
    const result = {
      officialFiles: official
        ? ((await queryOne(env.DB, 'SELECT COUNT(*) AS c FROM library_files WHERE library_id = ?', [
            (official as any).id,
          ])) as any).c
        : 0,
      durationsFilled: before - after,
      remainingNull: after,
    };
    await logAdminAction(env, a.user, 'storage.reindex', '', JSON.stringify(result));
    return json(result);
  } catch (err: any) {
    return errorResponse(err, 'admin.reindex');
  }
}

// ── backup / restore（superadmin）────────────────────────────────────────────

const BACKUP_FORMAT = 'osl-d1-json-1';
const BACKUP_VERSION = 1;

function backupStamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/** R2 backup/ 前缀只留最新 10 份（对应 pruneBackups）。 */
async function pruneBackups(env: Env) {
  try {
    const keys = (await listAllKeys(env.SOUNDS, 'backup/'))
      .filter((k) => /^backup-.+\.zip$/.test(k.slice('backup/'.length)))
      .sort()
      .reverse();
    await deleteKeys(env.SOUNDS, keys.slice(10));
  } catch {
    /* best effort */
  }
}

/**
 * 备份导出：D1 白名单元数据 JSON → zip（meta/<table>.json + manifest.json）。
 * 与原版的差异：没有 app.db 文件可打包，配置也不含 osu-oauth.config.json
 * （云上配置在 wrangler/secret，不入备份）——备份内容 = 纯数据。
 */
export async function apiAdminBackup(request: Request, env: Env) {
  const a = await requireRole(request, env, 'superadmin');
  if ('res' in a) return a.res;
  try {
    if (request.method === 'GET' || request.method === 'HEAD') {
      const selected = new URL(request.url).searchParams.get('name');
      if (selected && !/^backup-[\w-]+\.zip$/.test(selected)) return json({ error: '备份名称非法' }, 422);
      const key = selected ? `backup/${selected}` : (await listAllKeys(env.SOUNDS, 'backup/'))
        .filter(k => /^backup-[\w-]+\.zip$/.test(k.slice('backup/'.length))).sort().at(-1);
      if (!key) return json({ error: '尚无备份，请先创建备份' }, 404);
      const object = request.method === 'HEAD' ? await env.SOUNDS.head(key) : await env.SOUNDS.get(key);
      if (!object) return json({ error: '备份不存在' }, 404);
      return new Response(request.method === 'HEAD' ? null : (object as R2ObjectBody).body, {
        headers: {
          ...backupHeaders(key.slice('backup/'.length)),
          'Content-Length': String(object.size),
          ETag: object.httpEtag,
        },
      });
    }
    if (request.method !== 'POST') return json({ error: '方法不支持' }, 405);
    const { buf, name } = await createBackup(env, a.user);
    return new Response(buf, { headers: { ...backupHeaders(name), 'Content-Length': String(buf.length) } });
  } catch (err: any) {
    return errorResponse(err, 'admin.backup');
  }
}

const backupHeaders = (name: string) => ({
  'Content-Type': 'application/zip',
  'Content-Disposition': `attachment; filename="${name}"`,
  'Cache-Control': 'private, no-store',
});

export async function createBackup(env: Env, actor: any = null) {
    await ensureFavoriteBeatmaps(env.DB);
    await ensureEventPostsSchema(env.DB);
    const enc = new TextEncoder();
    const {files,counts:tables}=await readBackupSnapshot(env.DB,BACKUP_TABLES,RESTORE_MAX_ROWS,RESTORE_ZIP_MAX_UNCOMPRESSED,bindable);
    const tableRows=(table:string)=>JSON.parse(new TextDecoder().decode(files['meta/'+table+'.json']));
    const libraryAudio=tables.libraries && tables.library_files
      ? await libraryAudioSnapshot(env.SOUNDS,tableRows('libraries'),tableRows('library_files'),false)
          .catch(error=>{console.error('[backup] community audio inventory incomplete',error);return {incomplete:true};})
      : undefined;
    files['manifest.json'] = enc.encode(
      JSON.stringify({ createdAt: new Date().toISOString(), format: BACKUP_FORMAT, version: BACKUP_VERSION, tables, libraryAudio }, null, 1),
    );
    const uncompressed = Object.values(files).reduce((sum, bytes) => sum + bytes.byteLength, 0);
    if (uncompressed > RESTORE_ZIP_MAX_UNCOMPRESSED || Object.keys(files).length > RESTORE_ZIP_MAX_ENTRIES) {
      throw Object.assign(new Error(RESTORE_ZIP_BUDGET_MESSAGE), { status: 413 });
    }
    const buf = zipSync(files, { level: 6 });
    if (buf.length > RESTORE_ZIP_MAX_BYTES) {
      throw Object.assign(new Error(RESTORE_ZIP_BUDGET_MESSAGE), { status: 413 });
    }
    const name = `backup-${backupStamp()}-${crypto.randomUUID().slice(0, 8)}.zip`;
    await env.SOUNDS.put(`backup/${name}`, buf, {
      httpMetadata: { contentType: 'application/zip' },
    });
    await pruneBackups(env);
    await logAdminAction(env, actor, 'backup.create', name, `${buf.length} B`);
    adminStorage.get(env).clear();
    return { buf, name };
}

const RESTORE_MAX_ROWS = 500_000; // 超出说明库太大，应走 migrate-db 离线脚本
// 管理员恢复包预算：压缩前 / 解压后 / 条目数。Worker 只有 128MiB，请求体、FormData/File、
// arrayBuffer 与 fflate 输出会叠加多份副本，因此预算必须远低于内存上限；更大备份走离线迁移。
const RESTORE_ZIP_MAX_BYTES = 8 * 1024 * 1024;
const RESTORE_ZIP_MAX_UNCOMPRESSED = 32 * 1024 * 1024;
const RESTORE_ZIP_MAX_ENTRIES = 128;
const RESTORE_ZIP_BUDGET_MESSAGE = '备份包超过恢复预算（压缩 8MB／解压 32MB／条目 128），请使用离线迁移脚本';
// users必须一次原子恢复，不能在分批间空出可被OAuth重用的账号ID。
const RESTORE_USER_CONFLICT = '备份缺少当前账号或改变账号身份，已拒绝恢复以保护私人云数据；请使用包含当前全部账号且身份一致的备份';
const RESTORE_USER_CONFLICT_SQL = `EXISTS(SELECT 1 FROM users u LEFT JOIN json_each(?) j ON json_extract(j.value,'$.id')=u.id
  WHERE j.value IS NULL OR json_extract(j.value,'$.osu_id') IS NOT u.osu_id)`;
const IDENT_RE = /^[a-z_][a-z0-9_]*$/i;

/** 把 JSON 值规整成 D1 可绑定的标量。 */
function bindable(v: any): string | number | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' || typeof v === 'string') return v;
  return JSON.stringify(v);
}

/**
 * 恢复：吃「本格式」备份 zip（meta/<table>.json）。普通表逐表 DELETE + 批量 INSERT；
 * users保留身份、一次原子UPSERT，账号JSON合计超过1 MiB在写前拒绝并引导离线迁移。
 * 旧版 zip（app.db 文件）→ 422 引导走 migrate-db 离线脚本。
 */
export async function apiAdminBackupRestore(request: Request, env: Env) {
  const a = await requireRole(request, env, 'superadmin');
  if ('res' in a) return a.res;

  let form: FormData;
  try {
    // 先按实际流字节限制 multipart，避免无界 formData 解析；头尾留 64KiB 余量。
    const bytes = await readBoundedBody(request, RESTORE_ZIP_MAX_BYTES + 64 * 1024, '备份包超过 8MB');
    form = await new Response(bytes, { headers: { 'Content-Type': request.headers.get('Content-Type') ?? '' } }).formData();
  } catch (error) {
    if ((error as { status?: number }).status === 413) return json({ error: RESTORE_ZIP_BUDGET_MESSAGE }, 413);
    return json({ error: '上传失败' }, 400);
  }
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) {
    return json({ error: '未收到备份包（字段名 file）' }, 422);
  }
  if (file.size > RESTORE_ZIP_MAX_BYTES) return json({ error: RESTORE_ZIP_BUDGET_MESSAGE }, 413);
  const unzipped:Record<string,Uint8Array>=Object.create(null);
  try {
    const bytes=new Uint8Array(await file.arrayBuffer());
    const {entries,cdOffset}=readMemoryZipDirectory(bytes);
    if (entries.length>RESTORE_ZIP_MAX_ENTRIES || entries.reduce((n,e)=>n+e.size,0)>RESTORE_ZIP_MAX_UNCOMPRESSED) {
      return json({error:RESTORE_ZIP_BUDGET_MESSAGE},413);
    }
    for (const entry of entries) {
      if (Object.hasOwn(unzipped,entry.name) || (/(^|[\\/])manifest\.json\/?$/i.test(entry.name) && entry.name!=='manifest.json')) {
        return json({error:'备份包含重复文件或非规范清单名称，未恢复'},422);
      }
      unzipped[entry.name]=await extractMemoryZipEntry(bytes,entry,cdOffset,RESTORE_ZIP_MAX_UNCOMPRESSED);
    }
  } catch {
    return json({ error: '备份 ZIP 文件损坏或校验失败，未恢复' }, 422);
  }
  if (unzipped['app.db'] && !Object.keys(unzipped).some((k) => k.startsWith('meta/'))) {
    return json(
      { error: '旧版备份（app.db 整库文件）不能直接恢复到 D1，请使用 cloud/scripts/migrate-db.mjs 离线导入' },
      422,
    );
  }
  const dec = new TextDecoder('utf-8',{fatal:true,ignoreBOM:false});
  // Unmanifested, explicitly partial meta/*.json archives are the legacy manual import format.
  // The presence of a manifest always selects strict validation, including older format-1 exports
  // whose version is encoded only in the format string.
  let counts: Record<string,unknown> | null = null;
  let libraryAudio:unknown;
  if (Object.hasOwn(unzipped,'manifest.json')) {
    let manifest;
    try { manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:false}).decode(unzipped['manifest.json'])); }
    catch { return json({error:'备份清单不是有效 JSON，未恢复'},422); }
    if (!manifest || typeof manifest!=='object' || Array.isArray(manifest) || manifest.format!==BACKUP_FORMAT ||
        (Object.hasOwn(manifest,'version') && manifest.version!==BACKUP_VERSION) ||
        !manifest.tables || typeof manifest.tables!=='object' || Array.isArray(manifest.tables)) {
      return json({error:'备份清单的格式、版本或表声明不受支持，未恢复'},422);
    }
    const declared:Record<string,unknown>=manifest.tables;
    if (!Object.entries(declared).every(([name,n]) => BACKUP_TABLES.includes(name) && typeof n==='number' && Number.isSafeInteger(n) && n>=0)) {
      return json({error:'备份清单的表名或行数无效，未恢复'},422);
    }
    counts=declared;
    libraryAudio=manifest.libraryAudio;
  }
  const parsed: { table: string; rows: any[] }[] = [];
  let totalRows = 0;
  for (const [name, bytes] of Object.entries(unzipped)) {
    const m = /^meta\/([a-z_][a-z0-9_]*)\.json$/i.exec(name);
    if (counts && name!=='manifest.json' && name!=='meta/' &&
        (!m || name!==`meta/${m[1]}.json` || !Object.hasOwn(counts,m[1]))) {
      return json({error:'备份包含清单未声明的元数据文件，未恢复'},422);
    }
    if (!m) continue;
    const table = m[1];
    if (!BACKUP_TABLES.includes(table)) continue; // 只恢复白名单表（sessions 不在内）
    if (parsed.some(item => item.table === table)) return json({ error: `备份包含重复元数据表（${table}）` }, 422);
    let rows: any[];
    try {
      rows = JSON.parse(dec.decode(bytes));
    } catch {
      return json({ error: `备份包中 ${name} 不是有效 JSON` }, 422);
    }
    if (!Array.isArray(rows)) return json({ error: `备份包中 ${name} 需为数组` }, 422);
    if (counts && counts[table]!==rows.length) return json({error:`备份表 ${table} 的实际行数与清单不符，未恢复`},422);
    totalRows += rows.length;
    parsed.push({ table, rows });
  }
  if (counts && Object.keys(counts).length!==parsed.length) return json({error:'备份缺少清单中声明的元数据文件，未恢复'},422);
  if (parsed.length === 0) return json({ error: '备份包中缺少 meta/*.json 数据' }, 422);
  // 按表的依赖顺序恢复（BACKUP_TABLES 父表在前），与包内条目顺序无关：D1 强制外键，后恢复父表时
  // 「DELETE FROM libraries」会级联删掉刚恢复的 library_files（2026-10-08 发现，原先依赖导出时的条目顺序）
  parsed.sort((a, b) => BACKUP_TABLES.indexOf(a.table) - BACKUP_TABLES.indexOf(b.table));
  if (totalRows > RESTORE_MAX_ROWS) {
    return json({ error: `备份行数过多（${totalRows} > ${RESTORE_MAX_ROWS}），请走离线迁移脚本` }, 422);
  }

  // 2026-10-08 安全自检 M10：先把所有表的列名 / 行结构全部校验完再动数据（原先逐表「先 DELETE 后校验」，
  // 坏包会在返回 422 之前就把表清空）。
  const plan: { table: string; rows: any[]; cols: string[] }[] = [];
  for (const { table, rows } of parsed) {
    if(rows.some(row=>!row || typeof row!=='object' || Array.isArray(row))) {
      return json({error:`备份行结构不一致（${table}）`},422);
    }
    // A backup must never reauthorize a pending R2 write/deletion. Old partial imports
    // may omit the column, in which case the stable database default applies.
    if(table==='libraries' && rows.some(row=>Object.keys(row).some(k=>
      k.toLowerCase()==='initializing' && (k!=='initializing' || row[k]!==0)))) {
      return json({error:'备份含正在创建或删除的音效库，未恢复'},409);
    }
    if (table==='library_revisions' && rows.some(row=>!['pending','approved','rejected','managed'].includes(row.state))) {
      return json({error:'备份含写入中、待回收或未知状态的版本，未恢复'},409);
    }
    const cols = rows.length ? Object.keys(rows[0]) : [];
    if (!cols.every((c) => IDENT_RE.test(c))) {
      return json({ error: `备份包含非法列名（${table}）` }, 422);
    }
    for (const row of rows) {
      if (typeof row !== 'object' || row === null || !cols.every((c) => Object.hasOwn(row, c))) {
        return json({ error: `备份行结构不一致（${table}）` }, 422);
      }
    }
    if (table === 'event_review_submissions' && cols.includes('osz_r2_key')) {
      for (const row of rows) {
        if (row.osz_r2_key != null && !await env.SOUNDS.head(row.osz_r2_key)) {
          row.osz_r2_key = null;
          row.osz_expired = 1;
        }
      }
      if (!cols.includes('osz_expired') && rows.some(row => row.osz_expired === 1)) {
        cols.push('osz_expired');
        for (const row of rows) row.osz_expired ??= 0;
      }
    }
    plan.push({ table, rows, cols });
  }

  const userPlan = plan.find(item => item.table === 'users');
  let userRows = '', userIdentities = '';
  if (userPlan) {
    // SQLite列名不区分大小写，且rowid/oid是主键别名；只接收实际表列的精确规范拼写。
    const columns = await env.DB.prepare('PRAGMA table_info(users)').all<{ name: string }>();
    const canonical = new Set(columns.results.map(column => column.name));
    if (userPlan.rows.some(row => Object.keys(row).some(column => !canonical.has(column)))) {
      return json({ error: '备份包含非规范用户列名，已拒绝恢复' }, 422);
    }
    const ids = new Set<number>(), osuIds = new Set<number>();
    if (!userPlan.cols.includes('id') || !userPlan.cols.includes('osu_id') || userPlan.rows.some(row => {
      if (!Number.isSafeInteger(row.id) || row.id <= 0 || ids.has(row.id) ||
          row.osu_id !== null && (!Number.isSafeInteger(row.osu_id) || osuIds.has(row.osu_id))) return true;
      ids.add(row.id); if (row.osu_id !== null) osuIds.add(row.osu_id); return false;
    })) return json({ error: '备份用户身份映射无效' }, 422);
    try { const payload=userRestorePayload(userPlan.rows,userPlan.cols,bindable);userIdentities=payload.identities;userRows=payload.records; }
    catch(error) { return errorResponse(error,'restore.users'); }
    // 先只读核对，在任何schema/cache/业务写入之前拒绝旧备份或身份置换。
    const conflict = await env.DB.prepare(`SELECT ${RESTORE_USER_CONFLICT_SQL} AS conflict`).bind(userIdentities).first<{ conflict: number }>();
    if (conflict?.conflict) return json({ error: RESTORE_USER_CONFLICT }, 409);
  }

  const restoredTables = new Set(plan.map(item => item.table));
  let statements: D1PreparedStatement[], postconditions:D1PreparedStatement[];
  try {
    ({before:statements,after:postconditions}=await restoreGuards(env.DB, restoredTables));
    await checkLibraryAudio(env.SOUNDS,plan,libraryAudio);
  }
  catch(error) { return errorResponse(error,'restore.preflight'); }

  // 旧备份可能早于 private 讨论策略：恢复计划执行前保留当前 private 行，恢复该表后以「更严格者保留」UPSERT 覆盖。
  // 只有确认表不存在才视为空；D1 读取失败必须中止恢复，不能把 private 静默降级。
  let privateDiscussionPolicies: unknown[] = [];
  if (plan.some(item => item.table === 'editor_discussion_policies')) {
    const columns = await env.DB.prepare('PRAGMA table_info(editor_discussion_policies)').all<{ name: string }>();
    if (columns.results.length) {
      privateDiscussionPolicies = await queryAll(env.DB,
        `SELECT beatmapset_id, uploader_osu_id, beatmap_ids, verified_at, visibility, updated_at
         FROM editor_discussion_policies WHERE visibility='private'`);
    }
  }

  // 所有表在同一D1事务提交；JSON分块只限制绑定体积，不再拆分事务。
  // 后批次的唯一键／外键错误必须回滚前面的DELETE及用户资料修改。
  // 身份预检通过后才补推荐语列；只有备份确实含带 comment 的推荐行时才需要。
  if (plan.some((item) => item.table === 'beatmap_recommendations' && item.cols.includes('comment'))) {
    await ensureRecommendationComment(env.DB).catch(() => { /* 旧环境可能没有推荐表；备份里也没有该表时不影响恢复 */ });
  }
  if (userPlan) {
    const guard = env.DB.prepare(`SELECT CASE WHEN ${RESTORE_USER_CONFLICT_SQL} THEN json('restore_user_identity_conflict') ELSE json('[]') END`).bind(userIdentities);
    const sql = `INSERT INTO users (${userPlan.cols.join(', ')})
      SELECT ${userPlan.cols.map(col => `json_extract(j.value,'$.${col}')`).join(', ')} FROM json_each(?) j WHERE 1
      ON CONFLICT(id) DO UPDATE SET ${userPlan.cols.filter(col => col !== 'id').map(col => `${col}=excluded.${col}`).join(', ')}`;
    statements.push(guard, env.DB.prepare(sql).bind(userRows));
  }
  // Provenance is a derived index. Rebuild its cursors if the library rows are replaced.
  for (const table of ['sound_content_backfill_files', 'sound_content_backfill_job']) {
    if (!restoredTables.has('libraries')) break;
    if (restoredTables.has(table)) continue;
    try {
      const cols = await env.DB.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
      if (cols.results.length) statements.push(env.DB.prepare(`DELETE FROM ${table}`));
    } catch { /* 旧环境没有该表 */ }
  }
  for (const table of [...EVENT_BACKUP_TABLES].reverse()) {
    if (restoredTables.has(table)) statements.push(env.DB.prepare(`DELETE FROM ${table}`));
  }
  for (const { table, rows, cols } of plan) {
    if (table === 'users') continue;
    if (!EVENT_BACKUP_TABLES.includes(table)) statements.push(env.DB.prepare(`DELETE FROM ${table}`));
    let chunk: string[] = [], bytes = 2;
    const sql = `INSERT INTO ${table} (${cols.join(', ')}) SELECT ${cols.map((_, i) => `json_extract(j.value,'$[${i}]')`).join(', ')} FROM json_each(?) j`;
    const flush = () => { if (chunk.length) statements.push(env.DB.prepare(sql).bind(`[${chunk.join(',')}]`)); chunk = []; bytes = 2; };
    for (const row of rows) {
      const text = JSON.stringify(cols.map(col => bindable(row[col]))), size = new TextEncoder().encode(text).length + 1;
      if (size > BACKUP_MAX_ROW_BYTES) return json({ error: '备份单行超过原子恢复预算，请使用离线迁移；未修改数据' }, 413);
      if (chunk.length >= 200 || bytes + size > BACKUP_MAX_ROW_BYTES) flush();
      chunk.push(text); bytes += size;
    }
    flush();
    if (table === 'editor_discussion_policies' && privateDiscussionPolicies.length) {
      statements.push(env.DB.prepare(`INSERT INTO editor_discussion_policies
        (beatmapset_id, uploader_osu_id, beatmap_ids, verified_at, visibility, updated_at)
        SELECT json_extract(j.value,'$.beatmapset_id'), json_extract(j.value,'$.uploader_osu_id'),
          json_extract(j.value,'$.beatmap_ids'), json_extract(j.value,'$.verified_at'), 'private',
          json_extract(j.value,'$.updated_at')
        FROM json_each(?) j WHERE true
        ON CONFLICT(beatmapset_id) DO UPDATE SET
          uploader_osu_id=excluded.uploader_osu_id, beatmap_ids=excluded.beatmap_ids,
          verified_at=excluded.verified_at, visibility='private', updated_at=excluded.updated_at`)
        .bind(JSON.stringify(privateDiscussionPolicies)));
    }
  }
  const restored: Record<string, number> = {};
  let storageInvalidated = false, committed = false;
  try {
    await ensureFavoriteBeatmaps(env.DB);
    if (EVENT_BACKUP_TABLES.some(table => restoredTables.has(table))) await ensureEventPostsSchema(env.DB);
    await guardRestoredEventMedia(env.DB, plan, statements, postconditions);
    try { await env.DB.batch([...statements,...postconditions]); }
    catch (error) {
      const failure=restoreGuardError(error);
      if (failure) return json({error:failure.error},failure.status);
      if (userPlan) {
        const conflict = await env.DB.prepare(`SELECT ${RESTORE_USER_CONFLICT_SQL} AS conflict`).bind(userIdentities).first<{ conflict: number }>();
        if (conflict?.conflict) return json({ error: RESTORE_USER_CONFLICT }, 409);
      }
      throw error;
    }
    committed = true;
    for (const { table, rows } of plan) restored[table] = rows.length;
    storageInvalidated = true;
    await invalidateAllUserStorage(env);
    // 旧备份可能仍把 Lasse 记成系统库；保留既有分类兼容修复。
    await repairLibraryClassification(env.DB);
  } catch (err: any) {
    console.error('backup.restore', err);
    return json({ error: committed ? '数据已原子恢复，但后续分类修复失败，请重试或使用离线脚本' : '恢复失败，原有数据未被本次恢复替换；请检查备份或使用离线脚本' }, 500);
  } finally {
    if (storageInvalidated) {
      await invalidateAllUserStorage(env);
      adminStorage.get(env).clear();
    }
  }
  await logAdminAction(
    env,
    a.user,
    'backup.restore',
    `tables:${parsed.length}`,
    JSON.stringify(restored).slice(0, 400),
  );
  return json({ restored, totalRows });
}
