/** 编辑器实际字节原子预留；账号GC／引用创建互斥，物理对象使用不可复用的token。 */
import type { Env } from './env';
import { ensureSchemaOnce } from './schemaOnce';
import { ensureEditorSchema } from './editorSaves';

export const EDITOR_RESERVATION_TTL_MS = 60 * 60 * 1000;
export const EDITOR_ORPHAN_TTL_MS = 24 * 60 * 60 * 1000;
const LOCK_MS = 2 * 60 * 1000;
const LOCK_BACKOFF_MS = [25, 50, 80, 120, 180, 250, 350, 500, 650] as const;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
export const EDITOR_RESERVATION_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS editor_blob_reservations (
    user_id INTEGER NOT NULL, sha256 TEXT NOT NULL, token TEXT NOT NULL UNIQUE,
    size INTEGER NOT NULL CHECK(size>=0), object_key TEXT NOT NULL,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'writing',
    lock_token TEXT NOT NULL DEFAULT '', lease_until INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(user_id,sha256)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_editor_reservation_expiry ON editor_blob_reservations(state,expires_at)',
  'CREATE INDEX IF NOT EXISTS idx_editor_reservation_lease ON editor_blob_reservations(state,lease_until)',
  `CREATE TABLE IF NOT EXISTS editor_blob_objects (
    user_id INTEGER NOT NULL, sha256 TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE,
    PRIMARY KEY(user_id,sha256)
  )`,
  `CREATE TABLE IF NOT EXISTS editor_blob_cleanup (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, size INTEGER NOT NULL CHECK(size>=0),
    object_key TEXT NOT NULL UNIQUE, lease_until INTEGER NOT NULL DEFAULT 0
  )`,
  'CREATE INDEX IF NOT EXISTS idx_editor_cleanup_user ON editor_blob_cleanup(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_editor_cleanup_lease ON editor_blob_cleanup(lease_until)',
  `CREATE TABLE IF NOT EXISTS editor_account_locks (
    user_id INTEGER PRIMARY KEY, token TEXT NOT NULL, lease_until INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS editor_blob_deletions (
    user_id INTEGER NOT NULL, sha256 TEXT NOT NULL, object_key TEXT NOT NULL,
    token TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(user_id,sha256)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_editor_deletion_time ON editor_blob_deletions(created_at)',
] as const;

export async function ensureEditorReservations(env: Env): Promise<void> {
  await ensureEditorSchema(env.DB);
  await ensureSchemaOnce(env.DB,'editor_reservations',1,EDITOR_RESERVATION_SCHEMA);
}
export interface EditorBlobReservation { userId: number; sha: string; token: string; objectKey: string; size: number }
interface Row { user_id: number; sha256: string; token: string; object_key: string; size: number; lock_token: string }
const fromRow=(r:Row):EditorBlobReservation=>({userId:r.user_id,sha:r.sha256,token:r.token,objectKey:r.object_key,size:r.size});

export async function reservedEditorBytes(env:Env,userId:number):Promise<number>{
  await ensureEditorReservations(env);
  const row=await env.DB.prepare(`SELECT
    (SELECT COALESCE(SUM(size),0) FROM editor_blob_reservations WHERE user_id=?)
    + (SELECT COALESCE(SUM(size),0) FROM editor_blob_cleanup c WHERE user_id=?
      AND NOT EXISTS(SELECT 1 FROM editor_blob_reservations r WHERE r.token=c.token)) AS bytes`).bind(userId,userId).first<{bytes:number}>();
  return Number(row?.bytes??0);
}

/** 各账号独立。锁仅覆盖引用创建／GC／元数据提交，文件本体仍可并行上传。 */
export async function withEditorAccountLock<T>(env:Env,userId:number,run:(checkLease:()=>Promise<void>,token:string)=>Promise<T>):Promise<T>{
  await ensureEditorReservations(env);
  const token=crypto.randomUUID(); let claimed=false;
  for(let attempt=0;attempt<=LOCK_BACKOFF_MS.length;attempt++){
    const now=Date.now();
    const row=await env.DB.prepare(`INSERT INTO editor_account_locks(user_id,token,lease_until) VALUES(?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET token=excluded.token,lease_until=excluded.lease_until
      WHERE editor_account_locks.lease_until<=? RETURNING user_id`).bind(userId,token,now+LOCK_MS,now).first();
    if(row){claimed=true;break;}
    if(attempt<LOCK_BACKOFF_MS.length){
      const delay=LOCK_BACKOFF_MS[attempt]+Math.floor(Math.random()*20);
      await new Promise(resolve=>setTimeout(resolve,delay));
    }
  }
  if(!claimed)throw fail(409,'云端文件正在更新，请稍后重试');
  const checkLease=async()=>{
    if(!(await env.DB.prepare('SELECT 1 FROM editor_account_locks WHERE user_id=? AND token=? AND lease_until>?').bind(userId,token,Date.now()).first()))throw fail(409,'云端文件操作已过期，请重试');
  };
  try{return await run(checkLease,token);}
  finally{await env.DB.prepare('DELETE FROM editor_account_locks WHERE user_id=? AND token=?').bind(userId,token).run();}
}

export async function reserveEditorBlob(env:Env,userId:number,sha:string,size:number,capBytes:number|null):Promise<EditorBlobReservation|{existed:true}>{
  if(!Number.isSafeInteger(size)||size<0)throw fail(400,'文件大小不合法');
  await ensureEditorReservations(env);
  if(await env.DB.prepare('SELECT 1 FROM editor_blob_deletions WHERE user_id=? AND sha256=?').bind(userId,sha).first())throw fail(409,'这个文件正在回收，请稍后重试');
  if(await env.DB.prepare('SELECT 1 FROM editor_blobs WHERE user_id=? AND sha256=?').bind(userId,sha).first())return{existed:true};
  const token=crypto.randomUUID();const now=Date.now();const objectKey=`editor/${userId}/objects/${sha}/${token}`;
  const row=await env.DB.prepare(`INSERT OR IGNORE INTO editor_blob_reservations
    (user_id,sha256,token,size,object_key,created_at,expires_at)
    SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM editor_blobs WHERE user_id=? AND sha256=?)
    AND (? IS NULL OR ? + COALESCE((SELECT bytes FROM editor_usage WHERE user_id=?),0)
      + (SELECT COALESCE(SUM(size),0) FROM editor_blob_reservations WHERE user_id=?)
      + (SELECT COALESCE(SUM(size),0) FROM editor_blob_cleanup c WHERE user_id=?
        AND NOT EXISTS(SELECT 1 FROM editor_blob_reservations r WHERE r.token=c.token)) <= ?) RETURNING *`)
    .bind(userId,sha,token,size,objectKey,now,now+EDITOR_RESERVATION_TTL_MS,userId,sha,capBytes,size,userId,userId,userId,capBytes).first<Row>();
  if(row)return fromRow(row);
  if(await env.DB.prepare('SELECT 1 FROM editor_blobs WHERE user_id=? AND sha256=?').bind(userId,sha).first())return{existed:true};
  if(await env.DB.prepare('SELECT 1 FROM editor_blob_reservations WHERE user_id=? AND sha256=?').bind(userId,sha).first())throw fail(409,'这个文件正在上传或等待清理，请稍后重试');
  throw fail(413,'云端空间已满（含进行中的上传），请删除不需要的历史版本');
}

async function assertReservation(env:Env,s:EditorBlobReservation):Promise<void>{
  const row=await env.DB.prepare("SELECT 1 FROM editor_blob_reservations WHERE user_id=? AND sha256=? AND token=? AND state='writing' AND expires_at>?")
    .bind(s.userId,s.sha,s.token,Date.now()).first();
  if(!row)throw fail(409,'上传任务已过期或被清理，请重新上传');
}

/** 删除只针对这个token自己的对象；旧请求不能覆盖／删除后续同SHA上传。 */
async function discardOwnObject(env:Env,s:EditorBlobReservation):Promise<void>{
  await withEditorAccountLock(env,s.userId,async()=>{
    if(await env.DB.prepare('SELECT 1 FROM editor_blob_objects WHERE object_key=?').bind(s.objectKey).first())return;
    try{
      await env.SOUNDS.delete(s.objectKey);
      await env.DB.batch([
        env.DB.prepare('DELETE FROM editor_blob_reservations WHERE user_id=? AND sha256=? AND token=?').bind(s.userId,s.sha,s.token),
        env.DB.prepare('DELETE FROM editor_blob_cleanup WHERE token=?').bind(s.token),
      ]);
    }catch{
      // 包括租约清理后旧writer迟到：保留独立token账本，不与新SHA预留互相覆盖。
      await env.DB.prepare('INSERT OR IGNORE INTO editor_blob_cleanup(token,user_id,size,object_key) VALUES(?,?,?,?)').bind(s.token,s.userId,s.size,s.objectKey).run();
      await env.DB.prepare("UPDATE editor_blob_reservations SET state='cleanup',lease_until=0 WHERE user_id=? AND sha256=? AND token=?")
        .bind(s.userId,s.sha,s.token).run();
      throw fail(503,'文件清理暂时失败，容量预留已保留');
    }
  });
}

export async function putReservedEditorBlob(env:Env,s:EditorBlobReservation,bytes:ArrayBuffer|Uint8Array):Promise<void>{
  try{
    if(bytes.byteLength!==s.size)throw fail(400,'文件大小与预留不符');
    await assertReservation(env,s);
    await env.SOUNDS.put(s.objectKey,bytes,{httpMetadata:{contentType:'application/octet-stream'}});
    await assertReservation(env,s);
    await withEditorAccountLock(env,s.userId,async(_,accountToken)=>{
      // 两次写入用同一时刻校验预留和租约，在同一事务内确认对象归属。
      const now=Date.now();
      const results=await env.DB.batch<{object_key:string}>([
        env.DB.prepare(`INSERT OR IGNORE INTO editor_blobs(user_id,sha256,size,created_at)
          SELECT user_id,sha256,size,created_at FROM editor_blob_reservations r WHERE user_id=? AND sha256=? AND token=? AND state='writing' AND expires_at>?
          AND NOT EXISTS(SELECT 1 FROM editor_blob_deletions d WHERE d.user_id=r.user_id AND d.sha256=r.sha256)
          AND EXISTS(SELECT 1 FROM editor_account_locks WHERE user_id=? AND token=? AND lease_until>?)`)
          .bind(s.userId,s.sha,s.token,now,s.userId,accountToken,now),
        env.DB.prepare(`INSERT OR IGNORE INTO editor_blob_objects(user_id,sha256,object_key)
          SELECT user_id,sha256,object_key FROM editor_blob_reservations r WHERE user_id=? AND sha256=? AND token=? AND state='writing' AND expires_at>?
          AND EXISTS(SELECT 1 FROM editor_blobs b WHERE b.user_id=r.user_id AND b.sha256=r.sha256)
          AND NOT EXISTS(SELECT 1 FROM editor_blob_deletions d WHERE d.user_id=r.user_id AND d.sha256=r.sha256)
          AND EXISTS(SELECT 1 FROM editor_account_locks WHERE user_id=? AND token=? AND lease_until>?)`)
          .bind(s.userId,s.sha,s.token,now,s.userId,accountToken,now),
        env.DB.prepare(`DELETE FROM editor_blob_reservations WHERE user_id=? AND sha256=? AND token=?
          AND EXISTS(SELECT 1 FROM editor_blob_objects WHERE user_id=? AND sha256=? AND object_key=?)
          RETURNING object_key`)
          .bind(s.userId,s.sha,s.token,s.userId,s.sha,s.objectKey),
        env.DB.prepare('SELECT object_key FROM editor_blob_objects WHERE user_id=? AND sha256=?')
          .bind(s.userId,s.sha),
      ]);
      // 部分 SQLite 适配器省略批内 SELECT 结果。仅缺少结果集时使用已校验归属的预留回执，空行仍判冲突。
      const keys=results[3].results??results[2].results;
      if(keys?.[0]?.object_key!==s.objectKey)throw fail(409,'上传任务已被清理，请重新上传');
    });
  }catch(err){await discardOwnObject(env,s);throw err;}
}

export async function editorBlobObjectKey(db:D1Database,userId:number,sha:string):Promise<string>{
  const row=await db.prepare('SELECT object_key FROM editor_blob_objects WHERE user_id=? AND sha256=?').bind(userId,sha).first<{object_key:string}>();
  return row?.object_key??`editor/${userId}/${sha}`;
}

/** 整组原子登记删除待办；用于GC，也可与transfer终态／撤pin放入同一D1事务。 */
export function editorBlobDeletionStatement(env:Env,userId:number,shas:string[],accountToken:string,now=Date.now()):D1PreparedStatement{
  return env.DB.prepare(`INSERT INTO editor_blob_deletions(user_id,sha256,object_key,token,created_at)
    SELECT ?,j.value,COALESCE(d.object_key,o.object_key,'editor/' || CAST(? AS INTEGER) || '/' || j.value),?,?
    FROM json_each(?) j
    LEFT JOIN editor_blobs b ON b.user_id=? AND b.sha256=j.value
    LEFT JOIN editor_blob_deletions d ON d.user_id=? AND d.sha256=j.value
    LEFT JOIN editor_blob_objects o ON o.user_id=? AND o.sha256=j.value
    WHERE (b.sha256 IS NOT NULL OR d.sha256 IS NOT NULL)
      AND j.value NOT IN (SELECT ref.value FROM editor_saves s,json_each(s.blobs) ref WHERE s.user_id=? AND ref.value IS NOT NULL)
      AND NOT EXISTS(SELECT 1 FROM editor_transfer_blobs r WHERE r.user_id=? AND r.sha256=j.value)
      AND NOT EXISTS(SELECT 1 FROM workshop_project_blobs p WHERE p.user_id=? AND p.sha256=j.value)
      AND NOT EXISTS(SELECT 1 FROM editor_skin_blobs s WHERE s.user_id=? AND s.sha256=j.value)
      AND EXISTS(SELECT 1 FROM editor_account_locks WHERE user_id=? AND token=? AND lease_until>?)
    ON CONFLICT(user_id,sha256) DO UPDATE SET token=excluded.token RETURNING sha256,object_key`)
    .bind(userId,userId,accountToken,now,JSON.stringify([...new Set(shas)]),userId,userId,userId,userId,userId,userId,userId,userId,accountToken,now);
}

export type EditorBlobDeletion = {sha256:string;object_key:string};

/** 只处理登记时的不可复用对象键。待办会阻止新引用，释放账号锁后仍按原 token 结算。 */
export async function finishEditorBlobDeletions(env:Env,userId:number,marked:EditorBlobDeletion[],accountToken:string){
  const owned = 'SELECT sha256 FROM editor_blob_deletions WHERE user_id=? AND token=? AND sha256 IN (SELECT value FROM json_each(?))';
  for (let i=0;i<marked.length;i+=500) {
    const page=marked.slice(i,i+500);
    const hashes=JSON.stringify(page.map(row=>row.sha256));
    await env.SOUNDS.delete(page.map(row=>row.object_key));
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM editor_blob_objects WHERE user_id=? AND sha256 IN (${owned})`).bind(userId,userId,accountToken,hashes),
      env.DB.prepare(`DELETE FROM editor_blobs WHERE user_id=? AND sha256 IN (${owned})`).bind(userId,userId,accountToken,hashes),
      env.DB.prepare('DELETE FROM editor_blob_deletions WHERE user_id=? AND token=? AND sha256 IN (SELECT value FROM json_each(?))').bind(userId,accountToken,hashes),
    ]);
  }
}

