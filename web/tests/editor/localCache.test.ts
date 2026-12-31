// 最近打开的谱面留在本机；其它已同步旧缓存可清理，未同步草稿不删除。
// 放弃并替换为收到的地图／公开讨论图时仍可退回快照。

import { describe, expect, it, vi } from 'vitest';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import {
  createMemoryBackend,
  EditorProjectStore,
  ProjectAssetStore,
  type StoredProject,
} from '@/editor/persistence/localStore';
import {
  discardToSnapshot,
  isBlankProject,
  isCloudSynced,
  planLocalCacheStartup,
  startupLocalCache,
  writeLocalCache,
} from '@/editor/persistence/localCache';
import type { TimingPointRow } from '@/editor/beatmap/types';

function project(id: string, updatedAt: number, cloudSyncedAt?: number): StoredProject {
  return {
    id,
    version: 1,
    name: `文件 ${id}`,
    beatmap: createEmptyBeatmapData(),
    formatVersion: 14,
    sampleMap: {},
    audioRef: null,
    embeddedSamples: [],
    createdAt: 1,
    updatedAt,
    ...(cloudSyncedAt !== undefined ? { cloudSyncedAt } : {}),
  };
}

function stores() {
  const backend = createMemoryBackend();
  return { backend, store: new EditorProjectStore(backend), assets: new ProjectAssetStore(backend) };
}

describe('isCloudSynced / planLocalCacheStartup', () => {
  it('存到云端后没再改动 = 已同步；之后又改过 / 从没上传 = 未同步', () => {
    expect(isCloudSynced(project('a', 100, 100))).toBe(true);
    expect(isCloudSynced(project('a', 200, 100))).toBe(false);
    expect(isCloudSynced(project('a', 100))).toBe(false);
  });

  it('无最后打开指针时恢复最新记录，即使已同步；其余未同步草稿不删', () => {
    const plan = planLocalCacheStartup([project('a', 100), project('b', 300, 300), project('c', 200)]);
    expect(plan.purge).toEqual([]);
    expect(plan.restore?.id).toBe('b');
    expect(plan.lastPurged).toBeNull();
    const one = planLocalCacheStartup([project('x', 100, 100)]);
    expect(one.restore?.id).toBe('x'); expect(one.purge).toEqual([]);
    expect(planLocalCacheStartup([]).restore).toBeNull();
  });

  it('最后打开优先于修改时间；只清理其它已同步记录', () => {
    const all = [project('draft', 900), project('saved', 300, 300), project('old', 400, 400)];
    const plan = planLocalCacheStartup(all, 'saved');
    expect(plan.restore?.id).toBe('saved'); expect(plan.purge).toEqual(['old']);
    expect(planLocalCacheStartup(all, 'missing').restore?.id).toBe('draft');
  });

  it('要恢复的比被清掉的还新 → 不报 lastPurged', () => {
    const plan = planLocalCacheStartup([project('a', 100, 100), project('b', 300)]);
    expect(plan.restore?.id).toBe('b');
    expect(plan.lastPurged).toBeNull();
  });
});

describe('startupLocalCache', () => {
  it('最后看的云端同步文件及音频／快照仍保留，重进和刷新都可恢复', async () => {
    const { store, assets } = stores();
    await store.save(project('draft', 900));
    await store.save(project('saved', 300, 300)); await store.saveSnapshot(project('saved', 300, 300));
    await assets.saveAudio('saved', 'a.mp3', new Blob(['audio']));
    for (let i = 0; i < 2; i++) {
      const result = await startupLocalCache(store, assets);
      expect(result.restored?.id).toBe('saved'); expect(result.unsaved).toBe(false);
      expect(await assets.loadAudio('saved')).not.toBeNull(); expect(await store.loadSnapshot('saved')).not.toBeNull();
      expect(await store.load('draft')).not.toBeNull();
    }
  });

  it('未保存修改与保存点分开：暂存不推进保存点，恢复后仍未保存', async () => {
    const { store, assets } = stores();
    await store.saveSnapshot(project('p', 100)); await store.save(project('p', 200));
    let result = await startupLocalCache(store, assets);
    expect(result.restored?.updatedAt).toBe(200); expect(result.unsaved).toBe(true);
    expect((await store.loadSnapshot('p'))?.updatedAt).toBe(100);
    await store.saveSnapshot(project('p', 200)); result = await startupLocalCache(store, assets);
    expect(result.unsaved).toBe(false);
    await store.save({ ...project('p', 300), unsavedChanges: false });
    expect((await startupLocalCache(store, assets)).unsaved).toBe(false); // 仅切换当前查看难度，不冒充新编辑。
  });

  it('清掉已同步的工程记录 + 资产 + 快照；返回要恢复的那份（深拷贝）', async () => {
    const { store, assets } = stores();
    await store.save(project('synced', 500, 500));
    await store.saveSnapshot(project('synced', 500, 500));
    await assets.saveAudio('synced', 'a.mp3', new Blob(['a']));
    await assets.saveEmbeddedSample('synced', 'k.wav', new Blob(['k']));
    await store.save(project('draft', 400));
    await assets.saveAudio('draft', 'd.mp3', new Blob(['d']));
    const r = await startupLocalCache(store, assets);
    expect(r.restored?.id).toBe('draft');
    expect(r.lastPurged?.id).toBe('synced');
    expect(await store.load('synced')).toBeNull();
    expect(await store.loadSnapshot('synced')).toBeNull();
    expect(await assets.loadAudio('synced')).toBeNull();
    expect(await assets.listEmbeddedSamples('synced')).toEqual([]);
    expect(await assets.loadAudio('draft')).not.toBeNull();
  });
});

