import { describe, it, expect, vi } from 'vitest';
import { EditorBeatmap, type EditorBeatmapEvent } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { buildLiveOpFromEvents, applyRemoteOpToBeatmap } from '@/editor/live/beatmapSync';
import { isValidLiveOp, applyLiveOpToData } from '@/editor/live/protocol';
import { createMemoryBackend, EditorProjectStore, ProjectAssetStore } from '@/editor/persistence/localStore';
import { discardToSnapshot } from '@/editor/persistence/localCache';
import { collectBeatmapFileItems, resolveStoredBackground } from '@/editor/persistence/beatmapFiles';
import { previewMascotEditProposal, applyMascotEditProposal } from '@/editor/beatmap/mascotEditEngine';
import { EditorHistory } from '@/editor/history/history';
import { inspectWavSample } from '@/editor/beatmap/mascotMapsetReader';
import { getLocalCachedUserInfo } from '@/lib/localSoundCache';
import { downloadReceivedMap } from '@/editor/cloud/transferBundle';
import type { TransferApi } from '@/editor/cloud/transferApi';

describe('audit fixes regressions', () => {
  it('B4: syncs general, colours, and background changes via LiveAtomicOp', () => {
    const hostData = createEmptyBeatmapData();
    const host = new EditorBeatmap(hostData);
    const events: EditorBeatmapEvent[] = [];
    host.subscribe((e) => events.push(e));
    host.beginBatch();
    host.setGeneralSettings({ audioLeadIn: 250, countdown: 2 });
    host.setColours({ combo: [[10, 20, 30]], custom: { SliderBorder: '255,255,255' } });
    host.setBackgroundFilename('bg/new.jpg');
    host.endBatch();

    const { op } = buildLiveOpFromEvents(events, host, {});
    expect(op).not.toBeNull();
    expect(isValidLiveOp(op)).toBe(true);

    const serverData = createEmptyBeatmapData();
    applyLiveOpToData(serverData, { audio: null, background: null, embeddedSamples: {} }, op!);
    expect(serverData.general.audioLeadIn).toBe(250);
    expect(serverData.colours.combo).toEqual([[10, 20, 30]]);
    expect(serverData.events.background).toBe('bg/new.jpg');

    const viewer = new EditorBeatmap(createEmptyBeatmapData());
    applyRemoteOpToBeatmap(viewer, op!);
    expect(viewer.data.general.countdown).toBe(2);
    expect(viewer.data.colours.custom.SliderBorder).toBe('255,255,255');
    expect(viewer.data.events.background).toBe('bg/new.jpg');
  });

  it('B5: preserves equal-time order when moving multiple objects to same timestamp', () => {
    const make = (id: string, time: number) => ({
      id,
      kind: 'circle' as const,
      time,
      x: 100,
      y: 100,
      newCombo: false,
      comboOffset: 0,
      hitSound: { whistle: false, finish: false, clap: false },
      hitSample: { normalSet: 'normal' as const, additionSet: 'normal' as const, customIndex: 0, volume: 0 },
    });
    const viewerData = createEmptyBeatmapData();
    viewerData.hitObjects = [make('a', 100), make('b', 200)];
    const viewer = new EditorBeatmap(viewerData);
    applyRemoteOpToBeatmap(viewer, { kind: 'patch-objects', patches: [{ id: 'a', time: 300 }, { id: 'b', time: 300 }] });
    expect(viewer.objects.map((o) => o.id)).toEqual(['a', 'b']);
  });

  it('B1 + B2 + B11: discardToSnapshot restores assets, markCloudSynced preserves newer autosave, resolveStoredBackground handles cleared & extraFiles', async () => {
    const backend = createMemoryBackend();
    const store = new EditorProjectStore(backend);
    const assets = new ProjectAssetStore(backend);
    const baseBeatmap = createEmptyBeatmapData();
    const snapRecord = {
      version: 1 as const,
      id: 'proj-1',
      name: 'Test',
      createdAt: 100,
      updatedAt: 100,
      beatmap: baseBeatmap,
      formatVersion: 14,
      sampleMap: {},
      embeddedSamples: [],
      difficultySet: null,
      audioRef: { filename: 'old.mp3' },
    };
    const oldAudio = new Blob(['old-audio']);
    await store.saveSnapshotWithAssets(snapRecord, {
      audio: { filename: 'old.mp3', blob: oldAudio },
      background: null,
      backgroundFiles: [],
      embeddedSamples: [],
      difficulties: [],
      extraFiles: [{ filename: 'extra/bg.png', blob: new Blob(['extra-bg']) }],
    });

    // Simulate autosave with newer updatedAt & replaced audio
    await store.save({ ...snapRecord, updatedAt: 200, audioRef: { filename: 'new.mp3' } });
    await assets.saveAudio('proj-1', 'new.mp3', new Blob(['new-audio']));
    await store.markCloudSynced('proj-1', 100);
    const afterMark = await store.load('proj-1');
    expect(afterMark?.updatedAt).toBe(200);
    expect(afterMark?.cloudSyncedAt).toBeUndefined();

    // Discard reverts both metadata and audio asset
    const res = await discardToSnapshot(store, assets, 'proj-1');
    expect(res).toBe('reverted');
    expect((await assets.loadAudio('proj-1'))?.filename).toBe('old.mp3');

    // B11: cleared background stays null, extraFiles background resolves
    await assets.saveBackground('proj-1', 'old-bg.jpg', new Blob(['bg']));
    expect(await resolveStoredBackground(assets, 'proj-1', undefined)).toBeNull();
    const extraBg = await resolveStoredBackground(assets, 'proj-1', 'extra/bg.png');
    expect(extraBg?.filename).toBe('extra/bg.png');
  });

  it('B3: same-stem embedded samples get distinct row IDs', async () => {
    const bm = createEmptyBeatmapData();
    const assets = new ProjectAssetStore(createMemoryBackend());
    const items = await collectBeatmapFileItems({
      beatmap: bm,
      difficultySet: null,
      projectId: null,
      assetStore: assets,
      trackName: null,
      sampleMap: {},
      embeddedNames: ['normal-hitclap.ogg', 'normal-hitclap.wav'],
      extraFiles: [],
    });
    const sampleIds = items.filter((i) => i.kind === 'sample').map((i) => i.id).sort();
    expect(sampleIds).toEqual(['sample:normal-hitclap.ogg', 'sample:normal-hitclap.wav']);
  });

  it('B6: mascot add_objects + edit_objects retime on newly added object applies and undoes cleanly', async () => {
    const data = createEmptyBeatmapData();
    const beatmap = new EditorBeatmap(data);
    const history = new EditorHistory(beatmap);
    const proposal = {
      id: 'prop-1',
      title: 'Edit timing and hitsound',
      summary: ['add green line and whistle'],
      operations: [
        { op: 'edit_timing_points' as const, action: 'upsert_green' as const, timeMs: 1000, sv: 1.5 },
        { op: 'edit_objects' as const, target: { kind: 'all' as const }, hitSound: { whistle: true } },
      ],
    };
    const sim = await previewMascotEditProposal({
      proposal,
      beatmap: beatmap.data,
      difficultySet: null,
      projectId: null,
      assetStore: new ProjectAssetStore(createMemoryBackend()),
      formatVersion: 14,
      sampleMap: {},
      selectedIds: [],
      editMode: 'objects',
      liveReadOnly: false,
      beatDivisor: 4,
    });
    expect(sim.preview.canApply).toBe(true);
    const { result } = await applyMascotEditProposal({
      isCurrent: () => true,
      proposal,
      beatmap,
      history,
      difficultySet: null,
      projectId: null,
      assetStore: new ProjectAssetStore(createMemoryBackend()),
      formatVersion: 14,
      sampleMap: {},
      selectedIds: [],
      editMode: 'objects',
      liveReadOnly: false,
      beatDivisor: 4,
    });
    expect(result.ok).toBe(true);
    expect(beatmap.controlPoints.rows.some((r) => !r.uninherited && r.time === 1000)).toBe(true);
    history.undo();
    expect(beatmap.controlPoints.rows.some((r) => !r.uninherited && r.time === 1000)).toBe(false);
  });

  it('B14: getLocalCachedUserInfo returns cached:false when folder is missing on disk', () => {
    const info = getLocalCachedUserInfo(42, 'Alice', {
      initialized: true,
      existingFolders: [],
      existingFolderSet: new Set(),
      reconcilingKeys: new Set(),
      cachedUsers: {
        'user:42': {
          userKey: 'user:42',
          username: 'Alice',
          folderName: 'Alice',
          updatedAt: 1,
          matchedFiles: 5,
          libraries: [],
          filesByLibrary: {},
        },
      },
    });
    expect(info.cached).toBe(false);
    expect(info.folderExists).toBe(false);
  });

  it('B15: downloadReceivedMap forwards AbortSignal to api.accept', async () => {
    const controller = new AbortController();
    const accept = vi.fn().mockRejectedValue(new DOMException('Aborted', 'AbortError'));
    const api = { accept } as unknown as TransferApi;
    await expect(downloadReceivedMap(api, 'tx-1', controller.signal)).rejects.toThrow();
    expect(accept).toHaveBeenCalledWith('tx-1', controller.signal);
  });

  it('B18: inspectWavSample detects silent 32-bit signed integer PCM WAV', () => {
    const buf = new ArrayBuffer(44 + 8);
    const v = new DataView(buf);
    // RIFF....WAVEfmt ....data....
    const writeAscii = (off: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
    writeAscii(0, 'RIFF');
    v.setUint32(4, 36 + 8, true);
    writeAscii(8, 'WAVEfmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); // PCM
    v.setUint16(22, 1, true); // mono
    v.setUint32(24, 44100, true);
    v.setUint32(28, 44100 * 4, true);
    v.setUint16(32, 4, true);
    v.setUint16(34, 32, true); // 32-bit
    writeAscii(36, 'data');
    v.setUint32(40, 8, true);
    const res = inspectWavSample(new Uint8Array(buf));
    expect(res?.isSilent).toBe(true);
  });
});
