-- 0018_changelog_broadcasts.sql — 网站更新日志全员推送去重记录表
-- 首次初始化将历史已有条目记为 seeded=1，避免老日志刷屏；
-- 之后每次部署新增的更新日志条目自动向全部非系统用户写入 type='changelog' 通知并登记到此表。

CREATE TABLE IF NOT EXISTS changelog_broadcasts (
  entry_id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT '',
  entry_date TEXT,
  seeded INTEGER NOT NULL DEFAULT 0,
  broadcasted_at TEXT NOT NULL DEFAULT (datetime('now'))
);
