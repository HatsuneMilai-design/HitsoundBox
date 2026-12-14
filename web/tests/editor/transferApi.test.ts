import { describe, expect, it, vi } from 'vitest';
import { createEditorTransferApi } from '@/editor/cloud/transferApi';
import { CloudApiError } from '@/editor/cloud/cloudApi';

describe('地图发送与接收接口', () => {
  it('玩家查找编码查询并透传取消信号，关闭响应缓存', async () => {
    const fetch = vi.fn(async () => Response.json({ users: [] }));
    const api = createEditorTransferApi(fetch);
    const signal = new AbortController().signal;
    expect(await api.findRecipients(' [Player] ', signal)).toEqual([]);
    expect(fetch).toHaveBeenCalledWith('/api/editor/recipients?q=%5BPlayer%5D', expect.objectContaining({ signal, cache: 'no-store' }));
  });
  it('发送只提交选定版本和注册玩家数字ID；下载只走指定转交端点', async () => {
    const fetch = vi.fn(async () => Response.json({ transfer: { id: 't' } }));
    const api = createEditorTransferApi(fetch);
    await api.send('saved-version', 12345);
    expect(fetch).toHaveBeenLastCalledWith('/api/editor/transfers', expect.objectContaining({ method: 'POST', body: JSON.stringify({ saveId: 'saved-version', recipientOsuId: 12345 }) }));
    await api.getBlob('t/1', 'sha');
    expect(fetch).toHaveBeenLastCalledWith('/api/editor/transfers/t%2F1/blobs/sha', expect.objectContaining({ cache: 'no-store' }));
  });
  it('服务端业务错误保留状态和中文说明', async () => {
    const api = createEditorTransferApi(async () => Response.json({ error: '这份地图已过期' }, { status: 410 }));
    await expect(api.accept('t')).rejects.toMatchObject({ message: '这份地图已过期', status: 410 });
    await expect(api.reject('t')).rejects.toBeInstanceOf(CloudApiError);
  });
  it('接收确认透传独立取消信号，允许限时后台确认', async () => {
    const fetch = vi.fn(async () => Response.json({ ok: true }));
    const signal = new AbortController().signal;
    await createEditorTransferApi(fetch).complete('t', signal);
    expect(fetch).toHaveBeenCalledWith('/api/editor/transfers/t/complete', expect.objectContaining({ method: 'POST', signal, cache: 'no-store' }));
  });
});
