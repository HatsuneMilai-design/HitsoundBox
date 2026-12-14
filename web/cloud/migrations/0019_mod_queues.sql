-- 0019_mod_queues.sql — Mod Queue 队列与投稿表（支持 osu! 谱面链接与 .osz 压缩包投稿）

CREATE TABLE IF NOT EXISTS mod_queues (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  is_open INTEGER NOT NULL DEFAULT 0,
  is_listed INTEGER NOT NULL DEFAULT 0,
  submissions_public INTEGER NOT NULL DEFAULT 1,
  max_pending INTEGER NOT NULL DEFAULT 50,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mod_queues_listed
  ON mod_queues(is_listed, is_open, updated_at DESC);

CREATE TABLE IF NOT EXISTS mod_queue_submissions (
  id TEXT PRIMARY KEY,
  queue_user_id INTEGER NOT NULL REFERENCES mod_queues(user_id) ON DELETE CASCADE,
  submitter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL,
  osu_url TEXT,
  beatmapset_id INTEGER,
  beatmap_id INTEGER,
  title TEXT,
  artist TEXT,
  mapper TEXT,
  difficulty TEXT,
  difficulty_count INTEGER NOT NULL DEFAULT 1,
  stars REAL,
  bpm REAL,
  background TEXT,
  preview_url TEXT,
  osz_r2_key TEXT,
  osz_filename TEXT,
  osz_size INTEGER,
  osz_expires_at INTEGER,
  osz_expired INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  owner_note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'unread',
  created_at INTEGER NOT NULL,
  read_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mq_sub_queue_status
  ON mod_queue_submissions(queue_user_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_mq_sub_submitter
  ON mod_queue_submissions(submitter_id, queue_user_id, status);

CREATE INDEX IF NOT EXISTS idx_mq_sub_osz_exp
  ON mod_queue_submissions(osz_expires_at)
  WHERE osz_r2_key IS NOT NULL;
