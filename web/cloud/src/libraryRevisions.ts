/** 候审内容只写不可变前缀；公开指针、文件索引与版本记录在一笔 D1 事务中切换。 */
import { ensureSchemaOnce, readSchemaVersion } from './schemaOnce';
import { listAllKeys, deleteKeys } from './r2';
import { computeListingDiff } from './listingDiff';
import { isLibraryInternalPath } from './libraryStorage';
import { libraryFileKey, registeredLibraryLiveEntries, type LibraryStorage } from './libraryStorage';
import { ensureSoundContentSchema } from './soundContents';
import { buildTree, EXEC_RE, MAX_ENTRIES, MAX_FILE_SIZE, MAX_TOTAL_UNCOMPRESSED, unsafeNameReason } from './zipGuard';
import type { Env } from './env';

export interface RevisionFile { filename: string; path: string; category: string; format: string; size: number; duration: number | null }
export interface LibraryRevision {
  id: string; library_id: number; version: string; notes: string; prefix: string;
  state: 'staging' | 'pending' | 'approved' | 'rejected' | 'failed' | 'maintenance' | 'managed'; created_by: number;
  created_at: string; rejected_at: string | null; base_prefix: string | null; base_version: string;
  file_count: number; total_size: number; diff: string; decision_nonce: string | null; version_row_id: number | null;
}
export const REVISION_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS library_revisions (
    id TEXT PRIMARY KEY, library_id INTEGER NOT NULL, version TEXT NOT NULL, notes TEXT NOT NULL,
    prefix TEXT NOT NULL, state TEXT NOT NULL, created_by INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    rejected_at TEXT,
    base_prefix TEXT, base_version TEXT NOT NULL, file_count INTEGER NOT NULL DEFAULT 0, total_size INTEGER NOT NULL DEFAULT 0,
    diff TEXT NOT NULL DEFAULT '{}', decision_nonce TEXT, version_row_id INTEGER)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_library_revision_active ON library_revisions(library_id) WHERE state IN ('staging','pending')`,
  `CREATE INDEX IF NOT EXISTS idx_library_revision_history ON library_revisions(library_id, state, version, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_library_revision_cleanup ON library_revisions(state,created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_library_initializing_cleanup ON libraries(initializing,created_at)`,
  `CREATE TABLE IF NOT EXISTS library_revision_files (
    revision_id TEXT NOT NULL, filename TEXT NOT NULL, path TEXT NOT NULL, category TEXT NOT NULL,
    format TEXT NOT NULL, size INTEGER NOT NULL, duration REAL, PRIMARY KEY(revision_id, path))`,
] as const;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const ready = new WeakSet<D1Database>();

/** 旧库补列；没有该表时交给 REVISION_SCHEMA 建表，绝不无条件 ALTER。 */
async function ensureRejectedAtColumn(db: D1Database): Promise<void> {
  const columns = await db.prepare('PRAGMA table_info(library_revisions)').all<{name:string}>();
  if (!columns.results.length || columns.results.some(c => c.name === 'rejected_at')) return;
  try { await db.prepare('ALTER TABLE library_revisions ADD COLUMN rejected_at TEXT').run(); }
  catch (err) {
    const current = await db.prepare('PRAGMA table_info(library_revisions)').all<{name:string}>();
    if (!current.results.some(c => c.name === 'rejected_at')) throw err;
  }
}
export async function ensureRevisionSchema(db: D1Database): Promise<void> {
  if (ready.has(db)) return;
  const v = await readSchemaVersion(db, 'library-revisions');
  if ((v ?? 0) >= 1) {
    await ensureRejectedAtColumn(db);
    ready.add(db);
    return;
  }
  const cols = await db.prepare('PRAGMA table_info(libraries)').all<{name:string}>();
  if (!cols.results.some(c => c.name === 'active_prefix')) {
    try { await db.prepare('ALTER TABLE libraries ADD COLUMN active_prefix TEXT').run(); }
    catch (err) {
      const current = await db.prepare('PRAGMA table_info(libraries)').all<{name:string}>();
      if (!current.results.some(c => c.name === 'active_prefix')) throw err;
    }
  }
  if(!cols.results.some(c=>c.name==='initializing')) {
    try { await db.prepare('ALTER TABLE libraries ADD COLUMN initializing INTEGER NOT NULL DEFAULT 0').run(); }
    catch(err) { const current=await db.prepare('PRAGMA table_info(libraries)').all<{name:string}>(); if(!current.results.some(c=>c.name==='initializing')) throw err; }
  }
  const versionColumns = await db.prepare('PRAGMA table_info(library_versions)').all<{name:string}>();
  for (const [name,type] of [['review_status', "TEXT NOT NULL DEFAULT 'approved'"],['revision_id','TEXT']]) {
    if (!versionColumns.results.some(c=>c.name===name)) {
      try { await db.prepare(`ALTER TABLE library_versions ADD COLUMN ${name} ${type}`).run(); }
      catch(err) { const current=await db.prepare('PRAGMA table_info(library_versions)').all<{name:string}>(); if(!current.results.some(c=>c.name===name)) throw err; }
    }
  }
  await ensureSchemaOnce(db, 'library-revisions', 1, REVISION_SCHEMA);
  await ensureRejectedAtColumn(db);
  ready.add(db);
}
export async function getLibraryRevision(db: D1Database, libraryId: number, id: string): Promise<LibraryRevision | null> {
  await ensureRevisionSchema(db);
  return db.prepare('SELECT * FROM library_revisions WHERE library_id=? AND id=?').bind(libraryId,id).first<LibraryRevision>();
}
export async function revisionFiles(db: D1Database, id: string): Promise<RevisionFile[]> {
  return (await db.prepare('SELECT filename,path,category,format,size,duration FROM library_revision_files WHERE revision_id=? ORDER BY path').bind(id).all<RevisionFile>()).results;
}
export async function needsContentReview(env: Env, lib: {is_system?:number;source_type?:string}, user: unknown): Promise<boolean> {
  const { isAdmin } = await import('./guards');
  const { reviewMode } = await import('./settings');
  return !lib.is_system && !isAdmin(env,user) && ((await reviewMode(env.DB)) === 'all' || lib.source_type === 'reupload');
}

// New uploads register SHA-256 with their logical keys. Look up both sides in batches.
// For pre-index objects use their logical R2 etags; only ambiguous multipart comparisons
// require reading bytes. Listing skips historical prefixes by seeking to the next known key.
async function revisionDiff(env: Env, lib: LibraryStorage, prefix: string, old: {path:string;size:number}[], files: RevisionFile[]) {
  const oldPaths = new Map(old.map(f => [f.path, f.size]));
  const pairs = files.filter(f => oldPaths.get(f.path) === f.size).map(f =>
    ({path:f.path, left:libraryFileKey(lib, f.path), right:prefix + f.path}));
  const digests = new Map<string,string>();
  const keys = pairs.flatMap(p => [p.left, p.right]);
  if (keys.length) await ensureSoundContentSchema(env.DB);
  for (let i=0; i<keys.length; i+=200) {
    const rows = await env.DB.prepare('SELECT object_key, sha256 FROM sound_content_locations WHERE object_key IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(keys.slice(i, i+200))).all<{object_key:string;sha256:string}>();
    for (const row of rows.results) digests.set(row.object_key,row.sha256);
  }
  const legacyPairs = pairs.filter(p => !digests.has(p.left) || !digests.has(p.right));
  const etags = new Map<string,string>();
  const pending = new Set(legacyPairs.flatMap(p => [p.left, p.right]).sort());
  for (const key of pending) {
    pending.delete(key);
    const head = await env.SOUNDS.head(key);
    if (head?.etag) etags.set(key,head.etag);
    if (pending.size < 2) continue;
    const root = key.startsWith('community/') ? key.split('/').slice(0,2).join('/')+'/' : key.split('/')[0]+'/';
    const page = await env.SOUNDS.list({prefix:root, startAfter:key, limit:1000});
    for (const obj of page.objects) if (pending.delete(obj.key) && obj.etag) etags.set(obj.key,obj.etag);
  }
  const oldPrint = new Map<string,string>(), nextPrint = new Map<string,string>();
  for (const p of pairs) {
    const a = digests.get(p.left), b = digests.get(p.right);
    if (a && b) { oldPrint.set(p.path,a); nextPrint.set(p.path,b); continue; }
    const left = etags.get(p.left), right = etags.get(p.right);
    if (left && right && (left === right || (/^[a-f0-9]{32}$/i.test(left) && /^[a-f0-9]{32}$/i.test(right)))) {
      oldPrint.set(p.path,left); nextPrint.set(p.path,right); continue;
    }
    const contentHash = async (key: string) => {
      const object = await env.SOUNDS.get(key);
      if (!object) return 'missing:'+key;
      const stream = new crypto.DigestStream('SHA-256');
      await object.body.pipeTo(stream);
      return Array.from(new Uint8Array(await stream.digest), v => v.toString(16).padStart(2,'0')).join('');
    };
    oldPrint.set(p.path,a ?? await contentHash(p.left));
    nextPrint.set(p.path,b ?? await contentHash(p.right));
  }
  return computeListingDiff(old.map(f=>({...f,fingerprint:oldPrint.get(f.path)})),
    files.map(f=>({...f,fingerprint:nextPrint.get(f.path)})));
}

export function markLibraryDeleting(db:D1Database,id:number,ownerId:number) {
  return db.prepare(`UPDATE libraries SET initializing=2, visibility='private' WHERE id=? AND owner_id=?
    AND initializing IN (0,2) AND NOT EXISTS(SELECT 1 FROM library_revisions WHERE library_id=? AND state IN ('staging','pending','maintenance'))`)
    .bind(id,ownerId,id).run();
}

export async function stageLibraryRevision(
  env: Env, lib: {id:number;version:string;active_prefix?:string|null}, user: {id:number}, version: string, notes: string,
  needsReview: boolean, write: (prefix: string) => Promise<RevisionFile[]>,
) {
  await ensureRevisionSchema(env.DB);
  const id = crypto.randomUUID(), prefix = `community/${lib.id}/revisions/${id}/`;
  try {
    const claimed=await env.DB.prepare(`INSERT INTO library_revisions(id,library_id,version,notes,prefix,state,created_by,base_prefix,base_version)
      SELECT ?,id,?,?,?,'staging',?,active_prefix,version FROM libraries
      WHERE id=? AND version IS ? AND active_prefix IS ? AND initializing=0
        AND NOT EXISTS(SELECT 1 FROM library_revisions r WHERE r.library_id=libraries.id AND r.state='maintenance')`)
      .bind(id,version,notes,prefix,user.id,lib.id,lib.version,lib.active_prefix ?? null).run();
    if (claimed.meta.changes!==1) throw fail(409,'音效库正在变更或已不存在，请刷新后重试');
  } catch (err) {
    const busy = await env.DB.prepare("SELECT id FROM library_revisions WHERE library_id=? AND state IN ('staging','pending')").bind(lib.id).first();
    if (busy) throw fail(409,'此库已有待处理的版本，请先完成审核或取消提交');
    throw err;
  }
  try {
    const files = await write(prefix);
    if (!files.length) throw fail(422,'版本没有可用音频');
    for (const f of files) {
      if (isLibraryInternalPath(f.path) || f.path.includes('\\') || f.path.split('/').some(p=>!p || p==='.' || p==='..')) throw fail(422,'版本文件路径非法');
      if (!Number.isSafeInteger(f.size) || f.size <= 0) throw fail(422,'版本文件大小非法');
    }
    for (let i=0;i<files.length;i+=75) {
      await env.DB.batch(files.slice(i,i+75).map(f => env.DB.prepare(`INSERT INTO library_revision_files(revision_id,filename,path,category,format,size,duration) VALUES(?,?,?,?,?,?,?)`)
        .bind(id,f.filename,f.path,f.category,f.format,f.size,f.duration)));
    }
    const old = (await env.DB.prepare('SELECT path,size FROM library_files WHERE library_id=? ORDER BY path').bind(lib.id).all<{path:string;size:number}>()).results;
    const diff = await revisionDiff(env,lib,prefix,old,files);
    await env.DB.prepare(`UPDATE library_revisions SET file_count=?,total_size=?,diff=? WHERE id=? AND state='staging'`)
      .bind(files.length,files.reduce((n,f)=>n+f.size,0),JSON.stringify(diff),id).run();
    if (needsReview) {
      const ready = await env.DB.prepare("UPDATE library_revisions SET state='pending' WHERE id=? AND state='staging'").bind(id).run();
      if(Number(ready.meta.changes)!==1) throw fail(409,'版本上传已过期，请重新提交');
    }
    else await decideLibraryRevision(env.DB,lib.id,id,'approve',true);
    return { pending:needsReview, revision:(await getLibraryRevision(env.DB,lib.id,id))!, diff };
  } catch (err) {
    // R2 删除失败保留 staging 行；实体仍在本库前缀中计入所有者用量。
    try {
      const current = await getLibraryRevision(env.DB,lib.id,id);
      if (current?.state !== 'staging') throw err;
      await deleteKeys(env.SOUNDS,await listAllKeys(env.SOUNDS,prefix));
      await env.DB.batch([
        env.DB.prepare('DELETE FROM library_revision_files WHERE revision_id=?').bind(id),
        env.DB.prepare("DELETE FROM library_revisions WHERE id=? AND state='staging'").bind(id),
      ]);
    } catch (cleanup) {
      await env.DB.prepare("UPDATE library_revisions SET state='failed' WHERE id=? AND state='staging'").bind(id).run().catch(()=>{});
      console.error('[revisions] staging cleanup deferred',cleanup);
    }
    throw err;
  }
}

/** CAS 绑定具体提交，D1 batch 回滚会同时还原指针、索引、审核与版本行。 */
export async function decideLibraryRevision(db: D1Database, libraryId: number, id: string, action: 'approve'|'reject', allowStaging = false) {
  const r = await getLibraryRevision(db,libraryId,id);
  if (!r) throw fail(404,'版本提交不存在');
  const next = action === 'approve' ? 'approved' : 'rejected';
  if (r.state === next) return { changed:false,revision:r };
  if (r.state !== 'pending' && !(allowStaging && r.state === 'staging')) throw fail(409,'此版本已处理，请刷新审核队列');
  // 部署前已在待审队列里的提交也可能仍引用旧根目录。
  if (action === 'approve' && !r.base_prefix) await repairIncompleteLegacyCapture(db, libraryId, r.base_version);
  const nonce = crypto.randomUUID();
  const match = `EXISTS(SELECT 1 FROM library_revisions WHERE id=? AND library_id=? AND state=? AND decision_nonce=?)`;
  const args = [id,libraryId,next,nonce];
  const baseCondition=action==='approve'?' AND EXISTS(SELECT 1 FROM libraries l WHERE l.id=? AND l.version=? AND l.active_prefix IS ? AND l.initializing=0)':'';
  const decisionArgs: (string|number|null)[]=[next,nonce,id,libraryId,r.state];
  if(action==='approve') decisionArgs.push(libraryId,r.base_version,r.base_prefix);
  // 保留期从实际驳回时间起算；批准时清空，避免旧值影响后续状态解释。
  const rejectedAt = action === 'reject' ? 'CURRENT_TIMESTAMP' : 'NULL';
  const stmts = [db.prepare(`UPDATE library_revisions SET state=?,decision_nonce=?,rejected_at=${rejectedAt} WHERE id=? AND library_id=? AND state=?${baseCondition}`).bind(...decisionArgs)];
  if (action === 'approve') stmts.push(
    db.prepare(`DELETE FROM library_files WHERE library_id=? AND ${match}`).bind(libraryId,...args),
    db.prepare(`INSERT INTO library_files(library_id,filename,path,category,format,size,duration)
      SELECT ?,filename,path,category,format,size,duration FROM library_revision_files WHERE revision_id=? AND ${match}`).bind(libraryId,id,...args),
    db.prepare(`UPDATE libraries SET active_prefix=?,version=?,verification_status=CASE WHEN verification_status IN ('pending','rejected') THEN 'approved' ELSE verification_status END WHERE id=? AND ${match}`).bind(r.prefix,r.version,libraryId,...args),
    db.prepare(`INSERT INTO library_versions(library_id,version,notes,file_changes,review_status,revision_id) SELECT ?,?,?,?,'approved',? WHERE ${match}`).bind(libraryId,r.version,r.notes,r.diff,id,...args),
    db.prepare(`UPDATE library_revisions SET version_row_id=last_insert_rowid() WHERE id=? AND decision_nonce=?`).bind(id,nonce),
  );
  const result = await db.batch(stmts);
  if (Number(result[0].meta.changes) !== 1) throw fail(409,'公开版本或提交已变化，请刷新后重新审核');
  return {changed:true,revision:(await getLibraryRevision(db,libraryId,id))!};
}

export async function pendingRevision(db: D1Database, libraryId: number): Promise<LibraryRevision|null> {
  await ensureRevisionSchema(db);
  return db.prepare("SELECT * FROM library_revisions WHERE library_id=? AND state='pending'").bind(libraryId).first<LibraryRevision>();
}

/** 仅使用仍是当前来源的旧目录补齐以前分批写断的快照；不能证明一致时保留现场。 */
export async function repairIncompleteLegacyCapture(db: D1Database, libraryId: number, version: string): Promise<void> {
  const outstanding = db.prepare(`SELECT r.id,r.prefix FROM libraries l JOIN library_revisions r ON r.library_id=l.id AND r.version=l.version
    WHERE l.id=? AND l.version=? AND COALESCE(l.active_prefix,'')='' AND l.initializing=0
      AND r.prefix IN ('sounds/','community/' || l.id || '/')
      AND (r.file_count<=0 OR r.file_count!=(SELECT COUNT(*) FROM library_revision_files d WHERE d.revision_id=r.id)
        OR r.total_size!=(SELECT COALESCE(SUM(d.size),0) FROM library_revision_files d WHERE d.revision_id=r.id))`).bind(libraryId, version);
  const rows = (await outstanding.all<{ id: string; prefix: string }>()).results;
  if (!rows.length) return;
  const current = await db.prepare("SELECT * FROM libraries WHERE id=? AND version=? AND COALESCE(active_prefix,'')=''")
    .bind(libraryId, version).first<LibraryStorage>();
  if (!current) return;
  const prefix = current.sound_storage === 'sounds' ? 'sounds/' : `community/${libraryId}/`;

  const columns = 'filename,path,category,format,size,duration';
  for (const row of rows.filter(row => row.prefix === prefix)) {
    // 已保存的 0 是当时的未知值。即使后来扫描得到了真实大小，也不重写旧声明或改变头部总数。
    await db.prepare(`WITH live AS MATERIALIZED (
        SELECT f.filename,f.path,f.category,f.format,CASE WHEN d.size=0 THEN 0 ELSE f.size END AS size,f.duration
        FROM library_files f LEFT JOIN library_revision_files d ON d.revision_id=? AND d.path=f.path
        WHERE f.library_id=?
      ), repairable AS MATERIALIZED (
        SELECT r.id FROM library_revisions r JOIN libraries l ON l.id=r.library_id
        WHERE r.id=? AND l.id=? AND r.version=? AND l.version=r.version
          AND l.initializing=0 AND COALESCE(l.active_prefix,'')=''
          AND r.prefix=CASE WHEN l.sound_storage='sounds' THEN 'sounds/' ELSE 'community/' || l.id || '/' END
          AND r.file_count=(SELECT COUNT(*) FROM live) AND r.total_size=(SELECT SUM(size) FROM live)
          AND r.file_count=(SELECT COUNT(DISTINCT path) FROM live)
          AND r.file_count>(SELECT COUNT(*) FROM library_revision_files WHERE revision_id=r.id)
          AND NOT EXISTS(SELECT ${columns} FROM library_revision_files WHERE revision_id=r.id
            EXCEPT SELECT ${columns} FROM live)
      )
      INSERT INTO library_revision_files(revision_id,${columns})
      SELECT r.id,f.filename,f.path,f.category,f.format,f.size,f.duration FROM repairable r CROSS JOIN live f
      WHERE NOT EXISTS(SELECT 1 FROM library_revision_files d WHERE d.revision_id=r.id AND d.path=f.path)`)
      .bind(row.id, libraryId, row.id, libraryId, version).run();
  }
  if ((await outstanding.all<{ prefix: string }>()).results.some(row => row.prefix === prefix)) {
    throw fail(409, '当前旧版快照不完整且与现有文件清单不一致，未切换版本');
  }
}

/** 旧 live 本身保留为历史内容，避免为旧 Lasse 额外复制整桶；未过审旧内容不标记为已审核。 */
export async function captureLegacyVersion(env: Env, lib: {id:number;version:string;active_prefix?:string|null;sound_storage?:string;verification_status?:string}) {
  if (lib.active_prefix) return;
  await ensureRevisionSchema(env.DB);
  const id = crypto.randomUUID();
  const prefix = lib.sound_storage === 'sounds' ? 'sounds/' : `community/${lib.id}/`;
  // 一个事务读取同一份 live 清单。并发或重试只有首次捕获能插入头，明细只跟随该次的新 ID。
  const [header] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO library_revisions
      (id,library_id,version,notes,prefix,state,created_by,base_version,file_count,total_size,version_row_id)
      SELECT ?,l.id,l.version,'旧版内容',?,
        CASE WHEN l.verification_status IN ('approved','verified') THEN 'approved' ELSE 'rejected' END,
        0,l.version,COUNT(*),SUM(f.size),
        (SELECT MAX(v.id) FROM library_versions v WHERE v.library_id=l.id AND v.version=l.version)
      FROM libraries l JOIN library_files f ON f.library_id=l.id
      WHERE l.id=? AND l.version=? AND COALESCE(l.active_prefix,'')='' AND l.initializing=0
        AND NOT EXISTS(SELECT 1 FROM library_revisions r WHERE r.library_id=l.id AND r.version=l.version AND r.prefix=?)
      GROUP BY l.id`).bind(id, prefix, lib.id, lib.version, prefix),
    env.DB.prepare(`INSERT INTO library_revision_files(revision_id,filename,path,category,format,size,duration)
      SELECT r.id,f.filename,f.path,f.category,f.format,f.size,f.duration
      FROM library_revisions r JOIN library_files f ON f.library_id=r.library_id WHERE r.id=?`).bind(id),
  ]);
  if (!header.meta.changes) await repairIncompleteLegacyCapture(env.DB, lib.id, lib.version);
}

