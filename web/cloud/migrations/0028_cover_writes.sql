CREATE TABLE IF NOT EXISTS library_cover_writes (
    candidate TEXT PRIMARY KEY,library_id INTEGER NOT NULL,owner_id INTEGER NOT NULL,old_cover TEXT,
    state TEXT NOT NULL CHECK(state IN ('staging','committed','abandoned')), due INTEGER NOT NULL,
    lease TEXT, lease_until INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_cover_writes_due ON library_cover_writes(due);
CREATE TABLE IF NOT EXISTS library_retired_covers(library_id INTEGER NOT NULL,filename TEXT NOT NULL,PRIMARY KEY(library_id,filename)) WITHOUT ROWID;
