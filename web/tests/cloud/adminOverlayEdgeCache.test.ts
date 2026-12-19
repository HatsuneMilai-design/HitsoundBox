/* eslint-disable @typescript-eslint/no-explicit-any -- 真实 SQLite 与内存 R2 夹具 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { securityDbFixture } from './securityDbFixture';
import { createSession } from '../../cloud/src/db';
import type { Env } from '../../cloud/src/env';

const deps = vi.hoisted(() => ({ purge: vi.fn(async () => {}) }));

vi.mock('../../cloud/src/edgeCache', async original => ({
  ...await original<typeof import('../../cloud/src/edgeCache')>(),
  purgeEdge: deps.purge,
}));
vi.mock('../../cloud/src/audioProbe', () => ({
  audioFileProblem: () => null,
  probeAudioDuration: () => 1,
}));
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
vi.mock('../../cloud/src/quota', async original => ({
  ...await original<typeof import('../../cloud/src/quota')>(),
  withUserStorageInvalidation: async (_env: unknown, _id: unknown, work: () => Promise<unknown>) => work(),
}));
import { apiAdminFileDelete, apiAdminFileReplace, apiAdminOfficialDelete, apiAdminOfficialUpload } from '../../cloud/src/adminOps';

let fixture: ReturnType<typeof securityDbFixture>;
let env: Env;
let token: string;
let objects: Map<string, Uint8Array>;

beforeEach(async () => {
  vi.clearAllMocks();
  fixture = securityDbFixture();
  fixture.sqlite.exec(`DELETE FROM libraries; DELETE FROM users;
    INSERT INTO users(id,osu_id,username,role) VALUES(1,101,'root','superadmin');
    INSERT INTO libraries(id,owner_id,library_name,is_system) VALUES(1,1,'official',1);
    INSERT INTO library_files(id,library_id,filename,path,category,format,size,duration) VALUES
      (1,1,'replace.wav','__extra__/replace.wav','','wav',4,1),
      (2,1,'delete.wav','__extra__/delete.wav','','wav',4,1),
      (3,1,'official-delete.wav','__extra__/official-delete.wav','','wav',4,1);`);
  objects = new Map([
    ['extra/replace.wav', new Uint8Array([1, 2, 3, 4])],
    ['extra/delete.wav', new Uint8Array([1, 2, 3, 4])],
    ['extra/official-delete.wav', new Uint8Array([1, 2, 3, 4])],
  ]);
  const bucket = {
    put: vi.fn(async (key: string, value: any) => {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(await new Response(value).arrayBuffer());
      objects.set(key, bytes);
      return { key, size: bytes.byteLength };
    }),
    delete: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    }),
    head: vi.fn(async (key: string) => objects.has(key) ? { key, size: objects.get(key)!.byteLength } : null),
    get: vi.fn(async (key: string) => {
      const bytes = objects.get(key);
      return bytes ? { key, size: bytes.byteLength, body: new Response(bytes).body } : null;
    }),
    list: vi.fn(async ({ prefix = '' }: { prefix?: string }) => ({
      objects: [...objects].filter(([key]) => key.startsWith(prefix)).map(([key, bytes]) => ({ key, size: bytes.byteLength })),
      truncated: false,
    })),
  };
  env = { ...fixture.env, SOUNDS: bucket as unknown as R2Bucket };
  token = await createSession(fixture.db, 1);
});
afterEach(() => {
  fixture.sqlite.close();
  vi.restoreAllMocks();
});

const headers = (json = false) => ({
  Cookie: `osl_session=${token}`,
  ...(json ? { 'Content-Type': 'application/json' } : {}),
});

describe('官方 overlay 变更清理 /sounds-extra 边缘缓存', () => {
  it('rolls back the official file deletion if replacement insertion fails', async () => {
    fixture.sqlite.exec(`CREATE TRIGGER reject_overlay BEFORE INSERT ON library_files
      BEGIN SELECT RAISE(ABORT, 'overlay insert failed'); END;`);
    const row = fixture.sqlite.prepare("SELECT * FROM library_files WHERE path='__extra__/replace.wav'");
    const before = row.get();
    expect(before).toMatchObject({ id: 1 });
    const form = new FormData();
    form.append('files', new File(['replacement'], 'replace.wav'));
    form.append('relativePaths', 'replace.wav');
    await expect(apiAdminOfficialUpload(new Request('https://edge.example/api/admin/official/files', {
      method: 'POST', headers: headers(), body: form,
    }), env)).rejects.toThrow();
    expect(row.get()).toEqual(before);
  });

  it('批量上传成功后按实际写入的相对路径清理', async () => {
    const form = new FormData();
    form.append('files', new File([new Uint8Array([1, 2, 3, 4])], 'first.wav'));
    form.append('files', new File([new Uint8Array([5, 6, 7, 8])], 'second.wav'));
    form.append('relativePaths', 'pack/first.wav');
    form.append('relativePaths', 'pack/second.wav');
    const response = await apiAdminOfficialUpload(new Request('https://edge.example/api/admin/official/files', {
      method: 'POST', headers: headers(), body: form,
    }), env);

    expect(response.status).toBe(200);
    expect(objects.has('extra/pack/first.wav')).toBe(true);
    expect(objects.has('extra/pack/second.wav')).toBe(true);
    expect(deps.purge).toHaveBeenCalledOnce();
    expect(deps.purge).toHaveBeenCalledWith('https://edge.example', [
      '/sounds-extra/pack/first.wav',
      '/sounds-extra/pack/second.wav',
    ]);
  });

  it('官方 overlay 删除与系统库替换/删除成功后清理对应路径', async () => {
    const officialDelete = await apiAdminOfficialDelete(new Request('https://edge.example/api/admin/official/files', {
      method: 'DELETE', headers: headers(true), body: JSON.stringify({ path: '__extra__/official-delete.wav' }),
    }), env);
    expect(officialDelete.status).toBe(200);
    expect(deps.purge).toHaveBeenNthCalledWith(1, 'https://edge.example', ['/sounds-extra/official-delete.wav']);

    const replaceForm = new FormData();
    replaceForm.set('libraryId', '1');
    replaceForm.set('path', '__extra__/replace.wav');
    replaceForm.set('file', new File([new Uint8Array([9, 9, 9, 9])], 'replace.wav'));
    const replace = await apiAdminFileReplace(new Request('https://edge.example/api/admin/files/replace', {
      method: 'POST', headers: headers(), body: replaceForm,
    }), env);
    expect(replace.status).toBe(200);
    expect(deps.purge).toHaveBeenNthCalledWith(2, 'https://edge.example', ['/sounds-extra/replace.wav']);

    const remove = await apiAdminFileDelete(new Request('https://edge.example/api/admin/files', {
      method: 'DELETE', headers: headers(true), body: JSON.stringify({ libraryId: 1, path: '__extra__/delete.wav' }),
    }), env);
    expect(remove.status).toBe(200);
    expect(deps.purge).toHaveBeenNthCalledWith(3, 'https://edge.example', ['/sounds-extra/delete.wav']);
  });

  it('purge 失败只记日志，不影响已完成的官方删除响应和数据删除', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    deps.purge.mockRejectedValueOnce(new Error('edge cache unavailable'));

    const response = await apiAdminOfficialDelete(new Request('https://edge.example/api/admin/official/files', {
      method: 'DELETE', headers: headers(true), body: JSON.stringify({ path: '__extra__/official-delete.wav' }),
    }), env);

    expect(response.status).toBe(200);
    expect(objects.has('extra/official-delete.wav')).toBe(false);
    expect(fixture.sqlite.prepare("SELECT 1 FROM library_files WHERE path='__extra__/official-delete.wav'").get()).toBeUndefined();
    expect(error).toHaveBeenCalledWith('[admin] official overlay edge purge deferred', expect.any(Error));
  });
});
