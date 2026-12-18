import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../cloud/src/env';

let sqlite: DatabaseSync;
let db: D1Database;
let scans: string[];

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync('cloud/migrations/0001_init.sql', 'utf8'));
  sqlite.exec(`
    INSERT INTO users (id, osu_id, username) VALUES (101, 8101, 'SearchOwner'), (102, 8102, 'Other');
    INSERT INTO libraries (id, owner_id, library_name, visibility, verification_status, status) VALUES
      (101, 101, 'kick public', 'public', 'verified', 'visible'),
      (102, 101, 'kick private', 'private', 'verified', 'visible'),
      (103, 101, 'kick hidden', 'public', 'verified', 'hidden'),
      (104, 101, 'kick pending', 'public', 'pending', 'visible');
    INSERT INTO library_files (library_id, path, filename, format, size) VALUES
      (101, 'kick-101.wav', 'kick-101.wav', 'wav', 100),
      (102, 'kick-102.wav', 'kick-102.wav', 'wav', 100),
      (103, 'kick-103.wav', 'kick-103.wav', 'wav', 100),
      (104, 'kick-104.wav', 'kick-104.wav', 'wav', 100);
  `);
  scans = [];
  db = {
    async batch(statements: { run(): Promise<unknown> }[]) {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    },
    prepare(sql: string) {
      let args: SQLInputValue[] = [];
      const statement = {
        bind(...values: SQLInputValue[]) { args = values; return statement; },
        async all() { scans.push(sql); return { results: sqlite.prepare(sql).all(...args) }; },
        async first() { return sqlite.prepare(sql).get(...args) ?? null; },
        async run() { return sqlite.prepare(sql).run(...args); },
      };
      return statement;
    },
  } as unknown as D1Database;
});

afterEach(() => { sqlite.close(); vi.restoreAllMocks(); vi.resetModules(); });

