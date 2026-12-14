-- Cloud bookmark discussions. Runtime editor_bookmarks schema v1 creates this idempotently.
-- Sharing is opt-in per cloud file; public references only resolve while that file exists.
CREATE TABLE IF NOT EXISTS editor_bookmark_shares (
  id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL, owner_osu_id INTEGER NOT NULL,
  file_key TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(owner_id,file_key)
);
CREATE TABLE IF NOT EXISTS editor_bookmark_scopes (
  owner_id INTEGER NOT NULL, file_key TEXT NOT NULL, difficulty_key TEXT NOT NULL,
  initialized_at INTEGER NOT NULL, source_manifest TEXT NOT NULL,
  PRIMARY KEY(owner_id,file_key,difficulty_key)
);
CREATE TABLE IF NOT EXISTS editor_bookmarks (
  id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL, file_key TEXT NOT NULL, difficulty_key TEXT NOT NULL,
  time INTEGER NOT NULL, object_ids TEXT NOT NULL DEFAULT '[]',
  author_id INTEGER NOT NULL, author_osu_id INTEGER NOT NULL, author_name TEXT NOT NULL, author_avatar TEXT NOT NULL,
  created_at INTEGER NOT NULL, UNIQUE(owner_id,file_key,difficulty_key,time),
  FOREIGN KEY(owner_id,file_key,difficulty_key) REFERENCES editor_bookmark_scopes(owner_id,file_key,difficulty_key) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS editor_bookmark_comments (
  id TEXT PRIMARY KEY, bookmark_id TEXT NOT NULL, parent_id TEXT,
  body TEXT NOT NULL, author_id INTEGER NOT NULL, author_osu_id INTEGER NOT NULL,
  author_name TEXT NOT NULL, author_avatar TEXT NOT NULL, created_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY(bookmark_id) REFERENCES editor_bookmarks(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_editor_bookmark_comments_time ON editor_bookmark_comments(bookmark_id,created_at,id);
CREATE INDEX IF NOT EXISTS idx_editor_bookmark_comments_live ON editor_bookmark_comments(bookmark_id,deleted,created_at,id);
CREATE INDEX IF NOT EXISTS idx_editor_bookmark_comments_parent ON editor_bookmark_comments(parent_id);
DROP TRIGGER IF EXISTS trg_editor_bookmarks_file_delete;
CREATE TRIGGER trg_editor_bookmarks_file_delete AFTER DELETE ON editor_saves
  WHEN NOT EXISTS(SELECT 1 FROM editor_saves WHERE user_id=OLD.user_id AND file_key=OLD.file_key)
  BEGIN
    DELETE FROM editor_bookmark_scopes WHERE owner_id=OLD.user_id AND file_key=OLD.file_key;
  END;
