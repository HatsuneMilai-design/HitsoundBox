-- 收藏谱面拥有独立快照；首次收藏/列表/删除推荐也会安全地幂等建表，无需手工线上迁移。
CREATE TABLE IF NOT EXISTS favorite_beatmap_snapshots (
  favorite_id INTEGER PRIMARY KEY REFERENCES favorites(id) ON DELETE CASCADE,
  beatmapset_id INTEGER NOT NULL,
  beatmap_id INTEGER,
  title TEXT,
  artist TEXT,
  mapper TEXT,
  difficulty TEXT,
  background TEXT,
  preview_url TEXT,
  bpm REAL,
  stars REAL,
  osu_url TEXT
);
CREATE INDEX IF NOT EXISTS idx_recommendations_set_id ON beatmap_recommendations(beatmapset_id, id);