export function revisionIndexFiles(files: RevisionFile[]) {
  const sounds=files.map(f=>({name:f.filename,path:f.path,category:f.category,format:f.format,size:f.size,duration:f.duration}));
  const enc=new TextEncoder();
  return [
    {name:'_index/audio.json',bytes:enc.encode(JSON.stringify({generatedAt:new Date().toISOString(),soundsDir:'sounds',count:sounds.length,sounds}))},
    {name:'_index/tree.json',bytes:enc.encode(JSON.stringify(buildTree(files.map(f=>f.path),new Map(files.map(f=>[f.path,f.size])))))},
  ];
}

interface HistoricalEntry { file: RevisionFile; key: string; etag: string }

/** 建库时先写 versions/<version>/，再把完整的 path/size 数组写入批准记录。
 * 后续版本的 diff 对象不是完整清单，也不能从当前 library_files 补出旧内容。 */
async function legacyVersionFiles(env: Env, libraryId: number, version: string): Promise<HistoricalEntry[]> {
  const { results: rows } = await env.DB.prepare(`SELECT review_status,revision_id,file_changes,unixepoch(created_at) AS published
    FROM library_versions WHERE library_id=? AND version=? ORDER BY id DESC LIMIT 2`).bind(libraryId,version)
    .all<{ review_status:string; revision_id:string|null; file_changes:string; published:number|null }>();
  if (rows.some(r => r.review_status !== 'approved')) throw fail(404,'此版本尚未审核通过');
  const prefix = `community/${libraryId}/versions/${version}/`;
  const invalid = () => fail(422,'历史版本缺少可核对的完整快照清单，未恢复');
  if (!rows.length || rows.every(r => r.revision_id !== null)) {
    if (!(await env.SOUNDS.list({prefix,limit:1})).objects.length) throw fail(404,`版本 v${version} 的快照不存在`);
    throw invalid();
  }
  const row = rows[0];
  if (rows.length !== 1 || row.revision_id !== null || row.published === null) throw invalid();
  let declaration: unknown;
  try { declaration = JSON.parse(row.file_changes); } catch { throw invalid(); }
  if (!Array.isArray(declaration) || !declaration.length || declaration.length > MAX_ENTRIES) throw invalid();
  const files = new Map<string,RevisionFile>();
  let bytes = 0;
  for (const item of declaration) {
    const path: unknown = item?.path, size = item?.size;
    if (typeof path !== 'string' || unsafeNameReason(path) || isLibraryInternalPath(path) || EXEC_RE.test(path) ||
      files.has(prefix + path) || !Number.isSafeInteger(size) || size <= 0 || size > MAX_FILE_SIZE) throw invalid();
    bytes += size;
    if (bytes > MAX_TOTAL_UNCOMPRESSED) throw invalid();
    const slash = path.lastIndexOf('/');
    const filename = path.slice(slash + 1);
    files.set(prefix + path, {path, filename, category:slash < 0 ? '' : path.slice(0,slash),
      format:(filename.split('.').pop() ?? '').toLowerCase(), size, duration:null});
  }
  // 目录是独立证据。额外、缺失、重复的键和后来替换的对象都不能用于恢复。
  const entries: HistoricalEntry[] = [];
  const limit = Math.min(1000, files.size + 1);
  let cursor: string | undefined;
  do {
    const page = await env.SOUNDS.list({prefix, cursor, limit});
    for (const object of page.objects) {
      const file = files.get(object.key);
      if (!file || object.size !== file.size) throw invalid();
      const head = await env.SOUNDS.head(object.key);
      if (!head || head.size !== file.size || !head.etag || head.etag !== object.etag ||
        !(head.uploaded.getTime() < (row.published + 1) * 1000)) throw invalid();
      entries.push({file, key:object.key, etag:head.etag});
      files.delete(object.key);
    }
    if (page.truncated && (!page.objects.length || !page.cursor || page.cursor === cursor)) throw invalid();
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  if (files.size) throw invalid();
  return entries;
}

/** D1 的已批准声明与对象存储互相核对；旧目录只能证明存在，不能证明完整。 */
export async function historicalRevisionFiles(env: Env, lib: {id:number;sound_storage?:string}, version: string) {
  await ensureRevisionSchema(env.DB);
  const revision=await env.DB.prepare("SELECT * FROM library_revisions WHERE library_id=? AND version=? AND state='approved' ORDER BY version_row_id DESC,created_at DESC LIMIT 1").bind(lib.id,version).first<LibraryRevision>();
  if(!revision) return legacyVersionFiles(env, lib.id, version);
  const prefix=revision.prefix;
  const immutable=new RegExp(`^community/${lib.id}/revisions/[0-9a-f-]{36}/$`,'i').test(prefix);
  if (!immutable && prefix!==`community/${lib.id}/` && !(prefix==='sounds/' && lib.sound_storage==='sounds')) throw fail(422,'历史版本存储记录非法');
  // 首次改版前捕获的 live 根不能覆盖建库当时的独立清单和 versions/ 副本。
  if (!immutable && revision.version_row_id !== null && await env.DB.prepare(`SELECT id FROM library_versions
    WHERE id=? AND library_id=? AND version=? AND revision_id IS NULL
    AND json_array_length(CASE WHEN json_valid(file_changes) THEN file_changes END)>0`)
    .bind(revision.version_row_id,lib.id,version).first()) return legacyVersionFiles(env,lib.id,version);
  const files=await revisionFiles(env.DB,revision.id);
  if (!files.length || files.length!==revision.file_count || !Number.isSafeInteger(revision.total_size) ||
      files.some(file=>!Number.isSafeInteger(file.size) || file.size<=0) ||
      files.reduce((bytes,file)=>bytes+file.size,0)!==revision.total_size) {
    throw fail(422,'历史版本快照清单与记录不符，未恢复');
  }
  const source={id:lib.id,sound_storage:prefix==='sounds/'?'sounds':'',active_prefix:immutable?prefix:null};
  const paths=registeredLibraryLiveEntries(source,files.map(file=>file.path));
  if (paths.length!==files.length) throw fail(422,'历史版本文件路径非法，未恢复');
  const entries: HistoricalEntry[] = [];
  for(const [i,file] of files.entries()) {
    const key=paths[i].key;
    const head=await env.SOUNDS.head(key);
    if(!head) throw fail(404,'历史版本文件缺失');
    if (!Number.isSafeInteger(head.size) || head.size <= 0) throw fail(422, '历史版本音频为空或大小无效，未恢复');
    if (head.size !== file.size || !head.etag) throw fail(422, '历史版本文件大小或标识与快照不符，未恢复');
    entries.push({file,key,etag:head.etag});
  }
  return entries;
}
