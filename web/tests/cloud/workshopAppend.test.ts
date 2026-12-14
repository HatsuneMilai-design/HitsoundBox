import { installDigestStream } from './workerDigestStream';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { securityDbFixture } from './securityDbFixture';
import { quotaFixture } from './quotaFixture';
import { createScanSession, finishScan, reserveScanBytes, readOwnedScan, reservedScanBytes } from '../../cloud/src/scanUploadSessions';
import { ensureRevisionSchema } from '../../cloud/src/libraryRevisions';
import { invalidateUserStorage } from '../../cloud/src/quota';
import { createSession, getLibrary } from '../../cloud/src/db';
import { validateSourceFields } from '../../cloud/src/libraries';
import { assertWorkshopAppendPaths, nextWorkshopVersion } from '../../cloud/src/workshopAppend';
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
import { appendWorkshopSound, apiCreateVersion, apiCreateLibrary } from '../../cloud/src/uploads';

const open: { close(): void }[] = [];
let restoreDigestStream: () => void;
beforeAll(() => { restoreDigestStream = installDigestStream(); });
afterAll(() => restoreDigestStream());
afterEach(() => { open.splice(0).forEach(db => db.close()); vi.restoreAllMocks(); });
const user = { id: 2, role: 'user' };
async function fixture(sourceType = 'original') {
  const f = securityDbFixture(), r2 = quotaFixture(); open.push(f.sqlite, r2.sqlite);
  f.sqlite.exec(`ALTER TABLE libraries ADD COLUMN sound_storage TEXT DEFAULT 'community';
    INSERT INTO users(id,username,role) VALUES(2,'owner','user'),(3,'other','user'),(4,'super','superadmin');
    INSERT INTO libraries(id,owner_id,library_name,verification_status,visibility) VALUES(1,2,'mine','approved','private');
    INSERT INTO library_files(library_id,filename,path,category,format,size,duration) VALUES(1,'old.wav','folder/old.wav','folder','wav',3,1);`);
  f.sqlite.prepare('UPDATE libraries SET source_type=?,original_creator=?,source_url=?,license_info=? WHERE id=1').run(sourceType, sourceType === 'original' ? '' : 'Glen', sourceType === 'original' ? '' : 'https://example.test', sourceType === 'original' ? '' : 'CC BY SA');
  const env = { ...f.env, SOUNDS: r2.bucket } as typeof f.env;
  await ensureRevisionSchema(f.db);
  r2.objects.set('community/1/folder/old.wav', new Uint8Array([1, 2, 3]));
  const source = sourceType === 'original' ? { sourceType } : { sourceType: 'derived', originalCreator: 'Glen', sourceUrl: 'https://example.test', licenseInfo: 'CC BY SA' };
  const scan = async (name = 'new.wav', owner = user) => {
    const lease = await createScanSession(env, owner, 'tmp-zip/source.zip', 1);
    await reserveScanBytes(env, lease, 4);
    r2.objects.set(`tmp/${lease.uploadId}/${name}`, new Uint8Array([4, 5, 6, 7]));
    r2.objects.set(`tmp-meta/${lease.uploadId}.json`, new TextEncoder().encode(JSON.stringify({ paths: [{ path: name, size: 4, duration: 1 }], totalFiles: 1, totalSize: 4, formats: { wav: 1 }, createdAt: Date.now() })));
    await finishScan(env, lease);
    return { uploadId: lease.uploadId, append: true, ...source };
  };
  const current = () => getLibrary(f.db, 1);
  const paths = () => f.sqlite.prepare('SELECT path FROM library_files WHERE library_id=1 ORDER BY path').all();
  const request = async (body: unknown, owner: number | null = 2) => {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (owner !== null) headers.set('Cookie', `osl_session=${await createSession(f.db, owner)}`);
    return new Request('https://example.test/api/libraries/1/versions', { method: 'POST', headers, body: JSON.stringify(body) });
  };
  return { ...f, ...r2, sqlite: f.sqlite, db: f.db, env, scan, current, paths, request, source };
}

