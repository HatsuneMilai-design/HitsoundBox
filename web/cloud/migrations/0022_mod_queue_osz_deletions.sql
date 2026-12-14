CREATE TABLE IF NOT EXISTS mod_queue_osz_deletions (
      object_key TEXT PRIMARY KEY,
      attempted_at INTEGER NOT NULL DEFAULT 0
    );
CREATE TRIGGER IF NOT EXISTS trg_mq_osz_after_delete AFTER DELETE ON mod_queue_submissions
    WHEN OLD.osz_r2_key IS NOT NULL
    BEGIN
      INSERT OR IGNORE INTO mod_queue_osz_deletions(object_key) VALUES(OLD.osz_r2_key);
    END;
CREATE TRIGGER IF NOT EXISTS trg_mq_osz_after_detach AFTER UPDATE OF osz_r2_key ON mod_queue_submissions
    WHEN OLD.osz_r2_key IS NOT NULL AND NEW.osz_r2_key IS NULL
    BEGIN
      INSERT OR IGNORE INTO mod_queue_osz_deletions(object_key) VALUES(OLD.osz_r2_key);
    END;
CREATE INDEX IF NOT EXISTS idx_mq_osz_delete_retry ON mod_queue_osz_deletions(attempted_at, object_key);
