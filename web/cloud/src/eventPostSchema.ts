import { ensureSchemaOnce, readSchemaVersion } from './schemaOnce';

const schema = [
  `CREATE TABLE IF NOT EXISTS event_posts (
  id TEXT PRIMARY KEY, author_id INTEGER NOT NULL REFERENCES users(id), title TEXT NOT NULL, body TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('announcement','event','guide','news')),
  feature_type TEXT NOT NULL CHECK(feature_type IN ('none','beatmap_review')),
  pinned INTEGER NOT NULL DEFAULT 0, pin_order INTEGER NOT NULL DEFAULT 0, cover_image TEXT,
  published_at INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  edit_token TEXT, deleting INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS event_post_comments (
  id TEXT PRIMARY KEY, post_id TEXT NOT NULL REFERENCES event_posts(id), parent_id TEXT REFERENCES event_post_comments(id),
  author_id INTEGER NOT NULL REFERENCES users(id), body TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS event_media (
  id TEXT PRIMARY KEY, r2_key TEXT NOT NULL UNIQUE, content_type TEXT NOT NULL, size INTEGER NOT NULL,
  uploaded_by INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS event_review_configs (
      post_id TEXT PRIMARY KEY REFERENCES event_posts(id), title TEXT NOT NULL DEFAULT 'osu! 新人地图审核投稿活动',
      description TEXT NOT NULL DEFAULT '', qq_group TEXT NOT NULL DEFAULT '', qq_group_note TEXT NOT NULL DEFAULT '',
      is_open INTEGER NOT NULL DEFAULT 1, require_qq INTEGER NOT NULL DEFAULT 1, deadline_at INTEGER, max_per_user INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL, updated_by INTEGER)`,
  `CREATE TABLE IF NOT EXISTS event_review_reviewers (
      post_id TEXT NOT NULL REFERENCES event_posts(id), osu_id INTEGER NOT NULL, added_by INTEGER, created_at INTEGER NOT NULL, PRIMARY KEY(post_id, osu_id))`,
  `CREATE TABLE IF NOT EXISTS event_review_submissions (
      id TEXT PRIMARY KEY, post_id TEXT NOT NULL REFERENCES event_posts(id), withdrawing INTEGER NOT NULL DEFAULT 0,
      submitter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      qq_number TEXT NOT NULL, source_type TEXT NOT NULL CHECK(source_type IN ('link','osz')),
      osu_url TEXT, beatmapset_id INTEGER, beatmap_id INTEGER, title TEXT, artist TEXT, mapper TEXT,
      difficulty TEXT, difficulty_count INTEGER NOT NULL DEFAULT 1, stars REAL, bpm REAL, background TEXT, preview_url TEXT,
      osz_r2_key TEXT, osz_filename TEXT, osz_size INTEGER, osz_expires_at INTEGER, osz_expired INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '', review_note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
      reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL, reviewed_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_event_feed ON event_posts(pinned DESC,pin_order DESC,published_at DESC,id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_event_comments ON event_post_comments(post_id,created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_event_submissions ON event_review_submissions(post_id,submitter_id,status)`,
  `CREATE INDEX IF NOT EXISTS idx_event_osz_expiry ON event_review_submissions(osz_expires_at) WHERE osz_r2_key IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS event_review_submission_notes (
  submission_id TEXT NOT NULL REFERENCES event_review_submissions(id) ON DELETE CASCADE,
  reviewer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL,
  PRIMARY KEY(submission_id, reviewer_id))`,
  `CREATE INDEX IF NOT EXISTS idx_event_submission_notes ON event_review_submission_notes(submission_id, updated_at DESC)`,
  `INSERT OR IGNORE INTO event_review_submission_notes(submission_id, reviewer_id, note, updated_at)
  SELECT id, reviewed_by, review_note, COALESCE(reviewed_at, updated_at)
  FROM event_review_submissions WHERE reviewed_by IS NOT NULL AND TRIM(review_note) <> ''`,
];

