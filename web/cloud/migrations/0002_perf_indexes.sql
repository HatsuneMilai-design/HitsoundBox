-- 0002_perf_indexes.sql — 高频查询补索引（审计 2026-10-03）
--
-- 1. favorites(target_type, target_id)：
--    每个 FavoriteButton 渲染都要 favoriteCount(target)，列表页一次几十次；
--    现有 UNIQUE(user_id, target_type, target_id) 以前缀 user_id 无法服务该查询。
-- 2. ratings(library_id)：
--    listLibraries / 社区页对每一行库都跑 AVG(score)+COUNT 子查询（N+1）。
-- 3. follows(followee_id)：
--    个人主页粉丝数 / 粉丝列表按 followee 过滤；现有 UNIQUE(follower_id, …) 用不上。

CREATE INDEX IF NOT EXISTS idx_favorites_target ON favorites(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_ratings_lib ON ratings(library_id);
CREATE INDEX IF NOT EXISTS idx_follows_followee ON follows(followee_id);
