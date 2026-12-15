// Phase 8：localStore（IndexedDB 工程存取 + 自动保存调度）——内存 stub 后端测试。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AutosaveScheduler,
  createMemoryBackend,
  EditorProjectStore,
  type StoredProject,
} from '@/editor/persistence/localStore';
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
  it('save → load → list → delete', async () => {
    const store = new EditorProjectStore(createMemoryBackend());
    await store.save(makeProject('a'));
    await store.save(makeProject('b', 2000));

    const a = await store.load('a');
    expect(a?.name).toBe('工程 a');
    expect(a?.beatmap.metadata).toBeTruthy();

    const list = await store.list();
    expect(list.map((p) => p.id)).toEqual(['b', 'a']); // updatedAt 降序
    expect(list[0]).toMatchObject({ id: 'b', name: '工程 b', updatedAt: 2000 });

    await store.delete('a');
    expect(await store.load('a')).toBeNull();
    expect((await store.list()).map((p) => p.id)).toEqual(['b']);
  });

  it('load 不存在 → null', async () => {
    const store = new EditorProjectStore(createMemoryBackend());
    expect(await store.load('nope')).toBeNull();
  });

  it('save 记录最后打开；loadLast 恢复最近工程', async () => {
    const store = new EditorProjectStore(createMemoryBackend());
    expect(await store.loadLast()).toBeNull();
    await store.save(makeProject('a'));
    await store.save(makeProject('b'));
    expect((await store.loadLast())?.id).toBe('b');
    expect((await store.loadLast())?.id).toBe('b');
  });

  it('persists a late project update without changing the last opened project', async () => {
    const store = new EditorProjectStore(createMemoryBackend());
    await store.save(makeProject('old'));
    await store.save(makeProject('imported'));
    await store.save(makeProject('old', 2000), { updateLastOpened: false });
    expect((await store.load('old'))?.updatedAt).toBe(2000);
    expect(await store.lastOpenedId()).toBe('imported');
  });

  it('深拷贝隔离：改写返回值不影响库内记录', async () => {
    const store = new EditorProjectStore(createMemoryBackend());
    await store.save(makeProject('a'));
    const a = await store.load('a');
    a!.beatmap.metadata.title = 'MUTATED';
    expect((await store.load('a'))!.beatmap.metadata.title).toBe('');
  });
});

describe('AutosaveScheduler（600ms 防抖 + flush）', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('连续触发合并为一次保存', () => {
    const save = vi.fn();
    const s = new AutosaveScheduler(save, 600);
    s.trigger();
    s.trigger();
    vi.advanceTimersByTime(599);
    expect(save).not.toHaveBeenCalled();
    s.trigger();
    vi.advanceTimersByTime(600);
    expect(save).toHaveBeenCalledTimes(1);
    s.dispose();
  });

  it('flush 立即保存并取消待执行防抖', () => {
    const save = vi.fn();
    const s = new AutosaveScheduler(save, 600);
    s.trigger();
    s.flush();
    expect(save).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(save).toHaveBeenCalledTimes(1);
    s.dispose();
  });

  it('pending 标记：有待保存变更时 true', () => {
    const s = new AutosaveScheduler(() => {}, 600);
    expect(s.pending).toBe(false);
    s.trigger();
    expect(s.pending).toBe(true);
    s.flush();
    expect(s.pending).toBe(false);
    s.dispose();
  });
});