/** 调用者必须持有账号锁；任何R2删除前先为整组登记待办，失败不释放editor_usage。 */
export async function deleteRegisteredEditorBlobs(env:Env,userId:number,shas:string[],checkLease:()=>Promise<void>,accountToken:string):Promise<void>{
  await checkLease();
  const marked=await editorBlobDeletionStatement(env,userId,shas,accountToken).all<EditorBlobDeletion>();
  await finishEditorBlobDeletions(env,userId,marked.results,accountToken);
}

export async function cleanupExpiredEditorBlobs(env:Env,now=Date.now(),userId?:number):Promise<void>{
  await ensureEditorReservations(env);
  const scope=userId===undefined?'':'user_id=? AND ';
  const args=userId===undefined?[]:[userId];
  const rows=await env.DB.prepare(`SELECT * FROM editor_blob_reservations WHERE ${scope}((state='writing' AND expires_at<=?)
    OR (state='cleanup' AND lease_until<=?)) ORDER BY expires_at LIMIT 20`).bind(...args,now,now).all<Row>();
  let handled=0;
  for(const row of rows.results){
    const claim=await env.DB.prepare(`UPDATE editor_blob_reservations SET state='cleanup',lock_token=?,lease_until=? WHERE user_id=? AND sha256=? AND token=?
      AND ((state='writing' AND expires_at<=?) OR (state='cleanup' AND lease_until<=?)) RETURNING *`)
      .bind(crypto.randomUUID(),now+LOCK_MS,row.user_id,row.sha256,row.token,now,now).first<Row>();
    if(claim){handled++;await discardOwnObject(env,fromRow(claim)).catch(()=>{});}
  }
  if(handled>=20)return;
  const orphans=await env.DB.prepare(`SELECT token,user_id,size,object_key FROM editor_blob_cleanup WHERE ${scope}lease_until<=? LIMIT ?`)
    .bind(...args,now,20-handled).all<Row>();
  for(const row of orphans.results){
    // 按对象唯一token操作，成功前始终计容量。
    await discardOwnObject(env,{...fromRow(row),sha:''}).catch(()=>{});
    handled++;
  }
  if(handled>=20)return;
  // Never re-register a bare SHA from an earlier page. The original deletion may have
  // finished in the meantime and the same SHA may already refer to a new upload.
  const deletions=await env.DB.prepare(`SELECT DISTINCT user_id FROM (SELECT user_id FROM editor_blob_deletions
    ${userId===undefined?'':'WHERE user_id=?'} ORDER BY created_at LIMIT ?)`)
    .bind(...args,20-handled).all<{user_id:number}>();
  for(const {user_id:userId} of deletions.results) {
    if (handled>=20) break;
    try {
      const {marked,token}=await withEditorAccountLock(env,userId,async(_,token)=>{
        const current=await env.DB.prepare('SELECT sha256 FROM editor_blob_deletions WHERE user_id=? ORDER BY created_at LIMIT ?')
          .bind(userId,20-handled).all<{sha256:string}>();
        handled+=current.results.length;
        const marked=await editorBlobDeletionStatement(env,userId,current.results.map(row=>row.sha256),token,Date.now()).all<EditorBlobDeletion>();
        return {marked,token};
      });
      await finishEditorBlobDeletions(env,userId,marked.results,token);
    } catch { /* The next sweep retries the durable deletion. */ }
  }
}

