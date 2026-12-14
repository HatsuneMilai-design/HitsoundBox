import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { quotaFixture } from './quotaFixture';
import { createScanSession } from '../../cloud/src/scanUploadSessions';

const arc = vi.hoisted(() => ({
  entries: [{ name: 'kick.wav', dir: false, size: 5, compressed: 5 }],
  extract: vi.fn(async () => new Uint8Array(5)),
  dispose: vi.fn(async () => {}),
}));
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: async () => arc }));
vi.mock('../../cloud/src/audioProbe', () => ({ audioFileProblem: () => null, probeAudioDuration: () => 1 }));

import { scanZipObject } from '../../cloud/src/uploads';

const fixtures: ReturnType<typeof quotaFixture>[] = [];
async function fixture(failManifest = false) {
  const f = quotaFixture(); fixtures.push(f);
  f.sqlite.exec(`CREATE TABLE library_files(id INTEGER PRIMARY KEY,library_id INTEGER,path TEXT,size INTEGER);
    ALTER TABLE libraries ADD COLUMN initializing INTEGER NOT NULL DEFAULT 0;`);
  const put = f.bucket.put.getMockImplementation()!;
  f.bucket.put.mockImplementation(async (key, value) => {
    if (failManifest && key.startsWith('tmp-meta/')) throw new Error('manifest write failure');
    return put(key,value);
  });
  const user = { id: 1, role: 'user' };
  const lease = await createScanSession(f.env,user,'tmp-mp/pack.zip',0);
  return { ...f, context: { lease,user } };
}
afterEach(() => fixtures.splice(0).forEach(f => f.sqlite.close()));

describe('分片扫描交付前检查租约与暂存回滚', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  it('清单写入失败清掉本轮解压文件，不留无清单目录', async () => {
    const f = await fixture(true);
    await expect(scanZipObject(f.env, 'tmp-mp/pack.zip','',f.context)).rejects.toThrow('manifest write failure');
    expect(f.objects.size).toBe(0);
    expect(arc.dispose).toHaveBeenCalledOnce();
  });
  it('清单写入前丢失操作 token 会清掉已解压文件', async () => {
    const f = await fixture();
    const check = vi.fn(async () => { throw Object.assign(new Error('lease lost'), { status: 409 }); });
    await expect(scanZipObject(f.env, 'tmp-mp/pack.zip', '', { ...f.context, checkLease: check })).rejects.toMatchObject({ status: 409 });
    expect(f.objects.size).toBe(0);
  });
  it('清单写入期间丢失操作 token 同时清掉文件与已写清单', async () => {
    const f = await fixture();
    const check = vi.fn(async () => {
      if ([...f.objects.keys()].some(key=>key.startsWith('tmp-meta/'))) throw Object.assign(new Error('lease lost'),{status:409});
    });
    await expect(scanZipObject(f.env, 'tmp-mp/pack.zip', '', { ...f.context, checkLease: check })).rejects.toMatchObject({ status: 409 });
    expect(check.mock.calls.length).toBeGreaterThan(2);
    expect(f.objects.size).toBe(0);
  });
});
