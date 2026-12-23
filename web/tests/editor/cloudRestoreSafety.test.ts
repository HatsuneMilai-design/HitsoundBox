import { expect, it } from 'vitest';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { hasLocalUnsynced, writeRestoredFile, type RestoredFile } from '@/editor/cloud/cloudBundle';
import { createMemoryBackend, EditorProjectStore, ProjectAssetStore, type StoredProject } from '@/editor/persistence/localStore';

it('protects local-only saves, newer checkpoints and dirty drafts even when another project is open', () => {
  expect(hasLocalUnsynced(null)).toBe(false);
  expect(hasLocalUnsynced(null, 70)).toBe(true);
  expect(hasLocalUnsynced({ updatedAt: 80, unsavedChanges: false }, 80)).toBe(true);
  expect(hasLocalUnsynced({ updatedAt: 90, cloudSyncedAt: 80 }, 80)).toBe(true);
  expect(hasLocalUnsynced({ updatedAt: 80, cloudSyncedAt: 80, unsavedChanges: true }, 80)).toBe(true);
  expect(hasLocalUnsynced({ updatedAt: 80, cloudSyncedAt: 80 }, 90)).toBe(true);
  expect(hasLocalUnsynced({ updatedAt: 80, cloudSyncedAt: 80 }, 70)).toBe(false);
});

it.each([true, false])('respects forceCopy=%s without MIDI and publishes the actual id only after success', async forceCopy => {
  const backend = createMemoryBackend();
  const store = new EditorProjectStore(backend), assets = new ProjectAssetStore(backend);
  const local: StoredProject = { id: 'p_target', name: 'local', version: 1, createdAt: 1, updatedAt: 90, cloudSyncedAt: 90,
    beatmap: createEmptyBeatmapData(), formatVersion: 14, sampleMap: {}, unsavedChanges: false,
    audioRef: null, embeddedSamples: [], difficultySet: null };
  await store.save(local);
  await store.saveSnapshot(local);
  await assets.saveAudio(local.id, 'audio.mp3', new Blob(['local']));
  const restored: RestoredFile = {
    record: { ...local, name: 'remote', updatedAt: 100, cloudSyncedAt: 100, unsavedChanges: false },
    audio: { filename: 'audio.mp3', blob: new Blob(['remote']) },
    background: null, backgroundFiles: [], embeddedSamples: [], extraFiles: [], difficulties: [],
  };
  await writeRestoredFile(store, assets, restored, 'another-project', { forceCopy });
  const id = restored.record.id;
  if (forceCopy) {
    expect(id).not.toBe(local.id);
    expect(restored.record.cloudSyncedAt).toBeUndefined();
    expect(await store.load(local.id)).toEqual(local);
    expect(await store.loadSnapshot(local.id)).toEqual(local);
    expect(await (await assets.loadAudio(local.id))!.blob.text()).toBe('local');
  } else {
    expect(id).toBe(local.id);
    expect(restored.record.cloudSyncedAt).toBe(100);
  }
  expect((await store.loadSnapshot(id))?.name).toBe('remote');
  expect(await (await assets.loadAudio(id))!.blob.text()).toBe('remote');
});

it.each(['draft', 'snapshot', 'created', 'newer sync'])('rechecks %s inside the replacement transaction and preserves another tab', async change => {
  const backend = createMemoryBackend();
  const store = new EditorProjectStore(backend), other = new EditorProjectStore(backend);
  const assets = new ProjectAssetStore(backend);
  const base: StoredProject = {
    id: 'p_target', name: 'base', version: 1, createdAt: 1, updatedAt: 10, cloudSyncedAt: 10,
    beatmap: createEmptyBeatmapData(), formatVersion: 14, sampleMap: {}, unsavedChanges: false,
    audioRef: null, embeddedSamples: [], difficultySet: null,
  };
  const files = { background: null, backgroundFiles: [], embeddedSamples: [], extraFiles: [], difficulties: [] };
  const local = { ...files, audio: { filename: 'local.mp3', blob: new Blob(['local']) } };
  if (change !== 'created') await other.replaceWithAssets(base, local);
  const newer = { ...base, name: 'other', updatedAt: 11, unsavedChanges: change !== 'newer sync',
    cloudSyncedAt: change === 'newer sync' ? 11 : 10 };
  const replace = backend.replaceProject;
  backend.replaceProject = async (...args) => {
    backend.replaceProject = replace;
    if (change === 'draft') await other.save(newer);
    else if (change === 'snapshot') await other.saveSnapshotWithAssets(newer, local);
    else await other.replaceWithAssets(newer, local);
    return replace(...args);
  };
  const restored: RestoredFile = {
    ...files, record: { ...base, name: 'cloud', updatedAt: 20, cloudSyncedAt: 20 },
    audio: { filename: 'cloud.mp3', blob: new Blob(['cloud']) },
  };
  await writeRestoredFile(store, assets, restored, null, { forceCopy: false });
  const copy = restored.record.id;
  expect(copy).not.toBe(base.id);
  expect(restored.record.cloudSyncedAt).toBeUndefined();
  expect(await other.load(base.id)).toEqual(change === 'snapshot' ? base : newer);
  expect(await other.loadSnapshot(base.id)).toEqual(change === 'draft' ? base : newer);
  expect(await (await assets.loadAudio(base.id))!.blob.text()).toBe('local');
  expect((await store.loadSnapshot(copy))?.name).toBe('cloud');
  expect(await (await assets.loadAudio(copy))!.blob.text()).toBe('cloud');
});
