import type { Env } from './env';
import { ensureSchemaOnce } from './schemaOnce';
import * as review from './eventReviews';

export async function ensureNewcomerEventSchema(db: D1Database) {
  await ensureSchemaOnce(db, 'newcomer_event', 1, [
    `CREATE TABLE IF NOT EXISTS newcomer_event_config (
      id INTEGER PRIMARY KEY CHECK (id = 1), title TEXT NOT NULL DEFAULT 'osu! 新人地图审核投稿活动',
      description TEXT NOT NULL DEFAULT '', qq_group TEXT NOT NULL DEFAULT '', qq_group_note TEXT NOT NULL DEFAULT '',
      is_open INTEGER NOT NULL DEFAULT 1, deadline_at INTEGER, max_per_user INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL, updated_by INTEGER)`,
    `INSERT OR IGNORE INTO newcomer_event_config (id, updated_at) VALUES (1, unixepoch() * 1000)`,
    `CREATE TABLE IF NOT EXISTS newcomer_event_reviewers (
      osu_id INTEGER PRIMARY KEY, added_by INTEGER, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS newcomer_event_submissions (
      id TEXT PRIMARY KEY, submitter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      qq_number TEXT NOT NULL, source_type TEXT NOT NULL CHECK(source_type IN ('link','osz')),
      osu_url TEXT, beatmapset_id INTEGER, beatmap_id INTEGER, title TEXT, artist TEXT, mapper TEXT,
      difficulty TEXT, difficulty_count INTEGER NOT NULL DEFAULT 1, stars REAL, bpm REAL, background TEXT, preview_url TEXT,
      osz_r2_key TEXT, osz_filename TEXT, osz_size INTEGER, osz_expires_at INTEGER, osz_expired INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '', review_note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
      reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL, reviewed_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
    'CREATE INDEX IF NOT EXISTS idx_newcomer_status ON newcomer_event_submissions(status, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_newcomer_submitter ON newcomer_event_submissions(submitter_id, status)',
    'CREATE INDEX IF NOT EXISTS idx_newcomer_expiry ON newcomer_event_submissions(osz_expires_at) WHERE osz_r2_key IS NOT NULL',
  ]);
}

// Older installations create the singleton lazily on first use.
async function legacy(request: Request, env: Env, run: (request: Request, env: Env, postId: string) => Promise<Response>) {
  await ensureNewcomerEventSchema(env.DB);
  return run(request, env, 'newcomer-event');
}

export { cleanupExpiredEventReviewOsz as cleanupExpiredNewcomerEventOsz } from './eventReviews';

export const apiNewcomerEventGet = (request: Request, env: Env) =>
  legacy(request, env, review.apiEventReviewGet);

export const apiNewcomerEventConfigPut = (request: Request, env: Env) =>
  legacy(request, env, review.apiEventReviewConfigPut);

export const apiNewcomerEventReviewerAdd = (request: Request, env: Env) =>
  legacy(request, env, review.apiEventReviewReviewerAdd);

export const apiNewcomerEventReviewerPatch = (request: Request, env: Env, osuId: string) =>
  legacy(request, env, (req, e, postId) => review.apiEventReviewReviewerPatch(req, e, postId, osuId));

export const apiNewcomerEventReviewerDelete = (request: Request, env: Env, osuId: string) =>
  legacy(request, env, (req, e, postId) => review.apiEventReviewReviewerDelete(req, e, postId, osuId));

export const apiNewcomerEventSubmit = (request: Request, env: Env, fetchImpl: typeof fetch = fetch) =>
  legacy(request, env, (req, e, postId) => review.apiEventReviewSubmit(req, e, postId, fetchImpl));

export const apiNewcomerEventSubmissionPatch = (request: Request, env: Env, id: string) =>
  legacy(request, env, (req, e, postId) => review.apiEventReviewSubmissionPatch(req, e, postId, id));

export const apiNewcomerEventSubmissionDelete = (request: Request, env: Env, id: string) =>
  legacy(request, env, (req, e, postId) => review.apiEventReviewSubmissionDelete(req, e, postId, id));

export const apiNewcomerEventSubmissionOszGet = (request: Request, env: Env, id: string) =>
  legacy(request, env, (req, e, postId) => review.apiEventReviewSubmissionOszGet(req, e, postId, id));
