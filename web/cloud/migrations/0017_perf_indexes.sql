-- 0017_perf_indexes.sql — 补齐高频查询缺失索引（全部幂等，可重复执行）。
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_libraries_owner ON libraries(owner_id);
CREATE INDEX IF NOT EXISTS idx_recs_user_bms ON beatmap_recommendations(user_id, beatmapset_id);
CREATE INDEX IF NOT EXISTS idx_sound_boards_user ON sound_boards(user_id);
CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits(w);
CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status, created_at);
CREATE INDEX IF NOT EXISTS idx_reports_dedup ON reports(reporter_id, target_type, target_id, status);
CREATE INDEX IF NOT EXISTS idx_library_tags_tag ON library_tags(tag);
CREATE INDEX IF NOT EXISTS idx_file_tags_tag ON file_tags(tag);
CREATE INDEX IF NOT EXISTS idx_comments_lib_visible ON comments(library_id, status, created_at, id);
CREATE INDEX IF NOT EXISTS idx_ratings_lib_score ON ratings(library_id, score);
