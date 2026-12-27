import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { safeNextPath } from '../../cloud/src/auth';
import { classifyMutationEvents } from '../../cloud/src/siteEvents';
import { zipSync, strToU8 } from 'fflate';
import { createSession } from '../../cloud/src/db';
import worker from '../../cloud/src/worker';
import { securityDbFixture } from './securityDbFixture';

vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
vi.mock('../../cloud/src/beatmapInfo', async (original) => ({
  ...await original<typeof import('../../cloud/src/beatmapInfo')>(),
  fetchBeatmapInfo: vi.fn().mockResolvedValue({ title: 'Song', artist: 'Artist', beatmapsetId: 123 }),
}));

const fixtures: ReturnType<typeof securityDbFixture>[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (fixtures.length) fixtures.pop()!.sqlite.close();
});

async function setup() {
  const f = securityDbFixture();
  fixtures.push(f);
  const store = new Map<string, Blob>();
  const env = { ...f.env, RATE_LIMITS: 'off', SOUNDS: {
    async put(key: string, body: BodyInit) { store.set(key, await new Response(body).blob()); },
    async delete(keys: string | string[]) { for (const key of [keys].flat()) store.delete(key); },
    async head(key: string) { return store.get(key); },
    async get(key: string, opts?: { range?: { offset: number; length: number } }) {
      const file = store.get(key);
      if (!file) return null;
      const range = opts?.range;
      const blob = range ? file.slice(range.offset, range.offset + range.length) : file;
      return { size: blob.size, body: blob.stream(), arrayBuffer: () => blob.arrayBuffer() };
    },
  } as unknown as R2Bucket };
  const cookies: Record<string, string> = {};
  for (const [i, name] of ['admin', 'mapper', 'reviewer', 'other'].entries()) {
    f.sqlite.prepare('INSERT INTO users (id, osu_id, username, role) VALUES (?, ?, ?, ?)').run(
      i + 1, 101 + i, name, i === 0 ? 'admin' : 'user',
    );
    cookies[name] = 'osl_session=' + await createSession(f.db, i + 1);
  }
  function call(method: string, path = '', who = '', data?: unknown) {
    const headers = new Headers();
    if (who) headers.set('Cookie', cookies[who]);
    if (data && !(data instanceof FormData)) headers.set('Content-Type', 'application/json');
    return worker.fetch(new Request('https://local.test/api/events' + path, {
      method, headers, body: data instanceof FormData ? data : JSON.stringify(data),
    }), env, { waitUntil() {} } as unknown as ExecutionContext);
  }
  const create = async (extra = {}) => {
    const res = await call('POST', '/posts', 'admin', { title: 'Post', body: 'text', category: 'news', pinned: false, featureType: 'none', ...extra });
    expect(res.status).toBe(201);
    return (await res.json()).post;
  };
  return { ...f, env, store, call, create };
}

function archive(filename = 'map.osz', contents = zipSync({ 'map.osu': strToU8('[Metadata]\nTitle:Song') }, { level: 0 })) {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(contents)], filename));
  form.set('qqNumber', '12345');
  return form;
}

it('upgrades existing v4 review configs once with QQ required by default', async () => {
  const f = await setup();
  const { ensureEventPostsSchema } = await import('../../cloud/src/eventPostSchema');
  f.sqlite.exec(`
    CREATE TABLE schema_meta (key TEXT PRIMARY KEY, v INTEGER NOT NULL);
    INSERT INTO schema_meta VALUES ('event_posts', 4), ('event_review_pagination', 1), ('event_posts_legacy_migrated', 1);
    CREATE TABLE event_review_configs (post_id TEXT PRIMARY KEY);
    INSERT INTO event_review_configs VALUES ('existing');
  `);
  await ensureEventPostsSchema(f.db);
  await ensureEventPostsSchema(f.db);
  expect(f.sqlite.prepare("SELECT v FROM schema_meta WHERE key='event_posts'").get()).toEqual({ v: 5 });
  expect(f.sqlite.prepare('SELECT require_qq FROM event_review_configs').get()).toEqual({ require_qq: 1 });
});

it('persists the QQ requirement per post through creation, edits and legacy config PUT', async () => {
  const f = await setup();
  const post = await f.create({ featureType: 'beatmap_review', reviewConfig: { requireQq: false } });
  const path = '/posts/' + post.id;
  const config = async () => (await (await f.call('GET', path)).json()).review.config;
  expect((await config()).requireQq).toBe(false);
  const legacy = await config();
  delete legacy.requireQq;
  const put = (body: object) => f.call('PUT', path + '/review/config', 'admin', body);
  expect((await put({ ...legacy, maxPerUser: 2 })).status).toBe(200);
  expect(await config()).toMatchObject({ requireQq: false, maxPerUser: 2 });
  for (const requireQq of [null, 0, 'false']) {
    expect((await put({ ...legacy, requireQq })).status).toBe(422);
    expect((await f.call('PATCH', path, 'admin', { reviewConfig: { requireQq } })).status).toBe(422);
  }
  expect((await f.call('PATCH', path, 'admin', { reviewConfig: { requireQq: true } })).status).toBe(200);
  expect((await config()).requireQq).toBe(true);
});

async function setupLegacyNotice(title = '活动说明') {
  const f = await setup();
  const description = '旧说明';
  const notice = { id: 'legacy_notice', type: 'text_notice', title, description };
  const beatmap = { id: 'legacy_beatmap', type: 'beatmap', title: '谱面投稿', description: '', required: true, allowLink: true, allowOsz: true };
  const formSchema = { version: 1, enableReview: true, hasDeadline: false, hasLimit: true, blocks: [notice, beatmap] };
  const post = await f.create({ featureType: 'beatmap_review', reviewConfig: { description, formSchema } });
  const path = '/posts/' + post.id;
  const patchDescription = async () => {
    const res = await f.call('PATCH', path, 'admin', { editToken: post.editToken, reviewConfig: { description: '新说明' } });
    expect(res.status).toBe(200);
    const row = f.sqlite.prepare('SELECT description, form_schema_json FROM event_review_configs WHERE post_id=?').get(post.id)!;
    expect(row.description).toBe('新说明');
    return JSON.parse(String(row.form_schema_json));
  };
  return { ...f, path, post, formSchema, beatmap, patchDescription };
}

it('atomically removes the default legacy notice on a description-only patch', async () => {
  const f = await setupLegacyNotice();
  expect(await f.patchDescription()).toEqual({ ...f.formSchema, blocks: [f.beatmap] });
});

