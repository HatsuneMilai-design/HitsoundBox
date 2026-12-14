CREATE INDEX IF NOT EXISTS idx_event_review_page ON event_review_submissions(post_id,withdrawing,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_queue_page ON mod_queue_submissions(queue_user_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_queue_mine_page ON mod_queue_submissions(queue_user_id,submitter_id,created_at DESC,id DESC);
