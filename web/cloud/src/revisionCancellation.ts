/** 库主取消候审内容；管理员驳回仍使用 rejected 历史，不进入回收队列。 */
import type { Env } from './env';
import { getLibrary } from './db';
import { errorResponse, isSuperAdmin, json, requireWriter } from './guards';
import { getLibraryRevision } from './libraryRevisions';
import { cleanupFailedRevision } from './revisionCleanup';

export async function apiRevisionCancel(request: Request, env: Env, seg: string, token: string): Promise<Response> {
  const auth = await requireWriter(request,env);
  if ('res' in auth) return auth.res;
  const id = Number(seg);
  if (!Number.isSafeInteger(id) || id <= 0
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)) {
    return json({error:'版本提交不存在'},404);
  }
  const lib = await getLibrary(env.DB,id);
  if (!lib || (lib.owner_id !== auth.user.id && !isSuperAdmin(auth.user))) return json({error:'版本提交不存在'},404);
  try {
    const revision = await getLibraryRevision(env.DB,id,token);
    if (!revision || revision.state !== 'pending') return json({error:'此版本已处理，请刷新'},409);
    if (revision.prefix !== `community/${id}/revisions/${token}/`) return json({error:'版本存储记录非法'},409);
    const nonce = crypto.randomUUID();
    // 同一事务先完成具体候审的拒绝，再仅将本次拒绝标记为可回收。
    // 第二条 SQL 故障会整体回滚，避免取消留下永久 rejected 存量。
    const inactive = `NOT EXISTS(SELECT 1 FROM libraries l WHERE l.id=library_revisions.library_id AND l.active_prefix=library_revisions.prefix)`;
    const results = await env.DB.batch([
      env.DB.prepare(`UPDATE library_revisions SET state='rejected',decision_nonce=?
        WHERE id=? AND library_id=? AND prefix=? AND state='pending' AND ${inactive}`)
        .bind(nonce,token,id,revision.prefix),
      env.DB.prepare(`UPDATE library_revisions SET state='failed'
        WHERE id=? AND library_id=? AND prefix=? AND state='rejected' AND decision_nonce=? AND ${inactive}`)
        .bind(token,id,revision.prefix,nonce),
    ]);
    if (results.some(result => Number(result.meta.changes) !== 1)) return json({error:'此版本已处理，请刷新'},409);
    try {
      const cleaned = await cleanupFailedRevision(env,token);
      return json(cleaned ? {ok:true} : {ok:true,cleanupPending:true});
    } catch (err) {
      console.error('[revisions] cancelled cleanup deferred',err);
      // 已持久取消，实际存量继续按库主计费；定时任务确认为空后再释放。
      return json({ok:true,cleanupPending:true});
    }
  } catch (err) { return errorResponse(err,'revisions.cancel'); }
}
