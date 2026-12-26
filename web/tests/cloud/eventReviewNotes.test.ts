import { afterEach, expect, it } from 'vitest';
import { createSession } from '../../cloud/src/db';
import { ensureEventPostsSchema } from '../../cloud/src/eventPostSchema';
import { eventPostsRoute } from '../../cloud/src/eventPosts';
import { securityDbFixture } from './securityDbFixture';

const fixtures: ReturnType<typeof securityDbFixture>[] = [];
function database() {
  const f = securityDbFixture();
  fixtures.push(f);
  return f;
}
afterEach(() => { while (fixtures.length) fixtures.pop()!.sqlite.close(); });

async function setup() {
  const f = database();
  await ensureEventPostsSchema(f.db);
  f.sqlite.exec(`
    INSERT INTO users(id,osu_id,username,role) VALUES
      (1,101,'mapper','user'),(2,102,'A','user'),(3,103,'B','user'),(4,104,'admin','admin');
    INSERT INTO event_posts(id,author_id,title,body,category,feature_type,published_at,created_at,updated_at)
      VALUES('post',4,'Event','','event','beatmap_review',1,1,1);
    INSERT INTO event_review_configs(post_id,updated_at) VALUES('post',1);
    INSERT INTO event_review_reviewers(post_id,osu_id,created_at) VALUES('post',102,1),('post',103,1);
    INSERT INTO event_review_submissions(id,post_id,submitter_id,source_type,qq_number,created_at,updated_at)
      VALUES('sub','post',1,'link','12345',1,1);
  `);
  const tokens = await Promise.all([1,2,3,4].map(id => createSession(f.db, id)));
  function call(path: string, user?: number, body?: object, method = body ? 'PATCH' : 'GET') {
    const request = new Request('https://local.test' + path, {
      method,
      headers: user ? { Cookie: 'osl_session=' + tokens[user - 1] } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    return eventPostsRoute(request, f.env, path);
  }
  const path = '/api/events/posts/post';
  const patch = (user: number, body: object) => call(path + '/review/submissions/sub', user, body);
  const notes = () => f.sqlite.prepare('SELECT * FROM event_review_submission_notes ORDER BY reviewer_id').all();
  const notices = () => f.sqlite.prepare('SELECT payload FROM notifications ORDER BY id').all().map(r => JSON.parse(String(r.payload)));
  const changes = () => f.sqlite.prepare('SELECT total_changes() AS n').get()!.n;
  return { ...f, path, call, patch, notes, notices, changes };
}

it.each(['pending', 'approved'])('rejects reviewer status %s before any write or field validation', async status => {
  const f = await setup();
  const before = f.changes();
  const response = await f.patch(2, { status, vote: 'approve', reviewNote: 'must not persist' });
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: '仅主审或管理员可修改最终审核状态' });
  expect(f.changes()).toBe(before);
});

it.each([{vote: null}, {vote: 'approved'}, {vote: ['approve']}, {status: 'approve'}, {reviewNote: 1}])(
  'rejects invalid enum values and types without partial writes (%j)', async invalid => {
    const f = await setup();
    const before = f.changes();
    expect((await f.patch(4, { status: 'rejected', reviewNote: 'note', ...invalid })).status).toBe(422);
    expect(f.changes()).toBe(before);
  },
);

function coldV2(f: Awaited<ReturnType<typeof setup>>) {
  f.sqlite.exec("ALTER TABLE event_review_submission_notes DROP COLUMN vote; UPDATE schema_meta SET v=2 WHERE key='event_posts'");
  f.env.DB = { ...f.db };
}

