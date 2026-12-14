import { describe, expect, it, vi } from 'vitest';
import { zipSync, unzipSync } from 'fflate';
import { DEFAULT_PATCH } from '@/workshop/model';
import { buildWorkshopProjectFile, prepareWorkshopProject, readWorkshopProjectFile, saveWorkshopProject, openWorkshopProject, type ProjectTask } from '@/workshop/projects';
import { parseProjectManifest } from '@/workshop/projectPolicy';
import type { WorkspaceDraft } from '@/workshop/storage';
const source = new Blob(['original raw source']);
const draft = (): WorkspaceDraft => ({ version: 2, name: '完整工程', activeId: 'b', tracks: [
  { id: 'a', note: 72, included: false, patch: { ...DEFAULT_PATCH, name: '第一个', gain: .35, offset: .125, pan: -.6 }, sample: { name: 'original.wav', blob: source, origin: { kind: 'drum', packId: 'black-pearl', file: 'snare.wav' } } },
  { id: 'b', note: 53, included: true, patch: { ...DEFAULT_PATCH, name: '复制', gain: 1.3, offset: .9, pan: .4 }, sample: { name: 'same-source.wav', blob: source, origin: { kind: 'library', name: 'same-source.wav', key: '/community/1|same-source.wav' } } },
] });
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const options = (fetcher?: typeof fetch): ProjectTask => ({ signal: new AbortController().signal, assertCurrent() {}, fetcher });
describe('完整工坊工程文件', () => {
  it('完整往返两组参数、时间偏移、声像、选中组、参与状态、来源和原始字节；相同素材只存一份', async () => {
    const original = draft(), prepared = await prepareWorkshopProject(original), file = await buildWorkshopProjectFile(original);
    expect(prepared.manifest.assets).toHaveLength(1); expect(prepared.blobs.size).toBe(2);
    const files = unzipSync(new Uint8Array(await file.blob.arrayBuffer())); expect(Object.keys(files)).toHaveLength(2);
    const restored = await readWorkshopProjectFile(file.blob);
    expect({ ...restored, tracks: restored.tracks.map(t => ({ ...t, sample: { ...t.sample, blob: null } })) }).toEqual({ ...original, tracks: original.tracks.map(t => ({ ...t, sample: { ...t.sample, blob: null } })) });
    expect(new Uint8Array(await restored.tracks[0].sample!.blob.arrayBuffer())).toEqual(new Uint8Array(await source.arrayBuffer()));
    expect(restored.tracks[0].sample!.blob).toBe(restored.tracks[1].sample!.blob);
  });
  it('取消信号阻止工程导出与本地读取继续执行', async () => {
    const controller = new AbortController(); controller.abort();
    await expect(buildWorkshopProjectFile(draft(), { signal: controller.signal })).rejects.toThrow();
    const valid = await buildWorkshopProjectFile(draft());
    await expect(readWorkshopProjectFile(valid.blob, { signal: controller.signal })).rejects.toThrow();
  });
  it('保存固定快照不会跟随之后的对象修改改变配方', async () => {
    const original = draft(), prepared = await prepareWorkshopProject(original);
    original.tracks[0].patch.gain = 2; original.name = 'later';
    expect(prepared.manifest.tracks[0].patch.gain).toBe(.35); expect(prepared.manifest.name).toBe('完整工程');
  });
  it('拒绝压缩炸弹入口、任意路径、额外文件、损坏音频哈希和不完整ZIP', async () => {
    const valid = await buildWorkshopProjectFile(draft()), files = unzipSync(new Uint8Array(await valid.blob.arrayBuffer()));
    await expect(readWorkshopProjectFile(new Blob([new Uint8Array(zipSync(files, { level: 6 }))]))).rejects.toThrow('未压缩');
    for (const name of ['../escape', 'evil.js']) await expect(readWorkshopProjectFile(new Blob([new Uint8Array(zipSync({ ...files, [name]: new Uint8Array([1]) }, { level: 0 }))]))).rejects.toThrow();
    const key = Object.keys(files).find(k => k.startsWith('audio/'))!; files[key] = new Uint8Array(files[key]); files[key][0] ^= 1;
    await expect(readWorkshopProjectFile(new Blob([new Uint8Array(zipSync(files, { level: 0 }))]))).rejects.toThrow();
    await expect(readWorkshopProjectFile(new Blob(['PK']))).rejects.toThrow();
  });
  it('清单拒绝17轨、素材尺寸越界、控制字符、不合法来源和未引用素材', async () => {
    const manifest = (await prepareWorkshopProject(draft())).manifest;
    for (const invalid of [
      { ...manifest, tracks: Array.from({ length: 17 }, (_, i) => ({ ...manifest.tracks[0], id: String(i) })) },
      { ...manifest, assets: manifest.assets.map(a => ({ ...a, size: 20 * 1024 * 1024 + 1 })) },
      { ...manifest, tracks: [{ ...manifest.tracks[0], sample: { ...manifest.tracks[0].sample, name: 'bad\u0000.wav' } }] },
      { ...manifest, tracks: [{ ...manifest.tracks[0], sample: { ...manifest.tracks[0].sample, origin: { kind: 'drum', packId: 'evil', file: '../escape.wav' } } }] },
      { ...manifest, activeId: 'none' },
    ]) expect(() => parseProjectManifest(invalid)).toThrow();
  });
  it('原素材名称仅为显示元数据，保留无扩展名、m4a及音效库路径标签，实际工程路径始终用SHA', async () => {
    for (const name of ['recording', 'voice.m4a', 'pack/folder/drum.wav']) {
      const snapshot = draft(); snapshot.tracks[0].sample!.name = name;
      const file = await buildWorkshopProjectFile(snapshot), restored = await readWorkshopProjectFile(file.blob);
      expect(restored.tracks[0].sample!.name).toBe(name);
      expect(Object.keys(unzipSync(new Uint8Array(await file.blob.arrayBuffer()))).every(key => key === 'project.json' || /^audio\/[0-9a-f]{64}$/.test(key))).toBe(true);
    }
  });
});
describe('私人云工程传输', () => {
  it('上传分散素材后提交专用工程；同次不确定保存重试使用同一ID和SHA，不覆盖旧工程', async () => {
    const project = await prepareWorkshopProject(draft()), bodies: unknown[] = [], fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      if (String(url).endsWith('/check')) return response({ missing: [...project.blobs.keys()] });
      if (init?.method === 'PUT') return response({ ok: true });
      bodies.push(JSON.parse(String(init?.body)));
      if (bodies.length === 1) throw new Error('network uncertain');
      return response({ project: { id: project.id, name: project.manifest.name, manifest: project.manifestSha, size: 3000, createdAt: 1 } });
    });
    await expect(saveWorkshopProject(project, options(fetcher))).rejects.toThrow('uncertain');
    await saveWorkshopProject(project, options(fetcher)); expect(bodies[0]).toEqual(bodies[1]);
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('/api/editor/saves'))).toBe(false);
  });
  it('素材读回验证完整工程后才返回，原始Blob和所有独立参数恢复', async () => {
    const project = await prepareWorkshopProject(draft()), record = { id: project.id, name: project.manifest.name, manifest: project.manifestSha, size: 3000, createdAt: 1 };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => String(url).includes('/projects/') ? response({ project: record, blobs: [...project.blobs.keys()] }) : new Response(project.blobs.get(String(url).split('/').at(-1)!)!));
    const restored = await openWorkshopProject(project.id, options(fetcher)); expect(restored.activeId).toBe('b'); expect(restored.tracks[0].patch.offset).toBe(.125); expect(restored.tracks[1].patch.pan).toBe(.4);
    expect(restored.tracks[0].sample!.blob).toBe(restored.tracks[1].sample!.blob);
  });
  it('账号切换或取消在核对后阻止任何PUT和提交，坏响应也不能伪称成功', async () => {
    const project = await prepareWorkshopProject(draft()); let live = true;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => { live = false; return response({ missing: [] }); });
    await expect(saveWorkshopProject(project, { ...options(fetcher), assertCurrent() { if (!live) throw new Error('account changed'); } })).rejects.toThrow('account'); expect(fetcher).toHaveBeenCalledOnce();
    const bad = vi.fn<typeof fetch>().mockResolvedValueOnce(response({ missing: [] })).mockResolvedValueOnce(response({ ok: true }));
    await expect(saveWorkshopProject(project, options(bad))).rejects.toThrow('响应不完整');
  });
  it('清单或素材字节不匹配时拒绝打开，不返回可替换当前工作的半份工程', async () => {
    const project = await prepareWorkshopProject(draft()), record = { id: project.id, name: project.manifest.name, manifest: project.manifestSha, size: 3000, createdAt: 1 };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response({ project: record, blobs: [...project.blobs.keys()] })).mockResolvedValueOnce(new Response('corrupted'));
    await expect(openWorkshopProject(project.id, options(fetcher))).rejects.toThrow('清单校验');
  });
});
