-- 0004_file_counts.sql — D1 读取量（2026-10-08 线上耗尽免费额度「每日读 500 万行」）
--
-- 留档：线上由 Worker 首次处理 /api 请求时执行（src/fileCounts.ts ensureFileCounts，与 rate_limits 同理——
-- 本机 wrangler 令牌没有远端迁移权限）。建表 → 回填 → 建触发器在同一个 batch（事务）里。
--
-- 1. (library_id, path) 索引：播放计数的存在性检查原先只能用 library_id 索引，每次扫整个官方库 2442 行，
--    当日 2069 次 = 505 万行（92%）。
-- 2. library_file_counts + 触发器：库列表 / 搜索 / 后台的 file_count 原先每行库都现数 library_files（8%），
--    改读缓存（每库 1 行），由触发器随文件增删实时维护。

CREATE INDEX IF NOT EXISTS idx_library_files_lib_path ON library_files(library_id, path);

CREATE TABLE IF NOT EXISTS library_file_counts (
  library_id INTEGER PRIMARY KEY,
  n INTEGER NOT NULL DEFAULT 0
);

INSERT INTO library_file_counts (library_id, n)
  SELECT l.id, (SELECT COUNT(*) FROM library_files f WHERE f.library_id = l.id)
    FROM libraries l
   WHERE NOT EXISTS (SELECT 1 FROM library_file_counts c WHERE c.library_id = l.id);

CREATE TRIGGER IF NOT EXISTS trg_library_files_count_ins AFTER INSERT ON library_files BEGIN
  INSERT OR IGNORE INTO library_file_counts (library_id, n) VALUES (NEW.library_id, 0);
  UPDATE library_file_counts SET n = n + 1 WHERE library_id = NEW.library_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_library_files_count_del AFTER DELETE ON library_files BEGIN
  UPDATE library_file_counts SET n = n - 1 WHERE library_id = OLD.library_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_library_files_count_move AFTER UPDATE OF library_id ON library_files
  WHEN OLD.library_id IS NOT NEW.library_id BEGIN
  UPDATE library_file_counts SET n = n - 1 WHERE library_id = OLD.library_id;
  INSERT OR IGNORE INTO library_file_counts (library_id, n) VALUES (NEW.library_id, 0);
  UPDATE library_file_counts SET n = n + 1 WHERE library_id = NEW.library_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_libraries_count_del AFTER DELETE ON libraries BEGIN
  DELETE FROM library_file_counts WHERE library_id = OLD.id;
END;
