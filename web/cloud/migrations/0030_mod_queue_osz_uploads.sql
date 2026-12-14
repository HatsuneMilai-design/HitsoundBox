CREATE TABLE IF NOT EXISTS mod_queue_osz_uploads(object_key TEXT PRIMARY KEY,submitter_id INTEGER NOT NULL,size INTEGER NOT NULL,created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_mq_upload_age ON mod_queue_osz_uploads(created_at,object_key);
CREATE INDEX IF NOT EXISTS idx_mq_committed_osz ON mod_queue_submissions(osz_r2_key) WHERE osz_r2_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS mod_queue_osz_sweep(id INTEGER PRIMARY KEY CHECK(id=1),cursor TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS trg_mq_upload_committed AFTER INSERT ON mod_queue_submissions
WHEN NEW.osz_r2_key IS NOT NULL
BEGIN
  DELETE FROM mod_queue_osz_uploads WHERE object_key=NEW.osz_r2_key;
END;
CREATE TRIGGER IF NOT EXISTS trg_mq_upload_reclaimed AFTER DELETE ON mod_queue_osz_uploads
WHEN NOT EXISTS (SELECT 1 FROM mod_queue_submissions WHERE osz_r2_key=OLD.object_key)
BEGIN
  INSERT OR IGNORE INTO mod_queue_osz_deletions(object_key) VALUES(OLD.object_key);
END;
