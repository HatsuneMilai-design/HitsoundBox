import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const records = vi.hoisted(() => new Map<string, { blob: Blob; ts: number }>());
vi.mock('idb', () => ({ openDB: vi.fn(async () => ({
  addEventListener() {},
  get: async (_store: string, key: string) => records.get(key),
  put: async (_store: string, value: { blob: Blob; ts: number }, key: string) => { records.set(key, value); },
  getAllKeys: async () => [...records.keys()],
  transaction: () => ({ store: { get: async (key: string) => records.get(key), delete: async (key: string) => { records.delete(key); } }, done: Promise.resolve() }),
})) }));
const url = '/community/5/kit/clap.wav';
const staticUrl = '/samples/drums/black-pearl/snare.wav';
const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }

beforeEach(() => {
  vi.resetModules(); records.clear();
  const localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('window', { location: new URL('http://localhost/workshop'), localStorage });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('首页与工坊共用原音缓存', () => {
  it('首页相对URL与工坊绝对URL、并发与后续读取共用一次请求', async () => {
    const { getAudioBlob } = await import('@/lib/audioCache');
    const pending = deferred<Response>(); const fetcher = vi.fn().mockReturnValue(pending.promise); vi.stubGlobal('fetch', fetcher);
    const a = getAudioBlob(url), b = getAudioBlob(`http://localhost${url}`, { signal: new AbortController().signal, maxBytes: 20 });
    await tick(); expect(fetcher).toHaveBeenCalledTimes(1);
    pending.resolve(new Response('original'));
    expect(await a).toBe(await b);
    expect(await getAudioBlob(url)).toBe(await a); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('单个消费者取消立即结束，但不取消其他消费者的共用下载', async () => {
    const { getAudioBlob } = await import('@/lib/audioCache');
    const pending = deferred<Response>(); const fetcher = vi.fn().mockReturnValue(pending.promise); vi.stubGlobal('fetch', fetcher);
    const controller = new AbortController();
    const canceled = getAudioBlob(url, { signal: controller.signal }), kept = getAudioBlob(url);
    const rejection = expect(canceled).rejects.toMatchObject({ name: 'AbortError' });
    await tick(); controller.abort(); await rejection;
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(false);
    pending.resolve(new Response('kept')); expect(await (await kept).text()).toBe('kept'); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('全部取消时中止底层下载，重新点击不复用已取消请求', async () => {
    const { getAudioBlob } = await import('@/lib/audioCache');
    const pending = deferred<Response>(); const fetcher = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(new Response('retry')); vi.stubGlobal('fetch', fetcher);
    const controller = new AbortController(), old = getAudioBlob(url, { signal: controller.signal });
    const rejection = expect(old).rejects.toMatchObject({ name: 'AbortError' }); await tick(); controller.abort(); await rejection;
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    expect(await (await getAudioBlob(url)).text()).toBe('retry'); pending.resolve(new Response('late'));
    await tick(); expect(await (await getAudioBlob(url)).text()).toBe('retry'); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('已取消的输入不碰缓存或网络，失败后可重新请求', async () => {
    const { getAudioBlob } = await import('@/lib/audioCache');
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('denied', { status: 403 })).mockResolvedValue(new Response('ok')); vi.stubGlobal('fetch', fetcher);
    const controller = new AbortController(); controller.abort();
    await expect(getAudioBlob(url, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' }); expect(fetcher).not.toHaveBeenCalled();
    await expect(getAudioBlob(url)).rejects.toMatchObject({ status: 403 });
    expect(await (await getAudioBlob(url)).text()).toBe('ok'); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('按消费者限制实际流字节；超限者退出，不误伤更大预算的消费者', async () => {
    const { getAudioBlob } = await import('@/lib/audioCache');
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const fetcher = vi.fn().mockResolvedValue(new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } }))); vi.stubGlobal('fetch', fetcher);
    const small = getAudioBlob(url, { maxBytes: 3 }), large = getAudioBlob(url, { maxBytes: 10 });
    const rejection = expect(small).rejects.toThrow('音频不能超过'); await tick(); stream.enqueue(new Uint8Array(4)); await rejection;
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(false); stream.close(); expect((await large).size).toBe(4);
    await expect(getAudioBlob(url, { maxBytes: 3 })).rejects.toThrow('音频不能超过'); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('Content-Length超限立即停止，未知或伪小长度仍受流字节限制', async () => {
    const { getAudioBlob } = await import('@/lib/audioCache'); const cancel = vi.fn();
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { headers: { 'Content-Length': '50' } })).mockResolvedValueOnce(new Response('12345', { headers: { 'Content-Length': '1' } })); vi.stubGlobal('fetch', fetcher);
    await expect(getAudioBlob(url, { maxBytes: 4 })).rejects.toThrow('音频不能超过'); expect(cancel).toHaveBeenCalledOnce();
    await expect(getAudioBlob(url, { maxBytes: 4 })).rejects.toThrow('音频不能超过'); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('账号或权限变化清除普通库缓存与在途结果，不复用旧IndexedDB或浏览器强缓存', async () => {
    const { getAudioBlob } = await import('@/lib/audioCache'); const { resetApiSession } = await import('@/lib/api');
    records.set(url, { blob: new Blob(['old-private']), ts: Date.now() });
    const pending = deferred<Response>(); const fetcher = vi.fn().mockResolvedValueOnce(new Response('owner')).mockReturnValueOnce(pending.promise).mockResolvedValue(new Response('denied', { status: 404 })); vi.stubGlobal('fetch', fetcher);
    expect(await (await getAudioBlob(url)).text()).toBe('owner'); expect(fetcher.mock.calls[0][1].cache).toBe('no-cache');
    const old = getAudioBlob('/community/5/late.wav'), rejection = expect(old).rejects.toMatchObject({ name: 'AbortError' }); await tick();
    resetApiSession(); await rejection; pending.resolve(new Response('old-account')); await tick();
    await expect(getAudioBlob(url)).rejects.toMatchObject({ status: 404 }); expect(records.get(url)?.blob.size).toBe(11);
  });
  it('静态鼓组可跨重载复用持久缓存，普通库只存当前会话', async () => {
    const { getAudioBlob } = await import('@/lib/audioCache');
    const fetcher = vi.fn().mockImplementation(async () => new Response('sample')); vi.stubGlobal('fetch', fetcher);
    await getAudioBlob(staticUrl); await getAudioBlob(url); await tick();
    expect(records.has(staticUrl)).toBe(true); expect(records.has(url)).toBe(false);
    vi.resetModules(); const reloaded = await import('@/lib/audioCache'); await reloaded.getAudioBlob(staticUrl); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('普通库内存最长一小时、静态采样一天；过期重新核对而非无限保留', async () => {
    let now = 1000; vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { getAudioBlob } = await import('@/lib/audioCache');
    const fetcher = vi.fn().mockImplementation(async () => new Response('sample')); vi.stubGlobal('fetch', fetcher);
    await getAudioBlob(url); await getAudioBlob(staticUrl); await tick();
    now += 60 * 60 * 1000; await getAudioBlob(url); await getAudioBlob(staticUrl); expect(fetcher).toHaveBeenCalledTimes(3);
    now += 24 * 60 * 60 * 1000; await getAudioBlob(staticUrl); expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it('内存最多200份原音，淘汰最久未使用项而不随鼓组浏览无限增长', async () => {
    const { getAudioBlob } = await import('@/lib/audioCache');
    const fetcher = vi.fn().mockImplementation(async () => new Response('sample')); vi.stubGlobal('fetch', fetcher);
    for (let i = 0; i < 201; i++) await getAudioBlob(`/community/5/${i}.wav`);
    await getAudioBlob('/community/5/200.wav'); expect(fetcher).toHaveBeenCalledTimes(201);
    await getAudioBlob('/community/5/0.wav'); expect(fetcher).toHaveBeenCalledTimes(202);
  });
  it('IndexedDB不可用时回退下载，仍复用内存而不让静态音频失效', async () => {
    const { openDB } = await import('idb'); vi.mocked(openDB).mockRejectedValueOnce(new Error('blocked'));
    const { getAudioBlob } = await import('@/lib/audioCache');
    const fetcher = vi.fn().mockImplementation(async () => new Response('sample')); vi.stubGlobal('fetch', fetcher);
    await getAudioBlob(staticUrl); await getAudioBlob(staticUrl); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('显式刷新指定库会使其原音失效，不清掉其他库或静态鼓组', async () => {
    const { getAudioBlob } = await import('@/lib/audioCache'); const { useStore } = await import('@/store');
    const fetcher = vi.fn().mockImplementation(async (target: string) => target === '/api/libraries/5' ? Response.json({ files: [] }) : new Response('sample')); vi.stubGlobal('fetch', fetcher);
    await getAudioBlob(url); await getAudioBlob('/community/6/other.wav'); await getAudioBlob(staticUrl);
    await useStore.getState().refreshCommunityFiles(5);
    await getAudioBlob(url); await getAudioBlob('/community/6/other.wav'); await getAudioBlob(staticUrl);
    expect(fetcher.mock.calls.filter(([target]) => target === url)).toHaveLength(2); expect(fetcher).toHaveBeenCalledTimes(5);
  });
  it('工坊试听后载入编辑以及首页交接只读取一份原音，仍校验同源、大小和取消', async () => {
    const { getAudioBlob } = await import('@/lib/audioCache'); const { readWorkshopInput } = await import('@/workshop/sampleImport'); const { fetchSample } = await import('@/workshop/render');
    const fetcher = vi.fn().mockImplementation(async () => new Response('wav')); vi.stubGlobal('fetch', fetcher);
    const context = { decodeAudioData: async () => ({ duration: .1, numberOfChannels: 1 }) } as unknown as BaseAudioContext;
    const input = { kind: 'library' as const, entry: { name: 'clap.wav', path: 'kit/clap.wav', category: 'kit', format: 'wav', size: 3, duration: .1, baseUrl: '/community/5' } };
    await getAudioBlob(url); await readWorkshopInput(context, input, new AbortController().signal); await readWorkshopInput(context, input, new AbortController().signal);
    expect(fetcher).toHaveBeenCalledTimes(1); expect(fetcher.mock.calls[0][1].redirect).toBe('error');
    await expect(fetchSample('https://elsewhere.test/sound.wav', new AbortController().signal)).rejects.toThrow('站内');
  });
  it('同源 blob: URL 保留完整协议直接读取，且不写入持久缓存', async () => {
    const { getAudioBlob } = await import('@/lib/audioCache');
    const blobUrl = 'blob:http://localhost/sample-id';
    const fetcher = vi.fn().mockResolvedValue(new Response('blob-sample'));
    vi.stubGlobal('fetch', fetcher);
    expect(await (await getAudioBlob(blobUrl)).text()).toBe('blob-sample');
    expect(fetcher).toHaveBeenCalledWith(blobUrl, expect.anything());
    expect(records.has(blobUrl)).toBe(false);
  });
});
