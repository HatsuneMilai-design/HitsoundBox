import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAdminBackupApi, fetchAdminStorageApi } from '@/lib/api';

afterEach(() => vi.unstubAllGlobals());
describe('后台按需维护API', () => {
  it('普通存储读取保留快照接口，显式刷新才传refresh=1', async () => {
    const fetcher = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetcher);
    await fetchAdminStorageApi();
    await fetchAdminStorageApi(true);
    expect(fetcher.mock.calls.map((call) => call[0])).toEqual(['/api/admin/storage', '/api/admin/storage?refresh=1']);
  });

  it('手动创建备份使用POST，返回ZIP和响应中的文件名', async () => {
    const fetcher = vi.fn(async () => new Response('zip bytes', {
      headers: { 'Content-Type': 'application/zip', 'Content-Disposition': "attachment; filename*=UTF-8''osu%20backup.zip" },
    }));
    vi.stubGlobal('fetch', fetcher);
    const result = await createAdminBackupApi();
    expect(fetcher.mock.calls[0]).toEqual(['/api/admin/backup', { method: 'POST' }]);
    expect(result.name).toBe('osu backup.zip');
    expect(await result.blob.text()).toBe('zip bytes');
  });

  it('备份鉴权失败保持后端错误原因与状态，不把JSON当作ZIP下载', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: '禁止访问' }), { status: 403 })));
    await expect(createAdminBackupApi()).rejects.toMatchObject({ message: '禁止访问', status: 403 });
  });
});
