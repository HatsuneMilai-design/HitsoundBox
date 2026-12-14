CREATE TABLE IF NOT EXISTS event_media_gc(id TEXT PRIMARY KEY,r2_key TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS event_media_write_guard(ok INTEGER CONSTRAINT event_media_available CHECK(ok=1));
CREATE TABLE IF NOT EXISTS event_review_osz_uploads(r2_key TEXT PRIMARY KEY,submitter_id INTEGER NOT NULL,size INTEGER NOT NULL,created_at INTEGER NOT NULL,reclaiming INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_review_osz_pending ON event_review_osz_uploads(reclaiming,created_at);
