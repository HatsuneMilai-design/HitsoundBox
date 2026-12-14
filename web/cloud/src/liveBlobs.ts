import { LIVE_WRITER_SQL, liveSessionStatus, writerBindings, type LiveWriter } from './liveAuthorization';
import type { Env } from './env';
import { LIVE_MAX_ROOM_BLOBS, LIVE_MAX_ROOM_BYTES, LIVE_ROOM_TTL_MS } from '../../src/editor/live/protocol';

export const LIVE_BLOB_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS live_blob_writes (
    room_code TEXT NOT NULL, sha256 TEXT NOT NULL, object_key TEXT PRIMARY KEY,
    size INTEGER NOT NULL, content_type TEXT NOT NULL, created_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','ready','cleanup')), UNIQUE(room_code,sha256))`,
  `CREATE INDEX IF NOT EXISTS idx_live_writes_cleanup ON live_blob_writes(state,created_at)`,
  `CREATE TABLE IF NOT EXISTS live_blob_sweep (id INTEGER PRIMARY KEY CHECK(id=1), cursor TEXT)`,
  `CREATE VIEW IF NOT EXISTS live_blob_inventory AS
     SELECT room_code,sha256,size,content_type,created_at,'live/'||room_code||'/'||sha256 AS object_key,'legacy' AS state FROM live_room_blobs
     UNION ALL SELECT room_code,sha256,size,content_type,created_at,object_key,state FROM live_blob_writes`,
] as const;

export class LiveBlobError extends Error {
  constructor(public status:number, message:string) { super(message); }
}
const UPLOAD_LEASE_MS = 15 * 60_000;
const RENEW_INTERVAL_MS = 5 * 60_000;
type Item = {sha256:string;size:number;contentType:string};
interface InventoryRow {sha256:string;size:number;state:string;object_key:string}

export async function liveBlobInventory(env:Env, code:string, requested:string[]) {
  const rows=(await env.DB.prepare('SELECT sha256,size,state,object_key FROM live_blob_inventory WHERE room_code=?')
    .bind(code).all<InventoryRow>()).results;
  const desired=new Set(requested), existing=new Map<string,number>();
  let currentBytes=0,currentCount=0;
  for(const r of rows) {
    if(r.state==='legacy' && desired.has(r.sha256)) {
      // Pre-upgrade rows were sometimes inserted before the old R2 write completed.
      const head=await env.SOUNDS.head(r.object_key);
      if(!head || head.size!==r.size) {
        if(!head) { await env.DB.prepare('DELETE FROM live_room_blobs WHERE room_code=? AND sha256=? AND size=?').bind(code,r.sha256,r.size).run(); continue; }
        throw new LiveBlobError(409,'已有直播文件大小不符');
      }
    }
    currentBytes+=r.size; currentCount++;
    if((r.state==='ready'||r.state==='legacy') && desired.has(r.sha256)) existing.set(r.sha256,r.size);
  }
  return {existing,currentCount,currentBytes};
}