const migrateLegacy = [
  `INSERT INTO event_posts(id,author_id,title,body,category,feature_type,pinned,pin_order,published_at,created_at,updated_at)
  SELECT 'newcomer-event', COALESCE((SELECT id FROM users WHERE id=c.updated_by),
    (SELECT id FROM users WHERE role IN ('admin','superadmin') ORDER BY id LIMIT 1), (SELECT MIN(id) FROM users)),
    title,description,'event','beatmap_review',1,100,updated_at,updated_at,updated_at
  FROM newcomer_event_config c WHERE id=1 AND EXISTS (SELECT 1 FROM users) AND NOT EXISTS (SELECT 1 FROM schema_meta WHERE key='event_posts_legacy_migrated' AND v>=1)`,
  `INSERT INTO event_review_configs(post_id, title, description, qq_group, qq_group_note, is_open, deadline_at, max_per_user, updated_at, updated_by)
  SELECT 'newcomer-event', title, description, qq_group, qq_group_note, is_open, deadline_at, max_per_user, updated_at, updated_by
  FROM newcomer_event_config WHERE EXISTS (SELECT 1 FROM event_posts WHERE id='newcomer-event') AND NOT EXISTS (SELECT 1 FROM schema_meta WHERE key='event_posts_legacy_migrated' AND v>=1)`,
  `INSERT INTO event_review_reviewers(post_id, osu_id, added_by, created_at)
  SELECT 'newcomer-event', osu_id, added_by, created_at
  FROM newcomer_event_reviewers WHERE EXISTS (SELECT 1 FROM event_posts WHERE id='newcomer-event') AND NOT EXISTS (SELECT 1 FROM schema_meta WHERE key='event_posts_legacy_migrated' AND v>=1)`,
  `INSERT INTO event_review_submissions(post_id, id, submitter_id, qq_number, source_type, osu_url, beatmapset_id, beatmap_id, title, artist, mapper, difficulty, difficulty_count, stars, bpm, background, preview_url, osz_r2_key, osz_filename, osz_size, osz_expires_at, osz_expired, note, review_note, status, reviewed_by, reviewed_at, created_at, updated_at)
  SELECT 'newcomer-event', id, submitter_id, qq_number, source_type, osu_url, beatmapset_id, beatmap_id, title, artist, mapper, difficulty, difficulty_count, stars, bpm, background, preview_url, osz_r2_key, osz_filename, osz_size, osz_expires_at, osz_expired, note, review_note, status, reviewed_by, reviewed_at, created_at, updated_at
  FROM newcomer_event_submissions WHERE EXISTS (SELECT 1 FROM event_posts WHERE id='newcomer-event') AND NOT EXISTS (SELECT 1 FROM schema_meta WHERE key='event_posts_legacy_migrated' AND v>=1)`,
  `INSERT OR IGNORE INTO event_review_submission_notes(submission_id,reviewer_id,note,updated_at)
  SELECT id,reviewed_by,review_note,COALESCE(reviewed_at,updated_at) FROM event_review_submissions
  WHERE post_id='newcomer-event' AND reviewed_by IS NOT NULL AND TRIM(review_note)<>'' AND EXISTS (SELECT 1 FROM event_posts WHERE id='newcomer-event') AND NOT EXISTS (SELECT 1 FROM schema_meta WHERE key='event_posts_legacy_migrated' AND v>=1)`,
  `DELETE FROM newcomer_event_submissions WHERE EXISTS (SELECT 1 FROM event_posts WHERE id='newcomer-event') AND NOT EXISTS (SELECT 1 FROM schema_meta WHERE key='event_posts_legacy_migrated' AND v>=1)`,
  `INSERT INTO schema_meta(key,v) SELECT 'event_posts_legacy_migrated',1 WHERE EXISTS (SELECT 1 FROM event_posts WHERE id='newcomer-event') AND NOT EXISTS (SELECT 1 FROM schema_meta WHERE key='event_posts_legacy_migrated' AND v>=1) ON CONFLICT(key) DO UPDATE SET v=1`,
];

export async function ensureEventPostsSchema(db: D1Database) {
  await ensureSchemaOnce(db, 'event_posts', 2, schema);
  // Keep the v2 backfill a one-time step. Upgrade both fresh and existing tables in place.
  try {
    await ensureSchemaOnce(db, 'event_posts', 3, [
      "ALTER TABLE event_review_submission_notes ADD COLUMN vote TEXT NOT NULL DEFAULT 'comment' CHECK(vote IN ('comment','approve','reject'))",
    ]);
  } catch (error) {
    if (!/duplicate column name: vote\b/i.test(String(error))) throw error;
    await ensureSchemaOnce(db, 'event_posts', 3, []);
  }
  try {
    await ensureSchemaOnce(db, 'event_posts', 4, [
      "ALTER TABLE event_review_reviewers ADD COLUMN role TEXT NOT NULL DEFAULT 'reviewer' CHECK(role IN ('reviewer','lead'))",
    ]);
  } catch (error) {
    if (!/duplicate column name: role\b/i.test(String(error))) throw error;
    await ensureSchemaOnce(db, 'event_posts', 4, []);
  }
  try {
    await ensureSchemaOnce(db, 'event_posts', 5, [
      'ALTER TABLE event_review_configs ADD COLUMN require_qq INTEGER NOT NULL DEFAULT 1',
    ]);
  } catch (error) {
    if (!/duplicate column name: require_qq\b/i.test(String(error))) throw error;
    await ensureSchemaOnce(db, 'event_posts', 5, []);
  }
  const addV6Column = async (col: string, sql: string) => {
    try {
      await db.prepare(sql).run();
    } catch (error) {
      if (!new RegExp(`duplicate column name: ${col}\\b`, 'i').test(String(error))) throw error;
    }
  };
  const hasConfigs = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='event_review_configs'").first();
  const hasSubs = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='event_review_submissions'").first();
  if (hasConfigs && hasSubs && ((await readSchemaVersion(db, 'event_posts')) ?? 0) < 6) {
    await addV6Column('form_schema_json', 'ALTER TABLE event_review_configs ADD COLUMN form_schema_json TEXT');
    await addV6Column('submission_kind', "ALTER TABLE event_review_submissions ADD COLUMN submission_kind TEXT NOT NULL DEFAULT 'beatmap'");
    await addV6Column('form_answers_json', 'ALTER TABLE event_review_submissions ADD COLUMN form_answers_json TEXT');
    await ensureSchemaOnce(db, 'event_posts', 6, []);
  }
  await ensureSchemaOnce(db, 'event_review_pagination', 1, [
    `CREATE INDEX IF NOT EXISTS idx_event_review_page ON event_review_submissions(post_id,withdrawing,created_at DESC,id DESC)`,
  ]);
  if ((await readSchemaVersion(db, 'event_posts_legacy_migrated') ?? 0) >= 1) return;
  const legacy = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='newcomer_event_config'").first();
  if (!legacy || !await db.prepare('SELECT 1 FROM newcomer_event_config WHERE id=1 LIMIT 1').first() ||
      !await db.prepare('SELECT 1 FROM users LIMIT 1').first()) return;
  await db.batch(migrateLegacy.map(sql => db.prepare(sql)));
}
