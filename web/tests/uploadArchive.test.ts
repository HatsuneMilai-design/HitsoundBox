import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { scanArchive, DIRECT_UPLOAD_MAX } from '@/lib/uploadArchive';
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
function largeFile() { const file = new File([], 'sounds.zip'); Object.defineProperty(file, 'size', { value: 81 * 1024 * 1024 }); return file; }

describe('新建库与发布版本共用压缩包上传', () => {
  it('小包直传FormData，不额外建立分片任务', async () => {
    const fetcher = vi.fn(async () => response({ uploadId: 'scan' })); const file = new File(['small'], 'sounds.zip');
    expect((await scanArchive(file, { fetcher })).status).toBe(200);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/uploads/scan'); expect((init.body as FormData).get('file')).toEqual(file);
  });
  it('超过80MiB按服务器片长顺序分片，再带原始文件名完成；测试不分配大块数据', async () => {
    expect(DIRECT_UPLOAD_MAX).toBe(16 * 1024 * 1024);
    const file = largeFile(), slice = vi.spyOn(file, 'slice');
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetcher: typeof fetch = async (input, init) => { const url = String(input); calls.push({ url, init }); return response(url.endsWith('/create') ? { key: 'tmp/key', uploadId: 'multipart', partSize: 10 * 1024 * 1024 } : url.includes('/part?') ? { etag: `e${calls.length}` } : { uploadId: 'scanned' }); };
    expect(await (await scanArchive(file, { fetcher })).json()).toEqual({ uploadId: 'scanned' });
    expect(slice).toHaveBeenCalledTimes(9); expect(calls.filter(call => call.url.includes('/part?'))).toHaveLength(9);
    const completed = JSON.parse(String(calls.at(-1)?.init?.body));
    expect(completed).toMatchObject({ filename: 'sounds.zip', key: 'tmp/key', uploadId: 'multipart' }); expect(completed.parts).toHaveLength(9);
    expect(calls.some(call => call.url.endsWith('/abort'))).toBe(false);
  });
  it.each(['part', 'complete'])('%s失败保留服务器错误并撤回分片任务', async stage => {
    const calls: string[] = [];
    const fetcher: typeof fetch = async input => { const url = String(input); calls.push(url); return response(url.endsWith('/create') ? { key: 'k', uploadId: 'm', partSize: 100 * 1024 * 1024 } : url.includes(`/${stage}`) ? { error: '空间已满' } : { etag: 'e' }, url.includes(`/${stage}`) ? 413 : 200); };
    const result = await scanArchive(largeFile(), { fetcher }); expect(result.status).toBe(413); expect(await result.json()).toMatchObject({ error: '空间已满' });
    expect(calls.at(-1)).toBe('/api/uploads/multipart/abort');
  });
  it('完成请求断网也尝试清理，清理失败不掩盖原错误', async () => {
    const calls: string[] = [];
    const fetcher: typeof fetch = async input => { const url = String(input); calls.push(url); if (url.endsWith('/complete') || url.endsWith('/abort')) throw new Error(url.endsWith('/complete') ? '断网' : '清理失败'); return response(url.endsWith('/create') ? { key: 'k', uploadId: 'm', partSize: 100 * 1024 * 1024 } : { etag: 'e' }); };
    await expect(scanArchive(largeFile(), { fetcher })).rejects.toThrow('断网'); expect(calls.at(-1)).toContain('/abort');
  });
  it('两个实际入口都使用同一个上传器，不再单独直传或复制分片流程', () => {
    for (const path of ['src/components/UploadLibraryButton.tsx', 'src/components/VersionsDialog.tsx']) {
      const source = readFileSync(path, 'utf8'); expect(source).toContain('scanArchive('); expect(source).not.toContain("fetch('/api/uploads/scan'");
    }
  });
});
