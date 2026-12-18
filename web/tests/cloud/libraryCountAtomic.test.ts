import { afterEach, describe, expect, it } from 'vitest';
import { securityDbFixture } from './securityDbFixture';
import { insertLibrary } from '../../cloud/src/db';
import { ensureRevisionSchema } from '../../cloud/src/libraryRevisions';

const fixtures: { close(): void }[] = [];
afterEach(() => fixtures.splice(0).forEach(f => f.close()));

describe('insertLibrary 原子库数配额', () => {
  it('存量库以历史收藏、统计为下界，删除最高 ID 以及重新实例化后均不复用',async()=>{
    const f = securityDbFixture();
    fixtures.push(f.sqlite);
    await ensureRevisionSchema(f.db);
    f.sqlite.exec(`INSERT INTO users(id,username) VALUES(1,'owner');
      INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,'file','53:a.wav'),(1,'library','51');
      INSERT INTO file_stats(library_id,path) VALUES(52,'b.wav');
      INSERT INTO library_stats(library_id,downloads) VALUES(50,49)`);
    const first = await insertLibrary(f.db,{owner_id:1,library_name:'first'});
    expect(first).toBeGreaterThan(53);
    f.sqlite.prepare('DELETE FROM libraries WHERE id=?').run(first);
    const next = await insertLibrary({...f.db},{owner_id:1,library_name:'next'});
    expect(next).toBeGreaterThan(first);
    f.sqlite.exec("INSERT INTO libraries(id,owner_id,library_name) VALUES(99,1,'imported');DELETE FROM libraries WHERE id=99");
    expect(await insertLibrary(f.db,{owner_id:1,library_name:'after-import'})).toBeGreaterThan(99);
  });

  it('条件插入 0 行时不能用陈旧 last_row_id 返回旧库', async () => {
    const f = securityDbFixture();
    fixtures.push(f.sqlite);
    await ensureRevisionSchema(f.db);
    f.sqlite.exec("INSERT INTO users(id,username) VALUES(1,'owner')");
    f.sqlite.exec("INSERT INTO libraries(id,owner_id,library_name) VALUES(7,1,'existing')");
    await expect(insertLibrary(f.db, {
      owner_id: 1,
      library_name: 'overflow',
      maxLibraries: 1,
    })).rejects.toMatchObject({ status: 422 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM libraries').get()).toEqual({ n: 1 });
    expect(f.sqlite.prepare('SELECT library_name FROM libraries WHERE id=7').get()).toEqual({ library_name: 'existing' });
  });

  it('未达上限时正常插入并返回新 id', async () => {
    const f = securityDbFixture();
    fixtures.push(f.sqlite);
    await ensureRevisionSchema(f.db);
    f.sqlite.exec("INSERT INTO users(id,username) VALUES(1,'owner')");
    const id = await insertLibrary(f.db, { owner_id: 1, library_name: 'ok', maxLibraries: 2 });
    expect(id).toBeGreaterThan(0);
    expect(f.sqlite.prepare('SELECT library_name FROM libraries WHERE id=?').get(id)).toEqual({ library_name: 'ok' });
  });
});
