import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession } from '../../cloud/src/db';
import { ensureFavoriteBeatmaps } from '../../cloud/src/favoriteBeatmaps';
import { apiFavoritesMine, apiFavoriteToggle } from '../../cloud/src/social';
import { securityDbFixture } from './securityDbFixture';

let fixture: ReturnType<typeof securityDbFixture>;
let token: string;
beforeEach(async () => {
  fixture = securityDbFixture();
  fixture.sqlite.exec("INSERT INTO users(id, osu_id, username, role) VALUES(1,101,'viewer','user'),(2,102,'mapper','user')");
  token = await createSession(fixture.db, 1);
});
afterEach(() => { fixture.sqlite.close(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const toggle = (extra: Record<string, unknown> = {}, session = token) => apiFavoriteToggle(new Request('https://example.test/api/favorites/toggle', {
  method: 'POST', headers: { Cookie: `osl_session=${session}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ targetType: 'beatmap', targetId: '123', ...extra }),
}), fixture.env);

const mine = async () => {
  const url = new URL('https://example.test/api/favorites/mine?type=beatmap');
  return (await (await apiFavoritesMine(new Request(url, { headers: { Cookie: `osl_session=${token}` } }), fixture.env, url)).json()).beatmap;
};

function officialApi() {
  fixture.env.OSU_CLIENT_ID = 'favorite-fixture';
  fixture.env.OSU_CLIENT_SECRET = 'fixture-secret';
  const outbound = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === 'https://osu.ppy.sh/oauth/token') {
      const body = new URLSearchParams(String(init?.body));
      expect(body.get('client_id')).toBe('favorite-fixture');
      expect(body.get('client_secret')).toBe('fixture-secret');
      return Response.json({ access_token: 'official-token', expires_in: 3600 });
    }
    expect(url).toBe('https://osu.ppy.sh/api/v2/beatmapsets/123');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer official-token' });
    return Response.json({
      id: 123, title: 'Official title', artist: 'Official artist', creator: 'Official mapper', bpm: 180,
      covers: { card: 'https://assets.ppy.sh/beatmaps/123/covers/card.jpg' },
      beatmaps: [
        { id: 456, mode: 'osu', version: 'Easy', difficulty_rating: 2 },
        { id: 457, mode: 'osu', version: 'Insane', difficulty_rating: 5 },
        { id: 458, mode: 'mania', version: 'Another mode', difficulty_rating: 8 },
      ],
    });
  });
  vi.stubGlobal('fetch', outbound);
  return outbound;
}

describe('个人主页官网作品收藏元数据', () => {
  it('无推荐的官网作品首次收藏取官方元数据并存独立快照，忽略伪造客户端字段', async () => {
    const outbound = officialApi();
    const result = await toggle({ title: 'Forged title', mapper: 'Forged mapper', beatmap_id: 458, source: { title: 'Forged' } });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ favorited: true, count: 1 });
    expect(outbound).toHaveBeenCalledTimes(2);
    expect(await mine()).toMatchObject([{
      user_id: 1, target_id: '123', beatmapset_id: 123, beatmap_id: 457,
      title: 'Official title', artist: 'Official artist', mapper: 'Official mapper', difficulty: 'Insane',
      background: 'https://assets.ppy.sh/beatmaps/123/covers/card.jpg', preview_url: 'https://b.ppy.sh/preview/123.mp3',
      bpm: 180, stars: 5, osu_url: 'https://osu.ppy.sh/beatmapsets/123',
    }]);
    expect(outbound).toHaveBeenCalledTimes(2);
    expect(fixture.sqlite.prepare('SELECT * FROM beatmap_recommendations').all()).toEqual([]);
  });

  it('已有服务器推荐时优先使用最近推荐，读取后推荐被删除仍原子保存已读元数据', async () => {
    fixture.sqlite.exec(`INSERT INTO beatmap_recommendations(id,user_id,beatmapset_id,title,difficulty,osu_url)
      VALUES(1,2,123,'Earlier','Easy','https://osu.ppy.sh/beatmapsets/123'),
      (2,2,123,'Latest','Hard','https://osu.ppy.sh/beatmapsets/123')`);
    await ensureFavoriteBeatmaps(fixture.db);
    const batch = fixture.db.batch.bind(fixture.db);
    vi.spyOn(fixture.db, 'batch').mockImplementationOnce(async (statements) => {
      fixture.sqlite.exec('DELETE FROM beatmap_recommendations');
      return batch(statements);
    });
    const outbound = vi.fn(); vi.stubGlobal('fetch', outbound);
    expect((await toggle()).status).toBe(200);
    expect(await mine()).toMatchObject([{ title: 'Latest', difficulty: 'Hard' }]);
    expect(outbound).not.toHaveBeenCalled();
  });

  it('无 OAuth 配置时使用现有官网 HTML 元数据入口', async () => {
    const outbound = vi.fn(async (url: string) => {
      expect(url).toBe('https://osu.ppy.sh/beatmapsets/123');
      return new Response('<meta property="og:title" content="Official artist - Graveyard title · beatmap info">');
    });
    vi.stubGlobal('fetch', outbound);
    expect((await toggle()).status).toBe(200);
    expect(await mine()).toMatchObject([{
      title: 'Graveyard title', artist: 'Official artist', difficulty: null,
      background: 'https://assets.ppy.sh/beatmaps/123/covers/card.jpg',
    }]);
    expect(outbound).toHaveBeenCalledTimes(1);
  });

  it.each(['http', 'network', 'empty'] as const)('官网异常 %s 明确失败且不创建空收藏', async (kind) => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (kind === 'network') throw new TypeError('fetch failed');
      return new Response(kind === 'empty' ? '<html>Maintenance</html>' : '', { status: kind === 'http' ? 503 : 200 });
    }));
    const result = await toggle();
    expect(result.status).toBe(502);
    expect((await result.json()).error).toContain('请稍后重试收藏');
    expect(fixture.sqlite.prepare('SELECT * FROM favorites').all()).toEqual([]);
  });

  it('官网不可用或原作品消失不妨碍取消，失效推荐 ID 也不阻止取消', async () => {
    officialApi();
    expect((await toggle()).status).toBe(200);
    const outbound = vi.fn(async () => { throw new Error('official is down'); });
    vi.stubGlobal('fetch', outbound);
    const result = await toggle({ recommendationId: 999 });
    expect(await result.json()).toEqual({ favorited: false, count: 0 });
    expect(fixture.sqlite.prepare('SELECT * FROM favorite_beatmap_snapshots').all()).toEqual([]);
    expect(outbound).not.toHaveBeenCalled();
  });

  it('官方快照写入失败时回滚收藏事务，不返回假成功', async () => {
    officialApi();
    await ensureFavoriteBeatmaps(fixture.db);
    fixture.sqlite.exec("CREATE TRIGGER reject_snapshot BEFORE INSERT ON favorite_beatmap_snapshots BEGIN SELECT RAISE(ABORT, 'fixture failure'); END");
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await toggle()).status).toBe(500);
    expect(fixture.sqlite.prepare('SELECT * FROM favorites').all()).toEqual([]);
    expect(fixture.sqlite.prepare('SELECT * FROM favorite_beatmap_snapshots').all()).toEqual([]);
  });

  it('非法推荐 ID 仍严格拒绝，不用官网回退掩盖错误来源', async () => {
    const outbound = vi.fn(); vi.stubGlobal('fetch', outbound);
    for (const recommendationId of [999, -1, '1']) expect((await toggle({ recommendationId })).status).toBe(422);
    expect(outbound).not.toHaveBeenCalled();
    expect(fixture.sqlite.prepare('SELECT * FROM favorites').all()).toEqual([]);
  });

  it('匿名和暂停账号在外发官网请求前拒绝', async () => {
    const outbound = vi.fn(); vi.stubGlobal('fetch', outbound);
    expect((await toggle({}, '')).status).toBe(401);
    fixture.sqlite.exec("UPDATE users SET status = 'suspended' WHERE id = 1");
    expect((await toggle()).status).toBe(403);
    expect(outbound).not.toHaveBeenCalled();
  });
});
