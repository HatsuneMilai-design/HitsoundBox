-- 分片上传账号绑定、原子配额预留与未完成任务回收。
-- user_id 故意不声明用户级联：恢复 users 不能丢失尚未清理的 R2 multipart 账本。
CREATE TABLE IF NOT EXISTS multipart_upload_sessions (
  key TEXT PRIMARY KEY,
  upload_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  declared_size INTEGER NOT NULL CHECK(declared_size >= 0),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'active',
  lock_token TEXT NOT NULL DEFAULT '',
  lease_until INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_multipart_user ON multipart_upload_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_multipart_state_expiry ON multipart_upload_sessions(state, expires_at);
CREATE INDEX IF NOT EXISTS idx_multipart_state_lease ON multipart_upload_sessions(state, lease_until);
CREATE TABLE IF NOT EXISTS multipart_upload_parts (
  key TEXT NOT NULL REFERENCES multipart_upload_sessions(key) ON DELETE CASCADE,
  part_number INTEGER NOT NULL,
  size INTEGER NOT NULL,
  etag TEXT NOT NULL,
  PRIMARY KEY(key, part_number)
);
