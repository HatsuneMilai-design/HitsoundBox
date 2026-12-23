// 编辑器云端保存的打包 / 上传 / 读回（2026-10-08）：从本机缓存取当前文件的全部内容（谱面 + 音频 + 背景 +
// 内嵌音效 + 谱面集其余难度），按内容哈希上传缺的文件，再建版本；读回时写进本机缓存并标记为已同步。

import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLOUD_MAX_BLOB_BYTES, validateCloudBudget, validateCloudManifest } from '@/editor/cloud/cloudManifestPolicy';
import { addCustomSynthChannel, addNote, collectReferencedCustomSampleIds, DEFAULT_MIDI_TRACK } from '@/editor/midi/midiTrack';
import { clearMidiMemoryStore, loadCustomMidiSample, loadMidiTrack, saveCustomMidiSample, saveMidiTrack } from '@/editor/midi/midiStore';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import type { CloudApi, CloudSaveDetail, CloudSaveSummary } from '@/editor/cloud/cloudApi';
import { buildCloudBundle, downloadCloudSave, sha256Hex, uploadCloudBundle, writeRestoredFile } from '@/editor/cloud/cloudBundle';
import { createMemoryBackend, EditorProjectStore, ProjectAssetStore, type StoredProject } from '@/editor/persistence/localStore';

/** 模拟后端：按哈希存文件；同 fileKey 清单相同 → unchanged。 */
function fakeServer() {
  const blobs = new Map<string, Blob>();
  const saves: CloudSaveDetail[] = [];
  const puts: string[] = [];
  const api: CloudApi = {
    async listSaves() {
      const summary = (s: CloudSaveDetail): CloudSaveSummary => ({ id: s.id, fileKey: s.fileKey, name: s.name, size: s.size, createdAt: s.createdAt });
      return { saves: saves.map(summary), usedBytes: 0, capBytes: 1 };
    },
    async getSave(id) {
      const s = saves.find((x) => x.id === id);
      if (!s) throw new Error('404');
      return s;
    },
    async getSaveMeta() { return null; },
    async deleteSave() { return { deletedLastVersion: true }; },
    async deleteFile() { return { deletedCount: 0 }; },
    async missingBlobs(shas) {
      return shas.filter((s) => !blobs.has(s));
    },
    async putBlob(sha, blob) {
      if ((await sha256Hex(blob)) !== sha) throw new Error('hash mismatch');
      puts.push(sha);
      blobs.set(sha, blob);
    },
    async createSave(body) {
      const last = [...saves].reverse().find((s) => s.fileKey === body.fileKey);
      if (last && last.manifest === body.manifest) return { save: last, unchanged: true };
      const save: CloudSaveDetail = { id: `s${saves.length + 1}`, fileKey: body.fileKey, name: body.name, size: 0, createdAt: 1, manifest: body.manifest, blobs: body.blobs };
      saves.push(save);
      return { save, unchanged: false };
    },
    async getBlob(sha) {
      const b = blobs.get(sha);
      if (!b) throw new Error('404');
      return b;
    },
  };
  return { api, blobs, saves, puts };
}

function record(updatedAt = 100): StoredProject {
  const beatmap = createEmptyBeatmapData();
  beatmap.metadata.title = 'Song';
  return {
    id: 'p_abc',
    version: 1,
    name: 'Artist - Song [Hard]',
    beatmap,
    formatVersion: 14,
    sampleMap: {},
    audioRef: { filename: 'audio.mp3' },
    embeddedSamples: ['soft-hitclap2.wav', 'drum-hitnormal.wav'],
    difficultySet: {
      currentId: 'd1',
      entries: [
        { id: 'd1', version: 'Hard', mode: 0, objectCount: 10, filename: 'hard.osu' },
        { id: 'd2', version: 'Easy', mode: 0, objectCount: 3, filename: 'easy.osu' },
      ],
    },
    createdAt: 50,
    updatedAt,
  };
}