it('cleans the latest reviewer schema when the admin patches with the original article token', async () => {
  const f = await setupLegacyNotice();
  expect((await f.call('POST', f.path + '/review/reviewers', 'admin', { osuId: 103 })).ok).toBe(true);
  const extra = { id: 'contact', type: 'short_text', title: '联系方式', description: '', placeholder: '', required: false, maxLength: 80 };
  const detail = await f.call('GET', f.path, 'reviewer');
  const { review } = await detail.json() as { review: { config: Record<string, unknown> } };
  const put = await f.call('PUT', f.path + '/review/config', 'reviewer', {
    ...review.config, formSchema: { ...f.formSchema, blocks: [...f.formSchema.blocks, extra] },
  });
  expect(put.status).toBe(200);
  expect((await f.patchDescription()).blocks).toEqual([f.beatmap, extra]);
});

it('keeps a renamed legacy notice on a description-only patch', async () => {
  const f = await setupLegacyNotice('截止前请备份谱面');
  expect(await f.patchDescription()).toEqual(f.formSchema);
});

it.each(['schema', 'description'])('skips stale cleanup when the %s changes before the write batch', async field => {
  const f = await setupLegacyNotice();
  const batch = f.db.batch.bind(f.db);
  const expected = field === 'schema' ? { ...f.formSchema, hasLimit: false } : f.formSchema;
  vi.spyOn(f.db, 'batch').mockImplementationOnce(statements => {
    if (field === 'schema') {
      f.sqlite.prepare('UPDATE event_review_configs SET form_schema_json=? WHERE post_id=?').run(JSON.stringify(expected), f.post.id);
    } else {
      f.sqlite.prepare('UPDATE event_review_configs SET description=? WHERE post_id=?').run('并发修改', f.post.id);
    }
    return batch(statements);
  });
  expect(await f.patchDescription()).toEqual(expected);
});

it('rechecks QQ at archive commit and cleans up when it becomes mandatory', async () => {
  const f = await setup();
  const post = await f.create({ featureType: 'beatmap_review', reviewConfig: { requireQq: false } });
  const put = f.env.SOUNDS.put.bind(f.env.SOUNDS);
  vi.spyOn(f.env.SOUNDS, 'put').mockImplementationOnce(async (key, body, opts) => {
    const obj = await put(key, body, opts);
    f.sqlite.prepare('UPDATE event_review_configs SET require_qq=1 WHERE post_id=?').run(post.id);
    return obj;
  });
  const osz = archive();
  osz.set('qqNumber', '  ');
  const res = await f.call('POST', '/posts/' + post.id + '/review/submissions', 'mapper', osz);
  expect(f.env.SOUNDS.put).toHaveBeenCalled();
  expect(res.status).toBe(422);
  expect(await res.json()).toMatchObject({ error: 'QQ 号码无效' });
  expect(f.sqlite.prepare('SELECT id FROM event_review_submissions').all()).toEqual([]);
  expect(f.sqlite.prepare('SELECT r2_key FROM event_review_osz_uploads').all()).toEqual([]);
  expect(f.store.size).toBe(0);
});

it('rejects an activity submission when the writer was banned during the upload', async () => {
  const f = await setup();
  const post = await f.create({featureType:'beatmap_review'});
  const put = f.env.SOUNDS.put.bind(f.env.SOUNDS);
  vi.spyOn(f.env.SOUNDS,'put').mockImplementationOnce(async (key,body,opts) => {
    const obj = await put(key,body,opts);
    f.sqlite.exec("UPDATE users SET status='banned' WHERE id=2");
    return obj;
  });
  expect((await f.call('POST','/posts/'+post.id+'/review/submissions','mapper',archive())).status).toBe(403);
  expect(f.sqlite.prepare('SELECT id FROM event_review_submissions').all()).toEqual([]);
  expect(f.sqlite.prepare('SELECT r2_key FROM event_review_osz_uploads').all()).toEqual([]);
  expect(f.store.size).toBe(0);
});

it('continues collecting reachable images behind a whole batch of failed deletes', async () => {
  const f = await setup();
  await f.create();
  const insert = f.sqlite.prepare("INSERT INTO event_media VALUES(?,?,'image/png',1,1,0)");
  for (let i=0;i<201;i++) {
    const key = String(i).padStart(3,'0')+'.png';
    insert.run(key,key);
  }
  vi.spyOn(f.env.SOUNDS,'delete').mockImplementation(async key => { if (key !== '200.png') throw Error('busy'); });
  const {cleanupOrphanEventMedia} = await import('../../cloud/src/eventPosts');
  for (let i=0;i<3;i++) await cleanupOrphanEventMedia(f.env);
  expect(f.sqlite.prepare("SELECT id FROM event_media WHERE id='200.png'").get()).toBeUndefined();
  expect(f.sqlite.prepare('SELECT COUNT(*) n FROM event_media_gc').get()).toEqual({n:200});
});

it('sorts pinned first, filters before pagination and keeps implicit covers out of detail', async () => {
  const f = await setup();
  await (await import('../../cloud/src/eventPostSchema')).ensureEventPostsSchema(f.db);
  f.sqlite.exec("INSERT INTO event_media VALUES('00000000-0000-0000-0000-000000000001.png','img1','image/png',1,1,0)");
  const a = await f.create({ title: 'one', pinned: true, publishedAt: 1, body: '![](/api/events/media/00000000-0000-0000-0000-000000000001.png)' });
  await f.create({ title: 'two', publishedAt: 2 });
  const list = await (await f.call('GET', '/posts?category=news&limit=1')).json();
  expect(list).toMatchObject({ total: 2, posts: [{ id: a.id, coverImage: '/api/events/media/00000000-0000-0000-0000-000000000001.png' }] });
  expect(a.coverImage).toBeNull();
  expect((await (await f.call('GET', '/posts?q=two')).json()).total).toBe(1);
});

it('migrates history once across concurrent initialization and deletion', async () => {
  const f = await setup();
  const { ensureNewcomerEventSchema } = await import('../../cloud/src/newcomerEvent');
  await ensureNewcomerEventSchema(f.db);
  f.sqlite.exec("UPDATE newcomer_event_config SET title='Legacy',updated_by=2; INSERT INTO newcomer_event_reviewers VALUES(103,1,20); INSERT INTO newcomer_event_submissions(id,submitter_id,qq_number,source_type,osz_r2_key,created_at,updated_at) VALUES('old',2,'12345','osz','legacy/key',3,4)");
  const { ensureEventPostsSchema } = await import('../../cloud/src/eventPosts');
  await Promise.all([ensureEventPostsSchema(f.db), ensureEventPostsSchema(f.db)]);
  expect(f.sqlite.prepare('SELECT id FROM newcomer_event_submissions').all()).toEqual([]);
  const url = '/posts/newcomer-event';
  expect(await (await f.call('GET', url)).json()).toMatchObject({
    post: { pinned: true, pinOrder: 100, author: { osuId: 102 } },
    review: { config: { title: 'Legacy' }, reviewers: [{ osuId: 103 }], submissions: [{ id: 'old' }] },
  });
  expect((await f.call('DELETE', url, 'admin')).status).toBe(200);
  await ensureEventPostsSchema(f.db);
  expect((await f.call('GET', '/newcomer')).status).toBe(404);
});