it.each(['existing role', 'no role', 'no table'])('rejects a forbidden status before a cold worker can migrate the old database (%s)', async schema => {
  const f = await setup();
  coldV2(f);
  if (schema === 'no role') f.sqlite.exec('ALTER TABLE event_review_reviewers DROP COLUMN role');
  if (schema === 'no table') f.sqlite.exec('DROP TABLE event_review_reviewers');
  const before = f.changes();
  const response = await f.patch(2, {status: 'rejected'});
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: '仅主审或管理员可修改最终审核状态' });
  expect(f.changes()).toBe(before);
  expect(f.sqlite.prepare('PRAGMA table_info(event_review_submission_notes)').all().some(r => r.name === 'vote')).toBe(false);
});

it.each([2, 4])('allows a lead or administrator to finalize after a cold upgrade (user %i)', async user => {
  const f = await setup();
  coldV2(f);
  if (user === 2) f.sqlite.exec("UPDATE event_review_reviewers SET role='lead' WHERE osu_id=102");
  else f.sqlite.exec('ALTER TABLE event_review_reviewers DROP COLUMN role');
  const response = await f.patch(user, { status: 'approved' });
  expect(response.status).toBe(200);
  expect((await response.json()).submission).toMatchObject({ canFinalize: true, status: 'approved' });
  expect(f.sqlite.prepare("SELECT v FROM schema_meta WHERE key='event_posts'").get()).toEqual({ v: 6 });
});

it.each([
  ['POST', '/posts'], ['PATCH', '/posts/post'], ['DELETE', '/posts/post'],
  ['POST', '/media'], ['POST', '/posts/post/comments'], ['DELETE', '/posts/post/comments/c'],
  ['PUT', '/posts/post/review/config'], ['POST', '/posts/post/review/reviewers'],
  ['PATCH', '/posts/post/review/reviewers/102'], ['DELETE', '/posts/post/review/reviewers/102'],
  ['POST', '/posts/post/review/submissions'], ['PATCH', '/posts/post/review/submissions/sub'],
  ['DELETE', '/posts/post/review/submissions/sub'],
])('authenticates %s %s before initializing event tables', async (method, suffix) => {
  const f = database();
  const path = '/api/events' + suffix;
  const response = await eventPostsRoute(new Request('https://local.test' + path, { method }), f.env, path);
  expect(response.status).toBe(401);
  expect(f.sqlite.prepare("SELECT name FROM sqlite_master WHERE name IN ('schema_meta','event_posts')").all()).toEqual([]);
});

it.each([
  ['POST', '/posts'], ['PATCH', '/posts/post'], ['DELETE', '/posts/post'],
  ['PUT', '/posts/post/review/config'], ['POST', '/posts/post/review/reviewers'],
  ['PATCH', '/posts/post/review/reviewers/102'], ['DELETE', '/posts/post/review/reviewers/102'],
  ['PATCH', '/posts/post/review/submissions/sub'], ['DELETE', '/posts/post/comments/c'],
])('checks permissions for %s %s before migrating v2', async (method, suffix) => {
  const f = await setup();
  coldV2(f);
  f.sqlite.exec("ALTER TABLE event_review_reviewers DROP COLUMN role; INSERT INTO event_post_comments VALUES('c','post',NULL,2,'hi',1)");
  const before = f.changes();
  const response = await f.call('/api/events' + suffix, 1, { vote: 'approve' }, method);
  expect(response.status).toBe(403);
  expect(f.changes()).toBe(before);
});

it('checks withdrawal, media and lead management permissions before event migrations', async () => {
  const f = await setup();
  coldV2(f);
  f.sqlite.exec(`UPDATE event_review_reviewers SET role='lead';
    UPDATE event_review_submissions SET status='approved'`);
  const before = f.changes();
  expect((await f.call(f.path + '/review/submissions/sub', 1, undefined, 'DELETE')).status).toBe(403);
  expect((await f.call(f.path + '/review/reviewers/103', 2, undefined, 'DELETE')).status).toBe(403);
  expect((await f.call(f.path + '/review/reviewers', 2, { osuId: 105, role: 'lead' }, 'POST')).status).toBe(403);
  expect(f.changes()).toBe(before);
  expect((await f.call('/api/events/media', 1, undefined, 'POST')).status).toBe(403);
  expect(f.sqlite.prepare("SELECT v FROM schema_meta WHERE key='event_posts'").get()).toEqual({ v: 2 });
});