describe('快照 / 云端同步标记 / 不保存', () => {
  it('saveSnapshot / loadSnapshot 往返（拷贝）；delete 一并清快照', async () => {
    const { store } = stores();
    await store.save(project('a', 100));
    await store.saveSnapshot(project('a', 100));
    expect((await store.loadSnapshot('a'))?.updatedAt).toBe(100);
    await store.delete('a');
    expect(await store.loadSnapshot('a')).toBeNull();
  });

  it('markCloudSynced：记录与快照都标上；记录已被之后的自动缓存改过（updatedAt 不同）→ 只标快照', async () => {
    const { store } = stores();
    await store.save(project('a', 100));
    await store.saveSnapshot(project('a', 100));
    await store.markCloudSynced('a', 100);
    expect((await store.load('a'))?.cloudSyncedAt).toBe(100);
    expect((await store.loadSnapshot('a'))?.cloudSyncedAt).toBe(100);
    await store.save(project('a', 150));
    await store.saveSnapshot(project('a', 120));
    await store.markCloudSynced('a', 120);
    expect((await store.load('a'))?.cloudSyncedAt).toBeUndefined();
    expect((await store.loadSnapshot('a'))?.cloudSyncedAt).toBe(120);
  });

  it('不保存：有快照 → 记录退回快照；没快照 → 记录与资产整份删掉', async () => {
    const { store, assets } = stores();
    await store.save(project('a', 300));
    await store.saveSnapshot(project('a', 200));
    expect(await discardToSnapshot(store, assets, 'a')).toBe('reverted');
    expect((await store.load('a'))?.updatedAt).toBe(200);

    await store.save(project('b', 300));
    await assets.saveAudio('b', 'b.mp3', new Blob(['b']));
    expect(await discardToSnapshot(store, assets, 'b')).toBe('deleted');
    expect(await store.load('b')).toBeNull();
    expect(await assets.loadAudio('b')).toBeNull();
  });

  it('首次打开从未保存（neverSaved 快照）：不保存会彻底删除缓存、快照、资产与最后打开指针', async () => {
    const { store, assets } = stores();
    const initial: StoredProject = { ...project('first', 100), neverSaved: true };
    await store.replaceWithAssets(initial, {
      audio: { filename: 'first.mp3', blob: new Blob(['audio']) },
      background: null,
      backgroundFiles: [],
      embeddedSamples: [],
      difficulties: [],
      extraFiles: [],
    });
    await store.save({ ...initial, updatedAt: 200 });
    expect(await store.lastOpenedId()).toBe('first');
    expect(await discardToSnapshot(store, assets, 'first')).toBe('deleted');
    expect(await store.load('first')).toBeNull();
    expect(await store.loadSnapshot('first')).toBeNull();
    expect(await assets.loadAudio('first')).toBeNull();
    expect(await store.lastOpenedId()).toBe('');
  });

  it('markCloudSynced 清除 neverSaved，之后不保存只退回云端保存快照', async () => {
    const { store, assets } = stores();
    const initial: StoredProject = { ...project('cloud-first', 100), neverSaved: true };
    await store.save(initial);
    await store.saveSnapshot(initial);
    await store.markCloudSynced('cloud-first', 100);
    expect((await store.load('cloud-first'))?.neverSaved).toBeUndefined();
    expect((await store.loadSnapshot('cloud-first'))?.neverSaved).toBeUndefined();
    await store.save({ ...project('cloud-first', 200) });
    expect(await discardToSnapshot(store, assets, 'cloud-first')).toBe('reverted');
    expect((await store.load('cloud-first'))?.updatedAt).toBe(100);
  });

  it('写空白草稿遇到 neverSaved 快照时同样整份删除', async () => {
    const { store, assets } = stores();
    const initial: StoredProject = { ...project('blank-first', 100), neverSaved: true };
    await store.save(initial);
    await store.saveSnapshot(initial);
    await assets.saveAudio('blank-first', 'a.mp3', new Blob(['a']));
    expect(await writeLocalCache(store, assets, { ...project('blank-first', 200), neverSaved: true })).toBe('dropped');
    expect(await store.load('blank-first')).toBeNull();
    expect(await store.loadSnapshot('blank-first')).toBeNull();
    expect(await assets.loadAudio('blank-first')).toBeNull();
  });
});

