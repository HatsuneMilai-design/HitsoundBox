-- Compatible with databases initialized by the Worker.
CREATE TABLE IF NOT EXISTS live_rooms (
    code TEXT PRIMARY KEY,
    host_user_id INTEGER NOT NULL,
    host_osu_id INTEGER NOT NULL,
    host_username TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
CREATE INDEX IF NOT EXISTS idx_live_rooms_host ON live_rooms(host_user_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_live_rooms_expires ON live_rooms(status, expires_at);
CREATE TABLE IF NOT EXISTS live_room_blobs (
    room_code TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (room_code, sha256)
  );
CREATE TABLE IF NOT EXISTS live_blob_writes (
    room_code TEXT NOT NULL, sha256 TEXT NOT NULL, object_key TEXT PRIMARY KEY,
    size INTEGER NOT NULL, content_type TEXT NOT NULL, created_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','ready','cleanup')), UNIQUE(room_code,sha256));
CREATE INDEX IF NOT EXISTS idx_live_writes_cleanup ON live_blob_writes(state,created_at);
CREATE VIEW IF NOT EXISTS live_blob_inventory AS
     SELECT room_code,sha256,size,content_type,created_at,'live/'||room_code||'/'||sha256 AS object_key,'legacy' AS state FROM live_room_blobs
     UNION ALL SELECT room_code,sha256,size,content_type,created_at,object_key,state FROM live_blob_writes;
CREATE TABLE IF NOT EXISTS live_blob_sweep (id INTEGER PRIMARY KEY CHECK(id=1), cursor TEXT);
