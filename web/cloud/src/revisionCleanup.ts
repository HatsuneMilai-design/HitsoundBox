/** 定时回收失败写入；确认 R2 前缀为空后才删除所有者记录、释放实际用量。 */
import type { Env } from './env';
import { deleteLibrary } from './db';
import { ensureRevisionSchema } from './libraryRevisions';
import { withUserStorageInvalidation } from './quota';
import { ensureSchemaOnce } from './schemaOnce';
import { LEGACY_EXTRA_PREFIX, type LibraryStorage } from './libraryStorage';

/** 管理员驳回的版本保留 7 天供审计，之后转入 failed 并回收 R2 快照。 */
export const REJECTED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

async function clearPrefix(env: Env, prefix: string, canDelete?: () => Promise<boolean>, pages=3): Promise<boolean> {
  for(let page=0;page<pages;page++) {
    const listed=await env.SOUNDS.list({prefix,limit:100});
    if(!listed.objects.length) return true;
    if (canDelete && !await canDelete()) return false;
    await env.SOUNDS.delete(listed.objects.map(o=>o.key));
  }
  return !(await env.SOUNDS.list({prefix,limit:1})).objects.length;
}

/** HTTP 删除与 cron 共用同一清单，依附的历史/路径直到 R2 成功后才移除。 */
export async function finishLibraryDeletion(env: Env, id: number, pages=3): Promise<boolean> {
  const db=env.DB, token=crypto.randomUUID(), ttl=120_000;
  await ensureSchemaOnce(db,'library_cleanup_leases',1,[
    'CREATE TABLE IF NOT EXISTS library_cleanup_leases(library_id INTEGER PRIMARY KEY,token TEXT NOT NULL,expires_at INTEGER NOT NULL)',
  ]);
  const claim=await db.prepare(`INSERT INTO library_cleanup_leases(library_id,token,expires_at)
    SELECT id,?,? FROM libraries WHERE id=? AND initializing=2
    ON CONFLICT(library_id) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at
    WHERE library_cleanup_leases.expires_at<=?`).bind(token,Date.now()+ttl,id,Date.now()).run();
  if(!claim.meta.changes) return false;
  const owns=async()=>!!(await db.prepare(`UPDATE library_cleanup_leases SET expires_at=?
    WHERE library_id=? AND token=? AND expires_at>? AND EXISTS(SELECT 1 FROM libraries WHERE id=? AND initializing=2)`)
    .bind(Date.now()+ttl,id,token,Date.now(),id).run()).meta.changes;
  try {
    const lib=await db.prepare('SELECT * FROM libraries WHERE id=? AND initializing=2').bind(id).first<LibraryStorage>();
    if(!lib || !await clearPrefix(env,`community/${id}/`,owns,pages)) return false;
    if(lib.sound_storage==='sounds') {
      if(await db.prepare("SELECT 1 FROM libraries WHERE id!=? AND sound_storage='sounds'").bind(id).first()) throw new Error('旧音频目录所有权不唯一');
      if(!await clearPrefix(env,'sounds/',owns,pages)) return false;
      const extras=await db.prepare(`WITH owned(path) AS (
        SELECT path FROM library_files WHERE library_id=? AND ?='' AND path GLOB '__extra__/*'
        UNION SELECT f.path FROM library_revision_files f JOIN library_revisions r ON r.id=f.revision_id
          WHERE r.library_id=? AND r.prefix='sounds/' AND f.path GLOB '__extra__/*')
        SELECT path FROM owned WHERE NOT EXISTS(SELECT 1 FROM library_files f JOIN libraries l ON l.id=f.library_id
          WHERE l.id!=? AND l.is_system=1 AND f.path=owned.path)`)
        .bind(id,lib.active_prefix??'',id,id).all<{path:string}>();
      for(let i=0;i<extras.results.length;i+=1000) {
        if(!await owns()) return false;
        await env.SOUNDS.delete(extras.results.slice(i,i+1000).map(f=>'extra/'+f.path.slice(LEGACY_EXTRA_PREFIX.length)));
      }
    }
    if(!await owns()) return false;
    await deleteLibrary(db,id,token);
    return true;
  } finally {
    await db.prepare('DELETE FROM library_cleanup_leases WHERE library_id=? AND token=?').bind(id,token).run();
  }
}

