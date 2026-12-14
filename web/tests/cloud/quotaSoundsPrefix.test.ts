import { afterEach, describe, expect, it } from 'vitest';
import { userStorageBytes } from '../../cloud/src/quota';
import { quotaFixture } from './quotaFixture';

const open: { close(): void }[] = [];
afterEach(() => open.splice(0).forEach(db => db.close()));
const prefix = (id: number) => `community/${id}/revisions/11111111-1111-4111-8111-111111111111/`;

function fixture() {
  const f = quotaFixture();
  open.push(f.sqlite);
  f.sqlite.exec(`ALTER TABLE libraries ADD COLUMN active_prefix TEXT;
    CREATE TABLE library_files(library_id INTEGER, path TEXT);`);
  return f;
}

describe('旧 sounds 库切换 active_prefix 后的配额用量', () => {
  it('同时统计 sounds/ 原树与 community/<id>/ 新版本，不重复加 active_prefix', async () => {
    const f = fixture();
    const active = prefix(1);
    f.sqlite.exec(`INSERT INTO libraries(id,owner_id,is_system,sound_storage,active_prefix)
      VALUES(1,1,0,'sounds','${active}')`);
    f.objects.set('sounds/legacy.wav', new Uint8Array(10));
    f.objects.set(`${active}new.wav`, new Uint8Array(20));
    f.objects.set(`${active}__extra__/inside.wav`, new Uint8Array(13));
    f.objects.set('community/1/versions/1.0/old.wav', new Uint8Array(7));
    f.objects.set('community/1/cover.png', new Uint8Array(3));

    // sounds/ 10 + community/1/（20 + 13 + 7 + 3）= 53；不能把 active_prefix 再算一遍。
    expect(await userStorageBytes(f.env, 1)).toBe(53);
  });

  it('未切换指针的 sounds 库仍把独立 extra/ 登记文件计入，且不重复计 sounds/', async () => {
    const f = fixture();
    f.sqlite.exec(`INSERT INTO libraries(id,owner_id,is_system,sound_storage,active_prefix)
      VALUES(2,2,0,'sounds',NULL);
      INSERT INTO library_files(library_id,path) VALUES(2,'__extra__/registered.wav');`);
    f.objects.set('sounds/legacy.wav', new Uint8Array(5));
    f.objects.set('community/2/cover.png', new Uint8Array(2));
    f.objects.set('extra/registered.wav', new Uint8Array(9));
    f.objects.set('extra/unregistered.wav', new Uint8Array(40));

    expect(await userStorageBytes(f.env, 2)).toBe(16);
  });

  it('新前缀普通库仍只统计 community/<id>/，不混入 extra/ 或其他前缀', async () => {
    const f = fixture();
    const active = prefix(3);
    f.sqlite.exec(`INSERT INTO libraries(id,owner_id,is_system,sound_storage,active_prefix)
      VALUES(3,3,0,'community','${active}');
      INSERT INTO library_files(library_id,path) VALUES(3,'__extra__/not-an-overlay.wav');`);
    f.objects.set(`${active}a.wav`, new Uint8Array(30));
    f.objects.set('community/3/versions/1.0/a.wav', new Uint8Array(5));
    f.objects.set('extra/unrelated.wav', new Uint8Array(50));

    expect(await userStorageBytes(f.env, 3)).toBe(35);
  });
});