export async function storeLiveBlob(env:Env, code:string, item:Item, writer:LiveWriter, write:(key:string)=>Promise<void>) {
  const key=`live/${code}/uploads/${crypto.randomUUID()}`, now=Date.now();
  const result=await env.DB.prepare(`INSERT OR IGNORE INTO live_blob_writes(room_code,sha256,object_key,size,content_type,created_at,state)
    SELECT ?,?,?,?,?,?,'pending' WHERE EXISTS(SELECT 1 FROM live_rooms WHERE code=? AND status='active' AND expires_at>?)
    AND ${LIVE_WRITER_SQL}
    AND NOT EXISTS(SELECT 1 FROM live_blob_inventory WHERE room_code=? AND sha256=?)
    AND (SELECT COUNT(*) FROM live_blob_inventory WHERE room_code=?) < ?
    AND (SELECT COALESCE(SUM(size),0) FROM live_blob_inventory WHERE room_code=?) + ? <= ?`)
    .bind(code,item.sha256,key,item.size,item.contentType,now,code,now,...writerBindings(writer),code,item.sha256,code,LIVE_MAX_ROOM_BLOBS,code,item.size,LIVE_MAX_ROOM_BYTES).run();
  const denyRevokedWriter = async () => {
    if (!writer) return;
    const status = await liveSessionStatus(env.DB, writer);
    if (!status || status === 'banned' || status === 'suspended') {
      throw new LiveBlobError(403,'直播上传权限已撤销');
    }
  };
  if(!result.meta.changes) {
    await denyRevokedWriter();
    const row=await env.DB.prepare('SELECT state,size,object_key FROM live_blob_inventory WHERE room_code=? AND sha256=?').bind(code,item.sha256).first<InventoryRow>();
    if(row?.state==='ready' || (row?.state==='legacy' && (await env.SOUNDS.head(row.object_key))?.size===row.size)) return 'existing';
    if(row) throw new LiveBlobError(409,'文件正在写入或清理，请重试');
    throw new LiveBlobError(413,'直播间已过期或临时资源配额不足');
  }
  try {
    await write(key);
    const at=Date.now();
    const [committed,renewed]=await env.DB.batch([
      env.DB.prepare(`UPDATE live_blob_writes SET state='ready' WHERE object_key=? AND state='pending'
        AND EXISTS(SELECT 1 FROM live_rooms WHERE code=? AND status='active' AND expires_at>?) AND ${LIVE_WRITER_SQL}`).bind(key,code,at,...writerBindings(writer)),
      env.DB.prepare(`UPDATE live_rooms SET expires_at=MAX(expires_at,?) WHERE code=? AND status='active'
        AND expires_at>? AND expires_at<? AND EXISTS(SELECT 1 FROM live_blob_writes WHERE object_key=? AND state='ready')`)
        .bind(at+LIVE_ROOM_TTL_MS,code,at,at+LIVE_ROOM_TTL_MS-RENEW_INTERVAL_MS,key),
    ]);
    if (!committed.meta.changes) { await denyRevokedWriter(); throw new LiveBlobError(409,'文件预留或直播间已过期'); }
    if (renewed.meta.changes && env.LIVE_ROOMS) {
      try {
        const stub=env.LIVE_ROOMS.get(env.LIVE_ROOMS.idFromName(code));
        await stub.fetch('https://live.internal/internal/sync-lease',{method:'POST'});
      } catch { /* A delayed alarm also checks the durable D1 lease. */ }
    }
    return 'uploaded';
  } catch(e) {
    // A failed acknowledgement can follow a successful commit. Never delete a ready object.
    const row=await env.DB.prepare('SELECT state FROM live_blob_writes WHERE object_key=?').bind(key).first<{state:string}>();
    if(row?.state==='ready') return 'uploaded';
    if(row) {
      await env.DB.prepare("UPDATE live_blob_writes SET state='cleanup' WHERE object_key=? AND state='pending'").bind(key).run();
    }
    // Each attempt owns its physical key, including when its lease expired during a write.
    await env.SOUNDS.delete(key);
    await env.DB.prepare("DELETE FROM live_blob_writes WHERE object_key=? AND state='cleanup'").bind(key).run();
    throw e;
  }
}

export async function reapLiveBlobWrites(env:Env, now:number) {
  await env.DB.prepare("UPDATE live_blob_writes SET state='cleanup' WHERE state='pending' AND created_at<?").bind(now-UPLOAD_LEASE_MS).run();
  const stale=await env.DB.prepare("SELECT object_key FROM live_blob_writes WHERE state='cleanup' ORDER BY created_at LIMIT 50").all<{object_key:string}>();
  for(const {object_key} of stale.results) {
    try {
      await env.SOUNDS.delete(object_key);
      await env.DB.prepare("DELETE FROM live_blob_writes WHERE object_key=? AND state='cleanup'").bind(object_key).run();
    } catch(e) { console.warn('[live] blob cleanup deferred', object_key, e); }
  }
  // A PUT that outlives both its lease and its Worker may finish after its row was reaped.
  // Walk a bounded page even when no rooms are expired. UUID keys are never reused.
  const checkpoint = await env.DB.prepare('SELECT cursor FROM live_blob_sweep WHERE id=1').first<{cursor:string|null}>();
  const page=await env.SOUNDS.list({prefix:'live/',limit:64,cursor:checkpoint?.cursor??undefined});
  const keys=page.objects.map(o=>o.key).filter(k=>/^live\/[a-z0-9]+\/uploads\/[a-f0-9-]{36}$/.test(k));
  if(keys.length) {
    const owned=(await env.DB.prepare('SELECT object_key FROM live_blob_writes WHERE object_key IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(keys)).all<{object_key:string}>()).results;
    const keep=new Set(owned.map(r=>r.object_key));
    for(const key of keys) if(!keep.has(key)) await env.SOUNDS.delete(key);
  }
  await env.DB.prepare('INSERT INTO live_blob_sweep(id,cursor) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET cursor=excluded.cursor')
    .bind(page.truncated?page.cursor:null).run();
}