/** 取消与定时回收共用；保留失败归属，只有确认本 UUID 区域为空才能释放记录。 */
export async function cleanupFailedRevision(env: Env, revisionId: string): Promise<boolean> {
  await ensureRevisionSchema(env.DB);
  const r = await env.DB.prepare(`SELECT r.id,r.library_id,r.prefix,r.state,l.owner_id,l.active_prefix FROM library_revisions r
    JOIN libraries l ON l.id=r.library_id WHERE r.id=?`).bind(revisionId)
    .first<{id:string;library_id:number;prefix:string;state:string;owner_id:number;active_prefix:string|null}>();
  if (!r) return true;
  if (r.state !== 'failed' || r.active_prefix === r.prefix || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(r.id)
    || r.prefix !== `community/${r.library_id}/revisions/${r.id}/`) return false;
  const writable = `EXISTS(SELECT 1 FROM library_revisions r WHERE r.id=? AND r.state='failed'
    AND r.library_id=? AND r.prefix=?
    AND NOT EXISTS(SELECT 1 FROM libraries l WHERE l.id=r.library_id AND l.active_prefix=r.prefix))`;
  const args = [r.id,r.library_id,r.prefix];
  return withUserStorageInvalidation(env,r.owner_id,async()=>{
    const canDelete = async () => !!await env.DB.prepare(`SELECT 1 WHERE ${writable}`).bind(...args).first();
    if (!await clearPrefix(env,r.prefix,canDelete)) return false;
    const results = await env.DB.batch([
      env.DB.prepare(`DELETE FROM library_revision_files WHERE revision_id=? AND ${writable}`).bind(r.id,...args),
      env.DB.prepare(`DELETE FROM library_revisions WHERE id=? AND ${writable}`).bind(r.id,...args),
    ]);
    return Number(results[1].meta.changes) === 1
      || !await env.DB.prepare('SELECT 1 FROM library_revisions WHERE id=?').bind(r.id).first();
  });
}

export async function cleanupFailedLibraryWrites(env: Env): Promise<void> {
  await ensureRevisionSchema(env.DB);
  const expired = new Date(Date.now()-60*60*1000).toISOString().replace('T',' ').slice(0,19);
  const rejectedExpired = new Date(Date.now()-REJECTED_RETENTION_MS).toISOString().replace('T',' ').slice(0,19);
  const revisions=(await env.DB.prepare(`SELECT r.id,r.library_id,r.prefix,l.owner_id FROM library_revisions r
    JOIN libraries l ON l.id=r.library_id WHERE l.active_prefix IS NOT r.prefix
    AND r.prefix='community/' || r.library_id || '/revisions/' || r.id || '/'
    AND length(r.id)=36 AND lower(r.id) NOT GLOB '*[^0-9a-f-]*' AND length(replace(r.id,'-',''))=32
    AND substr(r.id,9,1)='-' AND substr(r.id,14,1)='-' AND substr(r.id,19,1)='-' AND substr(r.id,24,1)='-'
    AND (r.state='failed' OR (r.state IN ('staging','maintenance') AND r.created_at<?)
      OR (r.state='rejected' AND COALESCE(r.rejected_at,r.created_at)<?))
    ORDER BY r.created_at LIMIT 10`).bind(expired,rejectedExpired).all<{id:string;library_id:number;prefix:string;owner_id:number}>()).results;
  for(const r of revisions) {
    if(!new RegExp(`^community/${r.library_id}/revisions/[0-9a-f-]{36}/$`,'i').test(r.prefix)) continue;
    try {
      const claim=await env.DB.prepare(`UPDATE library_revisions SET state='failed' WHERE id=?
        AND (state='failed' OR (state IN ('staging','maintenance') AND created_at<?)
          OR (state='rejected' AND COALESCE(rejected_at,created_at)<?))
        AND NOT EXISTS(SELECT 1 FROM libraries WHERE id=library_revisions.library_id AND active_prefix=library_revisions.prefix)`).bind(r.id,expired,rejectedExpired).run();
      if(Number(claim.meta.changes)!==1) continue;
      await cleanupFailedRevision(env,r.id);
    } catch(err) { console.error('[revisions] retry cleanup failed',err); }
  }
  const libraries=(await env.DB.prepare(`SELECT id,owner_id FROM libraries WHERE initializing=2
    OR (initializing=1 AND created_at<?) ORDER BY created_at LIMIT 10`).bind(expired).all<{id:number;owner_id:number}>()).results;
  for(const l of libraries) {
    try {
      const claim=await env.DB.prepare(`UPDATE libraries SET initializing=2 WHERE id=?
        AND (initializing=2 OR (initializing=1 AND created_at<?))`).bind(l.id,expired).run();
      if(Number(claim.meta.changes)!==1) continue;
      await withUserStorageInvalidation(env,l.owner_id,async()=>{
        await finishLibraryDeletion(env,l.id);
      });
    } catch(err) { console.error('[libraries] retry initial cleanup failed',err); }
  }
}
