import { afterEach, describe, expect, it, vi } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { safeNextPath } from '../../cloud/src/auth';
import { createSession, listNotifications } from '../../cloud/src/db';
import worker from '../../cloud/src/worker';
import { securityDbFixture } from './securityDbFixture';

vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
vi.mock('../../cloud/src/beatmapInfo', async (original) => ({
  ...await original<typeof import('../../cloud/src/beatmapInfo')>(),
  fetchBeatmapInfo: vi.fn().mockResolvedValue({ title: 'Song', artist: 'Artist', beatmapsetId: 123 }),
}));

const link = { sourceType: 'link', osuUrl: 'https://osu.ppy.sh/beatmapsets/123', qqNumber: '12345', note: 'first' };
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
    async delete(key: string) { store.delete(key); },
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
    return worker.fetch(new Request('https://local.test/api/events/newcomer' + path, {
      method, headers, body: data instanceof FormData ? data : JSON.stringify(data),
    }), env, { waitUntil() {} } as unknown as ExecutionContext);
  }
  const get = async (who = '') => (await call('GET', '', who)).json();
  const submit = (data: unknown = link, who = 'mapper') => call('POST', '/submissions', who, data);
  const reviewer = () => call('POST', '/reviewers', 'admin', { osuId: 103 });
  return { ...f, env, store, call, get, submit, reviewer };
}

function archive(filename = 'map.osz', contents = zipSync({ 'map.osu': strToU8('[Metadata]\nTitle:Song') }, { level: 0 })) {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(contents)], filename));
  form.set('qqNumber', '12345');
  return form;
}

