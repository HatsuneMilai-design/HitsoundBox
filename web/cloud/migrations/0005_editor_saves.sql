-- 0005_editor_saves.sql — 编辑器云端保存（2026-10-08）。
-- 留档：线上由 Worker 首次访问编辑器接口时自建（cloud/src/editorSaves.ts EDITOR_SCHEMA，IF NOT EXISTS），
-- 本机 wrangler 令牌没有远端迁移权限（同 0003 rate_limits / 0004 file_counts）。

-- 内容寻址文件（R2 editor/<user_id>/<sha256>），按账号隔离
CREATE TABLE IF NOT EXISTS editor_blobs (
  user_id INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, sha256)
);

-- 每人用量（触发器实时维护，配额检查读 1 行）
CREATE TABLE IF NOT EXISTS editor_usage (
  user_id INTEGER PRIMARY KEY,
  bytes INTEGER NOT NULL DEFAULT 0
);

CREATE TRIGGER IF NOT EXISTS trg_editor_blobs_usage_ins AFTER INSERT ON editor_blobs BEGIN
  INSERT OR IGNORE INTO editor_usage (user_id, bytes) VALUES (NEW.user_id, 0);
  UPDATE editor_usage SET bytes = bytes + NEW.size WHERE user_id = NEW.user_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_editor_blobs_usage_del AFTER DELETE ON editor_blobs BEGIN
  UPDATE editor_usage SET bytes = MAX(0, bytes - OLD.size) WHERE user_id = OLD.user_id;
END;

-- 保存版本：清单哈希 + 引用的全部文件哈希（JSON 数组）
CREATE TABLE IF NOT EXISTS editor_saves (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  file_key TEXT NOT NULL,
  name TEXT NOT NULL,
  manifest TEXT NOT NULL,
  blobs TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_editor_saves_user_time ON editor_saves(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_editor_saves_user_file ON editor_saves(user_id, file_key, created_at);