/** 按主键轮询，每轮最多检查 20 个物件，不扫描整个账本，也不依赖用户再次登录。 */
export async function sweepEditorOrphans(env:Env,now=Date.now()):Promise<void>{
  await ensureEditorReservations(env);
  await ensureSchemaOnce(env.DB,'editor_orphan_sweep',1,[
    'CREATE TABLE IF NOT EXISTS editor_orphan_sweep(id INTEGER PRIMARY KEY CHECK(id=1), last_user INTEGER NOT NULL,last_sha TEXT NOT NULL)',
    "INSERT OR IGNORE INTO editor_orphan_sweep VALUES(1,-1,'')",
  ]);
  const cursor=await env.DB.prepare('SELECT last_user,last_sha FROM editor_orphan_sweep WHERE id=1').first<{last_user:number;last_sha:string}>();
  if(!cursor) return;
  const page=await env.DB.prepare(`SELECT user_id,sha256,created_at FROM editor_blobs
    WHERE (user_id,sha256)>(?,?) ORDER BY user_id,sha256 LIMIT 20`).bind(cursor.last_user,cursor.last_sha)
    .all<{user_id:number;sha256:string;created_at:number}>();
  const byUser=new Map<number,string[]>();
  for(const row of page.results) if(row.created_at<now-EDITOR_ORPHAN_TTL_MS) {
    const group=byUser.get(row.user_id)??[]; group.push(row.sha256);byUser.set(row.user_id,group);
  }
  for(const [user,shas] of byUser) {
    try {
      await withEditorAccountLock(env,user,async(check,token)=>{
        // 扫描到获取租约之间可能完成删除并重新上传同一 SHA。再次按当前对象年龄筛选。
        const old=await env.DB.prepare(`SELECT sha256 FROM editor_blobs WHERE user_id=? AND sha256 IN (SELECT value FROM json_each(?)) AND created_at<?`)
          .bind(user,JSON.stringify(shas),now-EDITOR_ORPHAN_TTL_MS).all<{sha256:string}>();
        if(old.results.length) await deleteRegisteredEditorBlobs(env,user,old.results.map(r=>r.sha256),check,token);
      });
    } catch(error) {console.error('[editor] orphan cleanup deferred',error);}
  }
  const end=page.results.length===20?page.results[page.results.length-1]:null;
  await env.DB.prepare('UPDATE editor_orphan_sweep SET last_user=?,last_sha=? WHERE id=1 AND last_user=? AND last_sha=?')
    .bind(end?.user_id??-1,end?.sha256??'',cursor.last_user,cursor.last_sha).run();
}
