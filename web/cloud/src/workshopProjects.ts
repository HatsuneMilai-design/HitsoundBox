import type { Env } from './env';
import { requireAuth, requireWriter, isAdmin, json, errorResponse } from './guards';
import { ensureEditorSchema, collectEditorGarbage, apiEditorBlobGet } from './editorSaves';
import { reserveEditorBlob, putReservedEditorBlob, withEditorAccountLock, editorBlobObjectKey, cleanupExpiredEditorBlobs, editorBlobDeletionStatement } from './editorBlobReservations';
import { registeredEditorBlobSizes } from './editorManifestValidation';
import { maxEditorStorageBytesPerUser } from './settings';
import { PROJECT_ID, PROJECT_SHA, PROJECT_AUDIO_MAX, PROJECT_MANIFEST_MAX, parseProjectJson } from '../../src/workshop/projectPolicy';

import { readBoundedBody } from './bodyLimit';
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const notFound = () => json({ error: '工程不存在' }, 404, { 'Cache-Control': 'private, no-store' });
const boundedBody = (request: Request, max: number) => readBoundedBody(request, max, '工程文件过大');
const shaOf = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(v => v.toString(16).padStart(2, '0')).join('');
interface ProjectRow { id: string; user_id: number; name: string; manifest: string; blobs: string; size: number; created_at: number }
const publicProject = (r: ProjectRow) => ({ id: r.id, name: r.name, manifest: r.manifest, size: r.size, createdAt: r.created_at });

