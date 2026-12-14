// 2026-10-08 谱面集难度切换：persistence/difficultySwitch.ts（内存后端）。
// 对照 ppy lazer Editor.SwitchToDifficulty：切走前当前难度的改动先落盘（本站自动保存语义，等同 lazer
// 「保存后切换」），再读目标难度；谱面音效文件表随谱面集带过去；来回切换改动不丢。

import { describe, expect, it } from 'vitest';
import { createEmptyBeatmapData, type EditorBeatmapData } from '@/editor/beatmap/types';
import type { DifficultySet } from '@/editor/beatmap/difficultySet';
import { createMemoryBackend, ProjectAssetStore } from '@/editor/persistence/localStore';
import { switchDifficulty } from '@/editor/persistence/difficultySwitch';

function data(version: string, objects: number): EditorBeatmapData {
  const d = createEmptyBeatmapData();
  d.metadata.version = version;
  d.hitObjects = Array.from({ length: objects }, (_, i) => ({ id: `${version}-${i}`, time: i * 100 })) as unknown as EditorBeatmapData['hitObjects'];
  return d;
}

const entry = (id: string, version: string, objectCount: number, mode = 0) => ({ id, version, mode, objectCount, filename: `${version}.osu` });

async function setup() {
  const assets = new ProjectAssetStore(createMemoryBackend());
  const set: DifficultySet = {
    currentId: 'd1',
    entries: [entry('d1', 'Hard', 2), entry('d2', 'Easy', 1), entry('d3', 'Taiko', 5, 1)],
  };
  await assets.saveDifficulty('p1', 'd2', { kind: 'beatmap', beatmap: data('Easy', 1), formatVersion: 14, sampleMap: { e: 'e.wav' } });
  await assets.saveDifficulty('p1', 'd3', { kind: 'raw', text: 'taiko' });
  const hard = data('Hard', 2);
  hard.sampleFiles = { 'soft-hitclap2': { kind: 'embedded', filename: 'soft-hitclap2.wav' } };
  return { assets, set, hard };
}

describe('switchDifficulty', () => {
  it('切到其他难度：当前难度（含改动）先存档，返回目标谱面（文件表换成谱面集的）与新清单', async () => {
    const { assets, set, hard } = await setup();
    hard.hitObjects.push({ id: 'new', time: 999 } as unknown as EditorBeatmapData['hitObjects'][number]); // 未保存的改动
    const r = await switchDifficulty({
      assetStore: assets,
      projectId: 'p1',
      set,
      targetId: 'd2',
      current: { beatmap: hard, formatVersion: 14, sampleMap: { h: 'h.wav' } },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.target.beatmap.metadata.version).toBe('Easy');
    expect(r.target.sampleMap).toEqual({ e: 'e.wav' });
    expect(r.target.formatVersion).toBe(14);
    expect(r.target.beatmap.sampleFiles).toEqual(hard.sampleFiles);
    expect(r.set.currentId).toBe('d2');
    expect(r.set.entries.find((e) => e.id === 'd1')?.objectCount).toBe(3); // 当前项按改动刷新

    const parked = await assets.loadDifficulty('p1', 'd1');
    expect(parked?.kind).toBe('beatmap');
    if (parked?.kind !== 'beatmap') return;
    expect(parked.beatmap.hitObjects).toHaveLength(3);
    expect(parked.sampleMap).toEqual({ h: 'h.wav' });
  });

  it('来回切换：切回原难度拿到的是切走时的改动', async () => {
    const { assets, set, hard } = await setup();
    hard.metadata.title = 'edited';
    const toEasy = await switchDifficulty({ assetStore: assets, projectId: 'p1', set, targetId: 'd2', current: { beatmap: hard, formatVersion: 14, sampleMap: {} } });
    if (!toEasy.ok) throw new Error(toEasy.reason);
    const back = await switchDifficulty({
      assetStore: assets,
      projectId: 'p1',
      set: toEasy.set,
      targetId: 'd1',
      current: { beatmap: toEasy.target.beatmap, formatVersion: 14, sampleMap: toEasy.target.sampleMap },
    });
    if (!back.ok) throw new Error(back.reason);
    expect(back.target.beatmap.metadata.title).toBe('edited');
    expect(back.set.currentId).toBe('d1');
  });

  it('当前难度 / 非 osu!standard 难度 / 不存在的难度 → 不切换并给原因，不动存档', async () => {
    const { assets, set, hard } = await setup();
    const current = { beatmap: hard, formatVersion: 14, sampleMap: {} };
    for (const targetId of ['d1', 'd3', 'd9']) {
      const r = await switchDifficulty({ assetStore: assets, projectId: 'p1', set, targetId, current });
      expect(r.ok, targetId).toBe(false);
      if (!r.ok) expect(r.reason.length, targetId).toBeGreaterThan(0);
    }
    expect(await assets.loadDifficulty('p1', 'd1')).toBeNull();
  });

  it('目标难度的存档丢失 → 不切换（当前难度已存档，不丢改动）', async () => {
    const { assets, hard } = await setup();
    const set: DifficultySet = { currentId: 'd1', entries: [entry('d1', 'Hard', 2), entry('d4', 'Lost', 1)] };
    const r = await switchDifficulty({ assetStore: assets, projectId: 'p1', set, targetId: 'd4', current: { beatmap: hard, formatVersion: 14, sampleMap: {} } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/找不到|丢失/);
  });
});
