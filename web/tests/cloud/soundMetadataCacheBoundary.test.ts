/* eslint-disable @typescript-eslint/no-explicit-any -- Worker边界使用真实SQLite及最小R2索引夹具 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { edgeCacheable } from '../../cloud/src/edgeCache';
import type { Env } from '../../cloud/src/env';
import { securityDbFixture } from './securityDbFixture';
import { recordSoundLocation } from '../../cloud/src/soundContents';

const h = vi.hoisted(() => ({ viewer: null as null | { id: number; osu_id: number; role: string } }));
vi.mock('../../cloud/src/guards', async original => ({ ...await original<typeof import('../../cloud/src/guards')>(), sessionUser: async () => h.viewer }));
vi.mock('../../cloud/src/fileCounts', async original => ({ ...await original<typeof import('../../cloud/src/fileCounts')>(), ensureFileCounts: async () => {} }));
vi.mock('../../cloud/src/libraryClassification', () => ({ ensureLibraryClassification: async () => {} }));
vi.mock('../../cloud/src/libraryRevisions', async original => ({ ...await original<typeof import('../../cloud/src/libraryRevisions')>(), ensureRevisionSchema: async () => {} }));
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
import worker from '../../cloud/src/worker';

let f: ReturnType<typeof securityDbFixture>;
let env: Env;
const hash = 'a'.repeat(64);
const get = (path: string,headers?:HeadersInit) => worker.fetch(new Request(`https://local.test${path}`,{headers}), env, { waitUntil() {} } as unknown as ExecutionContext);
beforeEach(async () => {
  h.viewer = { id: 1, osu_id: 101, role: 'user' };
  f = securityDbFixture();
  f.sqlite.exec(`ALTER TABLE libraries ADD COLUMN sound_storage TEXT DEFAULT '';
    ALTER TABLE libraries ADD COLUMN active_prefix TEXT;
    ALTER TABLE libraries ADD COLUMN initializing INTEGER DEFAULT 0;
    INSERT INTO users(id,osu_id,username) VALUES(1,101,'Alice'),(2,102,'Bob');
    INSERT INTO libraries(id,owner_id,library_name,visibility,sound_storage) VALUES
      (1,1,'PrivateOrigins','private',''),(2,2,'LegacyPublic','public','sounds');
    INSERT INTO library_files(id,library_id,filename,path,category,format,size,duration) VALUES
      (1,1,'secret.wav','private/secret.wav','private','wav',4,1),(2,2,'renamed.wav','renamed.wav','','wav',4,1);`);
  await recordSoundLocation(f.db, { key: 'community/1/private/secret.wav', sha256: hash, size: 4, libraryId: 1, path: 'private/secret.wav' });
  await recordSoundLocation(f.db, { key: 'sounds/renamed.wav', sha256: hash, size: 4, libraryId: 2, path: 'renamed.wav' });
  const index = JSON.stringify({ generatedAt: '', soundsDir: 'sounds', count: 1, sounds: [{ name: 'renamed.wav', path: 'renamed.wav', category: '', format: 'wav', size: 4, duration: 1 }] });
  env = { ...f.env, RATE_LIMITS: 'off', EDGE_CACHE: 'off', SOUNDS: {
    head:async()=>({size:4,customMetadata:{'osl-shared-sound':'v1','osl-sha256':hash,'osl-size':'4'},etag:'sound',httpEtag:'"sound"',uploaded:new Date()}),
    get: async (key: string) => key === 'data/audio.json'
      ? { body: new Response(index).body, json: async () => JSON.parse(index), httpEtag: '"index"' } : null,
  } } as any;
});
afterEach(() => f.sqlite.close());

describe('可持久缓存的音效索引不含个人可见来源', () => {
  it('重建索引无需清理共享缓存，两个索引始终回源检查可见性', () => {
    const enabled = { ...env, EDGE_CACHE: 'on' };
    const cacheable = (path: string) => edgeCacheable(enabled, new Request('https://local.test' + path), path);
    expect(cacheable('/api/settings')).toBe(true);
    expect(cacheable('/api/sounds')).toBe(false);
    expect(cacheable('/api/tree')).toBe(false);
  });
  it('树索引只在带验证头时查询 R2 条件，权限撤回后相同 ETag 也不能返回 304', async () => {
    const read=vi.fn(async (_key:string,opts?:R2GetOptions) => opts?.onlyIf
      ? {httpEtag:'"tree"'} : {httpEtag:'"tree"',body:new Response('{}').body,json:async()=>({})});
    env.SOUNDS.get=read as any;
    expect((await get('/api/tree')).status).toBe(200);
    expect(read.mock.calls[0]).toEqual(['data/tree.json',undefined]);
    expect((await get('/api/tree',{'If-None-Match':'"tree"'})).status).toBe(304);
    expect((read.mock.calls[1][1]?.onlyIf as Headers).get('If-None-Match')).toBe('"tree"');
    f.sqlite.exec("UPDATE libraries SET visibility='private' WHERE id=2");
    h.viewer=null;
    expect((await get('/api/tree',{'If-None-Match':'"tree"'})).status).toBe(404);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('来源库主登录时索引也只返回匿名来源，跨账号缓存不包含私有名字或路径', async () => {
    const response = await get('/api/sounds');
    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.sounds[0]).toMatchObject({ sha256: hash, name: 'renamed.wav' });
    expect(body.sounds[0].source).toBeUndefined();
    expect(JSON.stringify(body)).not.toMatch(/PrivateOrigins|private\/secret.wav|Alice/);
    h.viewer = null;
    expect(await (await get('/api/sounds')).json()).toEqual(body);
  });
  it('当前账号有权查看的私有来源仍可在非持久缓存的库详情显示，登出后隐藏', async () => {
    const personal = await get('/api/libraries/2');
    expect(personal.status).toBe(200);
    expect((await personal.json() as any).files[0]).toMatchObject({ source: { libraryId: 1, libraryName: 'PrivateOrigins', ownerName: 'Alice' } });
    h.viewer = null;
    const anonymous = await get('/api/libraries/2');
    expect(anonymous.status).toBe(200);
    expect((await anonymous.json() as any).files[0].source).toBeUndefined();
  });
});