export async function apiWorkshopBlobPut(request: Request, env: Env, sha: string): Promise<Response> {
  const auth = await requireWriter(request, env); if ('res' in auth) return auth.res;
  if (!PROJECT_SHA.test(sha)) return json({ error: '文件标识无效' }, 400);
  try {
    const bytes = await boundedBody(request, PROJECT_AUDIO_MAX); if (!bytes.length || await shaOf(bytes) !== sha) throw fail(400, '文件内容与标识不符');
    await ensureEditorSchema(env.DB); await cleanupExpiredEditorBlobs(env, Date.now(), auth.user.id);
    const cap = isAdmin(env, auth.user) ? null : await maxEditorStorageBytesPerUser(env.DB);
    let reservation;
    try { reservation = await reserveEditorBlob(env, auth.user.id, sha, bytes.length, cap); }
    catch (error) { if ((error as {status?:number}).status !== 413) throw error; await withEditorAccountLock(env, auth.user.id, (check, token) => collectEditorGarbage(env, auth.user.id, [], true, check, token)); reservation = await reserveEditorBlob(env, auth.user.id, sha, bytes.length, cap); }
    if ('existed' in reservation) return json({ ok: true, existed: true });
    await putReservedEditorBlob(env, reservation, bytes); return json({ ok: true }, 201);
  } catch (error) { return errorResponse(error, 'workshop.project.blob'); }
}
export const apiWorkshopBlobGet = apiEditorBlobGet;
export async function apiWorkshopProjectsList(request: Request, env: Env): Promise<Response> {
  const auth = await requireAuth(request, env); if ('res' in auth) return auth.res;
  await ensureEditorSchema(env.DB);
  // At most100 immutable snapshots; one bounded owner-only list makes every record reachable.
  const rows = await env.DB.prepare('SELECT * FROM workshop_projects WHERE user_id=? ORDER BY created_at DESC,id DESC LIMIT 100').bind(auth.user.id).all<ProjectRow>();
  return json({ projects: rows.results.map(publicProject) }, 200, { 'Cache-Control': 'private, no-store' });
}
export async function apiWorkshopProjectCreate(request: Request, env: Env): Promise<Response> {
  const auth = await requireWriter(request, env); if ('res' in auth) return auth.res;
  try {
    const body = JSON.parse(new TextDecoder().decode(await boundedBody(request, 8192))) as { id?: unknown; manifest?: unknown; blobs?: unknown };
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.id !== 'string' || !PROJECT_ID.test(body.id) || typeof body.manifest !== 'string' || !PROJECT_SHA.test(body.manifest) || !Array.isArray(body.blobs) || body.blobs.length < 1 || body.blobs.length > 17 || !body.blobs.every(s => typeof s === 'string' && PROJECT_SHA.test(s)) || new Set(body.blobs).size !== body.blobs.length || !body.blobs.includes(body.manifest)) throw fail(400, '工程保存参数无效');
    const id = body.id, manifestSha = body.manifest, blobs = body.blobs as string[], userId = auth.user.id;
    await ensureEditorSchema(env.DB);
    return await withEditorAccountLock(env, userId, async (check, token) => {
      const previous = await env.DB.prepare('SELECT * FROM workshop_projects WHERE id=? AND user_id=?').bind(id, userId).first<ProjectRow>();
      if (previous) {
        if (previous.manifest !== manifestSha || previous.blobs !== JSON.stringify(blobs)) throw fail(409, '这次保存标识已用于另一个工程，请另存新工程');
        return json({ project: publicProject(previous), unchanged: true });
      }
      const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM workshop_projects WHERE user_id=?').bind(userId).first<{n:number}>();
      if ((count?.n ?? 0) >= 100) throw fail(413, '已保存100份工程，请先删除不需要的工程');
      const sizes = await registeredEditorBlobSizes(env.DB, userId, blobs);
      if (sizes.size !== blobs.length || (sizes.get(manifestSha) ?? Infinity) > PROJECT_MANIFEST_MAX) throw fail(400, '工程文件尚未上传完整');
      const object = await env.SOUNDS.get(await editorBlobObjectKey(env.DB, userId, manifestSha));
      if (!object || object.size !== sizes.get(manifestSha) || object.size > PROJECT_MANIFEST_MAX) throw fail(400, '工程清单缺失或损坏');
      let manifest; try { manifest = parseProjectJson(await object.text()); } catch { throw fail(400, '工程清单无效或超出安全限制'); }
      const expected = new Set([manifestSha, ...manifest.assets.map(a => a.sha256)]);
      if (expected.size !== blobs.length || blobs.some(sha => !expected.has(sha)) || manifest.assets.some(a => sizes.get(a.sha256) !== a.size)) throw fail(400, '工程素材与清单不一致');
      await check(); const now = Date.now(), size = [...sizes.values()].reduce((a, b) => a + b, 0), serialized = JSON.stringify(blobs);
      const inserted = await env.DB.batch([
        env.DB.prepare(`INSERT INTO workshop_projects(id,user_id,name,manifest,blobs,size,created_at)
          SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM editor_account_locks WHERE user_id=? AND token=? AND lease_until>?)
          AND NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN editor_blobs b ON b.user_id=? AND b.sha256=j.value LEFT JOIN editor_blob_deletions d ON d.user_id=b.user_id AND d.sha256=b.sha256 WHERE b.sha256 IS NULL OR d.sha256 IS NOT NULL)`)
          .bind(id,userId,manifest.name || '未命名组合',manifestSha,serialized,size,now,userId,token,Date.now(),serialized,userId),
        env.DB.prepare(`INSERT INTO workshop_project_blobs(project_id,user_id,sha256) SELECT ?,?,j.value FROM json_each(?) j
          WHERE EXISTS(SELECT 1 FROM workshop_projects p WHERE p.id=? AND p.user_id=? AND p.manifest=?)`).bind(id,userId,serialized,id,userId,manifestSha),
      ]);
      if (!inserted[0].meta.changes) throw fail(409, '工程保存状态已变化，请重试');
      return json({ project: { id, name: manifest.name || '未命名组合', manifest: manifestSha, size, createdAt: now } }, 201);
    });
  } catch (error) { if (error instanceof SyntaxError) return json({ error: '工程保存参数无效' }, 400); return errorResponse(error, 'workshop.project.create'); }
}
export async function apiWorkshopProjectGet(request: Request, env: Env, id: string): Promise<Response> {
  const auth = await requireAuth(request, env); if ('res' in auth) return auth.res;
  if (!PROJECT_ID.test(id)) return notFound(); await ensureEditorSchema(env.DB);
  const row = await env.DB.prepare('SELECT * FROM workshop_projects WHERE id=? AND user_id=?').bind(id,auth.user.id).first<ProjectRow>();
  return row ? json({ project: publicProject(row), blobs: JSON.parse(row.blobs) },200,{'Cache-Control':'private, no-store'}) : notFound();
}
export async function apiWorkshopProjectDelete(request: Request, env: Env, id: string): Promise<Response> {
  const auth = await requireWriter(request, env); if ('res' in auth) return auth.res;
  if (!PROJECT_ID.test(id)) return notFound(); await ensureEditorSchema(env.DB);
  try { return await withEditorAccountLock(env,auth.user.id,async(check,token)=>{
    const row = await env.DB.prepare('SELECT * FROM workshop_projects WHERE id=? AND user_id=?').bind(id,auth.user.id).first<ProjectRow>();
    if (!row) return notFound(); await check();
    await env.DB.batch([
      env.DB.prepare('DELETE FROM workshop_project_blobs WHERE project_id=? AND user_id=? AND EXISTS(SELECT 1 FROM editor_account_locks WHERE user_id=? AND token=? AND lease_until>?)').bind(id,auth.user.id,auth.user.id,token,Date.now()),
      env.DB.prepare('DELETE FROM workshop_projects WHERE id=? AND user_id=? AND EXISTS(SELECT 1 FROM editor_account_locks WHERE user_id=? AND token=? AND lease_until>?)').bind(id,auth.user.id,auth.user.id,token,Date.now()),
      editorBlobDeletionStatement(env,auth.user.id,JSON.parse(row.blobs) as string[],token),
    ]);
    await check(); await collectEditorGarbage(env,auth.user.id,JSON.parse(row.blobs),false,check,token);
    return json({ok:true});
  }); } catch(error) { return errorResponse(error,'workshop.project.delete'); }
}
