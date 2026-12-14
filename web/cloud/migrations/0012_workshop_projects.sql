-- Dedicated private workshop projects share editor blob usage/reservations and account locks.
CREATE TABLE IF NOT EXISTS workshop_projects (
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, name TEXT NOT NULL, manifest TEXT NOT NULL,
  blobs TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workshop_projects_owner ON workshop_projects(user_id,created_at,id);
CREATE TABLE IF NOT EXISTS workshop_project_blobs (
  project_id TEXT NOT NULL, user_id INTEGER NOT NULL, sha256 TEXT NOT NULL,
  PRIMARY KEY(project_id,sha256)
);
CREATE INDEX IF NOT EXISTS idx_workshop_project_blob_owner ON workshop_project_blobs(user_id,sha256);
