CREATE TABLE IF NOT EXISTS desktop_auth_requests (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  user_code TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','approved','denied','expired','exchanged')),
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  next_poll_at INTEGER NOT NULL DEFAULT 0,
  session_hash TEXT
);
CREATE INDEX IF NOT EXISTS desktop_auth_expiry ON desktop_auth_requests(expires_at);
