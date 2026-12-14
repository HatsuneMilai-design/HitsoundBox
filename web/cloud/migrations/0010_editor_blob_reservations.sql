-- 编辑器内容寻址上传、原子预算和引用／GC锁；无用户级联。
CREATE TABLE IF NOT EXISTS editor_blob_reservations (
    user_id INTEGER NOT NULL, sha256 TEXT NOT NULL, token TEXT NOT NULL UNIQUE,
    size INTEGER NOT NULL CHECK(size>=0), object_key TEXT NOT NULL,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'writing',
    lock_token TEXT NOT NULL DEFAULT '', lease_until INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(user_id,sha256)
  );
CREATE INDEX IF NOT EXISTS idx_editor_reservation_expiry ON editor_blob_reservations(state,expires_at);
CREATE INDEX IF NOT EXISTS idx_editor_reservation_lease ON editor_blob_reservations(state,lease_until);
CREATE TABLE IF NOT EXISTS editor_blob_objects (
    user_id INTEGER NOT NULL, sha256 TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE,
    PRIMARY KEY(user_id,sha256)
  );
CREATE TABLE IF NOT EXISTS editor_blob_cleanup (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, size INTEGER NOT NULL CHECK(size>=0),
    object_key TEXT NOT NULL UNIQUE, lease_until INTEGER NOT NULL DEFAULT 0
  );
CREATE INDEX IF NOT EXISTS idx_editor_cleanup_user ON editor_blob_cleanup(user_id);
CREATE INDEX IF NOT EXISTS idx_editor_cleanup_lease ON editor_blob_cleanup(lease_until);
CREATE TABLE IF NOT EXISTS editor_account_locks (
    user_id INTEGER PRIMARY KEY, token TEXT NOT NULL, lease_until INTEGER NOT NULL
  );
CREATE TABLE IF NOT EXISTS editor_blob_deletions (
    user_id INTEGER NOT NULL, sha256 TEXT NOT NULL, object_key TEXT NOT NULL,
    token TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(user_id,sha256)
  );
CREATE INDEX IF NOT EXISTS idx_editor_deletion_time ON editor_blob_deletions(created_at);