describe('新人地图投稿活动', () => {
  it('默认配置、空计数与登录跳转', async () => {
    const f = await setup();
    expect(await f.get()).toEqual({
      config: { title: 'osu! 新人地图审核投稿活动', description: '', qqGroup: '', qqGroupNote: '', isOpen: true, requireQq: true,
        deadlineAt: null, maxPerUser: 1, formSchema: null, updatedAt: expect.any(Number) },
      viewer: {
        canReview: false,
        canFinalize: false,
        canManageReviewers: false,
        isLead: false,
        isReviewer: false,
        isAdmin: false,
        myActiveCount: 0,
      },
      counts: { all: 0, pending: 0, approved: 0, rejected: 0 }, reviewers: [], submissions: [], nextCursor: null,
    });
    expect(safeNextPath('/newcomer-event')).toBe('/newcomer-event');
  });

  it('管理员配置夹限，关闭、过期和恰在截止时刻', async () => {
    const f = await setup();
    const config = { title: 'Event', description: 'Desc', qqGroup: '456', qqGroupNote: 'Join', isOpen: false,
      deadlineAt: null as number | null, maxPerUser: 100 };
    const put = (who = 'admin') => f.call('PUT', '/config', who, config);
    expect((await put('mapper')).status).toBe(403);
    expect((await put()).ok).toBe(true);
    expect((await f.get()).config).toMatchObject({ ...config, maxPerUser: 10 });
    expect((await f.submit()).status).toBe(409);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    Object.assign(config, { isOpen: true, deadlineAt: now - 1, maxPerUser: 0 });
    await put();
    expect((await f.submit()).status).toBe(409);
    config.deadlineAt = now;
    await put();
    expect((await f.get()).config.maxPerUser).toBe(1);
    expect((await f.submit()).status).toBe(409);
  });

  it('仅管理员维护审核员，撤销权限立即生效', async () => {
    const f = await setup();
    expect((await f.call('POST', '/reviewers', 'mapper', { osuId: 103 })).status).toBe(403);
    expect(await (await f.reviewer()).json()).toMatchObject({ reviewers: [{ osuId: 103, username: 'reviewer' }] });
    expect((await f.get('reviewer')).viewer.isReviewer).toBe(true);
    expect((await f.call('DELETE', '/reviewers/103', 'reviewer')).status).toBe(403);
    expect(await (await f.call('DELETE', '/reviewers/103', 'admin')).json()).toEqual({ reviewers: [] });
    expect((await f.get('reviewer')).viewer.canReview).toBe(false);
  });

  it.each([undefined, null, '', '   ', '01234', '1234', '1234567890123456', 12345])('拒绝非法 QQ %s', async qqNumber => {
    expect((await (await setup()).submit({ ...link, qqNumber })).status).toBe(422);
  });

  it('关闭 QQ 必填后接受不带 QQ 的链接和附件，空串只留在库内', async () => {
    const f = await setup();
    const config = { ...(await f.get()).config, requireQq: false, maxPerUser: 3 };
    expect((await f.call('PUT', '/config', 'admin', config)).status).toBe(200);
    const osz = archive();
    osz.delete('qqNumber');
    for (const input of [{ ...link, qqNumber: undefined }, { ...link, qqNumber: null }, osz]) {
      const res = await f.submit(input);
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ submission: { qqNumber: null } });
    }
    expect(f.sqlite.prepare("SELECT COUNT(*) AS n FROM event_review_submissions WHERE qq_number=''").get()).toEqual({ n: 3 });
  });

  it('选填 QQ 也校验格式与类型，合法号码仅本人、审核员和管理员可见', async () => {
    const f = await setup();
    await f.reviewer();
    const config = { ...(await f.get()).config, requireQq: false };
    expect((await f.call('PUT', '/config', 'admin', config)).status).toBe(200);
    for (const qqNumber of ['01234', '1234', 'abc', 12345, {}]) {
      expect((await f.submit({ ...link, qqNumber })).status).toBe(422);
    }
    expect((await f.submit({ ...link, qqNumber: ' 12345 ' })).status).toBe(201);
    for (const who of ['mapper', 'reviewer', 'admin', 'other', '']) {
      expect((await f.get(who)).submissions[0].qqNumber).toBe(['other', ''].includes(who) ? null : '12345');
    }
  });

  it('匿名不能投稿，QQ 仅本人、审核员和管理员可读', async () => {
    const f = await setup();
    expect((await f.submit(link, '')).status).toBe(401);
    expect((await f.submit()).status).toBe(201);
    await f.reviewer();
    for (const who of ['', 'other', 'mapper', 'admin', 'reviewer']) {
      const res = await f.call('GET', '', who);
      expect(res.headers.get('cache-control')).toContain('no-store');
      const { submissions: [s] } = await res.json();
      expect(s).toMatchObject({ sourceType: 'link', title: 'Song', beatmapsetId: 123, status: 'pending',
        qqNumber: ['', 'other'].includes(who) ? null : '12345', isMine: who === 'mapper' });
      expect(s).not.toHaveProperty('qq_number');
    }
  });

  it('并发抢最后一个名额只接受一份，失败的附件不会残留', async () => {
    const f = await setup();
    await f.get();
    const responses = await Promise.all([f.submit(archive()), f.submit(archive())]);
    expect(responses.map(r => r.status).sort()).toEqual([201, 409]);
    expect(f.store.size).toBe(1);
    expect((await f.get('mapper')).viewer.myActiveCount).toBe(1);
  });

  it('三态审核、仅备注变化、重复审核与本人审核的通知语义', async () => {
    const f = await setup();
    await f.reviewer();
    await f.submit();
    const [s] = (await f.get()).submissions;
    const path = '/submissions/' + s.id;
    const patch = (data: unknown, who = 'reviewer') => f.call('PATCH', path, who, data);
    expect((await patch({ status: 'approved' }, 'other')).status).toBe(403);
    expect((await patch({ status: 'read' })).status).toBe(422);
    expect((await patch({ status: 'approved' })).status).toBe(403);
    expect((await patch({ vote: 'approve', reviewNote: 'ok' })).status).toBe(200);
    expect((await patch({ status: 'approved' }, 'admin')).status).toBe(200);
    expect((await f.submit()).status).toBe(409);
    expect((await f.call('DELETE', path, 'mapper')).status).toBe(403);
    expect((await patch({ reviewNote: 'ok' })).ok).toBe(true);
    await patch({ reviewNote: 'ok' });
    const notes = (await listNotifications(f.db, 2)).items;
    expect(notes).toHaveLength(2);
    expect(notes.find(n => n.payload?.reviewNote === 'ok')).toMatchObject({ type: 'newcomer_event_review', payload: { submissionId: s.id, title: 'Song',
      status: 'pending', reviewNote: 'ok', from: { osuId: 103, username: 'reviewer' } } });
    expect((await patch({ status: 'pending' }, 'admin')).status).toBe(200);
    expect((await f.get()).counts.pending).toBe(1);
    expect((await patch({ status: 'rejected' }, 'admin')).status).toBe(200);
    expect((await f.get('mapper')).viewer.myActiveCount).toBe(0);
    expect((await f.submit()).status).toBe(201);
    await f.call('POST', '/reviewers', 'admin', { osuId: 102 });
    const count = (await listNotifications(f.db, 2)).items.length;
    await patch({ reviewNote: 'self' }, 'mapper');
    expect((await listNotifications(f.db, 2)).items).toHaveLength(count);
    expect((await f.call('DELETE', path, 'admin')).ok).toBe(true);
  });

  it('无效归档被拒绝且清除暂存文件', async () => {
    const f = await setup();
    expect((await f.submit(archive('file.osu'))).status).toBe(422);
    expect((await f.submit(archive('bad.osz', zipSync({ 'readme.txt': strToU8('empty') })))).status).toBe(422);
    expect(f.store.size).toBe(0);
  });

  it('R2 附件缺失后列表同步为过期，同时保留投稿记录', async () => {
    const f = await setup();
    expect((await f.submit(archive())).status).toBe(201);
    const [s] = (await f.get('mapper')).submissions;
    expect(s.canAccessOsz).toBe(true);
    f.store.clear();
    expect((await f.call('GET', '/submissions/' + s.id + '/osz', 'mapper')).status).toBe(410);
    expect((await f.get('mapper')).submissions[0]).toMatchObject({ id: s.id, oszExpired: true, canAccessOsz: false });
  });

  it('附件下载、过期先于定时清理、投稿人撤回', async () => {
    const f = await setup();
    expect((await f.submit(archive())).status).toBe(201);
    await f.reviewer();
    const [s] = (await f.get('mapper')).submissions;
    const path = '/submissions/' + s.id;
    for (const who of ['reviewer', 'mapper', 'admin', 'other', '']) {
      const res = await f.call('GET', path + '/osz', who);
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
      expect((await res.arrayBuffer()).byteLength).toBe(s.oszSize);
    }
    expect((await f.get()).submissions[0]).toMatchObject({
      id: s.id, canAccessOsz: true, qqNumber: null, canReview: false, canWithdraw: false,
    });
    expect((await f.call('DELETE', path)).status).toBe(401);
    expect((await f.call('DELETE', path, 'other')).status).toBe(403);
    f.sqlite.prepare('UPDATE event_review_submissions SET osz_expires_at=0 WHERE id=?').run(s.id);
    expect((await f.get('mapper')).submissions[0]).toMatchObject({ canAccessOsz: false, oszExpired: true });
    expect((await f.call('GET', path + '/osz', 'mapper')).status).toBe(410);
    expect((await f.call('GET', path + '/osz')).status).toBe(410);
    const { cleanupExpiredNewcomerEventOsz } = await import('../../cloud/src/newcomerEvent');
    expect(await cleanupExpiredNewcomerEventOsz(f.env)).toBe(1);
    expect(f.store.size).toBe(0);
    expect((await f.call('DELETE', path, 'mapper')).ok).toBe(true);
    expect((await f.get()).counts.all).toBe(0);
    expect((await f.call('GET', path + '/osz')).status).toBe(404);
  });
});
