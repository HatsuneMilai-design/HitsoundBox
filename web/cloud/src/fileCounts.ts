/**
 * fileCounts.ts — D1 读取量控制（2026-10-08：线上耗尽免费额度「每日读 500 万行」，全站读库接口 500）。
 *
 * 当日实测（wrangler d1 insights）：
 * - 播放计数的存在性检查 `library_id = ? AND path = ?` 只有 library_id 索引可用，每次扫整个官方库 2442 行，
 *   2069 次 = 505 万行，占 92%；→ 补 (library_id, path) 索引，每次约 1 行。
 * - 库列表 / 搜索 / 后台每行库都 `COUNT(*) FROM library_files` 现数（官方库 2448 个文件），占 8%；
 *   → 文件数缓存表 library_file_counts，由 library_files 上的触发器随增删实时维护（任何写入路径都不会漏），
 *   查询改读 fileCountSql()（缓存就绪后每库 1 行；就绪前退回现数）。
 *
 * 本机 wrangler 令牌没有远端迁移权限（见 AGENTS.md），与 rate_limits 一样由 Worker 首次处理请求时自建
 * （IF NOT EXISTS，每个 isolate 一次）；migrations/0004 留档。建表 → 回填 → 建触发器在同一个 batch（事务）里，
 * 回填与触发器之间不会漏计或重计。回填只补还没有缓存行的库（首次 = 全部；之后只剩零文件库，现数 0 行）。
 */

import { ensureSchemaOnce } from './schemaOnce';

/** 列表等查询里的文件数（别名 l = libraries）：读缓存表。 */
export const FILE_COUNT_SQL = 'COALESCE((SELECT c.n FROM library_file_counts c WHERE c.library_id = l.id), 0)';
/** 缓存表还没建好时的退路：现数（原行为）。只在 fileCountSql() 里用。 */
export const LIVE_FILE_COUNT_SQL = '(SELECT COUNT(*) FROM library_files f WHERE f.library_id = l.id)';

let schemaReady = false;

/**
 * 查询里的文件数表达式：本 isolate 已确认缓存表 / 触发器就绪 → 读缓存；否则现数（如额度耗尽时建表失败，
 * 恢复后首个请求建好即切换）——部署后建表万一失败也只是退回原行为，不会让列表接口报错。
 */
export function fileCountSql(): string {
  return schemaReady ? FILE_COUNT_SQL : LIVE_FILE_COUNT_SQL;
}

export const FILE_COUNT_SCHEMA = [
  'CREATE INDEX IF NOT EXISTS idx_library_files_lib_path ON library_files(library_id, path)',
  `CREATE TABLE IF NOT EXISTS library_file_counts (
     library_id INTEGER PRIMARY KEY,
     n INTEGER NOT NULL DEFAULT 0
   )`,
  `INSERT INTO library_file_counts (library_id, n)
     SELECT l.id, (SELECT COUNT(*) FROM library_files f WHERE f.library_id = l.id)
       FROM libraries l
      WHERE NOT EXISTS (SELECT 1 FROM library_file_counts c WHERE c.library_id = l.id)`,
  `CREATE TRIGGER IF NOT EXISTS trg_library_files_count_ins AFTER INSERT ON library_files BEGIN
     INSERT OR IGNORE INTO library_file_counts (library_id, n) VALUES (NEW.library_id, 0);
     UPDATE library_file_counts SET n = n + 1 WHERE library_id = NEW.library_id;
   END`,
  `CREATE TRIGGER IF NOT EXISTS trg_library_files_count_del AFTER DELETE ON library_files BEGIN
     UPDATE library_file_counts SET n = n - 1 WHERE library_id = OLD.library_id;
   END`,
  `CREATE TRIGGER IF NOT EXISTS trg_library_files_count_move AFTER UPDATE OF library_id ON library_files
     WHEN OLD.library_id IS NOT NEW.library_id BEGIN
     UPDATE library_file_counts SET n = n - 1 WHERE library_id = OLD.library_id;
     INSERT OR IGNORE INTO library_file_counts (library_id, n) VALUES (NEW.library_id, 0);
     UPDATE library_file_counts SET n = n + 1 WHERE library_id = NEW.library_id;
   END`,
  `CREATE TRIGGER IF NOT EXISTS trg_libraries_count_del AFTER DELETE ON libraries BEGIN
     DELETE FROM library_file_counts WHERE library_id = OLD.id;
   END`,
];

/**
 * 确保索引 / 缓存表 / 触发器就绪。2026-10-09 省额度：经 schemaOnce——schema_meta 里版本号已是最新就只读 1 行，
 * 不再每个实例启动都跑整批（含回填的 INSERT…SELECT 扫表）；失败下次请求再试。
 */
export function ensureFileCounts(db: D1Database): Promise<unknown> {
  return ensureSchemaOnce(db, 'file_counts', 1, FILE_COUNT_SCHEMA).then(() => {
    schemaReady = true;
  });
}
