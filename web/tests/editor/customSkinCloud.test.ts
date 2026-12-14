import { describe, expect, it, vi } from 'vitest';
import { createSkinCloudApi, skinSha } from '@/editor/skin/skinCloudApi';
import { parseSkinManifest, validateSkinConfig, SKIN_MANIFEST_MAX, type CloudSkinManifest } from '@/editor/skin/skinCloudPolicy';
import { DEFAULT_SKIN_CONFIG, type ImportedSkin } from '@/editor/skin/types';

const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const account = 42;
const bytes = new Blob([new Uint8Array([10, 20, 30, 40])]);
const localSkin = (): ImportedSkin => ({ id: 'local', name: 'Cloud test skin', author: 'test', importedAt: 1,
  config: { ...DEFAULT_SKIN_CONFIG, comboColours: [] }, files: { 'hitcircle.png': bytes, 'hitcircleoverlay.png': bytes }, warnings: [] });
type Call = { url: string; init?: RequestInit };

async function bundle() {
  const sha = await skinSha(bytes);
  const manifest: CloudSkinManifest = { format: 'hitsoundbox-skin', version: 1, name: 'Cloud test skin', author: 'test',
    config: { ...DEFAULT_SKIN_CONFIG, comboColours: [] }, assets: [{ path: 'hitcircle.png', sha256: sha, size: bytes.size }, { path: 'hitcircleoverlay.png', sha256: sha, size: bytes.size }] };
  const manifestBlob = new Blob([JSON.stringify(manifest)]);
  const manifestSha = await skinSha(manifestBlob);
  const detail = { skin: { id: manifestSha, name: manifest.name, author: manifest.author, fileCount: 2, size: bytes.size + manifestBlob.size, createdAt: 1 },
    manifest: manifestSha, blobs: [manifestSha, sha] };
  return { sha, manifest, manifestBlob, manifestSha, detail };
}

