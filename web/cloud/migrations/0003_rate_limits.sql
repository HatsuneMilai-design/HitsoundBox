-- 0003_rate_limits.sql — 写操作限流计数（2026-10-08 安全自检 M1）。
--
-- Worker 首次使用时会自建本表（rateLimit.ts，CREATE TABLE IF NOT EXISTS），本文件只为结构留档 / 新环境初始化。
-- k = '<桶>:<主体>'（桶 write|content|play；主体 u:<userId> 或 ip:<ip>）；w = 分钟窗口序号；n = 本窗口计数。

CREATE TABLE IF NOT EXISTS rate_limits (
  k TEXT NOT NULL,
  w INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (k, w)
);