describe('工坊单音效服务端追加', () => {
  it('服务端完整保留旧音频和历史，生成新不可变版本，不经客户端重打包全库', async () => {
    const f = await fixture(), body = await f.scan();
    const result = await appendWorkshopSound(f.env, await f.current(), user, body);
    expect(result.pending).toBe(false); expect(result.library.version).toBe('1.1');
    expect(f.paths()).toEqual([{ path: 'folder/old.wav' }, { path: 'new.wav' }]);
    expect(result.diff).toEqual({ added: ['new.wav'], changed: [], removed: [], total: 2 });
    expect(f.objects.get(result.library.active_prefix + 'folder/old.wav')).toEqual(new Uint8Array([1, 2, 3]));
    expect(f.objects.get(result.library.active_prefix + 'new.wav')).toEqual(new Uint8Array([4, 5, 6, 7]));
    expect(f.objects.get('community/1/folder/old.wav')).toEqual(new Uint8Array([1, 2, 3]));
    expect(await reservedScanBytes(f.env, 2)).toBe(0);
  });
  it('素材加工库沿用审核，当前批准版不变，待审副本包含旧文件和新增文件', async () => {
    const f = await fixture('reupload'), result = await appendWorkshopSound(f.env, await f.current(), user, await f.scan());
    expect(result.pending).toBe(true); expect(result.library.version).toBe('1.0'); expect(result.library.active_prefix).toBeNull();
    expect(f.paths()).toEqual([{ path: 'folder/old.wav' }]);
    const revision = f.sqlite.prepare('SELECT prefix,state FROM library_revisions WHERE id=?').get(result.revisionId) as { prefix: string; state: string };
    expect(revision.state).toBe('pending'); expect(f.objects.get(revision.prefix + 'folder/old.wav')).toEqual(new Uint8Array([1, 2, 3]));
    expect(f.objects.get(revision.prefix + 'new.wav')).toEqual(new Uint8Array([4, 5, 6, 7]));
  });
  it('相同路径含大小写变种都拒绝，不覆盖原文件；扫描仍可改名后另行处理', async () => {
    const f = await fixture(), body = await f.scan('folder/OLD.wav'), before = [...f.objects];
    await expect(appendWorkshopSound(f.env, await f.current(), user, body)).rejects.toMatchObject({ status: 409 });
    expect([...f.objects]).toEqual(before); expect(f.paths()).toEqual([{ path: 'folder/old.wav' }]);
    expect(await readOwnedScan(f.env, 2, body.uploadId)).not.toBeNull();
  });
  it('外人和超管均不能借工坊入口追加别人的库，官方库也不能选', async () => {
    const f = await fixture(), body = await f.scan();
    for (const caller of [{ id: 3, role: 'user' }, { id: 4, role: 'superadmin' }]) await expect(appendWorkshopSound(f.env, await f.current(), caller, body)).rejects.toMatchObject({ status: 403 });
    const lib = await f.current(); lib.is_system = 1;
    await expect(appendWorkshopSound(f.env, lib, user, body)).rejects.toMatchObject({ status: 403 });
    expect(f.paths()).toEqual([{ path: 'folder/old.wav' }]);
  });
  it('匿名/暂停账号由真实版本路由拒绝，账号扫描ID不能交叉使用', async () => {
    const f = await fixture(), body = await f.scan();
    expect((await apiCreateVersion(await f.request(body, null), f.env, '1')).status).toBe(401);
    f.sqlite.exec("UPDATE users SET status='suspended' WHERE id=2");
    expect((await apiCreateVersion(await f.request(body), f.env, '1')).status).toBe(403);
    f.sqlite.exec("UPDATE users SET status='normal' WHERE id=2");
    const otherBody = await f.scan('another.wav', { id: 3, role: 'user' });
    await expect(appendWorkshopSound(f.env, await f.current(), user, otherBody)).rejects.toMatchObject({ status: 422 });
  });
  it('加工素材不能写进原创库或改变既有作者/许可，需建立同来源私人库', async () => {
    const f = await fixture(), body = await f.scan();
    await expect(appendWorkshopSound(f.env, await f.current(), user, { ...body, sourceType: 'derived', originalCreator: 'Glen', sourceUrl: 'https://example.test', licenseInfo: 'CC BY SA' })).rejects.toMatchObject({ status: 422 });
    const g = await fixture('reupload'), next = await g.scan();
    await expect(appendWorkshopSound(g.env, await g.current(), user, { ...next, licenseInfo: 'different' })).rejects.toMatchObject({ status: 422 });
  });
  it('容量计算包括现有文件的新快照，配额失败不能写持久内容', async () => {
    const f = await fixture(), body = await f.scan();
    f.sqlite.exec("INSERT INTO settings(key,value) VALUES('maxStorageMBPerUser','1')");
    // 已有接近1MiB的库本体，再复制完整快照会超限。
    const bytes = new Uint8Array(700_000); f.objects.set('community/1/folder/old.wav', bytes);
    f.sqlite.exec('UPDATE library_files SET size=700000 WHERE library_id=1');
    await invalidateUserStorage(f.env, 2);
    await expect(appendWorkshopSound(f.env, await f.current(), user, body)).rejects.toMatchObject({ status: 413 });
    expect(f.paths()).toEqual([{ path: 'folder/old.wav' }]);
  });
  it('R2复制失败回收候选区域和正式副本预留，旧音频保持且扫描可重试', async () => {
    const f = await fixture(), body = await f.scan();
    f.bucket.put.mockRejectedValueOnce(new Error('R2 unavailable'));
    await expect(appendWorkshopSound(f.env, await f.current(), user, body)).rejects.toThrow('R2 unavailable');
    expect(f.paths()).toEqual([{ path: 'folder/old.wav' }]);
    expect(f.objects.get('community/1/folder/old.wav')).toEqual(new Uint8Array([1, 2, 3]));
    expect(await readOwnedScan(f.env, 2, body.uploadId)).not.toBeNull();
    expect(await reservedScanBytes(f.env, 2)).toBe(4);
  });
  it('开始复制后版本变化由CAS拒绝，不覆盖另一已提交版本', async () => {
    const f = await fixture(), body = await f.scan(), originalPut = f.bucket.put.getMockImplementation()!;
    f.bucket.put.mockImplementationOnce(async (...args) => { const result = await originalPut(...args); f.sqlite.exec("UPDATE libraries SET version='2.0' WHERE id=1"); return result; });
    await expect(appendWorkshopSound(f.env, await f.current(), user, body)).rejects.toMatchObject({ status: 409 });
    expect((await f.current()).version).toBe('2.0'); expect(f.paths()).toEqual([{ path: 'folder/old.wav' }]);
  });
  it('新建私人加工库真实保存外站作者和许可，不伪造osu ID，保持待审', async () => {
    const f = await fixture('reupload'), body = await f.scan();
    const req = await f.request({ ...body, name: '私人鼓点', visibility: 'private', tags: '音效工坊' });
    const response = await apiCreateLibrary(req, f.env); expect(response.status).toBe(200);
    const data = await response.json() as { library: { visibility: string; source_type: string; original_creator_id: number | null; original_creator: string; license_info: string; verification_status: string } };
    expect(data.library).toMatchObject({ visibility: 'private', source_type: 'reupload', original_creator_id: null, original_creator: 'Glen', license_info: 'CC BY SA', verification_status: 'pending' });
  });
  it('原转载必填osu ID规则保留，derived仍需作者、来源和许可，版本大整数递增无精度损失', () => {
    expect(validateSourceFields({ sourceType: 'reupload', originalCreator: 'Glen', sourceUrl: 'https://example.test', licenseInfo: 'CC BY SA' }).ok).toBe(false);
    expect(validateSourceFields({ sourceType: 'derived' }).ok).toBe(false);
    expect(nextWorkshopVersion('1.999999999999999999999')).toBe('1.1000000000000000000000');
    expect(() => assertWorkshopAppendPaths([], [{ path: 'a.mp3', size: 2 }])).toThrow('WAV');
  });
});