describe('自定义皮肤云端不可变快照与客户端身份边界', () => {
  it('optional legacy version validates without rejecting or rewriting old manifests', async () => {
    const { manifest } = await bundle();
    delete manifest.config.legacyVersion;
    const old = JSON.stringify(manifest);
    expect(JSON.stringify(parseSkinManifest(old))).toBe(old);
    for (const version of [0, 1, 1.1, 2.7]) {
      const changed = { ...manifest, config: { ...manifest.config, legacyVersion: version } };
      expect(parseSkinManifest(JSON.stringify(changed)).config.legacyVersion).toBe(version);
    }
    for (const version of [null, '1', -1, NaN, Infinity, true]) {
      expect(() => validateSkinConfig({ ...manifest.config, legacyVersion: version })).toThrow('清单无效');
    }
  });

  it.each([undefined, 1, 2.7])('round-trips immutable skin assets and effective version %s through upload/download', async version => {
    const original = localSkin();
    if (version === undefined) delete original.config.legacyVersion;
    else original.config.legacyVersion = version;
    const blobs = new Map<string, Blob>();
    let saved!: { id: string; manifest: string; blobs: string[] };
    const summary = () => ({ id: saved.id, name: original.name, author: original.author, fileCount: 2, size: 100, createdAt: 1 });
    const api = createSkinCloudApi(account, () => {}, async (url, init) => {
      if (url.endsWith('/blobs/check')) return response({ missing: JSON.parse(init!.body as string).shas });
      if (init?.method === 'PUT') { blobs.set(url.split('/').at(-1)!, init.body as Blob); return response({ ok: true }); }
      if (init?.method === 'POST') { saved = JSON.parse(init.body as string); return response({ skin: summary() }); }
      if (url.includes('/blobs/')) return new Response(blobs.get(url.split('/').at(-1)!));
      return response({ skin: summary(), manifest: saved.manifest, blobs: saved.blobs });
    });
    await api.upload(original);
    const restored = await api.download(saved.id);
    expect(restored.config).toEqual(original.config);
    expect(restored.config.legacyVersion).toBe(version);
    expect(await restored.files['hitcircle.png'].arrayBuffer()).toEqual(await bytes.arrayBuffer());
    expect(restored.files['hitcircle.png']).toBe(restored.files['hitcircleoverlay.png']);
  });

  it('清单允许同SHA复用，拒绝同SHA不同大小、路径重复和不受支持的路径', async () => {
    const { manifest } = await bundle();
    expect(parseSkinManifest(JSON.stringify(manifest)).assets).toHaveLength(2);
    const conflicting = structuredClone(manifest); conflicting.assets[1].size++;
    expect(() => parseSkinManifest(JSON.stringify(conflicting))).toThrow('清单无效');
    const repeated = structuredClone(manifest); repeated.assets[1].path = repeated.assets[0].path;
    expect(() => parseSkinManifest(JSON.stringify(repeated))).toThrow('清单无效');
    for (const path of ['../hitcircle.png', '/hitcircle.png', 'Hitcircle.png', 'evil.svg', 'x\\hitcircle.png']) {
      const changed = structuredClone(manifest); changed.assets[0].path = path;
      expect(() => parseSkinManifest(JSON.stringify(changed))).toThrow('清单无效');
    }
  });

  it('清单大小与未知字段嵌套也受限，不能用未识别内容绕过', async () => {
    const { manifest } = await bundle();
    expect(() => parseSkinManifest(JSON.stringify({ ...manifest, extra: 'x'.repeat(SKIN_MANIFEST_MAX) }))).toThrow('清单无效');
    const nested = JSON.stringify({ ...manifest, extra: Array.from({ length: 13 }).reduce<unknown>(value => [value], 0) });
    expect(() => parseSkinManifest(nested)).toThrow('清单无效');
  });

  it('上传按内容SHA去重，全部素材成功后才创建快照，每次请求固定账号与禁止缓存', async () => {
    const calls: Call[] = [];
    const fetcher = async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/blobs/check')) return response({ missing: JSON.parse(init!.body as string).shas });
      if (init?.method === 'PUT') return response({ ok: true });
      return response({ skin: { id: 'saved' } });
    };
    const result = await createSkinCloudApi(account, () => {}, fetcher).upload(localSkin());
    expect(result.id).toBe('saved');
    expect(calls.map(call => call.init?.method)).toEqual(['POST', 'PUT', 'PUT', 'POST']);
    for (const call of calls) {
      expect(new Headers(call.init?.headers).get('X-Skin-Account')).toBe('42');
      expect(call.init?.cache).toBe('no-store');
    }
    const putBlobs = calls.filter(call => call.init?.method === 'PUT').map(call => call.init!.body as Blob);
    expect(putBlobs).toHaveLength(2);
    const packed = JSON.parse(await putBlobs.find(blob => blob.size > bytes.size)!.text()) as CloudSkinManifest;
    expect(packed.assets).toHaveLength(2);
    expect(packed.assets[0].sha256).toBe(packed.assets[1].sha256);
    const created = JSON.parse(calls.at(-1)!.init!.body as string);
    expect(created.blobs).toHaveLength(2); expect(created.id).toBe(created.manifest);
    expect(created.manifest).toBe(await skinSha(new Blob([JSON.stringify(packed)])));
  });

  it('已有所有blob时直接创建引用；任一上传失败都不创建快照', async () => {
    const okCalls: Call[] = [];
    await createSkinCloudApi(account, () => {}, async (url, init) => {
      okCalls.push({ url, init });
      return response(url.endsWith('/check') ? { missing: [] } : { skin: { id: 'saved' } });
    }).upload(localSkin());
    expect(okCalls.map(call => call.init?.method)).toEqual(['POST', 'POST']);
    const failed: Call[] = [];
    await expect(createSkinCloudApi(account, () => {}, async (url, init) => {
      failed.push({ url, init });
      return url.endsWith('/check') ? response({ missing: JSON.parse(init!.body as string).shas }) : response({ error: 'quota exceeded' }, 413);
    }).upload(localSkin())).rejects.toThrow('quota exceeded');
    expect(failed.map(call => call.init?.method)).toEqual(['POST', 'PUT']);
    expect(failed.some(call => call.url === '/api/editor/skins')).toBe(false);
  });

  it('服务器返回未知missing SHA时不发送任何素材或创建请求', async () => {
    const fetcher = vi.fn(async () => response({ missing: ['a'.repeat(64)] }));
    await expect(createSkinCloudApi(account, () => {}, fetcher).upload(localSkin())).rejects.toThrow('上传响应无效');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('读取JSON正文期间账号变化也拒绝返回，旧响应不能触发后续写入', async () => {
    let current = true;
    let finish!: () => void, started!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const reading = new Promise<void>(resolve => { started = resolve; });
    const fetcher = vi.fn(async () => {
      const res = response(null);
      res.json = async () => { started(); await pending; return { skins: [] }; };
      return res;
    });
    const api = createSkinCloudApi(account, () => { if (!current) throw new Error('identity changed'); }, fetcher);
    const result = api.list();
    const rejected = expect(result).rejects.toThrow('identity changed');
    await reading; current = false; finish(); await rejected;
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('上传检查之后身份变化立即中止，不发送PUT或创建快照', async () => {
    let current = true;
    const calls: Call[] = [];
    const fetcher = async (url: string, init?: RequestInit) => {
      calls.push({ url, init }); current = false;
      return response({ missing: JSON.parse(init!.body as string).shas });
    };
    await expect(createSkinCloudApi(account, () => { if (!current) throw new Error('identity changed'); }, fetcher).upload(localSkin())).rejects.toThrow('identity changed');
    expect(calls).toHaveLength(1);
  });

  it('下载校验清单SHA、引用集合、每项大小和SHA，重复引用只下载一次', async () => {
    const b = await bundle(), calls: string[] = [];
    const skin = await createSkinCloudApi(account, () => {}, async url => {
      calls.push(url);
      return url.endsWith('/' + b.manifestSha) && !url.includes('/blobs/') ? response(b.detail)
        : url.endsWith('/blobs/' + b.manifestSha) ? new Response(b.manifestBlob) : new Response(bytes);
    }).download(b.manifestSha);
    expect(Object.keys(skin.files)).toEqual(['hitcircle.png', 'hitcircleoverlay.png']);
    expect(await skin.files['hitcircle.png'].arrayBuffer()).toEqual(await bytes.arrayBuffer());
    expect(skin.files['hitcircle.png']).toBe(skin.files['hitcircleoverlay.png']);
    expect(calls.filter(url => url.endsWith('/blobs/' + b.sha))).toHaveLength(1);
    expect(skin.id).toBe('cloud-' + b.manifestSha);
  });

  it('清单篡改或重复/额外/缺失blob引用均拒绝，未请求素材', async () => {
    const b = await bundle();
    for (const references of [[b.manifestSha, b.manifestSha], [b.manifestSha], [b.manifestSha, b.sha, 'a'.repeat(64)]]) {
      const calls: string[] = [];
      await expect(createSkinCloudApi(account, () => {}, async url => {
        calls.push(url); return url.includes('/blobs/') ? new Response(b.manifestBlob) : response({ ...b.detail, blobs: references });
      }).download(b.manifestSha)).rejects.toThrow('引用不完整');
      expect(calls).toHaveLength(2);
    }
    await expect(createSkinCloudApi(account, () => {}, async url => url.includes('/blobs/') ? new Response('{}') : response(b.detail)).download(b.manifestSha)).rejects.toThrow('清单校验失败');
  });

  it('相同大小的损坏素材与短响应都拒绝返回皮肤', async () => {
    const b = await bundle();
    for (const damaged of [new Blob([new Uint8Array([11, 20, 30, 40])]), new Blob([new Uint8Array([10])])]) {
      await expect(createSkinCloudApi(account, () => {}, async url => !url.includes('/blobs/') ? response(b.detail)
        : url.endsWith(b.manifestSha) ? new Response(b.manifestBlob) : new Response(damaged)).download(b.manifestSha)).rejects.toThrow('文件校验失败');
    }
  });

  it('大于登记大小的流在分块读取时被取消，不信任Content-Length', async () => {
    const b = await bundle(); let cancelled = 0;
    const stream = new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(bytes.size + 1)); }, cancel() { cancelled++; } }, { highWaterMark: 0 });
    await expect(createSkinCloudApi(account, () => {}, async url => !url.includes('/blobs/') ? response(b.detail)
      : url.endsWith(b.manifestSha) ? new Response(b.manifestBlob) : new Response(stream, { headers: { 'Content-Length': '1' } })).download(b.manifestSha)).rejects.toThrow('超过登记大小');
    expect(cancelled).toBe(1);
  });

  it('流读取期间账号变化取消流，禁止继续下载后续素材', async () => {
    const b = await bundle(); let current = true, cancelled = 0;
    const calls: string[] = [];
    const stream = new ReadableStream<Uint8Array>({ pull(controller) { current = false; controller.enqueue(new Uint8Array([10])); }, cancel() { cancelled++; } }, { highWaterMark: 0 });
    await expect(createSkinCloudApi(account, () => { if (!current) throw new Error('identity changed'); }, async url => {
      calls.push(url); return !url.includes('/blobs/') ? response(b.detail) : url.endsWith(b.manifestSha) ? new Response(b.manifestBlob) : new Response(stream);
    }).download(b.manifestSha)).rejects.toThrow('identity changed');
    expect(cancelled).toBe(1); expect(calls).toHaveLength(3);
  });

  it('超大清单流提前取消，不先组装整份JSON', async () => {
    const b = await bundle(); let cancelled = 0;
    const stream = new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(SKIN_MANIFEST_MAX + 1)); }, cancel() { cancelled++; } }, { highWaterMark: 0 });
    await expect(createSkinCloudApi(account, () => {}, async url => url.includes('/blobs/') ? new Response(stream) : response(b.detail)).download(b.manifestSha)).rejects.toThrow('清单过大');
    expect(cancelled).toBe(1);
  });
});
