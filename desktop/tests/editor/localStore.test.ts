import { describe, expect, it } from 'vitest';
import { createMemoryBackend, EditorProjectStore, type StoredProject } from '@/editor/persistence/localStore';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';

function makeProject(id: string, updatedAt = 1000): StoredProject {
  return {
    id,
    version: 1,
    name: `工程 ${id}`,
    beatmap: createEmptyBeatmapData(),
    formatVersion: 14,
    sampleMap: {},
    audioRef: null,
    embeddedSamples: [],
    difficultySet: null,
    createdAt: 500,
    updatedAt,
  };
}

describe('EditorProjectStore CRUD（内存后端）', () => {
  it('persists a late project update without changing the last opened project', async () => {
    const store = new EditorProjectStore(createMemoryBackend());
    await store.save(makeProject('old'));
    await store.save(makeProject('imported'));
    await store.save(makeProject('old', 2000), { updateLastOpened: false });
    expect((await store.load('old'))?.updatedAt).toBe(2000);
    expect(await store.lastOpenedId()).toBe('imported');
  });
});
