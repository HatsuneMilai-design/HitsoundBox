import { describe, expect, it, vi } from 'vitest';
import { createEmptyBeatmapData } from '../../src/editor/beatmap/types';
import { buildCloudBundle } from '../../src/editor/cloud/cloudBundle';
import { buildOsz } from '../../src/editor/export/oszExport';
import { collectHostEmbeddedSamples, LiveViewerAssetStore } from '@/editor/live/liveViewerAssets';
import { createMemoryBackend, ProjectAssetStore, type StoredProject } from '../../src/editor/persistence/localStore';
import { PROJECT_FILE_VERSION } from '../../src/editor/persistence/projectFile';

async function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

describe('LiveViewerAssetStore', () => {
  it('includes scratch samples without reading storage and skips fallbacks being replaced', async () => {
    const store = new LiveViewerAssetStore();
    const assets = new ProjectAssetStore(createMemoryBackend());
    const list = vi.spyOn(assets, 'listEmbeddedSamples');
    const blob = new Blob(['scratch']);
    store.setEmbeddedSample('Kick.wav', blob);
    store.setEmbeddedSample('old.wav', new Blob(['old']));
    const replacing = store.writeLocalSample(assets, 'host', 'old.wav', new Blob(['new']));
    expect(store.listEmbeddedSamples()).toEqual([{ filename: 'Kick.wav', blob }]);
    const samples = await collectHostEmbeddedSamples(assets, null, store);
    await replacing;
    expect(samples).toEqual([{ filename: 'Kick.wav', blob }]);
    expect(list).not.toHaveBeenCalled();
  });

  it('overlays failed host writes by exact normalized path without merging sibling files', async () => {
    const store = new LiveViewerAssetStore();
    const assets = new ProjectAssetStore(createMemoryBackend());
    await assets.saveEmbeddedSample('host', 'kick.wav', new Blob(['root']));
    await assets.saveEmbeddedSample('host', 'sub/kick.wav', new Blob(['stale']));
    store.setEmbeddedSample('Sub/KICK.wav', new Blob(['new']));
    vi.spyOn(assets, 'saveEmbeddedSample').mockRejectedValueOnce(new Error('disk'));
    await expect(store.persistEmbeddedSamplesToAssetStore(assets, 'host')).rejects.toThrow('disk');
    const samples = await collectHostEmbeddedSamples(assets, 'host', store);
    expect(samples).toHaveLength(2);
    expect(await samples.find(s => s.filename === 'kick.wav')?.blob.text()).toBe('root');
    expect(await samples.find(s => s.filename === 'Sub/KICK.wav')?.blob.text()).toBe('new');
  });

  it('stores cloned audio, background, and case-insensitive embedded samples and isolates snapshots', async () => {
    const store = new LiveViewerAssetStore();
    const audioBuf = new Uint8Array([1, 2, 3, 4]).buffer;
    store.setAudio('audio.mp3', audioBuf);
    // Mutating the original buffer must not alter the cached audio blob
    new Uint8Array(audioBuf).fill(9);

    store.setBackground('96152234_p0.jpg', new Blob([new Uint8Array([10, 20])], { type: 'image/jpeg' }));
    store.setEmbeddedSample('SubDir/Drum-HitClap.wav', new Blob([new Uint8Array([30, 40, 50])], { type: 'audio/wav' }));

    const snap = store.snapshot();

    // Clearing the live store afterwards must not affect an in-flight export snapshot
    store.clear();
    expect(store.getAudio()).toBeNull();
    expect(store.getBackground()).toBeNull();
    expect(store.getEmbeddedSample('drum-hitclap.wav')).toBeNull();

    expect(snap.audio?.filename).toBe('audio.mp3');
    expect([...(await blobBytes(snap.audio!.blob))]).toEqual([1, 2, 3, 4]);
    expect(snap.background?.filename).toBe('96152234_p0.jpg');
    expect([...(await blobBytes(snap.background!.blob))]).toEqual([10, 20]);
    const sample = snap.getEmbeddedSample('drum-hitclap.wav');
    expect(sample).not.toBeNull();
    expect([...(await blobBytes(sample!))]).toEqual([30, 40, 50]);
  });

  it('honors preserve flags on resetForSnapshot when host switches difficulty in same beatmapset', () => {
    const store = new LiveViewerAssetStore();
    store.setAudio('audio.mp3', new Uint8Array([1, 2]).buffer);
    store.setBackground('bg1.jpg', new Blob([new Uint8Array([3])]));
    store.setEmbeddedSample('soft-hitclap.wav', new Blob([new Uint8Array([4])]));

    store.resetForSnapshot({ preserveAudio: true, preserveBackground: false, preserveEmbeddedSamples: true });

    expect(store.getAudio()?.filename).toBe('audio.mp3');
    expect(store.getBackground()).toBeNull();
    expect(store.getEmbeddedSample('soft-hitclap.wav')).not.toBeNull();
  });

  it('packs complete .osz without skipped assets when exporting from live viewer snapshot', async () => {
    const store = new LiveViewerAssetStore();
    store.setAudio('audio.mp3', new Uint8Array([11, 12, 13]).buffer);
    store.setBackground('96152234_p0.jpg', new Blob([new Uint8Array([21, 22])]));
    store.setEmbeddedSample('drum-hitclap.wav', new Blob([new Uint8Array([31, 32, 33])]));
    store.setEmbeddedSample('soft-hitwhistle.wav', new Blob([new Uint8Array([41, 42])]));

    const beatmap = createEmptyBeatmapData();
    beatmap.general.audioFilename = 'audio.mp3';
    beatmap.metadata.artist = '25-ji';
    beatmap.metadata.title = 'HelloHow Are You';
    beatmap.metadata.creator = 'Abelia';
    beatmap.metadata.version = 'Lonely Morning';
    beatmap.events.background = '96152234_p0.jpg';
    beatmap.sampleFiles = {
      'drum-hitclap': { kind: 'embedded', filename: 'drum-hitclap.wav' },
      'soft-hitwhistle': { kind: 'embedded', filename: 'soft-hitwhistle.wav' },
    };

    const snap = store.snapshot();
    const res = await buildOsz({
      beatmap,
      sampleMap: {},
      audio: snap.audio ? { filename: snap.audio.filename, bytes: await blobBytes(snap.audio.blob) } : null,
      background: snap.background ? { filename: snap.background.filename, bytes: await blobBytes(snap.background.blob) } : null,
      loadEmbeddedSample: async (filename) => {
        const b = snap.getEmbeddedSample(filename);
        return b ? blobBytes(b) : null;
      },
      fetchSample: async () => new Uint8Array(),
    });

    expect(res.report.skipped).toEqual([]);
    const packedNames = res.report.files.map((f) => f.name).sort();
    expect(packedNames).toContain('audio.mp3');
    expect(packedNames).toContain('96152234_p0.jpg');
    expect(packedNames).toContain('drum-hitclap.wav');
    expect(packedNames).toContain('soft-hitwhistle.wav');
  });

  it('persists live viewer assets to ProjectAssetStore so local save and cloud bundle include all files', async () => {
    const store = new LiveViewerAssetStore();
    store.setAudio('audio.mp3', new Uint8Array([1, 2, 3]).buffer);
    store.setBackground('96152234_p0.jpg', new Blob([new Uint8Array([4, 5])]));
    store.setEmbeddedSample('normal-hitnormal.wav', new Blob([new Uint8Array([6, 7, 8])]));

    const assetStore = new ProjectAssetStore(createMemoryBackend());
    const pid = 'p_live_saved';
    await store.persistToAssetStore(assetStore, pid);

    expect((await assetStore.loadAudio(pid))?.filename).toBe('audio.mp3');
    expect((await assetStore.loadBackground(pid))?.filename).toBe('96152234_p0.jpg');
    expect((await assetStore.loadBackgroundFile(pid, '96152234_p0.jpg'))?.filename).toBe('96152234_p0.jpg');
    expect(await assetStore.loadEmbeddedSample(pid, 'normal-hitnormal.wav')).not.toBeNull();

    const beatmap = createEmptyBeatmapData();
    beatmap.general.audioFilename = 'audio.mp3';
    beatmap.events.background = '96152234_p0.jpg';
    const record: StoredProject = {
      id: pid,
      version: PROJECT_FILE_VERSION,
      name: 'Live Map',
      beatmap,
      formatVersion: 14,
      sampleMap: {},
      audioRef: { filename: 'audio.mp3' },
      embeddedSamples: ['normal-hitnormal.wav'],
      extraFiles: [],
      difficultySet: null,
      createdAt: 1,
      updatedAt: 1,
    };

    const bundle = await buildCloudBundle(record, assetStore);
    expect(bundle.manifest.audio?.filename).toBe('audio.mp3');
    expect(bundle.manifest.background?.filename).toBe('96152234_p0.jpg');
    expect(bundle.manifest.embeddedSamples.map((s) => s.filename)).toEqual(['normal-hitnormal.wav']);
  });
});
