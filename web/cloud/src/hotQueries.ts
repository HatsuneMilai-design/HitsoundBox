/**
 * hotQueries.ts — 高频 SQL 的单一来源 + 「必须走索引」守卫清单（2026-10-09 省额度）。
 *
 * 2026-10-08 的 D1 额度事故根因是一条没索引的高频查询（每次扫整库）。这里集中放最常跑的几条 SELECT，
 * 各模块直接 import 使用；smoke（cloud/scripts/smoke.mjs）对 HOT_QUERIES 逐条跑 EXPLAIN QUERY PLAN，
 * 出现对大表的全表 SCAN 就让测试失败——以后改查询或改索引都会在本地先被拦下。
 * 纯 TS 常量，无 Cloudflare 依赖。
 */

/** 会话 → 用户（每个带 cookie 的请求都跑；sessions.token 是主键）。 */
export const SQL_SESSION_LOOKUP =
  'SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?';

/** 播放计数前的文件存在性检查（idx_library_files_lib_path）。 */
export const SQL_FILE_EXISTS = 'SELECT 1 AS ok FROM library_files WHERE library_id = ? AND path = ?';

/** 编辑器云端：文件是否已上传（主键 (user_id, sha256)）。 */
export const SQL_EDITOR_BLOB_EXISTS = 'SELECT 1 FROM editor_blobs WHERE user_id = ? AND sha256 = ?';

/** 编辑器云端：版本列表（idx_editor_saves_user_time）。 */
const EDITOR_SAVE_SUMMARY = 's.id, s.file_key, s.name, s.size, s.created_at, s.rowid AS sequence, m.meta_json';
const EDITOR_SAVE_META_JOIN = 'LEFT JOIN editor_save_meta m ON m.save_id = s.id AND m.user_id = s.user_id';
const EDITOR_SAVE_CURSOR = '(? IS NULL OR s.created_at < ? OR (s.created_at = ? AND s.rowid < ?))';
const EDITOR_SAVE_ORDER = 'ORDER BY s.created_at DESC, s.rowid DESC';
const EDITOR_SAVE_LIST_BASE = `SELECT ${EDITOR_SAVE_SUMMARY} FROM editor_saves s ${EDITOR_SAVE_META_JOIN} WHERE s.user_id = ?`;

export const SQL_EDITOR_SAVES_LIST =
  `${EDITOR_SAVE_LIST_BASE} ${EDITOR_SAVE_ORDER} LIMIT ?`;
export const SQL_EDITOR_SAVES_PAGE =
  `${EDITOR_SAVE_LIST_BASE} AND ${EDITOR_SAVE_CURSOR} ${EDITOR_SAVE_ORDER} LIMIT ?`;
export const SQL_EDITOR_SAVE_HISTORY =
  `${EDITOR_SAVE_LIST_BASE} AND s.file_key = ? AND ${EDITOR_SAVE_CURSOR} ${EDITOR_SAVE_ORDER} LIMIT ?`;

/** 编辑器云端：同一文件的最新一版（idx_editor_saves_user_file）。 */
export const SQL_EDITOR_SAVE_LATEST =
  `SELECT ${EDITOR_SAVE_SUMMARY}, s.manifest FROM editor_saves s ${EDITOR_SAVE_META_JOIN}
   WHERE s.user_id = ? AND s.file_key = ? ${EDITOR_SAVE_ORDER} LIMIT 1`;

// 先按账号与时间取候选版本，再用文件索引只保留每组最新的一行。
export const SQL_EDITOR_SAVE_FILES = `SELECT ${EDITOR_SAVE_SUMMARY},
    (SELECT COUNT(*) FROM editor_saves c WHERE c.user_id = s.user_id AND c.file_key = s.file_key) AS version_count
  FROM editor_saves s ${EDITOR_SAVE_META_JOIN}
  WHERE s.user_id = ? AND ${EDITOR_SAVE_CURSOR}
    AND s.rowid = (SELECT t.rowid FROM editor_saves t WHERE t.user_id = s.user_id AND t.file_key = s.file_key
      ORDER BY t.created_at DESC, t.rowid DESC LIMIT 1)
  ${EDITOR_SAVE_ORDER} LIMIT ?`;

export const SQL_EDITOR_SAVE_META =
  `SELECT s.manifest, m.meta_json FROM editor_saves s ${EDITOR_SAVE_META_JOIN} WHERE s.id = ? AND s.user_id = ?`;

/** 文件数缓存（主键 library_id）。 */
export const SQL_FILE_COUNT = 'SELECT n FROM library_file_counts WHERE library_id = ?';

export interface HotQuery {
  name: string;
  sql: string;
  params: readonly unknown[];
}

/** 守卫清单：这些查询的执行计划里不能出现任何全表 SCAN（smoke 逐条 EXPLAIN QUERY PLAN）。 */
export const HOT_QUERIES: readonly HotQuery[] = [
  { name: '会话查用户', sql: SQL_SESSION_LOOKUP, params: ['x'] },
  { name: '文件存在性（播放计数）', sql: SQL_FILE_EXISTS, params: [1, 'a.wav'] },
  { name: '编辑器文件存在性', sql: SQL_EDITOR_BLOB_EXISTS, params: [1, 'a'] },
  { name: '编辑器版本列表', sql: SQL_EDITOR_SAVES_LIST, params: [1, 200] },
  { name: '编辑器版本列表翻页', sql: SQL_EDITOR_SAVES_PAGE, params: [1, 100, 100, 100, 9, 200] },
  { name: '编辑器文件组列表', sql: SQL_EDITOR_SAVE_FILES, params: [1, null, null, null, null, 25] },
  { name: '编辑器同文件版本列表', sql: SQL_EDITOR_SAVE_HISTORY, params: [1, 'p', 100, 100, 100, 9, 10] },
  { name: '编辑器同文件最新版', sql: SQL_EDITOR_SAVE_LATEST, params: [1, 'p'] },
  { name: '编辑器版本元数据归属', sql: SQL_EDITOR_SAVE_META, params: ['id', 1] },
  { name: '文件数缓存', sql: SQL_FILE_COUNT, params: [1] },
];