it('checks actual image bytes and removes the object when registration fails', async () => {
  const f = await setup();
  const upload = (bytes: number[]) => {
    const form = new FormData();
    form.set('file', new File([Uint8Array.from(bytes)], 'a.png', { type: 'image/png' }));
    return f.call('POST', '/media', 'admin', form);
  };
  expect((await upload([1,2,3])).status).toBe(422);
  const png = [137,80,78,71,13,10,26,10];
  const res = await upload(png);
  expect(res.status).toBe(201);
  const { url } = await res.json();
  const file = await f.call('GET', url.replace('/api/events', ''));
  expect([...new Uint8Array(await file.arrayBuffer())]).toEqual(png);
  f.sqlite.exec("CREATE TRIGGER reject_media BEFORE INSERT ON event_media BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
  expect((await upload(png)).status).toBe(500);
  expect(f.store.size).toBe(1);
});

it('scopes reply parents, flattens threads and checks delete permission', async () => {
  const f = await setup();
  const a = await f.create();
  const b = await f.create();
  const comments = '/posts/' + a.id + '/comments';
  const add = async (path: string, who: string, parentId?: string) =>
    f.call('POST', path, who, { body: 'hi', parentId });
  const root = (await (await add(comments, 'mapper')).json()).comment;
  const reply = (await (await add(comments, 'reviewer', root.id)).json()).comment;
  expect((await (await add(comments, 'other', reply.id)).json()).comment.parentId).toBe(root.id);
  expect((await add('/posts/' + b.id + '/comments', 'mapper', root.id)).status).toBe(404);
  expect((await f.call('DELETE', comments + '/' + root.id, 'other')).status).toBe(403);
  expect((await f.call('DELETE', comments + '/' + root.id, 'mapper')).status).toBe(200);
  const notes = f.sqlite.prepare('SELECT type,user_id FROM notifications ORDER BY id').all();
  expect(notes).toEqual([{ type: 'event_post_comment', user_id: 1 }, { type: 'event_post_reply', user_id: 2 }, { type: 'event_post_reply', user_id: 3 }]);
});

it('评审附件 GET 与 HEAD 在访问 R2 之前共用下载配额', async () => {
  const f = await setup();
  const p = await f.create({ featureType: 'beatmap_review' });
  const path = '/posts/' + p.id + '/review/submissions';
  const sub = (await (await f.call('POST', path, 'mapper', archive())).json()).submission;
  vi.spyOn(Date, 'now').mockReturnValue(Date.now());
  Object.assign(f.env, { RATE_LIMITS: 'on', RATE_LIMIT_DOWNLOAD: '1' });
  const url = path + '/' + sub.id + '/osz';
  expect((await f.call('GET', url, 'mapper')).status).toBe(200);
  const guest = await f.call('HEAD', url);
  expect(guest.status).toBe(200);
  expect(guest.body).toBeNull();
  expect(guest.headers.get('Content-Length')).toBe(String(sub.oszSize));
  expect(guest.headers.get('Cache-Control')).toBe('private, no-store');
  const head = vi.spyOn(f.env.SOUNDS, 'head'), get = vi.spyOn(f.env.SOUNDS, 'get');
  for (const who of ['mapper', '']) {
    for (const method of ['HEAD', 'GET']) expect((await f.call(method, url, who)).status).toBe(429);
  }
  expect(head).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});

it('isolates reviewers and quotas per post and cleans attachments and child records', async () => {
  const f = await setup();
  const paths = await Promise.all([1,2].map(async () => '/posts/' + (await f.create({ featureType: 'beatmap_review' })).id));
  const [a,b] = paths;
  await f.call('POST', a + '/review/reviewers', 'admin', { osuId: 103 });
  const submit = (path: string) => f.call('POST', path + '/review/submissions', 'mapper', archive());
  expect((await Promise.all([submit(a),submit(a)])).map(r => r.status).sort()).toEqual([201,409]);
  const sub = (await (await submit(b)).json()).submission;
  expect(f.store.size).toBe(2);
  const detail = await (await f.call('GET', b, 'reviewer')).json();
  expect(detail.review.submissions[0].qqNumber).toBeNull();
  expect(detail.review.submissions[0].canAccessOsz).toBe(true);
  expect((await f.call('GET', b + '/review/submissions/' + sub.id + '/osz', 'reviewer')).status).toBe(200);
  expect((await f.call('GET', a + '/review/submissions/' + sub.id + '/osz')).status).toBe(404);
  expect((await f.call('PATCH', a + '/review/submissions/' + sub.id, 'reviewer', { vote: 'approve', reviewNote: 'other post' })).status).toBe(404);
  expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM event_review_submission_notes').get()?.n).toBe(0);
  await f.call('POST', a + '/comments', 'mapper', { body: 'hi' });
  expect((await f.call('DELETE', a, 'admin')).status).toBe(200);
  expect(f.store.size).toBe(1);
  for (const table of ['event_post_comments','event_review_submissions','event_review_configs','event_review_reviewers']) {
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM ' + table + ' WHERE post_id=?').get(a.slice(7))?.n).toBe(0);
  }
});

it('defers the migration marker until there is a real author', async () => {
  const f = securityDbFixture();
  fixtures.push(f);
  const { ensureNewcomerEventSchema } = await import('../../cloud/src/newcomerEvent');
  const { ensureEventPostsSchema } = await import('../../cloud/src/eventPosts');
  await ensureNewcomerEventSchema(f.db);
  await ensureEventPostsSchema(f.db);
  expect(f.sqlite.prepare("SELECT v FROM schema_meta WHERE key='event_posts_legacy_migrated'").get()).toBeUndefined();
  f.sqlite.exec("INSERT INTO users(id,role) VALUES(7,'user'),(8,'admin')");
  await ensureEventPostsSchema(f.db);
  expect(f.sqlite.prepare("SELECT author_id FROM event_posts WHERE id='newcomer-event'").get()?.author_id).toBe(8);
});

it('keeps review transitions and their notification atomic across a failed delivery', async () => {
  const f = await setup();
  const p = await f.create({ featureType: 'beatmap_review' });
  const base = '/posts/' + p.id + '/review/submissions';
  const sub = (await (await f.call('POST', base, 'mapper', archive())).json()).submission;
  f.sqlite.exec("CREATE TRIGGER reject_note BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
  const patch = () => f.call('PATCH', base + '/' + sub.id, 'admin', { status: 'approved' });
  expect((await patch()).status).toBe(500);
  expect(f.sqlite.prepare('SELECT status FROM event_review_submissions WHERE id=?').get(sub.id)?.status).toBe('pending');
  f.sqlite.exec('DROP TRIGGER reject_note');
  await patch();
  await patch();
  expect(f.sqlite.prepare("SELECT json_extract(payload,'$.postId') AS postId FROM notifications").all()).toEqual([{ postId: p.id }]);
});

it('retains a recoverable attachment key if withdrawal hits an R2 error', async () => {
  const f = await setup();
  const p = await f.create({ featureType: 'beatmap_review' });
  const base = '/posts/' + p.id + '/review/submissions';
  const sub = (await (await f.call('POST', base, 'mapper', archive())).json()).submission;
  vi.spyOn(f.env.SOUNDS, 'delete').mockRejectedValueOnce(new Error('fixture failure'));
  expect((await f.call('DELETE', base + '/' + sub.id, 'mapper')).status).toBe(500);
  expect(f.store.size).toBe(1);
  expect((await f.call('DELETE', base + '/' + sub.id, 'mapper')).status).toBe(200);
  expect(f.store.size).toBe(0);
});

it('sends published notifications only to eligible subscribers and atomically applies partial config', async () => {
  const f = await setup();
  const { ensureNotificationPrefsSchema } = await import('../../cloud/src/notificationPrefs');
  await ensureNotificationPrefsSchema(f.db);
  f.sqlite.exec("INSERT INTO user_notification_prefs(user_id,notify_updates) VALUES(1,1),(2,1),(3,1); UPDATE users SET status='banned' WHERE id=3");
  const p = await f.create({ featureType: 'beatmap_review', notifyUsers: true, reviewConfig: { qqGroup: '123' } });
  expect(f.sqlite.prepare('SELECT type,user_id FROM notifications').all()).toEqual([{ type: 'event_post_published', user_id: 2 }]);
  const path = '/posts/' + p.id;
  expect((await f.call('PATCH', path, 'admin', { reviewConfig: { isOpen: false } })).status).toBe(200);
  expect((await (await f.call('GET', path)).json()).review.config).toMatchObject({ qqGroup: '123', isOpen: false });
  expect((await f.call('PATCH', path, 'admin', { title: 'unsaved', reviewConfig: { isOpen: null } })).status).toBe(422);
  expect((await (await f.call('GET', path)).json()).post.title).toBe('Post');
});

it('rejects conflicting concurrent edits that would produce an empty ordinary post', async () => {
  const f = await setup();
  const p = await f.create({ featureType: 'beatmap_review', body: 'text' });
  const path = '/posts/' + p.id;
  // Hold both write transactions until both handlers have validated the same preimage.
  const batch = f.db.batch.bind(f.db);
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  let waiting = 0;
  vi.spyOn(f.db, 'batch').mockImplementation(async statements => {
    if (++waiting === 2) release();
    await ready;
    return batch(statements);
  });
  const requests = await Promise.all([{body: '  '}, {featureType: 'none'}].map(data => f.call('PATCH', path, 'admin', data)));
  expect(requests.filter(r => r.ok)).toHaveLength(1);
  expect([409,422]).toContain(requests.find(r => !r.ok)?.status);
});

it('allows login returns and broadcasts only the relevant event scopes', () => {
  expect(safeNextPath('/events')).toBe('/events');
  expect(safeNextPath('/events/example')).toBe('/events/example');
  expect(safeNextPath('/events/abc')).toBe('/');
  expect(classifyMutationEvents('GET', '/api/events/posts')).toEqual([]);
  expect(classifyMutationEvents('POST', '/api/events/posts/example/comments')).toEqual([
    {scope: 'event_posts'}, {scope: 'notifications', loggedInOnly: true},
  ]);
  for (const path of ['/api/events/posts/example/review', '/api/events/newcomer']) {
    expect(classifyMutationEvents('PATCH', path + '/submissions/sub')).toEqual([
      {scope: 'event_posts'}, {scope: 'mod_queues'}, {scope: 'notifications', loggedInOnly: true},
    ]);
  }
});

it('replays the archived SQL before and after runtime migration without resurrecting history', async () => {
  const f = await setup();
  const { ensureNewcomerEventSchema } = await import('../../cloud/src/newcomerEvent');
  await ensureNewcomerEventSchema(f.db);
  const sql = readFileSync('cloud/migrations/0021_event_posts.sql', 'utf8');
  f.sqlite.exec(sql);
  f.sqlite.exec(sql);
  expect((await f.call('GET', '/posts/newcomer-event')).status).toBe(200);
  expect((await f.call('DELETE', '/posts/newcomer-event', 'admin')).status).toBe(200);
  f.sqlite.exec(sql);
  expect((await f.call('GET', '/newcomer')).status).toBe(404);
});

it('returns typed reviewer identities when a reviewer has no local profile', async () => {
  const f = await setup();
  const p = await f.create({ featureType: 'beatmap_review' });
  const res = await f.call('POST', '/posts/' + p.id + '/review/reviewers', 'admin', { osuId: 998 });
  expect((await res.json()).reviewers).toEqual([{ osuId: 998, username: expect.any(String),
    avatar: expect.any(String), role: 'reviewer', createdAt: expect.any(Number) }]);
});

it('uses the committed reviewer membership when a revocation overlaps review', async () => {
  const f = await setup();
  const p = await f.create({ featureType: 'beatmap_review' });
  const path = '/posts/' + p.id + '/review';
  await f.call('POST', path + '/reviewers', 'admin', { osuId: 103 });
  const sub = (await (await f.call('POST', path + '/submissions', 'mapper', archive())).json()).submission;
  const batch = f.db.batch.bind(f.db);
  vi.spyOn(f.db, 'batch').mockImplementationOnce(statements => {
    f.sqlite.prepare('DELETE FROM event_review_reviewers WHERE post_id=?').run(p.id);
    return batch(statements);
  });
  const res = await f.call('PATCH', path + '/submissions/' + sub.id, 'reviewer', { vote: 'approve', reviewNote: 'revoked' });
  expect(res.status).toBe(403);
  expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM event_review_submission_notes').get()?.n).toBe(0);
  expect(f.sqlite.prepare('SELECT status FROM event_review_submissions WHERE id=?').get(sub.id)?.status).toBe('pending');
  expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM notifications').get()?.n).toBe(0);
});

it('resumes post deletion without admitting another archive during a failed R2 cleanup', async () => {
  const f = await setup();
  const p = await f.create({ featureType: 'beatmap_review' });
  const path = '/posts/' + p.id;
  expect((await f.call('POST', path + '/review/submissions', 'mapper', archive())).status).toBe(201);
  vi.spyOn(f.env.SOUNDS, 'delete').mockRejectedValueOnce(new Error('fixture failure'));
  expect((await f.call('DELETE', path, 'admin')).status).toBe(500);
  expect((await f.call('POST', path + '/review/submissions', 'other', archive())).status).toBe(404);
  expect((await f.call('DELETE', path, 'admin')).status).toBe(200);
  expect(f.store.size).toBe(0);
});

it('skips noncanonical external images when deriving the feed cover', async () => {
  const f = await setup();
  await (await import('../../cloud/src/eventPostSchema')).ensureEventPostsSchema(f.db);
  f.sqlite.exec("INSERT INTO event_media VALUES('00000000-0000-0000-0000-000000000002.png','img2','image/png',1,1,0)");
  const p = await f.create({ body: '![](https:images.example.org/a.png) ![](/api/events/media/00000000-0000-0000-0000-000000000002.png)' });
  const list = await (await f.call('GET', '/posts')).json();
  expect(list.posts.find((row: {id: string}) => row.id === p.id).coverImage).toBe('/api/events/media/00000000-0000-0000-0000-000000000002.png');
});

it.each([
  ['image/jpeg', 'jpg', [255,216,255]], ['image/gif', 'gif', [71,73,70,56,57,97]],
  ['image/webp', 'webp', [82,73,70,70,4,0,0,0,87,69,66,80]],
])('serves immutable GET and HEAD metadata for %s', async (mime, ext, signature) => {
  const f = await setup();
  const form = new FormData();
  form.append('file', new File([Uint8Array.from(signature as number[])], 'file.' + ext, { type: String(mime) }));
  const upload = await f.call('POST', '/media', 'admin', form);
  expect(upload.status).toBe(201);
  const data = await upload.json();
  for (const method of ['GET','HEAD']) {
    const res = await f.call(method, data.url.slice('/api/events'.length));
    expect(res.headers.get('content-type')).toBe(mime);
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Number(res.headers.get('content-length'))).toBe(data.size);
    expect((await res.arrayBuffer()).byteLength).toBe(method === 'HEAD' ? 0 : data.size);
  }
});

it('rejects malformed bodies and enforces write permissions before persisting', async () => {
  const f = await setup();
  const input = { title: 'test', body: 'sample', category: 'news', featureType: 'none', pinned: false };
  for (const [field,value] of Object.entries({ title: ' ', body: '', pinned: 1, category: 'other', featureType: null, coverImage: '/bad' })) {
    expect((await f.call('POST','/posts','admin',{...input, [field]:value})).status).toBe(422);
  }
  expect((await f.call('POST','/posts','admin',{...input, body: 'a'.repeat(128 * 1024)})).status).toBe(413);
  expect((await f.call('POST','/posts','mapper',input)).status).toBe(403);
  const p = await f.create();
  f.sqlite.exec("UPDATE users SET status='suspended' WHERE id=2");
  expect((await f.call('POST','/posts/' + p.id + '/comments','mapper',{body:'hi'})).status).toBe(403);
});

it('opens a legacy bookmark on first access without requiring a prior call to the old API', async () => {
  const f = await setup();
  const res = await f.call('GET', '/posts/newcomer-event');
  expect(res.status).toBe(200);
  expect((await res.json()).review.config.title).toBe('osu! 新人地图审核投稿活动');
  expect((await f.call('DELETE', '/posts/newcomer-event', 'admin')).status).toBe(200);
  expect((await f.call('GET', '/posts/newcomer-event')).status).toBe(404);
});

it('lists manageable beatmap review events for guest, user, reviewer, and admin', async () => {
  const f = await setup();
  const r1 = await f.create({ title: 'Review A', category: 'event', featureType: 'beatmap_review' });
  await f.create({ title: 'Plain News', category: 'news', featureType: 'none' });
  await f.call('POST', `/posts/${r1.id}/review/reviewers`, 'admin', { osuId: 103 }); // reviewer user
  await f.call('POST', `/posts/${r1.id}/review/submissions`, 'mapper', archive());

  expect((await (await f.call('GET', '/manageable-reviews')).json()).events).toEqual([]);
  expect((await (await f.call('GET', '/manageable-reviews', 'mapper')).json()).events).toEqual([]);
  const revEvents = (await (await f.call('GET', '/manageable-reviews', 'reviewer')).json()).events;
  expect(revEvents).toHaveLength(1);
  expect(revEvents[0]).toMatchObject({ postId: r1.id, pendingCount: 1, totalCount: 1, canReview: true });
  const adminEvents = (await (await f.call('GET', '/manageable-reviews', 'admin')).json()).events;
  expect(adminEvents).toHaveLength(1);
});

it('admits reviewers on a cold queue schema and reserves the last image slot atomically', async () => {
  const f = await setup();
  const p = await f.create({ featureType: 'beatmap_review' });
  await f.call('POST', '/posts/' + p.id + '/review/reviewers', 'admin', { osuId: 103 });
  const upload = (who: string) => {
    const form = new FormData();
    form.set('file', new File([Uint8Array.of(137,80,78,71,13,10,26,10)], 'a.png', { type: 'image/png' }));
    return f.call('POST', '/media', who, form);
  };
  expect((await upload('other')).status).toBe(403);
  const { ensureModQueueSchema } = await import('../../cloud/src/modQueues');
  await ensureModQueueSchema(f.db);
  f.sqlite.exec("INSERT INTO mod_queues(user_id,created_at,updated_at) VALUES(4,1,1)");
  // Empty self-created mod queue must not unlock 100 MiB event_media upload.
  expect((await upload('other')).status).toBe(403);
  f.sqlite.exec("INSERT INTO mod_queue_submissions(id,queue_user_id,submitter_id,source_type,created_at,updated_at) VALUES('sub-other',4,2,'link',1,1)");
  expect((await upload('other')).status).toBe(201);
  const insert = f.sqlite.prepare("INSERT INTO event_media VALUES(?,?,'image/png',1,3,0)");
  for (let i = 0; i < 49; i++) insert.run('id' + i, 'key' + i);
  expect((await Promise.all([upload('reviewer'), upload('reviewer')])).map(r => r.status).sort()).toEqual([201,413]);
  f.sqlite.exec("DELETE FROM event_media WHERE id LIKE 'id%'; UPDATE event_media SET size=104857600 WHERE uploaded_by=3");
  expect((await upload('reviewer')).status).toBe(413);
  f.sqlite.exec('UPDATE event_media SET uploaded_by=1,size=2147483648');
  expect((await upload('reviewer')).status).toBe(507);
  expect(f.store.size).toBe(2);
});

it('collects only old unreferenced media, retaining failed R2 deletions', async () => {
  const f = await setup();
  await f.create({ body: 'image /api/events/media/used.png' });
  const ins = f.sqlite.prepare("INSERT INTO event_media VALUES(?,?,'image/png',1,1,?)");
  for (const id of ['used.png','orphan.png','retry.png','fresh.png']) ins.run(id,id,id === 'fresh.png' ? Date.now() : 0);
  const del = vi.spyOn(f.env.SOUNDS, 'delete').mockImplementation(async key => {
    if (key === 'retry.png') throw Error('busy');
  });
  const { cleanupOrphanEventMedia } = await import('../../cloud/src/eventPosts');
  expect(await cleanupOrphanEventMedia(f.env)).toEqual({ deleted: 1 });
  expect(del.mock.calls.map(call => call[0]).sort()).toEqual(['orphan.png','retry.png']);
  expect(f.sqlite.prepare('SELECT id FROM event_media ORDER BY id').all().map(r => r.id)).toEqual(['fresh.png','retry.png','used.png']);
});

it('rechecks old pending media deletions after a previous restore reattached the image',async()=>{
  const f=await setup();
  const p=await f.create();
  const id=crypto.randomUUID()+'.png',key='event-posts/media/'+id;
  f.sqlite.prepare("INSERT INTO event_media VALUES(?,?,'image/png',1,1,0)").run(id,key);
  const {cleanupOrphanEventMedia}=await import('../../cloud/src/eventPosts');
  const deletion=vi.spyOn(f.env.SOUNDS,'delete').mockRejectedValueOnce(new Error('retry'));
  await cleanupOrphanEventMedia(f.env);
  expect(f.sqlite.prepare('SELECT id FROM event_media_gc').get()).toEqual({id});
  f.sqlite.prepare('UPDATE event_posts SET body=? WHERE id=?').run('![](/api/events/media/'+id+')',p.id);
  for(let i=0;i<2;i++)expect(await cleanupOrphanEventMedia(f.env)).toEqual({deleted:0});
  expect(deletion).toHaveBeenCalledOnce();
  expect(f.sqlite.prepare('SELECT id FROM event_media').get()).toEqual({id});
});

it('serializes adoption of a draft image with collection, and retries a failed delete', async () => {
  const f = await setup();
  const p = await f.create();
  const id = crypto.randomUUID() + '.png';
  const body = '![](/api/events/media/' + id + ')';
  f.sqlite.prepare("INSERT INTO event_media VALUES(?,?,'image/png',1,1,0)").run(id,id);
  const { cleanupOrphanEventMedia } = await import('../../cloud/src/eventPosts');
  const patch = (value: string) => f.call('PATCH','/posts/'+p.id,'admin',{body:value});
  expect((await patch(body)).status).toBe(200);
  expect(await cleanupOrphanEventMedia(f.env)).toEqual({deleted:0});
  expect((await patch('removed')).status).toBe(200);
  vi.spyOn(f.env.SOUNDS,'delete').mockImplementationOnce(async () => {
    expect((await patch(body)).status).toBe(409);
    throw Error('temporary');
  });
  expect(await cleanupOrphanEventMedia(f.env)).toEqual({deleted:0});
  expect((await patch(body)).status).toBe(409);
  expect(await cleanupOrphanEventMedia(f.env)).toEqual({deleted:1});
  expect((await patch(body)).status).toBe(409);
});

it('records an archive before R2 PUT and reclaims abandoned uploads without removing committed or fresh files', async () => {
  const f = await setup();
  const p = await f.create({featureType:'beatmap_review'});
  const put = f.env.SOUNDS.put.bind(f.env.SOUNDS);
  vi.spyOn(f.env.SOUNDS,'put').mockImplementationOnce(async (key,body,opts) => {
    expect(f.sqlite.prepare('SELECT reclaiming FROM event_review_osz_uploads WHERE r2_key=?').get(key)).toEqual({reclaiming:0});
    return put(key,body,opts);
  });
  expect((await f.call('POST','/posts/'+p.id+'/review/submissions','mapper',archive())).status).toBe(201);
  const committed = [...f.store.keys()][0];
  expect(f.sqlite.prepare('SELECT * FROM event_review_osz_uploads').all()).toHaveLength(0);
  for (const [key,age] of [['abandoned',0],['active',Date.now()]] as const) {
    f.sqlite.prepare('INSERT INTO event_review_osz_uploads(r2_key,submitter_id,size,created_at) VALUES(?,2,5,?)').run(key,age);
    f.store.set(key,new Blob(['x']));
  }
  const {cleanupExpiredEventReviewOsz} = await import('../../cloud/src/eventReviews');
  vi.spyOn(f.env.SOUNDS,'delete').mockRejectedValueOnce(Error('temporary'));
  expect(await cleanupExpiredEventReviewOsz(f.env)).toBe(0);
  expect(await cleanupExpiredEventReviewOsz(f.env)).toBe(1);
  expect(f.store.has('abandoned')).toBe(false);
  expect(f.store.has(committed)).toBe(true);
  expect(f.store.has('active')).toBe(true);
});

it('compares the admin editor token and rejects invalid covers, dates and review config lengths', async () => {
  const f = await setup();
  const p = await f.create({ featureType: 'beatmap_review' });
  expect(p.editToken).toEqual(expect.any(String));
  const path = '/posts/' + p.id;
  const patch = (data: object) => f.call('PATCH', path, 'admin', data);
  expect((await patch({editToken: p.editToken, title: 'new'})).status).toBe(200);
  expect((await patch({editToken: p.editToken, title: 'stale'})).status).toBe(409);
  expect((await (await f.call('GET', path)).json()).post).not.toHaveProperty('editToken');
  for (const value of [{editToken: 1}, {publishedAt: -1}, {publishedAt: Date.now()+120000},
    {coverImage: 'https://example.org/img'}, {reviewConfig: {qqGroup: 'x'.repeat(33)}}]) {
    expect((await patch(value)).status).toBe(422);
  }
});

it('enforces active archive budgets and frees admission for withdrawing submissions', async () => {
  const f = await setup();
  const p = await f.create({featureType: 'beatmap_review', reviewConfig: {maxPerUser: 10}});
  const path = '/posts/' + p.id + '/review/submissions';
  const addFile = () => f.call('POST', path, 'mapper', archive());
  for (let i=0; i<4; i++) expect((await addFile()).status).toBe(201);
  expect((await Promise.all([addFile(),addFile()])).map(r=>r.status).sort()).toEqual([201,429]);
  expect(f.store.size).toBe(5);
  f.sqlite.exec("UPDATE event_review_submissions SET submitter_id=1,osz_size=4294967296");
  expect((await addFile()).status).toBe(507);
  f.sqlite.exec("UPDATE event_review_submissions SET osz_size=0,osz_expired=1,withdrawing=1,submitter_id=2; UPDATE event_review_configs SET max_per_user=1");
  expect((await addFile()).status).toBe(201);
});

it('honors the withdrawal grace period and resumes deleted post cleanup', async () => {
  const f = await setup();
  const p = await f.create({featureType:'beatmap_review'});
  await f.call('POST','/posts/'+p.id+'/review/submissions','mapper',archive());
  f.sqlite.prepare('UPDATE event_review_submissions SET withdrawing=1,updated_at=?').run(Date.now());
  const {cleanupExpiredEventReviewOsz} = await import('../../cloud/src/eventReviews');
  expect(await cleanupExpiredEventReviewOsz(f.env)).toBe(0);
  expect(await cleanupExpiredEventReviewOsz(f.env,Date.now()+301000)).toBe(1);
  await f.call('POST','/posts/'+p.id+'/review/submissions','mapper',archive());
  vi.spyOn(f.env.SOUNDS,'delete').mockRejectedValueOnce(Error('unavailable'));
  expect((await f.call('DELETE','/posts/'+p.id,'admin')).status).toBe(500);
  const {cleanupDeletingEventPosts} = await import('../../cloud/src/eventPosts');
  await cleanupDeletingEventPosts(f.env);
  expect(f.store.size).toBe(0);
  expect(f.sqlite.prepare('SELECT id FROM event_posts').all()).toEqual([]);
});

it('exposes an expired deadline and rejects oversized submission notes', async () => {
  const f = await setup();
  const p = await f.create({featureType:'beatmap_review'});
  const form = archive();
  form.set('note','x'.repeat(501));
  expect((await f.call('POST','/posts/'+p.id+'/review/submissions','mapper',form)).status).toBe(422);
  f.sqlite.exec('UPDATE event_review_configs SET deadline_at=1');
  expect((await (await f.call('GET','/manageable-reviews','admin')).json()).events[0]).toMatchObject({isOpen:false,deadlineAt:1});
});

it('skips write batches for an empty legacy config and migrates reviewer notes before the marker', async () => {
  const f = await setup();
  const {ensureNewcomerEventSchema} = await import('../../cloud/src/newcomerEvent');
  const {ensureEventPostsSchema} = await import('../../cloud/src/eventPosts');
  await ensureNewcomerEventSchema(f.db);
  f.sqlite.exec('DELETE FROM newcomer_event_config');
  await ensureEventPostsSchema(f.db);
  const batch = vi.spyOn(f.db,'batch');
  await ensureEventPostsSchema(f.db);
  expect(batch).not.toHaveBeenCalled();
  f.sqlite.exec("INSERT INTO newcomer_event_config(id,updated_at) VALUES(1,1); INSERT INTO newcomer_event_submissions(id,submitter_id,qq_number,source_type,reviewed_by,review_note,created_at,updated_at) VALUES('old',2,'12345','link',3,'history',1,2)");
  await ensureEventPostsSchema(f.db);
  expect(f.sqlite.prepare('SELECT reviewer_id,note FROM event_review_submission_notes').get()).toEqual({reviewer_id:3,note:'history'});
  f.sqlite.exec("INSERT INTO newcomer_event_submissions(id,submitter_id,qq_number,source_type,created_at,updated_at) VALUES('old',2,'12345','link',1,2)");
  expect((await f.call('DELETE','/posts/newcomer-event/review/submissions/old','mapper')).status).toBe(200);
  expect(f.sqlite.prepare('SELECT id FROM newcomer_event_submissions').all()).toEqual([]);
});

it.each(['/media', '/posts/post/comments','/posts/post/review/submissions','/newcomer/submissions'])(
  'counts event POST %s against the content bucket', async path => {
    const f = await setup();
    Object.assign(f.env,{RATE_LIMITS:'on',RATE_LIMIT_CONTENT:'1'});
    await f.call('POST',path,'mapper',{});
    expect((await f.call('POST',path,'mapper',{})).status).toBe(429);
  },
);

it('protects images referenced by cover, summary review, personal review or queue owner note', async () => {
  const f = await setup();
  const { ensureModQueueSchema } = await import('../../cloud/src/modQueues');
  const { cleanupOrphanEventMedia } = await import('../../cloud/src/eventPosts');
  await ensureModQueueSchema(f.db);
  const p = await f.create({featureType:'beatmap_review'});
  const id = (await (await f.call('POST','/posts/'+p.id+'/review/submissions','mapper',archive())).json()).submission.id;
  const ins = f.sqlite.prepare("INSERT INTO event_media VALUES(?,?,'image/png',1,1,0)");
  for (const key of ['cover','summary','personal','owner','orphan']) ins.run(key,key);
  f.sqlite.prepare("UPDATE event_posts SET cover_image='/api/events/media/cover' WHERE id=?").run(p.id);
  f.sqlite.prepare("UPDATE event_review_submissions SET review_note='![](/api/events/media/summary)' WHERE id=?").run(id);
  f.sqlite.prepare("INSERT INTO event_review_submission_notes(submission_id,reviewer_id,note,updated_at) VALUES(?,1,'/api/events/media/personal',1)").run(id);
  f.sqlite.exec("INSERT INTO mod_queues(user_id,created_at,updated_at) VALUES(1,0,0); INSERT INTO mod_queue_submissions(id,queue_user_id,submitter_id,source_type,created_at,updated_at,owner_note) VALUES('sub',1,2,'link',0,0,'/api/events/media/owner')");
  expect(await cleanupOrphanEventMedia(f.env,{limit:1})).toEqual({deleted:1});
  expect(f.sqlite.prepare('SELECT id FROM event_media ORDER BY id').all().map(r=>r.id)).toEqual(['cover','owner','personal','summary']);
});

it('resumes after a later R2 chunk fails without re-deleting completed chunks', async () => {
  const f = await setup();
  const p = await f.create({featureType:'beatmap_review'});
  const insert = f.sqlite.prepare("INSERT INTO event_review_submissions(id,post_id,submitter_id,qq_number,source_type,osz_r2_key,created_at,updated_at) VALUES(?,?,2,'12345','osz',?,1,1)");
  for (let i=0;i<101;i++) insert.run('s'+i,p.id,'key'+i);
  const del = vi.spyOn(f.env.SOUNDS,'delete').mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('busy'));
  expect((await f.call('DELETE','/posts/'+p.id,'admin')).status).toBe(500);
  expect(f.sqlite.prepare('SELECT count(osz_r2_key) AS n FROM event_review_submissions').get()?.n).toBe(1);
  const {cleanupDeletingEventPosts} = await import('../../cloud/src/eventPosts');
  await cleanupDeletingEventPosts(f.env);
  expect(del.mock.calls.map(([keys]) => keys.length)).toEqual([100,1,1]);
});

