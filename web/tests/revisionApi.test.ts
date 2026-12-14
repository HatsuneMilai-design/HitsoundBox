import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '@/lib/api';

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('候审 API 始终绑定具体版本，保留首次送审兼容', () => {
  it('审核更新版本发送 revisionId，首次审核省略 revisionId', async () => {
    await api.reviewActionApi(4, 'approve', '', 'revision-a');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ action: 'approve', reason: '', revisionId: 'revision-a' });
    await api.reviewActionApi(4, 'reject', '缺少来源');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ action: 'reject', reason: '缺少来源' });
  });

  it('预览、音频、下载和取消使用同一个候审版本并编码音频路径', async () => {
    await api.fetchRevisionApi(4, 'revision-a');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/libraries/4/revisions/revision-a');
    expect(api.revisionFileUrl(4, 'revision-a', '中文/#a &b.wav')).toBe('/api/libraries/4/revisions/revision-a/file?path=%E4%B8%AD%E6%96%87%2F%23a%20%26b.wav');
    expect(api.revisionFileUrl(4, 'revision-a', 'a.wav', true)).toBe('/api/libraries/4/revisions/revision-a/file?path=a.wav&download=1');
    await api.cancelRevisionApi(4, 'revision-a');
    expect(fetchMock.mock.calls[1]).toEqual(['/api/libraries/4/revisions/revision-a', { method: 'DELETE' }]);
  });

  it('取消已扫描暂存使用扫描 ID，服务端已清理的 404 视为完成', async () => {
    await api.cancelScanUploadApi('scan-a');
    expect(fetchMock.mock.calls[0]).toEqual(['/api/uploads/scan-a', { method: 'DELETE' }]);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: '不存在' }), { status: 404 }));
    await expect(api.cancelScanUploadApi('scan-a')).resolves.toEqual({ ok: true });
  });
});