async function seeded(r: StoredProject = record()) {
  const backend = createMemoryBackend();
  const store = new EditorProjectStore(backend);
  const assets = new ProjectAssetStore(backend);
  await store.save(r);
  await assets.saveAudio(r.id, 'audio.mp3', new Blob(['AUDIO']));
  await assets.saveBackground(r.id, 'bg.jpg', new Blob(['BG']));
  await assets.saveBackgroundFile(r.id, 'easy-bg.jpg', new Blob(['BG2']));
  await assets.saveEmbeddedSample(r.id, 'soft-hitclap2.wav', new Blob(['CLAP']));
  await assets.saveEmbeddedSample(r.id, 'drum-hitnormal.wav', new Blob(['NORMAL']));
  await assets.saveDifficulty(r.id, 'd2', { kind: 'raw', text: 'osu file format v14\n[Metadata]\nVersion:Easy' });
  return { store, assets };
}

describe('sha256Hex', () => {
  it('标准向量', async () => {
    expect(await sha256Hex(new Blob(['abc']))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('buildCloudBundle', () => {
  it.each(['loadAudio', 'loadBackground', 'listBackgroundFiles', 'loadEmbeddedSample', 'loadDifficulty', 'loadExtraFile'] as const)('资产读取%s拒绝时终止打包，不把读取异常当缺失', async method => {
    const r = { ...record(), extraFiles: ['skin.png'] }; const { assets } = await seeded(r);
    vi.spyOn(assets, method).mockRejectedValue(new Error('IndexedDB read failed'));
    await expect(buildCloudBundle(r, assets)).rejects.toThrow('IndexedDB read failed');
  });
  it.each(['loadAudio', 'loadEmbeddedSample', 'loadDifficulty', 'loadExtraFile'] as const)('必需资产 %s 丢失时拒绝生成云存档', async method => {
    const r = { ...record(), extraFiles: ['story.osb', 'preview.mp4'] };
    const { assets } = await seeded(r);
    vi.spyOn(assets, method).mockResolvedValue(null);
    await expect(buildCloudBundle(r, assets)).rejects.toThrow('缺少');
  });
  it('收齐音频 / 主背景 / 其余难度背景 / 内嵌音效 / 其余难度；清单不含 updatedAt 与同步标记', async () => {
    const { assets } = await seeded();
    const b = await buildCloudBundle({ ...record(), cloudSyncedAt: 100 }, assets);
    expect(b.manifest.audio?.filename).toBe('audio.mp3');
    expect(b.manifest.background?.filename).toBe('bg.jpg');
    expect(b.manifest.backgroundFiles.map((f) => f.filename)).toEqual(['easy-bg.jpg']);
    expect(b.manifest.embeddedSamples.map((f) => f.filename).sort()).toEqual(['drum-hitnormal.wav', 'soft-hitclap2.wav']);
    expect(b.manifest.difficulties.map((d) => d.id)).toEqual(['d2']);
    expect('updatedAt' in b.manifest.project).toBe(false);
    expect('cloudSyncedAt' in b.manifest.project).toBe(false);
    expect(b.blobs.size).toBe(7); // 音频 + 主背景 + 其余难度背景 + 2 个内嵌音效 + 其余难度 d2 + 清单
    expect(b.blobs.get(b.manifestSha)).toBe(b.manifestBlob);
    expect(b.manifest.audio?.sha).toBe(await sha256Hex(new Blob(['AUDIO'])));
  });

  it('云清单不携带本地文件夹，历史清单中的目录也不会附加到恢复工程', async () => {
    const privateFields = { localFolderPath: 'C:/private/song', localSourceFolder: 'source', localFolderName: 'local', sourceGeneration: 5 };
    const project = { ...record(), ...privateFields, isLiveCopy: true };
    const {assets} = await seeded(project), srv = fakeServer();
    const bundle = await buildCloudBundle(project, assets);
    expect(bundle.manifest.project).toHaveProperty('isLiveCopy', true);
    for (const key of Object.keys(privateFields)) expect(bundle.manifest.project).not.toHaveProperty(key);
    const {save} = await uploadCloudBundle(srv.api, bundle, {fileKey:project.id, name:project.name});
    const legacy = new Blob([JSON.stringify({...bundle.manifest, project:{...bundle.manifest.project, ...privateFields}})]);
    const digest = await sha256Hex(legacy);
    srv.blobs.set(digest, legacy);
    srv.saves[0].manifest = digest;
    srv.saves[0].blobs = [...bundle.blobs.keys()].map(s => s === bundle.manifestSha ? digest : s);
    const restored = await downloadCloudSave(srv.api, save.id);
    expect(restored.record).toHaveProperty('isLiveCopy', true);
    const backend = createMemoryBackend();
    await writeRestoredFile(new EditorProjectStore(backend), new ProjectAssetStore(backend), restored, null, { forceCopy: true });
    expect(restored.record.id).not.toBe(project.id);
    expect(restored.record).toHaveProperty('isLiveCopy', true);
    for (const key of Object.keys(privateFields)) expect(restored.record).not.toHaveProperty(key);
  });

  it('内容没变、只是 updatedAt 不同 → 清单哈希相同（服务端据此判定「已是最新」）', async () => {
    const { assets } = await seeded();
    const a = await buildCloudBundle(record(100), assets);
    const b = await buildCloudBundle(record(999), assets);
    expect(a.manifestSha).toBe(b.manifestSha);
  });

  it('没有资产的文件（裸 .osu）也能打包', async () => {
    const backend = createMemoryBackend();
    const r = { ...record(), audioRef: null, embeddedSamples: [], difficultySet: null };
    const b = await buildCloudBundle(r, new ProjectAssetStore(backend));
    expect(b.manifest.audio).toBeNull();
    expect(b.blobs.size).toBe(1);
    expect(await b.manifestBlob.text()).not.toContain('"thumbnail"');
    const { id, version, name, beatmap, formatVersion, sampleMap, audioRef, embeddedSamples, difficultySet, createdAt } = r;
    const legacy = new Blob([JSON.stringify({
      v: 1, project: { id, version, name, beatmap, formatVersion, sampleMap, audioRef, embeddedSamples, difficultySet, createdAt },
      audio: null, background: null, backgroundFiles: [], embeddedSamples: [], difficulties: [],
    })]);
    expect(b.manifestSha).toBe(await sha256Hex(legacy));
  });

  it.each([true, false])('生成缩略图并还原包括 storyboard 在内的工程资产（主背景 %s）', async (mainBackground) => {
    const r = { ...record(), extraFiles: ['map.osb', 'Storyboard/frame.png', 'preview.MP4'] };
    const { assets } = await seeded(r);
    if (!mainBackground) vi.spyOn(assets, 'loadBackground').mockResolvedValue(null);
    const extra = new Map([['map.osb', 'STORY'], ['Storyboard/frame.png', 'FRAME'], ['preview.MP4', 'VIDEO']]);
    for (const [name, contents] of extra) await assets.saveExtraFile(r.id, name, new Blob([contents]));
    const decode = vi.fn().mockResolvedValue({ width: 400, height: 400, close: vi.fn() });
    const thumb = new Blob(['THUMB'], { type: 'image/webp' });
    vi.stubGlobal('createImageBitmap', decode);
    vi.stubGlobal('OffscreenCanvas', class {
      getContext() { return { drawImage() {} }; }
      async convertToBlob() { return thumb; }
    });
    let b;
    try { b = await buildCloudBundle(r, assets); }
    finally { vi.unstubAllGlobals(); }
    const input = decode.mock.calls[0]?.[0] as Blob | undefined;
    expect(await input?.text()).toBe(mainBackground ? 'BG' : 'BG2');
    const thumbSha = await sha256Hex(thumb);
    expect(b.manifest.thumbnail).toEqual({ filename: '.hsb-thumb.webp', sha: thumbSha });
    expect(b.blobs.get(thumbSha)).toBe(thumb);
    expect(b.manifest.extraFiles?.map((f) => f.filename)).toEqual(['map.osb', 'Storyboard/frame.png']);
    expect(b.manifest.project.extraFiles).toEqual(['map.osb', 'Storyboard/frame.png']);

    const srv = fakeServer();
    const { save } = await uploadCloudBundle(srv.api, b, { fileKey: r.id, name: r.name });
    srv.blobs.delete(thumbSha);
    const fetchBlob = vi.spyOn(srv.api, 'getBlob');
    const restored = await downloadCloudSave(srv.api, save.id);
    expect(fetchBlob).not.toHaveBeenCalledWith(thumbSha);
    const backend = createMemoryBackend();
    const local = new ProjectAssetStore(backend);
    await writeRestoredFile(new EditorProjectStore(backend), local, restored);
    expect(await local.listExtraFiles(r.id)).toEqual(['Storyboard/frame.png', 'map.osb']);
    expect(await (await local.loadExtraFile(r.id, 'map.osb'))?.text()).toBe('STORY');
    expect(await (await local.loadExtraFile(r.id, 'Storyboard/frame.png'))?.text()).toBe('FRAME');
    expect(await local.loadExtraFile(r.id, '.hsb-thumb.webp')).toBeNull();
    expect(await local.loadDifficulty(r.id, 'd2')).toEqual({ kind: 'raw', text: 'osu file format v14\n[Metadata]\nVersion:Easy' });
  });

  it('打包与恢复共用累计JSON节点预算，超限不能先保存成功再变成不可恢复', async () => {
    const r = { ...record(), audioRef: null, embeddedSamples: [] };
    r.difficultySet = { currentId: 'd0', entries: Array.from({ length: 111 }, (_, i) => ({ id: `d${i}`, filename: `${i}.osu`, version: `${i}`, mode: 0, objectCount: 0 })) };
    const assets = new ProjectAssetStore(createMemoryBackend());
    const data = createEmptyBeatmapData();
    data.editor.bookmarks = Array.from({ length: 20_000 }, (_, i) => i);
    // 仅复用一个小难度对象；不会在测试中展开整包或写入巨量资产。
    vi.spyOn(assets, 'loadDifficulty').mockResolvedValue({ kind: 'beatmap', beatmap: data, formatVersion: 14, sampleMap: {} });
    await expect(buildCloudBundle(r, assets)).rejects.toThrow('安全加载限制');
    r.difficultySet.entries = r.difficultySet.entries.slice(0, 3);
    const bundle = await buildCloudBundle(r, assets);
    const srv = fakeServer();
    const { save } = await uploadCloudBundle(srv.api, bundle, { fileKey: r.id, name: r.name });
    expect((await downloadCloudSave(srv.api, save.id)).difficulties).toHaveLength(2);
  });

  it('难度JSON解析前的结构深度限制也在打包时执行', async () => {
    const r = record();
    const { assets } = await seeded(r);
    let nested: unknown = null;
    for (let i = 0; i < 64; i++) nested = [nested];
    // 节点遍历以根深度0计，文本以根括号1计；两项规则均须在上传前通过。
    vi.spyOn(assets, 'loadDifficulty').mockResolvedValue({ kind: 'raw', text: 'osu file format v14', nested } as { kind: 'raw'; text: string });
    await expect(buildCloudBundle(r, assets)).rejects.toThrow('安全加载限制');
  });
});

describe('云端 MIDI', () => {
  afterEach(clearMidiMemoryStore);
  const sample = { id: 'sample1', name: 'Bell', bytes: Uint8Array.of(10, 20), mime: 'audio/wav' };
  const note = addNote(DEFAULT_MIDI_TRACK, { time: 100, pitch: 61, length: 200, velocity: 0.7 });
  const custom = addCustomSynthChannel(note, { id: sample.id, name: sample.name, source: 'local', rootNote: 60 });
  const meta = { fileKey: 'p_abc', name: 'song' };

  it('仅编辑 MIDI 也新建云端版本，保留多难度和同名不同内容的本机音色', async () => {
    const { store, assets } = await seeded();
    const srv = fakeServer();
    const old = await buildCloudBundle(record(), assets);
    expect(old.manifest.midi).toBeUndefined();
    await uploadCloudBundle(srv.api, old, meta);
    await saveMidiTrack('p_abc:d1', note);
    const edited = await buildCloudBundle(record(), assets);
    expect((await uploadCloudBundle(srv.api, edited, meta)).unchanged).toBe(false);
    await saveMidiTrack('p_abc:d2', custom);
    await expect(buildCloudBundle(record(), assets)).rejects.toThrow('缺少 MIDI');
    await saveCustomMidiSample(sample);
    const bundle = await buildCloudBundle(record(), assets);
    expect(bundle.manifest.midi?.tracks.map(t => t.id)).toEqual(['d1', 'd2']);
    expect(bundle.manifest.midi?.samples).toHaveLength(1);
    const { save } = await uploadCloudBundle(srv.api, bundle, meta);
    clearMidiMemoryStore();
    await saveCustomMidiSample({ ...sample, bytes: Uint8Array.of(77) });
    const file = await downloadCloudSave(srv.api, save.id);
    await store.markCloudSynced('p_abc', record().updatedAt);
    await writeRestoredFile(store, assets, file);
    expect(await loadMidiTrack('p_abc:d1')).toEqual(note);
    const restored = await loadMidiTrack('p_abc:d2');
    const [newId] = collectReferencedCustomSampleIds(restored!);
    expect(newId).not.toBe(sample.id);
    expect((await loadCustomMidiSample(newId))?.bytes).toEqual(sample.bytes);
    expect((await loadCustomMidiSample(sample.id))?.bytes).toEqual(Uint8Array.of(77));
    const legacy = await downloadCloudSave(srv.api, srv.saves[0].id);
    await writeRestoredFile(store, assets, legacy);
    expect(legacy.record.id).not.toBe('p_abc');
    expect(await loadMidiTrack('p_abc:d1')).toEqual(note);
  });

  it('清单拒绝错配和重复难度、超限音色，恢复拒绝缺少的音色引用', async () => {
    const { assets } = await seeded();
    await saveCustomMidiSample(sample);
    await saveMidiTrack('p_abc:d1', custom);
    const bundle = await buildCloudBundle(record(), assets);
    const midi = bundle.manifest.midi!;
    const [track] = midi.tracks;
    for (const tracks of [[track, track], [{ ...track, id: 'unknown' }]]) {
      expect(() => validateCloudManifest({ ...bundle.manifest, midi: { ...midi, tracks } })).toThrow();
    }
    const sizes = new Map([...bundle.blobs].map(([sha, blob]) => [sha, blob.size]));
    sizes.set(midi.samples[0].sha, 20 * 1024 * 1024 + 1);
    expect(() => validateCloudBudget(bundle.manifest, bundle.manifestSha, sizes)).toThrow('安全加载限制');
    midi.samples = [];
    const blob = new Blob([JSON.stringify(bundle.manifest)]);
    const manifest = await sha256Hex(blob);
    const srv = fakeServer();
    srv.blobs.set(manifest, blob);
    for (const [sha, source] of bundle.blobs) srv.blobs.set(sha, source);
    const { save } = await srv.api.createSave({ ...meta, manifest, blobs: [...srv.blobs.keys()] });
    await expect(downloadCloudSave(srv.api, save.id)).rejects.toThrow('音色清单');
  });

  it('publishes MIDI only under the copy ID after a concurrent edit aborts the original transaction', async () => {
    const { store, assets } = await seeded();
    await store.markCloudSynced('p_abc', record().updatedAt);
    const srv = fakeServer();
    await saveMidiTrack('p_abc:d1', note);
    const { save } = await uploadCloudBundle(srv.api, await buildCloudBundle(record(), assets), meta);
    clearMidiMemoryStore();
    const file = await downloadCloudSave(srv.api, save.id);
    const replace = store.replaceWithAssets.bind(store);
    vi.spyOn(store, 'replaceWithAssets').mockImplementationOnce(async (...args) => {
      await store.save({ ...record(101), unsavedChanges: true });
      return replace(...args);
    });
    await writeRestoredFile(store, assets, file);
    expect(file.record.id).not.toBe('p_abc');
    expect(await loadMidiTrack('p_abc:d1')).toBeNull();
    expect(await loadMidiTrack(file.record.id + ':d1')).toEqual(note);
  });

  it('主工程落盘失败时回滚新音轨和音色', async () => {
    const { store, assets } = await seeded();
    const srv = fakeServer();
    await saveCustomMidiSample(sample);
    await saveMidiTrack('p_abc:d2', custom);
    const { save } = await uploadCloudBundle(srv.api, await buildCloudBundle(record(), assets), meta);
    clearMidiMemoryStore();
    const restored = await downloadCloudSave(srv.api, save.id);
    vi.spyOn(store, 'replaceWithAssets').mockRejectedValueOnce(new Error('quota'));
    await expect(writeRestoredFile(store, assets, restored)).rejects.toThrow('quota');
    expect(await loadMidiTrack('p_abc:d2')).toBeNull();
    expect(await loadCustomMidiSample(sample.id)).toBeNull();
  });
});

describe('uploadCloudBundle', () => {
  describe('上传冲突', () => {
    afterEach(() => { vi.useRealTimers(); });

    async function setup() {
      const project = { ...record(), audioRef: null, embeddedSamples: [], difficultySet: null };
      const bundle = await buildCloudBundle(project, new ProjectAssetStore(createMemoryBackend()));
      const { api } = fakeServer();
      const putBlob = vi.spyOn(api, 'putBlob').mockResolvedValue(undefined);
      const createSave = vi.spyOn(api, 'createSave');
      const progress = vi.fn();
      vi.useFakeTimers({ now: 0 });
      const upload = () => uploadCloudBundle(api, bundle, { fileKey: project.id, name: project.name }, progress);
      return { putBlob, createSave, progress, upload };
    }

    it('文件和版本各遇到一次 409 时独立重试，文件成功后才累计一次进度', async () => {
      const { putBlob, createSave, progress, upload } = await setup();
      putBlob.mockRejectedValueOnce({ status: 409 });
      createSave.mockRejectedValueOnce({ status: 409 });
      const pending = upload().catch(error => error);
      await vi.advanceTimersByTimeAsync(249);
      expect(progress.mock.calls).toEqual([[0, 1]]);
      expect(createSave).not.toHaveBeenCalled();
      await vi.runAllTimersAsync();
      expect(await pending).toMatchObject({ unchanged: false });
      expect(putBlob).toHaveBeenCalledTimes(2);
      expect(putBlob.mock.calls[1]).toEqual(putBlob.mock.calls[0]);
      expect(createSave).toHaveBeenCalledTimes(2);
      expect(createSave.mock.calls[1]).toEqual(createSave.mock.calls[0]);
      expect(progress.mock.calls).toEqual([[0, 1], [1, 1]]);
    });

    describe.each(['putBlob', 'createSave'] as const)('%s', method => {
      it.each([400, 401, 403, 413, 500, 'network'])('遇到 %s 立即抛出原错误', async status => {
        const test = await setup();
        const error = status === 'network' ? new TypeError('offline') : { status };
        test[method].mockRejectedValue(error);
        const pending = test.upload().catch(err => err);
        await vi.runAllTimersAsync();
        expect(await pending).toBe(error);
        expect(test[method]).toHaveBeenCalledTimes(1);
        expect(Date.now()).toBe(0);
      });

      it('持续 409 时按 250、600、1200 ms 退避，三次重试后失败', async () => {
        const test = await setup();
        const error = { status: 409 };
        const request = test[method].mockRejectedValue(error);
        const pending = test.upload().catch(err => err);
        for (const [i, delay] of [250, 600, 1200].entries()) {
          await vi.advanceTimersByTimeAsync(delay - 1);
          expect(request).toHaveBeenCalledTimes(i + 1);
          await vi.advanceTimersByTimeAsync(1);
          expect(request).toHaveBeenCalledTimes(i + 2);
        }
        expect(await pending).toBe(error);
        expect(test.progress.mock.calls).toEqual(method === 'putBlob' ? [[0, 1]] : [[0, 1], [1, 1]]);
      });
    });
  });

  it('限制在途上传总量，同时允许小文件并发', async () => {
    const { assets } = await seeded();
    const srv = fakeServer();
    const bundle = await buildCloudBundle(record(), assets);
    const [first, second] = [...bundle.blobs.values()];
    Object.defineProperty(first, 'size', { value: CLOUD_MAX_BLOB_BYTES });
    Object.defineProperty(second, 'size', { value: CLOUD_MAX_BLOB_BYTES });
    let bytes = 0, active = 0, peak = 0, peakBytes = 0;
    srv.api.putBlob = async (_sha, blob) => {
      peakBytes = Math.max(peakBytes, bytes += blob.size);
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      bytes -= blob.size;
      --active;
    };
    await uploadCloudBundle(srv.api, bundle, { fileKey: 'p_abc', name: 'song' });
    expect(peakBytes).toBe(CLOUD_MAX_BLOB_BYTES);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
  });
  it('只上传缺的文件，再建版本；同样内容再存 → 不上传任何文件、unchanged', async () => {
    const { assets } = await seeded();
    const srv = fakeServer();
    const bundle = await buildCloudBundle(record(), assets);
    const progress: [number, number][] = [];
    const r1 = await uploadCloudBundle(srv.api, bundle, { fileKey: 'p_abc', name: 'Artist - Song [Hard]' }, (d, t) => progress.push([d, t]));
    expect(r1.unchanged).toBe(false);
    expect(srv.puts).toHaveLength(bundle.blobs.size);
    expect(progress.at(-1)).toEqual([bundle.blobs.size, bundle.blobs.size]);
    expect(srv.saves[0].blobs.sort()).toEqual([...bundle.blobs.keys()].sort());
    expect(srv.saves[0].manifest).toBe(bundle.manifestSha);

    const again = await uploadCloudBundle(srv.api, await buildCloudBundle(record(200), assets), { fileKey: 'p_abc', name: 'x' });
    expect(again.unchanged).toBe(true);
    expect(srv.puts).toHaveLength(bundle.blobs.size);
  });
});

describe('downloadCloudSave + writeRestoredFile', () => {
  it('读回写进全新的本机缓存：谱面 / 资产 / 其余难度一致，记录标为已同步', async () => {
    const { assets } = await seeded();
    const srv = fakeServer();
    const { save } = await uploadCloudBundle(srv.api, await buildCloudBundle(record(), assets), { fileKey: 'p_abc', name: 'n' });

    const restored = await downloadCloudSave(srv.api, save.id);
    const backend = createMemoryBackend();
    const store2 = new EditorProjectStore(backend);
    const assets2 = new ProjectAssetStore(backend);
    await writeRestoredFile(store2, assets2, restored);

    const rec = await store2.load('p_abc');
    expect(rec?.beatmap.metadata.title).toBe('Song');
    expect(rec?.cloudSyncedAt).toBe(rec?.updatedAt);
    expect(await (await assets2.loadAudio('p_abc'))!.blob.text()).toBe('AUDIO');
    expect(await (await assets2.loadBackground('p_abc'))!.blob.text()).toBe('BG');
    expect(await (await assets2.loadBackgroundFile('p_abc', 'easy-bg.jpg'))!.blob.text()).toBe('BG2');
    expect(await (await assets2.loadEmbeddedSample('p_abc', 'soft-hitclap2.wav'))!.text()).toBe('CLAP');
    expect(await assets2.loadDifficulty('p_abc', 'd2')).toEqual({ kind: 'raw', text: 'osu file format v14\n[Metadata]\nVersion:Easy' });
    expect((await store2.loadSnapshot('p_abc'))?.updatedAt).toBe(rec?.updatedAt); // 读回 = 一次保存点
  });

  it('写回前清掉同 id 的旧资产（换版本时不残留上一版多出来的内嵌音效）', async () => {
    const { store, assets } = await seeded();
    const srv = fakeServer();
    await store.markCloudSynced('p_abc', record().updatedAt);
    const r = { ...record(), embeddedSamples: ['soft-hitclap2.wav'] };
    const { save } = await uploadCloudBundle(srv.api, await buildCloudBundle(r, assets), { fileKey: 'p_abc', name: 'n' });
    await writeRestoredFile(store, assets, await downloadCloudSave(srv.api, save.id));
    expect(await assets.listEmbeddedSamples('p_abc')).toEqual(['soft-hitclap2.wav']);
  });

  it('清单不是本站格式 → 报错（不写本机缓存）', async () => {
    const srv = fakeServer();
    const bad = new Blob([JSON.stringify({ v: 99 })]);
    const sha = await sha256Hex(bad);
    await srv.api.putBlob(sha, bad);
    const { save } = await srv.api.createSave({ fileKey: 'p_x', name: 'x', manifest: sha, blobs: [sha] });
    await expect(downloadCloudSave(srv.api, save.id)).rejects.toThrow('云端记录格式不对');
  });
});