it('supports Google Forms-style pure form schemas, custom answers, and legacy compatibility', async () => {
  const f = await setup();
  const formSchema = {
    version: 1,
    enableReview: false,
    hasDeadline: false,
    hasLimit: true,
    blocks: [
      { id: 'notice', type: 'text_notice', title: '说明', description: '自由报名' },
      { id: 'nick', type: 'short_text', title: '联系昵称', description: '', placeholder: '', required: true, maxLength: 64 },
      { id: 'role', type: 'single_choice', title: '意向', description: '', options: ['参赛', '帮忙'], required: true },
      { id: 'ok', type: 'checkbox_confirm', title: '确认', description: '', checkLabel: '已知悉', required: true },
    ],
  };
  const p = await f.create({
    featureType: 'beatmap_review',
    reviewConfig: {
      title: '自由报名表',
      description: '活动报名说明',
      qqGroup: '',
      qqGroupNote: '',
      isOpen: true,
      requireQq: false,
      deadlineAt: null,
      maxPerUser: 2,
      formSchema,
    },
  });
  const base = '/posts/' + p.id;
  const before = await (await f.call('GET', base)).json();
  expect(before.post.reviewSummary).toMatchObject({ hasBeatmap: false, enableReview: false });
  expect(before.review.config.formSchema).toEqual(formSchema);

  // Missing required fields -> 422
  expect((await f.call('POST', base + '/review/submissions', 'mapper', {
    sourceType: 'form',
    formAnswers: { nick: 'Alice' },
  })).status).toBe(422);

  // Valid pure form submission -> 201
  const createdRes = await f.call('POST', base + '/review/submissions', 'mapper', {
    sourceType: 'form',
    formAnswers: { nick: 'Alice', role: '参赛', ok: true },
  });
  expect(createdRes.status).toBe(201);
  const created = (await createdRes.json()).submission;
  expect(created.sourceType).toBe('form');
  expect(created.title).not.toContain('Alice');
  expect(created.title).toContain('的提交');
  expect(created.formAnswers).toEqual({ nick: 'Alice', role: '参赛', ok: true });

  // Review endpoints are blocked while enableReview is false
  expect((await f.call('PATCH', base + '/review/submissions/' + created.id, 'admin', { status: 'approved' })).status).toBe(409);

  // Anonymous viewer cannot read private formAnswers
  const anonDetail = await (await f.call('GET', base)).json();
  expect(anonDetail.review.submissions[0].formAnswers).toBeNull();
  // Admin can read formAnswers
  const adminDetail = await (await f.call('GET', base, 'admin')).json();
  expect(adminDetail.review.submissions[0].formAnswers).toEqual({ nick: 'Alice', role: '参赛', ok: true });

  // Concurrent form_schema_json update between validation and INSERT returns 409
  const origPrepare = f.db.prepare.bind(f.db);
  let bumped = false;
  const spy = vi.spyOn(f.db, 'prepare').mockImplementation((sql: string) => {
    if (!bumped && sql.includes('INSERT INTO event_review_submissions')) {
      bumped = true;
      f.sqlite.prepare("UPDATE event_review_configs SET form_schema_json = json_set(form_schema_json, '$.hasDeadline', json('true')) WHERE post_id = ?").run(p.id);
    }
    return origPrepare(sql);
  });
  try {
    expect((await f.call('POST', base + '/review/submissions', 'mapper', {
      sourceType: 'form',
      formAnswers: { nick: 'Bob', role: '参赛', ok: true },
    })).status).toBe(409);
  } finally {
    spy.mockRestore();
  }
});

