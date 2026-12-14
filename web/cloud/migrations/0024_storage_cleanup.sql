CREATE TABLE IF NOT EXISTS library_cleanup_leases (
  library_id INTEGER PRIMARY KEY, token TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS editor_orphan_sweep (
  id INTEGER PRIMARY KEY CHECK(id=1), last_user INTEGER NOT NULL, last_sha TEXT NOT NULL
);
INSERT OR IGNORE INTO editor_orphan_sweep(id,last_user,last_sha) VALUES(1,-1,'');
