CREATE TABLE IF NOT EXISTS changelog_overrides (
  entry_id TEXT PRIMARY KEY,
  deleted INTEGER NOT NULL DEFAULT 0,
  entry_json TEXT,
  updated_by INTEGER,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
