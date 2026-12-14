import { expect, it, vi } from 'vitest';
import { securityDbFixture } from './securityDbFixture';
import { createSession } from '../../cloud/src/db';
import { ensureEventPostsSchema } from '../../cloud/src/eventPostSchema';
import { eventPostsRoute } from '../../cloud/src/eventPosts';
import { apiModQueueByUser, ensureModQueueSchema } from '../../cloud/src/modQueues';
import { DETAIL_PAGE_SIZE } from '../../cloud/src/pageCursor';

vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));

it('pages 12,000 synthetic rows per collection, including tied timestamps and private submissions', async () => {
  const { sqlite, db, env } = securityDbFixture();
  try {
    sqlite.exec("INSERT INTO users(id,osu_id,username) VALUES(1,1001,'fixture-owner'),(2,1002,'fixture-a'),(3,1003,'fixture-b')");
    await ensureEventPostsSchema(db);
    await ensureModQueueSchema(db);
    sqlite.exec(`CREATE TEMP TABLE seq AS WITH RECURSIVE t(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM t WHERE n<12000) SELECT n FROM t;
      INSERT INTO event_posts(id,author_id,title,body,category,feature_type,published_at,created_at,updated_at)
      VALUES('page-test',1,'title','body','event','beatmap_review',1,1,1);
      INSERT INTO event_review_configs(post_id,updated_at) VALUES('page-test',1);
      INSERT INTO mod_queues(user_id,submissions_public,created_at,updated_at) VALUES(1,1,1,1);
      INSERT INTO event_post_comments(id,post_id,author_id,body,created_at)
      SELECT printf('%06d',n),'page-test',2,'synthetic comment',n/150 FROM seq ORDER BY n;
      INSERT INTO event_review_submissions(id,post_id,submitter_id,qq_number,source_type,created_at,updated_at)
      SELECT printf('%06d',n),'page-test',2,'fixture','link',n/150,1 FROM seq;
      INSERT INTO event_review_submission_notes(submission_id,reviewer_id,note,updated_at)
      SELECT printf('%06d',n),1,'fixture note',1 FROM seq;
      INSERT INTO mod_queue_submissions(id,queue_user_id,submitter_id,source_type,status,created_at,updated_at)
      SELECT printf('%06d',n),1,2+(n%2),'link',CASE WHEN n%3=0 THEN 'read' ELSE 'unread' END,n/150,1 FROM seq;`);
    const mine = 'osl_session=' + await createSession(db,2);
    async function call(path: string, cookie = '') {
      const req = new Request('https://local.test'+path, { headers: cookie ? { Cookie: cookie } : {} });
      return path.startsWith('/queue') ? apiModQueueByUser(req,env,'1001') : eventPostsRoute(req,env,new URL(req.url).pathname);
    }
    const event = '/api/events/posts/page-test';
    const summary = await (await call(event + '?view=summary')).json();
    expect(summary.post.commentCount).toBe(12000);
    expect(summary.comments).toBeUndefined();
    async function walk(path: string, param: string, result: 'comments'|'submissions', expected: number, cookie = '') {
      let cursor: string | null = null;
      const ids = new Set<string>();
      do {
        const response = await call(path+(cursor ? '?'+new URLSearchParams({[param]:cursor}) : ''),cookie);
        expect(response.status).toBe(200);
        const bytes = await response.arrayBuffer();
        expect(bytes.byteLength).toBeLessThan(100_000);
        const data = JSON.parse(new TextDecoder().decode(bytes));
        expect(data[result].length).toBeLessThanOrEqual(DETAIL_PAGE_SIZE);
        if (path === '/queue' && ids.size === 0 && !cookie) {
          sqlite.exec("UPDATE mod_queue_submissions SET status=CASE WHEN status='unread' THEN 'read' ELSE 'unread' END");
        }
        for (const row of data[result]) {
          if (ids.has(row.id)) throw new Error('duplicate page row');
          ids.add(row.id);
          if (cookie && row.submitter.osuId !== 1002) throw new Error('private row mismatch');
        }
        if (data.counts) expect(data.counts.pending).toBe(12000);
        cursor = data[result === 'comments' ? 'commentsNextCursor' : 'nextCursor'];
      } while (cursor);
      expect(ids.size).toBe(expected);
    }
    await walk(event+'/comments','commentsCursor','comments',12000);
    await walk(event+'/review','reviewCursor','submissions',12000);
    await walk('/queue','cursor','submissions',12000);
    const firstPage = await (await call('/queue')).json();
    sqlite.exec('UPDATE mod_queues SET submissions_public=0');
    const after = await (await call('/queue?'+new URLSearchParams({cursor:firstPage.nextCursor}))).json();
    expect(after.submissions).toEqual([]);
    expect(after.nextCursor).toBeNull();
    await walk('/queue','cursor','submissions',6000,mine);
    expect((await call(event+'/comments?commentsCursor=invalid')).status).toBe(422);
    expect((await call('/queue?cursor=invalid')).status).toBe(422);
  } finally { sqlite.close(); }
}, 90_000);
