import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { securityDbFixture } from './securityDbFixture';
import { searchAll } from '../../cloud/src/search';
import { ensureBeatmapMetadataSchema } from '../../cloud/src/beatmapMetadata';
import { ensureFavoriteBeatmaps } from '../../cloud/src/favoriteBeatmaps';

let fixture: ReturnType<typeof securityDbFixture>;
beforeEach(async () => {
  fixture = securityDbFixture();
  fixture.sqlite.exec("INSERT INTO users(id,osu_id,username) VALUES(1,1001,'MapperOne'),(2,1002,'MapperTwo')");
  await ensureBeatmapMetadataSchema(fixture.db);
  await ensureFavoriteBeatmaps(fixture.db);
});
afterEach(() => { fixture.sqlite.close(); vi.restoreAllMocks(); });

function recommendation(id: number, setId: number, title = 'Bright Night', userId = 1) {
  fixture.sqlite.prepare(`INSERT INTO beatmap_recommendations(id,user_id,beatmapset_id,title,artist,mapper,osu_url)
    VALUES(?,?,?,?,?,?,?)`).run(id, userId, setId, title, 'Sound Artist', 'Chart Mapper', `https://osu.ppy.sh/beatmapsets/${setId}`);
}
function metadata(setId: number, tags = 'synth space 100% under_score', genre = 'Electronic', language = 'Instrumental') {
  fixture.sqlite.prepare(`INSERT INTO osu_beatmap_metadata(beatmapset_id,tags,genre,genre_id,language,language_id,updated_at,official_metadata_complete)
    VALUES(?,?,?,?,?,?,?,1)`).run(setId, tags, genre, 10, language, 5, 1800000000000);
}
function favorite(id: number, userId: number, setId: number, title = 'Private Favorite') {
  fixture.sqlite.prepare("INSERT INTO favorites(id,user_id,target_type,target_id) VALUES(?,?,'beatmap',?)").run(id, userId, String(setId));
  fixture.sqlite.prepare('INSERT INTO favorite_beatmap_snapshots(favorite_id,beatmapset_id,title,osu_url) VALUES(?,?,?,?)')
    .run(id, setId, title, `https://osu.ppy.sh/beatmapsets/${setId}`);
}