it('retains concurrent independent ballots and exposes vote-only rows through both public GET routes', async () => {
  const f = await setup();
  const results = await Promise.all([f.patch(2, {vote: 'approve'}), f.patch(3, {vote: 'reject', reviewNote: 'B'})]);
  expect(results.map(r => r.status)).toEqual([200,200]);
  // Equal timestamps exercise the public ordering tie-breaker.
  f.sqlite.exec('UPDATE event_review_submission_notes SET updated_at=123');
  for (const suffix of ['', '/review']) {
    const response = await f.call(f.path + suffix);
    expect(response.status, f.path + suffix).toBe(200);
    const data = await response.json();
    expect((data.review ?? data).submissions[0]).toMatchObject({
      status: 'pending', reviewer: { osuId: 103 }, reviewedAt: expect.any(Number), canFinalize: false,
      voteCounts: { approve: 1, reject: 1 },
      reviewNotes: [
        { reviewer: { osuId: 102 }, vote: 'approve', note: '', updatedAt: 123 },
        { reviewer: { osuId: 103 }, vote: 'reject', note: 'B', updatedAt: 123 },
      ],
    });
  }
  expect(f.notices()).toHaveLength(2);
});

it('merges partial edits and deletes only an empty comment ballot', async () => {
  const f = await setup();
  await f.patch(3, {reviewNote: 'keep'});
  await f.patch(2, {vote: 'approve', reviewNote: 'first'});
  await f.patch(2, {vote: 'reject'});
  expect(f.notes()[0]).toMatchObject({ reviewer_id: 2, vote: 'reject', note: 'first' });
  await f.patch(2, {reviewNote: ''});
  expect(f.notes()[0]).toMatchObject({ vote: 'reject', note: '' });
  const result = await (await f.patch(2, {vote: 'comment', reviewNote: ' \t '})).json();
  expect(result.submission).toMatchObject({ voteCounts: { approve: 0, reject: 0 }, reviewNotes: [{ note: 'keep', vote: 'comment' }] });
  expect(f.notes()).toHaveLength(1);
  expect(f.notes()[0].reviewer_id).toBe(3);
});

it('keeps final decisions and personal feedback independent, and notifies only on actual changes', async () => {
  const f = await setup();
  await f.patch(2, {vote: 'reject', reviewNote: 'please revise'});
  await f.patch(4, {vote: 'approve', reviewNote: 'ready'});
  const notes = f.notes();
  const result = await (await f.patch(4, {status: 'approved'})).json();
  expect(result.submission).toMatchObject({ canFinalize: true, status: 'approved', reviewer: { osuId: 104 } });
  expect(f.notes()).toEqual(notes);

  const changed = await (await f.patch(2, {vote: 'approve'})).json();
  expect(changed.submission).toMatchObject({ canFinalize: false, reviewer: { osuId: 102 }, reviewedAt: expect.any(Number),
    status: 'approved', voteCounts: { approve: 2, reject: 0 }, updatedAt: expect.any(Number) });
  expect(changed.submission.updatedAt).toBeGreaterThan(1);
  const before = f.changes();
  await f.patch(2, {vote: 'approve', reviewNote: 'please revise'});
  await f.patch(4, {status: 'approved'});
  expect(f.changes()).toBe(before);
  expect(f.notices()).toMatchObject([
    {vote: 'reject', status: 'pending'}, {vote: 'approve', status: 'pending'},
    {status: 'approved'}, {vote: 'approve', status: 'approved', reviewNote: 'please revise'},
  ]);
});

