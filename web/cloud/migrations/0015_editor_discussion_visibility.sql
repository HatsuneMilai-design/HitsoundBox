-- Persistent, global official-set visibility and stable discussion identities.
CREATE TABLE IF NOT EXISTS editor_bookmark_shares (
    id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL, owner_osu_id INTEGER NOT NULL,
    file_key TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(owner_id,file_key)
  );
CREATE TABLE IF NOT EXISTS editor_discussion_policies (
    beatmapset_id INTEGER PRIMARY KEY, uploader_osu_id INTEGER NOT NULL, beatmap_ids TEXT NOT NULL,
    verified_at INTEGER NOT NULL, visibility TEXT NOT NULL DEFAULT 'public' CHECK(visibility IN ('public','private')),
    updated_at INTEGER NOT NULL
  );
CREATE TABLE IF NOT EXISTS editor_discussion_beatmap_sets (
    beatmap_id INTEGER PRIMARY KEY, beatmapset_id INTEGER NOT NULL
  );
CREATE TABLE IF NOT EXISTS editor_discussion_identities (
    share_id TEXT PRIMARY KEY, beatmapset_id INTEGER NOT NULL, beatmap_id INTEGER NOT NULL, verified_at INTEGER NOT NULL
  );
CREATE INDEX IF NOT EXISTS idx_editor_discussion_identity_set ON editor_discussion_identities(beatmapset_id);
DROP TRIGGER IF EXISTS trg_editor_bookmarks_file_delete;
CREATE TRIGGER trg_editor_bookmarks_file_delete AFTER DELETE ON editor_saves
WHEN NOT EXISTS(SELECT 1 FROM editor_saves WHERE user_id=OLD.user_id AND file_key=OLD.file_key)
BEGIN
 DELETE FROM editor_bookmark_scopes WHERE owner_id=OLD.user_id AND file_key=OLD.file_key;
END;
