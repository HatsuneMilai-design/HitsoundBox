-- 七天编辑器发送快照；运行时由 editor schema v2 幂等创建，不改旧保存内容。
-- 发送者blob继续计入发送者容量；源保存删除不级联删除传输快照或pin。
CREATE TABLE IF NOT EXISTS editor_transfers (
  id TEXT PRIMARY KEY, sender_id INTEGER NOT NULL, recipient_id INTEGER NOT NULL, recipient_osu_id INTEGER NOT NULL,
  sender_osu_id INTEGER NOT NULL, sender_username TEXT NOT NULL, sender_avatar TEXT NOT NULL,
  source_save_id TEXT NOT NULL, file_key TEXT NOT NULL, name TEXT NOT NULL,
  manifest TEXT NOT NULL, blobs TEXT NOT NULL, size INTEGER NOT NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','accepted','completed','rejected','expired')),
  settled_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_editor_transfers_inbox ON editor_transfers(recipient_id,status,expires_at,created_at);
CREATE INDEX IF NOT EXISTS idx_editor_transfers_sender ON editor_transfers(sender_id,status);
CREATE INDEX IF NOT EXISTS idx_editor_transfers_expiry ON editor_transfers(status,expires_at);
CREATE INDEX IF NOT EXISTS idx_editor_transfers_settled ON editor_transfers(status,settled_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_editor_transfers_active_snapshot ON editor_transfers(sender_id,recipient_id,manifest)
  WHERE status IN ('pending','accepted');
CREATE TABLE IF NOT EXISTS editor_transfer_blobs (
  transfer_id TEXT NOT NULL, user_id INTEGER NOT NULL, sha256 TEXT NOT NULL,
  PRIMARY KEY(transfer_id,sha256)
);
CREATE INDEX IF NOT EXISTS idx_editor_transfer_blob_owner ON editor_transfer_blobs(user_id,sha256);
CREATE INDEX IF NOT EXISTS idx_editor_recipients_name ON users(username COLLATE NOCASE);
