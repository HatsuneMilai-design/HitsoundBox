// 编辑器云端保存的接口客户端（2026-10-08，后端 cloud/src/editorSaves.ts）：请求形状与错误映射。

import { describe, expect, it, vi } from 'vitest';
import { CloudApiError, createCloudApi } from '@/editor/cloud/cloudApi';

interface Call {
  url: string;
  init?: RequestInit;
}

function fakeFetch(respond: (url: string, init?: RequestInit) => Response) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return respond(url, init);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('createCloudApi', () => {
  it.each([true, false])('enforces the reserved byte limit before buffering a whole blob (declared=%s)', async (declared) => {
    const cancel = vi.fn();
    const { signal } = new AbortController();
    const { fetchImpl, calls } = fakeFetch(() => new Response(new ReadableStream({
      start(stream) { stream.enqueue(new Uint8Array([1, 2, 3])); },
      cancel,
    }), { headers: declared ? { 'Content-Length': '3' } : {} }));
    await expect(createCloudApi(fetchImpl).getBlob('sha', signal, 2)).rejects.toThrow('安全加载限制');
    expect(calls[0].init?.signal).toBe(signal);
    expect(cancel).toHaveBeenCalledOnce();
  });
  it('getSaveMeta 仅返回 meta，并传递转义后的 id 与取消信号', async () => {
    const meta = { title: 'Song', artist: 'Artist', creator: 'Mapper', version: 'Hard', difficultyCount: 1, fileCount: 2 };
    const { calls, fetchImpl } = fakeFetch((url) => jsonRes({ meta: url.includes('none') ? null : meta }));
    const { signal } = new AbortController();
    const api = createCloudApi(fetchImpl);
    await expect(api.getSaveMeta('a/b', signal)).resolves.toEqual(meta);
    await expect(api.getSaveMeta('none')).resolves.toBeNull();
    expect(calls[0]).toMatchObject({ url: '/api/editor/saves/a%2Fb/meta', init: { signal } });
  });

  it('listSaves / getSave / deleteSave：路径与方法；id 转义', async () => {
    const { calls, fetchImpl } = fakeFetch((url) =>
      url.endsWith('/api/editor/saves')
        ? jsonRes({ saves: [{ id: 's1', fileKey: 'p_1', name: 'A', size: 3, createdAt: 5 }], usedBytes: 3, capBytes: 10 })
        : jsonRes({ save: { id: 's1', fileKey: 'p_1', name: 'A', size: 3, createdAt: 5, manifest: 'm', blobs: ['m'] }, ok: true }),
    );
    const api = createCloudApi(fetchImpl);
    const list = await api.listSaves();
    expect(list.saves[0].name).toBe('A');
    expect(list.capBytes).toBe(10);
    expect((await api.getSave('a/b')).manifest).toBe('m');
    await api.deleteSave('s1');
    expect(calls.map((c) => [c.init?.method ?? 'GET', c.url])).toEqual([
      ['GET', '/api/editor/saves'],
      ['GET', '/api/editor/saves/a%2Fb'],
      ['DELETE', '/api/editor/saves/s1'],
    ]);
  });

  it('deleteFile：优先走批量 DELETE；遇到旧后端 404 not found 时分页逐条删除降级', async () => {
    const direct = fakeFetch(() => jsonRes({ ok: true, deletedCount: 3 }));
    const res = await createCloudApi(direct.fetchImpl).deleteFile('p_1');
    expect(res).toEqual({ deletedCount: 3 });
    expect(direct.calls.map((c) => [c.init?.method ?? 'GET', c.url])).toEqual([
      ['DELETE', '/api/editor/saves?fileKey=p_1'],
    ]);

    const legacy = fakeFetch((url, init) => {
      if (init?.method === 'DELETE' && url.includes('?fileKey=')) {
        return jsonRes({ error: 'not found' }, 404);
      }
      if (init?.method === 'DELETE') {
        return jsonRes({ ok: true });
      }
      if (url.includes('cursor=c1')) {
        return jsonRes({ saves: [{ id: 'v3', fileKey: 'p_1', name: 'A', size: 1, createdAt: 1 }], nextCursor: null, usedBytes: 0, capBytes: 10 });
      }
      return jsonRes({
        saves: [
          { id: 'v1', fileKey: 'p_1', name: 'A', size: 1, createdAt: 3 },
          { id: 'v2', fileKey: 'p_1', name: 'A', size: 1, createdAt: 2 },
          { id: 'other', fileKey: 'p_other', name: 'B', size: 1, createdAt: 2 },
        ],
        nextCursor: 'c1',
        usedBytes: 0,
        capBytes: 10,
      });
    });
    const fallbackRes = await createCloudApi(legacy.fetchImpl).deleteFile('p_1');
    expect(fallbackRes).toEqual({ deletedCount: 3 });
    expect(legacy.calls.map((c) => [c.init?.method ?? 'GET', c.url])).toEqual([
      ['DELETE', '/api/editor/saves?fileKey=p_1'],
      ['GET', '/api/editor/saves?fileKey=p_1'],
      ['GET', '/api/editor/saves?fileKey=p_1&cursor=c1'],
      ['DELETE', '/api/editor/saves/v3'],
      ['DELETE', '/api/editor/saves/v2'],
      ['DELETE', '/api/editor/saves/v1'],
    ]);

    const missing = fakeFetch(() => jsonRes({ error: '记录不存在' }, 404));
    await expect(createCloudApi(missing.fetchImpl).deleteFile('p_missing')).rejects.toMatchObject({ status: 404, message: '记录不存在' });
    expect(missing.calls).toHaveLength(1);
  });

  it('文件页、单文件历史与分页游标分别编码，保留默认旧客户端路径', async () => {
    const { calls, fetchImpl } = fakeFetch(() => jsonRes({ saves: [], nextCursor: null, usedBytes: 0, capBytes: 1 }));
    const api = createCloudApi(fetchImpl);
    await api.listSaves({ files: true, currentFileKey: 'p_1', cursor: '1000:25' });
    await api.listSaves({ fileKey: 'p_1', cursor: '1000:10' });
    expect(new URL(calls[0].url, 'https://local.test').searchParams.get('files')).toBe('1');
    expect(new URL(calls[0].url, 'https://local.test').searchParams.get('currentFileKey')).toBe('p_1');
    expect(new URL(calls[1].url, 'https://local.test').searchParams.get('fileKey')).toBe('p_1');
    expect(new URL(calls[1].url, 'https://local.test').searchParams.get('cursor')).toBe('1000:10');
  });

  it('missingBlobs：POST JSON；putBlob：PUT 原始字节（octet-stream）；getBlob 取回 Blob', async () => {
    const { calls, fetchImpl } = fakeFetch((url, init) => {
      if (url.endsWith('/check')) return jsonRes({ missing: ['b'] });
      if (init?.method === 'PUT') return jsonRes({ ok: true }, 201);
      return new Response('bytes');
    });
    const api = createCloudApi(fetchImpl);
    expect(await api.missingBlobs(['a', 'b'])).toEqual(['b']);
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ shas: ['a', 'b'] });
    expect(calls[0].init?.method).toBe('POST');
    const blob = new Blob(['xyz']);
    await api.putBlob('b', blob);
    expect(calls[1].url).toBe('/api/editor/blobs/b');
    expect(calls[1].init?.method).toBe('PUT');
    expect(calls[1].init?.body).toBe(blob);
    expect(new Headers(calls[1].init?.headers).get('Content-Type')).toBe('application/octet-stream');
    expect(await (await api.getBlob('b')).text()).toBe('bytes');
  });

  it('missingBlobs：空列表不发请求', async () => {
    const { calls, fetchImpl } = fakeFetch(() => jsonRes({ missing: [] }));
    expect(await createCloudApi(fetchImpl).missingBlobs([])).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('createSave：POST JSON；unchanged 缺省 false', async () => {
    const { calls, fetchImpl } = fakeFetch(() => jsonRes({ save: { id: 's2', fileKey: 'p', name: 'N', size: 1, createdAt: 2 } }, 201));
    const r = await createCloudApi(fetchImpl).createSave({ fileKey: 'p', name: 'N', manifest: 'm', blobs: ['m'] });
    expect(r).toEqual({ save: { id: 's2', fileKey: 'p', name: 'N', size: 1, createdAt: 2 }, unchanged: false });
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ fileKey: 'p', name: 'N', manifest: 'm', blobs: ['m'] });
  });

  it('失败：用服务端 error 文案 + 状态码；不是 JSON → 「请求失败（状态码）」', async () => {
    const api1 = createCloudApi(fakeFetch(() => jsonRes({ error: '云端空间已满' }, 413)).fetchImpl);
    await expect(api1.putBlob('a', new Blob(['x']))).rejects.toMatchObject({ message: '云端空间已满', status: 413 });
    const api2 = createCloudApi(fakeFetch(() => new Response('oops', { status: 500 })).fetchImpl);
    const err = await api2.listSaves().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CloudApiError);
    expect((err as CloudApiError).message).toBe('请求失败（500）');
  });
});
