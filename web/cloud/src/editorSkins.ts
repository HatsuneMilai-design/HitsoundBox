/** Private skin snapshots. Assets share the existing account quota and immutable blob storage. */
import type { Env } from './env';
import { requireAuth, requireWriter, json, errorResponse } from './guards';
import { ensureEditorSchema, collectEditorGarbage, apiEditorBlobsCheck, apiEditorBlobGet, apiEditorBlobPut } from './editorSaves';
import { withEditorAccountLock, editorBlobObjectKey, editorBlobDeletionStatement } from './editorBlobReservations';
import { registeredEditorBlobSizes } from './editorManifestValidation';
import { readBoundedBody } from './bodyLimit';
import { parseSkinManifest, SKIN_ID, SKIN_SHA, SKIN_MANIFEST_MAX } from '../../src/editor/skin/skinCloudPolicy';
import { SKIN_LIMITS } from '../../src/editor/skin/types';

interface SkinRow { id: string; user_id: number; name: string; author: string; file_count: number; manifest: string; blobs: string; size: number; created_at: number }
const headers = { 'Cache-Control': 'private, no-store' };
const summary = (r: SkinRow) => ({ id: r.id, name: r.name, author: r.author, fileCount: r.file_count, size: r.size, createdAt: r.created_at });
const missing = () => json({ error: '云端皮肤不存在' }, 404, headers);
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
async function skinAuth(request: Request, env: Env, writing = false) {
  const auth = await (writing ? requireWriter : requireAuth)(request, env);
  if ('res' in auth) return auth;
  const expected = request.headers.get('X-Skin-Account');
  return expected !== null && expected !== String(auth.user.id)
    ? { res: json({ error: '登录账号已变化，请重新打开皮肤窗口' }, 409, headers) } : auth;
}
export async function apiSkinBlobsCheck(request: Request, env: Env): Promise<Response> {
  const a = await skinAuth(request, env, true); return 'res' in a ? a.res : apiEditorBlobsCheck(request, env);
}
export async function apiSkinBlobGet(request: Request, env: Env, sha: string): Promise<Response> {
  const a = await skinAuth(request, env); return 'res' in a ? a.res : apiEditorBlobGet(request, env, sha);
}
export async function apiSkinBlobPut(request: Request, env: Env, sha: string): Promise<Response> {
  const a = await skinAuth(request, env, true); return 'res' in a ? a.res : apiEditorBlobPut(request, env, sha);
}

