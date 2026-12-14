-- 不可变版本的独立清单。列由 ensureRevisionSchema 幂等补齐，避免本地运行时已补列后迁移重复 ALTER。
CREATE TABLE IF NOT EXISTS library_revisions (
  id TEXT PRIMARY KEY,library_id INTEGER NOT NULL,version TEXT NOT NULL,notes TEXT NOT NULL,
  prefix TEXT NOT NULL,state TEXT NOT NULL,created_by INTEGER NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  rejected_at TEXT,
  base_prefix TEXT,base_version TEXT NOT NULL,file_count INTEGER NOT NULL DEFAULT 0,total_size INTEGER NOT NULL DEFAULT 0,
  diff TEXT NOT NULL DEFAULT '{}',decision_nonce TEXT,version_row_id INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_library_revision_active ON library_revisions(library_id) WHERE state IN ('staging','pending');
CREATE INDEX IF NOT EXISTS idx_library_revision_history ON library_revisions(library_id,state,version,created_at);
CREATE INDEX IF NOT EXISTS idx_library_revision_cleanup ON library_revisions(state,created_at);
CREATE TABLE IF NOT EXISTS library_revision_files (
  revision_id TEXT NOT NULL,filename TEXT NOT NULL,path TEXT NOT NULL,category TEXT NOT NULL,
  format TEXT NOT NULL,size INTEGER NOT NULL,duration REAL,PRIMARY KEY(revision_id,path)
);
