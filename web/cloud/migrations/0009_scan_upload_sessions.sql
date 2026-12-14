-- 账号扫描暂存与持久写入预算；运行时与本地迁移幂等。
CREATE TABLE IF NOT EXISTS scan_upload_sessions (
    upload_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, raw_key TEXT NOT NULL DEFAULT '',
    raw_bytes INTEGER NOT NULL DEFAULT 0 CHECK(raw_bytes>=0), multipart_key TEXT NOT NULL DEFAULT '',
    reserved_bytes INTEGER NOT NULL DEFAULT 0 CHECK(reserved_bytes>=0),
    promotion_bytes INTEGER NOT NULL DEFAULT 0 CHECK(promotion_bytes>=0),
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL,
    lock_token TEXT NOT NULL, lease_until INTEGER NOT NULL
  );
CREATE INDEX IF NOT EXISTS idx_scan_user ON scan_upload_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_scan_multipart ON scan_upload_sessions(multipart_key);
CREATE INDEX IF NOT EXISTS idx_scan_raw_key ON scan_upload_sessions(raw_key);
CREATE INDEX IF NOT EXISTS idx_scan_state_expiry ON scan_upload_sessions(state, expires_at);
CREATE INDEX IF NOT EXISTS idx_scan_state_lease ON scan_upload_sessions(state, lease_until);
CREATE TABLE IF NOT EXISTS storage_write_reservations (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, bytes INTEGER NOT NULL CHECK(bytes>=0),
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  );
CREATE INDEX IF NOT EXISTS idx_storage_write_user ON storage_write_reservations(user_id);
CREATE INDEX IF NOT EXISTS idx_storage_write_expiry ON storage_write_reservations(expires_at);