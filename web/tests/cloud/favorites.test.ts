import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createSession, deleteRecommendation } from '../../cloud/src/db';
import { resetBuiltinFavoritesCacheForTest } from '../../cloud/src/builtinFavorites';
import { apiFavoritesMine, apiFavoriteToggle } from '../../cloud/src/social';
import { soundLibraryObjectKey } from '../../cloud/src/soundContents';
import { ensureFavoriteBeatmaps } from '../../cloud/src/favoriteBeatmaps';
import { securityDbFixture } from './securityDbFixture';

let fixture: ReturnType<typeof securityDbFixture>;
let token: string;
let otherToken: string;
beforeEach(async () => {
  fixture = securityDbFixture();
  fixture.sqlite.exec(`
    INSERT INTO users(id, osu_id, username, role) VALUES(1,101,'viewer','user'),(2,102,'owner','user');
    INSERT INTO libraries(id, owner_id, library_name, visibility, verification_status, is_system)
      VALUES(1,2,'Ordinary','public','verified',0),(2,2,'Official','public','verified',1),
      (3,2,'Secret','private','verified',0),(4,2,'Hidden','public','verified',0),
      (5,2,'Pending','public','pending',0);
    UPDATE libraries SET status = 'hidden' WHERE id = 4;
    INSERT INTO library_files(library_id,filename,path,category,format,size,duration)
      VALUES(1,'clap #.wav','drums/clap #.wav','drums','wav',100,0.4),
      (2,'normal.wav','__stable__/normal.wav','official','wav',12,NULL),
      (2,'extra.ogg','__extra__/extra.ogg','','ogg',34,1),
      (3,'private.wav','private.wav','secret','wav',99,1);
    INSERT INTO beatmap_recommendations(id,user_id,beatmapset_id,beatmap_id,title,artist,mapper,difficulty,background,preview_url,bpm,stars,osu_url)
      VALUES(1,2,123,234,'Title','Artist','Mapper','Easy','https://assets.ppy.sh/card.jpg','https://b.ppy.sh/preview/123.mp3',160,2.3,'https://osu.ppy.sh/beatmapsets/123'),
      (2,2,123,235,'Title','Artist','Mapper','Hard','https://assets.ppy.sh/card.jpg','https://b.ppy.sh/preview/123.mp3',160,5.6,'https://osu.ppy.sh/beatmapsets/123'),
      (3,2,999,900,'Other','Artist','Mapper','Hard',NULL,NULL,NULL,NULL,'https://osu.ppy.sh/beatmapsets/999');
  `);
  token = await createSession(fixture.db, 1);
  otherToken = await createSession(fixture.db, 2);
});
afterEach(() => { fixture.sqlite.close(); vi.unstubAllGlobals(); });

it('canonicalizes numeric targets and merges legacy aliases without losing the beatmap snapshot', async () => {
  await ensureFavoriteBeatmaps(fixture.db);
  fixture.sqlite.exec(`INSERT INTO favorites(id,user_id,target_type,target_id) VALUES
    (41,1,'beatmap','00123'),(42,1,'beatmap','123'),(43,1,'library','01'),(44,1,'file','1:00123.wav');
    INSERT INTO favorite_beatmap_snapshots(favorite_id,beatmapset_id,title) VALUES(41,123,'saved');`);
  const migration = readFileSync(new URL('../../cloud/migrations/0025_normalize_favorite_targets.sql', import.meta.url),'utf8');
  fixture.sqlite.exec(migration);
  fixture.sqlite.exec(migration);
  expect(fixture.sqlite.prepare('SELECT id,target_id FROM favorites ORDER BY id').all()).toEqual([
    {id:41,target_id:'123'},{id:43,target_id:'1'},{id:44,target_id:'1:00123.wav'},
  ]);
  expect(fixture.sqlite.prepare('SELECT title FROM favorite_beatmap_snapshots WHERE favorite_id=41').get()?.title).toBe('saved');
  for (const [type,id] of [['library','1'],['beatmap','123']]) {
    expect(await (await toggle(type,'00'+id)).json()).toMatchObject({favorited:false,count:0});
    expect(await (await toggle(type,'00'+id)).json()).toMatchObject({favorited:true,count:1});
    expect(await (await toggle(type,id)).json()).toMatchObject({favorited:false,count:0});
  }
});

