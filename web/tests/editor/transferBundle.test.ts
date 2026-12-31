import { describe, expect, it, vi } from 'vitest';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { buildCloudBundle, downloadCloudSave, sha256Hex } from '@/editor/cloud/cloudBundle';
import { downloadReceivedMap, validateTransferredBeatmap, writeReceivedMap } from '@/editor/cloud/transferBundle';
import type { TransferApi } from '@/editor/cloud/transferApi';
import { createMemoryBackend, EditorProjectStore, ProjectAssetStore, type StoredProject } from '@/editor/persistence/localStore';
import { startupLocalCache } from '@/editor/persistence/localCache';
import { clearMidiMemoryStore, loadMidiTrack, saveMidiTrack } from '@/editor/midi/midiStore';
import { addNote, DEFAULT_MIDI_TRACK } from '@/editor/midi/midiTrack';

async function fixture() {
  const backend = createMemoryBackend();
  const store = new EditorProjectStore(backend);
  const assets = new ProjectAssetStore(backend);
  const record: StoredProject = { id: 'sender-file', version: 1, name: '发送版本', beatmap: createEmptyBeatmapData(), formatVersion: 14,
    sampleMap: {}, audioRef: { filename: 'audio.mp3' }, embeddedSamples: ['normal-hitclap.wav'], difficultySet: null, createdAt: 1, updatedAt: 2, cloudSyncedAt: 2 };
  await store.save(record);
  await assets.saveAudio(record.id, 'audio.mp3', new Blob(['audio']));
  await assets.saveEmbeddedSample(record.id, 'normal-hitclap.wav', new Blob(['clap']));
  const bundle = await buildCloudBundle(record, assets);
  const detail = { id: 't1', fileKey: record.id, name: record.name, size: 1024, createdAt: 100, manifest: bundle.manifestSha, blobs: [...bundle.blobs.keys()] };
  const api = { accept: vi.fn(async () => ({ save: detail, transfer: {} })), getBlob: vi.fn(async (_id: string, sha: string) => bundle.blobs.get(sha)!), complete: vi.fn() } as unknown as TransferApi;
  return { api, bundle, detail, store, assets, record };
}