describe('搜索读取开销与可见性', () => {
  it.each(['鼓'.repeat(17), 'A'.repeat(49), '_%'.repeat(20)])('长词仍能按完整字面量命中 %s', async word => {
    const { searchAll } = await import('../../cloud/src/search');
    sqlite.exec(readFileSync('cloud/migrations/0031_sound_search_trigrams.sql', 'utf8'));
    sqlite.prepare('UPDATE library_files SET filename=? WHERE library_id=101').run(word + '1.wav');
    sqlite.prepare('UPDATE libraries SET library_name=? WHERE id=101').run(word + '1');
    sqlite.prepare('UPDATE users SET username=? WHERE id=101').run(word + '1');
    const result = await searchAll(db, word.toLowerCase());
    expect(result.files.map(file => file.path)).toEqual(['kick-101.wav']);
    expect(result.libraries.map(lib => lib.id)).toEqual([101]);
    expect(result.users).toHaveLength(1);
    expect((await searchAll(db, word + '2')).files).toEqual([]);
  });
  it('多词查询用较短的稀有词缩小候选，继续校验全部查询词',async()=>{
    sqlite.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1500)
      INSERT INTO library_files(library_id,filename,path) SELECT 101,'percussion-'||i,'set/percussion-'||i FROM n`);
    sqlite.exec(readFileSync('cloud/migrations/0031_sound_search_trigrams.sql','utf8'));
    const {searchAll}=await import('../../cloud/src/search');
    const result=await searchAll(db,'percussion 745',null,{},'files');
    expect(result.files.map(file=>file.path)).toEqual(['set/percussion-745']);
    expect(scans.at(-1)).toContain('sound_file_search MATCH');
  });
  it('trigram candidates include existing, renamed and tagged files and retain literal substring and visibility rules', async () => {
    const { searchAll, buildSearchQueries } = await import('../../cloud/src/search');
    sqlite.exec(readFileSync('cloud/migrations/0031_sound_search_trigrams.sql', 'utf8'));
    const find = async (word:string) => (await searchAll(db,word,null,{},'files')).files.map(file=>file.path);
    expect(await find('ick-')).toEqual(['kick-101.wav']);
    sqlite.exec("UPDATE library_files SET filename='snare.wav',path='sub/正音鼓.wav' WHERE library_id=101");
    expect(await find('ick-')).toEqual([]);
    expect(await find('正音鼓')).toEqual(['sub/正音鼓.wav']);
    sqlite.exec("INSERT INTO file_tags(library_id,path,tag) VALUES(101,'sub/正音鼓.wav','x_%rim'),(102,'kick-102.wav','x_%rim')");
    expect(await find('_%r')).toEqual(['sub/正音鼓.wav']);
    expect(await find('鼓')).toEqual(['sub/正音鼓.wav']);
    const indexed=buildSearchQueries('unmatched',null,{},true)!.files;
    const plan=sqlite.prepare('EXPLAIN QUERY PLAN '+indexed.sql).all(...indexed.args);
    expect(plan.some(row=>String(row.detail).includes('sound_file_search VIRTUAL TABLE'))).toBe(true);
    sqlite.exec("DELETE FROM file_tags WHERE library_id=101");
    expect(await find('_%r')).toEqual([]);
  });
  it('文件scope只执行一组SELECT且维持匿名、库主、他人的可见性', async () => {
    const { searchAll } = await import('../../cloud/src/search');
    const anon = await searchAll(db, 'kick', null, {}, 'files');
    expect(anon.files.map(file => file.libraryId)).toEqual([101]);
    expect(anon.libraries).toEqual([]);
    expect(anon.users).toEqual([]);
    expect(scans).toHaveLength(1);
    const owner = await searchAll(db, 'kick', 101, {}, 'files');
    expect(owner.files.map(file => file.libraryId)).toEqual([101, 102, 103, 104]);
    const other = await searchAll(db, 'kick', 102, {}, 'files');
    expect(other.files.map(file => file.libraryId)).toEqual([101]);
    expect(scans).toHaveLength(3);
  });

  it('文件名 / 目录 / 标签按空格分词 AND，目录名与 offset 分页可用', async () => {
    sqlite.exec(`INSERT INTO library_files (library_id,path,filename,category,format,size,duration)
      VALUES (101,'drums/kick-hard.wav','kick-hard.wav','drums','wav',100,0.25)`);
    sqlite.exec("INSERT INTO library_tags (library_id,tag) VALUES (101,'punchy')");
    const { searchAll } = await import('../../cloud/src/search');
    const both = await searchAll(db, 'drums kick', null, {}, 'files');
    expect(both.files.map(file => file.path)).toEqual(['drums/kick-hard.wav']);
    expect((await searchAll(db, 'drums nope', null, {}, 'files')).files).toEqual([]);
    expect((await searchAll(db, 'kick', null, { minDur: 0.2, maxDur: 0.3 }, 'files')).files.map(file => file.path))
      .toEqual(['drums/kick-hard.wav']);
    expect((await searchAll(db, 'kick', 101, { offset: 5 }, 'files')).files).toEqual([]);
    expect((await searchAll(db, 'punchy')).libraries.map(lib => lib.id)).toContain(101);
  });

  it('默认返回音效、音效库、用户和谱面四组结果，空关键词不扫描数据库', async () => {
    const { searchAll } = await import('../../cloud/src/search');
    const all = await searchAll(db, 'kick');
    expect(all.files).toHaveLength(1);
    expect(all.libraries).toHaveLength(1);
    expect(all.beatmaps).toEqual([]);
    expect(all.beatmapNextOffset).toBeNull();
    expect(scans).toHaveLength(4);
    expect(await searchAll(db, '  ', 101, {}, 'files')).toEqual({ files: [], libraries: [], users: [] });
    expect(scans).toHaveLength(4);
  });

  it('同身份同条件并发各自独立执行不跨请求共享 Promise，权限撤回后立即生效', async () => {
    const { searchAll } = await import('../../cloud/src/search');
    const [first, second] = await Promise.all([
      searchAll(db, 'kick', null, {}, 'files'), searchAll(db, 'kick', null, {}, 'files'),
    ]);
    expect(first).toEqual(second);
    expect(scans).toHaveLength(2);
    sqlite.exec("UPDATE libraries SET visibility='private' WHERE id=101");
    expect((await searchAll(db, 'kick', null, {}, 'files')).files).toEqual([]);
    expect(scans).toHaveLength(3);
  });

  it('库主与匿名、过滤条件、数据绑定和scope分别隔离', async () => {
    const { searchAll } = await import('../../cloud/src/search');
    const [owner, anon, filtered, full] = await Promise.all([
      searchAll(db, 'kick', 101, {}, 'files'), searchAll(db, 'kick', null, {}, 'files'),
      searchAll(db, 'kick', 101, { format: 'ogg' }, 'files'), searchAll(db, 'kick', 101),
    ]);
    expect(owner.files).toHaveLength(4);
    expect(anon.files).toHaveLength(1);
    expect(filtered.files).toEqual([]);
    expect(full.libraries).toHaveLength(4);
    expect(scans).toHaveLength(7);
  });

  it('失败的在途项释放，下次请求重新执行SQL', async () => {
    const { searchAll } = await import('../../cloud/src/search');
    const original = db.prepare.bind(db);
    vi.spyOn(db, 'prepare').mockImplementationOnce(() => { throw new Error('temporarily unavailable'); });
    await expect(searchAll(db, 'kick', null, {}, 'files')).rejects.toThrow('temporarily unavailable');
    vi.mocked(db.prepare).mockImplementation(original);
    expect((await searchAll(db, 'kick', null, {}, 'files')).files).toHaveLength(1);
    expect(scans).toHaveLength(1);
  });

  it.each(['schema', 'query'])('谱面%s故障仅降级谱面组，保留原结果并允许独立重试', async failure => {
    const { searchAll } = await import('../../cloud/src/search');
    const original = db.prepare.bind(db);
    vi.spyOn(db, 'prepare').mockImplementation(sql => {
      if ((failure === 'schema' && sql.includes('CREATE TABLE IF NOT EXISTS schema_meta'))
        || (failure === 'query' && sql.startsWith('WITH candidates AS'))) throw new Error('internal secret SQL failure');
      return original(sql);
    });
    const result = await searchAll(db, 'kick');
    expect(result.files).toHaveLength(1);
    expect(result.libraries).toHaveLength(1);
    expect(result.users).toEqual([]);
    expect(result).toMatchObject({ beatmaps: [], beatmapNextOffset: null, beatmapsError: '谱面搜索暂时不可用，请稍后重试' });
    expect(JSON.stringify(result)).not.toContain('internal secret');
    await expect(searchAll(db, 'kick', null, {}, 'beatmaps')).rejects.toThrow('internal secret SQL failure');
    vi.mocked(db.prepare).mockImplementation(original);
    expect(await searchAll(db, 'kick', null, {}, 'beatmaps')).toMatchObject({ beatmaps: [], beatmapNextOffset: null });
    expect((await searchAll(db, 'kick')).files).toHaveLength(1);
  });
});

describe('独立搜索与打包读取限流', () => {
  it('达到上限后不再增加D1写入，同isolate的拒绝请求不再访问计数器', async () => {
    const { hit } = await import('../../cloud/src/rateLimit');
    const env = { DB: db, RATE_LIMIT_SEARCH: '2' } as Env;
    expect(await hit(env, 'search', 'u:101', 1_800_000)).toBe(true);
    expect(await hit(env, 'search', 'u:101', 1_800_000)).toBe(true);
    expect(await hit(env, 'search', 'u:101', 1_800_000)).toBe(false);
    expect(sqlite.prepare("SELECT n FROM rate_limits WHERE k='search:u:101'").get()?.n).toBe(2);
    const prepare = vi.spyOn(db, 'prepare');
    for (let i = 0; i < 10; i++) expect(await hit(env, 'search', 'u:101', 1_800_000)).toBe(false);
    expect(prepare).not.toHaveBeenCalled();
    expect(await hit(env, 'search', 'u:101', 1_860_000)).toBe(true);
  });

  it('温和默认配额且可配置，各桶、账号和IP相互独立', async () => {
    const { hit, limitFor } = await import('../../cloud/src/rateLimit');
    const env = { DB: db, RATE_LIMIT_SEARCH: '2', RATE_LIMIT_DOWNLOAD: '1' } as Env;
    expect(limitFor({ DB: db } as Env, 'search')).toBe(60);
    expect(limitFor({ DB: db } as Env, 'download')).toBe(10);
    for (const value of ['0', '-1', '1.5', 'abc']) {
      expect(limitFor({ DB: db, RATE_LIMIT_SEARCH: value } as Env, 'search')).toBe(60);
    }
    expect(await hit(env, 'search', 'u:101', 1_800_000)).toBe(true);
    expect(await hit(env, 'search', 'u:101', 1_800_000)).toBe(true);
    expect(await hit(env, 'search', 'u:101', 1_800_000)).toBe(false);
    expect(await hit(env, 'search', 'ip:203.0.113.1', 1_800_000)).toBe(true);
    expect(await hit(env, 'download', 'u:101', 1_800_000)).toBe(true);
    expect(await hit(env, 'download', 'u:101', 1_800_000)).toBe(false);
    expect(await hit(env, 'search', 'u:101', 1_860_000)).toBe(true);
  });

  it('读取计数器故障不放开昂贵查询，普通写桶的原故障策略保留', async () => {
    const { hit } = await import('../../cloud/src/rateLimit');
    const env = { DB: db } as Env;
    const original = db.prepare.bind(db);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(db, 'prepare').mockImplementation(sql => {
      if (sql.startsWith('INSERT INTO rate_limits')) throw new Error('quota counter unavailable');
      return original(sql);
    });
    expect(await hit(env, 'search', 'u:101')).toBe(false);
    expect(await hit(env, 'download', 'u:101')).toBe(false);
    expect(await hit(env, 'write', 'u:101')).toBe(true);
  });
});
