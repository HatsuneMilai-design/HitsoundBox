/** 文件维护复制当前清单后切换指针，批准的版本对象始终保持原样。 */
import { getUserById } from './db';
import { MAX_ENTRIES, MAX_TOTAL_UNCOMPRESSED } from './zipGuard';
import { ensureRevisionSchema, repairIncompleteLegacyCapture, revisionIndexFiles, type RevisionFile } from './libraryRevisions';
import { libraryFileKey, libraryLivePrefix, registeredLibraryLiveEntries } from './libraryStorage';
import { listAllKeys, deleteKeys } from './r2';
import { sha256 } from './sharedSoundStorage';
import { reservePersistentWrite, assertPersistentWrite, finishPersistentWrite } from './scanUploadSessions';
import type { Env } from './env';

interface CurrentLibrary {
  id: number; owner_id: number; version: string; verification_status: string;
  active_prefix?: string | null; sound_storage?: string | null; is_system?: number;
  initializing?: number;
}
interface CurrentFile extends RevisionFile { id: number }
type Change =
  | { kind: 'organize'; moves: { from: string; to: string }[]; deletes: string[]; expectedManifestSha256?: string }
  | { kind: 'delete'; path: string }
  | { kind: 'replace'; path: string; bytes: Uint8Array; duration: number | null }
  | { kind: 'rename'; path: string; newPath: string }
  | { kind: 'add'; path: string; filename: string; category: string; format: string; bytes: Uint8Array; duration: number | null };
const safePath = (path: string) => path.length > 0 && path.length <= 512 && !path.startsWith('/') && !path.includes('\\') && !path.includes('\u0000')
  && path.split('/').every(segment => segment && segment !== '.' && segment !== '..' && ![...segment].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127));
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

function pathFields(path: string) {
  const slash = path.lastIndexOf('/');
  return { path, filename: path.slice(slash + 1), category: slash < 0 ? '' : path.slice(0, slash) };
}

