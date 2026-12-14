-- 0001_init.sql — osu-sound-library D1 初始 schema
-- 来源：server/db.mjs 的全部 CREATE TABLE / CREATE INDEX / ALTER TABLE，
-- 新库直接建「迁移后最终形态」（各 ALTER 补列已合并进 CREATE）。
-- 与原库的差异仅在于：列顺序不同、无迁移过程；表名/列名/默认值/约束完全一致。
-- comments.parent_id 故意不加外键（父评论硬删后回复悬空，前端按顶层渲染）——沿用原设计。

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  osu_id INTEGER UNIQUE,
  username TEXT,
  avatar TEXT,
  profile_url TEXT,
  country TEXT,
  pp REAL,
  accuracy REAL,
  rank INTEGER,
  bio TEXT DEFAULT '',
  is_system_user INTEGER DEFAULT 0,
  role TEXT DEFAULT 'user',
  status TEXT DEFAULT 'normal',
  status_reason TEXT DEFAULT '',
  status_by INTEGER,
  status_at TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now')),
  expires_at TEXT
);

CREATE TABLE IF NOT EXISTS libraries (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  library_name TEXT,
  cover_image TEXT DEFAULT '',
  visibility TEXT DEFAULT 'public',
  tags TEXT DEFAULT '',
  is_system INTEGER DEFAULT 0,
  scan_mtime TEXT DEFAULT '',
  source_type TEXT DEFAULT 'original',
  original_creator TEXT DEFAULT '',
  original_creator_id INTEGER,
  source_url TEXT DEFAULT '',
  license_info TEXT DEFAULT '',
  verification_status TEXT DEFAULT 'verified',
  version TEXT DEFAULT '1.0',
  status TEXT DEFAULT 'visible',
  featured INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS library_files (
  id INTEGER PRIMARY KEY,
  library_id INTEGER REFERENCES libraries(id) ON DELETE CASCADE,
  filename TEXT,
  path TEXT,
  category TEXT,
  format TEXT,
  size INTEGER,
  duration REAL
);
CREATE INDEX IF NOT EXISTS idx_library_files_lib ON library_files(library_id);

CREATE TABLE IF NOT EXISTS beatmap_recommendations (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  beatmapset_id INTEGER,
  beatmap_id INTEGER,
  title TEXT,
  artist TEXT,
  mapper TEXT,
  difficulty TEXT,
  background TEXT,
  preview_url TEXT,
  bpm REAL,
  stars REAL,
  osu_url TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS library_versions (
  id INTEGER PRIMARY KEY,
  library_id INTEGER REFERENCES libraries(id) ON DELETE CASCADE,
  version TEXT,
  notes TEXT DEFAULT '',
  file_changes TEXT DEFAULT '[]',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_library_versions_lib ON library_versions(library_id);

CREATE TABLE IF NOT EXISTS favorites (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT,
  target_id TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(user_id, target_type, target_id)
);

CREATE TABLE IF NOT EXISTS ratings (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  library_id INTEGER REFERENCES libraries(id) ON DELETE CASCADE,
  score INTEGER CHECK (score BETWEEN 1 AND 5),
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(user_id, library_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  library_id INTEGER REFERENCES libraries(id) ON DELETE CASCADE,
  parent_id INTEGER,
  content TEXT,
  status TEXT DEFAULT 'visible',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_comments_lib ON comments(library_id);

CREATE TABLE IF NOT EXISTS follows (
  id INTEGER PRIMARY KEY,
  follower_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  followee_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(follower_id, followee_id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  type TEXT,
  payload TEXT DEFAULT '{}',
  read_at TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, read_at);

CREATE TABLE IF NOT EXISTS library_tags (
  library_id INTEGER REFERENCES libraries(id) ON DELETE CASCADE,
  tag TEXT,
  PRIMARY KEY(library_id, tag)
);

CREATE TABLE IF NOT EXISTS file_tags (
  id INTEGER PRIMARY KEY,
  library_id INTEGER REFERENCES libraries(id) ON DELETE CASCADE,
  path TEXT,
  tag TEXT,
  UNIQUE(library_id, path, tag)
);

CREATE TABLE IF NOT EXISTS file_stats (
  library_id INTEGER,
  path TEXT,
  plays INTEGER DEFAULT 0,
  downloads INTEGER DEFAULT 0,
  PRIMARY KEY(library_id, path)
);

CREATE TABLE IF NOT EXISTS library_stats (
  library_id INTEGER PRIMARY KEY,
  downloads INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sound_boards (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  name TEXT,
  mapping TEXT DEFAULT '{}',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS admin_actions (
  id INTEGER PRIMARY KEY,
  actor_id INTEGER,
  actor_name TEXT DEFAULT '',
  action TEXT,
  target TEXT DEFAULT '',
  detail TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_admin_actions_time ON admin_actions(created_at DESC);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  target_type TEXT,
  target_id TEXT,
  reporter_id INTEGER,
  kind TEXT,
  description TEXT DEFAULT '',
  status TEXT DEFAULT 'open',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- ── 种子：系统用户 Lasse + 官方默认音效库（与 db.mjs 启动种子语义一致，幂等）──
INSERT INTO users (osu_id, username, avatar, profile_url, is_system_user)
VALUES (896613, 'Lasse', 'https://a.ppy.sh/896613', 'https://osu.ppy.sh/users/896613', 1)
ON CONFLICT(osu_id) DO UPDATE SET
  username = 'Lasse', avatar = excluded.avatar,
  profile_url = excluded.profile_url, is_system_user = 1;

INSERT INTO libraries (owner_id, library_name, visibility, is_system,
  source_type, verification_status, version)
SELECT id, 'Official Default Library', 'public', 1, 'original', 'verified', '1.0'
FROM users WHERE osu_id = 896613
AND NOT EXISTS (SELECT 1 FROM libraries WHERE is_system = 1);
