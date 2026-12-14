import { afterEach, describe, expect, it } from 'vitest';
import { securityDbFixture } from './securityDbFixture';
import { insertLibrary } from '../../cloud/src/db';
import { ensureRevisionSchema } from '../../cloud/src/libraryRevisions';

const fixtures: { close(): void }[] = [];
afterEach(() => fixtures.splice(0).forEach(f => f.close()));

describe('insertLibrary 原子库数配额', () => {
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