const toggle = (targetType: string, targetId: string, extra: Record<string, unknown> = {}, session = token) =>
  apiFavoriteToggle(new Request('https://example.test/api/favorites/toggle', {
    method: 'POST', headers: { Cookie: `osl_session=${session}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetType, targetId, ...extra }),
  }), fixture.env);
const mine = (type?: string, session = token, includeCounts?: string) => {
  const url = new URL(`https://example.test/api/favorites/mine${type ? `?type=${type}` : ''}`);
  if (includeCounts) url.searchParams.set('include_counts', includeCounts);
  return apiFavoritesMine(new Request(url, { headers: { Cookie: `osl_session=${session}` } }), fixture.env, url);
};

describe('收藏音效解析与访问门禁', () => {
  it('deduplicates official file aliases before applying page offsets', async () => {
    fixture.sqlite.exec(`
      INSERT INTO libraries(id,owner_id,library_name,visibility,verification_status,is_system)
        VALUES(7,2,'Official 7','public','verified',1);
      INSERT INTO favorites(user_id,target_type,target_id,created_at) VALUES
        (1,'file','7:a.wav','2026-12-03'),
        (1,'file','7:__stable__/a.wav','2026-12-02'),
        (1,'file','7:b.wav','2026-12-01');
    `);
    const page = async (offset: number) => {
      const url = new URL(`https://example.test/api/favorites/mine?type=file&limit=1&offset=${offset}`);
      const request = new Request(url, { headers: { Cookie: `osl_session=${token}` } });
      const { file } = await (await apiFavoritesMine(request, fixture.env, url)).json();
      return file.map((row: { target_id: string }) => row.target_id);
    };
    expect(await page(0)).toEqual(['7:__stable__/a.wav']);
    expect(await page(1)).toEqual(['7:__stable__/b.wav']);
    expect(await page(2)).toEqual([]);
  });

  it('keeps textual library prefixes distinct in file results, counts and toggle requests', async () => {
    fixture.sqlite.exec(`
      INSERT INTO library_files(library_id,filename,path,category,format,size)
        VALUES(1,'kick.wav','kick.wav','drums','wav',42);
      INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,'file','01:kick.wav'),(1,'file','1:kick.wav');
    `);
    const { file, counts } = await (await mine('file', token, '1')).json();
    expect(counts.file).toBe(2);
    expect(file).toHaveLength(counts.file);
    const ids = file.map((f: { target_id: string }) => f.target_id).sort();
    expect(ids).toEqual(['01:kick.wav', '1:kick.wav']);
    for (const row of file) expect(row).toMatchObject({ libraryId: 1, path: 'kick.wav', available: true, size: 42 });
    expect(await (await toggle('file', ids[0])).json()).toMatchObject({ favorited: false });
    expect(fixture.sqlite.prepare('SELECT target_id FROM favorites WHERE user_id = 1').all())
      .toEqual([{ target_id: '1:kick.wav' }]);
  });

  it('resolves official file metadata by numeric ID while preserving the padded prefix', async () => {
    fixture.sqlite.exec("INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,'file','02:normal.wav')");
    const { file } = await (await mine('file')).json();
    expect(file).toMatchObject([{ target_id: '02:__stable__/normal.wav', libraryId: 2,
      path: '__stable__/normal.wav', available: true, size: 12 }]);
  });

  it('keeps the storage path of an exact legacy official file alongside its canonical ID', async () => {
    fixture.sqlite.exec(`
      INSERT INTO library_files(library_id,filename,path,category,format,size)
        VALUES(2,'legacy.wav','kicks/legacy.wav','kicks','wav',99);
      INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,'file','2:kicks/legacy.wav');
    `);
    const [file] = (await (await mine('file')).json()).file;
    expect.soft(file).toMatchObject({ target_id: '2:__stable__/kicks/legacy.wav', path: 'kicks/legacy.wav',
      libraryId: 2, available: true, is_system: true, size: 99 });
    expect(soundLibraryObjectKey({ id: file.libraryId, is_system: file.is_system }, file.path))
      .toBe('community/2/kicks/legacy.wav');
  });

  it('旧官方裸路径收藏仍能解析静态索引并取消，新收藏兼容裸路径', async () => {
    fixture.sqlite.exec("INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,'file','2:normal.wav')");
    expect((await (await mine()).json()).file[0]).toMatchObject({ target_id: '2:__stable__/normal.wav', path: '__stable__/normal.wav', available: true, is_system: true });
    expect(await (await toggle('file', '2:normal.wav')).json()).toMatchObject({ favorited: false });
    expect(await (await toggle('file', '2:normal.wav')).json()).toMatchObject({ favorited: true });
    expect((await (await mine()).json()).file[0].available).toBe(true);
    expect(fixture.sqlite.prepare('SELECT target_id FROM favorites').get()?.target_id).toBe('2:__stable__/normal.wav');
  });

  it('旧官方裸路径与canonical重复收藏只显示一份，取消canonical原子删两份并按用户去重计数', async () => {
    fixture.sqlite.exec("INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,'file','2:normal.wav'),(1,'file','2:__stable__/normal.wav'),(2,'file','2:normal.wav')");
    const result = await (await mine()).json();
    expect(result.file).toHaveLength(1);
    expect(result.file[0]).toMatchObject({ target_id: '2:__stable__/normal.wav', available: true });
    expect(await (await toggle('file', '2:__stable__/normal.wav')).json()).toMatchObject({ favorited: false, count: 1 });
    expect(fixture.sqlite.prepare('SELECT * FROM favorites WHERE user_id = 1').all()).toEqual([]);
    expect(fixture.sqlite.prepare('SELECT * FROM favorites WHERE user_id = 2').all()).toHaveLength(1);
    expect(await (await toggle('file', '2:normal.wav')).json()).toMatchObject({ favorited: true, count: 2 });
    expect((await (await mine()).json()).file).toHaveLength(1);
  });
  it('普通、stable 和附加官方文件保留真实路径与完整试听所需元数据，类型过滤仍生效', async () => {
    for (const id of ['1:drums/clap #.wav', '2:__stable__/normal.wav', '2:__extra__/extra.ogg']) expect((await toggle('file', id)).status).toBe(200);
    const result = await (await mine('file')).json();
    expect(Object.keys(result)).toEqual(['file']);
    expect(result.file.find((f: { libraryId: number }) => f.libraryId === 1)).toMatchObject({
      path: 'drums/clap #.wav', filename: 'clap #.wav', libraryName: 'Ordinary',
      available: true, is_system: false, format: 'wav', size: 100, duration: 0.4, category: 'drums',
    });
    expect(result.file.find((f: { path: string }) => f.path.startsWith('__stable__/'))).toMatchObject({ available: true, is_system: true, path: '__stable__/normal.wav' });
    expect(result.file.find((f: { path: string }) => f.path.startsWith('__extra__/'))).toMatchObject({ available: true, is_system: true, path: '__extra__/extra.ogg' });
  });

  it('失效音效保留收藏身份和文件名，可取消；不能新建不存在的音效收藏', async () => {
    await toggle('file', '1:drums/clap #.wav');
    fixture.sqlite.exec('DELETE FROM library_files WHERE library_id = 1');
    expect((await (await mine()).json()).file[0]).toMatchObject({ available: false, filename: 'clap #.wav', size: null, duration: null });
    expect(await (await toggle('file', '1:drums/clap #.wav')).json()).toMatchObject({ favorited: false, count: 0 });
    expect((await toggle('file', '1:drums/clap #.wav')).status).toBe(404);
  });

  it.each([3, 4, 5])('不可见库 %s 不接受新收藏；已收藏可取消且不泄露库名、封面、库主与文件元数据', async (id) => {
    fixture.sqlite.prepare('INSERT INTO favorites(user_id,target_type,target_id) VALUES(?,?,?)').run(1, 'library', String(id));
    fixture.sqlite.prepare('INSERT INTO favorites(user_id,target_type,target_id) VALUES(?,?,?)').run(1, 'file', `${id}:private.wav`);
    const result = await (await mine()).json();
    expect(result.library[0]).toMatchObject({ name: null, cover_image: null, owner_id: null, available: false, is_system: false });
    expect(result.file[0]).toMatchObject({ libraryName: null, size: null, category: null, format: null, available: false, is_system: false });
    for (const [type, target] of [['library', String(id)], ['file', `${id}:private.wav`]]) {
      expect(await (await toggle(type, target)).json()).toMatchObject({ favorited: false });
      expect((await toggle(type, target)).status).toBe(404);
    }
  });

  it('删除库后仍能取消收藏；另一个账号的收藏不能授权自己新收藏', async () => {
    await toggle('library', '1');
    fixture.sqlite.exec('DELETE FROM libraries WHERE id = 1');
    expect((await (await mine()).json()).library[0].available).toBe(false);
    expect(await (await toggle('library', '1')).json()).toMatchObject({ favorited: false });
    await toggle('library', '3', {}, otherToken);
    expect((await toggle('library', '3')).status).toBe(404);
    expect((await (await mine(undefined, otherToken)).json()).library).toHaveLength(1);
  });

  it('匿名和暂停账号仍不能写收藏；非法类型与路径不会绕过校验', async () => {
    expect((await toggle('library', '1', {}, '')).status).toBe(401);
    fixture.sqlite.exec("UPDATE users SET status = 'suspended' WHERE id = 1");
    expect((await toggle('library', '1')).status).toBe(403);
    fixture.sqlite.exec("UPDATE users SET status = 'normal' WHERE id = 1");
    for (const [type, target] of [['other', '1'], ['library', '0'], ['beatmap', '9007199254740992'], ['file', '1:../secret.wav']]) expect((await toggle(type, target)).status).toBe(422);
  });
});

describe('收藏谱面独立快照', () => {
  it('复制被点推荐的难度与卡片元数据，删除来源仍完整；不复制推荐语或他人身份', async () => {
    expect((await toggle('beatmap', '123', { recommendationId: 1 })).status).toBe(200);
    await deleteRecommendation(fixture.db, 1);
    fixture.sqlite.exec("UPDATE beatmap_recommendations SET title = 'Changed', difficulty = 'Changed' WHERE id = 2");
    const beatmap = (await (await mine()).json()).beatmap[0];
    expect(beatmap).toMatchObject({ user_id: 1, target_id: '123', beatmapset_id: 123, beatmap_id: 234, title: 'Title', artist: 'Artist', mapper: 'Mapper', difficulty: 'Easy', bpm: 160, stars: 2.3, osu_url: 'https://osu.ppy.sh/beatmapsets/123' });
    expect(beatmap).not.toHaveProperty('comment');
    expect(beatmap).not.toHaveProperty('owner_username');
    expect((await (await mine(undefined, otherToken)).json()).beatmap).toEqual([]);
    expect(await (await toggle('beatmap', '123', { recommendationId: 1 })).json()).toMatchObject({ favorited: false });
    expect(fixture.sqlite.prepare('SELECT * FROM favorite_beatmap_snapshots').all()).toEqual([]);
  });

  it('错谱面集、非法或已删除的来源推荐不创建收藏；未传来源保持兼容', async () => {
    for (const recommendationId of [3, -1, 999, '1']) expect((await toggle('beatmap', '123', { recommendationId })).status).toBe(422);
    expect(fixture.sqlite.prepare('SELECT * FROM favorites').all()).toEqual([]);
    await toggle('beatmap', '123');
    expect((await (await mine()).json()).beatmap[0]).toMatchObject({ beatmap_id: 235, difficulty: 'Hard' });
  });

  it('来源在校验后、收藏事务前被并发删除时，保留已校验的服务器卡片元数据', async () => {
    await ensureFavoriteBeatmaps(fixture.db);
    const batch = fixture.db.batch.bind(fixture.db);
    const remove = vi.spyOn(fixture.db, 'batch').mockImplementationOnce(async (statements) => {
      fixture.sqlite.exec('DELETE FROM beatmap_recommendations WHERE id = 1');
      return batch(statements);
    });
    expect((await toggle('beatmap', '123', { recommendationId: 1 })).status).toBe(200);
    remove.mockRestore();
    expect((await (await mine()).json()).beatmap[0]).toMatchObject({ title: 'Title', difficulty: 'Easy', beatmap_id: 234 });
  });

  it('旧收藏在首次列表回填；以后没有来源推荐仍保留已保存元数据，列表不发外部请求', async () => {
    fixture.sqlite.exec("INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,'beatmap','123')");
    const outbound = vi.fn(); vi.stubGlobal('fetch', outbound);
    expect((await (await mine('beatmap')).json()).beatmap[0].title).toBe('Title');
    fixture.sqlite.exec('DELETE FROM beatmap_recommendations');
    expect((await (await mine('beatmap')).json()).beatmap[0].difficulty).toBe('Hard');
    expect(outbound).not.toHaveBeenCalled();
  });

  it('删除推荐前保全尚未查看列表的旧收藏，并只保全匹配谱面集', async () => {
    fixture.sqlite.exec("INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,'beatmap','123'),(2,'beatmap','123'),(1,'beatmap','999')");
    await deleteRecommendation(fixture.db, 1);
    fixture.sqlite.exec('DELETE FROM beatmap_recommendations WHERE beatmapset_id = 123');
    expect((await (await mine()).json()).beatmap.find((f: { target_id: string }) => f.target_id === '123')).toMatchObject({ difficulty: 'Easy', title: 'Title' });
    expect((await (await mine(undefined, otherToken)).json()).beatmap[0]).toMatchObject({ difficulty: 'Easy' });
    expect(fixture.sqlite.prepare('SELECT COUNT(*) AS n FROM favorite_beatmap_snapshots WHERE beatmapset_id = 123').get()?.n).toBe(2);
  });

  it('无法恢复旧元数据的收藏仍保留官方试听、下载、打开网址与取消入口', async () => {
    fixture.sqlite.exec("INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,'beatmap','777')");
    const beatmap = (await (await mine()).json()).beatmap[0];
    expect(beatmap).toMatchObject({ beatmapset_id: 777, title: null, difficulty: null, preview_url: 'https://b.ppy.sh/preview/777.mp3', background: 'https://assets.ppy.sh/beatmaps/777/covers/card.jpg', osu_url: 'https://osu.ppy.sh/beatmapsets/777' });
    expect(await (await toggle('beatmap', '777')).json()).toMatchObject({ favorited: false });
  });

  it('快照写入故障时创建收藏与删除来源均原子回滚，避免收藏成功但元数据丢失', async () => {
    await ensureFavoriteBeatmaps(fixture.db);
    fixture.sqlite.exec("CREATE TRIGGER reject_snapshot BEFORE INSERT ON favorite_beatmap_snapshots BEGIN SELECT RAISE(ABORT, 'fixture failure'); END");
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await toggle('beatmap', '123', { recommendationId: 1 })).status).toBe(500);
    expect(fixture.sqlite.prepare('SELECT * FROM favorites').all()).toEqual([]);
    fixture.sqlite.exec("INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,'beatmap','123')");
    await expect(deleteRecommendation(fixture.db, 1)).rejects.toThrow('fixture failure');
    expect(fixture.sqlite.prepare('SELECT id FROM beatmap_recommendations WHERE id = 1').get()).toBeTruthy();
    errors.mockRestore();
  });

  it('0013迁移与运行时建表结构一致且都可重复执行', async () => {
    const sql = readFileSync(new URL('../../cloud/migrations/0013_favorite_beatmap_snapshots.sql', import.meta.url), 'utf8');
    fixture.sqlite.exec(sql); fixture.sqlite.exec(sql);
    const before = fixture.sqlite.prepare('PRAGMA table_info(favorite_beatmap_snapshots)').all();
    await ensureFavoriteBeatmaps(fixture.db); await ensureFavoriteBeatmaps(fixture.db);
    expect(fixture.sqlite.prepare('PRAGMA table_info(favorite_beatmap_snapshots)').all()).toEqual(before);
    expect(fixture.sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_recommendations_set_id'").get()).toBeTruthy();
  });
});

it('counts all favorites beyond the display limits and folds official file aliases', async () => {
  const insert = fixture.sqlite.prepare('INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,?,?)');
  insert.run('file', '2:normal.wav');
  for (let i = 0; i < 505; i++) {
    insert.run('file', '1:' + i);
    insert.run('beatmap', String(i + 1));
    insert.run('library', String(i + 1));
  }
  insert.run('file', '2:__stable__/normal.wav');
  const grouped = await (await mine(undefined, token, '1')).json();
  expect(grouped.library).toHaveLength(500);
  expect(grouped.beatmap).toHaveLength(500);
  expect(grouped.file).toHaveLength(25);
  expect(grouped.counts).toEqual({ library: 505, file: 506, beatmap: 505 });
  expect(Object.keys(await (await mine('file')).json())).toEqual(['file']);
});

it('counts exact official aliases in SQL without fetching every file target', async () => {
  const insert = fixture.sqlite.prepare("INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,'file',?)");
  for (const target of [
    '2:kick.wav', '2:__stable__/kick.wav',
    '2:__extra__/kick.wav', '2:__stable__/__extra__/kick.wav',
    '1:kick.wav', '1:__stable__/kick.wav',
    '02:kick.wav', '02:__stable__/kick.wav',
    '2a:kick.wav', '2a:__stable__/kick.wav',
    ' 2:kick.wav', ' 2:__stable__/kick.wav',
    '2:__STABLE__/x', '2:__stable__/__STABLE__/x',
    '2:__EXTRA__/y', '2:__stable__/__EXTRA__/y',
  ]) insert.run(target);
  fixture.sqlite.exec("INSERT INTO favorites(user_id,target_type,target_id) VALUES(2,'file','2:other.wav')");
  const prepare = vi.spyOn(fixture.db, 'prepare');
  const result = await (await mine(undefined, token, '1')).json();
  expect(result.file).toHaveLength(12);
  expect(result.counts.file).toBe(result.file.length);
  const ids = result.file.map((file: { target_id: string }) => file.target_id);
  expect(ids).toContain('02:__stable__/kick.wav');
  expect(ids).not.toContain('02:kick.wav');
  for (const prefix of ['2a', ' 2']) {
    expect(ids).toContain(prefix + ':kick.wav');
    expect(ids).toContain(prefix + ':__stable__/kick.wav');
  }
  const queries = prepare.mock.calls.map(([sql]) => sql.replace(/\s+/g, ' '));
  expect.soft(queries.some(sql => /SELECT target_id FROM favorites/i.test(sql))).toBe(false);
  expect(queries.filter(sql => /COUNT\(DISTINCT CASE/i.test(sql))).toHaveLength(1);
});

it('only computes counts for include_counts=1', async () => {
  const prepare = vi.spyOn(fixture.db, 'prepare');
  for (const flag of [undefined, '0', 'true']) {
    expect(await (await mine(undefined, token, flag)).json()).toEqual({ library: [], file: [], beatmap: [] });
  }
  expect(prepare.mock.calls.some(([sql]) => /GROUP BY target_type|COUNT\(DISTINCT CASE|SELECT target_id FROM favorites/i.test(sql))).toBe(false);
});

it('keeps older beatmaps and libraries visible and uses fixed count queries across many libraries', async () => {
  const insert = fixture.sqlite.prepare('INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,?,?)');
  insert.run('beatmap', '123');
  insert.run('library', '1');
  insert.run('file', '1:normal.wav');
  insert.run('file', '1:__stable__/normal.wav');
  insert.run('file', '2:normal.wav');
  insert.run('file', '2:__stable__/normal.wav');
  for (let i = 0; i < 510; i++) insert.run('file', (100 + i) + ':sample.wav');
  const prepare = vi.spyOn(fixture.db, 'prepare');
  const groups = await (await mine()).json();
  expect.soft(groups.beatmap[0]?.target_id).toBe('123');
  expect.soft(groups.library[0]?.target_id).toBe('1');
  expect(groups.file).toHaveLength(25);
  prepare.mockClear();
  const counted = await (await mine(undefined, token, '1')).json();
  expect(counted.counts).toEqual({ library: 1, beatmap: 1, file: 513 });
  expect(prepare.mock.calls.filter(([sql]) => /SELECT id FROM libraries WHERE is_system = 1/i.test(sql))).toHaveLength(0);
  expect(prepare.mock.calls.length).toBeLessThan(80);
});

it('resolves the displayed multi-library file page without per-row library or file reads', async () => {
  for (let id = 100; id < 125; id++) {
    fixture.sqlite.prepare("INSERT INTO libraries(id,owner_id,library_name,visibility,verification_status,is_system) VALUES(?,2,?,'public','verified',0)").run(id, 'Lib' + id);
    fixture.sqlite.prepare("INSERT INTO library_files(library_id,filename,path,category,format,size) VALUES(?,'hit.wav','hit.wav','','wav',42)").run(id);
    fixture.sqlite.prepare("INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,'file',?)").run(id + ':hit.wav');
  }
  const prepare = vi.spyOn(fixture.db, 'prepare');
  const result = await (await mine(undefined, token, '1')).json();
  expect(result.file).toHaveLength(25);
  expect(result.file[0]).toMatchObject({ libraryName: 'Lib124', filename: 'hit.wav', size: 42, available: true });
  expect(result.counts.file).toBe(25);
  expect(prepare.mock.calls.filter(([sql]) => /FROM (libraries WHERE id = |library_files WHERE library_id = )\?/i.test(sql))).toHaveLength(0);
});

describe('站内内置鼓组与乐器云端收藏', () => {
  beforeEach(() => {
    resetBuiltinFavoritesCacheForTest();
    const drumsCatalog = readFileSync(new URL('../../public/samples/drums/catalog.json', import.meta.url), 'utf8');
    const instrumentsCatalog = readFileSync(new URL('../../public/samples/instruments/catalog.json', import.meta.url), 'utf8');
    fixture.env.ASSETS = {
      fetch: async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith('/samples/drums/catalog.json')) {
          return new Response(drumsCatalog, { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url.endsWith('/samples/instruments/catalog.json')) {
          return new Response(instrumentsCatalog, { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response('not found', { status: 404 });
      },
    } as unknown as Fetcher;
  });

  afterEach(() => {
    resetBuiltinFavoritesCacheForTest();
  });

  it('支持站内鼓组与乐器样本的收藏、元数据解析、计数与取消，拦截不存在或非法路径', async () => {
    expect((await toggle('file', 'drums:../secret.wav')).status).toBe(422);
    expect((await toggle('file', 'drums:single')).status).toBe(422);
    expect((await toggle('file', 'instruments:/abs.wav')).status).toBe(422);
    expect((await toggle('file', 'drums:black-pearl/not-exist.wav')).status).toBe(404);
    expect((await toggle('file', 'instruments:upright-kw/not-exist.wav')).status).toBe(404);

    const drumTarget = 'drums:black-pearl/36-Pearl-22-Kick-1.wav';
    const instTarget = 'instruments:upright-kw/A0vH.wav';
    expect(await (await toggle('file', drumTarget)).json()).toEqual({ favorited: true, count: 1 });
    expect(await (await toggle('file', instTarget)).json()).toEqual({ favorited: true, count: 1 });

    const mineRes = await (await mine('file', token, '1')).json();
    expect(mineRes.counts.file).toBe(2);
    expect(mineRes.file).toHaveLength(2);
    const drumRow = mineRes.file.find((f: { target_id: string }) => f.target_id === drumTarget);
    const instRow = mineRes.file.find((f: { target_id: string }) => f.target_id === instTarget);
    expect(drumRow).toMatchObject({
      target_id: drumTarget,
      libraryId: null,
      libraryName: '站内音效库',
      is_system: true,
      available: true,
      format: 'wav',
      category: '__drums__/真实鼓组/黑珍珠/底鼓',
    });
    expect(instRow).toMatchObject({
      target_id: instTarget,
      libraryId: null,
      libraryName: '站内音效库',
      is_system: true,
      available: true,
      format: 'wav',
      category: '__drums__/KW 立式钢琴/强奏',
    });

    expect(await (await toggle('file', drumTarget)).json()).toEqual({ favorited: false, count: 0 });
    expect(await (await toggle('file', instTarget)).json()).toEqual({ favorited: false, count: 0 });
  });

  it('paginates file favorites beyond 25 and clamps only file-specific requests', async () => {
    const insert = fixture.sqlite.prepare("INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,'file',?)");
    const targets = Array.from({ length: 205 }, (_, i) => `1:${i}.wav`);
    targets[25] = 'drums:black-pearl/36-Pearl-22-Kick-1.wav';
    targets[26] = '2:__extra__/extra.ogg';
    for (const target of [...targets].reverse()) insert.run(target);
    const page = async (query: string) => {
      const url = new URL(`https://example.test/api/favorites/mine?${query}`);
      const req = new Request(url, { headers: { Cookie: `osl_session=${token}` } });
      const { file } = await (await apiFavoritesMine(req, fixture.env, url)).json();
      return file as { target_id: string; available: boolean }[];
    };
    const ids = (rows: { target_id: string }[]) => rows.map(row => row.target_id);
    expect(ids(await page('type=file'))).toEqual(targets.slice(0, 25));
    const next = await page('type=file&limit=50&offset=25');
    expect(ids(next)).toEqual(targets.slice(25, 75));
    expect(next.slice(0, 2).every(row => row.available)).toBe(true);
    expect(ids(await page('type=file&limit=0&offset=-1'))).toEqual(targets.slice(0, 1));
    expect(await page('type=file&limit=501')).toHaveLength(200);
    expect(ids(await page('limit=50&offset=25'))).toEqual(targets.slice(0, 25));
  });

  it('keys_only=1 返回超过 25 条的全部收藏键并保留规范化映射', async () => {
    const drumsCatalog = JSON.parse(readFileSync(new URL('../../public/samples/drums/catalog.json', import.meta.url), 'utf8')) as {
      packs: { id: string; samples: { file: string }[] }[];
    };
    const drumTargets = drumsCatalog.packs.flatMap((p) => p.samples.map((s) => `drums:${p.id}/${s.file}`)).slice(0, 26);
    for (const target of drumTargets) {
      expect((await toggle('file', target)).status).toBe(200);
    }
    fixture.sqlite.exec("INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,'file','2:normal.wav'),(1,'library','1'),(1,'beatmap','123')");

    const url = new URL('https://example.test/api/favorites/mine?keys_only=1');
    const keysRes = await (await apiFavoritesMine(new Request(url, { headers: { Cookie: `osl_session=${token}` } }), fixture.env, url)).json();
    expect(Array.isArray(keysRes.keys)).toBe(true);
    expect(keysRes.keys).toContain(`file:${drumTargets[0]}`);
    expect(keysRes.keys).toContain(`file:${drumTargets[25]}`);
    expect(keysRes.keys).toContain('file:2:__stable__/normal.wav');
    expect(keysRes.keys).toContain('library:1');
    expect(keysRes.keys).toContain('beatmap:123');
    expect(keysRes.keys.filter((k: string) => k.startsWith('file:drums:'))).toHaveLength(26);
  });

  it('不完整的内置目录不会被缓存，下次有效响应可恢复识别', async () => {
    const validCatalog = readFileSync(new URL('../../public/samples/drums/catalog.json', import.meta.url), 'utf8');
    let attempts = 0;
    fixture.env.ASSETS = {
      fetch: async () => {
        attempts++;
        if (attempts === 1) {
          return new Response(JSON.stringify({ version: 1, packs: [] }), { status: 200 });
        }
        return new Response(validCatalog, { status: 200 });
      },
    } as unknown as Fetcher;

    expect((await toggle('file', 'drums:black-pearl/36-Pearl-22-Kick-1.wav')).status).toBe(404);
    expect(await (await toggle('file', 'drums:black-pearl/36-Pearl-22-Kick-1.wav')).json()).toEqual({ favorited: true, count: 1 });
    expect(attempts).toBe(2);
  });
});