it('validates custom answers alongside beatmap archive submissions and disables QQ requirement when formSchema is active', async () => {
  const f = await setup();
  const formSchema = {
    version: 1,
    enableReview: true,
    hasDeadline: false,
    hasLimit: true,
    blocks: [
      { id: 'bm', type: 'beatmap', title: '谱面', description: '', allowLink: false, allowOsz: true, required: true },
      { id: 'tag', type: 'short_text', title: '标签', description: '', placeholder: '', required: true, maxLength: 50 },
    ],
  };
  const p = await f.create({
    featureType: 'beatmap_review',
    reviewConfig: {
      title: '自定义谱面审核',
      description: '',
      qqGroup: '',
      qqGroupNote: '',
      isOpen: true,
      requireQq: true,
      deadlineAt: null,
      maxPerUser: 2,
      formSchema,
    },
  });
  const base = '/posts/' + p.id + '/review/submissions';
  // Link disabled by block config
  expect((await f.call('POST', base, 'mapper', {
    sourceType: 'link',
    osuUrl: 'https://osu.ppy.sh/beatmapsets/1',
    formAnswers: { tag: 'tech' },
  })).status).toBe(422);

  // Missing required custom field -> 422
  const badForm = archive();
  badForm.delete('qqNumber');
  expect((await f.call('POST', base, 'mapper', badForm)).status).toBe(422);

  // Valid archive + custom answers with NO qqNumber
  const okForm = archive();
  okForm.delete('qqNumber');
  okForm.set('formAnswers', JSON.stringify({ tag: 'stream' }));
  const okRes = await f.call('POST', base, 'mapper', okForm);
  expect(okRes.status).toBe(201);
  const sub = (await okRes.json()).submission;
  expect(sub.sourceType).toBe('osz');
  expect(sub.formAnswers).toEqual({ tag: 'stream' });
});
