-- 用量缓存代次校验。独立 v2 表避免 Worker 运行时先升级后重复 ADD COLUMN。
-- 用量缓存不是备份数据；v1 的旧行不能供 v2 配额判定复用。
CREATE TABLE IF NOT EXISTS user_storage_cache (
  user_id INTEGER PRIMARY KEY,
  bytes INTEGER NOT NULL,
  computed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS user_storage_cache_v2 (
  user_id INTEGER PRIMARY KEY,
  bytes INTEGER NOT NULL,
  computed_at INTEGER NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS user_storage_generation (
  user_id INTEGER PRIMARY KEY,
  generation INTEGER NOT NULL DEFAULT 0
);
DELETE FROM user_storage_cache;
CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, v INTEGER NOT NULL);
INSERT INTO schema_meta (key, v) VALUES ('user_storage', 2)
ON CONFLICT(key) DO UPDATE SET v = MAX(schema_meta.v, excluded.v);
