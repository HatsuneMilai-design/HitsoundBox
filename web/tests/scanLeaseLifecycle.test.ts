import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useScanLease } from '@/lib/useScanLease';

const h = vi.hoisted(() => ({ cleanups: [] as (() => void)[], cancel: vi.fn(), error: vi.fn() }));
vi.mock('react', () => ({
  useState: () => [null, vi.fn()],
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => void | (() => void)) => { const cleanup = effect(); if (cleanup) h.cleanups.push(cleanup); },
}));
vi.mock('@shared/lib/api', () => ({ cancelScanUploadApi: h.cancel }));
vi.mock('sonner', () => ({ toast: { error: h.error } }));
beforeEach(() => { h.cleanups = []; h.cancel.mockReset().mockResolvedValue({ ok: true }); h.error.mockReset(); });
const close = () => h.cleanups.forEach(cleanup => cleanup());

describe('扫描暂存从选择到转正式的窗口生命周期', () => {
  it('换包释放旧扫描，成功转正式后取消或卸载不再删除该扫描', async () => {
    const lease = useScanLease<{ uploadId: string }>();
    await lease.adopt({ uploadId: 'old' });
    await lease.adopt({ uploadId: 'new' });
    expect(h.cancel.mock.calls).toEqual([['old']]);
    const publish = vi.fn(async upload => upload.uploadId);
    expect(await lease.consume(publish)).toBe('new');
    await lease.release(); close();
    expect(h.cancel.mock.calls).toEqual([['old']]);
  });

  it('提交过程中关闭窗口等待结果，成功 consume 不发送取消', async () => {
    const lease = useScanLease<{ uploadId: string }>();
    await lease.adopt({ uploadId: 'in-flight' });
    let finish!: (value: string) => void;
    const pending = lease.consume(() => new Promise<string>(resolve => { finish = resolve; }));
    close();
    expect(h.cancel).not.toHaveBeenCalled();
    finish('created');
    expect(await pending).toBe('created');
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it('提交过程中关闭，提交失败后再释放仍未 consume 的暂存', async () => {
    const lease = useScanLease<{ uploadId: string }>();
    await lease.adopt({ uploadId: 'failed' });
    let fail!: (reason: Error) => void;
    const pending = lease.consume(() => new Promise<string>((_resolve, reject) => { fail = reject; }));
    close();
    const failure = expect(pending).rejects.toThrow('publish failed');
    fail(new Error('publish failed'));
    await failure;
    expect(h.cancel.mock.calls).toEqual([['failed']]);
  });

  it('卸载之后才完成的扫描结果立即取消，不遗留暂存', async () => {
    const lease = useScanLease<{ uploadId: string }>();
    close();
    await lease.adopt({ uploadId: 'late' });
    expect(h.cancel.mock.calls).toEqual([['late']]);
  });

  it('仍挂载但版本窗口已关闭时，晚到的扫描结果也立即取消', async () => {
    const lease = useScanLease<{ uploadId: string }>(false);
    await lease.adopt({ uploadId: 'closed-dialog' });
    expect(h.cancel.mock.calls).toEqual([['closed-dialog']]);
  });

  it('取消失败显示清理错误，暂存由服务端保留至过期；关闭不会无限重试', async () => {
    const lease = useScanLease<{ uploadId: string }>();
    await lease.adopt({ uploadId: 'expires-later' });
    h.cancel.mockRejectedValueOnce(new Error('temporarily unavailable'));
    await lease.release(); close();
    expect(h.error).toHaveBeenCalledWith(expect.stringContaining('将保留到过期'));
    expect(h.cancel).toHaveBeenCalledTimes(1);
  });
});
