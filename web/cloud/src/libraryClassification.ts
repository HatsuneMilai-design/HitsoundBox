/** Lasse 是普通库主；stable 静态默认皮肤才是官方库。旧 R2 音频不搬迁。 */
import { OFFICIAL_STABLE_SOUNDS, STABLE_INDEX_PREFIX, STABLE_LIBRARY_NAME } from '../../src/lib/officialStable';
import { ensureSchemaOnce, readSchemaVersion } from './schemaOnce';
import { LIBRARY_ID_SCHEMA } from './db';

const quote = (s: string): string => "'" + s.replace(/'/g, "''") + "'";
const legacyIds = `(SELECT id FROM libraries WHERE sound_storage = 'sounds' AND owner_id IN (SELECT id FROM users WHERE osu_id = 896613))`;
const officialOwner = `(SELECT id FROM users WHERE osu_id IS NULL AND is_system_user = 1 AND username = 'osu!' ORDER BY id LIMIT 1)`;
const officialId = `(SELECT id FROM libraries WHERE is_system = 1 AND owner_id = ${officialOwner} ORDER BY id LIMIT 1)`;

/** 运行时与 SQL 迁移使用同一组幂等语句；公开清单来自实际打包的 stable 资源。 */
export const CLASSIFICATION_SQL: readonly string[] = [
  ...LIBRARY_ID_SCHEMA,
  `UPDATE libraries SET sound_storage = 'sounds', is_system = 0,
     library_name = CASE WHEN library_name IN ('Official Default Library', '官方默认音效库') THEN 'Lasse 音效库' ELSE library_name END
   WHERE is_system = 1 AND owner_id IN (SELECT id FROM users WHERE osu_id = 896613)`,
  `UPDATE users SET is_system_user = 0 WHERE osu_id = 896613`,
  `INSERT INTO users (username, avatar, is_system_user)
   SELECT 'osu!', '/official-library-badge.svg', 1 WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = ${officialOwner})`,
  `INSERT INTO libraries (id, owner_id, library_name, visibility, is_system, source_type, verification_status)
   SELECT highest+1, ${officialOwner}, ${quote(STABLE_LIBRARY_NAME)}, 'public', 1, 'original', 'verified'
   FROM library_id_counter WHERE singleton=1 AND NOT EXISTS (SELECT 1 FROM libraries WHERE id = ${officialId})`,
  `INSERT OR IGNORE INTO favorites (user_id, target_type, target_id, created_at)
   SELECT f.user_id, 'file', ${officialId} || ':' || substr(f.target_id, instr(f.target_id, ':') + 1), f.created_at
   FROM favorites f JOIN libraries l ON f.target_id GLOB CAST(l.id AS TEXT) || ':__extra__/*'
   WHERE f.target_type = 'file' AND l.id IN ${legacyIds}`,
  `DELETE FROM favorites WHERE target_type = 'file' AND EXISTS
   (SELECT 1 FROM libraries l WHERE l.id IN ${legacyIds} AND target_id GLOB CAST(l.id AS TEXT) || ':__extra__/*')`,
  `INSERT OR IGNORE INTO file_stats (library_id, path, plays, downloads)
   SELECT ${officialId}, path, plays, downloads FROM file_stats WHERE library_id IN ${legacyIds} AND path GLOB '__extra__/*'`,
  `DELETE FROM file_stats WHERE library_id IN ${legacyIds} AND path GLOB '__extra__/*'`,
  `INSERT OR IGNORE INTO file_tags (library_id, path, tag)
   SELECT ${officialId}, path, tag FROM file_tags WHERE library_id IN ${legacyIds} AND path GLOB '__extra__/*'`,
  `DELETE FROM file_tags WHERE library_id IN ${legacyIds} AND path GLOB '__extra__/*'`,
  `UPDATE library_files SET library_id = ${officialId} WHERE library_id IN ${legacyIds} AND path GLOB '__extra__/*'`,
  ...OFFICIAL_STABLE_SOUNDS.map((s) => {
    const path = quote(STABLE_INDEX_PREFIX + s.path);
    return `INSERT INTO library_files (library_id, filename, path, category, format, size, duration)
      SELECT ${officialId}, ${quote(s.name)}, ${path}, ${quote(s.category)}, ${quote(s.format)}, ${s.size}, NULL
      WHERE NOT EXISTS (SELECT 1 FROM library_files WHERE library_id = ${officialId} AND path = ${path})`;
  }),
  `CREATE INDEX IF NOT EXISTS idx_libraries_sound_storage ON libraries(sound_storage)`,
];

// v1 已建立身份和路径引用。只就地修正清单内的文件，不重建记录或重放 Lasse 迁移。
const stableMetadataSql = [
  `UPDATE libraries SET library_name = ${quote(STABLE_LIBRARY_NAME)}
   WHERE id = ${officialId} AND library_name IS NOT ${quote(STABLE_LIBRARY_NAME)}`,
  `WITH stable(path, category, filename, size) AS (VALUES
    ${OFFICIAL_STABLE_SOUNDS.map(s =>
      `(${quote(STABLE_INDEX_PREFIX + s.path)}, ${quote(s.category)}, ${quote(s.name)}, ${s.size})`).join(',\n    ')})
   UPDATE library_files AS f SET category = stable.category, filename = stable.filename, size = stable.size
   FROM stable WHERE f.library_id = ${officialId} AND f.path = stable.path
     AND (f.category IS NOT stable.category OR f.filename IS NOT stable.filename OR f.size IS NOT stable.size)`,
];

const officialAvatarSql = [
  `UPDATE users SET avatar = '/official-library-badge.svg'
   WHERE id = ${officialOwner} AND avatar IS NOT '/official-library-badge.svg'`,
];

async function ensureStorageColumn(db: D1Database): Promise<void> {
  const columns = await db.prepare('PRAGMA table_info(libraries)').all<{ name: string }>();
  if (!columns.results.some((c) => c.name === 'sound_storage')) {
    try {
      await db.prepare("ALTER TABLE libraries ADD COLUMN sound_storage TEXT NOT NULL DEFAULT ''").run();
    } catch (err) {
      // 并行实例只允许一个添加列；仅忽略另一个实例已经添加成功的情况。
      const fresh = await db.prepare('PRAGMA table_info(libraries)').all<{ name: string }>();
      if (!fresh.results.some((c) => c.name === 'sound_storage')) throw err;
    }
  }
}

const ready = new WeakSet<D1Database>();
export async function ensureLibraryClassification(db: D1Database): Promise<void> {
  if (ready.has(db)) return;
  const v = (await readSchemaVersion(db, 'library-classification')) ?? 0;
  if (v < 1) {
    await ensureStorageColumn(db);
    await ensureSchemaOnce(db, 'library-classification', 1, CLASSIFICATION_SQL);
    // 原系统库不计入普通用户占用；身份变更后旧用量缓存需重新计算。
    await db.prepare('DELETE FROM user_storage_cache WHERE user_id IN (SELECT id FROM users WHERE osu_id = 896613)').run().catch(() => {});
  }
  if (v < 2) await ensureSchemaOnce(db, 'library-classification', 2, stableMetadataSql);
  if (v < 3) await ensureSchemaOnce(db, 'library-classification', 3, officialAvatarSql);
  ready.add(db);
}

/** 恢复旧备份时重新修正身份，保留库 ID、收藏与文件引用。 */
export async function repairLibraryClassification(db: D1Database): Promise<void> {
  await ensureStorageColumn(db);
  // 恢复时即使本实例已缓存 v3，也必须对恢复的数据重新执行修复。
  await db.batch([
    ...[...CLASSIFICATION_SQL, ...stableMetadataSql, ...officialAvatarSql].map(sql => db.prepare(sql)),
    db.prepare('CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, v INTEGER NOT NULL)'),
    db.prepare(`INSERT INTO schema_meta(key, v) VALUES('library-classification', 3)
      ON CONFLICT(key) DO UPDATE SET v = MAX(schema_meta.v, excluded.v)`),
  ]);
}