describe('ProjectAssetStore.listBackgroundFiles', () => {
  it('列出其余难度用的背景（不含主背景）', async () => {
    const { assets } = stores();
    await assets.saveBackground('p', 'main.jpg', new Blob(['m']));
    await assets.saveBackgroundFile('p', 'other.jpg', new Blob(['o']));
    await assets.saveBackgroundFile('q', 'x.jpg', new Blob(['x']));
    const files = await assets.listBackgroundFiles('p');
    expect(files.map((f) => f.filename)).toEqual(['other.jpg']);
  });
});

describe('删到完全空白（2026-10-09 修：原先谱面空白时自动缓存直接跳过，本机停在删光前的状态，刷新会被当成没存到云端的内容恢复出来）', () => {
  const green: TimingPointRow = { time: 750, beatLength: -100, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 0, uninherited: false, effects: 0 };
  const withTiming = (id: string, updatedAt: number): StoredProject => {
    const p = project(id, updatedAt);
    p.beatmap.timingPoints = [green];
    return p;
  };

  it('isBlankProject：没有物件、红绿线、音频、内嵌音效、谱面音效、背景、视频、难度集才算空白', () => {
    expect(isBlankProject(project('a', 1))).toBe(true);
    expect(isBlankProject(withTiming('a', 1))).toBe(false);
    expect(isBlankProject({ ...project('a', 1), audioRef: { filename: 'audio.mp3' } })).toBe(false);
    expect(isBlankProject({ ...project('a', 1), embeddedSamples: ['soft-hitclap.wav'] })).toBe(false);
    const bg = project('a', 1);
    bg.beatmap.events.background = 'bg.jpg';
    expect(isBlankProject(bg)).toBe(false);
    const sf = project('a', 1);
    sf.beatmap.sampleFiles = { 'soft-hitclap2': { kind: 'library', entryKey: 'x' } as never };
    expect(isBlankProject(sf)).toBe(false);
    expect(isBlankProject({ ...project('a', 1), difficultySet: { entries: [] } as never })).toBe(false);
  });

  it('有内容 → 照常写入', async () => {
    const { store, assets } = stores();
    expect(await writeLocalCache(store, assets, withTiming('a', 100))).toBe('saved');
    expect((await store.load('a'))?.beatmap.timingPoints).toHaveLength(1);
  });

  it('删到空白、从没保存过（没有快照）→ 记录连同资产整份删掉，刷新不会再恢复出删掉的线', async () => {
    const { store, assets } = stores();
    await writeLocalCache(store, assets, withTiming('a', 100));
    await assets.saveAudio('a', 'audio.mp3', new Blob(['x']));
    expect(await writeLocalCache(store, assets, project('a', 200))).toBe('dropped');
    expect(await store.listAll()).toEqual([]);
    expect(await assets.loadAudio('a')).toBeNull();
    expect((await startupLocalCache(store, assets)).restored).toBeNull();
  });

  it('删到空白、但保存过（有快照）→ 照常写入空白草稿，快照（保存的版本）不动', async () => {
    const { store, assets } = stores();
    await writeLocalCache(store, assets, withTiming('a', 100));
    await store.saveSnapshot(withTiming('a', 100));
    expect(await writeLocalCache(store, assets, project('a', 200))).toBe('saved');
    expect((await store.load('a'))?.beatmap.timingPoints).toEqual([]);
    expect((await store.loadSnapshot('a'))?.beatmap.timingPoints).toHaveLength(1);
  });
});

import {
  clearMidiMemoryStore,
  deleteCustomMidiSample,
  loadCustomMidiSample,
  loadMidiTrack,
  midiTrackKey,
  saveCustomMidiSample,
  saveMidiTrack,
  snapshotProjectMidi,
} from '@/editor/midi/midiStore';
import { addNote, DEFAULT_MIDI_TRACK, resolveMidiChannels } from '@/editor/midi/midiTrack';

it('startup reads one full project and only keys for drafts, snapshots and cleanup', async () => {
  const { backend, store, assets } = stores();
  await store.save(project('old', 100, 100)); await store.save(project('draft', 200));
  await store.saveSnapshot(project('draft', 199));
  vi.spyOn(backend, 'getAllProjects').mockRejectedValue(new Error('full table read'));
  vi.spyOn(store, 'loadSnapshot').mockRejectedValue(new Error('full snapshot read'));
  const read = vi.spyOn(backend, 'getProject');
  const assetKeys = vi.spyOn(backend, 'getAssetKeys');
  expect((await startupLocalCache(store, assets)).unsaved).toBe(true);
  expect(read.mock.calls).toEqual([['draft']]);
  expect(assetKeys.mock.calls.every(([, id]) => id === 'old')).toBe(true);
});

