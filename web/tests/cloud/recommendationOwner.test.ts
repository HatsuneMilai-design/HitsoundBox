import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getRecommendation } from '../../cloud/src/db';
import { apiRecommendationsList } from '../../cloud/src/recs';
import { securityDbFixture } from './securityDbFixture';

let fixture: ReturnType<typeof securityDbFixture>;
beforeEach(() => {
  fixture = securityDbFixture();
  fixture.sqlite.exec(`
    INSERT INTO users(id, osu_id, username, avatar) VALUES
      (2,12345,'Player','https://a.ppy.sh/12345'), (3,67890,'Other','https://a.ppy.sh/67890');
    INSERT INTO beatmap_recommendations(id,user_id,beatmapset_id,osu_url) VALUES
      (1,2,39804,'https://osu.ppy.sh/beatmapsets/39804'),
      (2,3,39805,'https://osu.ppy.sh/beatmapsets/39805');
  `);
});
afterEach(() => fixture.sqlite.close());

describe('推荐人主页身份', () => {
  it('公开列表和用户筛选返回对应 osu! ID，保留站内 user_id 的原含义', async () => {
    for (const suffix of ['', '?user_id=2']) {
      const request = new Request(`https://local/api/recommendations${suffix}`);
      const response = await apiRecommendationsList(request, fixture.env, new URL(request.url));
      expect(response.status).toBe(200);
      const { recommendations } = await response.json() as { recommendations: Record<string, unknown>[] };
      expect(recommendations.find((rec) => rec.id === 1)).toMatchObject({
        user_id: 2, owner_osu_id: 12345, owner_username: 'Player', owner_avatar: 'https://a.ppy.sh/12345',
      });
      if (suffix) expect(recommendations).toHaveLength(1);
      else expect(recommendations.find((rec) => rec.id === 2)).toMatchObject({ user_id: 3, owner_osu_id: 67890 });
    }
  });

  it('创建／更新所用单条读取也返回相同身份，避免新卡片缺少主页入口', async () => {
    expect(await getRecommendation(fixture.db, 1)).toMatchObject({
      user_id: 2, owner_osu_id: 12345, owner_username: 'Player', owner_avatar: 'https://a.ppy.sh/12345',
    });
    expect(await getRecommendation(fixture.db, 999)).toBeNull();
  });
});