describe('接收固定快照并作为独立本机文件', () => {
  it('接收单难度 MIDI 后保留发送方音轨，取消写入时回滚新音轨', async () => {
    const track = addNote(DEFAULT_MIDI_TRACK, { time: 100, pitch: 69, length: 100, velocity: 0.8 });
    await saveMidiTrack('sender-file:main', track);
    try {
      const f = await fixture();
      const restored = await downloadReceivedMap(f.api, 't1');
      const key = restored.record.id + ':main';
      const controller = new AbortController();
      vi.spyOn(f.store, 'saveSnapshotWithAssets').mockImplementationOnce(async () => { controller.abort(); });
      await expect(writeReceivedMap(f.store, f.assets, restored, controller.signal)).rejects.toThrow();
      expect(await loadMidiTrack(key)).toBeNull();
      await writeReceivedMap(f.store, f.assets, restored);
      expect(await loadMidiTrack(key)).toEqual(track);
      expect(await loadMidiTrack('sender-file:main')).toEqual(track);
    } finally { clearMidiMemoryStore(); }
  });

  it('aborts a pending sibling GET when another blob fails integrity validation', async () => {
    const f = await fixture();
    const closed = vi.fn();
    f.api.getBlob = async (_id, sha, signal) => {
      if (sha === f.detail.manifest) return f.bundle.manifestBlob;
      if (sha === f.bundle.manifest.audio!.sha) return new Blob(['changed audio']);
      return new Promise((_, reject) => signal!.addEventListener('abort', () => { closed(); reject(signal!.reason); }));
    };
    await expect(downloadReceivedMap(f.api, 't1')).rejects.toThrow('不完整');
    expect(closed).toHaveBeenCalledOnce();
    expect(f.api.complete).not.toHaveBeenCalled();
  });
  it('loads distinct files concurrently and verifies each binary once when receiving a map', async () => {
    const f = await fixture();
    const digest = vi.spyOn(crypto.subtle, 'digest');
    let active = 0, peak = 0;
    const fetches = vi.fn(async (_id: string, sha: string) => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active--;
      return f.bundle.blobs.get(sha)!;
    });
    f.api.getBlob = fetches;
    try {
      const restored = await downloadReceivedMap(f.api, 't1');
      expect(restored.audio?.filename).toBe('audio.mp3');
      expect(peak).toBe(2);
      expect(digest.mock.calls.length).toBe(fetches.mock.calls.length);
    } finally { digest.mockRestore(); }
  });
  it.each(['.hsb-thumb.webp', null])('可接收丢失预览的快照及真实 storyboard 子目录（%s）', async (thumbnailFilename) => {
    const f = await fixture();
    const frame = new Blob(['frame']);
    const frameSha = await sha256Hex(frame);
    const thumbnail = { filename: thumbnailFilename, sha: 'c'.repeat(64) };
    const filename = 'Storyboard/Scene/frame.jpg';
    const manifest = { ...f.bundle.manifest, project: { ...f.bundle.manifest.project, extraFiles: [filename] },
      extraFiles: [{ filename, sha: frameSha }], thumbnail: thumbnailFilename === null ? null : thumbnail };
    const blob = new Blob([JSON.stringify(manifest)]);
    const sha = await sha256Hex(blob);
    f.bundle.blobs.set(sha, blob);
    f.bundle.blobs.set(frameSha, frame);
    f.detail.manifest = sha;
    f.detail.blobs.push(sha, frameSha, thumbnail.sha);
    const restored = await downloadReceivedMap(f.api, 't1');
    expect(f.api.getBlob).not.toHaveBeenCalledWith('t1', thumbnail.sha, undefined);
    await writeReceivedMap(f.store, f.assets, restored);
    expect(await (await f.assets.loadExtraFile(restored.record.id, filename))?.text()).toBe('frame');
    expect(await f.assets.listExtraFiles(restored.record.id)).toEqual([filename]);
  });

  it.each(['../frame.png', 'Storyboard\\..\\frame.png', '/Storyboard/frame.png', 'C:/frame.png'])('仍拒绝非归档相对路径 %s', async (filename) => {
    const f = await fixture();
    const blob = new Blob([JSON.stringify({ ...f.bundle.manifest, extraFiles: [{ filename, sha: f.bundle.manifest.audio!.sha }] })]);
    const sha = await sha256Hex(blob);
    f.bundle.blobs.set(sha, blob);
    f.detail.manifest = sha;
    f.detail.blobs.push(sha);
    await expect(downloadReceivedMap(f.api, 't1')).rejects.toThrow('格式不对');
  });

  it('接收音频和内嵌样本；不覆盖同浏览器原图，不标云同步，刷新仍能恢复', async () => {
    const f = await fixture();
    const restored = await downloadReceivedMap(f.api, 't1');
    expect(restored.record.id).not.toBe(f.record.id);
    expect(restored.record.cloudSyncedAt).toBeUndefined();
    await writeReceivedMap(f.store, f.assets, restored);
    expect(await f.store.load(f.record.id)).toEqual(f.record);
    expect(await (await f.assets.loadAudio(restored.record.id))!.blob.text()).toBe('audio');
    expect(await (await f.assets.loadEmbeddedSample(restored.record.id, 'normal-hitclap.wav'))!.text()).toBe('clap');
    const startup = await startupLocalCache(f.store, f.assets);
    expect(startup.restored?.id).toBe(restored.record.id);
    expect((await f.store.loadSnapshot(restored.record.id))?.id).toBe(restored.record.id);
    expect(f.api.complete).not.toHaveBeenCalled(); // 完成确认由实际编辑器加载后发出。
  });

  it('只读取转交清单内的文件，篡改引用不可读取其他文件', async () => {
    const f = await fixture();
    f.bundle.manifest.audio!.sha = 'a'.repeat(64);
    const blob = new Blob([JSON.stringify(f.bundle.manifest)]);
    const sha = await sha256Hex(blob);
    f.bundle.blobs.set(sha, blob);
    f.detail.manifest = sha;
    f.detail.blobs.push(sha);
    await expect(downloadReceivedMap(f.api, 't1')).rejects.toThrow('未发送的文件');
    expect(f.api.getBlob).not.toHaveBeenCalledWith('t1', 'a'.repeat(64), undefined);
  });

  it('文件字节哈希损坏时拒绝加载', async () => {
    const f = await fixture();
    f.bundle.blobs.set(f.bundle.manifest.audio!.sha, new Blob(['corrupt']));
    await expect(downloadReceivedMap(f.api, 't1')).rejects.toThrow('不完整');
  });

  it('跨玩家清单缺少渲染字段时拒绝，不留本机记录', async () => {
    const f = await fixture();
    const manifest = JSON.parse(await f.bundle.manifestBlob.text());
    delete manifest.project.beatmap.editor;
    const blob = new Blob([JSON.stringify(manifest)]);
    const sha = await sha256Hex(blob);
    f.bundle.blobs.set(sha, blob);
    f.detail.manifest = sha;
    f.detail.blobs.push(sha);
    await expect(downloadReceivedMap(f.api, 't1')).rejects.toThrow('格式不对');
  });

  it('资产写入失败不会发布半份本机文件', async () => {
    const f = await fixture();
    const restored = await downloadReceivedMap(f.api, 't1');
    vi.spyOn(f.assets, 'saveEmbeddedSample').mockRejectedValueOnce(new Error('磁盘已满'));
    await expect(writeReceivedMap(f.store, f.assets, restored)).rejects.toThrow('磁盘已满');
    expect(await f.store.load(restored.record.id)).toBeNull();
    expect(await f.assets.loadAudio(restored.record.id)).toBeNull();
    expect(await f.store.load(f.record.id)).toEqual(f.record);
  });

  it('取消下载不发布文件或确认接收完成', async () => {
    const f = await fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(downloadReceivedMap(f.api, 't1', controller.signal)).rejects.toThrow();
    expect(f.api.getBlob).not.toHaveBeenCalled();
    expect(f.api.complete).not.toHaveBeenCalled();
  });

  it('展开数量过大的滑条在交给渲染器前拒绝', () => {
    const data = createEmptyBeatmapData();
    data.hitObjects = [{ id: 's', kind: 'slider', x: 256, y: 192, time: 1, newCombo: false, comboOffset: 0,
      hitSound: { whistle: false, finish: false, clap: false }, hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 0 },
      spanCount: 2147483647, pixelLength: 100, curvePoints: [], edgeSounds: [], edgeSets: [] }];
    expect(() => validateTransferredBeatmap(data)).toThrow('格式不对');
  });

  it.each(['receive', 'restore'])('重复SHA按引用展开超限在%s解析难度前拒绝', async (entry) => {
    const f = await fixture();
    const raw = new Blob([JSON.stringify({ kind: 'raw', text: 'x'.repeat(200 * 1024) })]);
    const rawSha = await sha256Hex(raw);
    const entries = Array.from({ length: 600 }, (_, i) => ({ id: `d${i}`, filename: `${i}.osu`, version: `${i}`, mode: 3, objectCount: 0 }));
    f.bundle.manifest.project.difficultySet = { currentId: 'd0', entries };
    f.bundle.manifest.difficulties = entries.slice(1).map((e) => ({ id: e.id, sha: rawSha }));
    const blob = new Blob([JSON.stringify(f.bundle.manifest)]);
    const sha = await sha256Hex(blob);
    f.bundle.blobs.set(sha, blob);
    f.bundle.blobs.set(rawSha, raw);
    f.detail.manifest = sha;
    f.detail.blobs.push(sha, rawSha);
    const text = vi.spyOn(raw, 'text');
    const pending = entry === 'receive' ? downloadReceivedMap(f.api, 't1') : downloadCloudSave({ getSave: async () => f.detail, getBlob: async (s) => f.bundle.blobs.get(s)! }, 't1');
    await expect(pending).rejects.toThrow('安全加载限制');
    expect(text).not.toHaveBeenCalled(); // 仅约200 KiB下载，绝不构造超额展开后的难度对象。
    expect(await f.store.list()).toHaveLength(1);
  });

  it('原审计中的孤立重复难度引用在读取难度前拒绝', async () => {
    const f = await fixture();
    const sha = f.bundle.manifest.audio!.sha;
    f.bundle.manifest.difficulties = Array.from({ length: 64 }, (_, i) => ({ id: `orphan${i}`, sha }));
    const blob = new Blob([JSON.stringify(f.bundle.manifest)]);
    const manifestSha = await sha256Hex(blob);
    f.bundle.blobs.set(manifestSha, blob);
    f.detail.manifest = manifestSha;
    f.detail.blobs.push(manifestSha);
    await expect(downloadReceivedMap(f.api, 't1')).rejects.toThrow('格式不对');
    expect(f.api.getBlob).toHaveBeenCalledTimes(1);
  });

  it('逐项写入期间取消立即清理，原地图保留', async () => {
    const f = await fixture();
    const restored = await downloadReceivedMap(f.api, 't1');
    const controller = new AbortController();
    const saveAudio = f.assets.saveAudio.bind(f.assets);
    vi.spyOn(f.assets, 'saveAudio').mockImplementation(async (...args) => { await saveAudio(...args); controller.abort(); });
    const sample = vi.spyOn(f.assets, 'saveEmbeddedSample');
    await expect(writeReceivedMap(f.store, f.assets, restored, controller.signal)).rejects.toThrow();
    expect(sample).not.toHaveBeenCalled();
    expect(await f.assets.loadAudio(restored.record.id)).toBeNull();
    expect(await f.store.load(restored.record.id)).toBeNull();
    expect(await f.store.load(f.record.id)).toEqual(f.record);
  });
});