it('keeps MIDI projects during automatic cleanup and removes them only on explicit discard', async () => {
  clearMidiMemoryStore();
  const { store, assets } = stores();
  const trackWithNote = addNote(DEFAULT_MIDI_TRACK, {
    id: 'n1',
    time: 500,
    length: 200,
    pitch: 60,
    velocity: 0.8,
  });

  // 1. Even a synced project may have newer local MIDI edits.
  await store.save(project('old-synced', 100, 100));
  await store.save(project('keep-me', 200));
  await saveMidiTrack(midiTrackKey('old-synced', 'main')!, trackWithNote);
  await saveMidiTrack(midiTrackKey('keep-me', 'main')!, trackWithNote);
  await startupLocalCache(store, assets);
  expect(await store.load('old-synced')).not.toBeNull();
  expect(await loadMidiTrack(midiTrackKey('old-synced', 'main')!)).not.toBeNull();
  expect(await loadMidiTrack(midiTrackKey('keep-me', 'main')!)).not.toBeNull();

  // 2. MIDI-only drafts are not blank.
  await saveMidiTrack(midiTrackKey('blank-p', 'd1')!, trackWithNote);
  expect(await writeLocalCache(store, assets, project('blank-p', 300))).toBe('saved');
  expect(await loadMidiTrack(midiTrackKey('blank-p', 'd1')!)).not.toBeNull();

  // 3. Discarding a project without snapshot removes its MIDI tracks
  await store.save(project('no-snap', 400));
  await saveMidiTrack(midiTrackKey('no-snap', 'main')!, trackWithNote);
  expect(await discardToSnapshot(store, assets, 'no-snap')).toBe('deleted');
  expect(await loadMidiTrack(midiTrackKey('no-snap', 'main')!)).toBeNull();
});

it('restores snapshot MIDI tracks, custom samples, and removes extra tracks added after save', async () => {
  clearMidiMemoryStore();
  const { store, assets } = stores();
  const sampleId = 'cs_0123456789abcdef';
  await saveCustomMidiSample({
    id: sampleId,
    name: 'kick.wav',
    mime: 'audio/wav',
    bytes: new Uint8Array([1, 2, 3, 4]),
  });
  const baseTrack = addNote(DEFAULT_MIDI_TRACK, {
    id: 'saved-n1',
    time: 250,
    length: 100,
    pitch: 64,
    velocity: 0.7,
  });
  const baseChannels = resolveMidiChannels(baseTrack);
  const savedTrack = {
    ...baseTrack,
    timbre: 'custom' as const,
    channels: [{
      ...baseChannels[0],
      timbre: 'custom' as const,
      customSample: { id: sampleId, name: 'kick.wav', source: 'local' as const, mime: 'audio/wav', rootNote: 60 },
    }],
  };
  const editedTrack = addNote(savedTrack, {
    id: 'edited-n2',
    time: 750,
    length: 100,
    pitch: 67,
    velocity: 0.9,
  });
  const mainKey = midiTrackKey('midi-saved', 'main')!;
  const extraKey = midiTrackKey('midi-saved', 'extra')!;
  await store.save(project('midi-saved', 100));
  await saveMidiTrack(mainKey, savedTrack);
  const snapAssets = {
    ...(await assets.snapshotAllFor('midi-saved')),
    ...(await snapshotProjectMidi('midi-saved')),
  };
  expect(Object.keys(snapAssets.midiTracks)).toEqual(['main']);
  expect(snapAssets.midiSamples).toHaveLength(1);
  await store.saveSnapshotWithAssets(project('midi-saved', 100), snapAssets);
  await store.save(project('midi-saved', 200));
  await saveMidiTrack(mainKey, editedTrack);
  await saveMidiTrack(extraKey, editedTrack);
  await deleteCustomMidiSample(sampleId);
  expect(await discardToSnapshot(store, assets, 'midi-saved')).toBe('reverted');
  expect((await loadMidiTrack(mainKey))?.notes.map((n) => n.id)).toEqual(['saved-n1']);
  expect(await loadMidiTrack(extraKey)).toBeNull();
  expect(Array.from((await loadCustomMidiSample(sampleId))?.bytes ?? [])).toEqual([1, 2, 3, 4]);
});

it('does not read snapshots during non-blank autosave writes', async () => {
  const { store, assets } = stores();
  const spy = vi.spyOn(store, 'loadSnapshot');
  expect(await writeLocalCache(store, assets, { ...project('non-blank', 100), audioRef: { filename: 'song.mp3' } })).toBe('saved');
  expect(spy).not.toHaveBeenCalled();
});