it('merges concurrent partial patches by the same reviewer and deduplicates identical retries', async () => {
  const f = await setup();
  await Promise.all([f.patch(2, {vote: 'approve'}), f.patch(2, {reviewNote: 'A'})]);
  expect(f.notes()).toMatchObject([{ vote: 'approve', note: 'A' }]);
  await Promise.all([f.patch(2, {vote: 'reject'}), f.patch(2, {vote: 'reject'})]);
  expect(f.notices().map(n => n.vote).filter(v => v === 'reject')).toHaveLength(1);
});

it('suppresses self-notifications while recording a submitter-reviewer vote', async () => {
  const f = await setup();
  f.sqlite.exec("INSERT INTO event_review_reviewers(post_id,osu_id,created_at) VALUES('post',101,1)");
  const result = await (await f.patch(1, {vote: 'approve'})).json();
  expect(result.submission.voteCounts).toEqual({approve: 1, reject: 0});
  expect(f.notices()).toEqual([]);
});

it('upgrades a v2 notes table concurrently and preserves the historical comment and constraints', async () => {
  const f = database();
  f.sqlite.exec(`
    CREATE TABLE schema_meta(key TEXT PRIMARY KEY,v INTEGER NOT NULL);
    INSERT INTO schema_meta VALUES('event_posts',2);
    CREATE TABLE event_review_configs(post_id TEXT PRIMARY KEY);
    CREATE TABLE event_review_reviewers(post_id TEXT NOT NULL, osu_id INTEGER NOT NULL, added_by INTEGER,
      created_at INTEGER NOT NULL, PRIMARY KEY(post_id, osu_id));
    INSERT INTO event_review_reviewers VALUES('post',102,NULL,1);
    CREATE TABLE event_review_submissions(id TEXT PRIMARY KEY,post_id TEXT,withdrawing INTEGER,created_at INTEGER);
    CREATE TABLE event_review_submission_notes(submission_id TEXT,reviewer_id INTEGER,note TEXT NOT NULL,
      updated_at INTEGER NOT NULL, PRIMARY KEY(submission_id,reviewer_id));
    INSERT INTO event_review_submission_notes VALUES('sub',2,'historical',123);
  `);
  await Promise.all([ensureEventPostsSchema(f.db), ensureEventPostsSchema(f.db)]);
  await ensureEventPostsSchema(f.db);
  expect(f.sqlite.prepare('SELECT role FROM event_review_reviewers WHERE osu_id=102').get()).toEqual({ role: 'reviewer' });
  expect(f.sqlite.prepare('PRAGMA table_info(event_review_submission_notes)').all().filter(r => r.name === 'vote'))
    .toMatchObject([{type: 'TEXT', notnull: 1, dflt_value: "'comment'"}]);
  expect(f.sqlite.prepare('SELECT note,vote,updated_at FROM event_review_submission_notes').get())
    .toEqual({note: 'historical', vote: 'comment', updated_at: 123});
  expect(() => f.sqlite.exec("UPDATE event_review_submission_notes SET vote='approved'")).toThrow(/CHECK/i);
});

it('keeps the substantive review as summary across another reviewer’s empty ballot', async () => {
  const f = await setup();
  await f.patch(2, {reviewNote: 'keep'});
  const result = await (await f.patch(3, {vote: 'approve', reviewNote: ''})).json();
  expect(result.submission).toMatchObject({reviewNote: 'keep', reviewer: {osuId: 102}});
  expect((await f.patch(2, {reviewNote: 'x'.repeat(5001)})).status).toBe(422);
  expect((await f.patch(2, {status: 'invalid'})).status).toBe(422);
});

it('uses an empty summary for a whitespace-only vote and clears the pending summary after withdrawal of the ballot', async () => {
  const f = await setup();
  const first = await (await f.patch(2,{vote:'approve',reviewNote:'  '})).json();
  expect(first.submission).toMatchObject({reviewNote:'',reviewer:{osuId:102}});
  const last = await (await f.patch(2,{vote:'comment',reviewNote:''})).json();
  expect(last.submission).toMatchObject({reviewNote:'',reviewer:null,reviewedAt:null});
});