describe('官方曲风与标签谱面搜索', () => {
  it('多词跨标题、歌手、谱师、官方标签按 AND 匹配，中文曲风与英文曲风等价', async () => {
    recommendation(11, 101); metadata(101);
    recommendation(12, 102, 'Other Night'); metadata(102, 'guitar live', 'Rock', 'English');
    const find = (q: string) => searchAll(fixture.db, q, null, {}, 'beatmaps');
    for (const query of ['电子', 'electronic', 'Night synth', 'Artist 电子', 'Mapper 纯音乐', '100%', 'under_score']) {
      expect((await find(query)).beatmaps?.map(row => row.beatmapset_id), query).toEqual([101]);
    }
    expect((await find('摇滚')).beatmaps?.map(row => row.beatmapset_id)).toEqual([102]);
    expect((await find('Night missing')).beatmaps).toEqual([]);
    expect((await find('100_')).beatmaps).toEqual([]);
    const hit = (await find('电子')).beatmaps?.[0];
    expect(hit).toMatchObject({ id: 11, owner_osu_id: 1001, genre: 'Electronic', tags: 'synth space 100% under_score', official_metadata_complete: true });
  });

  it('按谱面集去重并保留最新推荐真实 ID 和推荐人，缺失官方信息仍能查标题', async () => {
    recommendation(11, 101, 'Same Song'); recommendation(22, 101, 'Same Song', 2);
    favorite(30, 1, 101, 'Same Song');
    const result = await searchAll(fixture.db, 'Same', 1, {}, 'beatmaps');
    expect(result.beatmaps).toHaveLength(1);
    expect(result.beatmaps?.[0]).toMatchObject({ id: 22, user_id: 2, owner_osu_id: 1002, search_source: 'recommendation', tags: null, official_metadata_complete: false, favorited: true });
  });

  it('官方电子游戏分类和其余语言的中文名称可搜索', async () => {
    for (const [index, language] of ['Swedish', 'Italian', 'Polish'].entries()) {
      recommendation(index + 1, index + 101);
      metadata(index + 101, 'game music', 'Video Game', language);
    }
    for (const query of ['电子游戏', '電子遊戲']) {
      expect((await searchAll(fixture.db, query, null, {}, 'beatmaps')).beatmaps).toHaveLength(3);
    }
    for (const [query, setId] of [['瑞典语', 101], ['意大利語', 102], ['波兰语', 103]] as const) {
      expect((await searchAll(fixture.db, query, null, {}, 'beatmaps')).beatmaps?.map(row => row.beatmapset_id)).toEqual([setId]);
    }
  });

  it('原型属性词仍是普通关键词，空谱面搜索返回空页且不查询数据库', async () => {
    recommendation(11, 101, 'constructor __proto__');
    for (const query of ['constructor', '__proto__']) {
      expect((await searchAll(fixture.db, query, null, {}, 'beatmaps')).beatmaps).toHaveLength(1);
    }
    const prepare = vi.spyOn(fixture.db, 'prepare');
    expect(await searchAll(fixture.db, ' ', null, {}, 'beatmaps')).toEqual({ files: [], libraries: [], users: [], beatmaps: [], beatmapNextOffset: null });
    expect(prepare).not.toHaveBeenCalled();
  });

  it('自己的收藏补缺，匿名和其他账号不能搜索私有收藏，切换身份的并发查询不合并', async () => {
    favorite(31, 1, 301); metadata(301, 'secret electronic');
    favorite(32, 2, 302); metadata(302, 'secret electronic');
    const [anon, one, two] = await Promise.all([null, 1, 2].map(user => searchAll(fixture.db, '电子', user, {}, 'beatmaps')));
    expect(anon.beatmaps).toEqual([]);
    expect(one.beatmaps?.map(row => row.beatmapset_id)).toEqual([301]);
    expect(two.beatmaps?.map(row => row.beatmapset_id)).toEqual([302]);
    expect(one.beatmaps?.[0]).toMatchObject({ id: 0, user_id: 0, owner_osu_id: null, owner_username: null, search_source: 'favorite', favorited: true });
  });

  it('历史收藏没有快照时仍可用已回填的官方曲风搜索，保持可试听和下载的官方链接', async () => {
    fixture.sqlite.exec("INSERT INTO favorites(id,user_id,target_type,target_id) VALUES(31,1,'beatmap','301')");
    metadata(301);
    const result = await searchAll(fixture.db, '电子', 1, {}, 'beatmaps');
    expect(result.beatmaps?.[0]).toMatchObject({ beatmapset_id: 301, title: null, search_source: 'favorite',
      preview_url: 'https://b.ppy.sh/preview/301.mp3', osu_url: 'https://osu.ppy.sh/beatmapsets/301' });
    expect((await searchAll(fixture.db, '电子', null, {}, 'beatmaps')).beatmaps).toEqual([]);
  });

  it('官网已验证作品只索引已注册的真实玩家，且不把 metadata 或未知账号作品当成公开推荐', async () => {
    fixture.sqlite.prepare(`INSERT INTO osu_profile_beatmaps(beatmapset_id,owner_osu_id,status,title,osu_url,updated_at)
      VALUES(401,1001,'ranked','Public Work','https://osu.ppy.sh/beatmapsets/401',1),
      (402,9999,'ranked','Unknown Work','https://osu.ppy.sh/beatmapsets/402',1)`).run();
    metadata(401); metadata(402); metadata(403);
    const result = await searchAll(fixture.db, '电子', null, {}, 'beatmaps');
    expect(result.beatmaps?.map(row => row.beatmapset_id)).toEqual([401]);
    expect(result.beatmaps?.[0]).toMatchObject({ id: 0, owner_osu_id: 1001, search_source: 'profile' });
    recommendation(50, 401, 'Public Work', 2);
    expect((await searchAll(fixture.db, '电子', null, {}, 'beatmaps')).beatmaps?.[0]).toMatchObject({ id: 50, search_source: 'recommendation' });
  });

  it('21条探测给出独立20条分页；谱面翻页不读取文件或请求官网', async () => {
    for (let index = 1; index <= 41; index++) { recommendation(index, 500 + index); metadata(500 + index); }
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('search must remain offline'));
    const prepareSpy = vi.spyOn(fixture.db, 'prepare');
    const first = await searchAll(fixture.db, '电子', null, { format: 'ogg', minSize: 999999 }, 'beatmaps');
    const second = await searchAll(fixture.db, '电子', null, { beatmapOffset: first.beatmapNextOffset }, 'beatmaps');
    const third = await searchAll(fixture.db, '电子', null, { beatmapOffset: second.beatmapNextOffset }, 'beatmaps');
    expect(first.beatmaps).toHaveLength(20); expect(first.beatmapNextOffset).toBe(20);
    expect(second.beatmaps).toHaveLength(20); expect(second.beatmapNextOffset).toBe(40);
    expect(third.beatmaps).toHaveLength(1); expect(third.beatmapNextOffset).toBeNull();
    expect(new Set([...first.beatmaps!, ...second.beatmaps!, ...third.beatmaps!].map(row => row.beatmapset_id)).size).toBe(41);
    expect(prepareSpy.mock.calls.some(([sql]) => sql.includes('FROM library_files'))).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