/** 单一 header nonce 同时保护文件清单、指针发布与过期回收。 */
export async function maintainLibraryFile(env: Env, lib: CurrentLibrary, actorId: number, change: Change): Promise<void> {
  if (lib.initializing) throw fail(409, '音效库仍在创建，请稍后重试');
  await ensureRevisionSchema(env.DB);
  const db = env.DB;
  const before = (await db.prepare('SELECT id,filename,path,category,format,size,duration FROM library_files WHERE library_id=? ORDER BY path')
    .bind(lib.id).all<CurrentFile>()).results;
  if (change.kind === 'organize' && change.expectedManifestSha256 !== undefined) {
    // 绑定文件 ID 和路径，等长文件互换后路径集合不变也能识别。
    const manifest = before.map(f => `${f.id}:${f.path}`).sort().join('\n');
    if (await sha256(new TextEncoder().encode(manifest)) !== change.expectedManifestSha256) {
      throw fail(409, '音效库文件清单已在其他窗口变更，请刷新后重试');
    }
  }
  const paths = new Set(before.map(f => f.path));
  const moves = new Map<string, string>();
  const deletes = new Set<string>();
  if (change.kind === 'organize') {
    for (const { from, to } of change.moves) {
      if (!paths.has(from)) throw fail(409, '文件清单已变化，请刷新后重试');
      if (from !== to) moves.set(from, to);
    }
    for (const path of change.deletes) {
      if (!paths.has(path)) throw fail(409, '文件清单已变化，请刷新后重试');
      deletes.add(path);
    }
    if (!moves.size && !deletes.size) return;
    // 只比较最终清单，允许互换、链式改名和占用本次删除腾出的路径。
    const finalPaths = new Set<string>();
    for (const file of before) {
      if (deletes.has(file.path)) continue;
      const lowerPath = (moves.get(file.path) ?? file.path).toLowerCase();
      if (finalPaths.has(lowerPath)) throw fail(409, '目标路径存在重名冲突，请调整后再保存');
      finalPaths.add(lowerPath);
    }
  }
  if (!lib.active_prefix) await repairIncompleteLegacyCapture(db, lib.id, lib.version);
  const lowerExists = (path: string) => before.some(f => f.path.toLowerCase() === path.toLowerCase());
  if (change.kind === 'add') {
    if (before.length >= MAX_ENTRIES) throw fail(413, '单库文件数量已达上限');
    if (before.reduce((sum, file) => sum + file.size, change.bytes.byteLength) > MAX_TOTAL_UNCOMPRESSED) {
      throw fail(413, '单库文件总大小超过 1 GB 上限');
    }
    if (!safePath(change.path) || lowerExists(change.path)) throw fail(409, '目标路径已存在或非法，请换一个文件名');
  } else if (change.kind !== 'organize' && !paths.has(change.path)) {
    throw fail(409, '文件清单已变化，请刷新后重试');
  }
  if (change.kind === 'rename') {
    if (!safePath(change.newPath) || lowerExists(change.newPath)) throw fail(409, '目标路径已存在或非法，请换一个文件名');
    moves.set(change.path, change.newPath);
  }
  if (change.kind === 'delete') deletes.add(change.path);
  if (registeredLibraryLiveEntries({ ...lib, cover_image: null }, before.map(f => f.path)).length !== before.length) {
    throw fail(422, '音效库包含非法文件路径，请先修复索引');
  }
  const files: RevisionFile[] = [];
  const sourcePaths = new Map<string, string>();
  for (const file of before) {
    if (deletes.has(file.path)) continue;
    if (change.kind === 'replace' && file.path === change.path) {
      files.push({ ...file, size: change.bytes.byteLength, duration: change.duration });
      continue;
    }
    const newPath = moves.get(file.path);
    if (newPath || change.kind === 'organize') {
      let size = file.size;
      if (!lib.active_prefix && size === 0) {
        const head = await env.SOUNDS.head(libraryFileKey(lib, file.path));
        if (!head || head.size <= 0) throw fail(422, '当前音效文件缺失或为空，未修改音效库');
        size = head.size;
      }
      if (newPath) sourcePaths.set(newPath, file.path);
      files.push(newPath ? { ...file, size, ...pathFields(newPath) } : { ...file, size });
      continue;
    }
    const head = await env.SOUNDS.head(libraryFileKey(lib, file.path));
    if (!head) throw fail(404, '当前音效文件缺失，未修改音效库');
    files.push({ ...file, size: head.size });
  }
  if (change.kind === 'add') {
    files.push({
      filename: change.filename,
      path: change.path,
      category: change.category,
      format: change.format,
      size: change.bytes.byteLength,
      duration: change.duration,
    });
  }
  if (registeredLibraryLiveEntries({ ...lib, cover_image: null }, files.map(f => f.path)).length !== files.length) {
    throw fail(422, '音效库包含非法文件路径，请先修复索引');
  }
  // Use the actual R2 sizes, including legacy files with unknown declared lengths.
  const totalSize = files.reduce((n, f) => n + f.size, 0);
  if ((change.kind === 'add' || change.kind === 'replace') && totalSize > MAX_TOTAL_UNCOMPRESSED) {
    throw fail(413, '单库文件总大小超过 1 GB 上限');
  }
  const indexes = revisionIndexFiles(files);
  const bytes = totalSize + indexes.reduce((n, f) => n + f.bytes.byteLength, 0);
  const owner = await getUserById(db, lib.owner_id);
  if (!owner) throw fail(404, '音效库所属账号不存在');
  const reservation = await reservePersistentWrite(env, owner, bytes);
  const id = crypto.randomUUID();
  const nonce = crypto.randomUUID();
  const prefix = `community/${lib.id}/revisions/${id}/`;
  const headerArgs = [id, lib.id, lib.version, prefix, actorId, lib.active_prefix ?? null, lib.version,
    files.length, totalSize, nonce];
  const insertHeader = (state: string) => db.prepare(`INSERT OR IGNORE INTO library_revisions
    (id,library_id,version,notes,prefix,state,created_by,base_prefix,base_version,file_count,total_size,decision_nonce)
    VALUES(?,?,?,'后台文件维护',?,?,?, ?,?,?,?,?)`).bind(...headerArgs.slice(0, 4), state, ...headerArgs.slice(4));
  const assertMaintenance = async () => {
    await assertPersistentWrite(env, reservation);
    const row = await db.prepare("SELECT 1 FROM library_revisions WHERE id=? AND library_id=? AND state='maintenance' AND decision_nonce=?")
      .bind(id, lib.id, nonce).first();
    if (!row) throw fail(409, '文件维护已过期或被回收，请重试');
  };
  let published = false;
  try {
    await insertHeader('maintenance').run();
    for (let i = 0; i < files.length; i += 75) {
      await assertMaintenance();
      await db.batch(files.slice(i, i + 75).map(f => db.prepare(`INSERT INTO library_revision_files
        (revision_id,filename,path,category,format,size,duration) SELECT ?,?,?,?,?,?,?
        WHERE EXISTS(SELECT 1 FROM library_revisions WHERE id=? AND state='maintenance' AND decision_nonce=?)`)
        .bind(id, f.filename, f.path, f.category, f.format, f.size, f.duration, id, nonce)));
    }
    for (const file of files) {
      await assertMaintenance();
      if ((change.kind === 'replace' && file.path === change.path) || (change.kind === 'add' && file.path === change.path)) {
        await env.SOUNDS.put(prefix + file.path, change.bytes);
      } else {
        const source = await env.SOUNDS.get(libraryFileKey(lib, sourcePaths.get(file.path) ?? file.path));
        if (!source || source.size !== file.size) throw fail(409, '音效文件已变化，请刷新后重试');
        await env.SOUNDS.put(prefix + file.path, source.body, { httpMetadata: source.httpMetadata });
      }
      await assertMaintenance();
    }
    for (const index of indexes) {
      await assertMaintenance();
      await env.SOUNDS.put(prefix + index.name, index.bytes, { httpMetadata: { contentType: 'application/json' } });
      await assertMaintenance();
    }

    // 完整旧清单的 JSON 比对只占一个 SQL 参数，防止复制期间的索引/时长修改被静默覆盖。
    const manifest = JSON.stringify(before);
    const sameFiles = `NOT EXISTS(SELECT 1 FROM library_files f LEFT JOIN json_each(?) old
        ON f.id=json_extract(old.value,'$.id') WHERE f.library_id=? AND old.key IS NULL)
      AND NOT EXISTS(SELECT 1 FROM json_each(?) old LEFT JOIN library_files f
        ON f.id=json_extract(old.value,'$.id') WHERE f.id IS NULL OR f.library_id IS NOT ?
        OR f.filename IS NOT json_extract(old.value,'$.filename') OR f.path IS NOT json_extract(old.value,'$.path')
        OR f.category IS NOT json_extract(old.value,'$.category') OR f.format IS NOT json_extract(old.value,'$.format')
        OR f.size IS NOT json_extract(old.value,'$.size') OR f.duration IS NOT json_extract(old.value,'$.duration'))`;
    const match = "EXISTS(SELECT 1 FROM library_revisions WHERE id=? AND library_id=? AND state='managed' AND decision_nonce=?)";
    const args = [id, lib.id, nonce];
    const statements = [db.prepare(`UPDATE library_revisions SET state='managed'
      WHERE id=? AND library_id=? AND state='maintenance' AND decision_nonce=?
      AND EXISTS(SELECT 1 FROM libraries WHERE id=? AND owner_id=? AND active_prefix IS ? AND version=? AND verification_status IS ? AND initializing=0)
      AND ${sameFiles}
      AND EXISTS(SELECT 1 FROM storage_write_reservations WHERE token=? AND user_id=? AND expires_at>?)`)
      .bind(...args, lib.id, lib.owner_id, lib.active_prefix ?? null, lib.version, lib.verification_status,
        manifest, lib.id, manifest, lib.id, reservation.token, reservation.userId, Date.now())];

    if (!lib.active_prefix && before.length) {
      // 首次维护旧 root/sounds 库时，在同一发布事务保存历史来源和原清单，避免并发审批捕获错版。
      const legacyId = crypto.randomUUID();
      const legacyPrefix = libraryLivePrefix(lib);
      const legacyState = ['approved', 'verified'].includes(lib.verification_status) ? 'approved' : 'rejected';
      statements.push(db.prepare(`INSERT INTO library_revisions
        (id,library_id,version,notes,prefix,state,created_by,base_version,file_count,total_size,version_row_id)
        SELECT ?,?,?,'旧版内容',?,?,0,?,?,?,
          (SELECT id FROM library_versions WHERE library_id=? AND version=? ORDER BY id DESC LIMIT 1)
        WHERE ${match} AND NOT EXISTS(SELECT 1 FROM library_revisions WHERE library_id=? AND version=? AND prefix=?)`)
        .bind(legacyId, lib.id, lib.version, legacyPrefix, legacyState, lib.version, before.length,
          before.reduce((n, f) => n + f.size, 0), lib.id, lib.version, ...args, lib.id, lib.version, legacyPrefix));
      statements.push(db.prepare(`INSERT INTO library_revision_files(revision_id,filename,path,category,format,size,duration)
        SELECT ?,json_extract(value,'$.filename'),json_extract(value,'$.path'),json_extract(value,'$.category'),
          json_extract(value,'$.format'),json_extract(value,'$.size'),json_extract(value,'$.duration') FROM json_each(?)
        WHERE EXISTS(SELECT 1 FROM library_revisions WHERE id=?) AND ${match}`)
        .bind(legacyId, manifest, legacyId, ...args));
    }
    if (change.kind === 'organize') {
      // 每个阶段使用整批 JSON 参数，不按文件增加 SQL 语句或占位符。
      const tables = ['file_tags', 'file_stats', 'library_files'];
      const removePaths = (table: string, paths: string[]) => {
        if (paths.length) statements.push(db.prepare(`DELETE FROM ${table}
          WHERE library_id=? AND path IN (SELECT value FROM json_each(?)) AND ${match}`)
          .bind(lib.id, JSON.stringify(paths), ...args));
      };
      for (const table of tables) removePaths(table, [...deletes]);
      if (moves.size) {
        const orphans = [...moves.values()].filter(to => !moves.has(to) && !deletes.has(to));
        for (const table of ['file_tags', 'file_stats']) removePaths(table, orphans);
        const mapping = JSON.stringify([...moves].map(([from, to], idx) => ({
          from, temp: `__hsb_org_${nonce}_${idx}`, ...pathFields(to),
        })));
        // 先让出所有源路径，再写最终路径，避免唯一键冲突和链式二次移动。
        for (const table of tables) {
          statements.push(db.prepare(`UPDATE ${table} SET path=json_extract(m.value,'$.temp')
            FROM json_each(?) AS m WHERE library_id=? AND ${table}.path=json_extract(m.value,'$.from') AND ${match}`)
            .bind(mapping, lib.id, ...args));
        }
        for (const table of tables) {
          const fields = table === 'library_files'
            ? ", filename=json_extract(m.value,'$.filename'), category=json_extract(m.value,'$.category')" : '';
          statements.push(db.prepare(`UPDATE ${table} SET path=json_extract(m.value,'$.path')${fields}
            FROM json_each(?) AS m WHERE library_id=? AND ${table}.path=json_extract(m.value,'$.temp') AND ${match}`)
            .bind(mapping, lib.id, ...args));
        }
      }
    }
    statements.push(db.prepare(`UPDATE libraries SET active_prefix=? WHERE id=? AND ${match}`).bind(prefix, lib.id, ...args));
    if (change.kind === 'delete') {
      for (const table of ['file_tags', 'file_stats', 'library_files']) {
        statements.push(db.prepare(`DELETE FROM ${table} WHERE library_id=? AND path=? AND ${match}`).bind(lib.id, change.path, ...args));
      }
    }
    if (change.kind === 'rename') {
      const slash = change.newPath.lastIndexOf('/');
      const filename = slash >= 0 ? change.newPath.slice(slash + 1) : change.newPath;
      const category = slash >= 0 ? change.newPath.slice(0, slash) : '';
      statements.push(db.prepare(`UPDATE library_files SET path=?, filename=?, category=? WHERE library_id=? AND path=? AND ${match}`)
        .bind(change.newPath, filename, category, lib.id, change.path, ...args));
      for (const table of ['file_tags', 'file_stats']) {
        // 先清理历史版本残留的目标路径孤儿记录，避免重命名触发 PRIMARY KEY / UNIQUE 冲突。
        statements.push(db.prepare(`DELETE FROM ${table} WHERE library_id=? AND path=? AND ${match}`)
          .bind(lib.id, change.newPath, ...args));
        statements.push(db.prepare(`UPDATE ${table} SET path=? WHERE library_id=? AND path=? AND ${match}`)
          .bind(change.newPath, lib.id, change.path, ...args));
      }
    }
    if (change.kind === 'add') {
      statements.push(db.prepare(`INSERT INTO library_files (library_id,filename,path,category,format,size,duration)
        SELECT ?,?,?,?,?,?,? WHERE ${match}`)
        .bind(lib.id, change.filename, change.path, change.category, change.format, change.bytes.byteLength, change.duration, ...args));
    }
    statements.push(db.prepare(`UPDATE library_files SET
      size=(SELECT r.size FROM library_revision_files r WHERE r.revision_id=? AND r.path=library_files.path),
      duration=(SELECT r.duration FROM library_revision_files r WHERE r.revision_id=? AND r.path=library_files.path)
      WHERE library_id=? AND ${match}`).bind(id, id, lib.id, ...args));
    if (lib.active_prefix) {
      // 只有失去公开引用且没有批准历史引用的管理副本可回收；批准对象永不在维护中删除。
      statements.push(db.prepare(`UPDATE library_revisions SET state='failed'
        WHERE library_id=? AND prefix=? AND state='managed' AND ${match}
        AND NOT EXISTS(SELECT 1 FROM libraries WHERE active_prefix=library_revisions.prefix)
        AND NOT EXISTS(SELECT 1 FROM library_revisions history WHERE history.prefix=library_revisions.prefix AND history.state='approved')
        AND NOT EXISTS(SELECT 1 FROM library_versions history WHERE history.revision_id=library_revisions.id AND history.review_status='approved')`)
        .bind(lib.id, lib.active_prefix, ...args));
    }
    const result = await db.batch(statements);
    if (Number(result[0].meta.changes) !== 1) throw fail(409, '公开版本或文件清单已变化，请刷新后重试');
    published = true;
    await finishPersistentWrite(env, reservation);
  } catch (error) {
    // D1 已提交但响应异常时，也绝不回收当前公开目录。
    const active = await db.prepare('SELECT active_prefix FROM libraries WHERE id=?').bind(lib.id).first<{ active_prefix: string | null }>().catch(() => null);
    if (!published && active?.active_prefix !== prefix) {
      try {
        await db.prepare("UPDATE library_revisions SET state='failed' WHERE id=? AND state='maintenance' AND decision_nonce=?").bind(id, nonce).run();
        // R2 写入可能晚于过期回收；复建自己的失败账本让残留对象仍可再次回收。
        await insertHeader('failed').run();
        const own = await db.prepare("SELECT 1 FROM library_revisions WHERE id=? AND state='failed' AND decision_nonce=?").bind(id, nonce).first();
        if (own) {
          await deleteKeys(env.SOUNDS, await listAllKeys(env.SOUNDS, prefix));
          await db.batch([
            db.prepare(`DELETE FROM library_revision_files WHERE revision_id=? AND EXISTS(SELECT 1 FROM library_revisions WHERE id=? AND state='failed' AND decision_nonce=?)`).bind(id, id, nonce),
            db.prepare("DELETE FROM library_revisions WHERE id=? AND state='failed' AND decision_nonce=?").bind(id, nonce),
          ]);
        }
      } catch (cleanup) { console.error('[admin-files] maintenance cleanup deferred', cleanup); }
      await finishPersistentWrite(env, reservation).catch(cleanup => console.error('[admin-files] storage reservation release deferred', cleanup));
    }
    throw error;
  }
}
