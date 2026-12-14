/** Recoverable two-system publication: the intent precedes R2 writes and the
 * pointer and commit decision are changed in the same D1 transaction. */
import type {Env} from './env';
import {ensureSchemaOnce} from './schemaOnce';
import {ensureRevisionSchema} from './libraryRevisions';
import {LIBRARY_COVER_RE} from './libraryStorage';
import {invalidateUserStorage} from './quota';

const schema=[
  `CREATE TABLE IF NOT EXISTS library_cover_writes (
    candidate TEXT PRIMARY KEY,library_id INTEGER NOT NULL,owner_id INTEGER NOT NULL,old_cover TEXT,
    state TEXT NOT NULL CHECK(state IN ('staging','committed','abandoned')), due INTEGER NOT NULL,
    lease TEXT, lease_until INTEGER NOT NULL DEFAULT 0)`,
  'CREATE INDEX IF NOT EXISTS idx_cover_writes_due ON library_cover_writes(due)',
  'CREATE TABLE IF NOT EXISTS library_retired_covers(library_id INTEGER NOT NULL,filename TEXT NOT NULL,PRIMARY KEY(library_id,filename)) WITHOUT ROWID',
];
const ensure=(db:D1Database)=>ensureSchemaOnce(db,'library-cover-writes',1,schema);
const conflict=()=>Object.assign(new Error('音效库或封面已变化，请刷新后重试'),{status:409});

// A metadata-only backup cannot recreate deleted bytes. Persist the decision
// before R2 deletion so even a *completed* GC cannot race an older restore.
export async function retireCover(db:D1Database,id:number,filename:string,hasCoverColumn=true) {
  await ensure(db);
  const unused=hasCoverColumn ? 'NOT EXISTS(SELECT 1 FROM libraries WHERE id=? AND cover_image=?)' :
    "NOT EXISTS(SELECT 1 FROM pragma_table_info('libraries') WHERE name='cover_image')";
  const args=hasCoverColumn ? [id,filename,id,filename] : [id,filename];
  const claimed=await db.prepare(`INSERT INTO library_retired_covers(library_id,filename) SELECT ?,? WHERE ${unused}
    ON CONFLICT(library_id,filename) DO UPDATE SET filename=excluded.filename`).bind(...args).run();
  return claimed.meta.changes===1;
}

export async function beginCoverWrite(db:D1Database,id:number,owner:number,old:string|null,candidate:string) {
  await ensureRevisionSchema(db);
  await ensure(db);
  const result=await db.prepare(`INSERT INTO library_cover_writes(candidate,library_id,owner_id,old_cover,state,due)
    SELECT ?,id,owner_id,cover_image,'staging',? FROM libraries
    WHERE id=? AND owner_id=? AND cover_image IS ? AND initializing=0`)
    .bind(candidate,Date.now()+60*60*1000,id,owner,old).run();
  if(!result.meta.changes)throw conflict();
}

export async function commitCoverWrite(db:D1Database,candidate:string) {
  const [result]=await db.batch([
    db.prepare(`UPDATE libraries SET cover_image=? WHERE initializing=0 AND EXISTS(
      SELECT 1 FROM library_cover_writes w WHERE w.candidate=? AND w.state='staging' AND w.due>?
      AND w.library_id=libraries.id AND w.owner_id=libraries.owner_id AND w.old_cover IS libraries.cover_image
      AND NOT EXISTS(SELECT 1 FROM library_retired_covers t WHERE t.library_id=libraries.id AND t.filename=w.candidate))`)
      .bind(candidate,candidate,Date.now()),
    db.prepare(`UPDATE library_cover_writes SET state='committed',due=0 WHERE candidate=? AND state='staging'
      AND EXISTS(SELECT 1 FROM libraries WHERE id=library_cover_writes.library_id AND cover_image=candidate)`).bind(candidate),
  ]);
  if(!result.meta.changes)throw conflict();
}

// An ambiguous commit can only be abandoned if the D1 transaction did not commit.
export async function abandonCoverWrite(db:D1Database,candidate:string) {
  await db.prepare("UPDATE library_cover_writes SET state='abandoned',due=0 WHERE candidate=? AND state='staging'").bind(candidate).run();
}

export async function reapCoverWrite(env:Env,candidate:string,now=Date.now()):Promise<boolean> {
  const db=env.DB,token=crypto.randomUUID();
  const claimed=await db.prepare(`UPDATE library_cover_writes SET lease=?,lease_until=?,
    state=CASE WHEN state='staging' THEN 'abandoned' ELSE state END
    WHERE candidate=? AND due<=? AND lease_until<=?`).bind(token,now+5*60*1000,candidate,now,now).run();
  if(!claimed.meta.changes)return false;
  try {
    const row=await db.prepare(`SELECT w.library_id,w.owner_id,w.state,w.old_cover,l.cover_image
      FROM library_cover_writes w LEFT JOIN libraries l ON l.id=w.library_id
      WHERE w.candidate=? AND w.lease=?`).bind(candidate,token)
      .first<{library_id:number;owner_id:number;state:string;old_cover:string|null;cover_image:string|null}>();
    if(!row)return false;
    const target=row.state==='committed'?row.old_cover:candidate;
    if(target && target!==row.cover_image && LIBRARY_COVER_RE.test(target) && await retireCover(db,row.library_id,target)) {
      await env.SOUNDS.delete(`community/${row.library_id}/${target}`);
      await invalidateUserStorage(env,row.owner_id);
    }
    await db.prepare('DELETE FROM library_cover_writes WHERE candidate=? AND lease=?').bind(candidate,token).run();
    return true;
  } catch(error) {
    await db.prepare('UPDATE library_cover_writes SET lease=NULL,lease_until=0,due=? WHERE candidate=? AND lease=?')
      .bind(now,candidate,token).run().catch(()=>{});
    throw error;
  }
}
export async function reapCoverWrites(env:Env) {
  await ensure(env.DB);
  const now=Date.now(),rows=await env.DB.prepare('SELECT candidate FROM library_cover_writes WHERE due<=? AND lease_until<=? ORDER BY due LIMIT 100')
    .bind(now,now).all<{candidate:string}>();
  let deleted=0,errors=0;
  for(const {candidate} of rows.results)try{if(await reapCoverWrite(env,candidate,now))deleted++;}
  catch(error){errors++;console.error('[cover] publication cleanup deferred',error);}
  return {scanned:rows.results.length,deleted,errors};
}
