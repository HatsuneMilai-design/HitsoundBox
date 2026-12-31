import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { strToU8, zipSync } from 'fflate';
import { expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { deleteMidiTrack } from '@/editor/midi/midiStore';
import { discardToSnapshot } from '@/editor/persistence/localCache';
import { createMemoryBackend, EditorProjectStore, ProjectAssetStore } from '@/editor/persistence/localStore';
import { type ImportExportDeps, useImportExport } from '@/editor/useImportExport';

vi.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: vi.fn(async () => true) }));
vi.mock('sonner', () => ({ toast: { loading: vi.fn(), dismiss: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock('@/editor/midi/midiStore', async original => ({
  ...await original<typeof import('@/editor/midi/midiStore')>(),
  deleteMidiTrack: vi.fn(async () => {}),
}));
vi.mock('@/editor/import/audioGuard', () => ({ assertOszAudioWithinBudget: vi.fn() }));

const osu = 'osu file format v14\n[General]\nMode:0\nAudioFilename: song.mp3\n[Metadata]\nTitle:Test\nArtist:A\nCreator:C\nVersion:Main\n[TimingPoints]\n0,500,4,2,0,100,1,0\n[HitObjects]\n0,0,500,1,0,0:0:0:0:kick.wav\n';

function setup() {
  const backend = createMemoryBackend();
  const assetStore = new ProjectAssetStore(backend), projectStore = new EditorProjectStore(backend);
  const beatmap = new EditorBeatmap(createEmptyBeatmapData()), history = new EditorHistory(beatmap);
  const projectIdRef: { current: string | null } = { current: 'old' };
  const player = { unload: vi.fn(), prepareAudio: vi.fn(async () => ({})), loadBuffer: vi.fn() };
  const deps = {
    isMidiDirty: vi.fn(() => false),
    player, projectStore, assetStore, history, beatmap, projectIdRef, sampleMapRef: {}, createdAtRef: {},
    extraFilesRef: {}, setTrackName: vi.fn(), addEmbeddedSample: vi.fn(), clearEmbeddedSamples: vi.fn(),
    setBackgroundBlob: vi.fn(), setDifficultySet: vi.fn(), setNotice: vi.fn(), setImportReport: vi.fn(),
    setCurrentProjectId: vi.fn(), applyBeatmapData: vi.fn(), saveNowRef: { current: vi.fn() },
    setWarningsDialog: vi.fn(), onLocalProjectLoaded: vi.fn(),
  };
  const capture = vi.fn<(hook: ReturnType<typeof useImportExport>) => void>();
  function Harness() { capture(useImportExport(deps as unknown as ImportExportDeps)); return null; }
  renderToString(createElement(Harness));
  return { ops: capture.mock.calls[0][0], ...deps };
}

it.each(['edits', 'project', 'model', 'midi', 'cancel'])('keeps the previous scratch MIDI when replacement is cancelled by %s', async change => {
  const s = setup();
  s.projectIdRef.current = null;
  s.history.markUnsaved();
  vi.mocked(deleteMidiTrack).mockClear();
  vi.mocked(confirmDialog).mockImplementationOnce(async () => {
    if (change === 'edits') s.history.markUnsaved();
    if (change === 'midi') s.isMidiDirty.mockReturnValue(true);
    if (change === 'project') s.projectIdRef.current = 'different';
    if (change === 'model') s.beatmap.replaceData(createEmptyBeatmapData());
    return change !== 'cancel';
  });
  await s.ops.doImportOsu(new File([osu], 'new.osu'));
  expect(s.applyBeatmapData).not.toHaveBeenCalled();
  expect(s.player.unload).not.toHaveBeenCalled();
  expect(s.projectIdRef.current).toBe(change === 'project' ? 'different' : null);
  expect(deleteMidiTrack).not.toHaveBeenCalled();
});

it('commits the new bare osu before clearing scratch MIDI and before starting its first save', async () => {
  const s = setup();
  vi.mocked(deleteMidiTrack).mockClear();
  let installed = false;
  vi.mocked(deleteMidiTrack).mockImplementationOnce(async () => {
    installed = s.projectIdRef.current === null && s.applyBeatmapData.mock.calls.length === 1;
  });
  await s.ops.doImportOsu(new File([osu], 'new.osu'));
  expect(installed).toBe(true);
  expect(deleteMidiTrack).toHaveBeenCalledWith('scratch:main');
  expect(deleteMidiTrack).toHaveBeenCalledBefore(s.saveNowRef.current);
});

it('preserves scratch MIDI if the editor cannot install the parsed chart', async () => {
  const s = setup();
  vi.mocked(deleteMidiTrack).mockClear();
  s.applyBeatmapData.mockImplementationOnce(() => { throw new Error('install failed'); });
  await expect(s.ops.doImportOsu(new File([osu], 'new.osu'))).rejects.toThrow('install failed');
  expect(deleteMidiTrack).not.toHaveBeenCalled();
});

it('deletes the first .osz cache when discarded before an explicit save', async () => {
  const s = setup();
  const bytes = zipSync({
    'main.osu': strToU8(osu), 'other.osu': strToU8(osu.replace('Mode:0', 'Mode:1')),
    'song.mp3': strToU8('original'), 'kick.wav': strToU8('kick'), 'story.osb': strToU8('[Events]'),
  });
  expect(await s.ops.doImportOsz(new File([bytes.slice().buffer], 'archive.osz'))).toBe('loaded');
  const id = s.projectIdRef.current!;
  await s.assetStore.saveAudio(id, 'changed.mp3', new Blob(['replacement']));
  await s.assetStore.saveEmbeddedSample(id, 'kick.wav', new Blob(['other']));
  expect(await discardToSnapshot(s.projectStore, s.assetStore, id)).toBe('deleted');
  expect(await s.projectStore.load(id)).toBeNull();
  expect(await s.projectStore.loadSnapshot(id)).toBeNull();
  expect(await s.assetStore.loadAudio(id)).toBeNull();
  expect(await s.assetStore.listEmbeddedSamples(id)).toEqual([]);
});

it('discards to the complete saved .osz snapshot, including the original audio bytes', async () => {
  const s = setup();
  const bytes = zipSync({
    'main.osu': strToU8(osu), 'other.osu': strToU8(osu.replace('Mode:0', 'Mode:1')),
    'song.mp3': strToU8('original'), 'kick.wav': strToU8('kick'), 'story.osb': strToU8('[Events]'),
  });
  expect(await s.ops.doImportOsz(new File([bytes.slice().buffer], 'archive.osz'))).toBe('loaded');
  const id = s.projectIdRef.current!;
  const loaded = (await s.projectStore.load(id))!;
  const saved = { ...loaded };
  delete saved.neverSaved;
  await s.projectStore.save(saved);
  await s.projectStore.saveSnapshotWithAssets(saved, await s.assetStore.snapshotAllFor(id));
  await s.assetStore.saveAudio(id, 'changed.mp3', new Blob(['replacement']));
  await s.assetStore.saveEmbeddedSample(id, 'kick.wav', new Blob(['other']));
  expect(await discardToSnapshot(s.projectStore, s.assetStore, id)).toBe('reverted');
  const restored = await s.assetStore.snapshotAllFor(id);
  expect(restored.audio!.filename).toBe((await s.projectStore.load(id))!.audioRef!.filename);
  expect(await restored.audio!.blob.text()).toBe('original');
  expect(await restored.embeddedSamples[0].blob.text()).toBe('kick');
  expect(restored.difficulties).toHaveLength(1);
  expect(restored.extraFiles[0].filename).toBe('story.osb');
});

it('passes the native generation to the editor only when the archive is installed', async () => {
  const s = setup();
  const bytes = zipSync({ 'main.osu': strToU8(osu), 'song.mp3': strToU8('music') });
  const source = { localSourceFolder: 'D:/Songs/Set', sourceGeneration: 41 };
  expect(await s.ops.doImportOsz(new File([bytes.slice().buffer], 'archive.osz'), undefined, source)).toBe('loaded');
  expect(s.applyBeatmapData).toHaveBeenCalledWith(expect.anything(), 14, source);
});