export async function apiEditorSkinsList(request: Request, env: Env): Promise<Response> {
  const auth = await skinAuth(request, env); if ('res' in auth) return auth.res;
  await ensureEditorSchema(env.DB);
  const rows = await env.DB.prepare('SELECT * FROM editor_skins WHERE user_id=? ORDER BY created_at DESC,id DESC LIMIT 12').bind(auth.user.id).all<SkinRow>();
  return json({ skins: rows.results.map(summary) }, 200, headers);
}
export async function apiEditorSkinGet(request: Request, env: Env, id: string): Promise<Response> {
  const auth = await skinAuth(request, env); if ('res' in auth) return auth.res;
  if (!SKIN_ID.test(id)) return missing(); await ensureEditorSchema(env.DB);
  const row = await env.DB.prepare('SELECT * FROM editor_skins WHERE user_id=? AND id=?').bind(auth.user.id, id).first<SkinRow>();
  return row ? json({ skin: summary(row), manifest: row.manifest, blobs: JSON.parse(row.blobs) }, 200, headers) : missing();
}
export async function apiEditorSkinCreate(request: Request, env: Env): Promise<Response> {
  const auth = await skinAuth(request, env, true); if ('res' in auth) return auth.res;
  try {
    const b = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 24 * 1024))) as { id?: unknown; manifest?: unknown; blobs?: unknown };
    if (!b || typeof b.id !== 'string' || !SKIN_ID.test(b.id) || typeof b.manifest !== 'string' || !SKIN_SHA.test(b.manifest)
      || !Array.isArray(b.blobs) || b.blobs.length < 2 || b.blobs.length > SKIN_LIMITS.maxFiles + 1
      || !b.blobs.every(s => typeof s === 'string' && SKIN_SHA.test(s)) || new Set(b.blobs).size !== b.blobs.length || !b.blobs.includes(b.manifest)) throw fail(400, '皮肤上传参数无效');
    const id = b.id, manifestSha = b.manifest, blobs = b.blobs as string[], userId = auth.user.id;
    await ensureEditorSchema(env.DB);
    return await withEditorAccountLock(env, userId, async (check, token) => {
      const old = await env.DB.prepare('SELECT * FROM editor_skins WHERE user_id=? AND id=?').bind(userId, id).first<SkinRow>();
      if (old) {
        if (old.manifest !== manifestSha || old.blobs !== JSON.stringify(blobs)) throw fail(409, '皮肤已存在，请刷新列表');
        return json({ skin: summary(old), unchanged: true }, 200, headers);
      }
      const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM editor_skins WHERE user_id=?').bind(userId).first<{ n: number }>();
      if ((count?.n ?? 0) >= SKIN_LIMITS.maxSavedSkins) throw fail(413, '云端最多保存12份皮肤，请先删除不需要的副本');
      const sizes = await registeredEditorBlobSizes(env.DB, userId, blobs);
      if (sizes.size !== blobs.length || (sizes.get(manifestSha) ?? Infinity) > SKIN_MANIFEST_MAX) throw fail(400, '皮肤文件尚未上传完整');
      const obj = await env.SOUNDS.get(await editorBlobObjectKey(env.DB, userId, manifestSha));
      if (!obj || obj.size !== sizes.get(manifestSha) || obj.size > SKIN_MANIFEST_MAX) throw fail(400, '皮肤清单缺失或损坏');
      let m; try { m = parseSkinManifest(await obj.text()); } catch { throw fail(400, '皮肤清单无效或超过容量限制'); }
      const expected = new Set([manifestSha, ...m.assets.map(a => a.sha256)]);
      if (expected.size !== blobs.length || blobs.some(sha => !expected.has(sha)) || m.assets.some(a => sizes.get(a.sha256) !== a.size)) throw fail(400, '皮肤素材与清单不一致');
      await check(); const now = Date.now(), serialized = JSON.stringify(blobs), size = [...sizes.values()].reduce((a, v) => a + v, 0);
      const result = await env.DB.batch([
        env.DB.prepare(`INSERT INTO editor_skins(id,user_id,name,author,file_count,manifest,blobs,size,created_at)
          SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM editor_account_locks WHERE user_id=? AND token=? AND lease_until>?)
          AND NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN editor_blobs b ON b.user_id=? AND b.sha256=j.value LEFT JOIN editor_blob_deletions d ON d.user_id=b.user_id AND d.sha256=b.sha256 WHERE b.sha256 IS NULL OR d.sha256 IS NOT NULL)`)
          .bind(id,userId,m.name,m.author,m.assets.length,manifestSha,serialized,size,now,userId,token,Date.now(),serialized,userId),
        env.DB.prepare(`INSERT INTO editor_skin_blobs(skin_id,user_id,sha256) SELECT ?,?,j.value FROM json_each(?) j
          WHERE EXISTS(SELECT 1 FROM editor_skins s WHERE s.id=? AND s.user_id=? AND s.manifest=?)`).bind(id,userId,serialized,id,userId,manifestSha),
      ]);
      if (!result[0].meta.changes) throw fail(409, '皮肤上传状态已变化，请重试');
      return json({ skin: { id, name: m.name, author: m.author, fileCount: m.assets.length, size, createdAt: now } }, 201, headers);
    });
  } catch (error) { if (error instanceof SyntaxError) return json({ error: '皮肤上传参数无效' }, 400, headers); return errorResponse(error, 'editor.skin.create'); }
}
export async function apiEditorSkinDelete(request: Request, env: Env, id: string): Promise<Response> {
  const auth = await skinAuth(request, env, true); if ('res' in auth) return auth.res;
  if (!SKIN_ID.test(id)) return missing(); await ensureEditorSchema(env.DB);
  try { return await withEditorAccountLock(env, auth.user.id, async (check, token) => {
    const row = await env.DB.prepare('SELECT * FROM editor_skins WHERE user_id=? AND id=?').bind(auth.user.id,id).first<SkinRow>();
    if (!row) return missing(); await check();
    await env.DB.batch([
      env.DB.prepare('DELETE FROM editor_skin_blobs WHERE skin_id=? AND user_id=? AND EXISTS(SELECT 1 FROM editor_account_locks WHERE user_id=? AND token=? AND lease_until>?)').bind(id,auth.user.id,auth.user.id,token,Date.now()),
      env.DB.prepare('DELETE FROM editor_skins WHERE id=? AND user_id=? AND EXISTS(SELECT 1 FROM editor_account_locks WHERE user_id=? AND token=? AND lease_until>?)').bind(id,auth.user.id,auth.user.id,token,Date.now()),
      editorBlobDeletionStatement(env,auth.user.id,JSON.parse(row.blobs) as string[],token),
    ]);
    await check(); await collectEditorGarbage(env,auth.user.id,JSON.parse(row.blobs),false,check,token);
    return json({ ok: true }, 200, headers);
  }); } catch (error) { return errorResponse(error, 'editor.skin.delete'); }
}
